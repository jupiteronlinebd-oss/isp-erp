#!/usr/bin/python3
"""Dedicated Linux VPN adapters. No command or executable comes from an ERP request.

The controller authenticates requests; this module additionally binds every
native operation to a root-owned tenant namespace and a durable profile record.
Configuration is not connection evidence. Only an observed WireGuard handshake
or authenticated PPP/OpenVPN session can produce ``connected``. Management
transports remain empty until a separate real gateway is installed and tested.

Native host acceptance is intentionally separate from the isolated unit tests.
"""
from __future__ import annotations

import base64
import contextlib
import contextvars
import datetime as dt
import fcntl
import hashlib
import hmac
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import re
import selectors
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit


def _owned_ancestors(path: Path, owner: int = 0, include_leaf: bool = False):
    """A protected inode is unsafe beneath a replaceable ancestor directory."""
    for parent in ([path] if include_leaf else []) + list(path.parents):
        info = parent.lstat()
        sticky_root_temp = parent in (Path("/tmp"), Path("/var/tmp")) and info.st_uid == 0 and bool(info.st_mode & stat.S_ISVTX)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid not in (0, owner) or info.st_mode & 0o022 and not sticky_root_temp:
            raise ValueError("The owned path has an unsafe ancestor.")


for _dependency in ("control", "firewall"):
    if _dependency not in sys.modules:
        _dependency_path = Path(__file__).absolute().with_name(_dependency + ".py")
        try:
            for _path in (Path(__file__).absolute(), _dependency_path):
                _owned_ancestors(_path, os.geteuid())
                _info = _path.lstat()
                if not stat.S_ISREG(_info.st_mode) or _info.st_uid != os.geteuid() or _info.st_mode & 0o022:
                    raise ValueError("The reviewed source is not protected.")
        except (ValueError, OSError):
            raise SystemExit("Reviewed native dependency is unavailable.")
        _spec = importlib.util.spec_from_file_location(_dependency, _dependency_path)
        if _spec is None or _spec.loader is None:
            raise SystemExit("Reviewed native dependency is unavailable.")
        _module = importlib.util.module_from_spec(_spec)
        sys.modules[_dependency] = _module
        _spec.loader.exec_module(_module)
from control import AdapterError, Observation, installer_trust_enrolled_at
from firewall import FirewallError, FirewallManager, System as FirewallSystem

PROTOCOLS = ("wireguard", "l2tp", "sstp", "openvpn")
STRONGSWAN_MODULES = ("random", "nonce", "aes", "sha1", "sha2", "hmac", "kdf", "gmp", "kernel-netlink", "socket-default", "vici")
SAFE_NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}\Z")
USERNAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.@-]{0,26}\Z")
PPP_USERNAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.@-]{0,127}\Z")
CERTIFICATE_NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.@-]{0,63}\Z")
HEX = re.compile(r"[0-9a-f]{64}\Z")
PATH = re.compile(r"/[a-zA-Z0-9_./-]+\Z")
MAX_FILE = 1024 * 1024
REQUEST_DEADLINE = contextvars.ContextVar("router_tunnel_native_deadline", default=None)


def fail(code: str, certainty: str = "rejected"):
    raise AdapterError(code, certainty=certainty)


def remaining(limit: float | None = None) -> float:
    deadline = REQUEST_DEADLINE.get()
    seconds = float("inf") if deadline is None else deadline - time.monotonic()
    if seconds <= 0:
        fail("native_command_failed", "unknown")
    return min(seconds, limit) if limit is not None else seconds


