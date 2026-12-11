#!/usr/bin/env python3
"""Independent collector management service for one enrolled node on Ubuntu."""
import argparse
import fcntl
import getpass
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import shutil
import socket
import sqlite3
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import urlsplit
from uuid import UUID, uuid4

ETC = Path("/etc/jupiter-collector-node")
APP = Path("/usr/local/lib/jupiter-collector-node")
UNIT = "jupiter-collector-node.service"
USER = "jupiter-collector-node"
SERVICES = {"collector": "jupiterbd-oracle-host.service", "chr": "mikrotik-chr.service",
            "messaging-bridge": "jupiter-collector-bridge.service",
            "billing-landing": "jupiter-billing-landing.service"}
VAULT = {"vault-sync":"jupiter-collector-vault-backup.service","vault-restore-drill":"jupiter-collector-vault-restore.service"}
PROFILES = ("syslog", "messaging", "radius")
LIFECYCLE = ("create", "start", "stop", "remove")
SLOTS = {f"jupiter-slot-{profile}-{op}.service": (profile, op)
         for profile in PROFILES for op in LIFECYCLE}
SYSTEMCTL = "/usr/bin/systemctl"
HEX = re.compile(r"[a-f0-9]{64}\Z")
NETWORK = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}\Z")
POLKIT = Path("/etc/polkit-1/rules.d/69-jupiter-collector-node.rules")
UNITS = Path("/etc/systemd/system")
MARKER = "# Managed by JupiterBD collector node v1"
RECEIPT = "pending-receipt.json"
RELAY_UNIT = "jupiter-payment-relay.service"
LEGACY_RUNNER_UNIT = "jupiterbd-oracle-runner.service"
RUNNER_LOCK = threading.Lock()
RUNNER_OBSERVATION = None
RUNNER_POLICY = None
# INSERT_SHARED_HOST_SENSORS
# INSERT_SHARED_SNMP_OBSERVER


class ERPRequestError(ValueError):
    def __init__(self, status):
        self.status = status
        super().__init__("ERP request rejected: " + str(status))


def poll_delay(error=None, failures=0):
    # A missing/revoked enrollment needs authenticated operator repair. Back off;
    # never replace a credential or repeatedly hammer the installation's D1.
    if isinstance(error, ERPRequestError) and error.status in (401, 403, 429, 500, 502, 503, 504):
        return min(300, 30 * (2 ** min(max(0, failures - 1), 4)))
    return 20


def origin(value):
    url = urlsplit(value)
    if (url.scheme != "https" or not url.hostname or url.netloc != url.hostname
            or url.path or url.query or url.fragment or not re.fullmatch(r"[a-z0-9.-]+", url.hostname)):
        raise ValueError("An HTTPS ERP origin is required")
    return url.hostname


def rpc(cfg, key, body):
    connection = http.client.HTTPSConnection(origin(cfg["origin"]), timeout=12)
    try:
        data = json.dumps({"node": cfg["node"], **body}, ensure_ascii=False).encode()
        connection.request("POST", "/api/collector/node", body=data,
                           headers={"Content-Type": "application/json", "Authorization": "Bearer " + key})
        response = connection.getresponse()
        if response.status != 200:
            raise ERPRequestError(response.status)
        raw = response.read(16385)
        if len(raw) > 16384:
            raise ValueError("ERP reply too large")
        return json.loads(raw)
    finally:
        connection.close()


def atomic(path, data, mode):
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            os.fchmod(fd, mode)
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, path)
        directory_fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        Path(tmp).unlink(missing_ok=True)


def managed(path, text, mode, marker=MARKER):
    data = text.encode()
    if path.is_symlink() or (path.exists() and (path.stat().st_uid != 0 or marker not in path.read_text())):
        raise ValueError("Unmanaged file exists: " + str(path))
    if path.exists() and path.read_bytes() == data:
        return
    atomic(path, data, mode)


def command(argv, *, timeout=35):
    return subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True,
                          text=True, errors="replace", timeout=timeout, check=False)


def local_policy():
    path = ETC / "policy.json"
    if path.is_symlink() or path.stat().st_uid != 0 or path.stat().st_mode & 0o022 or path.stat().st_size > 8192:
        raise ValueError("Root-owned node policy required")
    policy = json.loads(path.read_text())
    if not isinstance(policy, dict):
        raise ValueError("Invalid node policy")
    return policy


def runner_config(policy):
    value = policy.get("runner")
    if not isinstance(value, dict):
        return None
    if (not isinstance(value.get("repository"), str)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,99}/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}", value["repository"])
            or not isinstance(value.get("name"), str)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_. -]{0,99}", value["name"])
            or type(value.get("id")) is not int or not 0 < value["id"] < 2**53
            or not isinstance(value.get("unit"), str)
            or not (value["unit"] == LEGACY_RUNNER_UNIT or re.fullmatch(r"actions\.runner\.[A-Za-z0-9_.-]{1,180}\.service", value["unit"]))
            or type(value.get("control_enabled", False)) is not bool):
        return None
    return {key: value[key] for key in ("repository", "name", "id", "unit")} | {"control_enabled": value.get("control_enabled", False)}


