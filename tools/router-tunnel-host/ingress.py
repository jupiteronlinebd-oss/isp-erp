#!/usr/bin/env python3
"""Bounded external VPN ingress diagnostics, with no host configuration writes.

Run from an independent machine, not from the VPN server itself. The output is
an owner-supplied observation, not a registered observer signature. It cannot
activate a VPN node or prove OCI rule attachment. All destinations are pinned
public IPv4 addresses from a saved ERP diagnostic plan.

WireGuard normally ignores unknown peers. An optional --wireguard-probe-key
must be a *dedicated already-enrolled diagnostic peer*, never a customer peer:
using a customer peer could change its roaming endpoint. Without one, an
ephemeral valid initiation is sent and silence remains UNVERIFIED.

Protocol references: wireguard.com/protocol; RFC2408/2409/3948;
openvpn.net/community-docs/openvpn-protocol; Microsoft MS-SSTP section 4.1.
"""
from __future__ import annotations

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import hmac
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import ssl
import stat
import struct
import sys
import time
from urllib.parse import quote
import uuid

TIMEOUT = 3.0
MAX_DOCUMENT = 131072
PROTOCOLS = {"wireguard": "udp", "l2tp_ike": "udp", "l2tp_nat_t": "udp", "sstp": "tcp", "openvpn": "tcp", "controller": "tcp"}
EXCLUDED = tuple(ipaddress.IPv4Network(value) for value in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
    "192.0.0.0/24", "192.0.2.0/24", "192.168.0.0/16", "192.88.99.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3"))


def public_ipv4(value):
    try:
        address = ipaddress.IPv4Address(value)
        return str(address) == value and not any(address in network for network in EXCLUDED)
    except (TypeError, ValueError):
        return False


def hostname(value):
    return (type(value) is str and len(value) <= 253 and "." in value and value == value.lower() and
            not re.fullmatch(r"[0-9.]+", value) and not value.endswith((".internal", ".localhost", ".local")) and
            all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in value.split(".")))


def stamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def read_json(path):
    with Path(path).open("rb") as stream:
        data = stream.read(MAX_DOCUMENT + 1)
    if len(data) > MAX_DOCUMENT:
        raise ValueError("The diagnostic plan exceeds 128 KiB.")
    return json.loads(data)


def validate_plan(value):
    if (type(value) is not dict or type(value.get("schemaVersion")) is not int or value["schemaVersion"] != 1 or
            type(value.get("nodeId")) is not str or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", value["nodeId"]) or
            type(value.get("configurationRevision")) is not int or value["configurationRevision"] < 1 or
            type(value.get("configurationSha256")) is not str or not re.fullmatch(r"[a-f0-9]{64}", value["configurationSha256"]) or
            type(value.get("challenge")) is not str or not re.fullmatch(r"[A-Za-z0-9_-]{16,128}", value["challenge"]) or
            not public_ipv4(value.get("publicAddress")) or not hostname(value.get("vpnEndpoint")) or
            type(value.get("allowedPorts")) is not list or not 1 <= len(value["allowedPorts"]) <= 6):
        raise ValueError("Export a valid diagnostic plan for a saved public VPN node.")
    seen = set()
    for port in value["allowedPorts"]:
        if (type(port) is not dict or set(port) != {"protocol", "transport", "port"} or
                type(port["protocol"]) is not str or port["protocol"] not in PROTOCOLS or port["protocol"] in seen or
                port["transport"] != PROTOCOLS[port["protocol"]] or type(port["port"]) is not int or not 1 <= port["port"] <= 65535):
            raise ValueError("The plan contains an invalid, duplicate or unsupported protocol port.")
        seen.add(port["protocol"])
    if value.get("wireguardPublicKey") is not None:
        decode_key(value["wireguardPublicKey"])
    return value


def remaining(deadline):
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise TimeoutError()
    return seconds


