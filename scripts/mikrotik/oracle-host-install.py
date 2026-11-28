#!/usr/bin/env python3
"""Root-only installer embedded in the administrator's one-time host download.

INSTALL_PAYLOAD is supplied as base64 JSON by the browser helper. No runtime
environment variable changes paths or enables a test escape. Tests import this
module and explicitly replace filesystem/systemd functions in memory.
"""
import base64
import getpass
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import ssl
import stat
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

ROOT = Path("/")
OWNER_UID = 0
UNIT = "jupiterbd-oracle-host.service"
MARKER = "jupiterbd-oracle-host-installer-v1"
ENV = "/etc/jupiterbd/mikrotik-oracle.env"
CONFIG = "/etc/jupiterbd/oracle-host.json"
RECEIPT = "/etc/jupiterbd/oracle-host-installation.json"
UNIT_PATH = "/etc/systemd/system/" + UNIT
NETWORKS = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10")))


class InstallError(Exception):
    pass


def disk(path):
    value = Path(path)
    if not value.is_absolute() or ".." in value.parts:
        raise InstallError("invalid_local_path")
    return ROOT.joinpath(*value.parts[1:])


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def check_path(path, *, directory=False, private=False, optional=False):
    current = ROOT
    for part in path.relative_to(ROOT).parts[:-1]:
        current = current / part
        if not current.exists() and not current.is_symlink():
            if optional:
                return None
            raise InstallError("missing_parent_directory")
        info = current.lstat()
        if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_uid != OWNER_UID or info.st_mode & 0o022:
            raise InstallError("unsafe_parent_directory")
    if not path.exists() and not path.is_symlink():
        if optional:
            return None
        raise InstallError("missing_required_file")
    info = path.lstat()
    if (stat.S_ISLNK(info.st_mode) or (not stat.S_ISDIR(info.st_mode) if directory else not stat.S_ISREG(info.st_mode))
            or info.st_uid != OWNER_UID or info.st_mode & (0o077 if private else 0o022)):
        raise InstallError("unsafe_file_ownership_or_mode")
    return info


def mkdir(path, mode=0o700):
    current = ROOT
    for part in path.relative_to(ROOT).parts:
        current = current / part
        if not current.exists() and not current.is_symlink():
            current.mkdir(mode=mode)
            current.chmod(mode)
        check_path(current, directory=True)


def read(path, *, private=False, optional=False, limit=2 * 1024 * 1024):
    info = check_path(path, private=private, optional=optional)
    if info is None:
        return None
    if info.st_size > limit:
        raise InstallError("existing_file_too_large")
    return path.read_bytes()


def atomic(path, raw, mode):
    check_path(path.parent, directory=True)
    check_path(path, optional=True)
    fd, temporary = tempfile.mkstemp(prefix=".oracle-new-", dir=path.parent)
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, "wb") as handle:
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def systemctl(*args, required=True):
    try:
        result = subprocess.run(["/usr/bin/systemctl", "--no-pager", "--no-ask-password", *args],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                text=True, timeout=45, check=False)
    except (OSError, subprocess.SubprocessError):
        raise InstallError("systemd_unavailable") from None
    if len(result.stdout) > 4096 or required and result.returncode != 0:
        raise InstallError("selected_service_operation_failed")
    return result.returncode, result.stdout.strip()


def host_preflight():
    if os.geteuid() != OWNER_UID or sys.version_info < (3, 10):
        raise InstallError("run_with_sudo_python310_or_later")
    code, version = systemctl("--version")
    match = re.match(r"systemd ([0-9]+)", version)
    if code != 0 or not match or int(match.group(1)) < 247:
        raise InstallError("systemd247_or_later_required")
    check_path(disk("/usr/bin/python3"), optional=True) if not disk("/usr/bin/python3").is_symlink() else None
    # Existing receiver, OLT and switch processes are never modified. An old
    # Oracle test watcher needs an explicit handover, rather than duplicate ACKs.
    proc = disk("/proc")
    if proc.is_dir():
        for item in proc.iterdir():
            if not item.name.isdigit():
                continue
            try:
                raw = (item / "cmdline").read_bytes()[:16384]
            except (FileNotFoundError, ProcessLookupError):
                continue
            except OSError:
                raise InstallError("cannot_check_existing_test_processes") from None
            words = raw.split(b"\0")
            if b"--sync-test" in words and any(w.endswith(b"/oracle-api-ssl-probe.py") for w in words):
                raise InstallError("existing_manual_oracle_test_requires_handover")