def canonical(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def safe_path(value: str) -> Path:
    if not isinstance(value, str) or not PATH.fullmatch(value) or ".." in Path(value).parts:
        fail("namespace_identity_mismatch")
    return Path(value)


def protected_file(path: Path, secret: bool = False, limit: int = MAX_FILE) -> bytes:
    """Reject symlinks and writable/non-root files before reading any secret."""
    try:
        remaining()
        try:
            _owned_ancestors(path)
        except (ValueError, OSError):
            fail("namespace_identity_mismatch")
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        with os.fdopen(descriptor, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & (0o077 if secret else 0o022) or info.st_size > limit:
                fail("namespace_identity_mismatch")
            data = stream.read(limit + 1)
            if len(data) > limit:
                fail("namespace_identity_mismatch")
            remaining()
            return data
    except FileNotFoundError:
        fail("native_dependency_missing")


def private_directory(path: Path):
    remaining()
    try:
        _owned_ancestors(path, include_leaf=True)
    except (ValueError, OSError):
        fail("namespace_identity_mismatch")
    info = path.stat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
        fail("namespace_identity_mismatch")


def atomic_write(path: Path, value: bytes):
    remaining()
    private_directory(path.parent)
    if path.exists() and path.is_symlink():
        fail("namespace_identity_mismatch")
    descriptor, temporary = tempfile.mkstemp(prefix=".pending-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(value)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
        remaining()
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def nft_snapshot(value):
    """Ignore presentation metadata, retaining every effective rule/expression."""
    if isinstance(value, list):
        return [nft_snapshot(item) for item in value if not isinstance(item, dict) or "metainfo" not in item]
    if isinstance(value, dict):
        return {key: nft_snapshot(item) for key, item in value.items() if key not in {"handle", "index"}}
    return value


def tool(name: str) -> str:
    if name not in {"ip", "wg", "systemctl", "swanctl", "openssl", "nft", "sysctl", "ss", "modprobe", "modinfo", "iptables-save", "ip6tables-save", "getent"}:
        fail("native_dependency_missing")
    roots = ("/usr/sbin", "/usr/bin", "/sbin", "/bin")
    found = shutil.which(name, path=":".join(roots))
    if found not in {root + "/" + name for root in roots}:
        fail("native_dependency_missing")

    # kmod and xtables dispatch by argv[0]. Resolving their aliases before
    # exec changes modprobe/iptables-save into different commands. Retain the
    # standard alias only after verifying its complete root-owned link chain;
    # protected_file deliberately continues to reject symlinks elsewhere.
    try:
        pending = list(Path(found).parts[1:])
        executable = Path("/")
        root_info = executable.lstat()
        if root_info.st_uid != 0 or root_info.st_mode & 0o022 or not stat.S_ISDIR(root_info.st_mode):
            fail("native_dependency_missing")
        links = steps = 0
        while pending:
            remaining()
            steps += 1
            if steps > 256:
                fail("native_dependency_missing")
            part = pending.pop(0)
            if part == "..":
                executable = executable.parent
                continue
            candidate = executable / part
            info = candidate.lstat()
            if info.st_uid != 0:
                fail("native_dependency_missing")
            if stat.S_ISLNK(info.st_mode):
                links += 1
                if links > 16:
                    fail("native_dependency_missing")
                target = Path(os.readlink(candidate))
                if target.is_absolute():
                    executable = Path("/")
                pending = list(target.parts[1:] if target.is_absolute() else target.parts) + pending
                continue
            if info.st_mode & 0o022 or (pending and not stat.S_ISDIR(info.st_mode)):
                fail("native_dependency_missing")
            executable = candidate
        info = executable.lstat()
        if info.st_uid != 0 or info.st_mode & 0o022 or not stat.S_ISREG(info.st_mode) or not info.st_mode & 0o111:
            fail("native_dependency_missing")
    except (OSError, ValueError):
        fail("native_dependency_missing")
    return found


def run(argv: list[str], data: bytes | None = None, timeout: float = 5.0, success_codes: tuple[int, ...] = (0,)) -> str:
    """No shell, fixed environment, bounded output/time, and no stderr disclosure."""
    if not argv or not Path(argv[0]).is_absolute() or data is not None and len(data) > 4096:
        fail("native_command_failed", "unknown")
    try:
        deadline = time.monotonic() + remaining(timeout)
        process = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                   env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C", "LC_ALL": "C"})
        assert process.stdin is not None and process.stdout is not None
        try:
            if data:
                process.stdin.write(data)
            process.stdin.close()
            output = bytearray()
            with selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ)
                while selector.get_map():
                    if time.monotonic() >= deadline:
                        fail("native_command_failed", "unknown")
                    for key, _ in selector.select(min(0.1, max(0, deadline - time.monotonic()))):
                        chunk = os.read(key.fileobj.fileno(), 65536)
                        if not chunk:
                            selector.unregister(key.fileobj)
                            continue
                        output.extend(chunk)
                        if len(output) > MAX_FILE:
                            fail("native_command_failed", "unknown")
            if process.wait(timeout=max(0.01, deadline - time.monotonic())) not in success_codes:
                fail("native_command_failed", "unknown")
            remaining()
            return output.decode("utf-8", "strict")
        finally:
            if process.poll() is None:
                process.kill()
            process.wait(timeout=2)
            process.stdout.close()
    except (OSError, UnicodeError, subprocess.SubprocessError):
        fail("native_command_failed", "unknown")


def identity(profile: dict) -> dict:
    return {key: profile[key] for key in ("tenantId", "routerId", "profileId", "generation", "address", "configurationDigest")} | {"protocol": profile["config"]["protocol"]}


def namespace_name(assignment: dict) -> str:
    name = assignment.get("namespace", "")
    if not isinstance(name, str) or not re.fullmatch(r"jrt-[a-z0-9-]{1,27}", name):
        fail("namespace_identity_mismatch")
    return name


def network_policy(assignment: dict) -> dict:
    """Installation inputs are explicit; no public IP, device or pool is inferred."""
    namespace_name(assignment)
    network = assignment.get("network")
    if not isinstance(network, dict) or network.get("endpointMappingVerified") is not True:
        fail("endpoint_mapping_unverified")
    try:
        host = ipaddress.IPv4Interface(network["hostAddress"])
        peer = ipaddress.IPv4Interface(network["namespaceAddress"])
        listen = ipaddress.IPv4Address(network["listenAddress"])
        pool = ipaddress.IPv4Network(assignment["pool"]["cidr"], strict=True)
        gateway = ipaddress.IPv4Address(assignment["pool"]["gateway"])
        if host.network != peer.network or host.ip == peer.ip or host.network.prefixlen != 30 or host.ip in (host.network.network_address, host.network.broadcast_address) or peer.ip in (peer.network.network_address, peer.network.broadcast_address):
            raise ValueError()
        if pool.overlaps(host.network) or gateway not in pool or gateway in (pool.network_address, pool.broadcast_address) or listen.is_unspecified or listen.is_loopback or listen.is_multicast:
            raise ValueError()
        for key in ("uplinkInterface", "hostInterface", "namespaceInterface"):
            if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}", network[key]):
                raise ValueError()
        if network["hostInterface"] == network["uplinkInterface"] or network["namespaceInterface"] == "lo":
            raise ValueError()
    except (KeyError, TypeError, ValueError):
        fail("namespace_network_unverified")
    return network


def protocol_settings(assignment: dict, protocol: str) -> dict:
    settings = assignment.get("protocols", {}).get(protocol)
    if protocol not in PROTOCOLS or not isinstance(settings, dict):
        fail("protocol_service_unavailable")
    if not isinstance(settings.get("endpoint"), str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}", settings["endpoint"]):
        fail("endpoint_mapping_unverified")
    if type(settings.get("port")) is not int or not 1 <= settings["port"] <= 65535:
        fail("protocol_listener_unverified")
    if protocol == "l2tp" and settings["port"] != 1701:
        fail("ipsec_protection_unverified")
    return settings


def verify_accel_artifact(assignment: dict) -> dict:
    """The reviewed daemon, modules and L2TP dictionary must be one build."""
    source = protected_file(safe_path(assignment.get("dependencyManifestFile", "")))
    if hashlib.sha256(source).hexdigest() != assignment.get("dependencyManifestSha256"):
        fail("accel_package_unverified")
    manifest = json.loads(source)
    artifact = manifest.get("accelFiles")
    if not isinstance(artifact, dict) or not isinstance(artifact.get("files"), dict) or not 1 <= len(artifact["files"]) <= 256:
        fail("accel_package_unverified")
    prefix = safe_path(artifact.get("path", ""))
    names = artifact["files"]
    required = {"lib/accel-ppp/" + name for name in ("libtriton.so", "libl2tp.so", "libsstp.so", "libauth_mschap_v2.so", "libchap-secrets.so")}
    if not required <= names.keys() or not any(name.startswith("share/accel-ppp/l2tp/") for name in names):
        fail("accel_package_unverified")
    observed = set()
    for path in prefix.rglob("*"):
        remaining()
        if path.is_symlink() or not path.is_file() and not path.is_dir():
            fail("accel_package_unverified")
        if path.is_file():
            observed.add(str(path.relative_to(prefix)))
            if len(observed) > 256:
                fail("accel_package_unverified")
    if observed != names.keys():
        fail("accel_package_unverified")
    total = 0
    for relative, expected in names.items():
        remaining()
        if not isinstance(relative, str) or not re.fullmatch(r"[a-zA-Z0-9_./-]+", relative) or Path(relative).is_absolute() or ".." in Path(relative).parts or not isinstance(expected, str) or not HEX.fullmatch(expected):
            fail("accel_package_unverified")
        data = protected_file(prefix / relative, limit=32 * MAX_FILE)
        total += len(data)
        if total > 128 * MAX_FILE or not hmac.compare_digest(hashlib.sha256(data).hexdigest(), expected):
            fail("accel_package_unverified")
    return manifest


def strongswan_artifacts(assignment: dict) -> set[Path]:
    data = protected_file(safe_path(assignment.get("dependencyManifestFile", "")))
    if hashlib.sha256(data).hexdigest() != assignment.get("dependencyManifestSha256"):
        fail("ipsec_protection_unverified")
    manifest = json.loads(data).get("strongswanPlugins", {})
    files = manifest.get("files", {})
    expected = {"libstrongswan-" + module + ".so" for module in STRONGSWAN_MODULES}
    if not isinstance(files, dict) or files.keys() != expected:
        fail("ipsec_protection_unverified")
    directory = safe_path(manifest.get("path", ""))
    result = set()
    for name in sorted(expected):
        path = directory / name
        if hashlib.sha256(protected_file(path, limit=32 * MAX_FILE)).hexdigest() != files[name]:
            fail("ipsec_protection_unverified")
        result.add(path)
    return result


def tls_material(settings: dict):
    from cryptography import x509
    from cryptography.hazmat.primitives import serialization
    from cryptography.x509.oid import ExtendedKeyUsageOID
    try:
        certificate = x509.load_pem_x509_certificate(protected_file(safe_path(settings["serverCertificateFile"])))
        key = serialization.load_pem_private_key(protected_file(safe_path(settings["serverKeyFile"]), secret=True), password=None)
        if not _current_certificate(certificate):
            fail("tls_certificate_invalid")
        if certificate.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo) != key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo):
            fail("tls_key_mismatch")
        san = certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        endpoint = settings["endpoint"]
        try:
            matches = ipaddress.ip_address(endpoint) in san.get_values_for_type(x509.IPAddress)
        except ValueError:
            matches = endpoint.lower() in [item.lower() for item in san.get_values_for_type(x509.DNSName)]
        if not matches or ExtendedKeyUsageOID.SERVER_AUTH not in certificate.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value:
            fail("tls_certificate_invalid")
        trust = safe_path(settings["serverCaFile"])
        protected_file(trust)
        try:
            try:
                ipaddress.ip_address(endpoint)
                verify_option = "-verify_ip"
            except ValueError:
                verify_option = "-verify_hostname"
            run([tool("openssl"), "verify", "-purpose", "sslserver", verify_option, endpoint,
                 "-CAfile", str(trust), "-no-CApath", "-no-CAstore", "-untrusted", str(safe_path(settings["serverCertificateFile"])), str(safe_path(settings["serverCertificateFile"]))])
        except AdapterError:
            fail("tls_certificate_invalid")
        return certificate
    except KeyError:
        fail("tls_certificate_required")
    except (ValueError, TypeError, x509.ExtensionNotFound):
        fail("tls_certificate_invalid")


