#!/usr/bin/env python3
"""Authenticated, durable control core for the separately installed VPN host.

This module does not install daemons, execute shell commands, or assert that a
protocol is available. NativeAdapter supplies bounded operations and independent
readback. Importing this module never opens a listener or changes a host.

Wire contract (POST /v1/router-tunnels/<operation>):
  request = {schemaVersion:1,hostId,keyId,timestamp,nonce,operation,path,body,
             signature}
  response = {schemaVersion:1,hostId,keyId,timestamp,nonce,operation,path,
              requestHash,status,body,signature}
Ed25519 signs canonical UTF-8 JSON excluding signature. Keys sort recursively;
JSON is compact, Unicode unescaped, keys ASCII, numbers safe integers only.
Signatures/nonces are unpadded base64url. Timestamp is millisecond UTC ISO.
Request freshness is 60 seconds (5 seconds future skew); requestHash is SHA256
of the canonical unsigned request. The signature authorizes an assigned tenant,
not arbitrary commands, paths, tenants, endpoints, or an IP-based identity.

Adapter contract:
  capabilities(assignment, router_id) -> list[str]
  prepare(assignment, profile) -> None
  observe(assignment, profile) -> Observation
  retire(assignment, profile) -> None
`assignment` is immutable deployment-owned tenant policy. `profile` is the
validated ERP prepare body plus configurationDigest (SHA256 before adding that
field); it contains credentials and MUST NOT be logged. Status/retire use the
stored encrypted full profile, never credentials supplied by a status request.
An optional request_context(10.0) bounds the entire operation, including both
mutation and readback, with one deadline. Each adapter method also bounds output.
prepare/retire returns are never evidence of success: observe must independently
read the actual owned interface/peer/account, address, generation and digest.
connected additionally needs an actual matching live handshake/session. Readback
must be <=90 seconds old. An absent retirement readback is required before a
reservation is released. A configuration file/command exit code is insufficient
evidence that an applicable running daemon loaded that configuration.

One durable mutation intent is recorded before dispatch. A crashed/ambiguous
generation is only observed on retry, never blindly dispatched again. Namespace,
router, address and account reservations remain fenced until verified retirement.
Profiles and responses are AES-GCM encrypted; persistent indexes use keyed hashes.
These offline guarantees are not proof that a protocol or a production host works.
"""
from __future__ import annotations

