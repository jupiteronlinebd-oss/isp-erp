#!/usr/bin/python3
"""Host-local identity bootstrap and public ERP certificate enrollment.

This tool does not install or start services, change DNS/firewalls, upload Worker
secrets, or contact Cloudflare. ``init`` creates one fresh, protected directory;
an interrupted initialization is never resumed by regenerating keys. The private
bridge JSON remains on this host until the separately reviewed release step.

``erp-trust`` makes a verified TLS handshake only to the saved deployment origin,
then stages public certificates in a fresh snapshot. It neither requests HTTP
content nor changes an installed assignment. Raw openssl s_client output can
contain TLS session material: it is bounded in memory and NEVER logged/returned.

``control-certificate`` installs an already issued public certificate and its CA
against the unchanged host-local CSR/key. It verifies a protected public snapshot
offline before exclusive publication. An interrupted publication is preserved for
explicit recovery; a completed identical repeat does not rewrite any file.

Compatible with the installed Python cryptography 41.0.7 API.
"""
from __future__ import annotations

import argparse
import base64
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import selectors
import signal
import stat
import subprocess
import sys
import time
from urllib.parse import urlsplit

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ed25519, rsa, x25519
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID


SYSTEM_CA_BUNDLE = Path("/etc/ssl/certs/ca-certificates.crt")
OPENSSL = Path("/usr/bin/openssl")
IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}\Z")
PATH = re.compile(r"/[A-Za-z0-9_./-]{1,511}\Z")
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\Z")
HEX = re.compile(r"[0-9a-f]{64}\Z")
PEM = re.compile(rb"-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----")
IDENTITY_FILES = (
    "spec.json", "response.raw32", "request.pkcs8", "storage.raw32", "wireguard.key", "l2tp-ipsec.psk",
    "vpn-ca.key.pem", "vpn-ca.pem", "vpn-server.key.pem", "vpn-server.pem", "control.key.pem", "control.csr.pem",
    "bridge-config.json",
)


class EnrollmentError(Exception):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def fail(code: str):
    raise EnrollmentError(code)


def canonical(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")


def decode_json(data: bytes):
    if len(data) > 32768:
        fail("invalid_public_spec")
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                fail("invalid_public_spec")
            result[key] = value
        return result
    try:
        return json.loads(data, object_pairs_hook=pairs, parse_constant=lambda _: fail("invalid_public_spec"))
    except (ValueError, UnicodeError):
        fail("invalid_public_spec")


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def endpoint(value: str) -> str:
    if type(value) is not str or not 1 <= len(value) <= 253:
        fail("invalid_public_spec")
    try:
        parsed = ipaddress.ip_address(value)
        if str(parsed) != value or parsed.is_unspecified or parsed.is_multicast:
            fail("invalid_public_spec")
        return value
    except ValueError:
        if value != value.lower() or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part) for part in value.split(".")):
            fail("invalid_public_spec")
        return value


def origin(value: str) -> tuple[str, int]:
    if type(value) is not str or len(value) > 512:
        fail("invalid_public_spec")
    try:
        parsed = urlsplit(value)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username is not None or parsed.password is not None or parsed.path or parsed.query or parsed.fragment:
            fail("invalid_public_spec")
        host = endpoint(parsed.hostname)
        port = parsed.port or 443
        if not 1 <= port <= 65535:
            fail("invalid_public_spec")
        normalized = "https://" + ("[" + host + "]" if ":" in host else host) + (":" + str(port) if port != 443 else "")
        if normalized != value:
            fail("invalid_public_spec")
        return host, port
    except ValueError:
        fail("invalid_public_spec")


def validate_spec(value: dict) -> dict:
    if (type(value) is not dict or set(value) != {"schemaVersion", "hostId", "tenantId", "vpnEndpoint", "controlOrigin", "erpOrigin"} or
            type(value["schemaVersion"]) is not int or value["schemaVersion"] != 1 or
            any(type(value[name]) is not str or not IDENTIFIER.fullmatch(value[name]) for name in ("hostId", "tenantId"))):
        fail("invalid_public_spec")
    endpoint(value["vpnEndpoint"])
    origin(value["controlOrigin"])
    origin(value["erpOrigin"])
    if value["controlOrigin"] == value["erpOrigin"]:
        fail("invalid_public_spec")
    return dict(value)


