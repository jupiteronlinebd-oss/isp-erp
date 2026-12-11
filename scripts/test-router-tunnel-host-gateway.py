#!/usr/bin/env python3
"""Offline signed WebSocket/TCP/TLS tests; never enter a host network namespace.

Requires the reviewed wsproto package. Optional --dependency-path DIR locates an
isolated local test dependency install; it is not a production plugin mechanism.
"""
import argparse
import base64
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
import importlib.util
import json
from pathlib import Path
import socket
import ssl
import stat
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

parser = argparse.ArgumentParser(add_help=False)
parser.add_argument("--dependency-path", type=Path)
options, remaining = parser.parse_known_args()
if options.dependency_path:
    if not options.dependency_path.is_absolute() or not options.dependency_path.is_dir():
        raise SystemExit("Use an existing absolute isolated dependency directory.")
    sys.path.insert(0, str(options.dependency_path))
sys.argv = [sys.argv[0], *remaining]

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID
from wsproto import WSConnection, ConnectionType
from wsproto.events import AcceptConnection, BytesMessage, CloseConnection, Ping, Pong, RejectConnection, Request, TextMessage

ROOT = Path(__file__).resolve().parents[1]


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, ROOT / file)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


fixture = load("gateway_control_fixture", "scripts/test-router-tunnel-host-control.py")
control = fixture.control
gateway = load("gateway", "tools/router-tunnel-host/gateway.py")


class TcpFixture:
    def __init__(self, context=None):
        self.context = context
        self.listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen(8)
        self.listener.settimeout(0.1)
        self.port = self.listener.getsockname()[1]
        self.closed = threading.Event()
        self.stopped = threading.Event()
        self.clients = []
        self.received = bytearray()
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def run(self):
        while not self.stopped.is_set():
            try:
                connection, _ = self.listener.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            self.clients.append(connection)
            threading.Thread(target=self.echo, args=(connection,), daemon=True).start()

    def echo(self, connection):
        connection.settimeout(2)
        try:
            if self.context is not None:
                connection = self.context.wrap_socket(connection, server_side=True)
                self.clients.append(connection)
            while True:
                data = connection.recv(16384)
                if not data:
                    break
                self.received.extend(data)
                connection.sendall(data)
        except (OSError, ssl.SSLError):
            pass
        finally:
            connection.close()
            self.closed.set()

    def close(self):
        self.stopped.set()
        self.listener.close()
        for connection in self.clients:
            try:
                connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            connection.close()
        self.thread.join(1)


class LoopbackDialer:
    def __init__(self, target):
        self.target = target
        self.calls = []

    def open(self, grant):
        self.calls.append(grant)
        return socket.create_connection(("127.0.0.1", self.target.port), timeout=2)


def certificates(directory):
    moment = datetime.now(timezone.utc)
    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Fixture CA")])
    ca = (x509.CertificateBuilder().subject_name(ca_name).issuer_name(ca_name).public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
          .not_valid_before(moment - timedelta(minutes=1)).not_valid_after(moment + timedelta(days=1))
          .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True).sign(ca_key, hashes.SHA256()))
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    leaf = (x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "router.example.test")]))
            .issuer_name(ca_name).public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(moment - timedelta(minutes=1)).not_valid_after(moment + timedelta(days=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName("router.example.test")]), critical=False)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .sign(ca_key, hashes.SHA256()))
    files = {"ca": directory / "ca.pem", "cert": directory / "server.pem", "key": directory / "server.key"}
    files["ca"].write_bytes(ca.public_bytes(serialization.Encoding.PEM))
    files["cert"].write_bytes(leaf.public_bytes(serialization.Encoding.PEM))
    files["key"].write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    return files


class GatewayTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixture.ControlTests(methodName="runTest")
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.host = self.fixture.host
        self.tcp = TcpFixture()
        self.addCleanup(self.tcp.close)
        self.dialer = LoopbackDialer(self.tcp)
        self.gateway = gateway.Gateway(self.host, dialer=self.dialer)
        self.server = control.BoundedServer(("127.0.0.1", 0), control.handler_for(self.host, self.gateway))
        self.server_thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.025}, daemon=True)
        self.server_thread.start()
        self.addCleanup(self.close_server)
        self.assertEqual(self.fixture.send("prepare", fixture.profile())["status"], 200)

    def close_server(self):
        self.gateway.revoke(self.host._index("peer", "fixture-tenant", fixture.PROFILE, fixture.GENERATION))
        self.server.shutdown()
        self.server.server_close()
        self.server_thread.join(1)

    def request(self, **overrides):
        body = {"schemaVersion": 1, "tenantId": "fixture-tenant", "routerId": 17, "profileId": fixture.PROFILE,
                "generation": fixture.GENERATION, "transport": "api", "port": self.tcp.port, "serverName": "", "timeoutMs": 1000}
        body.update(overrides)
        return self.fixture.request("connect", body)

    def connect(self, request=None):
        request = request or self.request()
        connection = socket.create_connection(self.server.server_address, timeout=2)
        self.addCleanup(connection.close)
        protocol = WSConnection(ConnectionType.CLIENT)
        raw = protocol.send(Request(host="localhost", target=gateway.PATH,
            extra_headers=[(b"X-Jupiter-VPN-Request", control.b64url(control.canonical(request)).encode())]))
        connection.sendall(raw)
        events = self.receive(protocol, connection)
        return connection, protocol, events, request

    def receive(self, protocol, connection):
        for _ in range(20):
            data = connection.recv(32768)
            protocol.receive_data(data or None)
            events = list(protocol.events())
            if events:
                return events
        self.fail("No bounded WebSocket event arrived")

    def verify_header(self, event, request, expected_status):
        headers = dict(event.extra_headers if isinstance(event, AcceptConnection) else event.headers)
        raw = gateway.decode_header(headers[b"x-jupiter-vpn-response"].decode())
        envelope = control.load_json(raw)
        unsigned = {key: value for key, value in envelope.items() if key != "signature"}
        self.fixture.response_key.public_key().verify(control.unb64url(envelope["signature"], 64, 64), control.canonical(unsigned))
        self.assertEqual(envelope["status"], expected_status)
        self.assertEqual((envelope["nonce"], envelope["operation"], envelope["path"]), (request["nonce"], "connect", gateway.PATH))
        import hashlib
        self.assertEqual(envelope["requestHash"], hashlib.sha256(control.canonical({key: value for key, value in request.items() if key != "signature"})).hexdigest())
        return envelope["body"]

    def test_signed_upgrade_relays_binary_fragments_and_keeps_plain_api_selectable(self):
        connection, protocol, events, request = self.connect()
        self.assertIsInstance(events[0], AcceptConnection)
        body = self.verify_header(events[0], request, 101)
        self.assertEqual(body["state"], "stream_open")
        self.assertEqual(body["address"], "10.44.1.2")
        self.assertEqual(body["transport"], "api")
        self.assertEqual(body["serverName"], "")
        self.assertEqual((body["maxDurationMs"], body["maxBytes"]), (300000, 33554432))
        connection.sendall(protocol.send(BytesMessage(data=b"\x00binary\xff", message_finished=False)))
        connection.sendall(protocol.send(BytesMessage(data=b"\x01API\x00", message_finished=True)))
        output = bytearray()
        while len(output) < 13:
            for event in self.receive(protocol, connection):
                if isinstance(event, BytesMessage):
                    output.extend(event.data)
        self.assertEqual(bytes(output), b"\x00binary\xff\x01API\x00")
        self.assertEqual(bytes(self.tcp.received), bytes(output))
        grant = self.dialer.calls[0]
        self.assertNotIn("password", json.dumps(asdict(grant)))
        self.assertEqual(grant.scope["address"], "10.44.1.2")
        self.assertEqual(self.fixture.send("status", fixture.public(fixture.profile()))["body"]["transports"], [])

    def test_ping_is_answered_without_forwarding_and_text_is_rejected(self):
        connection, protocol, events, _ = self.connect()
        self.assertIsInstance(events[0], AcceptConnection)
        connection.sendall(protocol.send(Ping(payload=b"ping-only")))
        events = self.receive(protocol, connection)
        self.assertTrue(any(isinstance(event, Pong) and event.payload == b"ping-only" for event in events))
        self.assertEqual(bytes(self.tcp.received), b"")
        connection.sendall(protocol.send(TextMessage(data="no commands here")))
        events = self.receive(protocol, connection)
        self.assertTrue(any(isinstance(event, CloseConnection) and event.code == 1003 for event in events))
        self.assertEqual(bytes(self.tcp.received), b"")
        self.assertTrue(self.tcp.closed.wait(1))

    def test_replayed_upgrade_cannot_open_a_second_socket(self):
        first, protocol, events, request = self.connect()
        self.assertIsInstance(events[0], AcceptConnection)
        second, _, events, _ = self.connect(request)
        self.assertIsInstance(events[0], RejectConnection)
        self.assertEqual(self.verify_header(events[0], request, 409)["code"], "stream_replayed")
        self.assertEqual(len(self.dialer.calls), 1)
        first.close()
        second.close()
        self.assertTrue(self.tcp.closed.wait(1))

    def test_caller_destination_and_stale_generation_are_rejected_before_dial(self):
        for field in ({"address": "127.0.0.1"}, {"generation": fixture.NEXT_GENERATION}, {"transport": "ssh"}, {"serverName": "router.example.test"}):
            request = self.request(**field)
            _, _, events, _ = self.connect(request)
            self.assertIsInstance(events[0], RejectConnection)
            expected = 409 if "generation" in field else 400
            body = self.verify_header(events[0], request, expected)
            self.assertIn(body["code"], ("invalid_request", "stream_generation_unavailable"))
        self.assertEqual(self.dialer.calls, [])

    def test_signature_tampering_is_unsigned_denial_and_never_dials(self):
        request = self.request()
        request["body"]["port"] += 1
        _, _, events, _ = self.connect(request)
        self.assertIsInstance(events[0], RejectConnection)
        self.assertEqual(events[0].status_code, 401)
        self.assertNotIn(b"x-jupiter-vpn-response", dict(events[0].headers))
        self.assertEqual(self.dialer.calls, [])

    def test_connection_failure_is_signed_specific_and_nonce_is_still_consumed(self):
        class Failing:
            def __init__(self): self.calls = 0
            def open(self, grant):
                self.calls += 1
                raise control.ControlError("private_connection_timeout")
        failure = Failing()
        self.gateway.dialer = failure
        request = self.request()
        _, _, events, _ = self.connect(request)
        self.assertEqual(self.verify_header(events[0], request, 504)["code"], "private_connection_timeout")
        _, _, events, _ = self.connect(request)
        self.assertEqual(self.verify_header(events[0], request, 409)["code"], "stream_replayed")
        self.assertEqual(failure.calls, 1)
        self.assertEqual(self.host.db.execute("SELECT COUNT(*) FROM streams").fetchone()[0], 0)

    def test_durable_per_router_and_global_stream_limits(self):
        first = self.host.grant_stream(control.canonical(self.request()), gateway.PATH)
        second = self.host.grant_stream(control.canonical(self.request()), gateway.PATH)
        with self.assertRaises(control.SignedControlError) as failure:
            self.host.grant_stream(control.canonical(self.request()), gateway.PATH)
        self.assertEqual(failure.exception.code, "stream_limit")
        self.assertTrue(self.host.stream_current(first))
        self.host.finish_stream(first)
        self.assertFalse(self.host.stream_current(first))
        third = self.host.grant_stream(control.canonical(self.request()), gateway.PATH)
        self.host.finish_stream(second)
        self.host.finish_stream(third)
        first = self.host.grant_stream(control.canonical(self.request()), gateway.PATH, max_streams=1)
        with self.assertRaises(control.SignedControlError) as failure:
            self.host.grant_stream(control.canonical(self.request()), gateway.PATH, max_streams=1)
        self.assertEqual(failure.exception.code, "stream_limit")
        self.host.finish_stream(first)

    def test_byte_duration_and_disconnect_limits_close_tcp(self):
        self.gateway.byte_limit = 32
        connection, protocol, events, _ = self.connect()
        self.assertIsInstance(events[0], AcceptConnection)
        connection.sendall(protocol.send(BytesMessage(data=b"x" * 64)))
        events = self.receive(protocol, connection)
        self.assertTrue(any(isinstance(event, CloseConnection) and event.code == 1009 for event in events))
        self.assertTrue(self.tcp.closed.wait(1))
        self.assertEqual(bytes(self.tcp.received), b"")
        self.gateway.byte_limit = gateway.MAX_BYTES
        self.gateway.duration = 0.1
        connection, protocol, events, _ = self.connect()
        self.assertIsInstance(events[0], AcceptConnection)
        events = self.receive(protocol, connection)
        self.assertTrue(any(isinstance(event, CloseConnection) for event in events))
        self.gateway.duration = 300
        connection, protocol, events, _ = self.connect()
        self.assertIsInstance(events[0], AcceptConnection)
        connection.close()

    def test_retirement_revokes_an_active_socket_before_native_peer_removal(self):
        connection, protocol, events, request = self.connect()
        self.assertIsInstance(events[0], AcceptConnection)
        observed_closed_before_retire = []
        original = self.fixture.adapter.retire
        def retiring(assignment, profile):
            blocked = []
            with self.gateway.lock:
                pairs = list(self.gateway.active.values())
            for _, pair in pairs:
                for connection in pair:
                    try:
                        connection.send(b"must-not-reach-the-router")
                        blocked.append(False)
                    except OSError:
                        blocked.append(True)
            observed_closed_before_retire.append(all(blocked))
            return original(assignment, profile)
        self.fixture.adapter.retire = retiring
        self.assertEqual(self.fixture.send("retire", fixture.public(fixture.profile()))["body"]["state"], "retired")
        self.assertEqual(observed_closed_before_retire, [True])
        self.assertTrue(self.tcp.closed.wait(1))
        self.assertEqual(connection.recv(1024), b"")
        _, _, events, fresh = self.connect(self.request())
        self.assertEqual(self.verify_header(events[0], fresh, 409)["code"], "stream_generation_unavailable")

    def test_namespace_switch_restores_original_thread_before_socket_is_returned(self):
        opened = SimpleNamespace(close=lambda: None)
        calls = []
        def create(*args):
            calls.append("socket")
            return opened
        def switch(fd, flag): calls.append(fd)
        with patch.object(gateway.Path, "lstat", return_value=SimpleNamespace(st_mode=stat.S_IFDIR | 0o755, st_uid=0)), \
                patch.object(gateway.os, "open", side_effect=[11, 22]), patch.object(gateway.os, "close"), \
                patch.object(gateway.os, "fstat", return_value=SimpleNamespace(st_uid=0, st_mode=stat.S_IFREG | 0o400)), \
                patch.object(gateway.os, "setns", side_effect=switch), patch.object(gateway.socket, "socket", side_effect=create):
            self.assertIs(gateway.namespace_socket("fixture-a"), opened)
        self.assertEqual(calls, [22, "socket", 11])
        with self.assertRaises(control.ControlError):
            gateway.namespace_socket("../../host")

    def test_api_ssl_really_validates_ca_and_hostname(self):
        directory = Path(self.fixture.tmp.name)
        files = certificates(directory)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(files["cert"], files["key"])
        secure = TcpFixture(context)
        self.addCleanup(secure.close)
        assigned = []
        sources = []
        class ScopedSocket(socket.socket):
            def bind(self, source):
                sources.append(source)
                return super().bind(("127.0.0.1", 0))
            def connect(self, target):
                assigned.append(target)
                return super().connect(("127.0.0.1", secure.port))
        dialer = gateway.NamespaceDialer(socket_factory=lambda namespace: ScopedSocket(socket.AF_INET, socket.SOCK_STREAM),
                                         certificate_reader=lambda path: Path(path).read_bytes())
        request = self.request(transport="api_ssl", serverName="router.example.test")
        grant = self.host.grant_stream(control.canonical(request), gateway.PATH)
        with self.assertRaises(control.ControlError) as failure:
            dialer.open(grant)
        self.assertEqual(failure.exception.code, "private_tls_validation_failed")
        self.host.finish_stream(grant)
        # Configure a trusted CA before preparing a new exact fixture generation.
        self.assertEqual(self.fixture.send("retire", fixture.public(fixture.profile()))["body"]["state"], "retired")
        self.host.assignments["fixture-tenant"]["management"] = {"caCertificateFile": str(files["ca"])}
        updated = fixture.profile(generation=fixture.NEXT_GENERATION)
        self.assertEqual(self.fixture.send("prepare", updated)["status"], 200)
        for hostname, succeeds in (("router.example.test", True), ("wrong.example.test", False)):
            request = self.request(transport="api_ssl", serverName=hostname, generation=fixture.NEXT_GENERATION)
            grant = self.host.grant_stream(control.canonical(request), gateway.PATH)
            if succeeds:
                connection = dialer.open(grant)
                connection.sendall(b"verified-tls-binary")
                self.assertEqual(connection.recv(100), b"verified-tls-binary")
                connection.close()
            else:
                with self.assertRaises(control.ControlError) as failure:
                    dialer.open(grant)
                self.assertEqual(failure.exception.code, "private_tls_validation_failed")
            self.host.finish_stream(grant)
        self.assertTrue(all(target == ("10.44.1.2", self.tcp.port) for target in assigned))
        self.assertTrue(all(source == ("10.44.1.1", 0) for source in sources))


if __name__ == "__main__":
    unittest.main(verbosity=2)