def resolve_public(node):
    """Fixed DoH peer with public TLS; no target-controlled DNS destination."""
    deadline = time.monotonic() + TIMEOUT
    with socket.create_connection(("1.1.1.1", 443), timeout=remaining(deadline)) as plain:
        plain.settimeout(remaining(deadline))
        with ssl.create_default_context().wrap_socket(plain, server_hostname="cloudflare-dns.com") as tls:
            tls.settimeout(remaining(deadline))
            query = "/dns-query?name=" + quote(node["vpnEndpoint"], safe="") + "&type=A"
            tls.sendall(("GET " + query + " HTTP/1.1\r\nHost: cloudflare-dns.com\r\nAccept: application/dns-json\r\nConnection: close\r\n\r\n").encode("ascii"))
            response = http.client.HTTPResponse(tls); response.begin()
            if response.status != 200:
                raise ValueError("The fixed DNS-over-HTTPS resolver did not return a successful response.")
            tls.settimeout(remaining(deadline)); data = response.read(32769)
            if len(data) > 32768:
                raise ValueError("DNS response exceeded its bound.")
    value = json.loads(data)
    if type(value) is not dict or value.get("Status") != 0 or type(value.get("Answer")) is not list or len(value["Answer"]) > 32:
        raise ValueError("No valid public DNS A answer was returned.")
    addresses = [item.get("data") for item in value["Answer"] if type(item) is dict and item.get("type") == 1]
    if not addresses or any(not public_ipv4(address) for address in addresses) or set(addresses) != {node["publicAddress"]}:
        raise ValueError("DNS does not resolve exclusively to the saved public IP. No target probe was sent.")
    return sorted(set(addresses))


def ike_initiation(cookie, natt=False):
    """IKEv1 Main Mode offer matching the host's AES256/SHA256/MODP2048 policy.

    No PSK or authentication payload is needed to test the first exchange.
    """
    if len(cookie) != 8 or not any(cookie):
        raise ValueError("An eight-byte random IKE cookie is required.")
    attributes = b"".join(struct.pack("!HH", 0x8000 | kind, value) for kind, value in ((1, 7), (2, 4), (3, 1), (4, 14), (14, 256), (11, 1), (12, 28800)))
    transform = struct.pack("!BBHBBH", 0, 0, 8 + len(attributes), 1, 1, 0) + attributes
    proposal = struct.pack("!BBHBBBB", 0, 0, 8 + len(transform), 1, 1, 0, 1) + transform
    sa = struct.pack("!BBHII", 0, 0, 12 + len(proposal), 1, 1) + proposal
    header = cookie + bytes(8) + struct.pack("!BBBBII", 1, 0x10, 2, 0, 0, 28 + len(sa))
    return (bytes(4) if natt else b"") + header + sa


def valid_ike_reply(packet, cookie, natt=False):
    if natt:
        if packet[:4] != bytes(4):
            return False
        packet = packet[4:]
    if (len(packet) < 32 or len(packet) > 4096 or packet[:8] != cookie or not any(packet[8:16]) or
            packet[17] != 0x10 or packet[18] not in (2, 5) or packet[19] != 0 or packet[20:24] != bytes(4) or
            struct.unpack("!I", packet[24:28])[0] != len(packet)):
        return False
    next_payload, offset, recognized, count = packet[16], 28, False, 0
    while next_payload:
        if offset + 4 > len(packet) or count >= 16:
            return False
        following, reserved, length = struct.unpack("!BBH", packet[offset:offset + 4])
        if reserved != 0 or length < 4 or offset + length > len(packet):
            return False
        payload = packet[offset:offset + length]
        if next_payload == 1:  # SA: IPsec DOI and identity-only situation.
            if length < 28 or payload[4:12] != struct.pack("!II", 1, 1):
                return False
            recognized = True
        elif next_payload == 11:  # Notify, including proposal rejection.
            if length < 12 or payload[4:8] != struct.pack("!I", 1) or length < 12 + payload[9]:
                return False
            recognized = True
        elif next_payload != 13:  # Optional vendor ID only in this first reply.
            return False
        offset += length; next_payload = following; count += 1
    return recognized and offset == len(packet)