def safe_path(value: str | Path) -> Path:
    text = str(value)
    if not PATH.fullmatch(text) or ".." in Path(text).parts or str(Path(text)) != text:
        fail("unsafe_destination")
    return Path(text)


def ancestors(path: Path, owner: int = 0, include_leaf: bool = False):
    for parent in ([path] if include_leaf else []) + list(path.parents):
        try:
            info = parent.lstat()
        except OSError:
            fail("unsafe_destination")
        sticky = parent in (Path("/tmp"), Path("/var/tmp")) and info.st_uid == 0 and bool(info.st_mode & stat.S_ISVTX)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid not in (0, owner) or info.st_mode & 0o022 and not sticky:
            fail("unsafe_destination")


def protected_file(path: Path, owner: int = 0, private: bool = True, limit: int = 32768) -> bytes:
    path = safe_path(path)
    ancestors(path, owner)
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
            info = os.fstat(stream.fileno())
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != owner or info.st_nlink != 1 or
                    info.st_mode & (0o077 if private else 0o022) or not 0 <= info.st_size <= limit):
                fail("unsafe_destination")
            data = stream.read(limit + 1)
            if len(data) > limit:
                fail("unsafe_destination")
            return data
    except OSError:
        fail("unsafe_destination")


class Directory:
    """Exclusive files under a previously checked protected directory inode."""
    def __init__(self, path: Path, owner: int = 0, create: bool = False):
        self.path, self.owner = safe_path(path), owner
        ancestors(self.path, owner)
        if create:
            try:
                os.mkdir(self.path, 0o700)
            except FileExistsError:
                fail("existing_destination")
            except OSError:
                fail("unsafe_destination")
            parent = os.open(self.path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(parent)
            finally:
                os.close(parent)
        try:
            self.fd = os.open(self.path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            info = os.fstat(self.fd)
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != owner or info.st_mode & 0o077:
                os.close(self.fd)
                fail("unsafe_destination")
        except OSError:
            fail("unsafe_destination")

    def __enter__(self):
        return self

    def __exit__(self, *args):
        os.close(self.fd)

    def write(self, name: str, data: bytes):
        if not NAME.fullmatch(name):
            fail("unsafe_destination")
        try:
            fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=self.fd)
            with os.fdopen(fd, "wb") as stream:
                os.fchmod(stream.fileno(), 0o600)
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            os.fsync(self.fd)
        except FileExistsError:
            fail("existing_destination")

    def receipt(self, value: dict):
        pending = "receipt-" + secrets.token_hex(8) + ".pending"
        self.write(pending, canonical(value) + b"\n")
        os.replace(pending, "receipt.json", src_dir_fd=self.fd, dst_dir_fd=self.fd)
        os.fsync(self.fd)


def pem_key(key) -> bytes:
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())


def public_key(key) -> bytes:
    return key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)


def certificate_times(certificate) -> tuple[datetime, datetime]:
    # cryptography 41 uses naive UTC properties; newer versions add aware ones.
    start = getattr(certificate, "not_valid_before_utc", None)
    end = getattr(certificate, "not_valid_after_utc", None)
    if start is None:
        start = certificate.not_valid_before.replace(tzinfo=timezone.utc)
    if end is None:
        end = certificate.not_valid_after.replace(tzinfo=timezone.utc)
    return start, end


def certificate_summary(certificate) -> dict:
    start, end = certificate_times(certificate)
    return {"sha256": certificate.fingerprint(hashes.SHA256()).hex(), "notBefore": iso(start), "notAfter": iso(end)}


def san_name(host: str):
    try:
        return x509.IPAddress(ipaddress.ip_address(host))
    except ValueError:
        return x509.DNSName(host)


def subject(label: str) -> x509.Name:
    # SAN is the authority for endpoint identity. X.509 CN is limited to 64 bytes.
    cn = label if len(label) <= 64 else hashlib.sha256(label.encode()).hexdigest()
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, cn)])


