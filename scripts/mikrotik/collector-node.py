#!/usr/bin/env python3
"""Independent collector management service for one enrolled node on Ubuntu."""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import fcntl
import getpass
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import ssl
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import quote, urlencode, urlsplit
from uuid import UUID, uuid4

ETC = Path("/etc/jupiter-collector-node")
APP = Path("/usr/local/lib/jupiter-collector-node")
UNIT = "jupiter-collector-node.service"
USER = "jupiter-collector-node"
SERVICES = {"collector": "jupiterbd-oracle-host.service", "chr": "mikrotik-chr.service",
            "messaging-bridge": "jupiter-collector-bridge.service", "genieacs": "jupiter-genieacs.service"}
# ACS startup includes database/authentication health gates. A restart can spend
# both the stack's 150-second stop budget and its 420-second start budget.
GENIEACS_SERVICE_TIMEOUTS = {"start": 450, "stop": 180, "restart": 600}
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
CPE_OPERATIONS = ("cpe-inspect", "cpe-reboot", "cpe-wifi")
CPE_RECEIPT_PREFIX = "pending-cpe-receipt-"
# INSERT_SHARED_HOST_SENSORS


def origin(value):
    url = urlsplit(value)
    if (url.scheme != "https" or not url.hostname or url.netloc != url.hostname
            or url.path or url.query or url.fragment or not re.fullmatch(r"[a-z0-9.-]+", url.hostname)):
        raise ValueError("An HTTPS ERP origin is required")
    return url.hostname


def rpc(cfg, key, body):
    connection = http.client.HTTPSConnection(origin(cfg["origin"]), timeout=12)
    try:
        data = json.dumps({"node": cfg["node"], **body}).encode()
        connection.request("POST", "/api/collector/node", body=data,
                           headers={"Content-Type": "application/json", "Authorization": "Bearer " + key})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError("ERP request rejected: " + str(response.status))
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


