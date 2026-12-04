#!/usr/bin/python3
"""One-time installer for dedicated tenant VPN namespaces and services.

``plan`` is read-only. ``apply`` is an explicit privileged installation step,
never called by the ERP or the controller. It cannot edit existing collector,
publisher, CHR, or existing service definitions. Its separately owned filter
chains require the real isolated compatibility probe; existing rules and
policies are preserved. Dependencies, reviewed
accel binaries, real TLS material, endpoint mapping and signing enrollment must
already be supplied in the reviewed root-owned configuration.
"""
from __future__ import annotations

import argparse
import contextlib
import fcntl
import hashlib
import importlib.util
import importlib.metadata
import ipaddress
import json
import os
from pathlib import Path
import platform
import re
import shlex
import shutil
import stat
import sys
import time

# Resolve only reviewed siblings, including when systemd uses python -I. CWD and
# PYTHONPATH are never candidates for a privileged module.
for _name in ("control", "native"):
    if _name not in sys.modules:
        _path = Path(__file__).absolute().with_name(_name + ".py")
        try:
            for _source in (Path(__file__).absolute(), _path):
                for _parent in _source.parents:
                    _parent_info = _parent.lstat()
                    _sticky_temp = _parent in (Path("/tmp"), Path("/var/tmp")) and _parent_info.st_uid == 0 and bool(_parent_info.st_mode & stat.S_ISVTX)
                    if not stat.S_ISDIR(_parent_info.st_mode) or _parent_info.st_uid not in (0, os.geteuid()) or _parent_info.st_mode & 0o022 and not _sticky_temp:
                        raise ValueError("The reviewed source has an unsafe ancestor.")
                _info = _source.lstat()
                if not stat.S_ISREG(_info.st_mode) or _info.st_uid != os.geteuid() or _info.st_mode & 0o022:
                    raise ValueError("The reviewed source is not protected.")
        except (ValueError, OSError):
            raise SystemExit("Reviewed installer module is unavailable.")
        _spec = importlib.util.spec_from_file_location(_name, _path)
        if _spec is None or _spec.loader is None:
            raise SystemExit("Reviewed installer module is unavailable.")
        _module = importlib.util.module_from_spec(_spec)
        sys.modules[_name] = _module
        _spec.loader.exec_module(_module)

from control import AdapterError
from firewall import (FirewallError, FirewallManager, FirewallScope, FirewallPlan, FirewallReceipt,
                      CleanupReceipt, STATE_ROOT as FIREWALL_STATE_ROOT, scope_from_config)
from native import (PROTOCOLS, NativeAdapter, atomic_write, canonical, fail,
                    namespace_name, network_policy, protected_file, nft_snapshot, immutable_service_files,
                    protocol_settings, render_accel, render_openvpn,
                    render_strongswan, run, safe_path, service_name,
                    tls_material, tool, verify_accel_artifact, strongswan_artifacts, openvpn_client_ca, _owned_ancestors,
                    installer_trust_material, public_ca_certificates, verify_host_firewall)

INSTALL_ROOT = Path("/opt/jupiter-router-tunnel")
UNIT_ROOT = Path("/etc/systemd/system")
RUNTIME_ROOT = Path("/run/jupiter-router-tunnel")
CONTROLLER_UNIT = "jupiter-router-tunnel-control.service"
FIREWALL_UNIT = "jupiter-router-tunnel-firewall.service"
INSTALL_LOCK = Path("/run/jupiter-router-tunnel-install.lock")
RUNTIME_FILES = ("control.py", "native.py", "installer.py", "gateway.py", "rest.py", "firewall.py")
FIREWALL_LOADER_UNITS = ("docker.service", "netfilter-persistent.service", "nftables.service", "ufw.service", "firewalld.service")


def with_dependencies(config: dict) -> dict:
    """Use the reviewed installation manifest, not ambient executable names."""
    value = json.loads(canonical(config))
    manifest_data = protected_file(safe_path(value["dependencyManifestFile"]))
    manifest = json.loads(manifest_data)
    if manifest.get("schemaVersion") != 1 or not isinstance(manifest.get("binaries"), dict):
        fail("native_dependency_missing")
    binaries = manifest["binaries"]
    mappings = {"l2tp": {"accelDaemon": "accelDaemonFile", "accelCmd": "accelCmdFile", "charonSystemd": "charonFile"},
                "sstp": {"accelDaemon": "accelDaemonFile", "accelCmd": "accelCmdFile"}, "openvpn": {"openvpn": "openvpnFile"}}
    for assignment in value["assignments"].values():
        assignment["dependencyManifestFile"] = value["dependencyManifestFile"]
        assignment["dependencyManifestSha256"] = hashlib.sha256(manifest_data).hexdigest()
        assignment["nativeProgramSha256"] = value.get("bundleSha256", {}).get("native.py")
        for protocol, settings in assignment["protocols"].items():
            for binary, field in mappings.get(protocol, {}).items():
                record = binaries.get(binary)
                if not isinstance(record, dict) or not isinstance(record.get("path"), str) or not isinstance(record.get("sha256"), str):
                    fail("native_dependency_missing")
                _require_binary(record["path"], record["sha256"])
                if field in settings and settings[field] != record["path"]:
                    fail("native_dependency_missing")
                settings[field] = record["path"]
                if binary.startswith("accel"):
                    settings[field[:-4] + "Sha256"] = record["sha256"]
        if any(protocol in assignment["protocols"] for protocol in ("sstp", "l2tp")):
            verify_accel_artifact(assignment)
        if "l2tp" in assignment["protocols"]:
            strongswan_artifacts(assignment)
    return bind_firewall_configuration(value)


def firewall_scope(config: dict) -> FirewallScope:
    policy = config.get("firewall")
    if not isinstance(policy, dict) or set(policy) != {"autoProbeOnBoot"} or type(policy["autoProbeOnBoot"]) is not bool:
        raise FirewallError("firewall_scope_invalid")
    return scope_from_config(config)


def bind_firewall_configuration(config: dict) -> dict:
    """Stamp computed host scope, never a request-supplied firewall selector."""
    value = json.loads(canonical(config))
    scope = firewall_scope(value)
    program = value.get("bundleSha256", {}).get("firewall.py")
    if not isinstance(program, str) or not re.fullmatch(r"[0-9a-f]{64}", program):
        fail("native_dependency_missing")
    for assignment in value["assignments"].values():
        for key, expected in (("firewallScopeDigest", scope.digest), ("firewallProgramSha256", program)):
            if key in assignment and assignment[key] != expected:
                raise FirewallError("firewall_scope_changed")
            assignment[key] = expected
    return value


def installed_firewall_scope(config: dict) -> FirewallScope:
    scope = firewall_scope(config)
    program = hashlib.sha256(protected_file(Path(__file__).absolute().with_name("firewall.py"))).hexdigest()
    for assignment in config["assignments"].values():
        if assignment.get("firewallScopeDigest") != scope.digest or assignment.get("firewallProgramSha256") != program:
            raise FirewallError("firewall_scope_changed")
    return scope