def create_vpn_certificates(spec: dict, now: datetime):
    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    server_key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    ca_name = subject(spec["hostId"] + ":" + spec["tenantId"] + ":VPN CA")
    ca = (x509.CertificateBuilder().subject_name(ca_name).issuer_name(ca_name).public_key(ca_key.public_key())
          .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=5)).not_valid_after(now + timedelta(days=3650))
          .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
          .add_extension(x509.KeyUsage(False, False, False, False, False, True, True, False, False), critical=True)
          .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
          .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
          .sign(ca_key, hashes.SHA256()))
    certificate = (x509.CertificateBuilder().subject_name(subject(spec["vpnEndpoint"])).issuer_name(ca.subject).public_key(server_key.public_key())
                   .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=5)).not_valid_after(now + timedelta(days=397))
                   .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
                   .add_extension(x509.SubjectAlternativeName([san_name(spec["vpnEndpoint"])]), critical=False)
                   .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
                   .add_extension(x509.KeyUsage(True, False, True, False, False, False, False, False, False), critical=True)
                   .add_extension(x509.SubjectKeyIdentifier.from_public_key(server_key.public_key()), critical=False)
                   .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
                   .sign(ca_key, hashes.SHA256()))
    return ca_key, ca, server_key, certificate


def initialize(spec: dict, path: Path, *, owner: int = 0, now: datetime | None = None) -> dict:
    spec = validate_spec(spec)
    now = now or datetime.now(timezone.utc)
    with Directory(path, owner, create=True) as directory:
        receipt = {"schemaVersion": 1, "kind": "router-tunnel-identity", "state": "initializing", "createdAt": iso(now),
                   "specSha256": hashlib.sha256(canonical(spec)).hexdigest()}
        directory.receipt(receipt)  # Durable BEFORE generating any private identity.
        try:
            response = ed25519.Ed25519PrivateKey.generate()
            request = ed25519.Ed25519PrivateKey.generate()
            wireguard = x25519.X25519PrivateKey.generate()
            request_der = request.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
            response_id = "response-" + hashlib.sha256(public_key(response)).hexdigest()[:16]
            request_id = "request-" + hashlib.sha256(public_key(request)).hexdigest()[:16]
            ca_key, ca, server_key, certificate = create_vpn_certificates(spec, now)
            control_key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
            control_host = origin(spec["controlOrigin"])[0]
            csr = (x509.CertificateSigningRequestBuilder().subject_name(subject(control_host))
                   .add_extension(x509.SubjectAlternativeName([san_name(control_host)]), critical=False)
                   .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
                   .sign(control_key, hashes.SHA256()))
            bridge = {"schemaVersion": 1, "connections": [{"tenantIds": [spec["tenantId"]], "hostId": spec["hostId"], "keyId": request_id,
                      "endpoint": spec["controlOrigin"], "privateKeyPkcs8": b64url(request_der),
                      "responseKeys": [{"keyId": response_id, "publicKey": b64url(public_key(response))}]}]}
            values = {
                "spec.json": canonical(spec) + b"\n",
                "response.raw32": response.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption()),
                "request.pkcs8": request_der, "storage.raw32": secrets.token_bytes(32),
                "wireguard.key": base64.b64encode(wireguard.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption())) + b"\n",
                "l2tp-ipsec.psk": secrets.token_urlsafe(48).encode("ascii") + b"\n",
                "vpn-ca.key.pem": pem_key(ca_key), "vpn-ca.pem": ca.public_bytes(serialization.Encoding.PEM),
                "vpn-server.key.pem": pem_key(server_key), "vpn-server.pem": certificate.public_bytes(serialization.Encoding.PEM),
                "control.key.pem": pem_key(control_key), "control.csr.pem": csr.public_bytes(serialization.Encoding.PEM),
                "bridge-config.json": canonical(bridge) + b"\n",
            }
            for name in IDENTITY_FILES:
                directory.write(name, values[name])
            receipt.update(state="complete", files={name: hashlib.sha256(values[name]).hexdigest() for name in IDENTITY_FILES})
            directory.receipt(receipt)
        except BaseException:
            # Preserve evidence and every partial key. No cleanup or regeneration.
            receipt["state"] = "incomplete"
            try:
                directory.receipt(receipt)
            except BaseException:
                pass
            raise
    return identity_report(path, owner=owner)