def relay_required(policy):
    return isinstance(policy.get("payment_relay"), dict) and policy["payment_relay"].get("fixed_ip_required") is True


def relay_control_enabled(policy):
    if not relay_required(policy) or policy["payment_relay"].get("control_enabled") is not True:
        return False
    endpoints = policy["payment_relay"].get("approved_endpoints")
    if not isinstance(endpoints, list) or not 1 <= len(endpoints) <= 16:
        return False
    for endpoint in endpoints:
        if not isinstance(endpoint, str) or len(endpoint) > 1024:
            return False
        try:
            url = urlsplit(endpoint)
            valid = (url.scheme == "https" and bool(url.hostname) and not url.username and not url.password
                     and not url.fragment and not url.query and url.port in (None, 443))
        except ValueError:
            valid = False
        if not valid:
            return False
    return True


def service_units(policy):
    units = dict(SERVICES)
    runner = runner_config(policy)
    if runner and runner["control_enabled"]:
        units["github-runner"] = runner["unit"]
    if relay_control_enabled(policy):
        units["payment-relay"] = RELAY_UNIT
    return units


def unit_state(unit):
    try:
        result = command([SYSTEMCTL, "show", "--property=LoadState,ActiveState", unit], timeout=3)
        values = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
        if values.get("LoadState") == "not-found":
            return "not-installed"
        if result.returncode or values.get("LoadState") != "loaded":
            return "unknown"
        return values["ActiveState"] if values.get("ActiveState") in ("active", "inactive", "failed") else "unknown"
    except (OSError, ValueError, subprocess.SubprocessError):
        return "unknown"