def hidden_legacy_key():
    try:
        with open("/dev/tty", "w") as terminal:
            value = getpass.getpass("Existing Oracle configuration key (hidden): ", stream=terminal)
    except (OSError, EOFError, KeyboardInterrupt):
        raise InstallError("existing_key_required_run_interactively") from None
    return value.strip()


def key_for_install(raw_key, legacy):
    existing = read(disk(ENV), private=True, optional=True, limit=4096)
    current = None
    if existing is not None:
        try:
            lines = [line.strip() for line in existing.decode("ascii").splitlines() if line.strip() and not line.lstrip().startswith("#")]
        except UnicodeError:
            raise InstallError("existing_key_file_invalid") from None
        if len(lines) != 1 or not re.fullmatch(r"JUPITER_ORACLE_CONFIG_TOKEN=[0-9a-f]{64}", lines[0]):
            raise InstallError("existing_key_file_invalid")
        current = lines[0].split("=", 1)[1]
    if raw_key is None:
        if legacy is not True:
            raise InstallError("invalid_legacy_key_contract")
        selected = current or hidden_legacy_key()
    else:
        if legacy is not False or not isinstance(raw_key, str) or not re.fullmatch(r"[0-9a-f]{64}", raw_key):
            raise InstallError("invalid_embedded_key")
        selected = raw_key
        if current is not None and current != selected:
            raise InstallError("existing_key_differs_no_rotation_performed")
    if not isinstance(selected, str) or not re.fullmatch(r"[0-9a-f]{64}", selected):
        raise InstallError("invalid_existing_key")
    return selected, existing


def validate_input(value):
    if not isinstance(value, dict) or set(value) != {"origin", "oracle_key", "key_from_existing_host_required", "policy", "launcher", "bundle"}:
        raise InstallError("invalid_installer_payload")
    origin = value.get("origin")
    if not isinstance(origin, str) or any(c.isspace() for c in origin):
        raise InstallError("invalid_erp_origin")
    url = urlsplit(origin)
    if (url.scheme != "https" or not url.hostname or url.username is not None or url.password is not None
            or url.path or url.query or url.fragment or origin != "https://" + url.netloc):
        raise InstallError("invalid_erp_origin")
    _ = url.port
    policy = value.get("policy")
    if (not isinstance(policy, dict) or not {"private_networks", "allow_public_api_ssl"} <= set(policy)
            or not set(policy) <= {"private_networks", "allow_public_api_ssl", "allow_public_plain_api", "allow_router_collection"}
            or type(policy.get("allow_public_api_ssl")) is not bool
            or type(policy.get("allow_public_plain_api", False)) is not bool
            or type(policy.get("allow_router_collection", False)) is not bool):
        raise InstallError("invalid_global_policy")
    networks = policy.get("private_networks")
    if not isinstance(networks, list) or not 1 <= len(networks) <= 32:
        raise InstallError("invalid_private_networks")
    for item in networks:
        network = ipaddress.ip_network(item, strict=True)
        if network.version != 4 or not any(network.subnet_of(approved) for approved in NETWORKS):
            raise InstallError("private_network_outside_approved_classes")
    source = value.get("launcher")
    if not isinstance(source, str) or not 1 <= len(source.encode()) <= 512 * 1024:
        raise InstallError("invalid_launcher_source")
    helpers = {"__name__": "oracle_installer_embedded_launcher", "__file__": "oracle-host-launcher.py"}
    exec(compile(source, "oracle-host-launcher.py", "exec"), helpers)
    version, files = helpers["validate_bundle"](value.get("bundle"))
    return helpers, version, files


def unit_text(launcher, bootstrap):
    return ("# Managed by " + MARKER + "\n"
            "[Unit]\nDescription=JupiterBD central Oracle ERP tests\nWants=network-online.target\nAfter=network-online.target\n\n"
            "[Service]\nType=simple\nDynamicUser=yes\n"
            "LoadCredential=host.json:" + CONFIG + "\nEnvironmentFile=" + ENV + "\n"
            "StateDirectory=jupiterbd-oracle-host\nStateDirectoryMode=0700\n"
            "ExecStart=/usr/bin/python3 -I -B " + launcher + " --config ${CREDENTIALS_DIRECTORY}/host.json --bootstrap " + bootstrap + " --state ${STATE_DIRECTORY}\n"
            "Restart=on-failure\nRestartSec=15\nUMask=0077\nNoNewPrivileges=yes\n"
            "ProtectSystem=strict\nProtectHome=yes\nPrivateTmp=yes\nPrivateDevices=yes\n"
            "ProtectKernelTunables=yes\nProtectKernelModules=yes\nProtectControlGroups=yes\n"
            "RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX\nCapabilityBoundingSet=\n"
            "LockPersonality=yes\nRestrictSUIDSGID=yes\nMemoryMax=512M\nTasksMax=32\n"
            "\n[Install]\nWantedBy=multi-user.target\n").encode()