import argparse
import base64
from contextlib import contextmanager, nullcontext
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timezone
import fcntl
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import re
import sqlite3
import ssl
import stat
import threading
import time
from typing import Any, Callable, Mapping, Protocol
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAX_BODY = 32768
MAX_SAFE_INTEGER = 9007199254740991
PROTOCOLS = ("wireguard", "l2tp", "sstp", "openvpn")
TRANSPORTS = ("api", "api_ssl", "direct_rest", "snmp")
OPERATIONS = ("capabilities", "prepare", "status", "retire", "enrollment", "connect", "rest", "node-health")
UUID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\Z")
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}\Z")
SHA256 = re.compile(r"[a-f0-9]{64}\Z")
ISO = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\Z")
PRIVATE_NETWORKS = tuple(ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
PUBLIC_FIELDS = {"schemaVersion", "tenantId", "routerId", "profileId", "generation", "pool", "address", "config", "routerOsVersion"}
CONFIG_FIELDS = {"protocol", "endpoint", "port", "interfaceName", "managementCidrs", "serverPublicKey", "clientCertificate", "keepalive"}

# Only these fixed messages/codes may cross the trust boundary. In particular no
# exception text, subprocess output, submitted hostname or credential is echoed.
ERRORS = {
    "invalid_request": (400, "The signed tunnel request is invalid."),
    "invalid_signature": (401, "The tunnel request signature is invalid."),
    "request_expired": (401, "The tunnel request is outside its allowed time window."),
    "tenant_not_authorized": (403, "This signing key is not authorized for the requested tenant."),
    "host_mismatch": (403, "The request belongs to another registered host."),
    "node_enrollment_mismatch": (409, "This tenant assignment is not enrolled for the requested VPN node configuration."),
    "replay_conflict": (409, "The request nonce was already used for different content."),
    "request_unconfirmed": (409, "A prior request was interrupted; use a fresh signed status request."),
    "host_busy": (503, "The host is completing another scoped operation."),
    "invalid_profile": (400, "The tunnel profile does not satisfy the supported schema."),
    "invalid_tunnel_account": (400, "Tunnel accounts must start with a letter or digit and use only letters, digits, dot, underscore, at-sign or hyphen within the protocol's length limit."),
    "routeros_identity_required": (409, "The supplied RouterOS version is invalid or incompatible with the selected protocol."),
    "protocol_not_available": (409, "This protocol has no verified usable handler on this assigned host."),
    "assignment_mismatch": (409, "The profile does not match this tenant's installed server assignment."),
    "assignment_changed": (409, "The installed server assignment changed; reconcile the existing generation first."),
    "l2tp_shared_psk_mismatch": (409, "This L2TP endpoint requires its already provisioned shared IPsec secret."),
    "openvpn_trust_unverified": (409, "The selected OpenVPN authentication mode is not permitted by the verified server assignment."),
    "bootstrap_trust_unverified": (409, "The approved public certificate enrollment is unavailable, invalid or expired."),
    "enrollment_unavailable": (409, "The approved scoped tunnel credential enrollment is unavailable."),
    "profile_not_found": (404, "No server operation is recorded for this exact profile generation."),
    "generation_conflict": (409, "Another configuration or generation retains this router, address or account reservation."),
    "generation_retired": (409, "This generation was retired and cannot be prepared again."),
    "retirement_in_progress": (409, "This generation is being retired; verify retirement before continuing."),
    "adapter_unconfirmed": (502, "The native adapter did not provide a matching independent observation."),
    "observation_stale": (502, "The native observation is outside its allowed time window."),
    "observation_mismatch": (502, "The native observation does not match the exact scoped configuration."),
    "retirement_unconfirmed": (502, "Peer removal is unconfirmed; the reservation is retained."),
    "state_unavailable": (503, "The durable encrypted host state is unavailable."),
    "controller_configuration_invalid": (409, "The control listener, scoped signing enrollment or control TLS configuration is invalid."),
    "host_privileges_required": (409, "The dedicated host service lacks its approved operating privileges."),
    "namespace_not_installed": (409, "The assigned isolated network namespace is not installed."),
    "namespace_identity_mismatch": (409, "The namespace ownership does not match the assigned tenant."),
    "namespace_network_unverified": (409, "The assigned private namespace network has not been verified."),
    "endpoint_mapping_unverified": (409, "The assigned public endpoint mapping has not been verified."),
    "native_dependency_missing": (409, "A required installed native protocol dependency is missing."),
    "wireguard_kernel_unavailable": (409, "WireGuard kernel availability has not been verified."),
    "wireguard_identity_mismatch": (409, "The installed WireGuard server identity does not match its assignment."),
    "protocol_service_unavailable": (409, "The assigned protocol service is not verified running."),
    "protocol_listener_unverified": (409, "The assigned protocol listener has not been verified."),
    "tls_certificate_required": (409, "The assigned protocol requires its provisioned TLS certificate."),
    "tls_certificate_invalid": (409, "The provisioned protocol certificate failed validation."),
    "tls_key_mismatch": (409, "The provisioned protocol certificate and private key do not match."),
    "accel_package_unverified": (409, "The installed accel-ppp artifact is not the reviewed pinned build."),
    "ipsec_protection_unverified": (409, "Required L2TP transport-mode IPsec protection is unverified."),
    "openvpn_client_identity_required": (409, "A verified certificate common name is required for this router's OpenVPN account."),
    "openvpn_version_incompatible": (409, "The OpenVPN compatibility choice, known router version and installed listener must agree."),
    "profile_identity_conflict": (409, "An existing native peer or account belongs to another profile identity."),
    "profile_readback_mismatch": (502, "The running native profile did not match its installed configuration."),
    "native_command_failed": (502, "A bounded native operation failed; its outcome requires independent verification."),
    "native_observation_failed": (502, "The native protocol observation could not be completed."),
    "stream_replayed": (409, "This stream request nonce was already consumed; it cannot open another connection."),
    "stream_limit": (429, "The bounded private management stream limit is currently reached."),
    "stream_generation_unavailable": (409, "This exact tunnel generation is not available for a private management stream."),
    "private_connection_timeout": (504, "The assigned router's private API connection timed out."),
    "private_connection_refused": (502, "The assigned router refused its configured private API port."),
    "private_connection_failed": (502, "The assigned router's private API connection could not be established."),
    "private_tls_validation_failed": (502, "The private management TLS certificate or hostname could not be verified."),
    "namespace_switch_unavailable": (503, "The approved private namespace socket capability is unavailable."),
    "namespace_restore_failed": (503, "The private socket thread could not restore its original namespace."),
    "websocket_unavailable": (503, "The reviewed WebSocket protocol dependency is not installed."),
    "private_rest_operation_rejected": (400, "This REST resource, field selection or operation is not supported by the existing router adapter."),
    "private_rest_invalid_response": (502, "The private router returned an invalid bounded REST response."),
    "private_rest_response_limit": (502, "The private router REST response exceeded its supported size limit."),
}


class ControlError(Exception):
    def __init__(self, code: str):
        self.code = code if code in ERRORS else "adapter_unconfirmed"
        self.status, message = ERRORS[self.code]
        super().__init__(message)


class AdapterError(ControlError):
    def __init__(self, code: str, certainty: str = "unknown"):
        super().__init__(code)
        self.certainty = certainty if certainty in ("rejected", "unknown") else "unknown"


@dataclass(frozen=True)
class Observation:
    tenant_id: str
    router_id: int
    profile_id: str
    generation: str
    address: str
    protocol: str
    configuration_digest: str
    state: str
    checked_at: str
    transports: tuple[str, ...] = ()
    code: str = "verified"


class Adapter(Protocol):
    def capabilities(self, assignment: dict, router_id: int) -> list[str]: ...
    def capability_metadata(self, assignment: dict, router_id: int, available: list[str]) -> dict: ...
    def node_health(self, assignment: dict) -> list[dict]: ...
    def l2tp_enrollment(self, assignment: dict, router_id: int) -> str: ...
    def prepare(self, assignment: dict, profile: dict) -> None: ...
    def observe(self, assignment: dict, profile: dict) -> Observation: ...
    def retire(self, assignment: dict, profile: dict) -> None: ...


@dataclass(frozen=True)
class TrustedKey:
    public_key: Ed25519PublicKey
    tenant_ids: frozenset[str]


@dataclass(frozen=True)
class StreamGrant:
    """No tunnel account passwords/keys leave the core through this grant."""
    request: dict
    request_hash: str
    lease_key: str
    peer_key: str
    assignment: dict
    assignment_digest: str
    scope: dict
    transport: str
    port: int
    server_name: str
    timeout_ms: int
    expires_at: float


class SignedControlError(ControlError):
    def __init__(self, error: ControlError, response: dict):
        super().__init__(error.code)
        self.response = response


def canonical(value: Any) -> bytes:
    def check(item: Any, depth: int = 0) -> None:
        if depth > 12:
            raise ControlError("invalid_request")
        if item is None or type(item) is bool:
            return
        if type(item) is int and abs(item) <= MAX_SAFE_INTEGER:
            return
        if type(item) is str:
            if len(item) > MAX_BODY or any(0xD800 <= ord(c) <= 0xDFFF for c in item):
                raise ControlError("invalid_request")
            return
        if type(item) is list and len(item) <= 128:
            for child in item:
                check(child, depth + 1)
            return
        if type(item) is dict and len(item) <= 128:
            for key, child in item.items():
                if type(key) is not str or not re.fullmatch(r"[\x21-\x7e]{1,128}", key):
                    raise ControlError("invalid_request")
                check(child, depth + 1)
            return
        raise ControlError("invalid_request")
    check(value)
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")


def load_json(raw: bytes) -> dict:
    if not isinstance(raw, bytes) or not 0 < len(raw) <= MAX_BODY:
        raise ControlError("invalid_request")
    def pairs(values):
        result = {}
        for key, value in values:
            if key in result:
                raise ControlError("invalid_request")
            result[key] = value
        return result
    try:
        value = json.loads(raw.decode("utf-8", errors="strict"), object_pairs_hook=pairs,
                           parse_int=lambda value: int(value) if value != "-0" else (_ for _ in ()).throw(ControlError("invalid_request")),
                           parse_float=lambda _: (_ for _ in ()).throw(ControlError("invalid_request")),
                           parse_constant=lambda _: (_ for _ in ()).throw(ControlError("invalid_request")))
        if type(value) is not dict:
            raise ControlError("invalid_request")
        canonical(value)
        return value
    except (ValueError, UnicodeError, RecursionError):
        raise ControlError("invalid_request") from None


def b64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def unb64url(value: Any, minimum: int, maximum: int) -> bytes:
    if type(value) is not str or not re.fullmatch(r"[A-Za-z0-9_-]+", value) or len(value) > 256:
        raise ControlError("invalid_request")
    try:
        raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except ValueError:
        raise ControlError("invalid_request") from None
    if not minimum <= len(raw) <= maximum or b64url(raw) != value:
        raise ControlError("invalid_request")
    return raw


def iso_time(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def timestamp(value: Any) -> float:
    if type(value) is not str or not ISO.fullmatch(value):
        raise ControlError("invalid_request")
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        raise ControlError("invalid_request") from None


def text_value(value: Any, limit: int) -> bool:
    return type(value) is str and 0 < len(value) <= limit and not re.search(r"[\x00-\x1f\x7f]", value)


def private_network(value: Any, min_prefix: int = 8):
    try:
        result = ipaddress.ip_network(value, strict=True) if type(value) is str else None
        if (not isinstance(result, ipaddress.IPv4Network) or str(result) != value or
                not min_prefix <= result.prefixlen <= 30 or not any(result.subnet_of(n) for n in PRIVATE_NETWORKS)):
            raise ValueError()
        return result
    except ValueError:
        raise ControlError("invalid_profile") from None


def valid_public_key(value: Any) -> bool:
    if type(value) is not str or not re.fullmatch(r"[A-Za-z0-9+/]{43}=", value):
        return False
    try:
        decoded = base64.b64decode(value, validate=True)
        return len(decoded) == 32 and base64.b64encode(decoded).decode("ascii") == value and any(decoded)
    except ValueError:
        return False


def validate_profile(body: dict, operation: str) -> dict:
    if type(body) is not dict or type(body.get("schemaVersion")) is not int or body["schemaVersion"] != 1:
        raise ControlError("invalid_profile")
    if not ID.fullmatch(str(body.get("tenantId", ""))) or type(body.get("tenantId")) is not str:
        raise ControlError("invalid_profile")
    if type(body.get("routerId")) is not int or not 1 <= body["routerId"] <= MAX_SAFE_INTEGER:
        raise ControlError("invalid_profile")
    if operation == "capabilities":
        if set(body) != {"schemaVersion", "tenantId", "routerId"}:
            raise ControlError("invalid_profile")
        return body
    for field in ("profileId", "generation"):
        if type(body.get(field)) is not str or not UUID.fullmatch(body[field]):
            raise ControlError("invalid_profile")
    if operation == "enrollment":
        if (set(body) != {"schemaVersion", "tenantId", "routerId", "profileId", "generation", "protocol", "endpoint", "port", "pool"} or
                body["protocol"] != "l2tp" or type(body["port"]) is not int or body["port"] != 1701 or
                type(body["endpoint"]) is not str or not 1 <= len(body["endpoint"]) <= 253 or
                not all(re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", label) for label in body["endpoint"].split("."))):
            raise ControlError("invalid_profile")
        pool = body["pool"]
        if type(pool) is not dict or set(pool) != {"cidr", "gateway"}:
            raise ControlError("invalid_profile")
        network = private_network(pool["cidr"], 16)
        try:
            gateway = ipaddress.IPv4Address(pool["gateway"])
            if str(gateway) != pool["gateway"] or gateway not in network or gateway in (network.network_address, network.broadcast_address):
                raise ValueError()
        except (ValueError, TypeError):
            raise ControlError("invalid_profile") from None
        return body
    pool, config = body.get("pool"), body.get("config")
    if type(pool) is not dict or set(pool) != {"cidr", "gateway"}:
        raise ControlError("invalid_profile")
    network = private_network(pool["cidr"], 16)
    try:
        gateway, address = ipaddress.IPv4Address(pool["gateway"]), ipaddress.IPv4Address(body.get("address"))
        if (str(gateway) != pool["gateway"] or str(address) != body["address"] or address == gateway or
                any(ip not in network or ip in (network.network_address, network.broadcast_address) for ip in (gateway, address))):
            raise ValueError()
    except (ValueError, TypeError):
        raise ControlError("invalid_profile") from None
    if (type(config) is not dict or not CONFIG_FIELDS <= config.keys() or
            not config.keys() <= CONFIG_FIELDS | {"openvpnCompatibility"} or config["protocol"] not in PROTOCOLS):
        raise ControlError("invalid_profile")
    if "openvpnCompatibility" in config and (config["protocol"] != "openvpn" or
            config["openvpnCompatibility"] not in ("routeros6", "routeros7")):
        raise ControlError("invalid_profile")
    endpoint = config["endpoint"]
    if (not text_value(endpoint, 253) or not all(re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", label) for label in endpoint.split("."))):
        raise ControlError("invalid_profile")
    if re.fullmatch(r"[0-9.]+", endpoint):
        try:
            if str(ipaddress.IPv4Address(endpoint)) != endpoint:
                raise ValueError()
        except ValueError:
            raise ControlError("invalid_profile") from None
    if (type(config["port"]) is not int or not 1 <= config["port"] <= 65535 or
            config["protocol"] == "l2tp" and config["port"] != 1701 or
            type(config["interfaceName"]) is not str or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,30}", config["interfaceName"]) or
            type(config["keepalive"]) is not int or not 0 <= config["keepalive"] <= 3600):
        raise ControlError("invalid_profile")
    networks = config["managementCidrs"]
    if type(networks) is not list or not 1 <= len(networks) <= 8 or any(type(v) is not str for v in networks) or len(set(networks)) != len(networks):
        raise ControlError("invalid_profile")
    if not any(gateway in private_network(n) for n in networks):
        raise ControlError("invalid_profile")
    # Validate every CIDR, including entries after one containing the gateway.
    for value in networks:
        private_network(value)
    protocol = config["protocol"]
    if (protocol == "wireguard" and not valid_public_key(config["serverPublicKey"]) or
            protocol != "wireguard" and config["serverPublicKey"] != ""):
        raise ControlError("invalid_profile")
    certificate = config["clientCertificate"]
    if type(certificate) is not str or len(certificate) > 64 or re.search(r"[\x00-\x1f\x7f]", certificate):
        raise ControlError("invalid_profile")
    version = body.get("routerOsVersion")
    # A router behind NAT can be enrolled before its hardware/version is known.
    # Null stays an immutable unknown; it is never promoted to an observation.
    # The router-side installer checks protocol compatibility on the real router.
    if version is not None and (not text_value(version, 64) or not re.fullmatch(r"[67]\.[0-9A-Za-z.()+ _-]{1,61}", version) or
                                protocol == "wireguard" and not version.startswith("7.")):
        raise ControlError("routeros_identity_required")
    fields = set(PUBLIC_FIELDS)
    if operation == "prepare":
        if protocol == "wireguard":
            fields.add("clientPublicKey")
            if not valid_public_key(body.get("clientPublicKey")):
                raise ControlError("invalid_profile")
        else:
            fields |= {"username", "password"}
            username = body.get("username")
            if (not text_value(username, 27 if protocol == "openvpn" else 128) or
                    not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.@-]{0,127}", username)):
                raise ControlError("invalid_tunnel_account")
            if not text_value(body.get("password"), 233 if protocol == "openvpn" else 256):
                raise ControlError("invalid_profile")
        if protocol == "l2tp":
            fields.add("ipsecSecret")
            if not text_value(body.get("ipsecSecret"), 256):
                raise ControlError("invalid_profile")
    if set(body) != fields:
        raise ControlError("invalid_profile")
    return body


def _safe_file(path: Path, *, private: bool, owner: int | None = None, limit: int = MAX_BODY) -> bytes:
    if not path.is_absolute():
        raise ValueError("An absolute owned file path is required.")
    expected_owner = os.geteuid() if owner is None else owner
    for parent in path.parents:
        info = parent.lstat()
        sticky_temporary = (parent in (Path("/tmp"), Path("/var/tmp")) and info.st_uid == 0 and info.st_mode & stat.S_ISVTX)
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid not in (0, expected_owner) or
                info.st_mode & 0o022 and not sticky_temporary):
            raise ValueError("The owned file has an unsafe ancestor directory.")
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(descriptor)
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != expected_owner or
                info.st_mode & (0o077 if private else 0o022) or info.st_size > limit):
            raise ValueError("The file ownership, type, permissions or size are invalid.")
        data = os.read(descriptor, limit + 1)
        if len(data) > limit:
            raise ValueError("The owned file exceeds its bound.")
        return data
    finally:
        os.close(descriptor)


@dataclass(frozen=True, repr=False)
class HostConfiguration:
    """Parsed enrollment/listener inputs; contains secrets and is never logged."""
    address: str
    port: int
    local_http: bool
    response_private_key: Ed25519PrivateKey
    storage_key: bytes
    request_keys: dict[str, TrustedKey]
    tls_context: ssl.SSLContext | None


def public_ca_projection(value: Any) -> dict:
    """The signed public capability response contains certificate data only."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    if type(value) is not dict or set(value) != {"certificates"} or type(value["certificates"]) is not list or not 1 <= len(value["certificates"]) <= 2:
        raise ValueError("Invalid public CA bundle.")
    result = []
    for item in value["certificates"]:
        if (type(item) is not dict or set(item) != {"pem", "sha256"} or type(item["pem"]) is not str or
                not 1 <= len(item["pem"]) <= 4096 or type(item["sha256"]) is not str or not SHA256.fullmatch(item["sha256"]) or
                not re.fullmatch(r"-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n", item["pem"])):
            raise ValueError("Invalid public CA certificate.")
        certificate = x509.load_pem_x509_certificate(item["pem"].encode("ascii"))
        if certificate.public_bytes(serialization.Encoding.PEM).decode("ascii") != item["pem"] or certificate.fingerprint(hashes.SHA256()).hex() != item["sha256"]:
            raise ValueError("Invalid public CA fingerprint.")
        begins = getattr(certificate, "not_valid_before_utc", None) or certificate.not_valid_before.replace(tzinfo=timezone.utc)
        ends = getattr(certificate, "not_valid_after_utc", None) or certificate.not_valid_after.replace(tzinfo=timezone.utc)
        if not begins <= datetime.now(timezone.utc) < ends or not certificate.extensions.get_extension_for_class(x509.BasicConstraints).value.ca:
            raise ValueError("Invalid public CA validity or purpose.")
        try:
            if not certificate.extensions.get_extension_for_class(x509.KeyUsage).value.key_cert_sign:
                raise ValueError("Invalid public CA signing usage.")
        except x509.ExtensionNotFound:
            pass
        if any(previous["sha256"] == item["sha256"] for previous in result):
            raise ValueError("Duplicate public CA certificate.")
        result.append({"pem": item["pem"], "sha256": item["sha256"]})
    return {"certificates": result}


def installer_trust_enrolled_at(settings: dict, chain_data: bytes, ca_material: Mapping[Path, bytes],
                               read_receipt: Callable[[Path], bytes], *, now: datetime | None = None) -> datetime | None:
    """Bind historical chain verification to a completed protected snapshot.

    Callers read public certificate files and the private receipt through their
    protected-file boundary. A saved ERP leaf is enrollment evidence, not the
    certificate used for a later HTTPS fetch. Manual trust remains current-time.
    """
    if "receiptFile" not in settings:
        return None
    value = settings["receiptFile"]
    if type(value) is not str or not re.fullmatch(r"/[a-zA-Z0-9_./-]+", value) or ".." in Path(value).parts or str(Path(value)) != value:
        raise ValueError("Installer trust receipt path is invalid.")
    receipt_path = Path(value)
    expected_chain, expected_ca = receipt_path.parent / "erp-chain.pem", receipt_path.parent / "erp-ca.pem"
    if receipt_path.name != "receipt.json" or Path(settings["certificateFile"]) != expected_chain or set(ca_material) != {expected_ca}:
        raise ValueError("Installer trust receipt paths do not match their snapshot.")
    try:
        receipt = load_json(read_receipt(receipt_path))
    except ControlError:
        raise ValueError("Installer trust receipt is invalid.") from None
    if (set(receipt) != {"schemaVersion", "kind", "state", "origin", "checkedAt", "files"} or
            type(receipt["schemaVersion"]) is not int or receipt["schemaVersion"] != 1 or
            receipt["kind"] != "router-tunnel-public-trust" or receipt["state"] != "complete" or receipt["origin"] != settings["origin"]):
        raise ValueError("Installer trust receipt is not completed for this origin.")
    checked_at = receipt["checkedAt"]
    if type(checked_at) is not str or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", checked_at):
        raise ValueError("Installer trust receipt time is invalid.")
    moment = datetime.fromisoformat(checked_at.replace("Z", "+00:00"))
    if moment > (now or datetime.now(timezone.utc)):
        raise ValueError("Installer trust receipt time is in the future.")
    files = receipt["files"]
    if type(files) is not dict or set(files) != {"erp-chain.pem", "erp-ca.pem"}:
        raise ValueError("Installer trust receipt files are invalid.")
    for name, data in (("erp-chain.pem", chain_data), ("erp-ca.pem", ca_material[expected_ca])):
        digest = files[name]
        if type(digest) is not str or not re.fullmatch(r"[0-9a-f]{64}", digest) or not hmac.compare_digest(digest, hashlib.sha256(data).hexdigest()):
            raise ValueError("Installer trust receipt no longer matches its public files.")
    return moment


def installer_enrollment_config(assignment: dict) -> None:
    """Validate protected public-only inputs before the controller creates state.

    Native preflight/readback additionally verifies the public leaf chain against
    these exact CAs. No ERP private key or remote fetch belongs to this contract.
    """
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    settings = assignment.get("installerTrust")
    if settings is None:
        return
    if type(settings) is not dict or set(settings) not in ({"origin", "certificateFile", "caFiles"}, {"origin", "certificateFile", "caFiles", "receiptFile"}) or type(settings["origin"]) is not str:
        raise ValueError("Invalid public installer enrollment.")
    parsed = urlsplit(settings["origin"])
    if (len(settings["origin"]) > 512 or parsed.scheme != "https" or not parsed.hostname or parsed.username is not None or parsed.password is not None or
            parsed.path or parsed.query or parsed.fragment or parsed.port is not None and not 1 <= parsed.port <= 65535 or
            type(settings["caFiles"]) is not list or not 1 <= len(settings["caFiles"]) <= 2 or
            any(type(path) is not str or not Path(path).is_absolute() or ".." in Path(path).parts for path in [settings["certificateFile"], *settings["caFiles"]])):
        raise ValueError("Invalid public installer enrollment.")
    certificates = []
    ca_material = {}
    for path in settings["caFiles"]:
        raw = _safe_file(Path(path), private=False, owner=0, limit=4096)
        cert = x509.load_pem_x509_certificate(raw)
        pem = cert.public_bytes(serialization.Encoding.PEM).decode("ascii")
        if raw.strip() != pem.encode().strip():
            raise ValueError("Installer CA file must contain one public certificate.")
        certificates.append({"pem": pem, "sha256": cert.fingerprint(hashes.SHA256()).hex()})
        ca_material[Path(path)] = raw
    public_ca_projection({"certificates": certificates})
    chain = _safe_file(Path(settings["certificateFile"]), private=False, owner=0, limit=4 * 4096)
    expression = rb"-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----"
    blocks = re.findall(expression, chain)
    if not 1 <= len(blocks) <= 4 or re.sub(expression, b"", chain).strip():
        raise ValueError("Installer leaf chain must contain public certificates only.")
    for block in blocks:
        x509.load_pem_x509_certificate(block)
    installer_trust_enrolled_at(settings, chain, ca_material, lambda path: _safe_file(path, private=True, owner=0, limit=8192))


def node_enrollment(assignment: dict) -> dict | None:
    """Optional node registry binding; old per-router assignments remain usable."""
    if "nodeEnrollment" not in assignment:
        return None
    value = assignment["nodeEnrollment"]
    if (type(value) is not dict or set(value) != {"nodeId", "configurationSha256"} or
            type(value["nodeId"]) is not str or not ID.fullmatch(value["nodeId"]) or
            type(value["configurationSha256"]) is not str or not SHA256.fullmatch(value["configurationSha256"])):
        raise ValueError("Invalid tenant VPN node enrollment.")
    return value


def validate_host_config(config: dict) -> HostConfiguration:
    """Read-only startup checks, reusable before the installer's first write.

    This never constructs Controller, creates state, binds a socket, or invokes
    a host command. The installer separately checks OS listener conflicts and
    the certificate's trust chain using the configured tlsCaFile.
    """
    if type(config) is not dict:
        raise ValueError("Invalid host configuration.")
    canonical(config)
    if any(type(config.get(name)) is not str or not ID.fullmatch(config[name]) for name in ("hostId", "responseKeyId")):
        raise ValueError("Invalid host signing identity.")
    assignments = config.get("assignments")
    namespaces = set()
    if type(assignments) is not dict or not assignments:
        raise ValueError("Invalid tenant assignments.")
    for tenant, assignment in assignments.items():
        if (type(tenant) is not str or not ID.fullmatch(tenant) or type(assignment) is not dict or
                assignment.get("tenantId") != tenant or type(assignment.get("namespace")) is not str or
                not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,30}", assignment["namespace"]) or
                assignment["namespace"] in namespaces or type(assignment.get("protocols")) is not dict or
                not set(assignment["protocols"]) <= set(PROTOCOLS) or any(type(item) is not dict for item in assignment["protocols"].values())):
            raise ValueError("Invalid tenant namespace policy.")
        namespaces.add(assignment["namespace"])
        node_enrollment(assignment)
        installer_enrollment_config(assignment)
    for name in ("stateDirectory", "nativeStateDirectory"):
        value = config.get(name)
        if type(value) is not str or not Path(value).is_absolute() or ".." in Path(value).parts:
            raise ValueError("Invalid private state path.")
    address_value, port = config.get("listenAddress"), config.get("listenPort")
    if type(address_value) is not str:
        raise ValueError("Invalid configured listener.")
    address = ipaddress.IPv4Address(address_value)
    if str(address) != address_value or address.is_multicast or type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("Invalid configured listener.")
    if "localHttp" in config and type(config["localHttp"]) is not bool:
        raise ValueError("Invalid local HTTP policy.")
    local_http = config.get("localHttp") is True
    if local_http and not address.is_loopback:
        raise ValueError("Cleartext transport requires a local loopback TLS proxy.")
    raw_signer = _safe_file(Path(config["responsePrivateKeyFile"]), private=True, owner=0, limit=32)
    storage_key = _safe_file(Path(config["storageKeyFile"]), private=True, owner=0, limit=32)
    if len(raw_signer) != 32 or len(storage_key) != 32 or not any(raw_signer) or not any(storage_key) or raw_signer == storage_key:
        raise ValueError("Distinct provisioned signing and storage keys are required.")
    signer = Ed25519PrivateKey.from_private_bytes(raw_signer)
    from cryptography.hazmat.primitives import serialization
    response_public = signer.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    enrolled = config.get("requestKeys")
    if type(enrolled) is not dict or not enrolled:
        raise ValueError("Missing scoped request keys.")
    request_keys = {}
    for name, value in enrolled.items():
        if (type(name) is not str or not ID.fullmatch(name) or type(value) is not dict or set(value) != {"publicKey", "tenantIds"} or
                type(value["tenantIds"]) is not list or not value["tenantIds"] or
                any(type(tenant) is not str or tenant not in assignments for tenant in value["tenantIds"]) or
                len(value["tenantIds"]) != len(set(value["tenantIds"]))):
            raise ValueError("Invalid scoped request key enrollment.")
        public = unb64url(value["publicKey"], 32, 32)
        if not any(public) or public == response_public:
            raise ValueError("Request and response signing keys must be distinct.")
        request_keys[name] = TrustedKey(Ed25519PublicKey.from_public_bytes(public), frozenset(value["tenantIds"]))
    management = config.get("managementGateway")
    if management is not None and (type(management) is not dict or set(management) != {"enabled", "maxStreams", "maxPerRouter"} or
            type(management["enabled"]) is not bool or type(management["maxStreams"]) is not int or not 1 <= management["maxStreams"] <= 8 or
            type(management["maxPerRouter"]) is not int or not 1 <= management["maxPerRouter"] <= 2):
        raise ValueError("Invalid management gateway bounds.")
    context = None
    if not local_http:
        from cryptography import x509
        from cryptography.x509.oid import ExtendedKeyUsageOID
        server_name = config.get("tlsServerName")
        if (type(server_name) is not str or not 0 < len(server_name) <= 253 or
                not all(re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", label) for label in server_name.split("."))):
            raise ValueError("An explicit control TLS hostname or IPv4 address is required.")
        certificate_data = _safe_file(Path(config["tlsCertificateFile"]), private=False, owner=0)
        key_data = _safe_file(Path(config["tlsPrivateKeyFile"]), private=True, owner=0)
        _safe_file(Path(config["tlsCaFile"]), private=False, owner=0, limit=1024 * 1024)
        certificate = x509.load_pem_x509_certificate(certificate_data)
        key = serialization.load_pem_private_key(key_data, password=None)
        if certificate.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo) != key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo):
            raise ValueError("The control TLS certificate and key do not match.")
        moment = datetime.now(timezone.utc)
        begins = certificate.not_valid_before_utc if hasattr(certificate, "not_valid_before_utc") else certificate.not_valid_before.replace(tzinfo=timezone.utc)
        ends = certificate.not_valid_after_utc if hasattr(certificate, "not_valid_after_utc") else certificate.not_valid_after.replace(tzinfo=timezone.utc)
        if not begins <= moment < ends:
            raise ValueError("The control TLS certificate is outside its validity period.")
        san = certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        try:
            matching = ipaddress.IPv4Address(server_name) in san.get_values_for_type(x509.IPAddress)
        except ValueError:
            matching = server_name.lower() in [name.lower() for name in san.get_values_for_type(x509.DNSName)]
        if not matching or ExtendedKeyUsageOID.SERVER_AUTH not in certificate.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value:
            raise ValueError("The control TLS server identity does not match its certificate.")
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(config["tlsCertificateFile"], config["tlsPrivateKeyFile"], password=b"")
        context.load_verify_locations(cafile=config["tlsCaFile"])
    return HostConfiguration(str(address), port, local_http, signer, storage_key, request_keys, context)


class Controller:
    def __init__(self, *, host_id: str, response_key_id: str, response_private_key: Ed25519PrivateKey,
                 request_keys: Mapping[str, TrustedKey], assignments: Mapping[str, dict], state_directory: str,
                 storage_key: bytes, adapter: Adapter, clock: Callable[[], float] = time.time):
        if not ID.fullmatch(host_id) or not ID.fullmatch(response_key_id) or len(storage_key) != 32:
            raise ValueError("Invalid host identity or encrypted state key.")
        self.host_id, self.response_key_id, self.signer = host_id, response_key_id, response_private_key
        self.keys, self.adapter, self.clock = dict(request_keys), adapter, clock
        self.assignments = json.loads(canonical(dict(assignments)))
        namespaces = set()
        for tenant, assignment in self.assignments.items():
            if (not ID.fullmatch(tenant) or type(assignment) is not dict or assignment.get("tenantId") != tenant or
                    type(assignment.get("namespace")) is not str or not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,30}", assignment["namespace"]) or
                    assignment["namespace"] in namespaces or type(assignment.get("protocols")) is not dict or
                    not set(assignment["protocols"]) <= set(PROTOCOLS) or
                    any(type(setting) is not dict for setting in assignment["protocols"].values())):
                raise ValueError("Each tenant requires its own validated namespace assignment.")
            namespaces.add(assignment["namespace"])
            node_enrollment(assignment)
        if not self.keys or any(not ID.fullmatch(k) or not isinstance(v, TrustedKey) or not v.tenant_ids or not v.tenant_ids <= self.assignments.keys() for k, v in self.keys.items()):
            raise ValueError("Request keys require explicit configured tenant scopes.")
        self.aead = AESGCM(storage_key)
        self.index_key = hmac.digest(storage_key, b"router-tunnel-index-v1", "sha256")
        self.thread_lock = threading.RLock()
        self.on_retire: Callable[[str], None] | None = None
        root = Path(state_directory)
        if not root.is_absolute():
            raise ValueError("An absolute private state directory is required.")
        root.mkdir(mode=0o700, exist_ok=True)
        root_stat = root.lstat()
        if not stat.S_ISDIR(root_stat.st_mode) or root_stat.st_uid != os.geteuid() or root_stat.st_mode & 0o077:
            raise ValueError("The state directory must be owned and private.")
        self.lock_fd = os.open(root / "control.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        lock_stat = os.fstat(self.lock_fd)
        if not stat.S_ISREG(lock_stat.st_mode) or lock_stat.st_uid != os.geteuid() or lock_stat.st_mode & 0o077 or lock_stat.st_nlink != 1:
            os.close(self.lock_fd)
            raise ValueError("The state lock must be owned and private.")
        database = root / "control.sqlite3"
        self.database = database
        try:
            descriptor = os.open(database, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        except FileExistsError:
            _safe_file(database, private=True, limit=128 * 1024 * 1024)
        else:
            os.close(descriptor)
        self.db = sqlite3.connect(database, timeout=2, isolation_level=None, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.execute("PRAGMA secure_delete=ON")
        self.db.execute("PRAGMA busy_timeout=2000")
        self.db.executescript("""
          CREATE TABLE IF NOT EXISTS control_meta (version INTEGER PRIMARY KEY, key_check BLOB NOT NULL);
          CREATE TABLE IF NOT EXISTS peers (
            peer_key TEXT PRIMARY KEY, router_scope TEXT NOT NULL, address_scope TEXT NOT NULL,
            account_scope TEXT NOT NULL, configuration_digest TEXT NOT NULL, public_digest TEXT NOT NULL,
            assignment_digest TEXT NOT NULL, profile_blob BLOB NOT NULL, state TEXT NOT NULL,
            retire_dispatched INTEGER NOT NULL DEFAULT 0, last_blob BLOB, updated_at INTEGER NOT NULL);
          CREATE UNIQUE INDEX IF NOT EXISTS peers_active_router ON peers(router_scope) WHERE state <> 'retired';
          CREATE UNIQUE INDEX IF NOT EXISTS peers_active_address ON peers(address_scope) WHERE state <> 'retired';
          CREATE UNIQUE INDEX IF NOT EXISTS peers_active_account ON peers(account_scope) WHERE state <> 'retired';
          CREATE TABLE IF NOT EXISTS requests (
            nonce_key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, state TEXT NOT NULL,
            reply_blob BLOB, created_at INTEGER NOT NULL);
          CREATE INDEX IF NOT EXISTS request_created ON requests(created_at);
          CREATE TABLE IF NOT EXISTS streams (
            lease_key TEXT PRIMARY KEY, peer_key TEXT NOT NULL, router_scope TEXT NOT NULL,
            expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
          CREATE INDEX IF NOT EXISTS streams_router ON streams(router_scope);
          CREATE TABLE IF NOT EXISTS audit (
            sequence INTEGER PRIMARY KEY AUTOINCREMENT, peer_key TEXT NOT NULL,
            event TEXT NOT NULL, code TEXT NOT NULL, recorded_at INTEGER NOT NULL);
          CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'immutable audit'); END;
          CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'immutable audit'); END;
        """)
        marker = self.db.execute("SELECT key_check FROM control_meta WHERE version=1").fetchone()
        if marker is None:
            self.db.execute("INSERT INTO control_meta(version,key_check) VALUES(1,?)", (self._encrypt({"purpose": "router-tunnel-state-v1"}, "meta"),))
        elif self._decrypt(marker["key_check"], "meta") != {"purpose": "router-tunnel-state-v1"}:
            raise ValueError("The encrypted state key does not match this installation.")

    def close(self) -> None:
        self.db.close()
        os.close(self.lock_fd)

    def _index(self, *values: Any) -> str:
        return hmac.digest(self.index_key, canonical(list(values)), "sha256").hex()

    def _encrypt(self, value: dict, context: str) -> bytes:
        nonce = os.urandom(12)
        return nonce + self.aead.encrypt(nonce, canonical(value), ("router-tunnel-v1:" + context).encode("utf-8"))

    def _decrypt(self, value: bytes, context: str) -> dict:
        try:
            plain = self.aead.decrypt(value[:12], value[12:], ("router-tunnel-v1:" + context).encode("utf-8"))
            return load_json(plain)
        except Exception:
            raise ControlError("state_unavailable") from None

    @contextmanager
    def _locked(self):
        if not self.thread_lock.acquire(blocking=False):
            raise ControlError("host_busy")
        acquired = False
        try:
            try:
                fcntl.flock(self.lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                acquired = True
            except BlockingIOError:
                raise ControlError("host_busy") from None
            yield
        finally:
            if acquired:
                fcntl.flock(self.lock_fd, fcntl.LOCK_UN)
            self.thread_lock.release()

    @contextmanager
    def _transaction(self):
        self.db.execute("BEGIN IMMEDIATE")
        try:
            yield
        except BaseException:
            self.db.execute("ROLLBACK")
            raise
        else:
            self.db.execute("COMMIT")

    def _audit(self, peer_key: str, event: str, code: str) -> None:
        self.db.execute("INSERT INTO audit(peer_key,event,code,recorded_at) VALUES(?,?,?,?)", (peer_key, event, code, int(self.clock())))

    def _response(self, request: dict, request_hash: str, status_code: int, body: dict) -> dict:
        result = {"schemaVersion": 1, "hostId": self.host_id, "keyId": self.response_key_id,
                  "timestamp": iso_time(self.clock()), "nonce": request["nonce"], "operation": request["operation"],
                  "path": request["path"], "requestHash": request_hash, "status": status_code, "body": body}
        result["signature"] = b64url(self.signer.sign(canonical(result)))
        return result

    def _authenticate(self, raw: bytes, path: str, method: str) -> tuple[dict, str]:
        request = load_json(raw)
        if (set(request) != {"schemaVersion", "hostId", "keyId", "timestamp", "nonce", "operation", "path", "body", "signature"} or
                type(request["schemaVersion"]) is not int or request["schemaVersion"] != 1 or
                type(request["operation"]) is not str or request["operation"] not in OPERATIONS or
                method != ("GET" if request["operation"] == "connect" else "POST") or
                request["path"] != path or path != "/v1/router-tunnels/" + request["operation"] or
                type(request["keyId"]) is not str or request["keyId"] not in self.keys or type(request["body"]) is not dict):
            raise ControlError("invalid_request")
        unb64url(request["nonce"], 16, 32)
        unsigned = {key: value for key, value in request.items() if key != "signature"}
        encoded = canonical(unsigned)
        try:
            self.keys[request["keyId"]].public_key.verify(unb64url(request["signature"], 64, 64), encoded)
        except InvalidSignature:
            raise ControlError("invalid_signature") from None
        if request["hostId"] != self.host_id:
            raise ControlError("host_mismatch")
        age = self.clock() - timestamp(request["timestamp"])
        if not -5 <= age <= 60:
            raise ControlError("request_expired")
        tenant = request["body"].get("tenantId")
        if type(tenant) is not str or tenant not in self.keys[request["keyId"]].tenant_ids:
            raise ControlError("tenant_not_authorized")
        return request, hashlib.sha256(encoded).hexdigest()

    def grant_stream(self, raw: bytes, path: str, *, max_streams: int = 8, max_per_router: int = 2) -> StreamGrant:
        """Consume one signed GET nonce and resolve only the durable destination.

        The grant's 300-second lease bounds an actual stream, not a capability
        advertisement. No cached HTTP101 is returned and no socket is retried.
        """
        request, request_hash = self._authenticate(raw, path, "GET" if path == "/v1/router-tunnels/connect" else "POST")
        try:
            body = request["body"]
            expected = {"schemaVersion", "tenantId", "routerId", "profileId", "generation", "transport", "port", "serverName", "timeoutMs"}
            is_rest = request["operation"] == "rest"
            if is_rest:
                expected |= {"path", "method", "authorization", "body"}
            if (request["operation"] not in ("connect", "rest") or set(body) != expected or type(body["schemaVersion"]) is not int or body["schemaVersion"] != 1 or
                    type(body["routerId"]) is not int or not 1 <= body["routerId"] <= MAX_SAFE_INTEGER or
                    type(body["profileId"]) is not str or not UUID.fullmatch(body["profileId"]) or
                    type(body["generation"]) is not str or not UUID.fullmatch(body["generation"]) or
                    body["transport"] not in (("direct_rest",) if is_rest else ("api", "api_ssl")) or type(body["port"]) is not int or not 1 <= body["port"] <= 65535 or
                    type(body["timeoutMs"]) is not int or not 500 <= body["timeoutMs"] <= 15000 or type(body["serverName"]) is not str or
                    type(max_streams) is not int or not 1 <= max_streams <= 8 or type(max_per_router) is not int or not 1 <= max_per_router <= 2):
                raise ControlError("invalid_request")
            server_name = body["serverName"]
            if body["transport"] == "api":
                if server_name != "":
                    raise ControlError("invalid_request")
            elif (not text_value(server_name, 253) or not all(re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", label) for label in server_name.split("."))):
                raise ControlError("invalid_request")
            elif re.fullmatch(r"[0-9.]+", server_name):
                try:
                    if str(ipaddress.IPv4Address(server_name)) != server_name:
                        raise ValueError()
                except ValueError:
                    raise ControlError("invalid_request") from None
            nonce_key = self._index("request", request["keyId"], request["nonce"])
            peer_key = self._index("peer", body["tenantId"], body["profileId"], body["generation"])
            with self._locked(), self._transaction():
                if self.db.execute("SELECT 1 FROM requests WHERE nonce_key=?", (nonce_key,)).fetchone():
                    raise ControlError("stream_replayed")
                row = self.db.execute("SELECT * FROM peers WHERE peer_key=?", (peer_key,)).fetchone()
                if row is None or row["state"] not in ("server_ready", "connected") or row["retire_dispatched"]:
                    raise ControlError("stream_generation_unavailable")
                profile = self._decrypt(row["profile_blob"], "peer:" + peer_key)
                if profile["tenantId"] != body["tenantId"] or profile["routerId"] != body["routerId"]:
                    raise ControlError("stream_generation_unavailable")
                assignment = self.assignments[body["tenantId"]]
                assignment_digest = hashlib.sha256(canonical(assignment)).hexdigest()
                if not hmac.compare_digest(assignment_digest, row["assignment_digest"]):
                    raise ControlError("assignment_changed")
                moment = int(self.clock())
                self.db.execute("DELETE FROM requests WHERE nonce_key IN (SELECT nonce_key FROM requests WHERE created_at<? LIMIT 256)", (moment - 86400,))
                self.db.execute("DELETE FROM streams WHERE expires_at<=?", (moment,))
                if (self.db.execute("SELECT COUNT(*) FROM streams").fetchone()[0] >= max_streams or
                        self.db.execute("SELECT COUNT(*) FROM streams WHERE router_scope=?", (row["router_scope"],)).fetchone()[0] >= max_per_router):
                    raise ControlError("stream_limit")
                self.db.execute("INSERT INTO requests(nonce_key,request_hash,state,created_at) VALUES(?,?,'stream',?)", (nonce_key, request_hash, moment))
                self.db.execute("INSERT INTO streams(lease_key,peer_key,router_scope,expires_at,created_at) VALUES(?,?,?,?,?)", (nonce_key, peer_key, row["router_scope"], moment + 300, moment))
                self._audit(peer_key, "stream_granted", "verified")
                scope = {key: profile[key] for key in ("tenantId", "routerId", "profileId", "generation", "address")}
                # A REST envelope can contain Basic auth and a requested PPP
                # password. Keep only signing context in its durable/socket grant;
                # the HTTP relay alone holds the validated request in memory.
                signing_context = {key: request[key] for key in ("keyId", "nonce", "operation", "path")}
                return StreamGrant(signing_context, request_hash, nonce_key, peer_key, deepcopy(assignment), assignment_digest,
                                   scope, body["transport"], body["port"], server_name, body["timeoutMs"], moment + 300)
        except ControlError as error:
            raise SignedControlError(error, self._response(request, request_hash, error.status,
                {"schemaVersion": 1, "ok": False, "code": error.code, "message": str(error)})) from None
        except Exception:
            error = ControlError("state_unavailable")
            raise SignedControlError(error, self._response(request, request_hash, error.status,
                {"schemaVersion": 1, "ok": False, "code": error.code, "message": str(error)})) from None

    def stream_current(self, grant: StreamGrant) -> bool:
        """Read-only lease check; its separate SQLite connection cannot race a
        shared connection's transaction while an independent stream is active.
        """
        principal = self.keys.get(grant.request["keyId"])
        if not principal or grant.scope["tenantId"] not in principal.tenant_ids:
            return False
        if hashlib.sha256(canonical(self.assignments.get(grant.scope["tenantId"], {}))).hexdigest() != grant.assignment_digest:
            return False
        try:
            connection = sqlite3.connect(self.database.as_uri() + "?mode=ro", timeout=1, uri=True)
            try:
                return connection.execute("""SELECT 1 FROM streams s JOIN peers p ON p.peer_key=s.peer_key
                    WHERE s.lease_key=? AND s.peer_key=? AND s.expires_at>? AND p.state IN ('server_ready','connected')
                    AND p.retire_dispatched=0 AND p.assignment_digest=?""", (grant.lease_key, grant.peer_key, int(self.clock()), grant.assignment_digest)).fetchone() is not None
            finally:
                connection.close()
        except sqlite3.Error:
            return False

    def finish_stream(self, grant: StreamGrant) -> None:
        # It is safe to expire a lease later if durable storage is temporarily
        # unavailable. A failed cleanup never permits an extra stream or replay.
        try:
            connection = sqlite3.connect(self.database.as_uri() + "?mode=rw", timeout=1, uri=True)
            try:
                connection.execute("DELETE FROM streams WHERE lease_key=? AND peer_key=?", (grant.lease_key, grant.peer_key))
                connection.commit()
            finally:
                connection.close()
        except sqlite3.Error:
            return

    def handle(self, raw: bytes, path: str, method: str = "POST") -> dict:
        """Return an authenticated envelope. Unauthenticated failures raise only
        fixed ControlError; the HTTP wrapper returns a generic unsigned error.
        A signed request cannot make raw credentials appear in an error or log.
        """
        request, request_hash = self._authenticate(raw, path, method)
        nonce_key = self._index("request", request["keyId"], request["nonce"])
        try:
            with self._locked():
                existing = self.db.execute("SELECT * FROM requests WHERE nonce_key=?", (nonce_key,)).fetchone()
                if existing:
                    if not hmac.compare_digest(existing["request_hash"], request_hash):
                        raise ControlError("replay_conflict")
                    if existing["state"] != "done":
                        raise ControlError("request_unconfirmed")
                    reply = self._decrypt(existing["reply_blob"], "request:" + nonce_key)
                    return self._response(request, request_hash, reply["status"], reply["body"])
                with self._transaction():
                    self.db.execute("DELETE FROM requests WHERE nonce_key IN (SELECT nonce_key FROM requests WHERE created_at<? LIMIT 256)", (int(self.clock()) - 86400,))
                    self.db.execute("INSERT INTO requests(nonce_key,request_hash,state,created_at) VALUES(?,?,'pending',?)", (nonce_key, request_hash, int(self.clock())))
                try:
                    request_context = getattr(self.adapter, "request_context", None)
                    with request_context(10.0) if callable(request_context) else nullcontext():
                        body = self._operate(request["operation"], request["body"])
                    reply = {"status": 200, "body": body}
                except ControlError as exc:
                    reply = {"status": exc.status, "body": {"schemaVersion": 1, "ok": False, "code": exc.code, "message": str(exc)}}
                except Exception:
                    reply = {"status": 503, "body": {"schemaVersion": 1, "ok": False, "code": "state_unavailable", "message": ERRORS["state_unavailable"][1]}}
                self.db.execute("UPDATE requests SET state='done',reply_blob=? WHERE nonce_key=? AND state='pending'", (self._encrypt(reply, "request:" + nonce_key), nonce_key))
                return self._response(request, request_hash, reply["status"], reply["body"])
        except ControlError as exc:
            return self._response(request, request_hash, exc.status, {"schemaVersion": 1, "ok": False, "code": exc.code, "message": str(exc)})
        except sqlite3.Error:
            return self._response(request, request_hash, 503, {"schemaVersion": 1, "ok": False, "code": "state_unavailable", "message": ERRORS["state_unavailable"][1]})

    def _policy(self, assignment: dict, profile: dict, *, secrets: bool) -> None:
        config, protocol = profile["config"], profile["config"]["protocol"]
        setting = assignment["protocols"].get(protocol)
        if type(setting) is not dict:
            raise ControlError("protocol_not_available")
        if (assignment.get("pool") != profile["pool"] or setting.get("endpoint") != config["endpoint"] or
                setting.get("port") != config["port"] or protocol == "wireguard" and setting.get("serverPublicKey") != config["serverPublicKey"]):
            raise ControlError("assignment_mismatch")
        if protocol == "l2tp":
            expected = setting.get("ipsecSecretSha256")
            if (type(expected) is not str or not SHA256.fullmatch(expected) or
                    secrets and not hmac.compare_digest(expected, hashlib.sha256(profile["ipsecSecret"].encode("utf-8")).hexdigest())):
                raise ControlError("l2tp_shared_psk_mismatch")
        if protocol == "openvpn":
            # This is an operator's installer target, separate from the observed
            # version. Preserve omission for existing immutable generations.
            observed = profile["routerOsVersion"]
            observed_target = "routeros6" if observed and observed.startswith("6.") else "routeros7" if observed else None
            target = config.get("openvpnCompatibility", observed_target)
            if target is None or target == "routeros7" and observed_target == "routeros6" or setting.get("auth", "SHA256") != ("SHA1" if target == "routeros6" else "SHA256"):
                raise ControlError("openvpn_version_incompatible")
            digest, names = setting.get("clientCaSha256"), setting.get("clientCertificateCommonNames")
            certificate_requested = bool(config["clientCertificate"].strip())
            if not certificate_requested and setting.get("allowPasswordTls") is True:
                return
            if (not certificate_requested or setting.get("openvpnTrustVerified") is not True or
                    type(digest) is not str or not SHA256.fullmatch(digest) or type(names) is not dict or
                    not text_value(names.get(str(profile["routerId"])), 64)):
                raise ControlError("openvpn_trust_unverified")

    def _capabilities(self, assignment: dict, router_id: int) -> list[str]:
        try:
            result = self.adapter.capabilities(deepcopy(assignment), router_id)
        except AdapterError:
            raise
        except Exception:
            raise ControlError("adapter_unconfirmed") from None
        if (type(result) is not list or any(type(v) is not str or v not in PROTOCOLS or v not in assignment["protocols"] for v in result) or
                len(set(result)) != len(result)):
            raise ControlError("adapter_unconfirmed")
        # Filter prerequisites that can never be inferred from a router-supplied
        # certificate label or silently rotated shared IPsec secret.
        verified = []
        for protocol in result:
            policy = assignment["protocols"][protocol]
            if protocol == "l2tp" and not SHA256.fullmatch(str(policy.get("ipsecSecretSha256", ""))):
                continue
            if protocol == "openvpn" and policy.get("allowPasswordTls") is not True and (policy.get("openvpnTrustVerified") is not True or
                    not SHA256.fullmatch(str(policy.get("clientCaSha256", ""))) or
                    not text_value(policy.get("clientCertificateCommonNames", {}).get(str(router_id)) if type(policy.get("clientCertificateCommonNames")) is dict else None, 64)):
                continue
            verified.append(protocol)
        return verified

    def _capability_metadata(self, assignment: dict, router_id: int, available: list[str]) -> dict:
        method = getattr(self.adapter, "capability_metadata", None)
        if not callable(method):
            return {}  # Older adapters provide no claimed bootstrap capability.
        try:
            metadata = method(deepcopy(assignment), router_id, list(available))
            if type(metadata) is not dict or set(metadata) != {"installerTrust", "listeners"} or len(canonical(metadata)) > 24576:
                raise ValueError()
            enrollment, trust = assignment.get("installerTrust"), metadata["installerTrust"]
            if enrollment is None:
                if trust is not None:
                    raise ValueError()
            else:
                if type(trust) is not dict or set(trust) != {"origin", "certificates"} or trust["origin"] != enrollment["origin"]:
                    raise ValueError()
                trust = {"origin": trust["origin"], **public_ca_projection({"certificates": trust["certificates"]})}
            listeners = metadata["listeners"]
            if type(listeners) is not list or len(listeners) != len(available):
                raise ValueError()
            result, seen = [], set()
            for listener in listeners:
                if type(listener) is not dict or listener.get("protocol") not in available or listener["protocol"] in seen:
                    raise ValueError()
                protocol = listener["protocol"]; seen.add(protocol)
                setting = assignment["protocols"][protocol]
                expected = {"protocol": protocol, "endpoint": setting["endpoint"], "port": setting["port"]}
                if protocol == "wireguard":
                    expected["serverPublicKey"] = setting["serverPublicKey"]
                if protocol == "openvpn":
                    auth = setting.get("auth", "SHA256")
                    if auth not in ("SHA1", "SHA256"):
                        raise ValueError()
                    expected.update(openvpnCompatibility="routeros6" if auth == "SHA1" else "routeros7", auth=auth, allowPasswordTls=setting.get("allowPasswordTls") is True)
                if protocol in ("sstp", "openvpn"):
                    expected["serverTrust"] = public_ca_projection(listener.get("serverTrust"))
                if listener != expected:
                    raise ValueError()
                result.append(expected)
            return {"installerTrust": trust, "listeners": result}
        except AdapterError:
            raise
        except Exception:
            raise ControlError("bootstrap_trust_unverified") from None

    def _node_health(self, body: dict) -> dict:
        if (set(body) != {"schemaVersion", "tenantId", "nodeId", "configurationSha256", "challenge"} or
                type(body["schemaVersion"]) is not int or body["schemaVersion"] != 1 or
                type(body["nodeId"]) is not str or not ID.fullmatch(body["nodeId"]) or
                type(body["configurationSha256"]) is not str or not SHA256.fullmatch(body["configurationSha256"]) or
                type(body["challenge"]) is not str or not re.fullmatch(r"[A-Za-z0-9_-]{16,128}", body["challenge"])):
            raise ControlError("invalid_request")
        assignment = self.assignments[body["tenantId"]]
        binding = node_enrollment(assignment)
        if binding is None or binding["nodeId"] != body["nodeId"] or not hmac.compare_digest(binding["configurationSha256"], body["configurationSha256"]):
            raise ControlError("node_enrollment_mismatch")
        method = getattr(self.adapter, "node_health", None)
        if not callable(method):
            raise ControlError("adapter_unconfirmed")
        observed = method(deepcopy(assignment))
        if type(observed) is not list or len(observed) != len(assignment["protocols"]):
            raise ControlError("adapter_unconfirmed")
        protocols, seen = [], set()
        for item in observed:
            if (type(item) is not dict or set(item) != {"protocol", "ready", "code", "listeners", "sessions"} or
                    type(item["protocol"]) is not str or item["protocol"] not in assignment["protocols"] or item["protocol"] in seen or
                    type(item["ready"]) is not bool or type(item["code"]) is not str or
                    item["code"] not in ({"verified"} | set(ERRORS)) or item["ready"] != (item["code"] == "verified")):
                raise ControlError("adapter_unconfirmed")
            protocol = item["protocol"]; seen.add(protocol)
            setting = assignment["protocols"][protocol]
            expected = [{"transport": "udp" if protocol in ("wireguard", "l2tp") else "tcp", "port": setting["port"]}]
            if protocol == "l2tp":
                expected += [{"transport": "udp", "port": 500}, {"transport": "udp", "port": 4500}]
            sessions = item["sessions"]
            if (item["listeners"] != expected or type(sessions) is not dict or set(sessions) != {"active", "observed", "basis"} or
                    type(sessions["observed"]) is not bool or
                    sessions["basis"] != ("recent-handshake-180s" if protocol == "wireguard" else "connected-session") or
                    sessions["active"] is not None and (type(sessions["active"]) is not int or not 0 <= sessions["active"] <= 1000000) or
                    sessions["observed"] != (sessions["active"] is not None) or not item["ready"] and sessions["observed"]):
                raise ControlError("adapter_unconfirmed")
            # Reconstruct the public result rather than forwarding an adapter
            # object that may accidentally contain account/namespace secrets.
            protocols.append({"protocol": protocol, "ready": item["ready"], "code": item["code"], "listeners": expected,
                              "sessions": {"active": sessions["active"], "observed": sessions["observed"], "basis": sessions["basis"]}})
        return {**body, "hostId": self.host_id, "checkedAt": iso_time(self.clock()), "version": "router-tunnel-host-v1",
                "ready": bool(protocols) and all(item["ready"] for item in protocols), "protocols": protocols}

    def _operate(self, operation: str, body: dict) -> dict:
        if operation == "node-health":
            return self._node_health(body)
        profile = validate_profile(body, operation)
        assignment = self.assignments[profile["tenantId"]]
        if operation == "capabilities":
            available = self._capabilities(assignment, profile["routerId"])
            return {"schemaVersion": 1, "tenantId": profile["tenantId"], "routerId": profile["routerId"],
                    "protocols": available, **self._capability_metadata(assignment, profile["routerId"], available), "idempotent": True, "checkedAt": iso_time(self.clock())}
        if operation == "enrollment":
            setting = assignment["protocols"].get("l2tp")
            if not setting or profile["pool"] != assignment.get("pool") or profile["endpoint"] != setting.get("endpoint") or profile["port"] != setting.get("port"):
                raise ControlError("assignment_mismatch")
            method = getattr(self.adapter, "l2tp_enrollment", None)
            if not callable(method):
                raise ControlError("enrollment_unavailable")
            try:
                secret = method(deepcopy(assignment), profile["routerId"])
                if not text_value(secret, 256) or not hmac.compare_digest(hashlib.sha256(secret.encode()).hexdigest(), setting.get("ipsecSecretSha256", "")):
                    raise ValueError()
            except AdapterError:
                raise
            except Exception:
                raise ControlError("enrollment_unavailable") from None
            # The signed response is private to the authenticated ERP caller;
            # durable request replies are encrypted by the existing envelope.
            return {**profile, "ipsecSecret": secret, "checkedAt": iso_time(self.clock())}
        peer_key = self._index("peer", profile["tenantId"], profile["profileId"], profile["generation"])
        row = self.db.execute("SELECT * FROM peers WHERE peer_key=?", (peer_key,)).fetchone()
        public_digest = hashlib.sha256(canonical({k: profile[k] for k in PUBLIC_FIELDS})).hexdigest()
        assignment_digest = hashlib.sha256(canonical(assignment)).hexdigest()
        if row:
            if not hmac.compare_digest(row["public_digest"], public_digest):
                raise ControlError("generation_conflict")
            stored = self._decrypt(row["profile_blob"], "peer:" + peer_key)
            if operation == "prepare" and not hmac.compare_digest(row["configuration_digest"], hashlib.sha256(canonical(profile)).hexdigest()):
                raise ControlError("generation_conflict")
            if row["state"] == "retired":
                if operation not in ("retire", "status"):
                    raise ControlError("generation_retired")
                result = self._decrypt(row["last_blob"], "receipt:" + peer_key)
                return {**result, "alreadyRetired": True}
            if not hmac.compare_digest(row["assignment_digest"], assignment_digest):
                raise ControlError("assignment_changed")
            # Stored public profile includes the scoped router version used at
            # preparation. A RouterOS upgrade needs an explicit new generation.
            profile = stored
        elif operation != "prepare":
            raise ControlError("profile_not_found")
        self._policy(assignment, profile, secrets=True)
        if operation == "prepare" and row is None:
            if profile["config"]["protocol"] not in self._capabilities(assignment, profile["routerId"]):
                raise ControlError("protocol_not_available")
            digest = hashlib.sha256(canonical(profile)).hexdigest()
            profile = {**profile, "configurationDigest": digest}
            account = ("wireguard", profile["clientPublicKey"]) if profile["config"]["protocol"] == "wireguard" else ("account", profile["username"])
            try:
                with self._transaction():
                    self.db.execute("""INSERT INTO peers(peer_key,router_scope,address_scope,account_scope,configuration_digest,public_digest,assignment_digest,profile_blob,state,updated_at)
                        VALUES(?,?,?,?,?,?,?,?,'preparing',?)""", (peer_key, self._index("router", profile["tenantId"], profile["routerId"]),
                        self._index("address", profile["tenantId"], profile["address"]), self._index("account", profile["tenantId"], *account),
                        digest, public_digest, assignment_digest, self._encrypt(profile, "peer:" + peer_key), int(self.clock())))
                    self._audit(peer_key, "prepare_intent", "verified")
            except sqlite3.IntegrityError:
                raise ControlError("generation_conflict") from None
            failure = None
            try:
                self.adapter.prepare(deepcopy(assignment), deepcopy(profile))
            except AdapterError as exc:
                failure = exc.code
            except Exception:
                failure = "adapter_unconfirmed"
            # A crash (BaseException/process death) leaves the intent durable.
            # A fresh retry always takes the existing-row observation-only path.
            return self._observe(peer_key, assignment, profile, retiring=False, prior_error=failure)
        if operation == "retire":
            if not row["retire_dispatched"]:
                with self._transaction():
                    self.db.execute("UPDATE peers SET state='retiring',retire_dispatched=1,updated_at=? WHERE peer_key=?", (int(self.clock()), peer_key))
                    self._audit(peer_key, "retire_intent", "verified")
                if self.on_retire is not None:
                    self.on_retire(peer_key)
                failure = None
                try:
                    self.adapter.retire(deepcopy(assignment), deepcopy(profile))
                except AdapterError as exc:
                    failure = exc.code
                except Exception:
                    failure = "adapter_unconfirmed"
                return self._observe(peer_key, assignment, profile, retiring=True, prior_error=failure)
            return self._observe(peer_key, assignment, profile, retiring=True)
        if row["retire_dispatched"]:
            if operation == "status":
                return self._observe(peer_key, assignment, profile, retiring=True)
            raise ControlError("retirement_in_progress")
        return self._observe(peer_key, assignment, profile, retiring=False)

    def _observe(self, peer_key: str, assignment: dict, profile: dict, *, retiring: bool, prior_error: str | None = None) -> dict:
        try:
            observation = self.adapter.observe(deepcopy(assignment), deepcopy(profile))
            if not isinstance(observation, Observation):
                raise ControlError("observation_mismatch")
            expected = (profile["tenantId"], profile["routerId"], profile["profileId"], profile["generation"], profile["address"], profile["config"]["protocol"], profile["configurationDigest"])
            actual = (observation.tenant_id, observation.router_id, observation.profile_id, observation.generation, observation.address, observation.protocol, observation.configuration_digest)
            if actual != expected or type(observation.router_id) is not int or observation.state not in ("absent", "server_ready", "connected", "unconfirmed", "failed"):
                raise ControlError("observation_mismatch")
            age = self.clock() - timestamp(observation.checked_at)
            if not -5 <= age <= 90:
                raise ControlError("observation_stale")
            if (type(observation.transports) is not tuple or len(set(observation.transports)) != len(observation.transports) or
                    any(v not in TRANSPORTS for v in observation.transports) or
                    observation.code not in {"verified", "peer_connected", "peer_absent", "server_ready"} | ERRORS.keys()):
                raise ControlError("observation_mismatch")
            if retiring:
                if observation.state != "absent" or observation.transports:
                    raise ControlError(prior_error or "retirement_unconfirmed")
                result = {"schemaVersion": 1, "tenantId": profile["tenantId"], "routerId": profile["routerId"], "profileId": profile["profileId"],
                          "generation": profile["generation"], "address": profile["address"], "protocol": profile["config"]["protocol"],
                          "state": "retired", "checkedAt": observation.checked_at, "code": "retired_verified", "transports": []}
                state = "retired"
            else:
                if observation.state not in ("server_ready", "connected", "failed") or observation.state == "failed" and observation.transports:
                    raise ControlError(prior_error or "adapter_unconfirmed")
                result = {"tenantId": profile["tenantId"], "routerId": profile["routerId"], "generation": profile["generation"],
                          "address": profile["address"], "protocol": profile["config"]["protocol"], "state": observation.state,
                          "checkedAt": observation.checked_at, "code": observation.code, "transports": list(observation.transports)}
                state = observation.state
            with self._transaction():
                self.db.execute("UPDATE peers SET state=?,last_blob=?,updated_at=? WHERE peer_key=?", (state, self._encrypt(result, "receipt:" + peer_key), int(self.clock()), peer_key))
                self._audit(peer_key, "retire_verified" if retiring else "observe_verified", result["code"])
            return result
        except ControlError as exc:
            error = exc
        except Exception:
            error = ControlError(prior_error or ("retirement_unconfirmed" if retiring else "adapter_unconfirmed"))
        with self._transaction():
            self.db.execute("UPDATE peers SET state=?,last_blob=NULL,updated_at=? WHERE peer_key=?", ("retiring" if retiring else "unconfirmed", int(self.clock()), peer_key))
            self._audit(peer_key, "observe_unconfirmed", error.code)
        raise error


def handler_for(controller: Controller, gateway=None, rest_relay=None):
    class Handler(BaseHTTPRequestHandler):
        server_version = "TunnelControl/1"
        sys_version = ""

        def setup(self):
            super().setup()
            self.connection.settimeout(5)

        def log_message(self, format, *args):
            # Paths/bodies are untrusted, and access logs do not belong in this
            # privileged protocol process. Durable sanitized audit is above.
            return

        def _send(self, status_code: int, body: dict):
            encoded = canonical(body)
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(encoded)
            self.close_connection = True

        def do_POST(self):
            if rest_relay is not None and self.path == "/v1/router-tunnels/rest":
                rest_relay.handle_http(self)
                return
            try:
                lengths = self.headers.get_all("Content-Length", [])
                if (len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,5}", lengths[0]) or
                        not 0 < int(lengths[0]) <= MAX_BODY or self.headers.get("Transfer-Encoding") is not None or
                        self.headers.get_content_type() != "application/json"):
                    raise ControlError("invalid_request")
                size = int(lengths[0])
                raw = self.rfile.read(size)
                if len(raw) != size:
                    raise ControlError("invalid_request")
                reply = controller.handle(raw, self.path)
                self._send(reply["status"], reply)
            except ControlError as exc:
                self._send(exc.status, {"schemaVersion": 1, "ok": False, "code": exc.code, "message": str(exc)})
            except (BrokenPipeError, ConnectionError, TimeoutError):
                self.close_connection = True
            except Exception:
                self._send(503, {"schemaVersion": 1, "ok": False, "code": "state_unavailable", "message": ERRORS["state_unavailable"][1]})

        def do_GET(self):
            if gateway is not None and self.path == "/v1/router-tunnels/connect":
                gateway.handle_http(self)
                return
            self._send(405, {"schemaVersion": 1, "ok": False, "code": "invalid_request", "message": "Use an authenticated signed POST request."})

    return Handler


class BoundedServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 16

    def __init__(self, *args, **kwargs):
        self.slots = threading.BoundedSemaphore(16)
        super().__init__(*args, **kwargs)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, request, client_address):
        # Standard socketserver tracebacks can expose local configuration.
        return


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the separately provisioned signed VPN host control service.")
    parser.add_argument("--config", required=True, type=Path)
    args = parser.parse_args()
    controller = None
    try:
        # Startup is the owner's explicit local installation boundary. Config
        # must be root-owned even when a restricted service account runs it.
        config = load_json(_safe_file(args.config, private=False, owner=0))
        validated = validate_host_config(config)
        # A script run as __main__ and its sibling adapter must share exactly
        # one Observation/AdapterError class identity.
        __import__("sys").modules.setdefault("control", __import__("sys").modules[__name__])
        # Resolve only the reviewed sibling module, including under python -I;
        # never search the caller's CWD/PYTHONPATH for a privileged adapter.
        native_path = Path(__file__).resolve().with_name("native.py")
        _safe_file(native_path, private=False, owner=0, limit=1024 * 1024)
        module_spec = importlib.util.spec_from_file_location("router_tunnel_native", native_path)
        if module_spec is None or module_spec.loader is None:
            raise ValueError("The reviewed native adapter is unavailable.")
        native_module = importlib.util.module_from_spec(module_spec)
        __import__("sys").modules[module_spec.name] = native_module
        module_spec.loader.exec_module(native_module)
        for assignment in config["assignments"].values():
            native_module.installer_trust_material(assignment)
        controller = Controller(host_id=config["hostId"], response_key_id=config["responseKeyId"], response_private_key=validated.response_private_key,
                                request_keys=validated.request_keys, assignments=config["assignments"], state_directory=config["stateDirectory"], storage_key=validated.storage_key,
                                adapter=native_module.NativeAdapter(config["nativeStateDirectory"]))
        gateway = rest_relay = None
        management = config.get("managementGateway")
        if management is not None:
            if type(management) is not dict or set(management) != {"enabled", "maxStreams", "maxPerRouter"} or type(management["enabled"]) is not bool:
                raise ValueError("Invalid management gateway configuration.")
            if management["enabled"]:
                gateway_path = Path(__file__).resolve().with_name("gateway.py")
                _safe_file(gateway_path, private=False, owner=0, limit=1024 * 1024)
                gateway_spec = importlib.util.spec_from_file_location("router_tunnel_gateway", gateway_path)
                if gateway_spec is None or gateway_spec.loader is None:
                    raise ValueError("The reviewed management gateway is unavailable.")
                gateway_module = importlib.util.module_from_spec(gateway_spec)
                __import__("sys").modules[gateway_spec.name] = gateway_module
                __import__("sys").modules["gateway"] = gateway_module
                gateway_spec.loader.exec_module(gateway_module)
                gateway_module._protocol()
                gateway = gateway_module.Gateway(controller, max_streams=management["maxStreams"], max_per_router=management["maxPerRouter"])
                rest_path = Path(__file__).resolve().with_name("rest.py")
                _safe_file(rest_path, private=False, owner=0, limit=1024 * 1024)
                rest_spec = importlib.util.spec_from_file_location("router_tunnel_rest", rest_path)
                if rest_spec is None or rest_spec.loader is None:
                    raise ValueError("The reviewed private REST relay is unavailable.")
                rest_module = importlib.util.module_from_spec(rest_spec)
                __import__("sys").modules[rest_spec.name] = rest_module
                rest_spec.loader.exec_module(rest_module)
                rest_relay = rest_module.RestRelay(controller, gateway)
        server = BoundedServer((validated.address, validated.port), handler_for(controller, gateway, rest_relay))
        if validated.tls_context is not None:
            # Handshake on the bounded request thread, under its socket timeout;
            # never block the listener's accept loop on an unauthenticated peer.
            server.socket = validated.tls_context.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
        try:
            server.serve_forever(poll_interval=0.5)
        finally:
            server.server_close()
        return 0
    except KeyboardInterrupt:
        return 0
    except Exception:
        # No configuration values, filenames, keys or exception text are logged.
        print("Tunnel host startup failed; verify the owned configuration and installed prerequisites.", file=__import__("sys").stderr)
        return 1
    finally:
        if controller is not None:
            controller.close()


if __name__ == "__main__":
    raise SystemExit(main())
