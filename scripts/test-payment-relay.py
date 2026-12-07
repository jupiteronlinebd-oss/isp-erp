#!/usr/bin/env python3
"""Offline relay security/at-most-once tests. No merchant or public network calls."""
import base64
from copy import deepcopy
import hashlib
import hmac
import http.client
import importlib.util
import json
from pathlib import Path
import socket
import ssl
import sqlite3
import tempfile
import threading
import time
import unittest
from unittest.mock import MagicMock, patch

PATH = Path(__file__).resolve().parents[1] / "tools/payment-relay/relay.py"
spec = importlib.util.spec_from_file_location("payment_relay", PATH)
relay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(relay)
KEY = "10" * 32
NOW = int(time.time())


def policy():
    return {
        "schema": 1, "installation_id": "synthetic-installation",
        "listen": {"host": "127.0.0.1", "port": 19553},
        "merchants": [{
            "tenant_id": "synthetic-tenant", "merchant_id": "17", "key_id": "synthetic-key",
            "hmac_key": KEY, "fixed_ip_required": True,
            "operations": {"inquiry": {"url": "https://merchant.example.test/approved/inquiry", "method": "POST",
                                      "headers": {"Authorization": "synthetic-provider-secret"}}},
        }],
    }


def request(**overrides):
    return {"schema": 1, "tenant_id": "synthetic-tenant", "merchant_id": "17", "operation": "inquiry",
            "request_id": "1372f23e-cd54-4d01-9271-fc1affba14df", "payload": {"token": "never-store-request"},
            **overrides}


def signed(body=None, stamp=NOW, key=KEY, key_id="synthetic-key"):
    body = request() if body is None else body
    raw = json.dumps(body, separators=(",", ":")).encode()
    message = "\n".join(("jupiter-payment-relay/request/v1", str(stamp), body["request_id"],
                         hashlib.sha256(raw).hexdigest())).encode()
    return raw, {"key": key_id, "timestamp": str(stamp),
                 "signature": hmac.new(bytes.fromhex(key), message, hashlib.sha256).hexdigest()}


class RelayTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.ledger = relay.Ledger(self.directory, "synthetic-installation")
        self.calls = []

    def transport(self, operation, payload):
        self.calls.append((operation, payload))
        return 200, "application/json", b'{"token":"never-store-response"}'

    def service(self, transport=None, configured=None):
        return relay.Relay(configured or policy(), self.ledger, transport or self.transport)

    def test_signed_response_and_durable_reservation_without_secret_storage(self):
        raw, headers = signed()
        service = self.service()
        status, response_headers, result = service.handle(raw, headers, NOW)
        self.assertEqual(status, 200)
        envelope = json.loads(result)
        self.assertEqual(base64.b64decode(envelope["body_base64"]), b'{"token":"never-store-response"}')
        message = "\n".join(("jupiter-payment-relay/response/v1",
                             response_headers["X-Jupiter-Relay-Timestamp"], request()["request_id"],
                             hashlib.sha256(raw).hexdigest(), "200", hashlib.sha256(result).hexdigest())).encode()
        self.assertEqual(response_headers["X-Jupiter-Relay-Signature"],
                         hmac.new(bytes.fromhex(KEY), message, hashlib.sha256).hexdigest())
        for path in self.directory.iterdir():
            self.assertNotIn(b"never-store", path.read_bytes())
            self.assertNotIn(b"synthetic-provider-secret", path.read_bytes())
        # Restarting the process or using a fresh timestamp cannot resend.
        restarted = self.service()
        status, _, body = restarted.handle(*signed(stamp=NOW + 1), NOW + 1)
        self.assertEqual((status, json.loads(body)["outcome"]), (409, "already_attempted"))
        self.assertEqual(len(self.calls), 1)
        changed = request(payload={"amount": "different"})
        status, _, body = restarted.handle(*signed(changed), NOW)
        self.assertEqual((status, json.loads(body)["outcome"]), (409, "request_conflict"))
        self.assertEqual(len(self.calls), 1)

    def test_uncertain_timeout_and_crash_are_never_resent(self):
        def timeout(operation, payload):
            self.calls.append(payload)
            raise TimeoutError("synthetic failure")
        service = self.service(timeout)
        self.assertEqual(service.handle(*signed(), NOW)[0], 502)
        self.assertEqual(service.handle(*signed(), NOW)[0], 409)
        self.assertEqual(len(self.calls), 1)
        other = request(request_id="2372f23e-cd54-4d01-9271-fc1affba14df")
        raw, headers = signed(other)
        self.ledger.reserve(other, hashlib.sha256(raw).hexdigest())
        result = self.service().handle(raw, headers, NOW)
        self.assertEqual(json.loads(result[2])["outcome"], "outcome_unknown")
        self.assertEqual(len(self.calls), 1)

    def test_systemd_private_state_link_keeps_the_same_ledger(self):
        alias = self.directory / "manager-state-link"
        alias.symlink_to(self.directory, target_is_directory=True)
        linked = relay.Ledger(alias, "synthetic-installation")
        self.assertEqual(linked.path, self.ledger.path)
        self.assertEqual(self.service().handle(*signed(), NOW)[0], 200)
        restarted = relay.Relay(policy(), linked, self.transport)
        self.assertEqual(restarted.handle(*signed(), NOW)[0], 409)
        self.assertEqual(len(self.calls), 1)
        unsafe = self.directory / "public-state"
        unsafe.mkdir(mode=0o755)
        alias.unlink()
        alias.symlink_to(unsafe, target_is_directory=True)
        with self.assertRaises(ValueError):
            relay.Ledger(alias, "synthetic-installation")

    def test_concurrent_claim_has_one_outbound_attempt(self):
        entered, release = threading.Event(), threading.Event()
        def slow(operation, payload):
            self.calls.append(payload)
            entered.set()
            self.assertTrue(release.wait(3))
            return 200, "application/json", b"{}"
        service = self.service(slow)
        completed = []
        worker = threading.Thread(target=lambda: completed.append(service.handle(*signed(), NOW)))
        worker.start()
        try:
            self.assertTrue(entered.wait(3))
            duplicate = service.handle(*signed(), NOW)
            self.assertEqual(duplicate[0], 409)
            self.assertEqual(json.loads(duplicate[2])["outcome"], "outcome_unknown")
        finally:
            release.set()
            worker.join(3)
        self.assertFalse(worker.is_alive())
        self.assertEqual(completed[0][0], 200)
        self.assertEqual(len(self.calls), 1)

    def test_authentication_scope_timestamp_and_request_schema(self):
        service = self.service()
        cases = [
            signed(stamp=NOW - 91), signed(stamp=NOW + 91), signed(key="20" * 32),
            signed(request(tenant_id="another")), signed(request(merchant_id="18")),
            signed(request(url="https://attacker.example.test")),
            signed(request(headers={"Authorization": "injected"})),
        ]
        for raw, headers in cases:
            with self.subTest(raw=raw[:80]), self.assertRaises(relay.RelayError) as failure:
                service.handle(raw, headers, NOW)
            self.assertEqual(failure.exception.status, 401)
        raw, headers = signed()
        headers["signature"] = "not-a-signature"
        with self.assertRaises(relay.RelayError):
            service.handle(raw, headers, NOW)
        self.assertEqual(self.calls, [])
        status, _, body = service.handle(*signed(request(operation="unapproved")), NOW)
        self.assertEqual((status, json.loads(body)["outcome"]), (403, "operation_not_configured"))
        with sqlite3.connect(self.ledger.path) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM attempts").fetchone()[0], 0)

    def test_merchant_identity_is_part_of_dedupe_and_key_binding(self):
        configured = policy()
        other = deepcopy(configured["merchants"][0])
        other.update(tenant_id="other-tenant", merchant_id="18", key_id="other-key", hmac_key="21" * 32)
        configured["merchants"].append(other)
        service = self.service(configured=configured)
        self.assertEqual(service.handle(*signed(), NOW)[0], 200)
        body = request(tenant_id="other-tenant", merchant_id="18")
        self.assertEqual(service.handle(*signed(body, key="21" * 32, key_id="other-key"), NOW)[0], 200)
        with self.assertRaises(relay.RelayError):
            service.handle(*signed(body), NOW)
        self.assertEqual(len(self.calls), 2)
        with self.assertRaises(ValueError):
            relay.Ledger(self.directory, "wrong-installation")

    def test_configuration_fail_closed_and_no_header_injection(self):
        mutations = [
            lambda p: p["listen"].update(host="0.0.0.0"),
            lambda p: p["listen"].update(port=0),
            lambda p: p["merchants"][0].update(fixed_ip_required=False),
            lambda p: p["merchants"][0].update(fixed_ip_required="true"),
            lambda p: p["merchants"][0]["operations"]["inquiry"].update(url="http://merchant.example.test/inquiry"),
            lambda p: p["merchants"][0]["operations"]["inquiry"].update(url="https://user:pass@merchant.example.test/inquiry"),
            lambda p: p["merchants"][0]["operations"]["inquiry"].update(url="https://127.0.0.1/inquiry"),
            lambda p: p["merchants"][0]["operations"]["inquiry"].update(url="https://merchant.example.test/inquiry?url=elsewhere"),
            lambda p: p["merchants"][0]["operations"]["inquiry"]["headers"].update(Host="other.example.test"),
            lambda p: p["merchants"][0]["operations"]["inquiry"]["headers"].update(Authorization="secret\r\nX-Test: injected"),
            lambda p: p["merchants"][0]["operations"]["inquiry"]["headers"].update(authorization="duplicate"),
            lambda p: p["merchants"].append(deepcopy(p["merchants"][0])),
        ]
        for mutate in mutations:
            configured = policy()
            mutate(configured)
            with self.subTest(policy=configured["listen"]), self.assertRaises(ValueError):
                relay.validate_policy(configured)
        self.assertEqual(relay.validate_policy(policy()), policy())

    def test_dns_rebinding_private_answers_and_transition_addresses_rejected(self):
        def answer(ip):
            family = socket.AF_INET6 if ":" in ip else socket.AF_INET
            return family, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (ip, 443)
        for bad in ("127.0.0.1", "10.4.5.6", "169.254.169.254", "100.64.0.1", "::1",
                    "fe80::1", "::ffff:8.8.8.8", "2002:0808:0808::1", "ff02::1"):
            with self.subTest(ip=bad), patch.object(relay.socket, "getaddrinfo", return_value=[answer("8.8.8.8"), answer(bad)]):
                with self.assertRaises(ValueError):
                    relay.public_destination("merchant.example.test", 443)
        raw = MagicMock()
        secured = MagicMock()
        context = ssl.create_default_context()
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        with patch.object(relay.socket, "getaddrinfo", return_value=[answer("8.8.8.8")]) as resolve, \
                patch.object(relay.socket, "socket", return_value=raw), \
                patch.object(context, "wrap_socket", return_value=secured) as wrap:
            connection = relay.PinnedHTTPSConnection("merchant.example.test", timeout=15, context=context)
            connection.deadline = time.monotonic() + 20
            connection.connect()
            self.assertEqual(resolve.call_count, 1)
            raw.connect.assert_called_once_with(("8.8.8.8", 443))
            wrap.assert_called_once_with(raw, server_hostname="merchant.example.test")
            self.assertIs(connection.sock, secured)

    def test_redirects_and_oversized_provider_replies_never_followed(self):
        operation = policy()["merchants"][0]["operations"]["inquiry"]
        connection = MagicMock()
        response = connection.getresponse.return_value
        response.isclosed.return_value = False
        for status, raw, code in ((302, b"", "provider_redirect_denied"),
                                  (200, b"x" * (relay.MAX_PROVIDER_REPLY + 1), "provider_reply_too_large")):
            connection.reset_mock()
            response.status = status
            response.read1.side_effect = [raw, b""]
            with patch.object(relay, "PinnedHTTPSConnection", return_value=connection):
                with self.assertRaises(relay.RelayError) as failure:
                    relay.provider_call(operation, {"url": "https://ignored.example.test"})
            self.assertEqual(failure.exception.code, code)
            self.assertEqual(connection.request.call_count, 1)
            self.assertEqual(connection.request.call_args.args[:2], ("POST", "/approved/inquiry"))
            connection.close.assert_called_once()

    def test_real_http_client_connection_close_and_chunked_response(self):
        operation = policy()["merchants"][0]["operations"]["inquiry"]
        fixtures = [
            (b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\nContent-Type: application/json\r\n\r\n{}", 200, b"{}"),
            (b"HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n\r\n{}", 200, b"{}"),
            (b"HTTP/1.1 200 OK\r\nConnection: close\r\nTransfer-Encoding: chunked\r\nContent-Type: application/json\r\n\r\n2\r\n{}\r\n0\r\n\r\n", 200, b"{}"),
            (b"HTTP/1.1 204 No Content\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", 204, b""),
        ]
        for raw, expected_status, expected_body in fixtures:
            client, peer = socket.socketpair()
            with self.subTest(status=expected_status), client, peer:
                connection = http.client.HTTPConnection("merchant.example.test")
                connection.sock = client
                connection.remaining = lambda: min(15, connection.deadline - time.monotonic())
                peer.sendall(raw)
                peer.shutdown(socket.SHUT_WR)
                with patch.object(relay, "PinnedHTTPSConnection", return_value=connection):
                    status, content_type, body = relay.provider_call(operation, {"fixture": True})
                self.assertEqual(status, expected_status)
                self.assertEqual(body, expected_body)
                self.assertIn(content_type, ("application/json", "application/octet-stream"))
        client, peer = socket.socketpair()
        with client, peer:
            connection = http.client.HTTPConnection("merchant.example.test")
            connection.sock = client
            connection.remaining = lambda: min(15, connection.deadline - time.monotonic())
            peer.sendall(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 10\r\n\r\n{}")
            peer.shutdown(socket.SHUT_WR)
            with patch.object(relay, "PinnedHTTPSConnection", return_value=connection):
                with self.assertRaises(relay.RelayError) as failure:
                    relay.provider_call(operation, {})
            self.assertEqual(failure.exception.code, "provider_reply_incomplete")

    def test_http_boundary_duplicate_headers_and_signed_round_trip(self):
        configured = policy()
        # Synthetic loopback server only; transport is the in-memory fixture.
        with socket.socket() as reservation:
            reservation.bind(("127.0.0.1", 0))
            configured["listen"]["port"] = reservation.getsockname()[1]
        server = relay.Server(configured, self.service(configured=configured))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        connection = http.client.HTTPConnection(configured["listen"]["host"], configured["listen"]["port"], timeout=3)
        raw, signed_headers = signed()
        headers = {"Content-Type": "application/json",
                   **{"X-Jupiter-Relay-" + k.title(): v for k, v in signed_headers.items()}}
        connection.request("POST", "/v1/relay", raw, headers)
        reply = connection.getresponse()
        self.assertEqual(reply.status, 200)
        self.assertTrue(reply.getheader("X-Jupiter-Relay-Signature"))
        self.assertEqual(json.loads(reply.read())["outcome"], "responded")
        connection.close()
        connection = http.client.HTTPConnection(configured["listen"]["host"], configured["listen"]["port"], timeout=3)
        connection.putrequest("POST", "/v1/relay")
        connection.putheader("Content-Type", "application/json")
        connection.putheader("Content-Length", str(len(raw)))
        connection.putheader("Content-Length", str(len(raw)))
        connection.endheaders(raw)
        reply = connection.getresponse()
        self.assertEqual(reply.status, 400)
        reply.read()
        connection.close()
        self.assertEqual(len(self.calls), 1)


if __name__ == "__main__":
    unittest.main()