def state_preflight(managed):
    visible = disk("/var/lib/jupiterbd-oracle-host")
    private = disk("/var/lib/private/jupiterbd-oracle-host")
    existing = [p for p in (visible, private) if p.exists() or p.is_symlink()]
    if existing and not managed:
        raise InstallError("existing_unmanaged_host_state")
    for path in existing:
        check_path(path.parent, directory=True)
        info = path.lstat()
        if path == visible and stat.S_ISLNK(info.st_mode):
            target = Path(os.readlink(path))
            if not target.is_absolute():
                target = path.parent / target
            elif ROOT != Path("/"):
                target = disk(str(target))
            if info.st_uid != OWNER_UID or target != private:
                raise InstallError("unexpected_systemd_state_link")
        elif stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode) or info.st_mode & 0o022:
            raise InstallError("unsafe_existing_host_state")
        # A known systemd-managed target may have its previous dynamic UID or
        # the host's id-mapped nobody UID. Only systemd manages that ownership.


def install(value):
    os.umask(0o077)
    host_preflight()
    helpers, version, files = validate_input(value)
    oracle_config_key, existing_env = key_for_install(value["oracle_key"], value["key_from_existing_host_required"])
    config = {"schema": 1, "mode": "read-only", "allow_pppoe_changes": False,
              "endpoint": value["origin"] + "/api/nms/agent-config", "poll_interval_seconds": 60,
              "private_networks": value["policy"]["private_networks"],
              "allow_public_api_ssl": value["policy"]["allow_public_api_ssl"],
              "ca_certificate_path": "/etc/ssl/certs/ca-certificates.crt"}
    ca = disk(config["ca_certificate_path"])
    ca_raw = read(ca, limit=2 * 1024 * 1024)
    if b"PRIVATE KEY" in ca_raw:
        raise InstallError("system_ca_file_contains_private_key")
    try:
        ssl.create_default_context(cafile=str(ca))
    except (OSError, ssl.SSLError):
        raise InstallError("valid_system_ca_store_required") from None
    if ca.stat().st_mode & 0o444 != 0o444:
        raise InstallError("system_ca_store_must_be_readable")
    launcher_bytes = value["launcher"].encode()
    launcher_hash = sha(launcher_bytes)
    base = "/opt/jupiterbd-oracle-host/bootstrap/" + launcher_hash
    launcher_path = base + "/oracle-host-launcher.py"
    bundle_path = base + "/" + version
    new_unit = unit_text(launcher_path, bundle_path)
    existing_receipt = read(disk(RECEIPT), private=True, optional=True, limit=4096)
    old_config = read(disk(CONFIG), private=True, optional=True, limit=16384)
    old_unit = read(disk(UNIT_PATH), optional=True, limit=16384)
    if existing_receipt is None:
        if old_config is not None or old_unit is not None:
            raise InstallError("existing_unmanaged_host_setup")
    else:
        receipt = helpers["strict_json"](existing_receipt)
        if (receipt.get("managed_by") != MARKER or receipt.get("unit") != UNIT
                or old_config is None or old_unit is None
                or receipt.get("config_sha256") != sha(old_config) or receipt.get("unit_sha256") != sha(old_unit)):
            raise InstallError("existing_host_setup_changed_outside_installer")
        previous = helpers["strict_json"](old_config)
        if type(previous.get("allow_public_plain_api", False)) is not bool:
            raise InstallError("invalid_existing_public_plain_api_policy")
        if type(previous.get("allow_router_collection", False)) is not bool:
            raise InstallError("invalid_existing_router_collection_policy")
        policy_keys = ("allow_public_plain_api", "allow_router_collection")
        overrides = {key: value["policy"][key] for key in policy_keys if key in value["policy"]}
        if overrides:
            # Local policy-only authorization preserves the enrolled endpoint,
            # key, transport restrictions, private routes and service identity.
            if previous.get("endpoint") != config["endpoint"]:
                raise InstallError("existing_host_origin_differs")
            if previous.get("mode") != "read-only" or previous.get("allow_pppoe_changes") is not False:
                raise InstallError("existing_host_read_only_policy_required")
            config = {**previous, **overrides}
        else:
            for key in policy_keys:
                if key in previous:
                    config[key] = previous[key]
    if old_config is None:
        for key in ("allow_public_plain_api", "allow_router_collection"):
            if key in value["policy"]:
                config[key] = value["policy"][key]
    new_config = (json.dumps(config, separators=(",", ":"), sort_keys=True) + "\n").encode()
    _, fragment = systemctl("show", UNIT, "--property=FragmentPath", "--value", required=False)
    _, overrides = systemctl("show", UNIT, "--property=DropInPaths", "--value", required=False)
    if overrides or fragment and (fragment != UNIT_PATH or old_unit is None):
        raise InstallError("existing_unmanaged_service_or_override")
    state_preflight(existing_receipt is not None)
    # Preflight every collision before creating or changing any file.
    contents = {launcher_path: launcher_bytes,
                bundle_path + "/bundle.json": json.dumps(value["bundle"], separators=(",", ":")).encode()}
    contents.update({bundle_path + "/" + name: raw for name, (raw, _) in files.items()})
    for name, raw in contents.items():
        old = read(disk(name), optional=True)
        if old is not None and old != raw:
            raise InstallError("immutable_bootstrap_collision")
    for path in (disk(CONFIG), disk(RECEIPT), disk(UNIT_PATH), disk(ENV)):
        check_path(path, optional=True)
    mkdir(disk("/etc/jupiterbd"))
    mkdir(disk("/etc/systemd/system"), 0o755)
    mkdir(disk(bundle_path), 0o755)
    # Parent directories for immutable code must be readable by DynamicUser.
    for relative in ("/opt", "/opt/jupiterbd-oracle-host", "/opt/jupiterbd-oracle-host/bootstrap", base, bundle_path):
        if disk(relative).stat().st_mode & 0o555 != 0o555:
            raise InstallError("bootstrap_directory_must_be_readable")
    for name, raw in contents.items():
        if not disk(name).exists():
            atomic(disk(name), raw, 0o644)
    helpers["offline_checks"](disk(bundle_path))
    if existing_env is None:
        atomic(disk(ENV), ("JUPITER_ORACLE_CONFIG_TOKEN=" + oracle_config_key + "\n").encode(), 0o600)
    changed = old_config != new_config or old_unit != new_unit
    atomic(disk(CONFIG), new_config, 0o600)
    if old_unit != new_unit:
        atomic(disk(UNIT_PATH), new_unit, 0o644)
    receipt = {"managed_by": MARKER, "unit": UNIT, "config_sha256": sha(new_config),
               "unit_sha256": sha(new_unit), "bootstrap_version": version, "launcher_sha256": launcher_hash}
    atomic(disk(RECEIPT), (json.dumps(receipt, separators=(",", ":")) + "\n").encode(), 0o600)
    if old_unit != new_unit:
        systemctl("daemon-reload")
    _, enabled = systemctl("is-enabled", UNIT, required=False)
    if enabled != "enabled":
        systemctl("enable", UNIT)
    _, active = systemctl("is-active", UNIT, required=False)
    if changed and active == "active":
        systemctl("restart", UNIT)
    elif active != "active":
        systemctl("start", UNIT)
    _, active = systemctl("is-active", UNIT, required=False)
    if active != "active":
        raise InstallError("selected_service_not_active")
    return {"setup": "updated" if changed and old_unit else "installed" if old_unit is None else "unchanged",
            "unit": UNIT, "service": "active", "version": version,
            "capabilities": value["bundle"]["capabilities"], "connection_tests": "awaiting_erp_results",
            "collection_policy_enabled": config.get("allow_router_collection") is True,
            "collection_active": False}


def main():
    try:
        encoded = globals().get("INSTALL_PAYLOAD")
        if not isinstance(encoded, str) or len(encoded) > 3 * 1024 * 1024:
            raise InstallError("missing_installer_payload")
        raw = base64.b64decode(encoded, validate=True)
        value = json.loads(raw.decode("utf-8"))
        print(json.dumps(install(value), separators=(",", ":")), flush=True)
    except InstallError as error:
        print(json.dumps({"setup": "blocked", "reason": str(error), "unit": UNIT}), file=sys.stderr)
        sys.exit(2)
    except (OSError, ValueError, TypeError, KeyError, SyntaxError, subprocess.SubprocessError):
        print(json.dumps({"setup": "blocked", "reason": "invalid_or_unavailable_host_setup", "unit": UNIT}), file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
