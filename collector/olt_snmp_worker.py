"""Outbound OLT/switch collector. Run with a private JSON configuration file on Ubuntu."""
import argparse
import contextlib
import fcntl
import hashlib
import http.client
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request



OID = re.compile(r"[0-2](?:\.(?:0|[1-9]\d{0,9})){2,100}\Z")
INDEX = re.compile(r"(?:0|[1-9]\d{0,9})(?:\.(?:0|[1-9]\d{0,9}))*\Z")
HEALTH = {"cpu": "cpu_usage_pct", "ram": "ram_usage_pct", "temperature": "temperature_c", "uptime": "uptime_text"}
MAP = {"pon": "pon_key", "mac": "mac_address", "username": "pppoe_username", "oper": "oper_status",
       "admin": "admin_status", "rx": "rx_power_dbm", "tx": "tx_power_dbm"}
# Match the existing ERP observation receiver's domains; never clamp an
# invalid measurement into a plausible value.
NUMERIC_RANGES = {"cpu": (0, 100), "ram": (0, 100), "temperature": (-273, 500),
                  "rx": (-150, 100), "tx": (-150, 100)}
OPS = {"get": "snmpget", "walk": "snmpwalk"}


class Unreachable(RuntimeError):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def positive(value):
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError("Positive configuration value required")
    return value


def endpoint(config):
    url = urllib.parse.urlsplit(config["telemetry_url"])
    if url.scheme != "https" or not url.hostname or url.username or url.password or url.fragment:
        raise ValueError("A trusted HTTPS telemetry URL is required")
    return url.geturl()


def strict_json(raw):
    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Ambiguous collector response")
            result[key] = value
        return result
    def finite_number(value):
        number = float(value)
        if not math.isfinite(number):
            raise ValueError("Invalid collector response number")
        return number
    return json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object,
                      parse_float=finite_number, parse_constant=finite_number)


def response_json(resp, op):
    # Poll includes a sealed grant and vendor profile; receipts are small.
    limit = 1024 * 1024 if op == "poll" else 8192
    raw = resp.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("Oversized collector response")
    # HTTPResponse.read(amt) may return an incomplete Content-Length body
    # without raising. Treat that as transport loss, not a valid receipt.
    remaining = getattr(resp, "length", None)
    if isinstance(remaining, int) and remaining > 0:
        raise http.client.IncompleteRead(raw, remaining)
    return strict_json(raw)


def valid_policy_revisions(value):
    return (isinstance(value, list) and len(value) == 3
            and all(v is None or isinstance(v, str)
                    and re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", v)
                    is not None for v in value))


def post(config, op, **data):
    payload = json.dumps({"device_id": config["device_id"], "op": op, **data}).encode()
    req = urllib.request.Request(endpoint(config), data=payload, headers={
        "Content-Type": "application/json", "Authorization": "Bearer " + config["token"]})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=positive(config["request_timeout_sec"])) as resp:
        reply = response_json(resp, op)
    if not isinstance(reply, dict):
        raise ValueError("Invalid collector response")
    if op in ("ack", "telemetry") and reply.get("accepted") is not True:
        raise RuntimeError("Collector receipt not accepted")
    if op == "telemetry" and "policy_revisions" in data:
        # A legacy or rolled-back receiver cannot acknowledge a bound sample
        # merely by returning its old generic accepted flag.
        if (not valid_policy_revisions(reply.get("policy_revisions"))
                or reply["policy_revisions"] != data["policy_revisions"]
                or type(reply.get("sampled_at")) is not int
                or reply["sampled_at"] != data["sampled_at"]
                or reply.get("request_sha256") != hashlib.sha256(payload).hexdigest()):
            raise RuntimeError("Collector telemetry receipt binding mismatch")
    return reply


def post_read_result(cfg, op, **payload):
    # Only already observed read-only results may be replayed. Poll can lease
    # a new job and must never use this helper.
    if op not in ("ack", "telemetry"):
        raise ValueError("Only read-only results may be retried")
    try:
        return post(cfg, op, **payload)
    except urllib.error.HTTPError:
        # An explicit HTTP rejection is not a lost response.
        raise
    except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.IncompleteRead):
        # The receiver rechecks device scope/revision and sample freshness.
        # Never reconstruct the observation or refresh its timestamp.
        return post(cfg, op, **payload)