def identity_material(path: Path, owner: int = 0) -> tuple[dict, dict[str, bytes]]:
    with Directory(path, owner) as directory:
        receipt = decode_json(protected_file(directory.path / "receipt.json", owner))
        if type(receipt) is not dict or receipt.get("kind") != "router-tunnel-identity" or receipt.get("schemaVersion") != 1 or receipt.get("state") != "complete":
            fail("initialization_incomplete")
        manifest = receipt.get("files")
        if type(manifest) is not dict or set(manifest) != set(IDENTITY_FILES):
            fail("identity_changed")
        values = {}
        for name in IDENTITY_FILES:
            digest = manifest[name]
            if type(digest) is not str or not HEX.fullmatch(digest):
                fail("identity_changed")
            values[name] = protected_file(directory.path / name, owner)
            if hashlib.sha256(values[name]).hexdigest() != digest:
                fail("identity_changed")
        spec = validate_spec(decode_json(values["spec.json"]))
        if hashlib.sha256(canonical(spec)).hexdigest() != receipt.get("specSha256"):
            fail("identity_changed")
        return spec, values


def identity_report(path: Path, *, owner: int = 0) -> dict:
    spec, values = identity_material(path, owner)
    try:
        response = ed25519.Ed25519PrivateKey.from_private_bytes(values["response.raw32"])
        request = serialization.load_der_private_key(values["request.pkcs8"], password=None)
        if not isinstance(request, ed25519.Ed25519PrivateKey):
            fail("identity_changed")
        wg = x25519.X25519PrivateKey.from_private_bytes(base64.b64decode(values["wireguard.key"].strip(), validate=True))
        ca = x509.load_pem_x509_certificate(values["vpn-ca.pem"])
        server = x509.load_pem_x509_certificate(values["vpn-server.pem"])
        csr = x509.load_pem_x509_csr(values["control.csr.pem"])
        response_public, request_public = public_key(response), public_key(request)
        return {"schemaVersion": 1, "kind": "router-tunnel-public-enrollment", "state": "identity_prepared", "spec": spec,
                "directory": str(path), "responseKey": {"keyId": "response-" + hashlib.sha256(response_public).hexdigest()[:16],
                    "publicKey": b64url(response_public), "privateKeyFile": str(path / "response.raw32")},
                "requestKey": {"keyId": "request-" + hashlib.sha256(request_public).hexdigest()[:16], "publicKey": b64url(request_public), "tenantIds": [spec["tenantId"]]},
                "storageKeyFile": str(path / "storage.raw32"), "bridgeConfigFile": str(path / "bridge-config.json"),
                "wireguard": {"serverPublicKey": base64.b64encode(public_key(wg)).decode("ascii"), "serverPrivateKeyFile": str(path / "wireguard.key")},
                "l2tp": {"ipsecSecretFile": str(path / "l2tp-ipsec.psk"), "ipsecSecretSha256": hashlib.sha256(values["l2tp-ipsec.psk"].strip()).hexdigest()},
                "vpnTls": {"serverCaFile": str(path / "vpn-ca.pem"), "serverCertificateFile": str(path / "vpn-server.pem"),
                    "serverKeyFile": str(path / "vpn-server.key.pem"), "ca": certificate_summary(ca), "server": certificate_summary(server)},
                "controlTls": {"tlsServerName": origin(spec["controlOrigin"])[0], "tlsPrivateKeyFile": str(path / "control.key.pem"),
                    "csrFile": str(path / "control.csr.pem"), "csrPem": csr.public_bytes(serialization.Encoding.PEM).decode("ascii"),
                    "csrSha256": hashlib.sha256(csr.public_bytes(serialization.Encoding.DER)).hexdigest()},
                "activated": False}
    except (ValueError, TypeError):
        fail("identity_changed")


@dataclass(frozen=True)
class CommandResult:
    returncode: int
    stdout: bytes