def decode_key(value):
    if type(value) is not str:
        raise ValueError("A base64 WireGuard public key is required.")
    result = base64.b64decode(value, validate=True)
    if len(result) != 32 or not any(result):
        raise ValueError("A 32-byte WireGuard key is required.")
    return result


def dedicated_probe_key(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077 or info.st_nlink != 1:
            raise ValueError("The dedicated WireGuard diagnostic key must be an owned private regular file.")
        data = stream.read(129)
    return decode_key(data.decode("ascii").strip())


def wg_hash(value):
    return hashlib.blake2s(value).digest()


def wg_kdf(chain, value, count):
    key = hmac.new(chain, value, hashlib.blake2s).digest()
    result, previous = [], b""
    for index in range(1, count + 1):
        previous = hmac.new(key, previous + bytes([index]), hashlib.blake2s).digest(); result.append(previous)
    return result


def wireguard_initiation(server_public, client_private=None):
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
    from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
    from cryptography.hazmat.primitives import serialization
    client = X25519PrivateKey.from_private_bytes(client_private) if client_private else X25519PrivateKey.generate()
    ephemeral = X25519PrivateKey.generate(); peer = X25519PublicKey.from_public_bytes(server_public)
    encode = lambda key: key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    client_public, ephemeral_public = encode(client), encode(ephemeral)
    chain = wg_hash(b"Noise_IKpsk2_25519_ChaChaPoly_BLAKE2s")
    transcript = wg_hash(wg_hash(chain + b"WireGuard v1 zx2c4 Jason@zx2c4.com") + server_public)
    transcript = wg_hash(transcript + ephemeral_public); chain, = wg_kdf(chain, ephemeral_public, 1)
    chain, key = wg_kdf(chain, ephemeral.exchange(peer), 2)
    encrypted_static = ChaCha20Poly1305(key).encrypt(bytes(12), client_public, transcript)
    transcript = wg_hash(transcript + encrypted_static); chain, key = wg_kdf(chain, client.exchange(peer), 2)
    seconds, nanos = divmod(time.time_ns(), 1000000000)
    tai64n = struct.pack("!QI", seconds + 0x400000000000000A, nanos)
    encrypted_timestamp = ChaCha20Poly1305(key).encrypt(bytes(12), tai64n, transcript)
    transcript = wg_hash(transcript + encrypted_timestamp)
    sender = os.urandom(4)
    packet = struct.pack("<I", 1) + sender + ephemeral_public + encrypted_static + encrypted_timestamp
    packet += hashlib.blake2s(packet, key=wg_hash(b"mac1----" + server_public), digest_size=16).digest() + bytes(16)
    return packet, {"sender": sender, "chain": chain, "transcript": transcript, "client": client, "clientPublic": client_public, "ephemeral": ephemeral}


def valid_wireguard_reply(packet, state):
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PublicKey
    from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
    from cryptography.exceptions import InvalidTag
    if len(packet) != 92 or packet[:4] != struct.pack("<I", 2) or packet[8:12] != state["sender"]:
        return False
    mac = hashlib.blake2s(packet[:60], key=wg_hash(b"mac1----" + state["clientPublic"]), digest_size=16).digest()
    if not hmac.compare_digest(mac, packet[60:76]):
        return False
    try:
        peer = X25519PublicKey.from_public_bytes(packet[12:44])
        chain, = wg_kdf(state["chain"], packet[12:44], 1)
        transcript = wg_hash(state["transcript"] + packet[12:44])
        chain, = wg_kdf(chain, state["ephemeral"].exchange(peer), 1)
        chain, = wg_kdf(chain, state["client"].exchange(peer), 1)
        _, additional, key = wg_kdf(chain, bytes(32), 3)
        transcript = wg_hash(transcript + additional)
        return ChaCha20Poly1305(key).decrypt(bytes(12), packet[44:60], transcript) == b""
    except (ValueError, InvalidTag):
        return False


def openvpn_packet(session):
    if len(session) != 8:
        raise ValueError("An eight-byte OpenVPN session is required.")
    return struct.pack("!HB", 14, 7 << 3) + session + bytes(5)


def valid_openvpn_reply(packet, session):
    if len(packet) < 2:
        return False
    length = struct.unpack("!H", packet[:2])[0]; packet = packet[2:]
    if length < 26 or length > 4096 or len(packet) < length or packet[0] != 8 << 3 or not any(packet[1:9]):
        return False
    count = packet[9]; offset = 10 + count * 4
    return (1 <= count <= 8 and offset + 12 <= length and any(packet[index:index + 4] == bytes(4) for index in range(10, offset, 4)) and
            packet[offset:offset + 8] == session and packet[offset + 8:offset + 12] == bytes(4))


def read_tcp(connection, deadline, complete):
    data = b""
    while not complete(data):
        connection.settimeout(remaining(deadline)); part = connection.recv(4096)
        if not part:
            break
        data += part
        if len(data) > 8192:
            raise ValueError("Protocol response exceeded its bound.")
    return data


def probe_port(node, port, *, vpn_ca=None, probe_key=None):
    result = {**port, "status": "UNVERIFIED", "assurance": "none", "latencyMs": None, "reason": "", "checkedAt": stamp()}
    started = time.monotonic(); deadline = started + TIMEOUT; connected = False
    try:
        if port["transport"] == "tcp":
            with socket.create_connection((node["publicAddress"], port["port"]), timeout=remaining(deadline)) as connection:
                connected = True; result.update(status="OPEN", assurance="tcp-connect", latencyMs=round((time.monotonic() - started) * 1000), reason="The public IP accepted TCP. The signed ERP node health separately verifies controller identity.")
                connection.settimeout(remaining(deadline))
                if port["protocol"] == "openvpn":
                    session = os.urandom(8); connection.sendall(openvpn_packet(session))
                    response = read_tcp(connection, deadline, lambda data: len(data) >= 2 and len(data) >= int.from_bytes(data[:2], "big") + 2)
                    if valid_openvpn_reply(response, session):
                        result.update(assurance="protocol-response", reason="The OpenVPN reset reply matched this random session. Full tunnel authentication was not attempted.")
                    else:
                        result["reason"] = "TCP succeeded; no matching OpenVPN reset reply. Check the listener and tls-auth/tls-crypt policy."
                elif port["protocol"] == "sstp":
                    context = ssl.create_default_context(cafile=vpn_ca)
                    with context.wrap_socket(connection, server_hostname=node["vpnEndpoint"]) as tls:
                        tls.settimeout(remaining(deadline))
                        tls.sendall(("SSTP_DUPLEX_POST /sra_{BA195980-CD49-458b-9E23-C84EE0ADCD75}/ HTTP/1.1\r\nHost: " + node["vpnEndpoint"] + ":" + str(port["port"]) + "\r\nContent-Length: 18446744073709551615\r\nSSTPCORRELATIONID: {" + str(uuid.uuid4()) + "}\r\n\r\n").encode("ascii"))
                        response = read_tcp(tls, deadline, lambda data: b"\r\n\r\n" in data)
                        if re.match(rb"HTTP/1\.[01] 200(?: |\r\n)", response):
                            result.update(assurance="protocol-response", reason="TLS certificate/hostname verification succeeded and the SSTP duplex request returned HTTP 200. PPP authentication was not attempted.")
                        else:
                            result["reason"] = "TCP and TLS succeeded; the listener did not accept the SSTP duplex request."
        else:
            if port["protocol"] == "wireguard":
                if not node.get("wireguardPublicKey"):
                    result["reason"] = "No enrolled WireGuard public key was supplied; no datagram was sent."
                    return result
                packet, state = wireguard_initiation(decode_key(node["wireguardPublicKey"]), probe_key)
                validator = lambda data: valid_wireguard_reply(data, state)
            else:
                cookie = os.urandom(8); natt = port["protocol"] == "l2tp_nat_t"
                packet = ike_initiation(cookie, natt); validator = lambda data: valid_ike_reply(data, cookie, natt)
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as connection:
                connection.settimeout(remaining(deadline)); connection.connect((node["publicAddress"], port["port"])); connection.send(packet)
                for _ in range(8):
                    connection.settimeout(remaining(deadline)); response = connection.recv(4097)
                    if validator(response):
                        result.update(status="OPEN", assurance="protocol-response", latencyMs=round((time.monotonic() - started) * 1000),
                                      reason="The authenticated WireGuard handshake response matched the pinned server key and this probe." if port["protocol"] == "wireguard" else "A valid IKEv1 response matched this probe's random initiator cookie. PSK authentication and a full L2TP tunnel were not attempted.")
                        break
                else:
                    result["reason"] = "Received UDP packets did not validate as a reply to this protocol challenge."
    except (TimeoutError, socket.timeout):
        if connected:
            result["reason"] = "TCP succeeded but protocol validation did not finish within three seconds."
        elif port["protocol"] == "wireguard" and probe_key is None:
            result["reason"] = "No authenticated WireGuard reply. Unknown peers are normally silent; use a dedicated enrolled probe peer or an actual router handshake. Silence does not establish a blocked port."
        else:
            result.update(status="FILTERED_OR_BLOCKED", reason="No reply within three seconds. Cloud filtering, host filtering, routing and service state cannot be distinguished by this timeout.")
    except ConnectionRefusedError:
        result.update(status="CLOSED", reason="The public endpoint returned a connection or ICMP port rejection.")
    except ssl.SSLError:
        result["reason"] = "TCP succeeded but TLS certificate or hostname validation failed. Supply the enrolled public VPN CA for a private SSTP identity."
    except ImportError:
        result["reason"] = "WireGuard verification requires the Python cryptography package on this external probe machine."
    except (OSError, ValueError):
        result["reason"] = "The bounded protocol check could not be completed. No successful protocol reply is claimed."
    return result


def run_plan(node, *, vpn_ca=None, probe_key=None):
    validate_plan(node)
    report = {key: node[key] for key in ("schemaVersion", "nodeId", "configurationRevision", "configurationSha256", "publicAddress", "vpnEndpoint", "challenge")}
    report.update(kind="vpn-node-external-ingress", observedAt=stamp(), observerVerified=False, externalIngressVerified=False,
                  vantage="operator-supplied-external-host", configurationModified=False, checks=[])
    try:
        addresses = resolve_public(node)
        report["dns"] = {"addresses": addresses, "matchesPublicAddress": True}
    except (OSError, ValueError, ssl.SSLError, http.client.HTTPException):
        report["dns"] = {"addresses": [], "matchesPublicAddress": False}
        report["checks"] = [{**port, "status": "UNVERIFIED", "assurance": "none", "latencyMs": None, "reason": "The fixed public DNS lookup did not match the saved IP; no target connection was attempted.", "checkedAt": stamp()} for port in node["allowedPorts"]]
        return report
    with ThreadPoolExecutor(max_workers=3) as executor:
        report["checks"] = list(executor.map(lambda port: probe_port(node, port, vpn_ca=vpn_ca, probe_key=probe_key), node["allowedPorts"]))
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plan", required=True, help="Exported public node diagnostic plan JSON")
    parser.add_argument("--vpn-ca", help="Trusted public VPN CA file for SSTP; hostname verification is always enabled")
    parser.add_argument("--wireguard-probe-key", help="Owned 0600 key for a dedicated already-enrolled diagnostic peer; never a customer peer")
    args = parser.parse_args()
    try:
        node = validate_plan(read_json(args.plan)); key = dedicated_probe_key(args.wireguard_probe_key) if args.wireguard_probe_key else None
        print(json.dumps(run_plan(node, vpn_ca=args.vpn_ca, probe_key=key), sort_keys=True, indent=2))
    except (OSError, ValueError):
        print(json.dumps({"kind": "vpn-node-external-ingress-error", "code": "invalid_local_probe_configuration", "configurationModified": False}), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
