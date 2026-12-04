#!/usr/bin/env python3
"""Read-only facts needed before installing the separate Oracle VPN add-on.

No sudo, package installation, module loading, configuration edits, service
changes, external requests, process arguments or daemon credential/configuration reads.
JSON goes to stdout unless the owner explicitly supplies --output (new file only).
Existing collector/publisher services are observed, never changed.
"""
import argparse
import datetime as dt
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import platform
import re
import selectors
import shutil
import signal
import stat
import subprocess
import time

LIMIT = 262144
ROW_LIMIT = 128
PACKAGES = ("wireguard-tools", "iproute2", "nftables", "openvpn", "strongswan-swanctl",
            "charon-systemd", "libcharon-extra-plugins", "accel-ppp", "python3-cryptography",
            "build-essential", "cmake", "libpcre2-dev", "libssl-dev")
UNITS = ("jupiterbd-oracle-host.service", "jupiter-collector-node.service",
         "jupiter-oracle-deploy.service", "jupiter-oracle-deploy.timer",
         "strongswan.service", "strongswan-starter.service", "strongswan-swanctl.service",
         "openvpn.service", "accel-ppp.service", "softether-vpnserver.service",
         "nftables.service", "ufw.service")
KERNEL = {"wireguard": "CONFIG_WIREGUARD", "ppp_generic": "CONFIG_PPP",
          "ppp_async": "CONFIG_PPP_ASYNC", "ppp_mppe": "CONFIG_PPP_MPPE",
          "l2tp_ppp": "CONFIG_PPPOL2TP", "tun": "CONFIG_TUN",
          "xfrm_user": "CONFIG_XFRM_USER", "nf_tables": "CONFIG_NF_TABLES"}
NAME = re.compile(r"[A-Za-z0-9_.:@+-]{1,128}\Z")
VERSION = re.compile(r"[A-Za-z0-9.+:~_-]{1,128}\Z")
PRIVATE = tuple(ipaddress.ip_network(s) for s in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


class Probe:
    def __init__(self):
        self.deadline = time.monotonic() + 35
        self.observations = {}

    def read(self, path, limit=LIMIT):
        try:
            with open(path, "rb") as stream:
                info = os.fstat(stream.fileno())
                if not stat.S_ISREG(info.st_mode):
                    return None
                value = stream.read(limit + 1)
            return value.decode("utf-8") if len(value) <= limit else None
        except (OSError, UnicodeError):
            return None

    def command(self, key, args):
        """Fixed read commands only; no shell, bounded output and total time."""
        timeout = min(4.0, self.deadline - time.monotonic())
        self.observations[key] = "unavailable"
        if timeout <= 0:
            self.observations[key] = "deadline"
            return None
        process = None
        try:
            process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, start_new_session=True,
                env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/sbin:/usr/local/bin",
                     "LC_ALL": "C", "LANG": "C", "SYSTEMD_PAGER": "", "PAGER": "cat"})
            chunks, size, until = [], 0, time.monotonic() + timeout
            with selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ)
                while selector.get_map():
                    remaining = until - time.monotonic()
                    if remaining <= 0:
                        self.observations[key] = "timeout"
                        return None
                    for entry, _ in selector.select(remaining):
                        part = os.read(entry.fd, 16384)
                        if not part:
                            selector.unregister(entry.fileobj)
                            continue
                        size += len(part)
                        if size > LIMIT:
                            self.observations[key] = "output_limit"
                            return None
                        chunks.append(part)
            code = process.wait(timeout=max(0.01, until-time.monotonic()))
            if code != 0:
                self.observations[key] = "not_verified"
                return None
            value = b"".join(chunks).decode("utf-8")
            self.observations[key] = "observed"
            return value
        except (OSError, UnicodeError, subprocess.TimeoutExpired):
            return None
        finally:
            if process is not None:
                # Also stop any descendant retaining a pipe after the parent exits.
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()
                process.stdout.close()