class OpenSSLSystem:
    """Fixed executable, sanitized environment and bounded captured streams."""
    def __init__(self, timeout: float = 30.0):
        self.deadline = time.monotonic() + timeout

    def trust_bundle(self) -> bytes:
        return protected_file(SYSTEM_CA_BUNDLE, private=False, limit=2 * 1024 * 1024)

    def run(self, arguments: list[str]) -> CommandResult:
        protected_file(OPENSSL, private=False, limit=16 * 1024 * 1024)
        timeout = min(12.0, self.deadline - time.monotonic())
        if timeout <= 0:
            fail("trust_command_timeout")
        process = subprocess.Popen([str(OPENSSL), *arguments], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   close_fds=True, start_new_session=True,
                                   env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C", "OPENSSL_CONF": "/dev/null"})
        assert process.stdout is not None and process.stderr is not None
        output, count = bytearray(), 0
        deadline = time.monotonic() + timeout
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ, True)
                selector.register(process.stderr, selectors.EVENT_READ, False)
                while selector.get_map():
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        fail("trust_command_timeout")
                    for key, _ in selector.select(min(remaining, 0.2)):
                        data = os.read(key.fileobj.fileno(), 16384)
                        if not data:
                            selector.unregister(key.fileobj)
                            continue
                        count += len(data)
                        if count > 256 * 1024:
                            fail("trust_command_output_limit")
                        if key.data:
                            output.extend(data)
            process.wait(timeout=max(0.01, deadline - time.monotonic()))
            return CommandResult(process.returncode, bytes(output))
        except subprocess.TimeoutExpired:
            fail("trust_command_timeout")
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
            process.stdout.close()
            process.stderr.close()


def parse_certificates(data: bytes, maximum: int, *, transcript: bool = False) -> list:
    if not isinstance(data, bytes) or not data or len(data) > (256 * 1024 if transcript else maximum * 4096):
        fail("public_trust_unverified")
    blocks = PEM.findall(data)
    if not 1 <= len(blocks) <= maximum or not transcript and PEM.sub(b"", data).strip():
        fail("public_trust_unverified")
    result, seen = [], set()
    try:
        for block in blocks:
            if len(block) > 4096:
                fail("public_trust_unverified")
            certificate = x509.load_pem_x509_certificate(block)
            fingerprint = certificate.fingerprint(hashes.SHA256())
            if fingerprint in seen or len(certificate.public_bytes(serialization.Encoding.PEM)) > 4096:
                fail("public_trust_unverified")
            seen.add(fingerprint)
            result.append(certificate)
        return result
    except ValueError:
        fail("public_trust_unverified")


def current_ca(certificate, now: datetime) -> bool:
    try:
        begin, end = certificate_times(certificate)
        if not begin <= now < end or not certificate.extensions.get_extension_for_class(x509.BasicConstraints).value.ca:
            return False
        try:
            return certificate.extensions.get_extension_for_class(x509.KeyUsage).value.key_cert_sign
        except x509.ExtensionNotFound:
            return True
    except (ValueError, x509.ExtensionNotFound):
        return False


def validate_leaf(certificate, hostname: str, now: datetime):
    try:
        begin, end = certificate_times(certificate)
        if not begin <= now < end or ExtendedKeyUsageOID.SERVER_AUTH not in certificate.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value:
            fail("public_trust_unverified")
        try:
            if certificate.extensions.get_extension_for_class(x509.BasicConstraints).value.ca:
                fail("public_trust_unverified")
        except x509.ExtensionNotFound:
            pass
        sans = certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        try:
            matches = ipaddress.ip_address(hostname) in sans.get_values_for_type(x509.IPAddress)
        except ValueError:
            matches = any(hostname == name.lower() or name.startswith("*.") and hostname.endswith(name[1:].lower()) and
                          len(hostname.split(".")) == len(name.split(".")) for name in sans.get_values_for_type(x509.DNSName))
        if not matches:
            fail("public_trust_unverified")
    except (ValueError, x509.ExtensionNotFound):
        fail("public_trust_unverified")


def _control_identity(spec: dict, values: dict[str, bytes]) -> tuple[str, str, bytes]:
    """Only the original, signed CSR and its matching private key may enroll."""
    try:
        hostname = origin(spec["controlOrigin"])[0]
        csr = x509.load_pem_x509_csr(values["control.csr.pem"])
        key = serialization.load_pem_private_key(values["control.key.pem"], password=None)
        if (not isinstance(key, rsa.RSAPrivateKey) or key.key_size < 3072 or not csr.is_signature_valid or
                list(csr.extensions.get_extension_for_class(x509.SubjectAlternativeName).value) != [san_name(hostname)] or
                ExtendedKeyUsageOID.SERVER_AUTH not in csr.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value):
            fail("identity_changed")
        public = key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        if csr.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo) != public:
            fail("identity_changed")
        return hostname, hashlib.sha256(csr.public_bytes(serialization.Encoding.DER)).hexdigest(), public
    except (ValueError, TypeError, KeyError, x509.ExtensionNotFound):
        fail("identity_changed")