def firewall_installation_plan(config: dict, *, live: bool = False) -> dict:
    scope = installed_firewall_scope(config)
    manager = FirewallManager()
    prerequisites = manager.preflight(scope)
    if live and prerequisites["probeCurrent"] is not True:
        raise FirewallError("firewall_probe_required")
    plan = manager.plan(scope)
    return {"scopeDigest": scope.digest, **prerequisites, "autoProbeOnBoot": config["firewall"]["autoProbeOnBoot"], "plan": plan.to_dict()}


def table_name(namespace: str) -> str:
    return "jrt_" + hashlib.sha256(namespace.encode()).hexdigest()[:16]


def host_table_identity(namespace: str) -> dict:
    value = json.loads(run([tool("nft"), "-a", "-j", "list", "table", "ip", table_name(namespace)]))
    tables = [item["table"] for item in value.get("nftables", []) if isinstance(item, dict) and "table" in item]
    if len(tables) != 1 or tables[0].get("family") != "ip" or tables[0].get("name") != table_name(namespace) or type(tables[0].get("handle")) is not int:
        fail("namespace_network_unverified")
    return {"handle": tables[0]["handle"], "sha256": hashlib.sha256(canonical(nft_snapshot(value))).hexdigest()}


def remove_owned_host_table(namespace: str, expected: dict):
    if not isinstance(expected, dict) or host_table_identity(namespace) != expected:
        fail("namespace_network_unverified")
    # Delete the observed identity, not a replacement table with the same name.
    run([tool("nft"), "delete", "table", "ip", "handle", str(expected["handle"])])


def render_namespace_firewall(assignment: dict) -> str:
    network = network_policy(assignment)
    pool = ipaddress.IPv4Network(assignment["pool"]["cidr"])
    lines = ["table inet jrt_isolation {", " chain input { type filter hook input priority filter; policy drop;",
             '  iifname "lo" accept', "  ct state established,related accept",
             f"  ip saddr {pool} ip daddr {assignment['pool']['gateway']} icmp type echo-request accept"]
    for protocol in PROTOCOLS:
        if protocol not in assignment["protocols"]:
            continue
        settings = protocol_settings(assignment, protocol)
        uplink = network["namespaceInterface"]
        if protocol == "l2tp":
            lines += [f'  iifname "{uplink}" udp dport {{ 500, 4500 }} accept',
                      f'  iifname "{uplink}" ip protocol esp accept',
                      f'  iifname "{uplink}" udp dport 1701 ipsec in reqid 1 accept']
        else:
            transport = "udp" if protocol == "wireguard" else "tcp"
            lines.append(f'  iifname "{uplink}" {transport} dport {settings["port"]} accept')
    # There is deliberately no tenant-to-tenant/client forwarding. A future
    # management gateway executes inside the namespace with its own authority.
    lines += [" }", " chain forward { type filter hook forward priority filter; policy drop; }",
              " chain output { type filter hook output priority filter; policy accept; }", "}"]
    return "\n".join(lines) + "\n"


def render_host_firewall(assignment: dict) -> str:
    network = network_policy(assignment)
    peer = str(ipaddress.IPv4Interface(network["namespaceAddress"]).ip)
    public = network["listenAddress"]
    uplink = network["uplinkInterface"]
    table = table_name(namespace_name(assignment))
    # One nft transaction: create rejects a pre-existing table instead of
    # merging our chains into a table that another administrator owns.
    lines = [f"create table ip {table}", f"table ip {table} {{", " chain incoming { type nat hook prerouting priority dstnat; policy accept;"]
    seen = set()
    for protocol in PROTOCOLS:
        if protocol not in assignment["protocols"]:
            continue
        settings = protocol_settings(assignment, protocol)
        bindings = [("udp", port) for port in (500, 4500)] if protocol == "l2tp" else [("udp" if protocol == "wireguard" else "tcp", settings["port"])]
        for transport, port in bindings:
            if (transport, port) in seen:
                fail("protocol_listener_unverified")
            seen.add((transport, port))
            lines.append(f'  iifname "{uplink}" ip daddr {public} {transport} dport {port} dnat to {peer}:{port}')
    lines += [" }", " chain outgoing { type nat hook postrouting priority srcnat; policy accept;",
              f'  ip saddr {peer} oifname "{uplink}" masquerade', " }", "}"]
    return "\n".join(lines) + "\n"


def render_service(assignment: dict, protocol: str, native_root: Path) -> str:
    namespace = namespace_name(assignment)
    settings = protocol_settings(assignment, "l2tp" if protocol == "ipsec" else protocol)
    directory = native_root / namespace / protocol
    runtime = RUNTIME_ROOT / namespace / protocol
    if protocol in ("l2tp", "sstp"):
        executable = str(safe_path(settings["accelDaemonFile"]))
        command = f"{executable} -c {directory / 'service.conf'}"
    elif protocol == "openvpn":
        executable = str(safe_path(settings.get("openvpnFile", "/usr/sbin/openvpn")))
        command = f"{executable} --config {directory / 'service.conf'}"
    elif protocol == "ipsec":
        executable = str(safe_path(settings.get("charonFile", "/usr/lib/ipsec/charon-systemd")))
        command = executable
    else:
        fail("protocol_service_unavailable")
    lines = ["[Unit]", f"Description=Dedicated router tunnel {protocol} ({namespace})", "After=network-online.target",
             f"Requires=jupiter-router-tunnel-{namespace}-network.service", f"After=jupiter-router-tunnel-{namespace}-network.service",
             "[Service]", "Type=simple", f"NetworkNamespacePath=/run/netns/{namespace}",
             f"ExecStartPre=/usr/bin/python3 -I -B {INSTALL_ROOT / 'installer.py'} seal-config --config {INSTALL_ROOT / 'control.json'} --tenant {assignment['tenantId']} --protocol {protocol}",
             f"ExecStart={command}",
             "User=root", "Group=root", "UMask=0077", "Restart=on-failure", "RestartSec=5", "TimeoutStopSec=15",
             f"RuntimeDirectory=jupiter-router-tunnel/{namespace}/{protocol}", "RuntimeDirectoryMode=0700",
             "NoNewPrivileges=true", "ProtectSystem=strict", "ProtectHome=true", "PrivateTmp=true",
             "ProtectKernelTunables=true", "ProtectKernelModules=true", "ProtectControlGroups=true",
             "RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK", "CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE",
             f"ReadWritePaths={directory} {runtime}", "StandardOutput=null", "StandardError=null"]
    if protocol == "ipsec":
        lines += [f"Environment=STRONGSWAN_CONF={directory / 'strongswan.conf'}",
                  f"ExecStartPost=/usr/bin/python3 -I -B {INSTALL_ROOT / 'installer.py'} load-ipsec --config {INSTALL_ROOT / 'control.json'} --tenant {assignment['tenantId']}"]
    if protocol == "openvpn":
        lines += [f"RuntimeDirectory=jupiter-router-tunnel/{namespace}/openvpn/tmp"]
    lines += [f"ExecStartPost=/usr/bin/python3 -I -B {INSTALL_ROOT / 'installer.py'} confirm-config --config {INSTALL_ROOT / 'control.json'} --tenant {assignment['tenantId']} --protocol {protocol}"]
    lines += ["[Install]", "WantedBy=multi-user.target"]
    return "\n".join(lines) + "\n"