class ProbeReceiptJournal:
    """Outstanding read-only receipts, scoped to the existing device grant."""
    TELEMETRY_LIMIT = 8 * 1024 * 1024
    def __init__(self, directory, cfg):
        self.directory = Path(directory)
        self.scope = self.assignment(cfg)
        self.dirfd = None
        self.lockfd = None

    @staticmethod
    def assignment(cfg):
        return hashlib.sha256(json.dumps([
            endpoint(cfg), cfg["device_id"], cfg["token"], cfg["allowed_host"],
            cfg["allowed_port"], cfg.get("identity_oid"), cfg.get("expected_identity")
        ], separators=(",", ":")).encode()).hexdigest()

    def __enter__(self):
        try:
            self.dirfd = os.open(self.directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            info = os.fstat(self.dirfd)
            if info.st_uid != os.geteuid() or info.st_mode & 0o077:
                raise ValueError("Probe receipt directory must be owner-only")
            self.lockfd = os.open("probe.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=self.dirfd)
            self._private_file(self.lockfd)
            fcntl.flock(self.lockfd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return self
        except BaseException:
            self.__exit__(None, None, None)
            raise

    def __exit__(self, *exc):
        for name in ("lockfd", "dirfd"):
            fd = getattr(self, name)
            if fd is not None:
                os.close(fd)
                setattr(self, name, None)

    @staticmethod
    def _private_file(fd):
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077 or info.st_nlink != 1:
            raise ValueError("Unsafe probe receipt file")

    def _read_record(self, filename, limit):
        try:
            fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=self.dirfd)
        except FileNotFoundError:
            return None
        try:
            self._private_file(fd)
            with os.fdopen(fd, "rb", closefd=False) as handle:
                raw = handle.read(limit + 1)
        finally:
            os.close(fd)
        if len(raw) > limit:
            raise ValueError("Oversized collector receipt")
        record = strict_json(raw)
        if not isinstance(record, dict):
            raise ValueError("Invalid saved collector receipt")
        return record

    def _record(self):
        record = self._read_record("probe.json", 8192)
        if record is None:
            return None
        if not isinstance(record, dict) or record.get("scope") != self.scope:
            raise ValueError("Probe receipt assignment changed; review required")
        receipt = record.get("receipt")
        if (not isinstance(receipt, dict) or set(receipt) != {"revision", "id", "lease", "status", "result"}
                or type(receipt["revision"]) is not int or receipt["revision"] < 0
                or not all(isinstance(receipt[k], str) and receipt[k] for k in ("id", "lease", "result"))
                or receipt["status"] not in ("verified", "failed")):
            raise ValueError("Invalid saved probe receipt")
        if "blocked" in record and record["blocked"] is not True:
            raise ValueError("Invalid saved probe receipt state")
        return record

    def pending(self):
        record = self._record()
        return None if record is None else record["receipt"]

    def save(self, receipt):
        current = self.pending()
        if current is not None:
            if current != receipt:
                raise RuntimeError("Unresolved probe receipt")
            return
        self._write({"scope": self.scope, "receipt": receipt})

    def _write(self, record, filename="probe.json", limit=8192):
        raw = json.dumps(record, separators=(",", ":"), allow_nan=False).encode()
        if len(raw) > limit:
            raise ValueError("Oversized collector receipt")
        # Use the already opened private directory, not a re-resolved path.
        name = ".probe-" + os.urandom(16).hex()
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=self.dirfd)
        try:
            # Own the descriptor even if fdopen fails before returning a handle.
            try:
                with os.fdopen(fd, "wb", closefd=False) as handle:
                    handle.write(raw)
                    handle.flush()
                    os.fsync(handle.fileno())
            finally:
                os.close(fd)
            os.replace(name, filename, src_dir_fd=self.dirfd, dst_dir_fd=self.dirfd)
            os.fsync(self.dirfd)
        finally:
            try:
                os.unlink(name, dir_fd=self.dirfd)
            except FileNotFoundError:
                pass

    def recover(self, cfg):
        if self.assignment(cfg) != self.scope:
            raise ValueError("Probe receipt assignment changed; review required")
        record = self._record()
        if record is None:
            return
        if record.get("blocked"):
            raise RuntimeError("Probe receipt rejected; review required")
        try:
            reply = post_read_result(cfg, "ack", **record["receipt"])
        except urllib.error.HTTPError as exc:
            if exc.code in (400, 401, 403, 409, 413, 422):
                # Preserve the original receipt, but never replay a definitive denial.
                self._write({**record, "blocked": True})
            raise
        if not isinstance(reply, dict) or reply.get("accepted") is not True:
            raise RuntimeError("Probe receipt not accepted")
        os.unlink("probe.json", dir_fd=self.dirfd)
        os.fsync(self.dirfd)


    def _telemetry_record(self):
        record = self._read_record("telemetry.json", self.TELEMETRY_LIMIT)
        if record is None:
            return None
        if (not isinstance(record, dict) or record.get("scope") != self.scope
                or set(record) - {"scope", "batches", "next", "blocked"}
                or ("blocked" in record and record["blocked"] is not True)):
            raise ValueError("Telemetry receipt assignment or state changed; review required")
        batches, index = record.get("batches"), record.get("next")
        if (not isinstance(batches, list) or not batches or type(index) is not int
                or not 0 <= index <= len(batches)):
            raise ValueError("Invalid saved telemetry checkpoint")
        for i, batch in enumerate(batches):
            if (not isinstance(batch, dict) or type(batch.get("revision")) is not int
                    or batch["revision"] < 0 or type(batch.get("sampled_at")) is not int
                    or batch["sampled_at"] <= 0
                    or not valid_policy_revisions(batch.get("policy_revisions"))
                    or (batch["revision"], batch["sampled_at"], batch["policy_revisions"]) !=
                       (batches[0]["revision"], batches[0]["sampled_at"], batches[0]["policy_revisions"])):
                raise ValueError("Invalid saved telemetry sample")
            fields = set(batch) - {"revision", "sampled_at", "policy_revisions"}
            if i == 0:
                valid = fields == {"health"} and isinstance(batch.get("health"), dict)
            else:
                valid = fields in ({"ports"}, {"onus"})
                if valid:
                    rows = batch[next(iter(fields))]
                    valid = isinstance(rows, list) and 1 <= len(rows) <= 100 and all(isinstance(row, dict) for row in rows)
            if not valid:
                raise ValueError("Invalid saved telemetry batch")
        return record

    def save_telemetry(self, batches):
        if self._telemetry_record() is not None:
            raise RuntimeError("Unresolved telemetry receipt")
        record = {"scope": self.scope, "batches": batches, "next": 0}
        # Reserve space for the largest possible checkpoint and a terminal denial.
        largest = {**record, "next": len(batches), "blocked": True}
        if len(json.dumps(largest, separators=(",", ":"), allow_nan=False).encode()) > self.TELEMETRY_LIMIT:
            raise ValueError("Oversized collector receipt")
        self._write(record, "telemetry.json", self.TELEMETRY_LIMIT)

    def recover_telemetry(self, cfg):
        if self.assignment(cfg) != self.scope:
            raise ValueError("Telemetry receipt assignment changed; review required")
        record = self._telemetry_record()
        if record is None:
            return
        if record.get("blocked"):
            raise RuntimeError("Telemetry receipt rejected; review required")
        while record["next"] < len(record["batches"]):
            try:
                reply = post_read_result(cfg, "telemetry", **record["batches"][record["next"]])
            except urllib.error.HTTPError as exc:
                if exc.code in (400, 401, 403, 409, 413, 422):
                    self._write({**record, "blocked": True}, "telemetry.json", self.TELEMETRY_LIMIT)
                raise
            if not isinstance(reply, dict) or reply.get("accepted") is not True:
                raise RuntimeError("Telemetry receipt not accepted")
            # A crash before checkpoint persistence can replay only the same
            # observation. The receiver must accept identical samples idempotently.
            record["next"] += 1
            self._write(record, "telemetry.json", self.TELEMETRY_LIMIT)
        os.unlink("telemetry.json", dir_fd=self.dirfd)
        os.fsync(self.dirfd)


def unseal(config, envelope):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    key = hashlib.sha256(("olt-collector/v1:" + config["token"]).encode()).digest()
    data = AESGCM(key).decrypt(bytes.fromhex(envelope["iv"]), bytes.fromhex(envelope["cipher"]), config["device_id"].encode())
    return json.loads(data)


def quoted(value):
    if not isinstance(value, str) or not value or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise ValueError("Invalid credential")
    return '"' + value.replace(chr(92), chr(92)*2).replace('"', chr(92)+'"') + '"'


@contextlib.contextmanager
def private_session(version, credential):
    if version == "2c":
        settings = {"defCommunity": credential}
    elif version == "3":
        settings = {"defSecurityName": credential["user"], "defSecurityLevel": "authPriv",
                    "defAuthType": credential["authProtocol"], "defPrivType": credential["privProtocol"],
                    "defAuthPassphrase": credential["auth"], "defPrivPassphrase": credential["priv"]}
    else:
        raise ValueError("Unsupported SNMP version")
    with tempfile.TemporaryDirectory(prefix="olt-snmp-") as tmp:
        filename = Path(tmp) / "snmp.conf"
        with open(os.open(filename, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as f:
            for key, value in settings.items():
                f.write(key + " " + quoted(value) + "\n")
        # Net-SNMP must not inherit ERP credentials, executable overrides or
        # shared USM state from the collector process. Keep its state private
        # to this read-only session, as in the existing Oracle inspector.
        yield {"PATH": os.defpath, "SNMPCONFPATH": tmp, "SNMP_PERSISTENT_DIR": tmp,
               "HOME": tmp, "MIBS": "", "LC_ALL": "C"}


def target(policy, cfg):
    host = policy["host"].strip().lower()
    local_port = positive(cfg["allowed_port"])
    remote_port = positive(policy["port"])
    if local_port > 65535 or remote_port > 65535:
        raise ValueError("Device port must be between 1 and 65535")
    if host != cfg["allowed_host"].strip().lower() or remote_port != local_port:
        raise ValueError("Device endpoint differs from approved local assignment")
    if ":" in host:
        return "udp6:[" + str(ipaddress.IPv6Address(host)) + "]:" + str(policy["port"])
    if not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", host):
        raise ValueError("Invalid device host")
    return "udp:" + host + ":" + str(policy["port"])


def run_snmp(mode, oid, policy, cfg, env, extra=()):
    # Reject every mutation mode and extra CLI argument before process creation.
    if mode not in ("get", "walk") or extra:
        raise ValueError("SNMP is read-only")
    root = oid.lstrip(".")
    if not OID.fullmatch(root):
        raise ValueError("Invalid OID")
    command = [OPS[mode], "-v", policy["version"], "-Onqet", "-r", "0", "-t", str(positive(cfg["request_timeout_sec"])),
               target(policy,cfg), "." + root, *extra]
    result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=positive(cfg["operation_timeout_sec"]), check=False)
    if result.returncode:
        if "timeout" in result.stderr.lower() or "no response" in result.stderr.lower():
            raise Unreachable("SNMP timeout")
        for pattern, reason in (("unknown user", "Unknown SNMPv3 user"), ("authentication", "SNMP authentication failed"), ("decryption", "SNMP decryption failed"), ("authorization", "Device denied SNMP access")):
            if pattern in result.stderr.lower():
                raise RuntimeError(reason)
        raise RuntimeError("SNMP transport failed")
    rows = {}
    for line in result.stdout.splitlines():
        parts = line.strip().split(maxsplit=1)
        if len(parts)!=2:
            continue
        key, value = parts[0].lstrip("."), parts[1].strip()
        if value.startswith(("No Such", "No more variables", "End of MIB")):
            continue
        # GET is a scalar request: a descendant is not the requested value.
        # WALK may return descendants, but never a malformed numeric OID.
        if not OID.fullmatch(key) or (key != root and (mode == "get" or not key.startswith(root + "."))):
            continue
        if value.startswith('"') and value.endswith('"'):
            try:
                value=json.loads(value)
            except ValueError:
                value=value[1:-1]
        if key in rows and rows[key] != value:
            raise RuntimeError("Conflicting SNMP observation")
        rows[key] = value
    return rows


def read_oid(policy, cfg, env, oid):
    key=oid.lstrip(".")
    return run_snmp("get",key,policy,cfg,env).get(key)


def verify_pinned_identity(policy, cfg, env):
    # Legacy read-only configurations without a pin keep their existing
    # contract; a configured pin must never be silently ignored or rebound.
    if "identity_oid" not in cfg and "expected_identity" not in cfg:
        return
    oid, expected = cfg.get("identity_oid"), cfg.get("expected_identity")
    if (not isinstance(oid, str) or not OID.fullmatch(oid.lstrip("."))
            or not isinstance(expected, str) or not expected.strip()):
        raise ValueError("Incomplete device identity pin")
    if read_oid(policy, cfg, env, oid) != expected:
        raise ValueError("Device identity not verified")


def receiver_text(value):
    # The receiver uses JavaScript string length (UTF-16 code units).
    # Reject malformed text rather than truncate device identifiers.
    if not isinstance(value, str) or any(ord(c) < 32 or ord(c) == 127 for c in value):
        return False
    try:
        return len(value.encode("utf-16-le")) <= 480
    except UnicodeEncodeError:
        return False


def observation(policy, cfg, env):
    health, tables, measured = {}, {"port": {}, "onu": {}}, False
    for key, field in policy["profile"].items():
        kind, metric = key.split(".")
        root = field["oid"].lstrip(".")
        rows=run_snmp("get" if kind=="health" else "walk",root,policy,cfg,env)
        for oid, raw in rows.items():
            value=field.get("values", {}).get(raw,raw)
            if metric in NUMERIC_RANGES:
                try:
                    value=float(value)*field.get("scale",1)
                except (TypeError, ValueError):
                    continue
                lower, upper = NUMERIC_RANGES[metric]
                if not math.isfinite(value) or not lower <= value <= upper:
                    continue
            elif metric not in ("admin", "oper", "kind") and not receiver_text(value):
                continue
            if kind=="health":
                measured=True
                if metric in HEALTH:
                    health[HEALTH[metric]]=value if metric!="uptime" else str(value)
            elif kind in tables:
                idx=oid[len(root)+1:]
                if len(idx) > 150 or not INDEX.fullmatch(idx):
                    continue
                if metric == "admin" and value not in ("up","down","unknown"):
                    value="unknown"
                if metric == "oper" and value not in ("online","offline","los","dyinggasp","up","down","unknown"):
                    value="unknown"
                if metric=="kind" and value not in ("pon","interface","uplink"):
                    continue
                tables[kind].setdefault(idx,{"key":idx})[MAP.get(metric,metric)]=value
                measured=True
    if not measured:
        raise RuntimeError("No verified observations")
    health["oper_status"]="online"
    for row in tables["port"].values():
        row.setdefault("kind","interface")
    return health,list(tables["port"].values()),list(tables["onu"].values())


def execute(policy, cfg, credentials, journal=None):
    job = policy["job"]
    # A stale ERP may offer a write job. Never authorize, execute or ACK
    # it: a previous attempt may have an unknown outcome.
    if job.get("operation") != "probe":
        return False
    result = {"status": "failed"}
    try:
        with private_session(policy["version"], credentials["ro"]) as env:
            verify_pinned_identity(policy, cfg, env)
            probe_profile = policy.get("probe_profile", policy["profile"])
            desc, uptime = (read_oid(policy, cfg, env, probe_profile["health." + k]["oid"])
                            for k in ("description", "uptime"))
            if desc is None or uptime is None:
                raise RuntimeError("Probe verification failed")
            verify_pinned_identity(policy, cfg, env)
            # ERP limits receipt text by UTF-16 code units, not Python characters.
            summary = desc + " · " + uptime
            if any(ord(c) < 32 or ord(c) == 127 for c in summary):
                raise ValueError("Invalid probe result text")
            # Strictly encode first; only a trailing split surrogate from the
            # length cap may be discarded, never malformed input.
            summary = summary.encode("utf-16-le")[:480].decode("utf-16-le", errors="ignore")
            result = {"status": "verified", "result": summary}
    except (KeyError, ValueError, RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
        allowed={"SNMP timeout","SNMP authentication failed","SNMP decryption failed","Unknown SNMPv3 user","SNMP transport failed","Device denied SNMP access","Probe verification failed","Device endpoint differs from approved local assignment"}
        result["result"]="SNMP timeout" if isinstance(exc,subprocess.TimeoutExpired) else str(exc) if str(exc) in allowed else "Collector could not verify operation"
    # Retry only a transport failure, once, with the original terminal
    # probe result. Never re-run SNMP to reconstruct the receipt.
    receipt = {"revision": policy["revision"], "id": job["id"], "lease": job["lease"], **result}
    if journal is not None:
        journal.save(receipt)
        journal.recover(cfg)
    else:
        post_read_result(cfg, "ack", **receipt)
    return True


def deliver_telemetry(cfg, journal, batches):
    if journal is None:
        for batch in batches:
            post_read_result(cfg, "telemetry", **batch)
    else:
        journal.save_telemetry(batches)
        journal.recover_telemetry(cfg)


def cycle(cfg, journal=None):
    if journal is not None:
        journal.recover(cfg)
        journal.recover_telemetry(cfg)
    policy=post(cfg,"poll")
    target(policy,cfg)
    credentials=unseal(cfg,policy["envelope"])
    if policy.get("job"):
        execute(policy,cfg,credentials,journal)
    telemetry_profile=policy.get("telemetry_profile",policy["profile"])
    if credentials.get("ro") is not None and telemetry_profile:
        stamp=int(time.time())
        sample={"revision":policy["revision"],"sampled_at":stamp}
        if "policy_revisions" in policy:
            if not valid_policy_revisions(policy["policy_revisions"]):
                raise ValueError("Invalid collector policy revision binding")
            sample["policy_revisions"]=list(policy["policy_revisions"])
        elif journal is not None:
            # The staged durable mode must not create or replay an unbound cycle.
            # Legacy in-process collectors retain their older-server contract.
            raise RuntimeError("Durable telemetry requires a revision-bound receiver")
        with private_session(policy["version"],credentials["ro"]) as env:
            verify_pinned_identity(policy, cfg, env)
            try:
                health,ports,onus=observation({**policy,"profile":telemetry_profile},cfg,env)
            except (Unreachable,subprocess.TimeoutExpired):
                verify_pinned_identity(policy, cfg, env)
                deliver_telemetry(cfg,journal,[{**sample,"health":{"oper_status":"offline"}}])
                raise
            except (OSError,RuntimeError):
                verify_pinned_identity(policy, cfg, env)
                deliver_telemetry(cfg,journal,[{**sample,"health":{"oper_status":"unknown"}}])
                raise
            verify_pinned_identity(policy, cfg, env)
        batches = [{**sample,"health":health}]
        chunk=min(100,positive(cfg["batch_rows"]))
        for key,rows in (("ports",ports),("onus",onus)):
            for i in range(0,len(rows),chunk):
                batches.append({**sample,key:rows[i:i+chunk]})
        deliver_telemetry(cfg,journal,batches)
    return positive(policy["interval"])


def read_config(path):
    # Validate the opened inode, never a separate stat followed by a reopen.
    limit = 1024 * 1024
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or info.st_mode & 0o077 or info.st_nlink != 1):
            raise ValueError("Unsafe collector configuration")
        with os.fdopen(fd, "rb", closefd=False) as handle:
            raw = handle.read(limit + 1)
    finally:
        os.close(fd)
    if len(raw) > limit:
        raise ValueError("Oversized collector configuration")
    cfg = strict_json(raw)
    if not isinstance(cfg, dict):
        raise ValueError("Invalid collector configuration")
    return cfg


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config",type=Path)
    parser.add_argument("--once",action="store_true")
    args=parser.parse_args()
    try:
        cfg=read_config(args.config)
    except (OSError, ValueError, RecursionError):
        parser.error("Collector configuration must be a valid private JSON object")
    endpoint(cfg)
    # Keep legacy installations unchanged until a private persistent state directory
    # is provisioned through the approved host setup.
    with (ProbeReceiptJournal(cfg["state_dir"],cfg) if "state_dir" in cfg else contextlib.nullcontext()) as journal:
        while True:
            try:
                delay=cycle(cfg,journal)
            except Exception as error:
                print("Collector cycle failed ("+type(error).__name__+")",file=sys.stderr)
                if args.once:
                    return 1
                delay=positive(cfg["failure_retry_sec"])
            if args.once:
                return 0
            time.sleep(delay)


if __name__=="__main__":
    sys.exit(main())
