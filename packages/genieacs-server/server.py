#!/usr/bin/env python3
"""One-time, operator-run GenieACS installation; daily lifecycle uses Collector.

No shell commands, host package installs, firewall edits, router changes, or
database deletion. Use --plan / --preflight before --setup. All secrets remain
under the root-only configuration directory and never appear in receipts.
"""
import argparse
import base64
import contextlib
import fcntl
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import platform
import re
import secrets
import shutil
import socket
import ssl
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import urlopen
from uuid import UUID, uuid4

APP = Path("/usr/local/lib/jupiter-genieacs")
ETC = Path("/etc/jupiter-genieacs")
STATE = Path("/var/lib/jupiter-genieacs")
UNIT = Path("/etc/systemd/system/jupiter-genieacs.service")
NODE_POLICY = Path("/etc/jupiter-collector-node/policy.json")
DOCKER = ["/usr/bin/docker", "--host", "unix:///var/run/docker.sock"]
PROJECT = "jupiter-genieacs"
LABEL = "net.jupiterbd.genieacs.owner"
MARKER = "# Managed Jupiter GenieACS service schema 1"
ASSETS = ("server.py", "Dockerfile", "runtime.cjs", "device-auth.cjs", "images.lock.json")
DEFAULTS = {"schema": 1, "cwmp_bind": "127.0.0.1", "cwmp_port": 7547,
            "nbi_port": 7557, "cwmp_workers": 1, "nbi_workers": 1,
            "mongo_memory_mb": 1024, "service_memory_mb": 256,
            "minimum_free_memory_mb": 2048, "minimum_free_disk_mb": 8192}


class SetupError(Exception):
    pass


def require(ok, message):
    if not ok:
        raise SetupError(message)


def config(value):
    require(isinstance(value, dict), "Configuration must be an object")
    required = set(DEFAULTS) | {"deployment_id", "erp_origin", "acs_url", "tls_cert", "tls_key"}
    require(set(value) == required, "Configuration fields do not match schema 1")
    require(value["schema"] == 1 and type(value["schema"]) is int, "Unsupported configuration schema")
    result = dict(value)
    require(isinstance(value["deployment_id"], str), "Deployment identity required")
    try:
        require(str(UUID(value["deployment_id"])) == value["deployment_id"], "Invalid deployment identity")
    except (ValueError, AttributeError):
        raise SetupError("Invalid deployment identity") from None
    for name in ("erp_origin", "acs_url"):
        raw = value[name]
        require(isinstance(raw, str) and len(raw) <= 512 and not re.search(r"[\s\x00-\x1f\x7f]", raw), "Invalid HTTPS address")
        try:
            url = urlsplit(raw)
            require(url.scheme == "https" and url.hostname and not url.username and not url.password
                    and not url.query and not url.fragment and url.path in ("", "/")
                    and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}", url.hostname)
                    and 1 <= (url.port or 443) <= 65535, "Use an HTTPS origin without credentials or a path")
        except ValueError:
            raise SetupError("Invalid HTTPS address") from None
        result[name] = raw.rstrip("/")
    for name, low, high in (("cwmp_port", 1, 65535), ("nbi_port", 1024, 65535),
                            ("cwmp_workers", 1, 8), ("nbi_workers", 1, 8),
                            ("mongo_memory_mb", 512, 32768), ("service_memory_mb", 256, 4096),
                            ("minimum_free_memory_mb", 1024, 131072), ("minimum_free_disk_mb", 4096, 1048576)):
        require(type(value[name]) is int and low <= value[name] <= high, "Invalid bounded setting: " + name)
    require(value["cwmp_port"] != value["nbi_port"], "CWMP and NBI host ports must differ")
    require((urlsplit(result["acs_url"]).port or 443) == value["cwmp_port"], "ACS URL must use the configured CWMP port")
    try:
        bind = ipaddress.ip_address(value["cwmp_bind"])
        require(bind.version == 4 and not bind.is_multicast and not bind.is_link_local, "Choose a host IPv4 bind address")
    except (ValueError, TypeError):
        raise SetupError("Choose a host IPv4 bind address") from None
    for key in ("tls_cert", "tls_key"):
        require(isinstance(value[key], str) and Path(value[key]).is_absolute()
                and len(value[key]) <= 1024 and not re.search(r"[\s\x00-\x1f\x7f]", value[key]), "Invalid TLS file path")
    required_memory = value["mongo_memory_mb"] + 3 * value["service_memory_mb"] + 128
    require(value["minimum_free_memory_mb"] >= required_memory, "Free-memory floor must cover the configured service limits")
    return result


