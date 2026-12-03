#!/usr/bin/env python3
"""Offline signed HTTPS relay checks with synthetic private-router fixtures only.

Accepts the gateway test's --dependency-path for a local wsproto installation.
No actual Linux namespace is entered, no Oracle/RouterOS device is contacted.
"""
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import http.client
import importlib.util
import json
from pathlib import Path
import re
import socket
import ssl
import sys
import threading
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, ROOT / file)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


helpers = load("rest_gateway_fixture", "scripts/test-router-tunnel-host-gateway.py")
fixture, gateway, control = helpers.fixture, helpers.gateway, helpers.control
rest = load("rest", "tools/router-tunnel-host/rest.py")
AUTHORIZATION = "Basic " + base64.b64encode(b"fixture-admin:TEST_ONLY_ROUTER_PASSWORD").decode()


class SyntheticRouterHandler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(2)

    def log_message(self, *args):
        pass

    def _request(self):
        size = int(self.headers.get("Content-Length", "0"))
        content = self.rfile.read(size) if size else None
        self.server.records.append({"method": self.command, "path": self.path, "authorization": self.headers.get("Authorization"), "body": content,
                                    "host": self.headers.get("Host"), "encoding": self.headers.get("Accept-Encoding")})
        self.server.reached.set()
        mode = self.server.mode
        if mode == "disconnect":
            self.connection.shutdown(socket.SHUT_RDWR)
            self.connection.close()
            return
        if mode == "slow_headers":
            self.wfile.write(b"HTTP/1.1 200 OK\r\n")
            self.wfile.flush()
            self.server.release.wait(2)
            return
        if mode == "blocked":
            self.server.release.wait(2)
        try:
            self.send_response(self.server.status)
            for key, value in self.server.extra_headers.items():
                self.send_header(key, value)
            self.send_header("Content-Type", self.server.content_type)
            data = self.server.payload
            if mode == "chunked":
                self.send_header("Transfer-Encoding", "chunked")
            elif self.server.status not in (204, 205, 304):
                self.send_header("Content-Length", str(len(data) if self.server.declared_length is None else self.server.declared_length))
            self.send_header("Connection", "close")
            self.end_headers()
            if self.server.status in (204, 205, 304):
                return
            if mode == "chunked":
                for start in range(0, len(data), 65536):
                    piece = data[start:start + 65536]
                    self.wfile.write(format(len(piece), "x").encode() + b"\r\n" + piece + b"\r\n")
                self.wfile.write(b"0\r\n\r\n")
            else:
                self.wfile.write(data)
        except OSError:
            pass

    do_GET = do_POST = do_PATCH = do_PUT = do_DELETE = _request


class SyntheticRouter(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, context):
        super().__init__(("127.0.0.1", 0), SyntheticRouterHandler)
        self.context = context
        self.records = []
        self.status = 200
        self.payload = b'[{"version":"7.16.2","board-name":"fixture"}]'
        self.content_type = "application/json"
        self.extra_headers = {}
        self.declared_length = None
        self.mode = "normal"
        self.reached, self.release = threading.Event(), threading.Event()
        self.thread = threading.Thread(target=self.serve_forever, kwargs={"poll_interval": 0.025}, daemon=True)
        self.thread.start()

    def get_request(self):
        conn, address = super().get_request()
        try:
            return self.context.wrap_socket(conn, server_side=True, do_handshake_on_connect=False), address
        except Exception:
            conn.close()
            raise

    def handle_error(self, *args):
        pass

    def stop(self):
        self.release.set()
        self.shutdown()
        self.server_close()
        self.thread.join(1)


class RestTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixture.ControlTests(methodName="runTest")
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.host = self.fixture.host
        self.certificates = helpers.certificates(Path(self.fixture.tmp.name))
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(self.certificates["cert"], self.certificates["key"])
        self.router = SyntheticRouter(context)
        self.addCleanup(self.router.stop)
        self.targets = []
        self.sources = []
        targets, router = self.targets, self.router
        sources = self.sources
        class ScopedSocket(socket.socket):
            def bind(self, source):
                sources.append(source)
                return super().bind(("127.0.0.1", 0))
            def connect(self, destination):
                targets.append(destination)
                return super().connect(router.server_address)
        self.dialer = gateway.NamespaceDialer(socket_factory=lambda namespace: ScopedSocket(socket.AF_INET, socket.SOCK_STREAM),
                                             certificate_reader=lambda file: Path(file).read_bytes())
        self.host.assignments["fixture-tenant"]["management"] = {"caCertificateFile": str(self.certificates["ca"])}
        self.assertEqual(self.fixture.send("prepare", fixture.profile())["status"], 200)
        self.gateway = gateway.Gateway(self.host)
        self.relay = rest.RestRelay(self.host, self.gateway, dialer=self.dialer)
        self.server = control.BoundedServer(("127.0.0.1", 0), control.handler_for(self.host, self.gateway, self.relay))
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.025}, daemon=True)
        self.thread.start()
        self.addCleanup(self.close)

    def close(self):
        self.gateway.revoke(self.host._index("peer", "fixture-tenant", fixture.PROFILE, fixture.GENERATION))
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(1)

    def request(self, **overrides):
        body = {"schemaVersion": 1, "tenantId": "fixture-tenant", "routerId": 17, "profileId": fixture.PROFILE, "generation": fixture.GENERATION,
                "transport": "direct_rest", "port": self.router.server_address[1], "serverName": "router.example.test", "timeoutMs": 15000,
                "path": "/rest/system/resource?.proplist=version,board-name", "method": "GET", "authorization": AUTHORIZATION, "body": None}
        body.update(overrides)
        return self.fixture.request("rest", body)

    def send(self, request=None, *, client_timeout=3):
        request = request or self.request()
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=client_timeout)
        try:
            connection.request("POST", rest.PATH, body=control.canonical(request), headers={"Content-Type": "application/json"})
            # Content-Length completes the body before the relay's finally block
            # releases the lease. Keep a reader on the same socket through peer
            # EOF (bounded by the connection timeout) before inspecting state.
            with connection.sock.makefile("rb", buffering=0) as peer, connection.getresponse() as response:
                raw = response.read()
                headers = dict(response.getheaders())
                self.assertEqual(peer.read(1), b"", "expected the relay to close the connection")
                return response.status, headers, raw, request
        finally:
            connection.close()

    def verify(self, result):
        status, headers, body, request = result
        self.assertIn("X-Jupiter-VPN-Response", headers)
        signed = control.load_json(gateway.decode_header(headers["X-Jupiter-VPN-Response"]))
        self.fixture.response_key.public_key().verify(control.unb64url(signed["signature"], 64, 64), control.canonical({key: value for key, value in signed.items() if key != "signature"}))
        expected_hash = hashlib.sha256(control.canonical({key: value for key, value in request.items() if key != "signature"})).hexdigest()
        self.assertEqual((signed["status"], signed["nonce"], signed["requestHash"], signed["operation"], signed["path"]),
                         (status, request["nonce"], expected_hash, "rest", rest.PATH))
        metadata = signed["body"]
        if metadata["code"] == "private_rest_response":
            self.assertEqual(metadata["status"], status)
            self.assertEqual(metadata["contentType"], headers["Content-Type"])
            self.assertEqual(metadata["bodyLength"], len(body))
            self.assertEqual(metadata["bodySha256"], hashlib.sha256(body).hexdigest())
            self.assertEqual(metadata["address"], "10.44.1.2")
            for key in ("tenantId", "routerId", "profileId", "generation", "transport", "port", "serverName"):
                self.assertEqual(metadata[key], request["body"][key])
        else:
            self.assertEqual(control.load_json(body), signed)
        return metadata

    def test_actual_https_response_is_byte_for_byte_authenticated_and_scoped(self):
        result = self.send()
        metadata = self.verify(result)
        self.assertEqual(result[0], 200)
        self.assertEqual(result[2], self.router.payload)
        self.assertEqual(metadata["code"], "private_rest_response")
        self.assertEqual(self.targets, [("10.44.1.2", self.router.server_address[1])])
        self.assertEqual(self.sources, [("10.44.1.1", 0)])
        self.assertEqual(self.router.records[0]["authorization"], AUTHORIZATION)
        self.assertEqual(self.router.records[0]["encoding"], "identity")
        self.assertEqual(self.router.records[0]["host"], "router.example.test:" + str(self.router.server_address[1]))
        for path in Path(self.fixture.state).iterdir():
            if path.is_file():
                data = path.read_bytes()
                self.assertNotIn(AUTHORIZATION.encode(), data)
                self.assertNotIn(b"TEST_ONLY_ROUTER_PASSWORD", data)
        self.assertEqual(self.host.db.execute("SELECT COUNT(*) FROM streams").fetchone()[0], 0)

    def test_allowed_mutations_probes_and_exact_session_paths_forward_once(self):
        cases = [
            ("PATCH", "/rest/ppp/secret/%2A1", {"disabled": "true"}),
            ("PATCH", "/rest/ip/hotspot/user/*2", {"disabled": "false"}),
            ("DELETE", "/rest/ppp/active/%2A3", None),
            ("PUT", "/rest/ppp/secret", {"name": "fixture-client", "password": "TEST_ONLY_CUSTOMER_SECRET", "service": "pppoe", "profile": "fixture-plan", "disabled": "false"}),
            ("POST", "/rest/ping", {"address": "2001:db8::1", "count": "3"}),
            ("POST", "/rest/interface/monitor-traffic", {"interface": "fixture-uplink", "once": "true"}),
        ]
        for method, path, body in cases:
            request = self.request(method=method, path=path, body=json.dumps(body) if body is not None else None)
            before = len(self.router.records)
            result = self.send(request)
            self.assertEqual(self.verify(result)["code"], "private_rest_response")
            self.assertEqual(len(self.router.records), before + 1)
            self.assertEqual(self.router.records[-1]["method"], method)
            self.assertEqual(self.router.records[-1]["path"], path)
            if body is not None:
                self.assertEqual(json.loads(self.router.records[-1]["body"]), body)
            self.assertEqual(self.verify(self.send(request))["code"], "stream_replayed")
            self.assertEqual(len(self.router.records), before + 1)

    def test_existing_javascript_read_field_policy_cannot_drift(self):
        source = (ROOT / "app/lib/mikrotik-native.server.ts").read_text()
        block = re.search(r"const readFields:Record<[^\n]+>=\{(.*?)\n\};", source, re.S)
        self.assertIsNotNone(block)
        policy = {}
        for resource, fields in re.findall(r'"([^"]+)"\s*:\s*(neighborFields|\[[^\]]*\])', block.group(1)):
            if fields == "neighborFields":
                fields = re.search(r"neighborFields\s*=\s*(\[[^\]]*\])", (ROOT / "app/lib/mikrotik-neighbors.ts").read_text()).group(1)
            policy[resource] = set(re.findall(r'"([^"]+)"', fields))
        self.assertEqual(policy, {key: set(value) for key, value in rest.READ_FIELDS.items()})

    def test_scripts_secrets_unbounded_lookups_injection_and_extra_mutations_are_rejected(self):
        invalid = [
            {"path": "https://evil.example/rest/system/resource?.proplist=version"},
            {"path": "/rest/system/script?.proplist=source"},
            {"path": "/rest/ppp/secret?.proplist=password"},
            {"path": "/rest/system/resource?.proplist=version&.proplist=uptime"},
            {"path": "/rest/ip/route?.proplist=gateway"},
            {"path": "/rest/system/resource?.proplist=version&name=%0Aheader"},
            {"path": "/rest/system/resource?.proplist=version%ZZ"},
            {"path": "/rest/ppp/secret/%252A1", "method": "PATCH", "body": '{"disabled":"true"}'},
            {"path": "/rest/ppp/secret/*1", "method": "PATCH", "body": '{"profile":"different"}'},
            {"path": "/rest/ppp/secret/*1", "method": "PATCH", "body": '{"disabled":true}'},
            {"path": "/rest/ping", "method": "POST", "body": '{"address":"example.test","count":"9999"}'},
            {"path": "/rest/interface/monitor-traffic", "method": "POST", "body": '{"interface":"all","once":"true"}'},
            {"authorization": AUTHORIZATION + "\r\nX-Evil: injected"},
            {"authorization": "Bearer a-token"},
            {"address": "127.0.0.1"},
        ]
        for fields in invalid:
            with self.subTest(fields={key: value for key, value in fields.items() if key != "authorization"}):
                result = self.send(self.request(**fields))
                self.assertIn(self.verify(result)["code"], ("private_rest_operation_rejected", "invalid_request"))
        self.assertEqual(self.router.records, [])
        self.assertEqual(self.targets, [])

    def test_mikrotik_error_reason_and_no_content_status_are_preserved(self):
        self.router.status = 403
        self.router.payload = b'{"error":403,"message":"Forbidden","detail":"not enough permissions (9)"}'
        result = self.send()
        self.assertEqual(result[0], 403)
        self.assertEqual(result[2], self.router.payload)
        self.assertEqual(self.verify(result)["code"], "private_rest_response")
        for status in (204, 205, 304):
            self.router.status = status
            self.router.payload = b""
            result = self.send(self.request(method="DELETE", path="/rest/ppp/active/*A"))
            self.assertEqual(result[0], status)
            self.assertEqual(result[2], b"")
            self.assertEqual(self.verify(result)["bodyLength"], 0)

    def test_redirect_headers_are_not_forwarded_or_followed(self):
        self.router.status = 302
        self.router.extra_headers = {"Location": "https://must-not-connect.example/", "Set-Cookie": "fixture=private"}
        self.router.payload = b""
        result = self.send()
        self.assertEqual(result[0], 302)
        self.assertEqual(self.verify(result)["code"], "private_rest_response")
        self.assertNotIn("Location", result[1])
        self.assertNotIn("Set-Cookie", result[1])
        self.assertEqual(len(self.router.records), 1)
        self.assertEqual(len(self.targets), 1)

    def test_actual_chunked_response_limit_is_enforced_without_content_length(self):
        self.router.mode = "chunked"
        self.router.payload = b"x" * (rest.MAX_RESPONSE + 1)
        # The client must be able to receive the signed byte-limit rejection
        # even when transferring 16 MiB takes longer than our usual 3 seconds.
        request = self.request()
        result = self.send(request, client_timeout=request["body"]["timeoutMs"] / 1000 + 3)
        self.assertEqual(self.verify(result)["code"], "private_rest_response_limit")
        self.assertEqual(result[0], 502)
        self.assertLess(len(result[2]), 4096)

    def test_tls_hostname_failure_is_specific_and_never_transmits_basic_auth(self):
        result = self.send(self.request(serverName="wrong.example.test"))
        self.assertEqual(self.verify(result)["code"], "private_tls_validation_failed")
        self.assertEqual(self.router.records, [])

    def test_complete_json_with_truncated_http_body_is_not_signed_as_success(self):
        self.router.payload = b'{"completeJson":true}'
        self.router.declared_length = len(self.router.payload) + 10
        result = self.send()
        self.assertEqual(result[0], 502)
        self.assertEqual(self.verify(result)["code"], "private_rest_invalid_response")
        self.assertNotIn(b"completeJson", result[2])

    def test_ambiguous_upstream_mutation_is_never_reexecuted_by_nonce_replay(self):
        self.router.mode = "disconnect"
        request = self.request(method="PATCH", path="/rest/ppp/secret/*1", body='{"disabled":"false"}')
        result = self.send(request)
        self.assertEqual(self.verify(result)["code"], "private_connection_failed")
        self.assertEqual(len(self.router.records), 1)
        self.assertEqual(self.verify(self.send(request))["code"], "stream_replayed")
        self.assertEqual(len(self.router.records), 1)

    def test_slow_headers_cannot_extend_total_timeout(self):
        self.router.mode = "slow_headers"
        start = time.monotonic()
        result = self.send(self.request(timeoutMs=500))
        self.assertLess(time.monotonic() - start, 1.5)
        self.assertEqual(self.verify(result)["code"], "private_connection_timeout")
        self.assertEqual(result[0], 504)

    def test_retirement_closes_an_inflight_https_request_and_prevents_new_relay(self):
        self.router.mode = "blocked"
        outcome = []
        def invoke():
            try:
                outcome.append(self.send())
            except (OSError, http.client.HTTPException):
                outcome.append("closed")
        thread = threading.Thread(target=invoke, daemon=True)
        thread.start()
        self.assertTrue(self.router.reached.wait(2))
        self.assertEqual(self.host.db.execute("SELECT COUNT(*) FROM streams").fetchone()[0], 1)
        self.assertEqual(self.fixture.send("retire", fixture.public(fixture.profile()))["body"]["state"], "retired")
        thread.join(2)
        self.assertFalse(thread.is_alive())
        self.assertTrue(outcome)
        self.assertEqual(self.verify(self.send())["code"], "stream_generation_unavailable")
        self.assertEqual(len(self.router.records), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