def render_controller(config_path: Path, state_root: Path, native_root: Path) -> str:
    return f"""[Unit]
Description=Authenticated router tunnel controller
Requires={FIREWALL_UNIT}
After=network-online.target {FIREWALL_UNIT}
[Service]
Type=simple
User=root
Group=root
UMask=0077
ExecStart=/usr/bin/python3 -I -B {INSTALL_ROOT / 'control.py'} --config {config_path}
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
CapabilityBoundingSet=CAP_SYS_ADMIN CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE CAP_DAC_READ_SEARCH
ReadWritePaths={state_root} {native_root} {RUNTIME_ROOT}
StandardOutput=journal
StandardError=journal
[Install]
WantedBy=multi-user.target
"""


def render_firewall_service(config_path: Path) -> str:
    # After never starts a disabled/absent existing loader. The dedicated unit
    # waits for any loader already scheduled by the owner's boot configuration.
    return f"""[Unit]
Description=Verified router tunnel host filter barrier
After=network-online.target {' '.join(FIREWALL_LOADER_UNITS)}
[Service]
Type=oneshot
RemainAfterExit=true
User=root
Group=root
UMask=0077
ExecStart=/usr/bin/python3 -I -B {INSTALL_ROOT / 'installer.py'} boot-firewall --config {config_path}
TimeoutStartSec=60
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
CapabilityBoundingSet=CAP_SYS_ADMIN CAP_NET_ADMIN CAP_DAC_READ_SEARCH
ReadWritePaths={FIREWALL_STATE_ROOT}
StandardOutput=journal
StandardError=journal
[Install]
WantedBy=multi-user.target
"""


def boot_firewall(config: dict):
    """Reconcile the prior installation, then use only the approved boot policy."""
    scope = installed_firewall_scope(config)
    manager = FirewallManager()
    try:
        return manager.verify(scope.digest)
    except FirewallError:
        # Reconciliation only observes an uncertain prior mutation; it never
        # repeats a batch. Missing ownership state is not a new installation.
        state = manager.reconcile(scope.digest)
    if isinstance(state, FirewallReceipt):
        return manager.verify(scope.digest)
    if not isinstance(state, CleanupReceipt) or state.absent is not True:
        raise FirewallError("firewall_reconciliation_required", "unknown")
    before = manager.preflight(scope)
    if not before["probeCurrent"]:
        if config["firewall"]["autoProbeOnBoot"] is not True:
            raise FirewallError("firewall_probe_explicit_opt_in_required")
        manager.probe(execute=True)
    manager.apply(manager.plan(scope))
    return manager.verify(scope.digest)


def _require_binary(path: str, digest: str | None = None):
    item = safe_path(path)
    info = item.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022 or not info.st_mode & 0o111:
        fail("native_dependency_missing")
    if digest is not None and (not re.fullmatch(r"[0-9a-f]{64}", digest) or hashlib.sha256(protected_file(item, limit=32 * 1024 * 1024)).hexdigest() != digest):
        fail("accel_package_unverified")


def addresses_overlap(left: str, right: str) -> bool:
    if "*" in (left, right):
        return True
    first = ipaddress.ip_address(left.strip("[]").split("%", 1)[0])
    second = ipaddress.ip_address(right.strip("[]").split("%", 1)[0])
    if first.version != second.version:
        # An IPv6 wildcard may be dual-stack; never assume bindv6only.
        return first.version == 6 and first.is_unspecified or second.version == 6 and second.is_unspecified
    return first.is_unspecified or second.is_unspecified or first == second


def listener_conflicts(output: str, address: str, port: int) -> bool:
    """Loopback services remain untouched; wildcard/public listeners conflict."""
    for line in output.splitlines():
        fields = line.split()
        if len(fields) < 5:
            if line.strip():
                fail("protocol_listener_unverified")
            continue
        try:
            host, observed_port = fields[3].rsplit(":", 1)
            if int(observed_port) == port and addresses_overlap(address, host):
                return True
        except (ValueError, TypeError):
            fail("protocol_listener_unverified")
    return False


def kernel_support(modules: set[str]) -> dict[str, str]:
    result = {}
    for module in sorted(modules):
        if Path("/sys/module", module).exists():
            result[module] = "loaded_or_builtin"
            continue
        try:
            run([tool("modprobe"), "--dry-run", "--ignore-install", module])
            result[module] = "loadable_dry_run"
        except AdapterError:
            try:
                filename = run([tool("modinfo"), "-F", "filename", module]).strip()
                result[module] = "builtin" if filename == "(builtin)" else "module_file_observed" if filename else "unverified"
            except AdapterError:
                result[module] = "unverified"
    return result


def normalize_firewall(value):
    """Preserve ordered rules, hooks, priorities and policy; omit annotations."""
    if isinstance(value, list):
        return [normalize_firewall(item) for item in value if not isinstance(item, dict) or "metainfo" not in item]
    if isinstance(value, dict):
        return {key: normalize_firewall(item if key != "log" or not isinstance(item, dict) else {name: content for name, content in item.items() if name != "prefix"})
                for key, item in value.items() if key not in {"comment", "userdata", "handle", "index", "packets", "bytes"}}
    return value


def normalize_iptables(output: str) -> list[list[str]]:
    result = []
    for line in output.splitlines():
        if not line or line.startswith("#"):
            continue
        fields = shlex.split(line)
        filtered = []
        index = 0
        while index < len(fields):
            if fields[index] in {"--comment", "--log-prefix", "--nflog-prefix"} or fields[index:index + 2] == ["-m", "comment"]:
                index += 2
            else:
                filtered.append(fields[index])
                index += 1
        result.append(filtered)
        if len(result) > 4096:
            fail("namespace_network_unverified")
    return result


def iptables_backend(output: str, command: str) -> dict:
    """Only recognized, bounded --version output can identify the backend."""
    if len(output) > 256:
        raise ValueError("Unverified iptables backend.")
    match = re.fullmatch(re.escape(command) + r" v([0-9]{1,3}(?:\.[0-9]{1,3}){1,3}) \((nf_tables|legacy)\)", output.strip())
    if match is None:
        raise ValueError("Unverified iptables backend.")
    return {"version": match[1], "backend": match[2]}