def _public_certificates(data: bytes, maximum: int):
    """Parse certificate-only PEM; never copy arbitrary file bytes to a reply."""
    from cryptography import x509
    from cryptography.hazmat.primitives import serialization
    if not isinstance(data, bytes) or not 1 <= len(data) <= maximum * 4096:
        raise ValueError("Public certificate material is invalid.")
    expression = rb"-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----"
    blocks = re.findall(expression, data)
    if not 1 <= len(blocks) <= maximum or re.sub(expression, b"", data).strip():
        raise ValueError("Public certificate material is invalid.")
    certificates = []
    for block in blocks:
        if len(block) > 4096:
            raise ValueError("Public certificate material is invalid.")
        certificate = x509.load_pem_x509_certificate(block)
        if len(certificate.public_bytes(serialization.Encoding.PEM)) > 4096:
            raise ValueError("Public certificate material is invalid.")
        certificates.append(certificate)
    return certificates


def _certificate_valid_at(certificate, moment: dt.datetime) -> bool:
    begins = getattr(certificate, "not_valid_before_utc", None)
    ends = getattr(certificate, "not_valid_after_utc", None)
    if begins is None or ends is None:
        begins = certificate.not_valid_before.replace(tzinfo=dt.timezone.utc)
        ends = certificate.not_valid_after.replace(tzinfo=dt.timezone.utc)
    return begins <= moment < ends


def _current_certificate(certificate) -> bool:
    return _certificate_valid_at(certificate, dt.datetime.now(dt.timezone.utc))