def protected_file(path, private=False):
    """Resolve intentional certificate links, then reject writable/unowned paths."""
    path = Path(path)
    resolved = path.resolve(strict=True)
    info = resolved.stat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
            "A root-owned regular file is required: " + str(path))
    if private:
        require(not info.st_mode & 0o077, "Private host file must have mode 0600: " + str(path))
    for parent in resolved.parents:
        info = parent.stat()
        require(info.st_uid == 0 and not info.st_mode & 0o022, "Unsafe host directory: " + str(parent))
    return resolved


def root_directory(path, shared=False):
    if not path.exists():
        path.mkdir(mode=0o755 if shared else 0o700, parents=True)
    require(not path.is_symlink() and path.is_dir() and path.stat().st_uid == 0
            and not path.stat().st_mode & (0o022 if shared else 0o077), "Protected managed directory required: " + str(path))
    if shared:
        # Container uid1000 traverses the bind-mounted directory. Its host parent
        # ETC remains mode0700, so this grants no unprivileged host access.
        require(path.parent == ETC, "A shared directory must be inside the private configuration directory")
        path.chmod(0o755)


def atomic(path, data, mode=0o600):
    require(not path.is_symlink(), "Refusing a symbolic-link output")
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            os.fchmod(out.fileno(), mode)
            out.write(data if isinstance(data, bytes) else data.encode())
            out.flush()
            os.fsync(out.fileno())
        os.replace(name, path)
        with contextlib.ExitStack() as _:
            directory = os.open(path.parent, os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
    finally:
        Path(name).unlink(missing_ok=True)


def private_new(path, data):
    """Publish a credential receipt without ever replacing another file."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as output:
        output.write(data.encode())
        output.flush()
        os.fsync(output.fileno())


def run(argv, *, stdin=None, timeout=45, allow_failure=False):
    # Docker always addresses the local daemon. No shell and no user-provided
    # executable, env-file, compose path, or arbitrary command is accepted.
    env = dict(os.environ)
    for key in ("DOCKER_HOST", "DOCKER_CONTEXT", "COMPOSE_FILE", "COMPOSE_PROJECT_NAME", "COMPOSE_PROFILES"):
        env.pop(key, None)
    try:
        result = subprocess.run(argv, input=stdin, capture_output=True, text=True,
                                timeout=timeout, env=env, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise SetupError("Required local command unavailable or timed out: " + Path(argv[0]).name) from None
    require(allow_failure or result.returncode == 0,
            "Local command failed: " + Path(argv[0]).name + "; inspect the host service log")
    return result


def read_config(path):
    protected_file(path, private=True)
    require(Path(path).stat().st_size <= 8192, "Configuration is too large")
    return config(json.loads(Path(path).read_text()))


def load_lock(source):
    value = json.loads((source / "images.lock.json").read_text())
    require(value.get("schema") == 1, "Invalid image lock")
    for name in ("node", "mongo", "nginx"):
        require(re.fullmatch(r"docker.io/library/" + name + r"@sha256:[a-f0-9]{64}", value[name]["pinned_image"]),
                "Only the locked official image is supported")
        require({p["architecture"] for p in value[name]["platforms"]} >= {"amd64", "arm64"}, "Missing supported architecture")
    g = value["genieacs"]
    require(g["version"] == "1.2.16" and g["tarball"] == "https://registry.npmjs.org/genieacs/-/genieacs-1.2.16.tgz"
            and g["sha256"] == "9b404aa81b94bff39158ebfde0c3b5c795a8eb307cd8e334f301a151c0056352", "Unexpected GenieACS source")
    return value


def plan(cfg):
    return {"schema": 1, "deployment_id": cfg["deployment_id"], "erp_origin": cfg["erp_origin"],
            "cwmp": {"url": cfg["acs_url"], "bind": cfg["cwmp_bind"], "port": cfg["cwmp_port"],
                     "tls_required": True, "unenrolled_devices": "denied"},
            "nbi": {"url": "http://127.0.0.1:" + str(cfg["nbi_port"]), "authentication": "required"},
            "services": ["mongo", "seed", "cwmp", "nbi", "proxy"], "ui_enabled": False,
            "fs_enabled": False, "systemd_unit": UNIT.name, "persistent_database": True,
            "free_memory_floor_mb": cfg["minimum_free_memory_mb"], "free_disk_floor_mb": cfg["minimum_free_disk_mb"],
            "router_commands": 0, "firewall_changes": 0, "host_package_installs": 0}


def compose(cfg, lock, image):
    require(re.fullmatch(r"sha256:[a-f0-9]{64}", image), "Built application image digest required")
    def mount(source, target):
        return {"type": "bind", "source": str(source), "target": target, "read_only": True,
                "bind": {"create_host_path": False}}
    labels = {LABEL: cfg["deployment_id"]}
    log = {"driver": "local", "options": {"max-size": "5m", "max-file": "3"}}
    app = {"image": image, "pull_policy": "never", "user": "1000:1000", "init": True,
           "read_only": True, "cap_drop": ["ALL"], "security_opt": ["no-new-privileges:true"],
           "pids_limit": 128, "mem_limit": str(cfg["service_memory_mb"]) + "m", "cpus": 1,
           "tmpfs": ["/tmp:rw,noexec,nosuid,nodev,size=32m"], "logging": log,
           "labels": labels, "environment": {"JUPITER_ACS_DEPLOYMENT_ID": cfg["deployment_id"],
               "GENIEACS_CWMP_WORKER_PROCESSES": str(cfg["cwmp_workers"]),
               "GENIEACS_NBI_WORKER_PROCESSES": str(cfg["nbi_workers"])},
           "volumes": [mount(ETC / "secrets/mongo-app-password", "/run/secrets/mongo-app-password"),
                       mount(ETC / "enrollment", "/run/jupiter")],
           "networks": ["database", "egress"]}
    services = {}
    services["mongo"] = {"image": lock["mongo"]["pinned_image"], "pull_policy": "never",
        "restart": "unless-stopped", "labels": labels, "logging": log,
        "security_opt": ["no-new-privileges:true"], "pids_limit": 256, "cpus": 2,
        "mem_limit": str(cfg["mongo_memory_mb"]) + "m", "networks": ["database"],
        "command": ["mongod", "--auth", "--bind_ip_all", "--wiredTigerCacheSizeGB", "0.25"],
        "environment": {"MONGO_INITDB_ROOT_USERNAME": "root", "MONGO_INITDB_ROOT_PASSWORD_FILE": "/run/secrets/mongo-root-password"},
        "volumes": ["database:/data/db", "database-config:/data/configdb",
                    mount(ETC / "secrets/mongo-root-password", "/run/secrets/mongo-root-password")],
        "healthcheck": {"test": ["CMD", "mongosh", "--quiet", "--eval",
            "try { const p=require('fs').readFileSync('/run/secrets/mongo-root-password','utf8').trim();"
            " const c=new Mongo('mongodb://root:'+encodeURIComponent(p)+'@127.0.0.1:27017/admin');"
            " const a=c.getDB('admin'); const o=a.runCommand({getCmdLineOpts:1});"
            " quit(o.ok===1 && o.parsed.security.authorization==='enabled' && a.runCommand({ping:1}).ok===1 ? 0 : 1);"
            " } catch (_) { quit(1); }"],
                        "interval": "10s", "timeout": "5s", "retries": 12, "start_period": "20s"}}
    for role in ("seed", "cwmp", "nbi"):
        service = json.loads(json.dumps(app))
        service["command"] = [role]
        service["depends_on"] = {"mongo": {"condition": "service_healthy"}}
        if role == "seed":
            service["networks"] = ["database"]
            service["volumes"].append(mount(ETC / "secrets/mongo-root-password", "/run/secrets/mongo-root-password"))
        else:
            service["restart"] = "unless-stopped"
            service["healthcheck"] = {"test": ["CMD", "node", "/opt/jupiter/runtime.cjs", "health", role],
                                      "interval": "30s", "timeout": "15s", "retries": 3, "start_period": "20s"}
        if role == "cwmp":
            service["ports"] = [{"target": 7547, "published": str(cfg["cwmp_port"]), "host_ip": cfg["cwmp_bind"], "protocol": "tcp"}]
            service["environment"].update({"GENIEACS_CWMP_SSL_CERT": "/run/secrets/cwmp-cert.pem",
                                             "GENIEACS_CWMP_SSL_KEY": "/run/secrets/cwmp-key.pem"})
            service["volumes"] += [mount(ETC / "tls/cert.pem", "/run/secrets/cwmp-cert.pem"),
                                     mount(ETC / "tls/key.pem", "/run/secrets/cwmp-key.pem")]
        services[role] = service
    services["proxy"] = {"image": lock["nginx"]["pinned_image"], "pull_policy": "never",
        "entrypoint": ["nginx", "-g", "daemon off;"], "restart": "unless-stopped",
        "user": "101:101", "read_only": True, "cap_drop": ["ALL"], "security_opt": ["no-new-privileges:true"],
        "pids_limit": 32, "mem_limit": "64m", "cpus": 0.5, "labels": labels, "logging": log,
        "tmpfs": ["/tmp:rw,noexec,nosuid,nodev,size=16m"], "networks": ["egress"],
        "ports": [{"target": 7557, "published": str(cfg["nbi_port"]), "host_ip": "127.0.0.1", "protocol": "tcp"}],
        "depends_on": {"nbi": {"condition": "service_healthy"}},
        "volumes": [mount(ETC / "nginx.conf", "/etc/nginx/nginx.conf"),
                    mount(ETC / "secrets/nbi.htpasswd", "/run/secrets/nbi.htpasswd")]}
    return {"name": PROJECT, "services": services,
            "networks": {"database": {"internal": True, "labels": labels}, "egress": {"labels": labels}},
            "volumes": {"database": {"labels": labels}, "database-config": {"labels": labels}}}


NGINX = """worker_processes 1;
pid /tmp/nginx.pid;
error_log /dev/stderr warn;
events { worker_connections 128; }
http {
  access_log off;
  client_body_temp_path /tmp/client_body;
  proxy_temp_path /tmp/proxy;
  client_max_body_size 16k;
  client_body_timeout 15s;
  server {
    listen 7557;
    server_name _;
    auth_basic "Collector ACS API";
    auth_basic_user_file /run/secrets/nbi.htpasswd;
    location / {
      proxy_pass http://nbi:7557;
      proxy_http_version 1.1;
      proxy_set_header Connection "";
      proxy_set_header Authorization "";
      proxy_connect_timeout 5s;
      proxy_read_timeout 25s;
      proxy_send_timeout 15s;
      proxy_next_upstream off;
    }
  }
}
"""


def unit_text():
    return (MARKER + "\n[Unit]\nDescription=Managed GenieACS router server\nRequires=docker.service\n"
            "After=docker.service network-online.target\nWants=network-online.target\n"
            "[Service]\nType=oneshot\nRemainAfterExit=yes\nUMask=0077\n"
            "ExecStart=/usr/bin/python3 -I -B " + str(APP / "server.py") + " --start\n"
            "ExecStop=/usr/bin/python3 -I -B " + str(APP / "server.py") + " --stop\n"
            "TimeoutStartSec=420\nTimeoutStopSec=150\n[Install]\nWantedBy=multi-user.target\n")


def preflight(cfg, installing=False):
    require(platform.system() == "Linux" and platform.machine() in ("aarch64", "arm64", "x86_64"), "Supported Linux ARM64/AMD64 host required")
    require(Path("/run/systemd/system").is_dir(), "A systemd host is required")
    require(Path(DOCKER[0]).is_file(), "Provision Docker through the existing approved host installation")
    version = run(DOCKER + ["compose", "version", "--short"]).stdout.strip().lstrip("v")
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:[-+].*)?", version)
            and tuple(map(int, version.split("-")[0].split("+")[0].split(".")[:2])) >= (2, 20), "Docker Compose 2.20+ is required")
    run(DOCKER + ["info", "--format", "{{.OSType}}"])
    memory = re.search(r"^MemAvailable:\s+(\d+) kB$", Path("/proc/meminfo").read_text(), re.M)
    require(memory and int(memory[1]) // 1024 >= cfg["minimum_free_memory_mb"], "Insufficient currently available memory")
    require(shutil.disk_usage("/var/lib").free // (1024 * 1024) >= cfg["minimum_free_disk_mb"], "Insufficient available disk space")
    cert, key = protected_file(cfg["tls_cert"]), protected_file(cfg["tls_key"], private=True)
    require(cert.stat().st_size <= 65536 and key.stat().st_size <= 16384, "TLS files are too large")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    try:
        context.load_cert_chain(str(cert), str(key))
    except (ssl.SSLError, OSError):
        raise SetupError("TLS certificate and private key must be a matching usable pair") from None
    hostname = urlsplit(cfg["acs_url"]).hostname
    # Device trust is separately tested on the actual router; validate hostname
    # and expiration here without inventing a public/private CA trust decision.
    option = "-checkip" if re.fullmatch(r"\d+\.\d+\.\d+\.\d+", hostname) else "-checkhost"
    run(["/usr/bin/openssl", "x509", "-in", str(cert), "-noout", option, hostname])
    run(["/usr/bin/openssl", "x509", "-in", str(cert), "-noout", "-checkend", "86400"])
    if installing and not (ETC / "compose.json").exists():
        for address, port in ((cfg["cwmp_bind"], cfg["cwmp_port"]), ("127.0.0.1", cfg["nbi_port"])):
            with socket.socket() as probe:
                try:
                    probe.bind((address, port))
                except OSError:
                    raise SetupError("Configured host address/port is unavailable") from None
    return {**plan(cfg), "host_architecture": platform.machine(), "compose_version": version,
            "resource_check": "passed", "tls_pair_and_name": "passed", "router_compatibility": "not_tested"}


def compose_command(*args, timeout=60, allow_failure=False):
    return run(DOCKER + ["compose", "--project-name", PROJECT, "--file", str(ETC / "compose.json"), *args],
               timeout=timeout, allow_failure=allow_failure)


def assert_ownership(cfg):
    result = run(DOCKER + ["ps", "-a", "--filter", "label=com.docker.compose.project=" + PROJECT, "--format", "{{.ID}}"], timeout=10)
    ids = result.stdout.split()
    if ids:
        records = json.loads(run(DOCKER + ["inspect", *ids], timeout=10).stdout)
        require(all(row.get("Config", {}).get("Labels", {}).get(LABEL) == cfg["deployment_id"] for row in records),
                "A different deployment owns this Compose project")
    for suffix in ("database", "database-config"):
        result = run(DOCKER + ["volume", "inspect", PROJECT + "_" + suffix], timeout=10, allow_failure=True)
        if result.returncode == 0:
            rows = json.loads(result.stdout)
            require(rows and all(row.get("Labels", {}).get(LABEL) == cfg["deployment_id"] for row in rows),
                    "A different deployment owns the persistent database volume")
        else:
            require("no such volume" in result.stderr.lower(), "Cannot verify persistent volume ownership")


def bootstrap_secrets(cfg):
    for directory in (ETC / "secrets", ETC / "tls"):
        root_directory(directory)
    root_directory(ETC / "enrollment", shared=True)
    # The parent is root-only on the host. Individual bind-mounted secret files
    # are readable by their one unprivileged container, never copied into images.
    for name in ("mongo-root-password", "mongo-app-password", "nbi-password"):
        destination = ETC / "secrets" / name
        if not destination.exists():
            atomic(destination, secrets.token_urlsafe(48) + "\n", 0o444)
        require(re.fullmatch(r"[A-Za-z0-9_-]{64}\n?", destination.read_text()) is not None, "Unexpected existing secret format")
    auth = ETC / "secrets/nbi.htpasswd"
    if not auth.exists():
        password = (ETC / "secrets/nbi-password").read_text().strip()
        hashed = run(["/usr/bin/openssl", "passwd", "-6", "-stdin"], stdin=password + "\n").stdout.strip()
        require(hashed.startswith("$6$") and len(hashed) < 200, "Could not derive API password verifier")
        atomic(auth, "erp:" + hashed + "\n", 0o444)
    enrollment = ETC / "enrollment/enrollments.json"
    if not enrollment.exists():
        atomic(enrollment, '{"schema":1,"devices":{}}\n', 0o444)
    atomic(ETC / "tls/cert.pem", Path(cfg["tls_cert"]).read_bytes(), 0o444)
    atomic(ETC / "tls/key.pem", Path(cfg["tls_key"]).read_bytes(), 0o444)
    receipt = {"acs_url": "http://127.0.0.1:" + str(cfg["nbi_port"]), "username": "erp",
               "password": (ETC / "secrets/nbi-password").read_text().strip()}
    atomic(ETC / "erp-connector.private.json", json.dumps(receipt, indent=2) + "\n")


def download_source(lock, destination):
    expected = lock["genieacs"]
    if destination.exists():
        data = destination.read_bytes()
    else:
        with urlopen(expected["tarball"], timeout=30) as response:
            data = response.read(2 * 1024 * 1024 + 1)
    require(len(data) == expected["bytes"] and hashlib.sha256(data).hexdigest() == expected["sha256"], "GenieACS release checksum mismatch")
    # Validate archive members before Docker's tar extraction.
    import io
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        members = archive.getmembers()
        require(sum(m.size for m in members) <= 16 * 1024 * 1024, "Unexpected release size")
        require(all(m.name.startswith("package/") and ".." not in Path(m.name).parts
                    and (m.isfile() or m.isdir()) for m in members), "Unsafe release archive")
    atomic(destination, data)


def install(cfg, source, release_preparation_lock=lambda: None):
    preflight(cfg, installing=True)
    lock = load_lock(source)
    assert_ownership(cfg)
    if NODE_POLICY.exists():
        protected_file(NODE_POLICY)
        merge_policy(json.loads(NODE_POLICY.read_text()), cfg)
    if UNIT.exists():
        protected_file(UNIT)
        require(MARKER in UNIT.read_text() and (ETC / "installation.json").is_file(), "An unmanaged service unit already exists")
    saved = ETC / "config.json"
    if saved.exists():
        require(read_config(saved) == cfg, "Use the existing configuration; configuration replacement needs reviewed maintenance")
    provenance = {"schema": 1, "deployment_id": cfg["deployment_id"],
                  "files": {name: hashlib.sha256((source / name).read_bytes()).hexdigest() for name in ASSETS}}
    installed = ETC / "installation.json"
    if installed.exists():
        protected_file(installed, private=True)
        require(json.loads(installed.read_text()) == provenance,
                "A different installer revision owns this installation; use a reviewed backup/update procedure")
    else:
        require(all(not directory.exists() or directory.is_dir() and not any(directory.iterdir())
                    for directory in (APP, STATE)), "An unmanaged application or state directory already exists")
        require(all(path.name in ("install.lock", "operation.lock", "config.json") for path in ETC.iterdir()),
                "Unmanaged files exist in the configuration directory")
        atomic(installed, json.dumps(provenance, indent=2) + "\n")
    for directory in (APP, STATE):
        root_directory(directory)
    if not saved.exists():
        atomic(saved, json.dumps(cfg, indent=2) + "\n")
    bootstrap_secrets(cfg)
    for name in ASSETS:
        destination = APP / name
        if destination.resolve() != (source / name).resolve():
            atomic(destination, (source / name).read_bytes(), 0o644)
    build = STATE / "build"
    root_directory(build)
    for name in ("Dockerfile", "runtime.cjs", "device-auth.cjs"):
        atomic(build / name, (source / name).read_bytes(), 0o644)
    if not (build / "genieacs.tgz").exists() and (source / "genieacs.tgz").is_file():
        atomic(build / "genieacs.tgz", (source / "genieacs.tgz").read_bytes())
    download_source(lock, build / "genieacs.tgz")
    for name in ("node", "mongo", "nginx"):
        run(DOCKER + ["pull", lock[name]["pinned_image"]], timeout=600)
    tag = "jupiter-genieacs:1.2.16-" + hashlib.sha256(b"".join((build / n).read_bytes() for n in ("Dockerfile", "runtime.cjs", "device-auth.cjs"))).hexdigest()[:16]
    run(DOCKER + ["build", "--pull=false", "--build-arg", "NODE_IMAGE=" + lock["node"]["pinned_image"],
                  "--tag", tag, str(build)], timeout=1200)
    image = run(DOCKER + ["image", "inspect", "--format", "{{.Id}}", tag]).stdout.strip()
    atomic(ETC / "compose.json", json.dumps(compose(cfg, lock, image), indent=2) + "\n")
    atomic(ETC / "nginx.conf", NGINX, 0o444)
    compose_command("config", "--quiet")
    # The actual service activation must pass all container/readiness and proxy
    # authentication gates before installation is reported as ready.
    atomic(UNIT, unit_text(), 0o644)
    run(["/usr/bin/systemctl", "daemon-reload"])
    # Only the service-specific unit is enabled; no ERP release/deploy operation.
    run(["/usr/bin/systemctl", "enable", UNIT.name])
    release_preparation_lock()
    run(["/usr/bin/systemctl", "restart", UNIT.name], timeout=450)
    status(cfg, enforce=True)
    merge_node_policy(cfg)
    return {"installed": True, "ready": True,
            "routers_enrolled": len(json.loads((ETC / "enrollment/enrollments.json").read_text())["devices"]),
            "connector_credentials_file": str(ETC / "erp-connector.private.json"),
            "collector_policy": "merged if an existing root-owned policy was present",
            "erp_agent_release_required": True}


def start(cfg):
    assert_ownership(cfg)
    try:
        compose_command("up", "-d", "--pull", "never", "--wait", "--wait-timeout", "100", "mongo", timeout=120)
        compose_command("run", "--rm", "--no-deps", "seed", timeout=30)
        compose_command("up", "-d", "--pull", "never", "--wait", "--wait-timeout", "70", "cwmp", "nbi", "proxy", timeout=100)
        status(cfg, enforce=True)
    except Exception:
        compose_command("stop", "--timeout", "15", "cwmp", "nbi", "proxy", timeout=60, allow_failure=True)
        raise


def status(cfg, enforce=False):
    assert_ownership(cfg)
    result = compose_command("ps", "--all", "--format", "json")
    raw = result.stdout.strip()
    rows = json.loads(raw) if raw.startswith("[") else [json.loads(line) for line in raw.splitlines() if line]
    view = [{"service": row.get("Service"), "state": row.get("State"), "health": row.get("Health", "")} for row in rows]
    by_name = {row["service"]: row for row in view}
    ready = all(by_name.get(role, {}).get("state") == "running" for role in ("mongo", "cwmp", "nbi", "proxy"))
    ready = ready and all(by_name[role]["health"] == "healthy" for role in ("mongo", "cwmp", "nbi"))
    if ready:
        credentials = json.loads((ETC / "erp-connector.private.json").read_text())
        def get(auth=False):
            connection = http.client.HTTPConnection("127.0.0.1", cfg["nbi_port"], timeout=5)
            try:
                headers = {} if not auth else {"Authorization": "Basic " + base64.b64encode((credentials["username"] + ":" + credentials["password"]).encode()).decode()}
                connection.request("GET", '/devices/?query=%7B%22_id%22%3A%22%22%7D&projection=_id', headers=headers)
                response = connection.getresponse()
                body = response.read(4097)
                return response.status, body
            finally:
                connection.close()
        denied, _ = get()
        accepted, body = get(True)
        ready = denied == 401 and accepted == 200 and len(body) <= 4096 and json.loads(body) == []
    if enforce:
        require(ready, "ACS health or API authentication gate failed; endpoints remain unready")
    return {"ready": ready, "services": view, "router_acceptance": "not_tested"}


def merge_policy(existing, cfg):
    require(isinstance(existing, dict), "Existing Collector policy is invalid")
    endpoint = "http://127.0.0.1:" + str(cfg["nbi_port"])
    previous = existing.get("customer_router_support")
    desired = {"enabled": True, "acs_urls": [endpoint], "allow_loopback_http": True,
               "concurrency": 2, "max_jobs_per_cycle": 8, "request_timeout_seconds": 8,
               "task_timeout_ms": 4000, "reboot_verify_seconds": 20, "max_cycle_seconds": 30}
    if previous is not None:
        require(isinstance(previous, dict) and previous.get("enabled") is True
                and previous.get("allow_loopback_http") is True and endpoint in previous.get("acs_urls", []),
                "Existing customer-router policy differs; preserve it and review the intended change")
        return existing
    return {**existing, "customer_router_support": desired}


def merge_node_policy(cfg):
    if not NODE_POLICY.exists():
        atomic(ETC / "collector-policy-fragment.json", json.dumps(merge_policy({}, cfg), indent=2) + "\n")
        return
    protected_file(NODE_POLICY)
    old = NODE_POLICY.read_bytes()
    updated = merge_policy(json.loads(old), cfg)
    if updated != json.loads(old):
        atomic(ETC / "collector-policy.before.json", old)
        atomic(NODE_POLICY, json.dumps(updated, indent=2) + "\n", 0o644)


def validate_registry(data):
    require(isinstance(data, dict) and set(data) == {"schema", "devices"} and type(data["schema"]) is int
            and data["schema"] == 1 and isinstance(data["devices"], dict) and len(data["devices"]) <= 10000,
            "Invalid or full enrollment registry")
    for key, entry in data["devices"].items():
        require(isinstance(key, str) and 1 <= len(key) <= 512 and re.fullmatch(r"(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+", key)
                and isinstance(entry, dict) and set(entry) == {"password"}
                and isinstance(entry["password"], str) and re.fullmatch(r"[A-Za-z0-9_-]{32,128}", entry["password"]),
                "Invalid enrollment record")
    return data


def enroll(device_id, output):
    require(isinstance(device_id, str) and 1 <= len(device_id) <= 512
            and re.fullmatch(r"(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+", device_id), "Enter the exact verified GenieACS device ID")
    output = output or ETC / ("device-" + hashlib.sha256(device_id.encode()).hexdigest()[:16] + ".private.json")
    require(Path(output).is_absolute() and not Path(output).exists(), "Choose a new absolute private enrollment-output filename")
    parent = Path(output).parent
    require(parent.is_dir() and not parent.is_symlink() and parent.stat().st_uid == 0
            and not parent.stat().st_mode & 0o077, "Enrollment output requires an existing root-only parent directory")
    path = ETC / "enrollment/enrollments.json"
    require(path.stat().st_size <= 8 * 1024 * 1024, "Enrollment registry exceeds the size limit")
    data = validate_registry(json.loads(path.read_text()))
    require(len(data["devices"]) < 10000, "Enrollment registry is full")
    require(device_id not in data["devices"], "Device is already enrolled; credentials were not changed")
    password = secrets.token_urlsafe(48)
    data["devices"][device_id] = {"password": password}
    cfg = read_config(ETC / "config.json")
    credential = {"acs_url": cfg["acs_url"], "username": device_id, "password": password, "device_id": device_id}
    # Save the private delivery receipt first. Retrying never rotates an enrolled
    # device, and the directory bind makes the atomic registry update visible.
    private_new(Path(output), json.dumps(credential, indent=2) + "\n")
    atomic(path, json.dumps(data, separators=(",", ":")) + "\n", 0o444)
    return {"enrolled": True, "credential_file": str(output), "router_settings_applied": False}


def wizard():
    value = {**DEFAULTS, "deployment_id": str(uuid4())}
    for name, prompt in (("erp_origin", "Existing ERP HTTPS origin"), ("acs_url", "Router-facing ACS HTTPS origin, including port"),
                         ("tls_cert", "Existing trusted TLS full-chain certificate path"), ("tls_key", "Matching TLS private-key path")):
        value[name] = input(prompt + ": ").strip()
    value["cwmp_bind"] = input("Host IPv4 to bind CWMP [127.0.0.1]: ").strip() or "127.0.0.1"
    value["cwmp_port"] = urlsplit(value["acs_url"]).port or 443
    value["nbi_port"] = int(input("Collector-only API loopback port [7557]: ").strip() or "7557")
    return config(value)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    for flag in ("plan", "preflight", "setup", "start", "stop", "status"):
        group.add_argument("--" + flag, action="store_true")
    group.add_argument("--enroll", metavar="VERIFIED_DEVICE_ID")
    parser.add_argument("--config", type=Path, default=ETC / "config.json")
    parser.add_argument("--credential-output", type=Path)
    args = parser.parse_args()
    if args.plan:
        print(json.dumps(plan(config(json.loads(args.config.read_text()))), indent=2))
        return
    require(os.geteuid() == 0, "One-time host setup must be run by the authorized host administrator")
    if args.preflight:
        print(json.dumps(preflight(read_config(args.config)), indent=2))
        return
    root_directory(ETC)
    # Setup owns a separate lock for the entire installation. Its preparation
    # also owns operation.lock, released immediately before systemd starts the
    # fixed unit (whose child process needs that operation lock).
    install_handle = None
    if args.setup:
        install_lock = ETC / "install.lock"
        require(not install_lock.is_symlink(), "Invalid installation lock")
        install_handle = install_lock.open("a")
        fcntl.flock(install_handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    lockfile = ETC / "operation.lock"
    require(not lockfile.is_symlink(), "Invalid operation lock")
    with lockfile.open("a") as lockfile_handle:
        fcntl.flock(lockfile_handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.setup:
            require(sys.stdin.isatty() or args.config.exists(), "Use a reviewed private configuration file for noninteractive setup")
            cfg = read_config(args.config) if args.config.exists() else wizard()
            result = install(cfg, Path(__file__).resolve().parent,
                             lambda: fcntl.flock(lockfile_handle, fcntl.LOCK_UN))
        elif args.enroll:
            result = enroll(args.enroll, args.credential_output)
        else:
            cfg = read_config(ETC / "config.json")
            if args.start:
                start(cfg)
                result = {"ready": True}
            elif args.stop:
                assert_ownership(cfg)
                compose_command("stop", "--timeout", "20", timeout=80)
                result = {"stopped": True, "database_preserved": True}
            else:
                result = status(cfg)
        print(json.dumps(result, indent=2))
    if install_handle is not None:
        install_handle.close()


if __name__ == "__main__":
    try:
        main()
    except (SetupError, ValueError, KeyError, OSError, ssl.SSLError) as error:
        # Never echo arbitrary provider responses, secrets or configuration data.
        message = str(error) if isinstance(error, SetupError) else "Configuration or host operation failed"
        print(json.dumps({"ok": False, "reason": message}), file=sys.stderr)
        sys.exit(1)