def _verify_control_chain(system: OpenSSLSystem, hostname: str, certificate: Path, ca: Path):
    option = "-verify_ip" if isinstance(san_name(hostname), x509.IPAddress) else "-verify_hostname"
    result = system.run(["verify", "-purpose", "sslserver", option, hostname, "-no-CAfile", "-no-CApath", "-no-CAstore",
                         "-trusted", str(ca), "-untrusted", str(certificate), str(certificate)])
    if result.returncode != 0:
        fail("public_trust_unverified")


def _replace_control_receipt(directory: Directory, previous: dict, value: dict):
    name = "control-tls-receipt.json"
    if protected_file(directory.path / name, directory.owner) != canonical(previous) + b"\n":
        fail("control_certificate_conflict")
    pending = "control-tls-receipt-" + secrets.token_hex(8) + ".pending"
    directory.write(pending, canonical(value) + b"\n")
    os.replace(pending, name, src_dir_fd=directory.fd, dst_dir_fd=directory.fd)
    os.fsync(directory.fd)


def _publish_control_file(stage: Directory, directory: Directory, name: str):
    # link() exposes a complete fsynced file and atomically refuses an existing
    # destination. Remove only our staging link afterwards; a crash leaves a
    # non-complete receipt and is never silently repaired/replayed.
    try:
        os.link(name, name, src_dir_fd=stage.fd, dst_dir_fd=directory.fd, follow_symlinks=False)
    except FileExistsError:
        fail("control_certificate_conflict")
    os.fsync(directory.fd)
    os.unlink(name, dir_fd=stage.fd)
    os.fsync(stage.fd)