def safe_name(value):
    return value if isinstance(value, str) and NAME.fullmatch(value) else None


def json_rows(value):
    try:
        result = json.loads(value or "null")
        return result if isinstance(result, list) else None
    except (ValueError, TypeError):
        return None


def ipv4(value):
    try:
        return str(ipaddress.IPv4Address(value))
    except (ValueError, TypeError, ipaddress.AddressValueError):
        return None


def parse_pool(value):
    try:
        network = ipaddress.IPv4Network(value, strict=True)
        if not any(network.subnet_of(parent) for parent in PRIVATE) or network.prefixlen > 30:
            raise ValueError()
        return str(network)
    except ValueError:
        raise argparse.ArgumentTypeError("Supply an unused RFC1918 IPv4 subnet with a prefix of /30 or larger.") from None


def parse_port(value):
    match = re.fullmatch(r"(tcp|udp):([0-9]{1,5})", value)
    if not match or not 1 <= int(match[2]) <= 65535:
        raise argparse.ArgumentTypeError("Use tcp:PORT or udp:PORT, with PORT from 1 to 65535.")
    return (match[1], int(match[2]))


def public_path(value):
    if not Path(value).is_absolute() or len(value) > 4096 or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise argparse.ArgumentTypeError("Supply an absolute local path without control characters.")
    return value


def packages(probe):
    raw = probe.command("packages", ["dpkg-query", "-W", "-f=${binary:Package}\t${db:Status-Status}\t${Version}\t${Architecture}\n"])
    result = {name: {"installed": False, "version": None, "architecture": None, "candidate": None} for name in PACKAGES}
    if raw is None:
        for entry in result.values():
            entry["installed"] = None
    for line in (raw or "").splitlines():
        bits = line.split("\t")
        if len(bits) != 4:
            continue
        name = bits[0].split(":", 1)[0]
        if name in result and bits[1] == "installed" and VERSION.fullmatch(bits[2]) and safe_name(bits[3]):
            result[name].update(installed=True, version=bits[2], architecture=bits[3])
    raw = probe.command("package_candidates", ["apt-cache", "policy", *PACKAGES])
    selected = None
    for line in (raw or "").splitlines():
        if not line.startswith(" "):
            selected = line.removesuffix(":").split(":", 1)[0]
        elif selected in result and line.strip().startswith("Candidate:"):
            value = line.strip().partition(":")[2].strip()
            if VERSION.fullmatch(value):
                result[selected]["candidate"] = value
    return result


def kernel(probe, release):
    config = probe.read("/boot/config-" + release) if safe_name(release) else None
    loaded = {line.split()[0] for line in (probe.read("/proc/modules") or "").splitlines() if line.split()}
    builtin = probe.read("/lib/modules/" + release + "/modules.builtin") if safe_name(release) else None
    available = probe.read("/lib/modules/" + release + "/modules.dep") if safe_name(release) else None
    result = {}
    for name, setting in KERNEL.items():
        match = re.search(r"^" + setting + r"=([ym])$", config or "", re.M)
        built = re.search(r"/" + name + r"\.ko(?:\.[a-z0-9]+)?(?:\n|$)", builtin or "")
        module = re.search(r"/" + name + r"\.ko(?:\.[a-z0-9]+)?:", available or "")
        result[name] = {"loaded": name in loaded, "configured": match[1] if match else None,
                        "built_in": bool(built) or bool(match and match[1] == "y"),
                        "module_file_observed": bool(module)}
    return result