def ipv4_filter_anchors(output: str) -> dict:
    """Bounded ordered handle evidence, separate from the stable ruleset view."""
    if len(output.encode()) > 1024 * 1024:
        raise ValueError("Unverified filter anchors.")
    try:
        value = json.loads(output)
    except RecursionError as error:
        raise ValueError("Unverified filter anchors.") from error
    objects = value.get("nftables") if isinstance(value, dict) else None
    if not isinstance(objects, list) or len(objects) > 4096:
        raise ValueError("Unverified filter anchors.")

    def bounded(value, depth=0):
        if depth > 24 or isinstance(value, (list, dict)) and len(value) > 4096:
            raise ValueError("Unverified filter anchors.")
        if isinstance(value, list):
            return [bounded(item, depth + 1) for item in value]
        if isinstance(value, dict):
            return {key: bounded(item, depth + 1) for key, item in value.items()}
        if isinstance(value, str):
            return re.sub(r"(?i)(?<![0-9a-f])(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}(?![0-9a-f])", "[redacted-mac]", value)
        return value

    fields = {"table": ("family", "name"), "chain": ("family", "table", "name", "type", "hook", "prio", "policy"),
              "rule": ("family", "table", "chain", "expr")}
    result = []
    tables = 0
    for item in objects:
        if not isinstance(item, dict) or len(item) != 1:
            raise ValueError("Unverified filter anchors.")
        kind = next(iter(item))
        if kind not in fields:
            continue  # Sets/other objects remain available in the full ruleset.
        record = item[kind]
        if not isinstance(record, dict) or record.get("family") != "ip" or record.get("name" if kind == "table" else "table") != "filter":
            raise ValueError("Unverified filter anchors.")
        handle = record.get("handle")
        if type(handle) is not int or not 0 < handle < 2 ** 64:
            raise ValueError("Unverified filter anchors.")
        if kind == "table":
            tables += 1
        elif not isinstance(record.get("name" if kind == "chain" else "chain"), str) or len(record["name" if kind == "chain" else "chain"]) > 255:
            raise ValueError("Unverified filter anchors.")
        if kind == "rule" and not isinstance(record.get("expr"), list):
            raise ValueError("Unverified filter anchors.")
        projected = {key: record[key] for key in fields[kind] if key in record}
        normalized = normalize_firewall(bounded(projected))
        result.append({kind: {**normalized, "handle": handle}})
    if tables != 1:
        raise ValueError("Unverified filter anchors.")
    view = {"nftables": result}
    if len(json.dumps(view, ensure_ascii=True, allow_nan=False).encode()) > 512 * 1024:
        raise ValueError("Unverified filter anchors.")
    return view


def firewall_loader_states(output: str) -> list[dict]:
    """Only fixed unit names and four requested, non-secret properties escape."""
    if len(output) > 16 * 1024:
        raise ValueError("Unverified firewall loader states.")
    records = {}
    for block in re.split(r"\n\s*\n", output.strip()):
        fields = {}
        for line in block.splitlines():
            key, separator, value = line.partition("=")
            if not separator or key not in {"Id", "LoadState", "ActiveState", "UnitFileState"} or key in fields:
                raise ValueError("Unverified firewall loader states.")
            fields[key] = value
        unit = fields.get("Id")
        if set(fields) != {"Id", "LoadState", "ActiveState", "UnitFileState"} or unit not in FIREWALL_LOADER_UNITS or unit in records:
            raise ValueError("Unverified firewall loader states.")
        if any(not re.fullmatch(r"[a-z][a-z-]{0,47}", fields[key]) for key in ("LoadState", "ActiveState")) or not re.fullmatch(r"(?:[a-z][a-z-]{0,47})?", fields["UnitFileState"]):
            raise ValueError("Unverified firewall loader states.")
        records[unit] = fields
    if set(records) != set(FIREWALL_LOADER_UNITS):
        raise ValueError("Unverified firewall loader states.")
    return [records[unit] for unit in FIREWALL_LOADER_UNITS]


def inventory(endpoint: str | None = None, public_address: str | None = None) -> dict:
    """Read-only host facts before certificates, DNS or assignments exist."""
    if endpoint is not None and not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}", endpoint):
        fail("endpoint_mapping_unverified")
    if public_address is not None:
        public_address = str(ipaddress.IPv4Address(public_address))
    result = {"schemaVersion": 1, "kind": "router-tunnel-host-inventory", "readOnly": True,
              "rootReadback": os.geteuid() == 0, "architecture": platform.machine(), "kernel": platform.release(),
              "draftEndpoint": endpoint, "draftPublicAddress": public_address, "endpointMappingVerified": False,
              "productionTunnelsVerified": False, "managementTransports": [],
              "deviceNodes": {name: Path(name).exists() for name in ("/dev/net/tun", "/dev/ppp")},
              "kernelSupport": kernel_support({"nf_tables", "wireguard", "tun", "ppp_generic", "ppp_mppe", "l2tp_ppp", "xfrm_user"})}
    commands = {
        "addresses": ("ip", ["-j", "address", "show"], lambda text: [
            {"ifname": row.get("ifname"), "operstate": row.get("operstate"), "mtu": row.get("mtu"),
             "flags": row.get("flags", []), "addresses": [
                 {key: address.get(key) for key in ("local", "prefixlen", "scope")}
                 for address in row.get("addr_info", []) if address.get("family") == "inet"]}
            for row in json.loads(text)]),
        "routes": ("ip", ["-j", "route", "show", "table", "all"], json.loads),
        "namespaces": ("ip", ["netns", "list"], lambda text: text.splitlines()),
        "listeners": ("ss", ["-H", "-lntu"], lambda text: [line.split() for line in text.splitlines()]),
        "ipv4Forwarding": ("sysctl", ["-n", "net.ipv4.ip_forward"], lambda text: text.strip()),
        "nftables": ("nft", ["-j", "list", "ruleset"], lambda text: normalize_firewall(json.loads(text))),
        "iptables": ("iptables-save", [], normalize_iptables),
        "ip6tables": ("ip6tables-save", [], normalize_iptables),
        "iptablesBackend": ("iptables-save", ["--version"], lambda text: iptables_backend(text, "iptables-save")),
        "ip6tablesBackend": ("ip6tables-save", ["--version"], lambda text: iptables_backend(text, "ip6tables-save")),
        "ipv4FilterAnchors": ("nft", ["-a", "-j", "list", "table", "ip", "filter"], ipv4_filter_anchors),
        "firewallLoaderServices": ("systemctl", ["show", *FIREWALL_LOADER_UNITS, "--property=Id,LoadState,ActiveState,UnitFileState", "--all", "--no-pager"], firewall_loader_states),
    }
    if endpoint:
        commands["draftDnsAddresses"] = ("getent", ["ahostsv4", endpoint], lambda text: sorted({line.split()[0] for line in text.splitlines() if line.split()}))
    for name, (command, arguments, decode) in commands.items():
        try:
            options = {"success_codes": (0, 4)} if name == "firewallLoaderServices" else {}
            result[name] = {"verifiedReadback": True, "value": decode(run([tool(command), *arguments], **options))}
        except (AdapterError, OSError, ValueError):
            reason = "command_unavailable_failed_or_invalid_readback" if name in {"iptablesBackend", "ip6tablesBackend", "ipv4FilterAnchors", "firewallLoaderServices"} else "command_unavailable_failed_or_output_exceeded_1MiB"
            result[name] = {"verifiedReadback": False, "reason": reason}
    # Inventory is not a signed protocol envelope: realistic ordered firewall
    # arrays must not inherit request-schema array/depth limits.
    if len(json.dumps(result, sort_keys=True, ensure_ascii=True, allow_nan=False).encode()) > 3 * 1024 * 1024:
        fail("namespace_network_unverified")
    return result