def install_control_certificate(path: Path, certificate_file: Path, ca_file: Path, *, owner: int = 0,
                                certificate_sha256: str | None = None, ca_sha256: str | None = None,
                                system: OpenSSLSystem | None = None, now: datetime | None = None) -> dict:
    """Enroll public TLS files without rotating identity or activating a service."""
    for pin in (certificate_sha256, ca_sha256):
        if pin is not None and (type(pin) is not str or not HEX.fullmatch(pin)):
            fail("certificate_pin_invalid")
    now = now or datetime.now(timezone.utc)
    system = system or OpenSSLSystem()
    with Directory(path, owner) as directory:
        try:
            fcntl.flock(directory.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            fail("certificate_enrollment_busy")
        try:
            spec, values = identity_material(path, owner)
            hostname, csr_digest, public = _control_identity(spec, values)
            certificates = parse_certificates(protected_file(safe_path(certificate_file), owner, private=False, limit=16384), 4)
            authorities = parse_certificates(protected_file(safe_path(ca_file), owner, private=False, limit=4096), 1)
            leaf, authority = certificates[0], authorities[0]
            validate_leaf(leaf, hostname, now)
            try:
                if list(leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value) != [san_name(hostname)]:
                    fail("public_trust_unverified")
            except x509.ExtensionNotFound:
                fail("public_trust_unverified")
            if leaf.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo) != public:
                fail("control_certificate_key_mismatch")
            if not all(current_ca(item, now) for item in [*certificates[1:], authority]):
                fail("public_trust_unverified")
            for item, pin in ((leaf, certificate_sha256), (authority, ca_sha256)):
                if pin is not None and item.fingerprint(hashes.SHA256()).hex() != pin:
                    fail("certificate_pin_mismatch")
            payloads = {"control.crt.pem": b"".join(pem.public_bytes(serialization.Encoding.PEM) for pem in certificates),
                        "control-ca.pem": authority.public_bytes(serialization.Encoding.PEM)}
            files = {name: hashlib.sha256(data).hexdigest() for name, data in payloads.items()}
            binding = {"schemaVersion": 1, "kind": "router-tunnel-control-certificate", "specSha256": hashlib.sha256(canonical(spec)).hexdigest(),
                       "csrSha256": csr_digest, "files": files}
            names = [*payloads, "control-tls-receipt.json"]
            present = [os.path.lexists(path / name) for name in names]
            if any(present):
                if not all(present):
                    fail("control_certificate_incomplete")
                receipt = decode_json(protected_file(path / "control-tls-receipt.json", owner))
                if type(receipt) is not dict or receipt.get("state") != "complete":
                    fail("control_certificate_incomplete")
                if any(receipt.get(name) != value for name, value in binding.items()):
                    fail("control_certificate_conflict")
                for name, data in payloads.items():
                    if protected_file(path / name, owner, limit=16384) != data:
                        fail("control_certificate_conflict")
                _verify_control_chain(system, hostname, path / "control.crt.pem", path / "control-ca.pem")
                action = "already_present"
            else:
                # Use protected immutable snapshots for OpenSSL: input files can
                # be replaced by an operator without changing what we verified.
                with Directory(path / ("control-tls-stage-" + secrets.token_hex(8)), owner, create=True) as stage:
                    for name, data in payloads.items():
                        stage.write(name, data)
                    _verify_control_chain(system, hostname, stage.path / "control.crt.pem", stage.path / "control-ca.pem")
                    # Recheck the exact immutable identity before the first
                    # published TLS file; identity receipts are never modified.
                    if identity_material(path, owner) != (spec, values):
                        fail("identity_changed")
                    receipt = {**binding, "state": "publishing", "createdAt": iso(now), "stageDirectory": str(stage.path)}
                    directory.write("control-tls-receipt.json", canonical(receipt) + b"\n")
                    try:
                        for name in payloads:
                            _publish_control_file(stage, directory, name)
                        for name, data in payloads.items():
                            if protected_file(path / name, owner, limit=16384) != data:
                                fail("control_certificate_conflict")
                        complete = {**receipt, "state": "complete"}
                        _replace_control_receipt(directory, receipt, complete)
                    except BaseException:
                        try:
                            _replace_control_receipt(directory, receipt, {**receipt, "state": "incomplete"})
                        except BaseException:
                            pass
                        raise
                action = "installed"
            if identity_material(path, owner) != (spec, values):
                fail("identity_changed")
            for name, data in payloads.items():
                if protected_file(path / name, owner, limit=16384) != data:
                    fail("control_certificate_conflict")
            return {"schemaVersion": 1, "kind": "router-tunnel-public-control-certificate", "directory": str(path), "action": action,
                    "checkedAt": iso(now), "csrSha256": csr_digest, "certificate": certificate_summary(leaf), "authority": certificate_summary(authority),
                    "controlTls": {"tlsServerName": hostname, "tlsCertificateFile": str(path / "control.crt.pem"),
                                   "tlsPrivateKeyFile": str(path / "control.key.pem"), "tlsCaFile": str(path / "control-ca.pem")},
                    "activated": False, "keysRotated": False, "servicesStarted": False}
        finally:
            fcntl.flock(directory.fd, fcntl.LOCK_UN)


