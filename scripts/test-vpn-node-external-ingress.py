#!/usr/bin/env python3
"""Protocol parser and bounded-probe tests; no real network or root writes."""
import base64
import copy
import hashlib
import hmac
import importlib.util
import json
from pathlib import Path
import socket
import struct
import sys
import time
import unittest
from unittest import mock

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("external_ingress", ROOT / "tools/router-tunnel-host/ingress.py")
ingress = importlib.util.module_from_spec(spec); sys.modules[spec.name] = ingress; spec.loader.exec_module(ingress)
SERVER = X25519PrivateKey.generate()
PUBLIC = SERVER.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
PLAN = {"schemaVersion": 1, "nodeId": "fixture-node", "configurationRevision": 3, "configurationSha256": "a" * 64,
        "challenge": "fixture-challenge-0123456789", "publicAddress": "130.210.35.101", "vpnEndpoint": "vpn.fixture.example",
        "allowedPorts": [{"protocol": key, "transport": transport, "port": {"wireguard": 51888, "l2tp_ike": 500, "l2tp_nat_t": 4500, "sstp": 4443, "openvpn": 11194, "controller": 8443}[key]} for key, transport in ingress.PROTOCOLS.items()],
        "wireguardPublicKey": base64.b64encode(PUBLIC).decode()}


class Datagrams:
    def __init__(self, responder=None):
        self.responder = responder; self.sent = []; self.target = None; self.closed = False
    def __enter__(self): return self
    def __exit__(self, *_): self.closed = True
    def settimeout(self, value):
        assert 0 < value <= 3
    def connect(self, address): self.target = address
    def send(self, packet): self.sent.append(packet)
    def recv(self, size):
        assert size == 4097
        if self.responder: return self.responder(self.sent[-1])
        raise socket.timeout()


def server_response(packet, server=SERVER):
    """Independent responder side of WireGuard Noise IKpsk2, using real AEAD.

    It decrypts the client's static key and timestamp before constructing a
    response. It cannot reuse the client's secret state as an expected result.
    """
    digest = lambda value: hashlib.blake2s(value).digest()
    def kdf(chain, value, count):
        key = hmac.new(chain, value, hashlib.blake2s).digest(); values = []; previous = b""
        for index in range(1, count + 1):
            previous = hmac.new(key, previous + bytes([index]), hashlib.blake2s).digest(); values.append(previous)
        return values
    server_public = server.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    assert packet[:4] == struct.pack("<I", 1) and len(packet) == 148
    assert hmac.compare_digest(packet[116:132], hashlib.blake2s(packet[:116], key=digest(b"mac1----" + server_public), digest_size=16).digest())
    client_ephemeral = X25519PublicKey.from_public_bytes(packet[8:40])
    chain = digest(b"Noise_IKpsk2_25519_ChaChaPoly_BLAKE2s")
    transcript = digest(digest(chain + b"WireGuard v1 zx2c4 Jason@zx2c4.com") + server_public)
    transcript = digest(transcript + packet[8:40]); chain, = kdf(chain, packet[8:40], 1)
    chain, key = kdf(chain, server.exchange(client_ephemeral), 2)
    client_public = ChaCha20Poly1305(key).decrypt(bytes(12), packet[40:88], transcript)
    transcript = digest(transcript + packet[40:88]); chain, key = kdf(chain, server.exchange(X25519PublicKey.from_public_bytes(client_public)), 2)
    timestamp = ChaCha20Poly1305(key).decrypt(bytes(12), packet[88:116], transcript)
    seconds, nanos = struct.unpack("!QI", timestamp)
    assert abs(seconds - 0x400000000000000A - int(time.time())) < 5 and nanos < 1000000000
    transcript = digest(transcript + packet[88:116])
    ephemeral = X25519PrivateKey.generate(); ephemeral_public = ephemeral.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    chain, = kdf(chain, ephemeral_public, 1); transcript = digest(transcript + ephemeral_public)
    chain, = kdf(chain, ephemeral.exchange(client_ephemeral), 1)
    chain, = kdf(chain, ephemeral.exchange(X25519PublicKey.from_public_bytes(client_public)), 1)
    _, additional, key = kdf(chain, bytes(32), 3); transcript = digest(transcript + additional)
    reply = struct.pack("<I", 2) + b"RESP" + packet[4:8] + ephemeral_public + ChaCha20Poly1305(key).encrypt(bytes(12), b"", transcript)
    return reply + hashlib.blake2s(reply, key=digest(b"mac1----" + client_public), digest_size=16).digest() + bytes(16)