def validate_prerequisites(config: dict, live: bool = False) -> dict:
    """Complete validation precedes persistent changes; output contains no secrets."""
    if os.geteuid() != 0 and live:
        fail("host_privileges_required")
    # This core validator only reads configuration/owned key material. It does
    # not instantiate durable Controller state or bind a listening socket.
    from control import validate_host_config
    try:
        controller = validate_host_config(config)
    except Exception:
        # Parser/key errors can contain local paths or input bytes. Keep the
        # owner-visible failure specific to the controller preflight boundary.
        fail("controller_configuration_invalid")
    if not controller.local_http:
        tls_material({"endpoint": config["tlsServerName"], "serverCertificateFile": config["tlsCertificateFile"],
                      "serverKeyFile": config["tlsPrivateKeyFile"], "serverCaFile": config["tlsCaFile"]})
    assignments = config.get("assignments")
    if not isinstance(assignments, dict) or not assignments:
        fail("namespace_identity_mismatch")
    for module in ("cryptography", "wsproto", "h11"):
        try:
            importlib.metadata.version(module)
        except importlib.metadata.PackageNotFoundError:
            fail("native_dependency_missing")
    for name in RUNTIME_FILES:
        data = Path(__file__).with_name(name).read_bytes()
        if hashlib.sha256(data).hexdigest() != config.get("bundleSha256", {}).get(name):
            fail("native_dependency_missing")
    native_root = safe_path(config["nativeStateDirectory"])
    state_root = safe_path(config["stateDirectory"])
    roots = (native_root, state_root, INSTALL_ROOT, RUNTIME_ROOT, FIREWALL_STATE_ROOT)
    if any(left == right or left in right.parents or right in left.parents for index, left in enumerate(roots) for right in roots[index + 1:]):
        fail("namespace_identity_mismatch")
    for name in ("responsePrivateKeyFile", "storageKeyFile"):
        if len(protected_file(safe_path(config[name]), secret=True, limit=32)) != 32:
            fail("native_dependency_missing")
    if not config.get("requestKeys"):
        fail("native_dependency_missing")
    seen_names = set()
    seen_host_interfaces = set()
    bindings = set()
    subnets = []
    summaries = []
    for tenant_id, assignment in assignments.items():
        if assignment.get("tenantId") != tenant_id or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}", tenant_id):
            fail("namespace_identity_mismatch")
        installer_trust_material(assignment)
        namespace = namespace_name(assignment)
        if namespace in seen_names:
            fail("namespace_identity_mismatch")
        seen_names.add(namespace)
        network = network_policy(assignment)
        if network["hostInterface"] in seen_host_interfaces:
            fail("namespace_network_unverified")
        seen_host_interfaces.add(network["hostInterface"])
        subnet = ipaddress.IPv4Interface(network["hostAddress"]).network
        if any(subnet.overlaps(other) for other in subnets):
            fail("namespace_network_unverified")
        subnets.append(subnet)
        for protocol in assignment["protocols"]:
            settings = protocol_settings(assignment, protocol)
            transport = "udp" if protocol in ("wireguard", "l2tp") else "tcp"
            ports = (500, 4500) if protocol == "l2tp" else (settings["port"],)
            for port in ports:
                binding = (network["listenAddress"], transport, port)
                if binding in bindings:
                    fail("protocol_listener_unverified")
                if transport == "tcp" and controller.port == port and addresses_overlap(controller.address, network["listenAddress"]):
                    fail("protocol_listener_unverified")
                bindings.add(binding)
            if protocol in ("sstp", "openvpn"):
                tls_material(settings)
                public_ca_certificates(protected_file(safe_path(settings["serverCaFile"]), limit=2 * 4096))
            if protocol in ("sstp", "l2tp"):
                for kind in ("Daemon", "Cmd"):
                    _require_binary(settings["accel" + kind + "File"], settings["accel" + kind + "Sha256"])
                digest = run([tool("openssl"), "dgst", "-provider", "legacy", "-md4"], b"")
                if "31d6cfe0d16ae931b73c59d7e0c089c0" not in digest.lower():
                    fail("native_dependency_missing")
            if protocol == "l2tp":
                _require_binary(settings.get("charonFile", "/usr/lib/ipsec/charon-systemd"))
                tool("swanctl")
                render_strongswan(assignment, RUNTIME_ROOT / namespace / "ipsec")
            if protocol == "openvpn":
                _require_binary(settings.get("openvpnFile", "/usr/sbin/openvpn"))
                if settings.get("caCertificateFile") or settings.get("allowPasswordTls") is not True:
                    openvpn_client_ca(settings)
                if settings.get("allowPasswordTls") is not True and not settings.get("clientCertificateCommonNames"):
                    fail("openvpn_client_identity_required")
            if protocol == "wireguard":
                tool("wg")
                private = protected_file(safe_path(settings["serverPrivateKeyFile"]), secret=True, limit=128)
                observed = run([tool("wg"), "pubkey"], private).strip()
                if observed != settings.get("serverPublicKey"):
                    fail("wireguard_identity_mismatch")
        render_namespace_firewall(assignment)
        render_host_firewall(assignment)
        summaries.append({"namespace": namespace, "protocols": sorted(assignment["protocols"]), "pool": assignment["pool"]["cidr"]})
    for binary in ("ip", "systemctl", "nft", "sysctl", "ss"):
        tool(binary)
    modules = {"nf_tables"}
    for assignment in assignments.values():
        protocols = assignment["protocols"]
        if "wireguard" in protocols:
            modules.add("wireguard")
        if "openvpn" in protocols:
            modules.add("tun")
        if "sstp" in protocols or "l2tp" in protocols:
            modules.update(("ppp_generic", "ppp_mppe"))
        if "l2tp" in protocols:
            modules.update(("l2tp_ppp", "xfrm_user"))
    kernel = kernel_support(modules)
    for module in sorted(modules):
        if live and kernel[module] == "unverified":
            fail("wireguard_kernel_unavailable" if module == "wireguard" else "native_dependency_missing")
    if live or os.geteuid() == 0:
        if run([tool("sysctl"), "-n", "net.ipv4.ip_forward"]).strip() != "1":
            fail("namespace_network_unverified")
        namespaces = run([tool("ip"), "netns", "list"]).splitlines()
        tables = json.loads(run([tool("nft"), "-j", "list", "tables"]))
        links = json.loads(run([tool("ip"), "-j", "link", "show"]))
        for address, transport, port in [*bindings, (controller.address, "tcp", controller.port)]:
            output = run([tool("ss"), "-H", "-ln" + ("t" if transport == "tcp" else "u"), "sport", "=", ":" + str(port)])
            if listener_conflicts(output, address, port):
                fail("protocol_listener_unverified")
        for assignment in assignments.values():
            namespace = assignment["namespace"]
            if any(line.split()[0] == namespace for line in namespaces if line.split()):
                fail("namespace_identity_mismatch")
            if any(item.get("table", {}).get("name") == table_name(namespace) for item in tables.get("nftables", [])):
                fail("namespace_identity_mismatch")
            network = network_policy(assignment)
            if any(link.get("ifname") == network["hostInterface"] for link in links):
                fail("namespace_network_unverified")
            addresses = json.loads(run([tool("ip"), "-j", "address", "show", "dev", network["uplinkInterface"]]))
            if not any(entry.get("local") == network["listenAddress"] for link in addresses for entry in link.get("addr_info", [])):
                fail("endpoint_mapping_unverified")
            routes = json.loads(run([tool("ip"), "-j", "route", "show", "table", "all"]))
            proposed = ipaddress.IPv4Interface(network["hostAddress"]).network
            if any(row.get("dst") not in (None, "default", "0.0.0.0/0") and proposed.overlaps(ipaddress.IPv4Network(row["dst"], strict=False)) for row in routes if ":" not in row.get("dst", "")):
                fail("namespace_network_unverified")
    firewall = firewall_installation_plan(config, live=live)
    return {"kind": "router-tunnel-installation-plan", "readOnly": not live, "namespaces": summaries, "hostFirewall": firewall,
            "kernelSupport": kernel, "kernelAcceptance": "required_during_apply", "publicIngressAcceptance": "required_after_installation", "managementTransports": []}