def rules():
    verbs = {unit:["start","stop","restart"] for unit in SERVICES.values()}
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
        managed(agent,source,0o644,marker='"""Independent collector management')
        managed(POLKIT,rules(),0o644)
        for unit,(profile,op) in SLOTS.items():
            managed(UNITS / unit,system_unit(profile,op),0o644)
        if not (ETC/"policy.json").exists():
            atomic(ETC/"policy.json",b'{"diagnostic_networks":[],"slots":[]}\n',0o644)
        main = (MARKER+"\n[Unit]\nDescription=ERP node operations\nAfter=network-online.target\nWants=network-online.target\n"
                "[Service]\nUser="+USER+"\nLoadCredential=node.json:"+str(config)+"\n"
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


def cpe_base_url(value):
    if not isinstance(value, str) or len(value) > 1024 or re.search(r"[\x00-\x20\x7f]", value):
        raise ValueError("Invalid ACS endpoint")
    url = urlsplit(value)
    if (url.scheme not in ("https", "http") or not url.hostname or url.username is not None
            or url.password is not None or url.query or url.fragment
            or url.hostname.endswith(".") or not 1 <= (url.port or (443 if url.scheme == "https" else 80)) <= 65535
            or not re.fullmatch(r"(?:/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*/?", url.path)
            or any(part in (".", "..") for part in url.path.split("/"))):
        raise ValueError("Invalid ACS endpoint")
    try:
        ipaddress.ip_address(url.hostname)
    except ValueError:
        if not re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?", url.hostname):
            raise ValueError("Invalid ACS hostname")
    return value.rstrip("/")


def cpe_policy(policy):
    value = policy.get("customer_router_support")
    if not isinstance(value, dict) or value.get("enabled") is not True:
        return None
    urls = value.get("acs_urls")
    if not isinstance(urls, list) or not 1 <= len(urls) <= 16:
        raise ValueError("An approved ACS endpoint is required")
    result = {**value, "acs_urls": [cpe_base_url(url) for url in urls]}
    if type(value.get("allow_loopback_http", False)) is not bool:
        raise ValueError("Invalid local ACS policy")
    for raw in result["acs_urls"]:
        url = urlsplit(raw)
        if url.scheme == "http":
            try:
                allowed = ipaddress.ip_address(url.hostname).is_loopback
            except ValueError:
                allowed = False
            if not allowed or value.get("allow_loopback_http") is not True:
                raise ValueError("Unencrypted ACS requires explicitly approved loopback")
    limits = {"max_jobs_per_cycle": (8, 1, 128), "concurrency": (2, 1, 8),
              "request_timeout_seconds": (8, 1, 20), "task_timeout_ms": (4000, 500, 15000),
              "reboot_verify_seconds": (20, 0, 90), "verify_interval_seconds": (2, 1, 10),
              "max_inform_age_seconds": (300, 30, 3600), "max_cycle_seconds": (30, 5, 120)}
    for key, (default, low, high) in limits.items():
        number = value.get(key, default)
        if type(number) is not int or not low <= number <= high:
            raise ValueError("Invalid bounded ACS policy")
        result[key] = number
    if result["task_timeout_ms"] >= result["request_timeout_seconds"] * 1000:
        raise ValueError("ACS task timeout must be shorter than HTTP timeout")
    return result


def cpe_endpoint_allowed(acs, policy):
    url = cpe_base_url(acs.get("url"))
    if url not in policy["acs_urls"]:
        raise ValueError("ACS endpoint is not approved on this node")
    for key in ("username", "password"):
        value = acs.get(key)
        if (not isinstance(value, str) or not 1 <= len(value) <= 512
                or re.search(r"[\x00-\x1f\x7f]", value) or key == "username" and ":" in value):
            raise ValueError("Protected ACS authentication is required")
    return urlsplit(url)


def cpe_request(acs, policy, method, suffix, payload=None):
    """Send only to a locally approved endpoint; pin a checked DNS result and keep TLS SNI."""
    url = cpe_endpoint_allowed(acs, policy)
    port = url.port or (443 if url.scheme == "https" else 80)
    resolved = socket.getaddrinfo(url.hostname, port, type=socket.SOCK_STREAM)
    addresses = []
    for family, _, _, _, address in resolved:
        ip = ipaddress.ip_address(address[0])
        effective = getattr(ip, "ipv4_mapped", None) or ip
        if (effective.is_unspecified or effective.is_link_local or effective.is_multicast
                or effective.is_reserved and not effective.is_loopback
                or url.scheme == "http" and not effective.is_loopback):
            raise ValueError("ACS DNS result is outside the allowed transport")
        if family in (socket.AF_INET, socket.AF_INET6):
            addresses.append(str(ip))
    if not addresses:
        raise ValueError("ACS address unavailable")
    timeout = policy["request_timeout_seconds"]
    if url.scheme == "https":
        connection = http.client.HTTPSConnection(url.hostname, port, timeout=timeout,
                                                 context=ssl.create_default_context())
    else:
        connection = http.client.HTTPConnection(url.hostname, port, timeout=timeout)
    # HTTPSConnection still verifies the configured hostname, but cannot resolve it again.
    connection._create_connection = lambda _address, timeout=timeout, source_address=None, **_: socket.create_connection(
        (addresses[0], port), timeout=timeout, source_address=source_address)
    headers = {"Accept": "application/json", "Authorization": "Basic " + base64.b64encode(
        (acs["username"] + ":" + acs["password"]).encode()).decode()}
    body = None if payload is None else json.dumps(payload, separators=(",", ":")).encode()
    if body is not None:
        if len(body) > 4096:
            raise ValueError("ACS request too large")
        headers["Content-Type"] = "application/json"
    try:
        connection.request(method, url.path.rstrip("/") + suffix, body=body, headers=headers)
        response = connection.getresponse()
        raw = response.read(131073)
        if len(raw) > 131072:
            raise ValueError("ACS response too large")
        if not 200 <= response.status < 300:
            # No redirects, raw provider errors, authentication headers or task bodies in logs.
            raise ValueError("ACS request was rejected")
        return response.status, json.loads(raw) if raw else None
    finally:
        connection.close()


def cpe_parameter(document, path):
    current = document
    for part in path.split("."):
        if not isinstance(current, dict) or part not in current:
            return None
        current = current[part]
    return current


def cpe_value(document, path):
    value = cpe_parameter(document, path)
    return value.get("_value") if isinstance(value, dict) else None


def cpe_wifi_paths(value):
    value = value if isinstance(value, dict) else {}
    ssid, password = value.get("ssid_path", ""), value.get("password_path", "")
    if not isinstance(ssid, str) or not isinstance(password, str):
        raise ValueError("Invalid WiFi profile")
    old = r"InternetGatewayDevice\.LANDevice\.[1-9][0-9]{0,3}\.WLANConfiguration\.[1-9][0-9]{0,3}"
    modern = r"Device\.WiFi\."
    if re.fullmatch(old + r"\.SSID", ssid):
        base = ssid[:-5]
        valid = re.fullmatch(re.escape(base) + r"\.PreSharedKey\.[1-9][0-9]{0,3}\.(?:KeyPassphrase|PreSharedKey)", password)
    elif re.fullmatch(modern + r"SSID\.[1-9][0-9]{0,3}\.SSID", ssid):
        valid = re.fullmatch(modern + r"AccessPoint\.[1-9][0-9]{0,3}\.Security\.(?:KeyPassphrase|PreSharedKey)", password)
    else:
        valid = False
    if not valid:
        raise ValueError("Unsupported WiFi parameter profile")
    return ssid, password


def cpe_timestamp(value):
    if not isinstance(value, str) or len(value) > 64:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.timestamp() if parsed.tzinfo is not None else None
    except ValueError:
        return None


def cpe_snapshot(cpe, policy, request=cpe_request, allow_stale=False, fresh_since=None):
    device = cpe.get("device_id")
    if not isinstance(device, str) or not 1 <= len(device) <= 512 or re.search(r"[\x00-\x1f\x7f]", device):
        raise ValueError("Invalid ACS device mapping")
    fields = ["_id", "_deviceId", "_lastInform"]
    for root in ("Device", "InternetGatewayDevice"):
        fields.extend(root + ".DeviceInfo." + name for name in
                      ("SerialNumber", "Manufacturer", "ProductClass", "SoftwareVersion", "UpTime"))
    wifi = cpe.get("wifi")
    configured_wifi = isinstance(wifi, dict) and bool(wifi.get("ssid_path") or wifi.get("password_path"))
    ssid_path, password_path = cpe_wifi_paths(wifi) if configured_wifi else ("", "")
    if ssid_path:
        # Request only writable metadata. Do not fetch the current SSID or WiFi password.
        fields.extend((ssid_path + "._writable", password_path + "._writable"))
    query = urlencode({"query": json.dumps({"_id": device}, separators=(",", ":")), "projection": ",".join(fields)})
    status, result = request(cpe["acs"], policy, "GET", "/devices/?" + query)
    if status != 200 or not isinstance(result, list) or len(result) != 1 or not isinstance(result[0], dict) or result[0].get("_id") != device:
        raise ValueError("Mapped ACS device is unavailable")
    row = result[0]
    identity = row.get("_deviceId") if isinstance(row.get("_deviceId"), dict) else {}
    root = "Device" if cpe_value(row, "Device.DeviceInfo.SerialNumber") is not None else "InternetGatewayDevice"
    cpe["_device_root"] = root
    def field(name):
        result = cpe_value(row, root + ".DeviceInfo." + name)
        if result is None:
            result = identity.get("_" + name)
        return result
    serial, manufacturer, product = field("SerialNumber"), field("Manufacturer"), field("ProductClass")
    clean = lambda value: isinstance(value, str) and 0 < len(value) <= 160 and not re.search(r"[\x00-\x1f\x7f]", value)
    def brand(value):
        compact = re.sub(r"[^a-z0-9]", "", value.casefold()) if isinstance(value, str) else ""
        if compact == "tplink" or compact.startswith("tplinktechnolog"):
            return "tplink"
        if compact == "tenda" or compact.startswith("shenzhentendatechnolog"):
            return "tenda"
        return ""
    expected_brand = brand(cpe.get("expected_manufacturer"))
    if (not clean(serial) or serial != cpe.get("expected_serial") or not clean(manufacturer)
            or expected_brand not in ("tplink", "tenda") or brand(manufacturer) != expected_brand
            or cpe.get("expected_product_class") and product != cpe["expected_product_class"]):
        raise ValueError("ACS device identity does not match the approved customer mapping")
    inform = cpe_timestamp(row.get("_lastInform"))
    age = time.time() - inform if inform is not None else None
    if not allow_stale and (age is None or age < -30 or age > policy["max_inform_age_seconds"]):
        raise ValueError("No recent authenticated CPE contact")
    if fresh_since is not None:
        for name in ("SerialNumber", "Manufacturer"):
            leaf = cpe_parameter(row, root + ".DeviceInfo." + name)
            stamp = cpe_timestamp(leaf.get("_timestamp")) if isinstance(leaf, dict) else None
            if stamp is None or not fresh_since - 2 <= stamp <= time.time() + 30:
                raise ValueError("Fresh CPE identity response was not confirmed")
    uptime = field("UpTime")
    if type(uptime) is not int or not 0 <= uptime <= 0xffffffff:
        uptime = None
    sw = field("SoftwareVersion")
    writable = lambda path: isinstance(cpe_parameter(row, path), dict) and cpe_parameter(row, path).get("_writable") is True
    ssid_writable = bool(ssid_path and writable(ssid_path))
    password_writable = bool(password_path and writable(password_path))
    evidence = {"state": "verified", "serial": serial, "manufacturer": manufacturer,
                "last_inform": row["_lastInform"], "wifi": {"ssid_path": ssid_path, "password_path": password_path,
                "ssid_writable": ssid_writable, "password_writable": password_writable},
                "capabilities": {"reboot": True, "wifi": ssid_writable and password_writable}}
    if clean(product):
        evidence["product_class"] = product
    if clean(sw):
        evidence["firmware"] = sw
    if uptime is not None:
        evidence["uptime"] = uptime
    return evidence


def cpe_cancel_task(cpe, policy, task_id, request):
    """Cancel only the exact returned task for the exact mapped device; never retry a write."""
    query = urlencode({"query": json.dumps({"_id": task_id, "device": cpe["device_id"]}, separators=(",", ":")),
                       "projection": "_id,device,name"})
    path = "/tasks/?" + query
    status, tasks = request(cpe["acs"], policy, "GET", path)
    if status != 200 or not isinstance(tasks, list) or len(tasks) != 1 or tasks[0].get("_id") != task_id or tasks[0].get("device") != cpe["device_id"]:
        return False
    request(cpe["acs"], policy, "DELETE", "/tasks/" + quote(task_id, safe=""))
    status, remaining = request(cpe["acs"], policy, "GET", path)
    return status == 200 and remaining == []


def cpe_post_task(cpe, policy, task, request, expires_ms):
    suffix = "/devices/" + quote(cpe["device_id"], safe="") + "/tasks?" + urlencode({
        "timeout": policy["task_timeout_ms"], "connection_request": ""})
    try:
        expiry = datetime.fromtimestamp(expires_ms / 1000, timezone.utc).isoformat().replace("+00:00", "Z")
        status, result = request(cpe["acs"], policy, "POST", suffix, {**task, "expiry": expiry})
    except (OSError, ValueError, TypeError, http.client.HTTPException):
        return False, "ACS task outcome is uncertain; automatic retry is disabled", {"state": "uncertain"}
    task_id = result.get("_id") if isinstance(result, dict) else None
    valid_task = isinstance(task_id, str) and bool(re.fullmatch(r"[a-f0-9]{24}", task_id))
    evidence = {"task_id": task_id} if valid_task else {}
    if status == 202:
        cancelled = False
        if valid_task:
            try:
                cancelled = cpe_cancel_task(cpe, policy, task_id, request)
            except (OSError, ValueError, TypeError, http.client.HTTPException):
                pass
        evidence["state"] = "pending_cancelled" if cancelled else "uncertain"
        return False, ("ACS queued then cancelled; execution remains unconfirmed" if cancelled else
                       "ACS task outcome is uncertain; inspect the tracked task before another action"), evidence
    if status != 200:
        return False, "ACS task execution was not confirmed", {**evidence, "state": "uncertain"}
    return True, "CPE acknowledged task", evidence


def cpe_authorized(job, policy, authorize):
    approval = authorize(job)
    if not isinstance(approval, dict) or approval.get("authorized") is not True:
        raise ValueError("Customer support authorization was revoked")
    expires = min(job["expires_ms"], approval.get("expires_ms", 0))
    # Leave time to cancel a 202 before expiry. An ambiguous write is never reissued.
    if expires - int(time.time() * 1000) <= policy["request_timeout_seconds"] * 4000:
        raise ValueError("Insufficient support-session time for safe dispatch")
    return expires


def cpe_execute(job, policy, authorize, request=cpe_request, pause=time.sleep):
    """An active user job only. The result contains evidence, never credentials or WiFi values."""
    operation, cpe = job.get("operation"), job.get("cpe")
    if operation not in CPE_OPERATIONS or not isinstance(cpe, dict):
        raise ValueError("Unsupported customer router action")
    cpe_endpoint_allowed(cpe.get("acs", {}), policy)
    if type(job.get("expires_ms")) is not int or job["expires_ms"] <= int(time.time() * 1000):
        raise ValueError("Customer support session expired")
    # Cached identity chooses the exact mapped root; it does not authorize a write.
    cpe_authorized(job, policy, authorize)
    cpe_snapshot(cpe, policy, request, allow_stale=True)
    expires = cpe_authorized(job, policy, authorize)
    refreshed = time.time()
    fresh, summary, receipt = cpe_post_task(cpe, policy, {"name": "getParameterValues", "parameterNames": [
        cpe["_device_root"] + ".DeviceInfo." + name for name in
        ("SerialNumber", "Manufacturer", "ProductClass", "SoftwareVersion", "UpTime")]}, request, expires)
    if not fresh:
        return False, summary, receipt
    observed = cpe_snapshot(cpe, policy, request, fresh_since=refreshed)
    if operation in ("cpe-inspect", "cpe-wifi") and observed["wifi"]["ssid_path"]:
        # GenieACS built-in refresh requests only writable metadata for the two exact leaves.
        # Do not use an invented getParameterNames NBI task or download password values.
        expires = cpe_authorized(job, policy, authorize)
        read, summary, receipt = cpe_post_task(cpe, policy, {"name": "provisions", "provisions": [
            ["refresh", path, 1, False, "writable"] for path in
            (observed["wifi"]["ssid_path"], observed["wifi"]["password_path"])]}, request, expires)
        if not read:
            return False, summary, receipt
        observed = cpe_snapshot(cpe, policy, request, fresh_since=refreshed)
    if operation == "cpe-inspect":
        return True, "CPE identity and supported parameters verified", observed
    task = {"name": "reboot"}
    if operation == "cpe-wifi":
        ssid_path, password_path = cpe_wifi_paths(cpe.get("wifi"))
        wifi = cpe["wifi"]
        if not observed["capabilities"]["wifi"]:
            raise ValueError("Configured WiFi parameters are not writable")
        values = []
        if "ssid" in wifi:
            value = wifi["ssid"]
            if not isinstance(value, str) or not 1 <= len(value.encode()) <= 32 or re.search(r"[\x00-\x1f\x7f]", value):
                raise ValueError("Invalid SSID")
            values.append([ssid_path, value, "xsd:string"])
        if "password" in wifi:
            value = wifi["password"]
            if not isinstance(value, str) or not (re.fullmatch(r"[\x20-\x7e]{8,63}", value) or re.fullmatch(r"[0-9a-fA-F]{64}", value)):
                raise ValueError("Invalid WiFi password")
            values.append([password_path, value, "xsd:string"])
        if not values:
            raise ValueError("No WiFi change requested")
        task = {"name": "setParameterValues", "parameterValues": values}
    expires = cpe_authorized(job, policy, authorize)
    dispatched = time.time()
    done, summary, receipt = cpe_post_task(cpe, policy, task, request, expires)
    if not done:
        return False, summary, receipt
    evidence = {**observed, **receipt, "state": "acknowledged"}
    if operation == "cpe-wifi":
        return True, "CPE acknowledged WiFi change; password was not read back", evidence
    deadline = min(dispatched + policy["reboot_verify_seconds"], expires / 1000)
    uptime_requested = False
    while time.time() + policy["request_timeout_seconds"] < deadline:
        pause(policy["verify_interval_seconds"])
        try:
            after = cpe_snapshot(cpe, policy, request)
        except (OSError, ValueError, TypeError, http.client.HTTPException):
            continue
        if cpe_timestamp(after["last_inform"]) > max(dispatched, cpe_timestamp(observed["last_inform"])) and not uptime_requested:
            uptime_requested = True
            # A normal Inform need not contain UpTime. Read it once after return; never reboot again.
            try:
                expires = cpe_authorized(job, policy, authorize)
                read, _, _ = cpe_post_task(cpe, policy, {"name": "getParameterValues", "parameterNames": [
                    cpe["_device_root"] + ".DeviceInfo.UpTime"]}, request, expires)
                if read:
                    after = cpe_snapshot(cpe, policy, request)
            except (OSError, ValueError, TypeError, http.client.HTTPException):
                pass
        uptime = after.get("uptime")
        elapsed = time.time() - dispatched
        if (cpe_timestamp(after["last_inform"]) > max(dispatched, cpe_timestamp(observed["last_inform"])) and type(uptime) is int
                and type(observed.get("uptime")) is int and uptime <= elapsed + 5
                and uptime < observed["uptime"]):
            return True, "Reboot acknowledged and CPE return verified", {**after, **receipt, "state": "verified",
                "uptime_before": observed["uptime"], "last_inform_before": observed["last_inform"]}
    return True, "Reboot acknowledged; CPE return has not yet been verified", evidence


def cpe_receipts(state, submit):
    for path in sorted(state.glob(CPE_RECEIPT_PREFIX + "*.json"))[:128]:
        body = json.loads(path.read_text())
        submit(body)
        path.unlink()


def drain_cpe(policy, state, submit):
    try:
        local = cpe_policy(policy)
    except (ValueError, TypeError):
        return False
    if not local:
        return False
    cpe_receipts(state, submit)
    first = submit({"op": "cpe-poll", "capability": "genieacs-v1"})
    first_job = first.get("job")
    if not first_job:
        return False
    limits = first.get("limits", {})
    for key, high in (("concurrency", 10), ("batch_size", 10000)):
        if type(limits.get(key)) is not int or not 1 <= limits[key] <= high:
            raise ValueError("Valid ERP support limits are required")
    budget = min(local["max_jobs_per_cycle"], limits["batch_size"])
    concurrency = min(local["concurrency"], limits["concurrency"], budget)
    started = time.monotonic()
    claimed, lock, stopped = 1, threading.Lock(), threading.Event()
    def run_job(job):
        # No payload/secret is persisted. Only the terminal, sanitized receipt is durable.
        try:
            ok, summary, evidence = cpe_execute(job, local, lambda action: submit({
                "op": "cpe-authorize", "id": action["id"], "lease": action["lease"]}))
        except (OSError, ValueError, TypeError, KeyError, http.client.HTTPException):
            ok, summary, evidence = False, "Customer router action failed identity, policy or connectivity checks", {"state": "failed"}
        body = {"op": "cpe-ack", "id": job["id"], "lease": job["lease"], "expires_ms": job["expires_ms"],
                "ok": ok, "result": summary, "evidence": evidence}
        if str(UUID(job["id"])) != job["id"]:
            raise ValueError("Invalid CPE action identity")
        path = state / (CPE_RECEIPT_PREFIX + job["id"] + ".json")
        atomic(path, json.dumps(body, separators=(",", ":")).encode(), 0o600)
        submit(body)
        path.unlink()
    def worker():
        nonlocal claimed
        while not stopped.is_set():
            with lock:
                if claimed >= budget or time.monotonic() - started >= local["max_cycle_seconds"]:
                    return
                claimed += 1
            job = submit({"op": "cpe-poll", "capability": "genieacs-v1"}).get("job")
            if not job:
                stopped.set()
                return
            run_job(job)
    def first_worker():
        run_job(first_job)
        worker()
    def run_workers():
        with ThreadPoolExecutor(max_workers=concurrency) as pool:
            futures = [pool.submit(first_worker)] + [pool.submit(worker) for _ in range(concurrency - 1)]
            for future in futures:
                future.result()
    with_host_heartbeat(run_workers, submit)
    return not stopped.is_set()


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
    try:
        if cpe_policy(policy):
            ops.extend(CPE_OPERATIONS)
    except (ValueError, TypeError):
        pass
    return ops


def installed_targets(policy):
    services=[key for key,unit in SERVICES.items() if command([SYSTEMCTL,"show","-p","LoadState","--value",unit]).stdout.strip()=="loaded"]
    slots=[key for key in PROFILES if key in policy.get("slots",[]) and (ETC/"containers.json").is_file()]
    return services+slots


def execute(job, policy, state):
    op,target=job["operation"],job["target"]
    if op not in available(policy):
        raise ValueError("Operation unavailable on host")
    if op in ("start","stop","restart") and target in SERVICES:
        unit=SERVICES[target]
        if command([SYSTEMCTL,"show","-p","LoadState","--value",unit]).stdout.strip()!="loaded":
            raise ValueError("Service is not installed")
        timeout=GENIEACS_SERVICE_TIMEOUTS[op] if target=="genieacs" else 35
        result=command([SYSTEMCTL,"--no-ask-password",op,unit],timeout=timeout)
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


def with_host_heartbeat(action, submit):
    stopped = threading.Event()

    def report_health():
        while not stopped.wait(60):
            try:
                submit({"op": "heartbeat", "metrics": host_health(), "version": agent_version()})
            except (OSError, ValueError, http.client.HTTPException):
                continue

    worker = threading.Thread(target=report_health, daemon=True)
    worker.start()
    try:
        return action()
    finally:
        stopped.set()
        worker.join(15)


def run_claim(job, policy, state, submit):
    long_service=job.get("target")=="genieacs" and job["operation"] in GENIEACS_SERVICE_TIMEOUTS
    if job["operation"] not in VAULT and not long_service:
        return execute(job, policy, state)
    return with_host_heartbeat(lambda: execute(job, policy, state), submit)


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
    policy=json.loads((ETC/"policy.json").read_text())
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
    job=submit({"op":"poll","capabilities":available(policy),"targets":installed_targets(policy),"metrics":host_health(),"version":agent_version()}).get("job")
    if not job:
        return drain_cpe(policy, state, submit)
    if job["expires_ms"]<=int(time.time()*1000):
        return drain_cpe(policy, state, submit)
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
    return drain_cpe(policy, state, submit)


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
        while True:
            busy = False
            try:
                busy = cycle(cfg,state)
            except (OSError,ValueError,KeyError,TypeError,http.client.HTTPException,subprocess.SubprocessError):
                print("ERP poll unavailable",file=sys.stderr,flush=True)
            # Drain an active, bounded backlog promptly; an empty queue retains idle pacing.
            time.sleep(1 if busy else 20)


if __name__=="__main__":
    main()