def runner_unit_state(config):
    """Verify the configured unit against public runner registration metadata.

    Some existing installations use the reviewed custom unit name. Neither that
    name nor an actions.runner prefix proves what service actually executes.
    Never read .credentials, environment files, journal output or runner logs.
    """
    try:
        result = command([SYSTEMCTL, "show", "--property=LoadState,ActiveState,User,WorkingDirectory,ExecStart", config["unit"]], timeout=3)
        if len(result.stdout) > 8192:
            return "unknown"
        values = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
        if values.get("LoadState") == "not-found":
            return "not-installed"
        if result.returncode or values.get("LoadState") != "loaded":
            return "unknown"
        user = values.get("User", "")
        if not re.fullmatch(r"[a-z_][a-z0-9_-]{0,63}", user):
            return "unknown"
        owner = pwd.getpwnam(user).pw_uid
        if owner == 0:
            return "unknown"
        location = values.get("WorkingDirectory", "")
        if not re.fullmatch(r"/[A-Za-z0-9_./-]{1,400}", location) or ".." in Path(location).parts:
            return "unknown"
        directory = Path(location)
        execution = values.get("ExecStart", "")
        paths = re.findall(r"(?:\{\s*)path=([^;]+?)\s*;", execution)
        arguments = re.findall(r"argv\[\]=([^;]+?)\s*;", execution)
        if len(paths) != 1 or len(arguments) != 1 or paths[0] != arguments[0]:
            return "unknown"
        program = Path(paths[0])
        if program.parent != directory or program.name not in ("run.sh", "runsvc.sh"):
            return "unknown"
        metadata = directory / ".runner"
        for path, kind in ((directory, stat.S_ISDIR), (program, stat.S_ISREG), (metadata, stat.S_ISREG)):
            info = path.lstat()
            if not kind(info.st_mode) or info.st_uid not in (0, owner) or info.st_mode & 0o022:
                return "unknown"
        if not program.stat().st_mode & 0o111:
            return "unknown"
        descriptor = os.open(metadata, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(descriptor, "rb") as source:
            info = os.fstat(source.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid not in (0, owner) or info.st_mode & 0o022 or info.st_size > 16384:
                return "unknown"
            raw = source.read(16385)
        if len(raw) > 16384:
            return "unknown"
        identity = json.loads(raw)
        if (not isinstance(identity, dict) or type(identity.get("agentId")) is not int
                or identity["agentId"] != config["id"] or identity.get("agentName") != config["name"]
                or not isinstance(identity.get("gitHubUrl"), str)
                or identity["gitHubUrl"].rstrip("/").lower() != "https://github.com/" + config["repository"].lower()):
            return "unknown"
        return values["ActiveState"] if values.get("ActiveState") in ("active", "inactive", "failed") else "unknown"
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        return "unknown"


def runner_credential_mode(path, info, fd):
    mode, uid = stat.S_IMODE(info.st_mode), os.geteuid()
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 2048:
        return False
    if mode in (0o400, 0o600):
        return info.st_uid in (0, uid)
    directory = Path("/run/credentials") / UNIT
    if (mode != 0o440 or info.st_uid != 0 or uid == 0
            or path != directory / "runner-observer.json"
            or os.environ.get("CREDENTIALS_DIRECTORY") != str(directory)):
        return False
    # systemd may retain root ownership and grant only this service UID read
    # access. The ACL mask appears as group-read, but the owning group has none.
    # Match the existing Oracle launcher boundary, never a general 0440 file.
    try:
        raw = os.getxattr(fd, "system.posix_acl_access")
    except OSError:
        return False
    undefined = 0xffffffff
    expected = struct.pack("<I" + "HHI" * 5, 2,
                           1, 4, undefined, 2, 4, uid,
                           4, 0, undefined, 16, 4, undefined,
                           32, 0, undefined)
    return raw == expected


def runner_token():
    directory = os.environ.get("CREDENTIALS_DIRECTORY")
    if not directory:
        raise ValueError("Runner observer credential unavailable")
    path = Path(directory) / "runner-observer.json"
    # Validate and read the same bounded, regular file descriptor. A symlink or
    # special-file replacement cannot redirect this read or make it block.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        if not runner_credential_mode(path, os.fstat(fd), fd):
            raise ValueError("Private runner observer credential required")
        with os.fdopen(fd, "rb", closefd=False) as handle:
            raw = handle.read(2049)
        if not 0 < len(raw) <= 2048:
            raise ValueError("Private runner observer credential required")
    finally:
        os.close(fd)
    value = json.loads(raw).get("token")
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_]{20,1024}", value):
        raise ValueError("Invalid runner observer credential")
    return value


def github_read(config, suffix, token):
    # This credential is used only for GET requests to GitHub's documented API.
    # Never follow an API-provided URL or redirect or forward it to a relay.
    if not re.fullmatch(r"/(?:runners/[0-9]+|runs(?:/[0-9]+/jobs)?)(?:\?[a-z0-9_=&]+)?", suffix):
        raise ValueError("Unsupported runner observation")
    connection = http.client.HTTPSConnection("api.github.com", timeout=8)
    try:
        connection.request("GET", "/repos/" + config["repository"] + "/actions" + suffix,
                           headers={"Accept": "application/vnd.github+json", "Authorization": "Bearer " + token,
                                    "User-Agent": "JupiterBD-node-observer", "X-GitHub-Api-Version": "2022-11-28"})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError("Runner API unavailable")
        raw = response.read(262145)
        if len(raw) > 262144:
            raise ValueError("Runner API reply too large")
        result = json.loads(raw)
        if not isinstance(result, dict):
            raise ValueError("Invalid runner API reply")
        return result
    finally:
        connection.close()


def safe_label(value, limit=80, secrets_to_remove=()):
    if not isinstance(value, str):
        return ""
    for secret in secrets_to_remove:
        if secret:
            value = value.replace(secret, "[redacted]")
    value = re.sub(r"(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]+", "[redacted]", value)
    value = re.sub(r"(?i)(?:bearer\s+\S+|(?:token|password|secret|authorization|api[-_]?key)\s*[:=]\s*[^\r\n]+)", "[redacted]", value)
    value = re.sub(r"https?://\S+", "[url]", value)
    return re.sub(r"[\x00-\x1f\x7f]", "", value).encode("utf-8")[:limit].decode("utf-8", errors="ignore")


def runner_identity(config, token):
    row = github_read(config, "/runners/" + str(config["id"]), token)
    if row.get("id") != config["id"] or row.get("name") != config["name"] or row.get("os") != "linux":
        raise ValueError("Runner identity mismatch")
    if row.get("status") not in ("online", "offline") or type(row.get("busy")) is not bool:
        raise ValueError("Invalid runner state")
    return row


def empty_runner(config=None, error="not_configured"):
    return {"configured": config is not None, "source": "github", "status": "unknown", "busy": None,
            "checked_at_ms": None, "jobs": [], "truncated": False, "error": error,
            **({"repository": config["repository"], "name": config["name"]} if config else {})}


def runner_observation(policy):
    config = runner_config(policy)
    if not config:
        return empty_runner()
    result = empty_runner(config, "credentials_unavailable")
    try:
        token = runner_token()
    except (OSError, ValueError, TypeError, AttributeError):
        return result
    try:
        identity = runner_identity(config, token)
        result.update(status=identity["status"], busy=identity["busy"], checked_at_ms=int(time.time()*1000))
        result.pop("error")
    except (OSError, ValueError, http.client.HTTPException):
        result["error"] = "api_unavailable"
        return result
    try:
        # The current queue is queried independently of recent runs: an old
        # long-running job must not disappear behind newer completed runs.
        active = github_read(config, "/runs?status=in_progress&per_page=3", token)
        recent = github_read(config, "/runs?per_page=3", token)
        runs, seen = [], set()
        for group in (active, recent):
            if type(group.get("total_count")) is not int or not isinstance(group.get("workflow_runs"), list):
                raise ValueError("Invalid runner history")
            result["truncated"] |= group["total_count"] > 3
            for run in group["workflow_runs"][:3]:
                identity = run.get("id")
                if type(identity) is not int or not 0 < identity < 2**53 or identity in seen:
                    continue
                seen.add(identity)
                runs.append(run)
        for run in runs[:3]:
            batch = github_read(config, "/runs/"+str(run["id"])+"/jobs?per_page=20", token)
            if type(batch.get("total_count")) is not int or not isinstance(batch.get("jobs"), list):
                raise ValueError("Invalid runner job reply")
            result["truncated"] |= batch["total_count"] > 20
            for job in batch["jobs"][:20]:
                if job.get("runner_id") != config["id"] or job.get("runner_name") != config["name"]:
                    continue
                if len(result["jobs"]) >= 3:
                    result["truncated"] = True
                    break
                if (type(job.get("id")) is not int or not 0 < job["id"] < 2**53 or job.get("run_id") != run["id"]
                        or not re.fullmatch(r"[a-f0-9]{40}", str(job.get("head_sha", "")))
                        or job.get("status") not in ("queued", "in_progress", "completed")):
                    raise ValueError("Invalid runner job metadata")
                steps = job.get("steps", [])
                if not isinstance(steps, list):
                    raise ValueError("Invalid runner steps")
                # Prefer actual running/failed steps over setup steps. This is
                # structured metadata, never a journal or shell-output dump.
                steps = sorted(steps, key=lambda s: (s.get("status") != "in_progress", s.get("conclusion") != "failure", -int(s.get("number", 0))))
                result["truncated"] |= len(steps) > 4
                result["jobs"].append({"id": job["id"], "run_id": job["run_id"],
                    "workflow": safe_label(job.get("workflow_name", run.get("name")), secrets_to_remove=(token,)),
                    "name": safe_label(job.get("name"), secrets_to_remove=(token,)), "head_sha": job["head_sha"],
                    "status": job["status"], "conclusion": safe_label(job.get("conclusion"), 24) or None,
                    "started_at": safe_label(job.get("started_at"), 35) or None,
                    "completed_at": safe_label(job.get("completed_at"), 35) or None,
                    "steps": [{"number": s["number"], "name": safe_label(s.get("name"), secrets_to_remove=(token,)),
                               "status": safe_label(s.get("status"), 24), "conclusion": safe_label(s.get("conclusion"), 24) or None}
                              for s in steps[:4] if type(s.get("number")) is int and 0 < s["number"] <= 10000]})
        result["truncated"] |= len(runs) > 3
    except (OSError, ValueError, TypeError, KeyError, AttributeError, http.client.HTTPException):
        result["truncated"] = True
        result["error"] = "api_unavailable"
    return result


def operations_snapshot(policy):
    config = runner_config(policy)
    with RUNNER_LOCK:
        runner = dict(RUNNER_OBSERVATION) if RUNNER_OBSERVATION and RUNNER_POLICY == config else empty_runner(config)
    if runner["checked_at_ms"] is not None and not 0 <= int(time.time()*1000) - runner["checked_at_ms"] <= 120000:
        runner.update(status="unknown", busy=None, error="api_unavailable")
    runner["unit_state"] = runner_unit_state(config) if config else "unknown"
    required = relay_required(policy)
    relay = {"configured": isinstance(policy.get("payment_relay"), dict), "fixed_ip_required": required,
             "state": unit_state(RELAY_UNIT) if required else "unknown", "ready": False,
             "reason": "merchant_verification_required" if required else "fixed_ip_not_required" if "payment_relay" in policy else "not_configured"}
    return {"observed_at_ms": int(time.time()*1000), "services": [{"target": key, "state": unit_state(unit)} for key, unit in SERVICES.items()],
            "runner": runner, "relay": relay}


def observation_worker():
    global RUNNER_OBSERVATION, RUNNER_POLICY
    failures = 0
    while True:
        delay = 60
        try:
            policy = local_policy()
            config = runner_config(policy)
            observation = runner_observation(policy)
            with RUNNER_LOCK:
                RUNNER_OBSERVATION, RUNNER_POLICY = observation, config
            failures = failures+1 if observation.get("error") == "api_unavailable" else 0
            delay = min(300, 60 * 2**min(failures, 3))
        except (OSError, ValueError, TypeError):
            with RUNNER_LOCK:
                RUNNER_OBSERVATION, RUNNER_POLICY = None, None
        time.sleep(delay)


def docker_slot(profile, action):
    if profile not in PROFILES or action not in LIFECYCLE:
        raise ValueError("Unknown service template")
    policy = json.loads((ETC / "containers.json").read_text())[profile]
    image, network = policy["image"], policy["network"]
    if not re.fullmatch(r"[a-z0-9][a-z0-9./:_-]{0,180}@sha256:[a-f0-9]{64}", image) or not NETWORK.fullmatch(network):
        raise ValueError("Pinned local image and isolated network required")
    docker = "/usr/bin/docker"
    name = "jupiter-slot-" + profile
    label = "net.jupiterbd.collector.slot"
    def inspect(kind, key):
        result = command([docker, kind, "inspect", key])
        if result.returncode:
            if "no such" in result.stderr.lower():
                return None
            raise ValueError("Docker inspection failed")
        return json.loads(result.stdout)[0]
    existing = inspect("container", name)
    if existing and (existing["Config"]["Labels"].get(label) != profile or existing["Config"]["Image"] != image):
        raise ValueError("Unmanaged container or image mismatch")
    if action == "create":
        if existing:
            return
        net = inspect("network", network)
        if not net or net.get("Internal") is not True or net.get("Driver") != "bridge":
            raise ValueError("An isolated internal Docker bridge is required")
        args = ["create", "--pull=never", "--name", name, "--label", label+"="+profile,
                "--network", network, "--read-only", "--user", "65534:65534", "--cap-drop=ALL",
                "--security-opt", "no-new-privileges", "--pids-limit", "64", "--cpus", "0.5",
                "--memory", "128m", "--memory-swap", "128m", "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=8m",
                "--log-opt", "max-size=2m", "--log-opt", "max-file=2", image]
    elif not existing:
        if action == "remove":
            return
        raise ValueError("Create the instance first")
    else:
        args = [{"start":"start","stop":"stop","remove":"rm"}[action], name]
    if command([docker]+args).returncode:
        raise ValueError("Container operation failed")


def system_unit(profile, op):
    return f"{MARKER}\n[Unit]\nDescription=Collector isolated {profile} {op}\n[Service]\nType=oneshot\nTimeoutStartSec=45\nExecStart=/usr/bin/python3 -I -B {APP}/node.py --slot {profile} {op}\n"


def rules(policy=None):
    verbs = {unit:["start","stop","restart"] for unit in service_units(policy or {}).values()}
    verbs.update({unit:["start"] for unit in SLOTS})
    verbs.update({unit:["start"] for unit in VAULT.values()})
    return ('// ' + MARKER + '\npolkit.addRule(function(action, subject) {\n'
            + '  if (action.id !== "org.freedesktop.systemd1.manage-units" || subject.user !== ' + json.dumps(USER) + ') return;\n'
            + '  var allowed = ' + json.dumps(verbs, sort_keys=True) + ';\n'
            + '  var key = action.lookup("unit");\n'
            + '  if (Object.prototype.hasOwnProperty.call(allowed,key) && allowed[key].indexOf(action.lookup("verb")) >= 0) return polkit.Result.YES;\n});\n')


def install(cfg, offline=False, token_stdin=False):
    if os.geteuid() != 0:
        raise ValueError("Install once as the host administrator")
    origin(cfg["origin"])
    if not offline and str(UUID(cfg["node"])) != cfg["node"]:
        raise ValueError("Invalid node identity")
    if not Path("/usr/bin/pkcheck").exists() or not POLKIT.parent.is_dir():
        raise ValueError("Ubuntu polkit is required for scoped service control")
    for path in (ETC, APP):
        path.mkdir(mode=0o755, parents=True, exist_ok=True)
        if path.is_symlink() or path.stat().st_uid or path.stat().st_mode & 0o022:
            raise ValueError("Unsafe installation directory")
    # Serialize enrollment and permission installation, including retry after loss of the first reply.
    with (ETC / "install.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        config = ETC / "node.json"
        if config.exists():
            saved = json.loads(config.read_text())
            if offline:
                cfg["node"]=saved["node"]
            if any(saved[k] != cfg[k] for k in ("origin","node")):
                raise ValueError("This host is already bound to another node")
        else:
            if offline:
                cfg["node"]=str(uuid4())
            saved = {**cfg, "key": secrets.token_hex(32)}
            atomic(config, json.dumps(saved).encode(), 0o600)
        if not offline:
            try:
                rpc(cfg,saved["key"],{"op":"identify"})
            except ValueError as exc:
                if str(exc) != "ERP request rejected: 401":
                    raise
                ticket = sys.stdin.readline(66).rstrip("\n") if token_stdin else getpass.getpass("One-time enrollment token: ")
                if not HEX.fullmatch(ticket):
                    raise ValueError("Invalid enrollment token")
                rpc(cfg,ticket,{"op":"activate","key_hash":hashlib.sha256(saved["key"].encode()).hexdigest()})
        sysusers = Path("/etc/sysusers.d/jupiter-collector-node.conf")
        sysusers.parent.mkdir(parents=True,exist_ok=True)
        managed(sysusers,MARKER+'\nu '+USER+' - "ERP node management" /nonexistent /usr/sbin/nologin\n',0o644)
        subprocess.run(["/usr/bin/systemd-sysusers",str(sysusers)],check=True)
        agent = APP / "node.py"
        source=Path(__file__).read_text()
        marker="# INSERT_"+"SHARED_HOST_SENSORS"
        if marker in source:
            source=source.replace(marker,Path(__file__).with_name("oracle-host-health.py").read_text(),1)
        marker="# INSERT_"+"SHARED_SNMP_OBSERVER"
        if marker in source:
            source=source.replace(marker,Path(__file__).with_name("oracle-inspector-snmp.py").read_text(),1)
        managed(agent,source,0o644,marker='"""Independent collector management')
        for unit,(profile,op) in SLOTS.items():
            managed(UNITS / unit,system_unit(profile,op),0o644)
        if not (ETC/"policy.json").exists():
            atomic(ETC/"policy.json",b'{"diagnostic_networks":[],"slots":[]}\n',0o644)
        policy = local_policy()
        managed(POLKIT,rules(policy),0o644)
        observer = ETC / "runner-observer.json"
        observer_credential = ""
        if observer.exists():
            if observer.is_symlink() or observer.stat().st_uid != 0 or observer.stat().st_mode & 0o077 or observer.stat().st_size > 2048:
                raise ValueError("Root-owned private runner observer credential required")
            observer_credential = "LoadCredential=runner-observer.json:" + str(observer) + "\n"
        main = (MARKER+"\n[Unit]\nDescription=ERP node operations\nAfter=network-online.target\nWants=network-online.target\n"
                "[Service]\nUser="+USER+"\nLoadCredential=node.json:"+str(config)+"\n"
                +observer_credential+
                "ExecStart=/usr/bin/python3 -I -B "+str(agent)+" --run\n"
                "StateDirectory=jupiter-collector-node\nStateDirectoryMode=0700\nRestart=always\nRestartSec=15\n"
                "PrivateDevices=yes\nPrivateTmp=yes\nProtectSystem=strict\nProtectHome=yes\nProtectKernelTunables=yes\n"
                "ProtectKernelModules=yes\nProtectControlGroups=yes\nNoNewPrivileges=yes\nCapabilityBoundingSet=\n"
                "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\nUMask=0077\nMemoryMax=160M\nTasksMax=24\n"
                "[Install]\nWantedBy=multi-user.target\n")
        managed(UNITS/UNIT,main,0o644)
        for args in (["daemon-reload"],["enable","--now",UNIT],["restart",UNIT],["is-active","--quiet",UNIT]):
            subprocess.run([SYSTEMCTL]+args,check=True)
        if offline:
            print("Oracle host pairing ID for Ubuntu Collector:",saved["node"]+"."+hashlib.sha256(saved["key"].encode()).hexdigest())
        else:
            print("Node enrolled. Check the Ubuntu Collector page for its heartbeat.")


def approved_address(value, policy):
    addr=ipaddress.ip_address(value)
    if addr.is_loopback or addr.is_link_local or addr.is_multicast or addr.is_unspecified or addr.is_reserved or not isinstance(value,str):
        raise ValueError("Ineligible diagnostic target")
    for prefix in policy.get("diagnostic_networks",[]):
        net=ipaddress.ip_network(prefix,strict=True)
        if net.prefixlen and addr.version==net.version and addr in net:
            return str(addr)
    raise ValueError("Target outside local diagnostic policy")


def available(policy):
    ops=["start","stop","restart","rotate-logs","clean-cache"]
    if policy.get("diagnostic_networks"):
        ops.append("port-check")
        ops.extend(op for op in ("ping","traceroute") if shutil.which(op))
    if policy.get("slots") and (ETC/"containers.json").is_file() and Path("/usr/bin/docker").is_file():
        ops.extend("instance-"+op for op in LIFECYCLE)
    ops.extend(op for op,unit in VAULT.items() if (UNITS/unit).is_file())
    if (UNITS/"jupiter-oracle-deploy-now.service").is_file():
        ops.append("deploy-now")
    if read_ready(policy):
        ops.append("inspector-snmp-read")
    return ops


def read_ready(policy):
    # The listener remains running when the separately controlled polling worker
    # is stopped. Its capability then disappears, allowing a configured backup.
    if not callable(globals().get("observe")) or not (
            policy.get("diagnostic_networks") or policy.get("allow_public_snmp_v3") is True):
        return False
    return command([SYSTEMCTL,"is-active",SERVICES["collector"]]).stdout.strip()=="active"


def deliver_read_receipt(path, body, submit):
    try:
        response=submit(body)
    except ERPRequestError as error:
        if error.status!=409:
            raise
        path.unlink()
        return False
    if not isinstance(response,dict) or response.get("accepted") is not True:
        raise ValueError("Invalid read acknowledgment")
    path.unlink()
    return True


def read_cycle(policy, submit, state, binding):
    if not read_ready(policy):
        return
    receipt=state/"pending-inspector-read.json"
    if receipt.exists():
        saved=json.loads(receipt.read_text())
        if not isinstance(saved,dict) or type(saved.get("expires_ms")) is not int:
            raise ValueError("Invalid saved read receipt")
        if saved.get("binding")!=binding or saved["expires_ms"]<=int(time.time()*1000):
            receipt.unlink()
            return
        body=saved.get("body")
        if (not isinstance(body,dict) or body.get("op")!="inspector-ack" or not isinstance(body.get("device"),str)
                or body["device"].startswith("router:") or not isinstance(body.get("lease"),str)
                or set(body)-{"op","device","lease","result","sysName","sysObject","ticks"}):
            raise ValueError("Invalid saved read receipt")
        deliver_read_receipt(receipt,body,submit)
        return
    # Reuse the canonical fixed-scalar GET implementation; no operation queue,
    # RW credentials, arbitrary OIDs or command replay enters this path.
    for _ in range(4):
        if not read_ready(policy):
            return
        task=submit({"op":"inspector-poll"}).get("task")
        if not task:
            return
        if task.get("expires_ms",0)<=int(time.time()*1000):
            return
        try:
            result=observe(task,policy.get("diagnostic_networks",[]),policy.get("allow_public_snmp_v3") is True)
        except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
            result={"result":"invalid_reply"}
        body={"op":"inspector-ack","device":task["device"],"lease":task["lease"],
              **{key:result[key] for key in ("result","sysName","sysObject","ticks") if key in result}}
        if task["device"].startswith("router:"):
            # Keep existing router ACK semantics; only OLT/Switch supports exact recovery.
            try:
                submit(body)
            except ERPRequestError as error:
                if error.status==409:
                    return
                raise
            continue
        if task["expires_ms"]<=int(time.time()*1000):
            return
        # Save only the bounded observation, never the poll task or its credentials.
        atomic(receipt,json.dumps({"binding":binding,"expires_ms":task["expires_ms"],"body":body}).encode(),0o600)
        if not deliver_read_receipt(receipt,body,submit):
            return


def read_worker(cfg,state):
    failures=0
    while True:
        delay=30
        try:
            policy=json.loads((ETC/"policy.json").read_text())
            read_cycle(policy,lambda body:rpc(cfg,cfg["key"],body),state,[cfg["origin"],cfg["node"]])
            failures=0
        except (OSError,ValueError,TypeError,KeyError,http.client.HTTPException,subprocess.SubprocessError) as error:
            failures+=1
            delay=max(30,poll_delay(error,failures))
            print("Assigned read polling deferred",file=sys.stderr,flush=True)
        time.sleep(delay)


def installed_targets(policy):
    services=[key for key,unit in service_units(policy).items()
              if (runner_unit_state(runner_config(policy)) in ("active","inactive","failed") if key=="github-runner"
                  else command([SYSTEMCTL,"show","-p","LoadState","--value",unit]).stdout.strip()=="loaded")]
    slots=[key for key in PROFILES if key in policy.get("slots",[]) and (ETC/"containers.json").is_file()]
    return services+slots


def execute(job, policy, state):
    op,target=job["operation"],job["target"]
    if op not in available(policy):
        raise ValueError("Operation unavailable on host")
    units = service_units(policy)
    if op in ("start","stop","restart") and target in units:
        unit=units[target]
        if command([SYSTEMCTL,"show","-p","LoadState","--value",unit]).stdout.strip()!="loaded":
            raise ValueError("Service is not installed")
        if target == "github-runner":
            config = runner_config(policy)
            # The cached board never authorizes a disruptive service action.
            # Re-read the exact official runner immediately before execution.
            try:
                identity = runner_identity(config, runner_token())
            except (OSError, ValueError, TypeError, AttributeError, http.client.HTTPException):
                raise ValueError("Runner current state unavailable") from None
            state_now = runner_unit_state(config)
            if identity["busy"] or state_now not in ("active", "inactive", "failed"):
                raise ValueError("Runner busy or current state unavailable")
            if op in ("stop", "restart") and identity["status"] != "online":
                raise ValueError("Runner is not confirmed online")
            if op == "start" and state_now == "active":
                return True, "Runner service already active"
        result=command([SYSTEMCTL,"--no-ask-password",op,unit])
        active=command([SYSTEMCTL,"is-active",unit]).stdout.strip()
        return result.returncode==0 and active==("inactive" if op=="stop" else "active"),"service state "+active
    if op.startswith("instance-") and target in PROFILES and target in policy.get("slots",[]):
        unit=f"jupiter-slot-{target}-{op[9:]}.service"
        if unit not in SLOTS:
            raise ValueError("Unknown template")
        result=command([SYSTEMCTL,"--no-ask-password","start",unit],timeout=50)
        return result.returncode==0,"container action "+("completed" if result.returncode==0 else "failed")
    if op == "deploy-now" and target == "host":
        result=command([SYSTEMCTL,"--no-ask-password","--no-block","start","jupiter-oracle-deploy-now.service"])
        return result.returncode==0,"Deployment check queued" if result.returncode==0 else "Systemd rejected deployment check"
    if op == "port-check":
        address=approved_address(job.get("address"),policy)
        port=job.get("port")
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError("Device has no configured TCP management port")
        try:
            with socket.create_connection((address,port),timeout=3):
                return True,"TCP management port reachable"
        except OSError:
            return False,"TCP management port did not accept a connection"
    if op in ("ping","traceroute"):
        address=approved_address(job.get("address"),policy)
        args=["ping","-n","-c","3","-W","2",address] if op=="ping" else ["traceroute","-n","-m","12","-q","1","-w","1",address]
        result=command(args,timeout=20)
        lines=[re.sub(r"[^ -~]","",s)[:128] for s in result.stdout.splitlines()[:15]]
        return result.returncode==0,"\n".join(lines) or "No response"
    if op in VAULT and target=="host":
        result=command([SYSTEMCTL,"--no-ask-password","start",VAULT[op]],timeout=7250)
        return result.returncode==0,"Vault verification "+("passed" if result.returncode==0 else "failed")
    if target=="host" and op in ("rotate-logs","clean-cache"):
        file=state/"actions.log"
        if op=="rotate-logs" and file.is_file():
            os.replace(file,state/"actions.previous.log")
        if op=="clean-cache":
            (state/"actions.previous.log").unlink(missing_ok=True)
        return True,"Node action log rotated" if op=="rotate-logs" else "Old node action log removed"
    raise ValueError("Unknown local action")


def run_claim(job, policy, state, submit):
    if job["operation"] not in VAULT:
        return execute(job, policy, state)
    stopped = threading.Event()

    def report_health():
        while not stopped.wait(60):
            try:
                submit({"op": "heartbeat", "metrics": host_health(), "version": agent_version(), "operations": operations_snapshot(policy)})
            except (OSError, ValueError, http.client.HTTPException):
                continue

    worker = threading.Thread(target=report_health, daemon=True)
    worker.start()
    try:
        return execute(job, policy, state)
    finally:
        stopped.set()
        worker.join(15)


def forward_release_events(state, submit):
    for producer in ("qa","publish"):
        journal=Path("/var/lib/jupiter-oracle-"+producer)/"events.db"
        if not journal.is_file():
            continue
        cursor=state/("release-cursor-"+producer)
        seq=int(cursor.read_text()) if cursor.exists() else 0
        with sqlite3.connect(journal.as_uri()+"?mode=ro",uri=True,timeout=1) as db:
            rows=db.execute("SELECT seq,id,stamp,sha,stage,outcome,detail FROM events WHERE seq>? ORDER BY seq LIMIT 12",(seq,)).fetchall()
        for seq,identity,*data in rows:
            submit({"op":"deploy-event","id":identity,"event":"deploy "+" ".join(data).rstrip()})
            atomic(cursor,str(seq).encode(),0o600)


def agent_version():
    return hashlib.sha256(Path(__file__).read_bytes()).hexdigest()


def cycle(cfg,state):
    policy=local_policy()
    def submit(body):
        return rpc(cfg,cfg["key"],body)
    try:
        forward_release_events(state,submit)
    except (OSError,ValueError,http.client.HTTPException,sqlite3.Error):
        print("Deployment log delivery deferred",file=sys.stderr,flush=True)
    receipt=state/RECEIPT
    if receipt.exists():
        saved=json.loads(receipt.read_text())
        if saved["expires_ms"]<=int(time.time()*1000):
            receipt.unlink()
        else:
            submit(saved)
            receipt.unlink()
    job=submit({"op":"poll","capabilities":available(policy),"targets":installed_targets(policy),"metrics":host_health(),"version":agent_version(),"operations":operations_snapshot(policy)}).get("job")
    if not job:
        return
    if job["expires_ms"]<=int(time.time()*1000):
        return
    # Claims are single-delivery. Never execute a lost or ambiguous claim a second time.
    try:
        ok,summary=run_claim(job,policy,state,submit)
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
        ok,summary=False,"Action failed local checks or did not complete"
    body={"op":"ack","id":job["id"],"lease":job["lease"],"expires_ms":job["expires_ms"],"ok":ok,"result":summary[:2048]}
    atomic(receipt,json.dumps(body).encode(),0o600)
    submit(body)
    receipt.unlink()
    log=state/"actions.log"
    if log.exists() and log.stat().st_size>65536:
        os.replace(log,state/"actions.previous.log")
    with log.open("a") as out:
        print(job["id"],job["operation"],"passed" if ok else "failed",file=out)


def main():
    args=argparse.ArgumentParser()
    choices=args.add_mutually_exclusive_group(required=True)
    choices.add_argument("--install",nargs=2,metavar=("ERP_ORIGIN","NODE_ID"))
    choices.add_argument("--prepare",metavar="ERP_ORIGIN")
    choices.add_argument("--slot",nargs=2,metavar=("PROFILE","ACTION"))
    choices.add_argument("--run",action="store_true")
    args.add_argument("--token-stdin",action="store_true")
    opts=args.parse_args()
    if opts.token_stdin and not opts.install:
        args.error("--token-stdin requires --install")
    if opts.install:
        install(dict(zip(("origin","node"),opts.install)),token_stdin=opts.token_stdin)
    elif opts.prepare:
        install({"origin":opts.prepare},offline=True)
    elif opts.slot:
        docker_slot(*opts.slot)
    else:
        cfg=json.loads((Path(os.environ["CREDENTIALS_DIRECTORY"])/"node.json").read_text())
        state=Path(os.environ["STATE_DIRECTORY"])
        # Slow device reads never block management commands or health reporting.
        threading.Thread(target=read_worker,args=(cfg,state),daemon=True).start()
        threading.Thread(target=observation_worker,daemon=True).start()
        failures=0
        while True:
            delay=poll_delay()
            try:
                cycle(cfg,state)
                failures=0
            except (OSError,ValueError,KeyError,TypeError,http.client.HTTPException,subprocess.SubprocessError) as error:
                failures+=1
                delay=poll_delay(error,failures)
                if isinstance(error,ERPRequestError) and error.status in (401,403):
                    print("ERP enrollment unavailable. Verify this node in Collector & Nodes; retry backed off.",file=sys.stderr,flush=True)
                else:
                    print("ERP poll unavailable",file=sys.stderr,flush=True)
            time.sleep(delay)


if __name__=="__main__":
    main()