def create_directory(path: Path, created: list[Path]):
    ancestor = path if path.exists() else path.parent
    while not ancestor.exists():
        ancestor = ancestor.parent
    try:
        _owned_ancestors(ancestor, include_leaf=True)
    except (ValueError, OSError):
        fail("namespace_identity_mismatch")
    if path.is_symlink():
        fail("namespace_identity_mismatch")
    if path.exists():
        info = path.stat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
            fail("namespace_identity_mismatch")
        return
    path.mkdir(mode=0o700, parents=True)
    created.append(path)


def boot_namespace(config: dict, tenant_id: str):
    """Called only by its dedicated root-owned systemd oneshot after reboot."""
    assignment = config["assignments"][tenant_id]
    namespace = namespace_name(assignment)
    network = network_policy(assignment)
    root = safe_path(config["nativeStateDirectory"])
    directory = root / namespace
    expected_owner = {"tenantId": tenant_id, "namespace": namespace, "networkDigest": hashlib.sha256(canonical(network)).hexdigest()}
    if json.loads(protected_file(directory / "owner.json", secret=True)) != expected_owner:
        fail("namespace_identity_mismatch")
    if Path("/run/netns", namespace).exists():
        fail("namespace_identity_mismatch")
    verify_host_firewall(assignment)
    made = False
    host_created = False
    firewall_created = False
    host_identity = None
    table = table_name(namespace)
    try:
        run([tool("ip"), "netns", "add", namespace]); made = True
        run([tool("ip"), "link", "add", network["hostInterface"], "type", "veth", "peer", "name", network["namespaceInterface"], "netns", namespace]); host_created = True
        run([tool("ip"), "address", "add", network["hostAddress"], "dev", network["hostInterface"]])
        run([tool("ip"), "link", "set", network["hostInterface"], "up"])
        inside = [tool("ip"), "netns", "exec", namespace]
        run([*inside, tool("ip"), "link", "set", "lo", "up"])
        run([*inside, tool("ip"), "address", "add", network["namespaceAddress"], "dev", network["namespaceInterface"]])
        run([*inside, tool("ip"), "link", "set", network["namespaceInterface"], "up"])
        run([*inside, tool("ip"), "route", "add", "default", "via", str(ipaddress.IPv4Interface(network["hostAddress"]).ip)])
        run([*inside, tool("ip"), "address", "add", assignment["pool"]["gateway"] + "/32", "dev", "lo"])
        run([*inside, tool("sysctl"), "-q", "-w", "net.ipv4.ip_forward=0", "net.ipv6.conf.all.disable_ipv6=1"])
        run([*inside, tool("nft"), "-f", str(directory / "namespace.nft")])
        run([tool("nft"), "-f", str(directory / "host.nft")]); firewall_created = True
        host_identity = host_table_identity(namespace)
        if "wireguard" in assignment["protocols"]:
            settings = protocol_settings(assignment, "wireguard")
            interface = settings.get("interface", "jrtwg0")
            try:
                run([*inside, tool("ip"), "link", "add", interface, "type", "wireguard"])
            except AdapterError:
                fail("wireguard_kernel_unavailable")
            run([*inside, tool("wg"), "set", interface, "private-key", str(safe_path(settings["serverPrivateKeyFile"])), "listen-port", str(settings["port"])])
            run([*inside, tool("ip"), "link", "set", interface, "up"])
            # Persisted approved peers are reconstructed without changing their
            # generation or declaring them connected after a host reboot.
            for manifest_path in sorted((directory / "profiles").glob("*.json")):
                manifest = json.loads(protected_file(manifest_path, secret=True))
                if manifest.get("retired") or manifest["identity"]["protocol"] != "wireguard":
                    continue
                run([*inside, tool("wg"), "set", interface, "peer", manifest["clientPublicKey"], "allowed-ips", manifest["identity"]["address"] + "/32"])
                run([*inside, tool("ip"), "route", "replace", manifest["identity"]["address"] + "/32", "src", assignment["pool"]["gateway"], "dev", interface])
        observed = nft_snapshot(json.loads(run([*inside, tool("nft"), "-j", "list", "table", "inet", "jrt_isolation"])))
        atomic_write(directory / "network-readback.json", canonical({"namespaceInode": os.stat("/run/netns/" + namespace).st_ino,
                     "firewallSha256": hashlib.sha256(canonical(observed)).hexdigest(), "hostTable": host_identity,
                     "hostFilterScopeDigest": assignment["firewallScopeDigest"]}))
    except Exception:
        # Roll back only resources proven to have been created by this call.
        if firewall_created:
            remove_owned_host_table(namespace, host_identity)
        if host_created:
            run([tool("ip"), "link", "delete", network["hostInterface"]])
        if made:
            run([tool("ip"), "netns", "delete", namespace])
        raise


def load_ipsec(config: dict, tenant_id: str):
    assignment = config["assignments"][tenant_id]
    namespace = namespace_name(assignment)
    NativeAdapter(config["nativeStateDirectory"])._directory(assignment)
    target = safe_path(config["nativeStateDirectory"]) / namespace / "ipsec" / "swanctl.conf"
    protected_file(target, secret=True)
    deadline = time.monotonic() + 8
    while True:
        try:
            run([tool("swanctl"), "--load-all", "--file", str(target), "--uri", "unix://" + str(RUNTIME_ROOT / namespace / "ipsec" / "charon.vici")], timeout=2)
            return
        except AdapterError:
            if time.monotonic() >= deadline:
                fail("ipsec_protection_unverified")
            time.sleep(0.2)