def acquire_erp_trust(path: Path, *, owner: int = 0, system: OpenSSLSystem | None = None, now: datetime | None = None) -> dict:
    """Stage a fresh public snapshot; never alter an installed assignment."""
    spec, _ = identity_material(path, owner)
    now = now or datetime.now(timezone.utc)
    system = system or OpenSSLSystem()
    bundle = system.trust_bundle()
    roots = parse_certificates(bundle, 512)
    hostname, port = origin(spec["erpOrigin"])
    verify_option = "-verify_ip" if isinstance(san_name(hostname), x509.IPAddress) else "-verify_hostname"
    snapshot = path / ("erp-trust-" + secrets.token_hex(8))
    with Directory(snapshot, owner, create=True) as directory:
        receipt = {"schemaVersion": 1, "kind": "router-tunnel-public-trust", "state": "acquiring", "origin": spec["erpOrigin"], "checkedAt": iso(now)}
        directory.receipt(receipt)
        try:
            # Snapshot only PUBLIC system roots, preventing trust-store rotation
            # between the verified handshake and selecting its final anchor.
            directory.write("system-roots.pem", bundle)
            connect = ("[" + hostname + "]" if ":" in hostname else hostname) + ":" + str(port)
            sni = ["-noservername"] if verify_option == "-verify_ip" else ["-servername", hostname]
            result = system.run(["s_client", "-connect", connect, *sni, "-showcerts", "-verify_return_error", "-purpose", "sslserver",
                                 verify_option, hostname, "-CAfile", str(snapshot / "system-roots.pem"), "-no-CApath", "-no-CAstore",
                                 "-no_ticket", "-no_ign_eof", "-min_protocol", "TLSv1.2"])
            if result.returncode != 0:
                fail("public_trust_unverified")
            certificates = parse_certificates(result.stdout, 4, transcript=True)
            validate_leaf(certificates[0], hostname, now)
            chain = b"".join(certificate.public_bytes(serialization.Encoding.PEM) for certificate in certificates)
            directory.write("erp-chain.pem", chain)
            candidates = [certificate for certificate in roots if current_ca(certificate, now) and
                          any(item.issuer == certificate.subject for item in certificates)]
            if not 1 <= len(candidates) <= 8:
                fail("public_trust_unverified")
            selected = None
            for index, candidate in enumerate(candidates):
                filename = "candidate-" + str(index) + ".pem"
                directory.write(filename, candidate.public_bytes(serialization.Encoding.PEM))
                result = system.run(["verify", "-purpose", "sslserver", verify_option, hostname, "-no-CAfile", "-no-CApath", "-no-CAstore",
                                     "-trusted", str(snapshot / filename), "-untrusted", str(snapshot / "erp-chain.pem"), str(snapshot / "erp-chain.pem")])
                if result.returncode == 0:
                    selected = candidate
                    break
            if selected is None:
                fail("public_trust_unverified")
            ca = selected.public_bytes(serialization.Encoding.PEM)
            directory.write("erp-ca.pem", ca)
            result = {"schemaVersion": 1, "kind": "router-tunnel-public-installer-trust", "checkedAt": iso(now), "snapshotDirectory": str(snapshot),
                      "installerTrust": {"origin": spec["erpOrigin"], "certificateFile": str(snapshot / "erp-chain.pem"), "caFiles": [str(snapshot / "erp-ca.pem")],
                                         "receiptFile": str(snapshot / "receipt.json")},
                      "leaf": certificate_summary(certificates[0]), "certificates": [certificate_summary(selected)], "activated": False}
            directory.write("public-report.json", canonical(result) + b"\n")
            receipt.update(state="complete", files={"erp-chain.pem": hashlib.sha256(chain).hexdigest(), "erp-ca.pem": hashlib.sha256(ca).hexdigest()})
            directory.receipt(receipt)
            return result
        except BaseException:
            receipt["state"] = "incomplete"
            try:
                directory.receipt(receipt)
            except BaseException:
                pass
            raise


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    init = commands.add_parser("init", help="Create a fresh host-local identity; no service or Cloudflare changes")
    init.add_argument("--spec", required=True)
    init.add_argument("--directory", required=True)
    for command in ("report", "erp-trust"):
        item = commands.add_parser(command)
        item.add_argument("--directory", required=True)
    certificate = commands.add_parser("control-certificate", help="Enroll an issued public controller certificate against the preserved CSR/key")
    certificate.add_argument("--directory", required=True)
    certificate.add_argument("--certificate-file", required=True)
    certificate.add_argument("--ca-file", required=True)
    certificate.add_argument("--certificate-sha256")
    certificate.add_argument("--ca-sha256")
    args = parser.parse_args(argv)
    try:
        if os.geteuid() != 0:
            fail("host_privileges_required")
        directory = safe_path(args.directory)
        if args.command == "init":
            result = initialize(validate_spec(decode_json(protected_file(safe_path(args.spec), private=False, limit=8192))), directory)
        elif args.command == "report":
            result = identity_report(directory)
        elif args.command == "control-certificate":
            result = install_control_certificate(directory, safe_path(args.certificate_file), safe_path(args.ca_file),
                                                 certificate_sha256=args.certificate_sha256, ca_sha256=args.ca_sha256)
        else:
            result = acquire_erp_trust(directory)
        print(canonical(result).decode("ascii"))
        return 0
    except EnrollmentError as error:
        print(canonical({"ok": False, "code": error.code}).decode("ascii"))
        return 1
    except Exception:
        # Never interpolate an exception: parser/command errors can contain data.
        print('{"code":"enrollment_failed","ok":false}')
        return 1
    except KeyboardInterrupt:
        print('{"code":"enrollment_interrupted","ok":false}')
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