class IngressTests(unittest.TestCase):
    def test_plans_exclude_private_and_changed_transport_destinations(self):
        self.assertEqual(ingress.validate_plan(copy.deepcopy(PLAN)), PLAN)
        for address in ("127.0.0.1", "10.0.1.157", "169.254.169.254", "100.64.0.1", "192.0.2.1", "198.18.0.1", "224.0.0.1", "::1", "001.1.1.1"):
            with self.subTest(address=address), self.assertRaises(ValueError): ingress.validate_plan({**PLAN, "publicAddress": address})
        for mutation in ({"configurationRevision": True}, {"challenge": "short"}, {"vpnEndpoint": "router.internal"}):
            with self.assertRaises(ValueError): ingress.validate_plan({**PLAN, **mutation})
        changed = copy.deepcopy(PLAN); changed["allowedPorts"][0]["transport"] = "tcp"
        with self.assertRaises(ValueError): ingress.validate_plan(changed)

    def test_ikev1_and_natt_challenges_require_matching_cookies_and_complete_payload(self):
        cookie = b"12345678"
        for natt in (False, True):
            packet = ingress.ike_initiation(cookie, natt); offset = 4 if natt else 0
            self.assertEqual(packet[offset + 17:offset + 20], bytes([16, 2, 0]))
            self.assertFalse(ingress.valid_ike_reply(packet, cookie, natt), "A reflected initiation is not a response")
            response = bytearray(packet); response[offset + 8:offset + 16] = b"RESPONDR"
            self.assertTrue(ingress.valid_ike_reply(response, cookie, natt))
            for position in (offset, offset + 17, offset + 24, offset + 31):
                altered = bytearray(response); altered[position] ^= 1
                self.assertFalse(ingress.valid_ike_reply(altered, cookie, natt))
            self.assertFalse(ingress.valid_ike_reply(response[:-1], cookie, natt))
            self.assertFalse(ingress.valid_ike_reply(response, b"otherkey", natt))
        self.assertFalse(ingress.valid_ike_reply(bytes(32), cookie, True))

    def test_real_wireguard_aead_authenticates_response_against_pinned_server_and_probe(self):
        packet, state = ingress.wireguard_initiation(PUBLIC)
        response = server_response(packet)
        self.assertTrue(ingress.valid_wireguard_reply(response, state))
        for position in (0, 8, 12, 44, 60):
            changed = bytearray(response); changed[position] ^= 1
            self.assertFalse(ingress.valid_wireguard_reply(bytes(changed), state))
        _, other = ingress.wireguard_initiation(PUBLIC)
        self.assertFalse(ingress.valid_wireguard_reply(response, other))
        self.assertFalse(ingress.valid_wireguard_reply(response[:-1], state))
        wrong_packet, _ = ingress.wireguard_initiation(X25519PrivateKey.generate().public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw))
        with self.assertRaises((AssertionError, InvalidTag)): server_response(wrong_packet)

    def test_wireguard_silence_or_sent_udp_is_never_reported_open(self):
        sock = Datagrams()
        with mock.patch.object(ingress.socket, "socket", return_value=sock):
            result = ingress.probe_port(PLAN, PLAN["allowedPorts"][0])
        self.assertEqual(result["status"], "UNVERIFIED")
        self.assertIn("Unknown peers", result["reason"])
        self.assertEqual(sock.target, (PLAN["publicAddress"], 51888)); self.assertEqual(len(sock.sent), 1); self.assertTrue(sock.closed)
        with mock.patch.object(ingress.socket, "socket", return_value=Datagrams()):
            result = ingress.probe_port(PLAN, PLAN["allowedPorts"][1])
        self.assertEqual(result["status"], "FILTERED_OR_BLOCKED"); self.assertIn("cannot be distinguished", result["reason"])

    def test_connected_udp_only_accepts_valid_matched_protocol_reply(self):
        for port in PLAN["allowedPorts"][:3]:
            def reply(packet):
                if port["protocol"] == "wireguard": return server_response(packet)
                offset = 4 if port["protocol"] == "l2tp_nat_t" else 0
                packet = bytearray(packet); packet[offset + 8:offset + 16] = b"RESPONDR"; return bytes(packet)
            with mock.patch.object(ingress.socket, "socket", return_value=Datagrams(reply)):
                result = ingress.probe_port(PLAN, port)
            self.assertEqual(result["status"], "OPEN"); self.assertEqual(result["assurance"], "protocol-response")
        with mock.patch.object(ingress.socket, "socket", return_value=Datagrams(lambda _: b"anything")):
            result = ingress.probe_port(PLAN, PLAN["allowedPorts"][1])
        self.assertEqual(result["status"], "UNVERIFIED")

    def test_openvpn_reset_parser_requires_this_session_and_ack(self):
        session = b"12345678"; request = ingress.openvpn_packet(session)
        self.assertEqual(request, b"\x00\x0e\x38" + session + bytes(5))
        body = b"\x40" + b"RESPONDR" + b"\x01" + bytes(4) + session + bytes(4)
        reply = struct.pack("!H", len(body)) + body
        self.assertTrue(ingress.valid_openvpn_reply(reply, session))
        self.assertFalse(ingress.valid_openvpn_reply(reply, b"otherkey"))
        self.assertFalse(ingress.valid_openvpn_reply(reply[:-1], session))
        self.assertFalse(ingress.valid_openvpn_reply(request, session))

    def test_dns_failure_sends_no_probe_and_all_imported_observations_remain_unsigned(self):
        with mock.patch.object(ingress, "resolve_public", side_effect=ValueError("private DNS")), mock.patch.object(ingress, "probe_port") as probe:
            report = ingress.run_plan(PLAN)
        probe.assert_not_called(); self.assertTrue(all(item["status"] == "UNVERIFIED" for item in report["checks"]))
        self.assertFalse(report["observerVerified"]); self.assertFalse(report["externalIngressVerified"]); self.assertFalse(report["configurationModified"])
        self.assertEqual(report["challenge"], PLAN["challenge"]); self.assertEqual(report["configurationSha256"], PLAN["configurationSha256"])
        self.assertNotIn("privateKey", json.dumps(report))


if __name__ == "__main__": unittest.main(verbosity=2)
