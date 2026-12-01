"""Outbound OLT/switch collector. Run with a private JSON configuration file on Ubuntu."""
import argparse
import contextlib
import hashlib
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request



OID = re.compile(r"[0-2](?:\.(?:0|[1-9]\d{0,9})){2,100}\Z")
INDEX = re.compile(r"(?:0|[1-9]\d{0,9})(?:\.(?:0|[1-9]\d{0,9}))*\Z")
HEALTH = {"cpu": "cpu_usage_pct", "ram": "ram_usage_pct", "temperature": "temperature_c", "uptime": "uptime_text"}
MAP = {"pon": "pon_key", "mac": "mac_address", "username": "pppoe_username", "oper": "oper_status",
       "admin": "admin_status", "rx": "rx_power_dbm", "tx": "tx_power_dbm"}
NUMERIC = {"cpu", "ram", "temperature", "rx", "tx"}
OPS = {"get": "snmpget", "walk": "snmpwalk", "set": "snmpset"}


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


def post(config, op, **data):
    payload = json.dumps({"device_id": config["device_id"], "op": op, **data}).encode()
    req = urllib.request.Request(endpoint(config), data=payload, headers={
        "Content-Type": "application/json", "Authorization": "Bearer " + config["token"]})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=positive(config["request_timeout_sec"])) as resp:
        return json.load(resp)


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
        yield dict(os.environ, SNMPCONFPATH=tmp, MIBS="", LC_ALL="C")


def target(policy, cfg):
    host = policy["host"].strip().lower()
    if host != cfg["allowed_host"].strip().lower() or policy["port"] != positive(cfg["allowed_port"]):
        raise ValueError("Device endpoint differs from approved local assignment")
    if ":" in host:
        return "udp6:[" + str(ipaddress.IPv6Address(host)) + "]:" + str(policy["port"])
    if not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", host):
        raise ValueError("Invalid device host")
    return "udp:" + host + ":" + str(policy["port"])


def run_snmp(mode, oid, policy, cfg, env, extra=()):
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
        if key != root and not key.startswith(root + "."):
            continue
        if value.startswith('"') and value.endswith('"'):
            try:
                value=json.loads(value)
            except ValueError:
                value=value[1:-1]
        rows[key] = value
    return rows


def read_oid(policy, cfg, env, oid):
    key=oid.lstrip(".")
    return run_snmp("get",key,policy,cfg,env).get(key)


def observation(policy, cfg, env):
    health, tables, measured = {}, {"port": {}, "onu": {}}, False
    for key, field in policy["profile"].items():
        kind, metric = key.split(".")
        root = field["oid"].lstrip(".")
        rows=run_snmp("get" if kind=="health" else "walk",root,policy,cfg,env)
        for oid, raw in rows.items():
            value=field.get("values", {}).get(raw,raw)
            if metric in NUMERIC:
                try:
                    value=float(value)*field.get("scale",1)
                except (TypeError, ValueError):
                    continue
                if not math.isfinite(value):
                    continue
            if kind=="health":
                measured=True
                if metric in HEALTH:
                    health[HEALTH[metric]]=value if metric!="uptime" else str(value)
            elif kind in tables:
                idx=oid[len(root)+1:]
                if not INDEX.fullmatch(idx):
                    continue
                if metric in ("oper","admin") and value not in ("online","offline","los","dyinggasp","up","down","unknown"):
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


def execute(policy, cfg, credentials):
    job=policy["job"]
    mode="ro" if job["operation"]=="probe" else "rw"
    result={"status":"failed"}
    try:
        with private_session(policy["version"],credentials[mode]) as env:
            if mode=="ro":
                desc,uptime=(read_oid(policy,cfg,env,policy["profile"]["health."+k]["oid"]) for k in ("description","uptime"))
                if desc is None or uptime is None:
                    raise RuntimeError("Probe verification failed")
                result={"status":"verified","result":(desc+" · "+uptime)[:240]}
            else:
                if job["target_kind"] not in ("port","onu") or job["operation"] not in ("description","admin") or not INDEX.fullmatch(job["target_key"]):
                    raise ValueError("Unsupported write operation")
                identity=read_oid(policy,cfg,env,cfg["identity_oid"])
                if not identity or identity!=cfg["expected_identity"]:
                    raise ValueError("Device identity mismatch")
                binding=policy["profile"][job["target_kind"]+"."+job["operation"]]
                addr=binding["oid"]+"."+job["target_key"]
                desired=job["desired"]
                if job["operation"]=="admin":
                    codes=[k for k,v in binding.get("values",{}).items() if v==desired and k.isdecimal()]
                    if len(codes)!=1 or desired not in ("up","down"):
                        raise ValueError("Ambiguous admin state")
                    kind,value="i",codes[0]
                else:
                    kind,value="s",desired
                post(cfg,"authorize",revision=policy["revision"],id=job["id"],lease=job["lease"])
                run_snmp("set",addr,policy,cfg,env,(kind,value))
                observed=read_oid(policy,cfg,env,addr)
                if observed!=value:
                    raise RuntimeError("Readback mismatch")
                result={"status":"verified","readback":desired}
    except (KeyError, ValueError, RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
        if mode=="ro":
            allowed={"SNMP timeout","SNMP authentication failed","SNMP decryption failed","Unknown SNMPv3 user","SNMP transport failed","Device denied SNMP access","Probe verification failed","Device endpoint differs from approved local assignment"}
            result["result"]="SNMP timeout" if isinstance(exc,subprocess.TimeoutExpired) else str(exc) if str(exc) in allowed else "Collector could not verify operation"
    post(cfg,"ack",revision=policy["revision"],id=job["id"],lease=job["lease"],**result)


def cycle(cfg):
    policy=post(cfg,"poll")
    target(policy,cfg)
    credentials=unseal(cfg,policy["envelope"])
    if policy.get("job"):
        execute(policy,cfg,credentials)
    if credentials.get("ro") is not None and policy["profile"]:
        stamp=int(time.time())
        with private_session(policy["version"],credentials["ro"]) as env:
            try:
                health,ports,onus=observation(policy,cfg,env)
            except (Unreachable,subprocess.TimeoutExpired):
                post(cfg,"telemetry",revision=policy["revision"],sampled_at=stamp,health={"oper_status":"offline"})
                raise
            except (OSError,RuntimeError):
                post(cfg,"telemetry",revision=policy["revision"],sampled_at=stamp,health={"oper_status":"unknown"})
                raise
        post(cfg,"telemetry",revision=policy["revision"],sampled_at=stamp,health=health)
        chunk=min(100,positive(cfg["batch_rows"]))
        for key,rows in (("ports",ports),("onus",onus)):
            for i in range(0,len(rows),chunk):
                post(cfg,"telemetry",revision=policy["revision"],sampled_at=stamp,**{key:rows[i:i+chunk]})
    return positive(policy["interval"])


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config",type=Path)
    parser.add_argument("--once",action="store_true")
    args=parser.parse_args()
    if args.config.stat().st_mode & 0o077:
        parser.error("Collector configuration must be readable only by its owner")
    cfg=json.loads(args.config.read_text())
    endpoint(cfg)
    while True:
        try:
            delay=cycle(cfg)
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