def network(probe, pool_values, ports):
    addresses = []
    interface_raw = probe.command("interfaces", ["ip", "-j", "-4", "address", "show"])
    interface_rows = json_rows(interface_raw)
    for row in (interface_rows or [])[:ROW_LIMIT]:
        if not isinstance(row, dict) or not safe_name(row.get("ifname")):
            continue
        details = row.get("addr_info", [])
        if not isinstance(details, list):
            continue
        for item in details[:ROW_LIMIT]:
            if not isinstance(item, dict):
                continue
            address, prefix = ipv4(item.get("local")), item.get("prefixlen")
            if address and type(prefix) is int and 0 <= prefix <= 32:
                addresses.append({"interface": row["ifname"], "address": address, "prefix": prefix})
    routes = []
    route_raw = probe.command("routes", ["ip", "-j", "-4", "route", "show", "table", "all"])
    route_rows = json_rows(route_raw)
    for row in (route_rows or [])[:ROW_LIMIT]:
        if not isinstance(row, dict):
            continue
        try:
            dest = str(ipaddress.IPv4Network(row.get("dst", "0.0.0.0/0").replace("default", "0.0.0.0/0"), strict=False))
        except (ValueError, AttributeError):
            continue
        routes.append({"destination": dest, "interface": safe_name(row.get("dev")),
                       "gateway": ipv4(row.get("gateway")),
                       "table": row.get("table") if type(row.get("table")) is int else safe_name(row.get("table"))})
    listeners = []
    raw = probe.command("listeners", ["ss", "-H", "-l", "-n", "-u", "-t"])
    for line in (raw or "").splitlines():
        bits = line.split()
        if len(bits) < 5 or bits[0] not in ("udp", "tcp"):
            continue
        address, sep, port = bits[4].rpartition(":")
        address = address.strip("[]").split("%", 1)[0]
        try:
            address = str(ipaddress.ip_address(address)) if address != "*" else "*"
        except ValueError:
            continue
        if sep and port.isdigit() and 1 <= int(port) <= 65535:
            listeners.append({"transport": bits[0], "address": address, "port": int(port)})
    overlaps = []
    for pool in pool_values:
        chosen = ipaddress.IPv4Network(pool)
        for row in routes:
            route = ipaddress.IPv4Network(row["destination"])
            if route.prefixlen and chosen.overlaps(route):
                overlaps.append({"pool": pool, "route": row})
        for row in addresses:
            subnet = ipaddress.IPv4Network(str(row["address"]) + "/" + str(row["prefix"]), strict=False)
            if chosen.overlaps(subnet):
                overlaps.append({"pool": pool, "interface": row["interface"], "subnet": str(subnet)})
    return {"interfaces": addresses[:ROW_LIMIT], "routes": routes[:ROW_LIMIT],
            "interface_inventory_complete": interface_rows is not None and len(interface_rows) <= ROW_LIMIT and len(addresses) <= ROW_LIMIT,
            "route_inventory_complete": route_rows is not None and len(route_rows) <= ROW_LIMIT,
            "listeners": listeners[:ROW_LIMIT], "listener_inventory_complete": raw is not None and len(listeners) <= ROW_LIMIT,
            "requested_listener_checks": [{"transport": p, "port": n,
                "state": "unknown" if raw is None else "occupied" if any(x["transport"] == p and x["port"] == n for x in listeners) else "no_current_listener",
                "public_ingress_verified": False} for p, n in ports],
            "requested_pool_overlaps": overlaps[:ROW_LIMIT],
            "namespace_names": [line.split()[0] for line in (probe.command("namespaces", ["ip", "netns", "list"]) or "").splitlines()
                if line.split() and safe_name(line.split()[0])][:ROW_LIMIT],
            "cloud_firewall_and_public_nat_verified": False}


def firewall(probe):
    raw = probe.command("firewall_tables", ["nft", "--json", "list", "tables"])
    try:
        rows = json.loads(raw or "null").get("nftables")
        if not isinstance(rows, list):
            raise ValueError()
    except (ValueError, AttributeError):
        return {"table_inventory_available": False, "tables": [], "rules_reviewed": False}
    tables = []
    for row in rows[:ROW_LIMIT]:
        entry = row.get("table") if isinstance(row, dict) else None
        if isinstance(entry, dict) and entry.get("family") in ("ip", "ip6", "inet", "arp", "bridge", "netdev") and safe_name(entry.get("name")):
            tables.append({"family": entry["family"], "name": entry["name"]})
    return {"table_inventory_available": len(rows) <= ROW_LIMIT, "tables": tables, "rules_reviewed": False}