def service_configuration(config: dict, tenant_id: str, protocol: str, confirm: bool):
    assignment = config["assignments"][tenant_id]
    if protocol not in ("sstp", "l2tp", "openvpn", "ipsec"):
        fail("protocol_service_unavailable")
    adapter = NativeAdapter(config["nativeStateDirectory"])
    directory = adapter._directory(assignment) / protocol
    files = immutable_service_files(assignment, protocol, directory)
    pending = directory / "pending-config.json"
    if not confirm:
        atomic_write(pending, canonical({"files": files}))
        return
    before = json.loads(protected_file(pending, secret=True))
    if before.get("files") != files:
        fail("profile_readback_mismatch")
    pid = adapter._service(assignment, protocol, starting=True)
    atomic_write(directory / "loaded-config.json", canonical({"pid": pid, "files": files}))
    pending.unlink()


def write_unit(name: str, content: str, created: list[str]):
    assert_unit_absent(name)
    path = UNIT_ROOT / name
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    created.append(name)
    with os.fdopen(descriptor, "w") as stream:
        stream.write(content)
        stream.flush()
        os.fsync(stream.fileno())


def assert_unit_absent(name: str):
    roots = (UNIT_ROOT, Path("/run/systemd/system"), Path("/usr/lib/systemd/system"), Path("/lib/systemd/system"),
             Path("/etc/systemd/system.control"), Path("/run/systemd/system.control"), Path("/run/systemd/transient"),
             Path("/run/systemd/generator"), Path("/run/systemd/generator.early"), Path("/run/systemd/generator.late"))
    if any(path.exists() or path.is_symlink() for root in roots for path in (root / name, root / (name + ".d"))):
        fail("namespace_identity_mismatch")
    result = run([tool("systemctl"), "show", name, "--property=LoadState", "--value", "--no-pager"], success_codes=(0, 4)).strip()
    if result != "not-found":
        fail("namespace_identity_mismatch")


def _apply(config: dict, config_path: Path, directories: list[Path], units: list[str], started: list[str], barriers: list[FirewallPlan]):
    config = bind_firewall_configuration(config)
    native_root = safe_path(config["nativeStateDirectory"])
    state_root = safe_path(config["stateDirectory"])
    # Refuse replacing a previous installation or an unrelated service. Upgrades
    # and retirement require a separately reviewed maintenance workflow.
    if INSTALL_ROOT.exists() or (UNIT_ROOT / CONTROLLER_UNIT).exists():
        fail("namespace_identity_mismatch")
    planned_units = [FIREWALL_UNIT]
    for assignment in config["assignments"].values():
        namespace = assignment["namespace"]
        if (native_root / namespace).exists() or (native_root / namespace).is_symlink() or (RUNTIME_ROOT / namespace).exists() or (RUNTIME_ROOT / namespace).is_symlink():
            fail("namespace_identity_mismatch")
        planned_units += [f"jupiter-router-tunnel-{namespace}-network.service"]
        planned_units += [service_name(namespace, protocol) for protocol in assignment["protocols"] if protocol != "wireguard"]
        if "l2tp" in assignment["protocols"]:
            planned_units += [service_name(namespace, "ipsec")]
    for name in [CONTROLLER_UNIT, *planned_units]:
        assert_unit_absent(name)
    scope = installed_firewall_scope(config)
    manager = FirewallManager()
    if manager.preflight(scope)["probeCurrent"] is not True:
        raise FirewallError("firewall_probe_required")
    filter_plan = manager.plan(scope)
    create_directory(INSTALL_ROOT, directories)
    for name in RUNTIME_FILES:
        source = Path(__file__).parent / name
        expected = config.get("bundleSha256", {}).get(name)
        data = source.read_bytes()
        if not isinstance(expected, str) or hashlib.sha256(data).hexdigest() != expected:
            fail("native_dependency_missing")
        atomic_write(INSTALL_ROOT / name, data)
        os.chmod(INSTALL_ROOT / name, 0o700)
    config_path = INSTALL_ROOT / "control.json"
    atomic_write(config_path, canonical(config))
    for directory in (native_root, state_root, RUNTIME_ROOT):
        create_directory(directory, directories)
    for tenant_id, assignment in config["assignments"].items():
        namespace = namespace_name(assignment)
        directory = native_root / namespace
        for child in (directory, directory / "profiles", RUNTIME_ROOT / namespace):
            create_directory(child, directories)
        atomic_write(directory / "owner.json", canonical({"tenantId": tenant_id, "namespace": namespace, "networkDigest": hashlib.sha256(canonical(network_policy(assignment))).hexdigest()}))
        atomic_write(directory / "namespace.nft", render_namespace_firewall(assignment).encode())
        atomic_write(directory / "host.nft", render_host_firewall(assignment).encode())
        for protocol in assignment["protocols"]:
            if protocol == "wireguard":
                continue
            target = directory / protocol
            runtime = RUNTIME_ROOT / namespace / protocol
            for child in (target, runtime):
                create_directory(child, directories)
            atomic_write(target / "accounts.json", b"{}")
            if protocol in ("l2tp", "sstp"):
                atomic_write(target / "chap-secrets", b"\n")
                contents = render_accel(assignment, protocol, target, runtime)
            else:
                for child in (target / "clients", runtime / "tmp"):
                    create_directory(child, directories)
                contents = render_openvpn(assignment, target, runtime, INSTALL_ROOT / "native.py")
            atomic_write(target / "service.conf", contents.encode())
            write_unit(service_name(namespace, protocol), render_service(assignment, protocol, native_root), units)
            if protocol == "l2tp":
                target = directory / "ipsec"
                runtime = RUNTIME_ROOT / namespace / "ipsec"
                for child in (target, runtime):
                    create_directory(child, directories)
                strongswan, swanctl = render_strongswan(assignment, runtime)
                atomic_write(target / "strongswan.conf", strongswan.encode())
                atomic_write(target / "swanctl.conf", swanctl.encode())
                write_unit(service_name(namespace, "ipsec"), render_service(assignment, "ipsec", native_root), units)
        name = f"jupiter-router-tunnel-{namespace}-network.service"
        unit = f"""[Unit]
Description=Dedicated router tunnel namespace ({namespace})
Requires={FIREWALL_UNIT}
After=network-online.target {FIREWALL_UNIT}
[Service]
Type=oneshot
RemainAfterExit=true
UMask=0077
ExecStart=/usr/bin/python3 -I -B {INSTALL_ROOT / 'installer.py'} boot-namespace --config {config_path} --tenant {tenant_id}
[Install]
WantedBy=multi-user.target
"""
        # Tenant identifiers never become executable text unless already safe for
        # a single systemd argument. The signed HTTP plane still supports full IDs.
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}", tenant_id):
            fail("namespace_identity_mismatch")
        write_unit(name, unit, units)
    write_unit(FIREWALL_UNIT, render_firewall_service(config_path), units)
    write_unit(CONTROLLER_UNIT, render_controller(config_path, state_root, native_root), units)
    # Ownership intent is durable inside the manager before its single batch.
    # Keep the exact attempted owner so rollback cannot remove another plan.
    barriers.append(filter_plan)
    manager.apply(filter_plan)
    manager.verify(scope.digest)
    run([tool("systemctl"), "daemon-reload"])
    for name in planned_units:
        started.append(name)
        run([tool("systemctl"), "enable", "--now", name], timeout=20)
    adapter = NativeAdapter(str(native_root))
    observed = {}
    for tenant, assignment in config["assignments"].items():
        observed[tenant] = []
        for protocol in assignment["protocols"]:
            adapter._ready(assignment, protocol, None)
            observed[tenant].append(protocol)
    # Do not accept a signed mutation until every requested server has passed
    # its real native startup readback.
    started.append(CONTROLLER_UNIT)
    run([tool("systemctl"), "enable", "--now", CONTROLLER_UNIT], timeout=20)
    return {"installed": True, "protocolsObserved": observed, "productionTunnelsVerified": False, "managementTransports": []}