def public_ca_certificates(data: bytes) -> list[dict]:
    """Only current CA certificates and their recomputed DER digests are public."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    result = []
    try:
        for certificate in _public_certificates(data, 2):
            if not _current_certificate(certificate) or not certificate.extensions.get_extension_for_class(x509.BasicConstraints).value.ca:
                raise ValueError("Public CA material is invalid.")
            try:
                if not certificate.extensions.get_extension_for_class(x509.KeyUsage).value.key_cert_sign:
                    raise ValueError("Public CA material is invalid.")
            except x509.ExtensionNotFound:
                pass
            digest = certificate.fingerprint(hashes.SHA256()).hex()
            if any(item["sha256"] == digest for item in result):
                raise ValueError("Public CA material is duplicated.")
            result.append({"pem": certificate.public_bytes(serialization.Encoding.PEM).decode("ascii"), "sha256": digest})
        return result
    except (ValueError, TypeError, x509.ExtensionNotFound):
        fail("bootstrap_trust_unverified")


def installer_trust_material(assignment: dict) -> dict | None:
    """Validate enrolled public ERP trust without obtaining an ERP private key."""
    from cryptography import x509
    from cryptography.x509.oid import ExtendedKeyUsageOID
    settings = assignment.get("installerTrust")
    if settings is None:
        return None
    try:
        if not isinstance(settings, dict) or set(settings) not in ({"origin", "certificateFile", "caFiles"}, {"origin", "certificateFile", "caFiles", "receiptFile"}):
            raise ValueError("Installer trust enrollment is invalid.")
        origin = settings["origin"]
        if not isinstance(origin, str) or len(origin) > 512:
            raise ValueError("Installer origin is invalid.")
        parsed = urlsplit(origin)
        hostname = parsed.hostname
        if parsed.scheme != "https" or not hostname or parsed.username is not None or parsed.password is not None or parsed.path or parsed.query or parsed.fragment:
            raise ValueError("Installer origin is invalid.")
        port = parsed.port
        if port is not None and not 1 <= port <= 65535:
            raise ValueError("Installer origin is invalid.")
        try:
            endpoint = str(ipaddress.ip_address(hostname))
            verify_option = "-verify_ip"
        except ValueError:
            if len(hostname) > 253 or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in hostname.split(".")):
                raise ValueError("Installer origin is invalid.")
            endpoint, verify_option = hostname, "-verify_hostname"
        rendered = "https://" + ("[" + endpoint + "]" if ":" in endpoint else endpoint) + (":" + str(port) if port not in (None, 443) else "")
        if origin != rendered:
            raise ValueError("Installer origin is not normalized.")
        ca_files = settings["caFiles"]
        if not isinstance(ca_files, list) or not 1 <= len(ca_files) <= 2 or len(set(ca_files)) != len(ca_files):
            raise ValueError("Installer CA enrollment is invalid.")
        certificates = []
        trusted = []
        ca_material = {}
        for filename in ca_files:
            path = safe_path(filename)
            data = protected_file(path, limit=4096)
            values = public_ca_certificates(data)
            if len(values) != 1 or any(item["sha256"] == values[0]["sha256"] for item in certificates):
                raise ValueError("Installer CA enrollment is invalid.")
            certificates.extend(values)
            trusted.extend(("-trusted", str(path)))
            ca_material[path] = data
        chain_path = safe_path(settings["certificateFile"])
        chain_data = protected_file(chain_path, limit=4 * 4096)
        leaf = _public_certificates(chain_data, 4)[0]
        enrolled_at = installer_trust_enrolled_at(settings, chain_data, ca_material,
                                                   lambda path: protected_file(path, secret=True, limit=8192),
                                                   now=dt.datetime.now(dt.timezone.utc))
        valid_leaf = _certificate_valid_at(leaf, enrolled_at) if enrolled_at is not None else _current_certificate(leaf)
        if not valid_leaf or ExtendedKeyUsageOID.SERVER_AUTH not in leaf.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value:
            raise ValueError("Installer certificate purpose or validity is invalid.")
        san = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        if verify_option == "-verify_ip":
            matches = ipaddress.ip_address(endpoint) in san.get_values_for_type(x509.IPAddress)
        else:
            names = [name.lower() for name in san.get_values_for_type(x509.DNSName)]
            matches = any(endpoint == name or name.startswith("*.") and endpoint.endswith(name[1:]) and len(endpoint.split(".")) == len(name.split(".")) for name in names)
        if not matches:
            raise ValueError("Installer certificate does not cover its origin.")
        at_time = ["-attime", str(int(enrolled_at.timestamp()))] if enrolled_at is not None else []
        run([tool("openssl"), "verify", *at_time, "-purpose", "sslserver", verify_option, endpoint, "-no-CAfile", "-no-CApath", "-no-CAstore",
             *trusted, "-untrusted", str(chain_path), str(chain_path)])
        return {"origin": origin, "certificates": certificates}
    except (AdapterError, OSError, ValueError, TypeError, KeyError, RecursionError, x509.ExtensionNotFound):
        fail("bootstrap_trust_unverified")


def verify_host_firewall(assignment: dict):
    """A namespace cannot be ready through missing or changed host filter rules."""
    scope_digest, program_digest = assignment.get("firewallScopeDigest"), assignment.get("firewallProgramSha256")
    if not isinstance(scope_digest, str) or not HEX.fullmatch(scope_digest) or not isinstance(program_digest, str) or not HEX.fullmatch(program_digest):
        fail("namespace_network_unverified")
    if hashlib.sha256(protected_file(Path(__file__).absolute().with_name("firewall.py"))).hexdigest() != program_digest:
        fail("namespace_network_unverified")
    try:
        return FirewallManager(system=FirewallSystem(remaining=remaining)).verify(scope_digest)
    except FirewallError as error:
        fail("namespace_network_unverified", error.certainty)


def service_name(namespace: str, protocol: str) -> str:
    if protocol not in (*PROTOCOLS, "ipsec"):
        fail("protocol_service_unavailable")
    return f"jupiter-router-tunnel-{namespace}-{protocol}.service"


def openvpn_certificate_name(settings: dict, router_id: int) -> str:
    name = settings.get("clientCertificateCommonNames", {}).get(str(router_id))
    if settings.get("openvpnTrustVerified") is not True or not isinstance(name, str) or not CERTIFICATE_NAME.fullmatch(name) or not HEX.fullmatch(settings.get("clientCaSha256", "")):
        fail("openvpn_client_identity_required")
    return name


def openvpn_client_ca(settings: dict):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes
    if not settings.get("caCertificateFile"):
        fail("openvpn_client_identity_required")
    ca = x509.load_pem_x509_certificate(protected_file(safe_path(settings["caCertificateFile"])))
    if settings.get("openvpnTrustVerified") is not True or ca.fingerprint(hashes.SHA256()).hex() != settings.get("clientCaSha256"):
        fail("tls_certificate_invalid")
    try:
        if not ca.extensions.get_extension_for_class(x509.BasicConstraints).value.ca:
            fail("tls_certificate_invalid")
    except x509.ExtensionNotFound:
        fail("tls_certificate_invalid")


def immutable_service_files(assignment: dict, protocol: str, directory: Path) -> dict[str, str]:
    settings = protocol_settings(assignment, "l2tp" if protocol == "ipsec" else protocol)
    paths = {directory / "service.conf"} if protocol != "ipsec" else {directory / "strongswan.conf", directory / "swanctl.conf"}
    if protocol in ("sstp", "openvpn"):
        paths.update(safe_path(settings[name]) for name in ("serverCertificateFile", "serverKeyFile", "serverCaFile"))
    if protocol == "openvpn":
        paths.update((safe_path(settings.get("caCertificateFile") or settings["serverCaFile"]), Path(__file__).resolve()))
    if protocol == "ipsec":
        paths.update(strongswan_artifacts(assignment))
    executable = settings.get("accelDaemonFile") if protocol in ("sstp", "l2tp") else settings.get("openvpnFile", "/usr/sbin/openvpn") if protocol == "openvpn" else settings.get("charonFile", "/usr/lib/ipsec/charon-systemd")
    paths.add(safe_path(executable))
    return {str(path): hashlib.sha256(protected_file(path, limit=32 * MAX_FILE)).hexdigest() for path in sorted(paths)}


def render_accel(assignment: dict, protocol: str, directory: Path, runtime: Path) -> str:
    network = network_policy(assignment)
    settings = protocol_settings(assignment, protocol)
    if protocol not in ("sstp", "l2tp"):
        fail("protocol_service_unavailable")
    cli = settings.get("cliPort", 2001 if protocol == "l2tp" else 2002)
    if type(cli) is not int or not 1024 <= cli <= 65535:
        fail("protocol_listener_unverified")
    lines = ["[modules]", protocol, "auth_mschap_v2", "chap-secrets", "[core]", "thread-count=1",
             "[common]", "single-session=deny", "[ppp]", "ipv4=require", "ipv6=deny", "mtu=1400", "mru=1400",
             "lcp-echo-interval=20", "lcp-echo-timeout=90", "[chap-secrets]", "encrypted=1", "username-hash=sha256",
             f"chap-secrets={directory / 'chap-secrets'}", f"gw-ip-address={assignment['pool']['gateway']}",
             f"[{protocol}]", f"bind={ipaddress.IPv4Interface(network['namespaceAddress']).ip}", f"port={settings['port']}",
             "verbose=0", f"ifname={'jrl' if protocol == 'l2tp' else 'jrs'}%d"]
    if protocol == "sstp":
        lines += ["accept=ssl", "ssl-protocol=tls1.2,tls1.3", "ssl-ciphers=HIGH:!aNULL:!MD5:!RC4", "cert-hash-proto=sha256",
                  f"ssl-pemfile={safe_path(settings['serverCertificateFile'])}", f"ssl-keyfile={safe_path(settings['serverKeyFile'])}",
                  f"host-name={settings['endpoint']}", "http-error=deny"]
    else:
        lines += ["use-ephemeral-ports=0", "mppe=allow"]
    lines += ["[cli]", f"tcp=127.0.0.1:{cli}", "verbose=0"]
    return "\n".join(lines) + "\n"


def render_openvpn(assignment: dict, directory: Path, runtime: Path, program: Path) -> str:
    network = network_policy(assignment)
    settings = protocol_settings(assignment, "openvpn")
    network_pool = ipaddress.IPv4Network(assignment["pool"]["cidr"])
    auth = settings.get("auth", "SHA256")
    if auth not in ("SHA256", "SHA1"):
        fail("openvpn_version_incompatible")
    lines = ["mode server", "tls-server", "proto tcp-server", "dev jrovpn", "dev-type tun", "topology subnet",
             f"local {ipaddress.IPv4Interface(network['namespaceAddress']).ip}", f"port {settings['port']}",
             f"ifconfig {assignment['pool']['gateway']} {network_pool.netmask}", f"route {network_pool.network_address} {network_pool.netmask}",
             "tls-version-min 1.2", "verify-client-cert " + ("optional" if settings.get("allowPasswordTls") is True else "require"), "remote-cert-tls client", "dh none",
             "data-ciphers AES-256-CBC", "data-ciphers-fallback AES-256-CBC", f"auth {auth}",
             f"ca {safe_path(settings.get('caCertificateFile') or settings['serverCaFile'])}", f"cert {safe_path(settings['serverCertificateFile'])}", f"key {safe_path(settings['serverKeyFile'])}",
             "username-as-common-name", "script-security 2", f'auth-user-pass-verify "/usr/bin/python3 -I -B {safe_path(str(program))} openvpn-auth {directory / "accounts.json"}" via-file',
             f"client-config-dir {directory / 'clients'}", "ccd-exclusive", f"tmp-dir {runtime / 'tmp'}",
             f"status {runtime / 'status.tsv'} 5", "status-version 3", f"management {runtime / 'management.sock'} unix",
             "keepalive 10 90", "persist-key", "persist-tun", "verb 0", "mute 10"]
    return "\n".join(lines) + "\n"


def render_strongswan(assignment: dict, runtime: Path) -> tuple[str, str]:
    network = network_policy(assignment)
    settings = protocol_settings(assignment, "l2tp")
    address = str(ipaddress.IPv4Interface(network["namespaceAddress"]).ip)
    psk = protected_file(safe_path(settings["ipsecSecretFile"]), secret=True, limit=1024).strip()
    if not psk or not hmac.compare_digest(hashlib.sha256(psk).hexdigest(), settings.get("ipsecSecretSha256", "")):
        fail("ipsec_protection_unverified")
    config = f"""charon-systemd {{
  load = {' '.join(STRONGSWAN_MODULES)}
  install_routes = no
  interfaces_use = {network['namespaceInterface']}
  plugins {{ vici {{ socket = unix://{runtime / 'charon.vici'} }} }}
}}
"""
    connection = f"""connections {{
  managed-l2tp {{
    version = 1
    local_addrs = {address}
    remote_addrs = %any
    proposals = aes256-sha256-modp2048,aes256-sha1-modp2048,aes256-sha1-modp1024
    local {{ auth = psk }}
    remote {{ auth = psk }}
    children {{
      protected-l2tp {{
        mode = transport
        local_ts = dynamic[udp/1701]
        remote_ts = dynamic[udp]
        esp_proposals = aes256-sha256,aes256-sha1
        reqid = 1
        start_action = none
        dpd_action = clear
      }}
    }}
  }}
}}
secrets {{ ike-managed {{ secret = 0x{psk.hex()} }} }}
"""
    return config, connection


def parse_accel_sessions(output: str) -> list[dict]:
    result = []
    header = False
    for line in output.splitlines():
        values = [item.strip() for item in line.split("|")]
        if [item.lower() for item in values] == ["username", "ip", "type", "state"]:
            header = True
            continue
        if header and line.strip() and not re.fullmatch(r"[-+\s]+", line):
            # accel-ppp 1.15 prints start/active/finish/unk. Keep every known
            # state: a session that is still terminating is not absent.
            if len(values) != 4 or values[2] not in ("sstp", "l2tp") or values[3] not in ("start", "active", "finish", "unk"):
                fail("native_observation_failed", "unknown")
            result.append(dict(zip(("username", "address", "protocol", "state"), values)))
    if not header or re.search(r"\b(error|unknown command|failed)\b", output, re.I):
        fail("native_observation_failed", "unknown")
    return result


def parse_openvpn_sessions(output: str) -> list[dict]:
    header = None
    result = []
    complete = False
    for line in output.splitlines():
        fields = line.split("\t")
        if fields[:2] == ["HEADER", "CLIENT_LIST"]:
            header = fields[2:]
            if "Common Name" not in header or "Virtual Address" not in header:
                fail("native_observation_failed", "unknown")
        elif fields[:1] == ["CLIENT_LIST"]:
            if not header or len(fields[1:]) != len(header):
                fail("native_observation_failed", "unknown")
            entry = dict(zip(header, fields[1:]))
            if entry.get("Common Name") and entry.get("Virtual Address"):
                result.append({"username": entry["Common Name"], "address": entry["Virtual Address"]})
        elif fields == ["END"]:
            complete = True
    if header is None or not complete:
        fail("native_observation_failed", "unknown")
    return result


class NativeAdapter:
    def __init__(self, state_root: str):
        self.root = safe_path(state_root)

    @contextlib.contextmanager
    def request_context(self, timeout_seconds: float):
        """One budget covers the core's mutation plus independent readback."""
        if not isinstance(timeout_seconds, (int, float)) or not 0 < timeout_seconds <= 10:
            fail("native_command_failed")
        token = REQUEST_DEADLINE.set(time.monotonic() + remaining(timeout_seconds))
        try:
            yield
            remaining()
        finally:
            REQUEST_DEADLINE.reset(token)

    def _directory(self, assignment: dict) -> Path:
        if os.geteuid() != 0:
            fail("host_privileges_required")
        directory = self.root / namespace_name(assignment)
        private_directory(self.root)
        if not directory.exists():
            fail("namespace_not_installed")
        private_directory(directory)
        owner = json.loads(protected_file(directory / "owner.json", secret=True))
        if owner != {"tenantId": assignment["tenantId"], "namespace": assignment["namespace"], "networkDigest": hashlib.sha256(canonical(network_policy(assignment))).hexdigest()}:
            fail("namespace_identity_mismatch")
        return directory

    @contextlib.contextmanager
    def _lock(self, directory: Path):
        descriptor = os.open(directory / "operation.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            info = os.fstat(descriptor)
            if info.st_uid != 0 or info.st_mode & 0o077 or info.st_nlink != 1:
                fail("namespace_identity_mismatch")
            deadline = time.monotonic() + remaining(3)
            while True:
                remaining()
                try:
                    fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        fail("native_command_failed")
                    time.sleep(0.025)
            yield
        finally:
            os.close(descriptor)

    def _in_namespace(self, assignment: dict, command: list[str], data: bytes | None = None) -> str:
        return run([tool("ip"), "netns", "exec", namespace_name(assignment), *command], data)

    def _service(self, assignment: dict, protocol: str, starting: bool = False):
        output = run([tool("systemctl"), "show", service_name(namespace_name(assignment), protocol), "--property=ActiveState,MainPID", "--no-pager"])
        values = dict(line.split("=", 1) for line in output.splitlines() if "=" in line)
        if values.get("ActiveState") not in ({"active", "activating"} if starting else {"active"}) or not values.get("MainPID", "").isdigit() or int(values["MainPID"]) < 1:
            fail("protocol_service_unavailable")
        try:
            if os.stat(f"/proc/{values['MainPID']}/ns/net").st_ino != os.stat("/run/netns/" + assignment["namespace"]).st_ino:
                fail("namespace_identity_mismatch")
            with open(f"/proc/{values['MainPID']}/cmdline", "rb") as stream:
                command = stream.read(8193)
            if len(command) > 8192:
                fail("protocol_service_unavailable")
            arguments = [item.decode() for item in command.split(b"\0") if item]
            settings = protocol_settings(assignment, "l2tp" if protocol == "ipsec" else protocol)
            directory = self.root / assignment["namespace"] / protocol
            if protocol in ("l2tp", "sstp"):
                expected = [str(safe_path(settings["accelDaemonFile"])), "-c", str(directory / "service.conf")]
            elif protocol == "openvpn":
                expected = [str(safe_path(settings.get("openvpnFile", "/usr/sbin/openvpn"))), "--config", str(directory / "service.conf")]
            else:
                expected = [str(safe_path(settings.get("charonFile", "/usr/lib/ipsec/charon-systemd")))]
                with open(f"/proc/{values['MainPID']}/environ", "rb") as stream:
                    environment = stream.read(65537)
                if len(environment) > 65536 or ("STRONGSWAN_CONF=" + str(directory / "strongswan.conf")).encode() not in environment.split(b"\0"):
                    fail("protocol_service_unavailable")
            if arguments != expected:
                fail("protocol_service_unavailable")
        except FileNotFoundError:
            fail("namespace_not_installed")
        return int(values["MainPID"])

    def _loaded_configuration(self, assignment: dict, protocol: str, pid: int):
        directory = self.root / namespace_name(assignment) / protocol
        receipt = json.loads(protected_file(directory / "loaded-config.json", secret=True))
        if receipt.get("pid") != pid or receipt.get("files") != immutable_service_files(assignment, protocol, directory):
            fail("profile_readback_mismatch", "unknown")

    def _listener(self, assignment: dict, transport: str, port: int, pid: int, wildcard: bool = False):
        output = self._in_namespace(assignment, [tool("ss"), "-H", "-lnp" + ("t" if transport == "tcp" else "u"), "sport", "=", ":" + str(port)])
        address = str(ipaddress.IPv4Interface(network_policy(assignment)["namespaceAddress"]).ip)
        for line in output.splitlines():
            fields = line.split()
            accepted = {address + ":" + str(port)} | ({"0.0.0.0:" + str(port), "*:" + str(port)} if wildcard else set())
            if len(fields) >= 5 and fields[3] in accepted and re.search(r"\bpid=" + str(pid) + r",", line):
                return
        fail("protocol_listener_unverified")

    def _accel(self, assignment: dict, protocol: str, command: list[str]) -> str:
        settings = protocol_settings(assignment, protocol)
        manifest = verify_accel_artifact(assignment)
        for kind in ("Daemon", "Cmd"):
            binary = safe_path(settings.get("accel" + kind + "File", ""))
            digest = settings.get("accel" + kind + "Sha256", "")
            record = manifest.get("binaries", {}).get("accel" + kind, {})
            if record.get("path") != str(binary) or record.get("sha256") != digest:
                fail("accel_package_unverified")
            if not HEX.fullmatch(digest) or hashlib.sha256(protected_file(binary, limit=32 * MAX_FILE)).hexdigest() != digest:
                fail("accel_package_unverified")
        cli = settings.get("cliPort", 2001 if protocol == "l2tp" else 2002)
        return self._in_namespace(assignment, [settings["accelCmdFile"], "-n", "-H", "127.0.0.1", "-p", str(cli), "-t", "3s", *command])

    def _ready(self, assignment: dict, protocol: str, router_id: int | None):
        directory = self._directory(assignment)
        settings = protocol_settings(assignment, protocol)
        verify_host_firewall(assignment)
        self._in_namespace(assignment, [tool("ip"), "-j", "link", "show", "dev", network_policy(assignment)["namespaceInterface"]])
        receipt = json.loads(protected_file(directory / "network-readback.json", secret=True))
        observed = nft_snapshot(json.loads(self._in_namespace(assignment, [tool("nft"), "-j", "list", "table", "inet", "jrt_isolation"])))
        if (receipt.get("namespaceInode") != os.stat("/run/netns/" + assignment["namespace"]).st_ino or
                receipt.get("firewallSha256") != hashlib.sha256(canonical(observed)).hexdigest() or
                receipt.get("hostFilterScopeDigest") != assignment.get("firewallScopeDigest")):
            fail("namespace_network_unverified")
        if protocol == "wireguard":
            iface = settings.get("interface", "jrtwg0")
            if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}", iface):
                fail("wireguard_identity_mismatch")
            public_key = self._in_namespace(assignment, [tool("wg"), "show", iface, "public-key"]).strip()
            port = self._in_namespace(assignment, [tool("wg"), "show", iface, "listen-port"]).strip()
            if public_key != settings.get("serverPublicKey") or port != str(settings["port"]):
                fail("wireguard_identity_mismatch")
        else:
            if hashlib.sha256(protected_file(Path(__file__).resolve())).hexdigest() != assignment.get("nativeProgramSha256"):
                fail("profile_readback_mismatch", "unknown")
            pid = self._service(assignment, protocol)
            self._loaded_configuration(assignment, protocol, pid)
            self._listener(assignment, "udp" if protocol == "l2tp" else "tcp", settings["port"], pid)
            runtime = Path("/run/jupiter-router-tunnel") / assignment["namespace"] / protocol
            target = directory / protocol
            expected = render_accel(assignment, protocol, target, runtime) if protocol in ("sstp", "l2tp") else render_openvpn(assignment, target, runtime, Path(__file__).resolve())
            if protected_file(target / "service.conf", secret=True) != expected.encode():
                fail("profile_readback_mismatch", "unknown")
            if protocol in ("sstp", "openvpn"):
                tls_material(settings)
            if protocol in ("sstp", "l2tp"):
                self._accel(assignment, protocol, ["show", "sessions", "username,ip,type,state"])
            if protocol == "l2tp":
                ipsec_pid = self._service(assignment, "ipsec")
                self._loaded_configuration(assignment, "ipsec", ipsec_pid)
                for port in (500, 4500):
                    self._listener(assignment, "udp", port, ipsec_pid, wildcard=True)
                strongswan, connections = render_strongswan(assignment, Path("/run/jupiter-router-tunnel") / assignment["namespace"] / "ipsec")
                if protected_file(directory / "ipsec" / "strongswan.conf", secret=True) != strongswan.encode() or protected_file(directory / "ipsec" / "swanctl.conf", secret=True) != connections.encode():
                    fail("ipsec_protection_unverified")
                config = self._in_namespace(assignment, [tool("swanctl"), "--list-conns", "--uri", "unix:///run/jupiter-router-tunnel/" + assignment["namespace"] + "/ipsec/charon.vici"])
                if "managed-l2tp" not in config or "TRANSPORT" not in config.upper():
                    fail("ipsec_protection_unverified")
            if protocol == "openvpn":
                if settings.get("caCertificateFile") or settings.get("allowPasswordTls") is not True:
                    openvpn_client_ca(settings)
                if settings.get("allowPasswordTls") is not True and router_id is not None:
                    openvpn_certificate_name(settings, router_id)
        return directory

    def capabilities(self, assignment: dict, router_id: int) -> list[str]:
        supported = []
        for protocol in PROTOCOLS:
            if protocol not in assignment.get("protocols", {}):
                continue
            try:
                self._ready(assignment, protocol, router_id)
                supported.append(protocol)
            except (AdapterError, OSError, ValueError, KeyError):
                continue
        return supported

    def node_health(self, assignment: dict) -> list[dict]:
        """Read actual installed handlers without inventing a router identity.

        Native readiness is separate from public ingress and full router
        authentication. Only aggregate counts cross this public boundary.
        """
        result = []
        for protocol in PROTOCOLS:
            if protocol not in assignment.get("protocols", {}):
                continue
            settings = protocol_settings(assignment, protocol)
            listeners = [{"transport": "udp" if protocol in ("wireguard", "l2tp") else "tcp", "port": settings["port"]}]
            if protocol == "l2tp":
                listeners += [{"transport": "udp", "port": 500}, {"transport": "udp", "port": 4500}]
            sessions = {"active": None, "observed": False, "basis": "recent-handshake-180s" if protocol == "wireguard" else "connected-session"}
            item = {"protocol": protocol, "ready": False, "code": "protocol_service_unavailable", "listeners": listeners, "sessions": sessions}
            try:
                self._ready(assignment, protocol, None)
                item.update(ready=True, code="verified")
            except AdapterError as error:
                item["code"] = error.code
            except (OSError, ValueError, KeyError):
                pass
            if item["ready"]:
                try:
                    if protocol == "wireguard":
                        output = self._in_namespace(assignment, [tool("wg"), "show", settings.get("interface", "jrtwg0"), "latest-handshakes"])
                        stamps, seen = [], set()
                        for line in output.splitlines():
                            fields = line.split("\t")
                            if len(fields) != 2 or len(base64.b64decode(fields[0], validate=True)) != 32 or fields[0] in seen or not fields[1].isdigit():
                                fail("native_observation_failed", "unknown")
                            seen.add(fields[0]); stamps.append(int(fields[1]))
                        moment = time.time()
                        active = sum(1 for stamp in stamps if 0 <= moment - stamp <= 180)
                    else:
                        rows = self._sessions(assignment, protocol)
                        active = len(rows) if protocol == "openvpn" else sum(1 for row in rows if row["protocol"] == protocol and row["state"] == "active")
                    if active > 1000000:
                        fail("native_observation_failed", "unknown")
                    sessions.update(active=active, observed=True)
                except (AdapterError, OSError, ValueError, KeyError):
                    # A failed count is unknown, never a fabricated zero. It
                    # does not invalidate the independent listener readback.
                    pass
            result.append(item)
        return result

    def capability_metadata(self, assignment: dict, router_id: int, available: list[str]) -> dict:
        """Project only protocols whose current native readiness was verified."""
        if not isinstance(available, list) or len(set(available)) != len(available) or any(protocol not in PROTOCOLS for protocol in available):
            fail("protocol_service_unavailable")
        listeners = []
        for protocol in available:
            settings = protocol_settings(assignment, protocol)
            listener = {"protocol": protocol, "endpoint": settings["endpoint"], "port": settings["port"]}
            if protocol == "wireguard":
                public_key = settings.get("serverPublicKey")
                try:
                    if not isinstance(public_key, str) or len(base64.b64decode(public_key, validate=True)) != 32:
                        raise ValueError("WireGuard public key is invalid.")
                except (ValueError, TypeError):
                    fail("wireguard_identity_mismatch")
                listener["serverPublicKey"] = public_key
            if protocol == "openvpn":
                auth = settings.get("auth", "SHA256")
                if auth not in ("SHA1", "SHA256"):
                    fail("openvpn_version_incompatible")
                listener.update(openvpnCompatibility="routeros6" if auth == "SHA1" else "routeros7", auth=auth,
                                allowPasswordTls=settings.get("allowPasswordTls") is True)
            if protocol in ("sstp", "openvpn"):
                listener["serverTrust"] = {"certificates": public_ca_certificates(protected_file(safe_path(settings["serverCaFile"]), limit=2 * 4096))}
            listeners.append(listener)
        result = {"installerTrust": installer_trust_material(assignment), "listeners": listeners}
        if len(canonical(result)) > 24576:
            fail("bootstrap_trust_unverified")
        return result

    def l2tp_enrollment(self, assignment: dict, router_id: int) -> str:
        """Private controller-only credential enrollment; never a capability."""
        self._ready(assignment, "l2tp", router_id)
        settings = protocol_settings(assignment, "l2tp")
        try:
            data = protected_file(safe_path(settings["ipsecSecretFile"]), secret=True, limit=1024).strip()
            secret = data.decode("utf-8", "strict")
            expected = settings.get("ipsecSecretSha256", "")
            if (not 1 <= len(secret) <= 256 or any(ord(char) < 32 or ord(char) == 127 for char in secret) or
                    not isinstance(expected, str) or not HEX.fullmatch(expected) or
                    not hmac.compare_digest(hashlib.sha256(data).hexdigest(), expected)):
                fail("ipsec_protection_unverified")
            return secret
        except (OSError, UnicodeError, ValueError, TypeError, KeyError):
            fail("ipsec_protection_unverified")

    def _manifest(self, directory: Path, profile: dict) -> tuple[Path, dict | None]:
        path = directory / "profiles" / (str(profile["routerId"]) + ".json")
        if not path.exists():
            return path, None
        value = json.loads(protected_file(path, secret=True))
        if value.get("identity") != identity(profile):
            fail("profile_identity_conflict")
        return path, value

    def _reconcile_retired(self, assignment: dict, directory: Path, profile: dict):
        """Recover a crash after removal, without taking over an old resource."""
        path = directory / "profiles" / (str(profile["routerId"]) + ".json")
        if not path.exists():
            return
        previous = json.loads(protected_file(path, secret=True))
        old = previous.get("identity", {})
        if old == identity(profile):
            return
        if previous.get("retired") is not True or old.get("tenantId") != assignment["tenantId"] or old.get("routerId") != profile["routerId"] or old.get("protocol") not in PROTOCOLS:
            fail("profile_identity_conflict")
        retired = {**old, "config": {"protocol": old["protocol"]}}
        for key in ("username", "clientPublicKey"):
            if key in previous:
                retired[key] = previous[key]
        # No password is needed to prove absence. Any surviving account, peer,
        # route or session prevents this exact retired record being removed.
        if self.observe(assignment, retired).state != "absent":
            fail("retirement_unconfirmed", "unknown")
        path.unlink()

    def _accounts(self, directory: Path) -> dict:
        path = directory / "accounts.json"
        return json.loads(protected_file(path, secret=True)) if path.exists() else {}

    def _save_accounts(self, assignment: dict, directory: Path, protocol: str, accounts: dict):
        encoded = canonical(accounts)
        if len(accounts) > 4096 or len(encoded) > MAX_FILE:
            fail("profile_identity_conflict")
        atomic_write(directory / "accounts.json", encoded)
        if protocol in ("sstp", "l2tp"):
            lines = [f"{hashlib.sha256(username.encode()).hexdigest()} * {value['ntHash']} {value['address']}" for username, value in sorted(accounts.items())]
            atomic_write(directory / "chap-secrets", ("\n".join(lines) + "\n").encode())
            response = self._accel(assignment, protocol, ["reload"])
            if re.search(r"\b(error|failed|unknown command)\b", response, re.I):
                fail("native_command_failed", "unknown")

    def prepare(self, assignment: dict, profile: dict) -> None:
        protocol = profile["config"]["protocol"]
        directory = self._ready(assignment, protocol, profile["routerId"])
        settings = protocol_settings(assignment, protocol)
        with self._lock(directory):
            self._reconcile_retired(assignment, directory, profile)
            path, previous = self._manifest(directory, profile)
            if previous and previous.get("retired"):
                fail("profile_identity_conflict")
            manifest = {"identity": identity(profile), "retired": False}
            if protocol == "wireguard":
                public_key = profile.get("clientPublicKey", "")
                try:
                    if len(base64.b64decode(public_key, validate=True)) != 32:
                        raise ValueError()
                except (ValueError, TypeError):
                    fail("wireguard_identity_mismatch")
                existing = dict(line.split("\t", 1) for line in self._in_namespace(assignment, [tool("wg"), "show", settings.get("interface", "jrtwg0"), "allowed-ips"]).splitlines() if "\t" in line)
                if public_key in existing and (previous is None or existing[public_key] != profile["address"] + "/32"):
                    fail("profile_identity_conflict")
                if any(ipaddress.IPv4Address(profile["address"]) in ipaddress.IPv4Network(address)
                       for key, addresses in existing.items() if key != public_key
                       for address in re.split(r"[,\s]+", addresses) if address and address != "(none)"):
                    fail("profile_identity_conflict")
                manifest["clientPublicKey"] = public_key
                atomic_write(path, canonical(manifest))
                self._in_namespace(assignment, [tool("wg"), "set", settings.get("interface", "jrtwg0"), "peer", public_key, "allowed-ips", profile["address"] + "/32"])
                self._in_namespace(assignment, [tool("ip"), "route", "replace", profile["address"] + "/32", "src", assignment["pool"]["gateway"], "dev", settings.get("interface", "jrtwg0")])
                return
            username, password = profile.get("username"), profile.get("password")
            username_pattern = USERNAME if protocol == "openvpn" else PPP_USERNAME
            password_limit = 233 if protocol == "openvpn" else 256
            if not isinstance(username, str) or not username_pattern.fullmatch(username) or not isinstance(password, str) or not 1 <= len(password) <= password_limit or any(ord(char) < 32 or ord(char) == 127 for char in password):
                fail("profile_identity_conflict")
            if protocol == "openvpn":
                auth = settings.get("auth", "SHA256")
                observed_version = profile.get("routerOsVersion")
                observed_major = re.match(r"([67])\.", str(observed_version))
                declared = profile["config"].get("openvpnCompatibility")
                target = declared or ("routeros" + observed_major[1] if observed_major else None)
                # The explicitly selected legacy SHA1 profile also works on
                # RouterOS 7. Omission keeps observed-version inference, and a
                # modern SHA256 profile never falls back to SHA1 implicitly.
                if (target not in ("routeros6", "routeros7") or observed_version is not None and observed_major is None or
                        target == "routeros7" and observed_major and observed_major[1] != "7" or
                        auth != ("SHA1" if target == "routeros6" else "SHA256")):
                    fail("openvpn_version_incompatible")
                certificate_required = bool(profile["config"].get("clientCertificate", "").strip())
                if certificate_required:
                    openvpn_certificate_name(settings, profile["routerId"])
                elif settings.get("allowPasswordTls") is not True:
                    fail("openvpn_client_identity_required")
            if protocol == "l2tp" and hashlib.sha256(profile.get("ipsecSecret", "").encode()).hexdigest() != settings.get("ipsecSecretSha256"):
                fail("ipsec_protection_unverified")
            target = directory / protocol
            accounts = self._accounts(target)
            if username in accounts and accounts[username].get("identity") != identity(profile):
                fail("profile_identity_conflict")
            if any(value.get("address") == profile["address"] for user, value in accounts.items() if user != username):
                fail("profile_identity_conflict")
            salt = os.urandom(16).hex()
            account = {"identity": identity(profile), "address": profile["address"], "salt": salt,
                       "passwordHash": hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=1).hex()}
            if protocol in ("l2tp", "sstp"):
                digest = run([tool("openssl"), "dgst", "-provider", "legacy", "-md4"], password.encode("utf-16le")).strip().split()[-1]
                if not re.fullmatch(r"[0-9a-fA-F]{32}", digest):
                    fail("native_dependency_missing")
                account["ntHash"] = digest.upper()
            else:
                account["certificateRequired"] = certificate_required
                if certificate_required:
                    account["certificateName"] = openvpn_certificate_name(settings, profile["routerId"])
            manifest["username"] = username
            atomic_write(path, canonical(manifest))
            accounts[username] = account
            self._save_accounts(assignment, target, protocol, accounts)
            if protocol == "openvpn":
                netmask = ipaddress.IPv4Network(assignment["pool"]["cidr"]).netmask
                atomic_write(target / "clients" / username, f"ifconfig-push {profile['address']} {netmask}\n".encode())

    def _sessions(self, assignment: dict, protocol: str) -> list[dict]:
        if protocol in ("sstp", "l2tp"):
            return parse_accel_sessions(self._accel(assignment, protocol, ["show", "sessions", "username,ip,type,state"]))
        return parse_openvpn_sessions(self._management(assignment, "status 3"))

    def _management(self, assignment: dict, command: str) -> str:
        path = Path("/run/jupiter-router-tunnel") / namespace_name(assignment) / "openvpn" / "management.sock"
        info = path.lstat()
        if not stat.S_ISSOCK(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
            fail("namespace_identity_mismatch")
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
            deadline = time.monotonic() + remaining(3)
            connection.settimeout(remaining(3))
            connection.connect(str(path))
            connection.sendall((command + "\nquit\n").encode())
            output = bytearray()
            while True:
                connection.settimeout(min(remaining(3), max(0.001, deadline - time.monotonic())))
                if time.monotonic() >= deadline:
                    fail("native_observation_failed", "unknown")
                chunk = connection.recv(65536)
                if not chunk:
                    break
                output.extend(chunk)
                if len(output) > MAX_FILE:
                    fail("native_observation_failed", "unknown")
            remaining()
            return output.decode("utf-8", "strict")

    def observe(self, assignment: dict, profile: dict) -> Observation:
        protocol = profile["config"]["protocol"]
        directory = self._ready(assignment, protocol, profile["routerId"])
        _, manifest = self._manifest(directory, profile)
        state = "absent"
        if protocol == "wireguard":
            iface = protocol_settings(assignment, protocol).get("interface", "jrtwg0")
            allowed = dict(line.split("\t", 1) for line in self._in_namespace(assignment, [tool("wg"), "show", iface, "allowed-ips"]).splitlines() if "\t" in line)
            key = profile["clientPublicKey"]
            routes = json.loads(self._in_namespace(assignment, [tool("ip"), "-j", "route", "show", "exact", profile["address"] + "/32"]))
            if key in allowed:
                if not manifest or manifest.get("retired") or allowed[key] != profile["address"] + "/32":
                    fail("profile_readback_mismatch", "unknown")
                state = "server_ready"
                if len(routes) != 1 or routes[0].get("dev") != iface or routes[0].get("prefsrc") != assignment["pool"]["gateway"]:
                    fail("profile_readback_mismatch", "unknown")
                times = dict(line.split("\t", 1) for line in self._in_namespace(assignment, [tool("wg"), "show", iface, "latest-handshakes"]).splitlines() if "\t" in line)
                handshake = times.get(key, "0")
                if handshake.isdigit() and 0 <= time.time() - int(handshake) <= 180:
                    state = "connected"
            elif routes or manifest and not manifest.get("retired"):
                fail("profile_readback_mismatch", "unknown")
        else:
            username = profile["username"]
            account = self._accounts(directory / protocol).get(username)
            sessions = [item for item in self._sessions(assignment, protocol) if item["username"] == username]
            if account:
                if not manifest or manifest.get("retired") or account.get("identity") != identity(profile) or account.get("address") != profile["address"]:
                    fail("profile_readback_mismatch", "unknown")
                if protocol == "openvpn":
                    netmask = ipaddress.IPv4Network(assignment["pool"]["cidr"]).netmask
                    expected = f"ifconfig-push {profile['address']} {netmask}\n".encode()
                    if protected_file(directory / protocol / "clients" / username, secret=True) != expected:
                        fail("profile_readback_mismatch", "unknown")
                    settings = protocol_settings(assignment, protocol)
                    certificate_required = bool(profile["config"].get("clientCertificate", "").strip())
                    if account.get("certificateRequired", bool(account.get("certificateName"))) != certificate_required:
                        fail("profile_readback_mismatch", "unknown")
                    if certificate_required and account.get("certificateName") != openvpn_certificate_name(settings, profile["routerId"]):
                        fail("profile_readback_mismatch", "unknown")
                    if not certificate_required and settings.get("allowPasswordTls") is not True:
                        fail("profile_readback_mismatch", "unknown")
                else:
                    accounts = self._accounts(directory / protocol)
                    expected = "\n".join(f"{hashlib.sha256(user.encode()).hexdigest()} * {value['ntHash']} {value['address']}" for user, value in sorted(accounts.items())) + "\n"
                    if protected_file(directory / protocol / "chap-secrets", secret=True) != expected.encode():
                        fail("profile_readback_mismatch", "unknown")
                    nt_hash = run([tool("openssl"), "dgst", "-provider", "legacy", "-md4"], profile["password"].encode("utf-16le")).strip().split()[-1]
                    if not re.fullmatch(r"[0-9a-fA-F]{32}", nt_hash) or not hmac.compare_digest(account.get("ntHash", ""), nt_hash.upper()):
                        fail("profile_readback_mismatch", "unknown")
                computed = hashlib.scrypt(profile["password"].encode(), salt=bytes.fromhex(account["salt"]), n=16384, r=8, p=1).hex()
                if not hmac.compare_digest(account.get("passwordHash", ""), computed):
                    fail("profile_readback_mismatch", "unknown")
                state = "server_ready"
                if len(sessions) == 1 and sessions[0]["address"] == profile["address"] and sessions[0].get("state", "active") == "active":
                    state = "connected"
                elif sessions:
                    fail("profile_readback_mismatch", "unknown")
            elif sessions or manifest and not manifest.get("retired"):
                fail("retirement_unconfirmed", "unknown")
        return Observation(assignment["tenantId"], profile["routerId"], profile["profileId"], profile["generation"], profile["address"], protocol,
                           profile["configurationDigest"], state, utc_now(), (), "verified")

    def retire(self, assignment: dict, profile: dict) -> None:
        protocol = profile["config"]["protocol"]
        directory = self._ready(assignment, protocol, profile["routerId"])
        with self._lock(directory):
            path, manifest = self._manifest(directory, profile)
            if manifest is None:
                if self.observe(assignment, profile).state != "absent":
                    fail("retirement_unconfirmed", "unknown")
                return
            manifest["retired"] = True
            atomic_write(path, canonical(manifest))
            if protocol == "wireguard":
                self._in_namespace(assignment, [tool("wg"), "set", protocol_settings(assignment, protocol).get("interface", "jrtwg0"), "peer", profile["clientPublicKey"], "remove"])
                interface = protocol_settings(assignment, protocol).get("interface", "jrtwg0")
                routes = json.loads(self._in_namespace(assignment, [tool("ip"), "-j", "route", "show", "exact", profile["address"] + "/32"]))
                if routes:
                    if len(routes) != 1 or routes[0].get("dev") != interface:
                        fail("profile_identity_conflict")
                    self._in_namespace(assignment, [tool("ip"), "route", "delete", profile["address"] + "/32", "dev", interface])
            else:
                username = profile["username"]
                accounts = self._accounts(directory / protocol)
                account = accounts.get(username)
                if account and account.get("identity") != identity(profile):
                    fail("profile_identity_conflict")
                accounts.pop(username, None)
                self._save_accounts(assignment, directory / protocol, protocol, accounts)
                if protocol == "openvpn":
                    client = directory / protocol / "clients" / username
                    if client.exists():
                        client.unlink()
                    self._management(assignment, "kill " + username)
                else:
                    self._accel(assignment, protocol, ["terminate", "username", username, "hard"])
            if self.observe(assignment, profile).state != "absent":
                fail("retirement_unconfirmed", "unknown")
            path.unlink()


def openvpn_auth(accounts_path: str, credential_path: str) -> int:
    """Always verify the password; require the selected certificate per profile."""
    try:
        accounts = json.loads(protected_file(safe_path(accounts_path), secret=True))
        credentials = protected_file(safe_path(credential_path), secret=True, limit=4096).decode().splitlines()
        if len(credentials) != 2 or not USERNAME.fullmatch(credentials[0]):
            return 1
        entry = accounts.get(credentials[0])
        if not entry:
            return 1
        # OpenVPN exports the verified certificate CN to this hook before
        # username-as-common-name replaces it. No certificate bypass exists for
        # a profile that selected mTLS, including legacy stored accounts.
        if entry.get("certificateRequired", bool(entry.get("certificateName"))):
            certificate = entry.get("certificateName")
            if not isinstance(certificate, str) or not CERTIFICATE_NAME.fullmatch(certificate) or not hmac.compare_digest(certificate, os.environ.get("common_name", "")):
                return 1
        computed = hashlib.scrypt(credentials[1].encode(), salt=bytes.fromhex(entry["salt"]), n=16384, r=8, p=1).hex()
        return 0 if hmac.compare_digest(entry["passwordHash"], computed) else 1
    except Exception:
        return 1


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "openvpn-auth":
        raise SystemExit(openvpn_auth(sys.argv[2], sys.argv[3]))
    raise SystemExit("Use the authenticated controller; no generic native command interface exists.")