def services(probe):
    raw = probe.command("services", ["systemctl", "show", "--no-pager", "-p", "Id", "-p", "LoadState", "-p", "ActiveState", "-p", "SubState", "--", *UNITS])
    allowed = {"loaded", "not-found", "masked", "error", "bad-setting", "active", "inactive", "failed", "activating", "deactivating", "reloading", "running", "dead", "exited", "waiting", "elapsed"}
    found = {}
    for block in (raw or "").split("\n\n"):
        props = dict(line.split("=", 1) for line in block.splitlines() if "=" in line)
        if props.get("Id") in UNITS:
            found[props["Id"]] = {k: props.get(k) if props.get(k) in allowed else "unknown" for k in ("LoadState", "ActiveState", "SubState")}
    return [{"name": unit, **found.get(unit, {"LoadState": "unknown", "ActiveState": "unknown", "SubState": "unknown"})} for unit in UNITS]


def certificate(probe, path):
    result = {"path": path, "parsed": False, "chain_and_hostname_verified": False}
    try:
        info = Path(path).stat()
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 1048576:
            return result
    except OSError:
        return result
    raw = probe.command("certificate_" + hashlib.sha256(path.encode()).hexdigest()[:12], ["openssl", "x509", "-in", path,
        "-noout", "-nameopt", "RFC2253", "-subject", "-issuer", "-dates", "-fingerprint", "-sha256", "-ext", "subjectAltName"])
    if raw is None:
        return result
    for line in raw.splitlines():
        key, sep, value = line.partition("=")
        if sep and key in ("subject", "issuer", "notBefore", "notAfter"):
            result[key] = "".join(c for c in value[:1024] if ord(c) >= 32 and ord(c) != 127)
        if sep and key.lower() == "sha256 fingerprint" and re.fullmatch(r"(?:[A-Fa-f0-9]{2}:){31}[A-Fa-f0-9]{2}", value):
            result["sha256"] = value.upper()
    identities = re.findall(r"(?:DNS:([A-Za-z0-9*._-]{1,253})|IP Address:([0-9a-fA-F:.]+))", raw)
    result["public_identities"] = [a or b for a, b in identities][:32]
    result["parsed"] = all(k in result for k in ("subject", "notBefore", "notAfter", "sha256"))
    if result["parsed"]:
        try:
            now = dt.datetime.now(dt.timezone.utc)
            start, end = (dt.datetime.strptime(result[k], "%b %d %H:%M:%S %Y %Z").replace(tzinfo=dt.timezone.utc) for k in ("notBefore", "notAfter"))
            result["currently_within_validity"] = start <= now <= end
        except ValueError:
            result["currently_within_validity"] = None
    return result