def apply(config: dict, config_path: Path):
    # Failed preflight must never enter rollback or inspect existing resources
    # as if they belonged to this invocation.
    validate_prerequisites(config, live=True)
    with installation_lock():
        return apply_locked(config, config_path)


@contextlib.contextmanager
def installation_lock():
    descriptor = os.open(INSTALL_LOCK, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077 or info.st_nlink != 1:
            fail("namespace_identity_mismatch")
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            fail("namespace_identity_mismatch")
        yield
    finally:
        os.close(descriptor)


def apply_locked(config: dict, config_path: Path):
    directories: list[Path] = []
    units: list[str] = []
    started: list[str] = []
    barriers: list[FirewallPlan] = []
    try:
        return _apply(config, config_path, directories, units, started, barriers)
    except Exception:
        if not directories and not units and not started and not barriers:
            raise
        # Never touch a pre-existing unit. Leave durable controller state intact
        # if it was created: an uncertain signed request must not be replayed.
        cleanup_uncertain = False
        for unit in reversed(started):
            try:
                run([tool("systemctl"), "disable", "--now", unit], timeout=20)
            except AdapterError:
                cleanup_uncertain = True
        native_root = safe_path(config["nativeStateDirectory"])
        preserve_native = cleanup_uncertain
        for assignment in config.get("assignments", {}).values():
            directory = native_root / namespace_name(assignment)
            if directory not in directories:
                continue
            if cleanup_uncertain:
                continue
            if any((directory / "profiles").glob("*.json")):
                preserve_native = True
                continue
            receipt_file = directory / "network-readback.json"
            namespace_path = Path("/run/netns") / assignment["namespace"]
            try:
                if namespace_path.exists() and not receipt_file.exists():
                    preserve_native = True
                    continue
                if receipt_file.exists() and namespace_path.exists():
                    receipt = json.loads(protected_file(receipt_file, secret=True))
                    if receipt["namespaceInode"] != namespace_path.stat().st_ino:
                        preserve_native = True
                        continue
                    remove_owned_host_table(assignment["namespace"], receipt.get("hostTable"))
                    run([tool("ip"), "netns", "delete", assignment["namespace"]])
            except (AdapterError, OSError, ValueError, KeyError):
                preserve_native = True
        if not preserve_native:
            for plan in reversed(barriers):
                try:
                    rollback_firewall(plan)
                except (FirewallError, OSError, ValueError):
                    preserve_native = True
                    break
        if not preserve_native:
            for unit in units:
                (UNIT_ROOT / unit).unlink(missing_ok=True)
            for directory in reversed(directories):
                if directory == safe_path(config["stateDirectory"]) or safe_path(config["stateDirectory"]) in directory.parents:
                    continue
                if directory.exists():
                    shutil.rmtree(directory)
            if units:
                run([tool("systemctl"), "daemon-reload"])
        raise


def rollback_firewall(plan: FirewallPlan):
    """Settle uncertainty, then remove only the exact owner issued by this apply."""
    manager = FirewallManager()
    try:
        observed = manager.reconcile(plan.scope.digest)
    except FirewallError as error:
        if error.code != "firewall_not_installed":
            raise
        # apply may have rejected before recording intent. An untouched probe
        # directory is not a reason to modify or discard any host firewall.
        if manager.preflight(plan.scope)["state"] not in ("new", "probe_only"):
            raise FirewallError("firewall_reconciliation_required", "unknown")
        return
    owner = observed.plan.owner if isinstance(observed, FirewallReceipt) else observed.owner if isinstance(observed, CleanupReceipt) else None
    if owner != plan.owner:
        raise FirewallError("firewall_owned_identity_changed", "unknown")
    if isinstance(observed, CleanupReceipt) and observed.absent:
        return
    if manager.cleanup(plan.scope.digest).absent is not True:
        raise FirewallError("firewall_cleanup_unconfirmed", "unknown")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("inventory", "plan", "apply", "boot-firewall", "boot-namespace", "load-ipsec", "seal-config", "confirm-config"))
    parser.add_argument("--config")
    parser.add_argument("--tenant")
    parser.add_argument("--protocol")
    parser.add_argument("--draft-endpoint")
    parser.add_argument("--draft-public-address")
    args = parser.parse_args(argv)
    try:
        if args.operation == "inventory":
            print(json.dumps(inventory(args.draft_endpoint, args.draft_public_address), sort_keys=True))
            return 0
        if not args.config:
            fail("native_dependency_missing")
        config_path = safe_path(args.config)
        config = json.loads(protected_file(config_path, secret=True))
        if args.operation == "boot-firewall":
            if os.geteuid() != 0:
                fail("host_privileges_required")
            receipt = boot_firewall(config)
            result = {"completed": args.operation, "scopeDigest": receipt.plan.scope.digest, "productionTunnelsVerified": False}
        elif args.operation in ("boot-namespace", "load-ipsec", "seal-config", "confirm-config"):
            if not args.tenant or os.geteuid() != 0:
                fail("host_privileges_required")
            if args.operation == "boot-namespace":
                boot_namespace(config, args.tenant)
            elif args.operation == "load-ipsec":
                load_ipsec(config, args.tenant)
            else:
                service_configuration(config, args.tenant, args.protocol, args.operation == "confirm-config")
            result = {"completed": args.operation, "productionTunnelsVerified": False}
        elif args.operation == "apply":
            result = apply(with_dependencies(config), config_path)
        else:
            result = validate_prerequisites(with_dependencies(config))
        print(json.dumps(result, sort_keys=True))
        return 0
    except AdapterError as error:
        print(json.dumps({"installed": False, "code": error.code, "productionTunnelsVerified": False}), file=sys.stderr)
        return 1
    except FirewallError as error:
        print(json.dumps({"installed": False, "code": error.code, "certainty": error.certainty, "productionTunnelsVerified": False}), file=sys.stderr)
        return 1
    except Exception:
        print(json.dumps({"installed": False, "code": "native_dependency_missing", "productionTunnelsVerified": False}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