def reviewed_accel_package(probe, path, expected_hash, architecture):
    result = {"reviewed_artifact_supplied": bool(path), "checksum_verified": False, "compatible": False}
    if not path:
        return result
    try:
        with open(path, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 134217728:
                return result
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if digest != expected_hash:
            return result
    except OSError:
        return result
    result.update(checksum_verified=True, sha256=digest)
    raw = probe.command("accel_package_metadata", ["dpkg-deb", "--field", path, "Package", "Version", "Architecture"])
    try:
        after = Path(path).stat()
        if (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns) != (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns):
            result["checksum_verified"] = False
            return result
    except OSError:
        result["checksum_verified"] = False
        return result
    props = dict(line.split(": ", 1) for line in (raw or "").splitlines() if ": " in line)
    result["compatible"] = props.get("Package") == "accel-ppp" and props.get("Architecture") == architecture and bool(VERSION.fullmatch(props.get("Version", "")))
    if result["compatible"]:
        result.update(package=props["Package"], version=props["Version"], architecture=props["Architecture"])
    return result


def collect(args, probe=None):
    probe = probe or Probe()
    os_info = {}
    for line in (probe.read("/etc/os-release", 16384) or "").splitlines():
        key, sep, value = line.partition("=")
        if sep and key in ("ID", "VERSION_ID", "VERSION_CODENAME") and VERSION.fullmatch(value.strip('"')):
            os_info[key] = value.strip('"')
    architecture = (probe.command("architecture", ["dpkg", "--print-architecture"]) or "").strip()
    if not safe_name(architecture):
        architecture = None
    release = platform.release()
    package_info = packages(probe)
    artifact = reviewed_accel_package(probe, args.accel_package, args.accel_sha256, architecture)
    result = {"schema": 1, "kind": "router-tunnel-host-preflight", "read_only": True,
              "configuration_modified": False, "installation_verified": False, "production_tunnels_verified": False,
              "host": {"os": os_info, "architecture": architecture, "machine": platform.machine(), "kernel": release,
                       "effective_uid": os.geteuid(), "logical_cpus": os.cpu_count()},
              "kernel_support": kernel(probe, release), "packages": package_info,
              "accel_reviewed_package": artifact, "network": network(probe, args.pool, args.port),
              "firewall": firewall(probe),
              "services": services(probe), "certificates": [certificate(probe, path) for path in args.certificate],
              "remaining_gates": ["host_network_namespace_and_firewall_plan", "cloud_ingress_and_endpoint_mapping",
                  "trusted_server_certificate_and_private_key_installation", "erp_host_signing_identity_enrollment",
                  "per_tenant_gateway_authorization", "four_protocol_handshake_and_management_acceptance"]}
    memory = re.search(r"^MemAvailable:\s+([0-9]+) kB$", probe.read("/proc/meminfo") or "", re.M)
    result["host"]["available_memory_bytes"] = int(memory[1]) * 1024 if memory else None
    try:
        result["host"]["var_lib_free_bytes"] = shutil.disk_usage("/var/lib").free
    except OSError:
        result["host"]["var_lib_free_bytes"] = None
    if not artifact["compatible"]:
        result["remaining_gates"].insert(0, "reviewed_pinned_accel_ppp_arm64_package_required" if architecture == "arm64" else "reviewed_pinned_accel_ppp_package_required")
    result["observations"] = dict(probe.observations)
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pool", type=parse_pool, action="append", default=[], help="Candidate private subnet; compares only with observed local routes.")
    parser.add_argument("--port", type=parse_port, action="append", default=[], help="Candidate listener, e.g. tcp:8443; does not open or probe it.")
    parser.add_argument("--certificate", type=public_path, action="append", default=[], help="Owner-selected public PEM certificate; no private-key reads.")
    parser.add_argument("--accel-package", type=public_path, help="Reviewed local accel-ppp .deb, inspected without installation.")
    parser.add_argument("--accel-sha256", help="Expected SHA256 from the reviewed artifact manifest.")
    parser.add_argument("--output", type=public_path, help="Explicitly write JSON to a NEW file; existing files/symlinks are refused.")
    args = parser.parse_args(argv)
    if len(args.pool) > 8 or len(args.port) > 16 or len(args.certificate) > 4:
        parser.error("At most 8 pools, 16 ports and 4 public certificates are permitted.")
    if bool(args.accel_package) != bool(args.accel_sha256) or (args.accel_sha256 and not re.fullmatch(r"[a-f0-9]{64}", args.accel_sha256)):
        parser.error("Supply --accel-package and its lowercase 64-character --accel-sha256 together.")
    report = json.dumps(collect(args), indent=2, sort_keys=True) + "\n"
    if args.output:
        try:
            fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, "w") as stream:
                stream.write(report)
        except OSError:
            parser.error("Could not create the new output file; no existing file was replaced.")
    else:
        print(report, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
