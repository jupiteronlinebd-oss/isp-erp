#!/usr/bin/env python3
"""Actual optional listener on loopback only; no host install or ERP/router IO."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import socket
import stat
import struct
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("billing_landing", ROOT / "tools/billing-landing/listener.py")
landing = importlib.util.module_from_spec(spec)
spec.loader.exec_module(landing)


def config(**changes):
    return {"schema": 1, "listen": {"host": "127.0.0.1", "port": 8080},
            "erp_origin": "https://erp.example.invalid", "allowed_client_networks": ["127.0.0.1/32"],
            "request_timeout_seconds": 0.3, "max_connections": 2, **changes}


def wire(method=b"GET", path=b"/", headers=b"Host: probe.example.invalid\r\n"):
    return method + b" " + path + b" HTTP/1.1\r\n" + headers + b"\r\n"


@contextlib.contextmanager
def running(value=None):
    # Only the fixture replaces the validated unprivileged port with the
    # kernel-selected ephemeral port. Runtime configuration rejects zero.
    selected = landing.validate_config(config() if value is None else value)._replace(port=0)
    server = landing.Server(selected)
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def connect(server):
    client = socket.socket(server.address_family, socket.SOCK_STREAM)
    client.settimeout(2)
    client.connect(server.server_address)
    return client


def receive(client):
    result = bytearray()
    while True:
        try:
            chunk = client.recv(4096)
        except ConnectionResetError:
            break
        if not chunk:
            break
        result.extend(chunk)
        if len(result) > 4096:
            raise AssertionError("Listener returned an unbounded response")
    return bytes(result)


def exchange(server, request):
    with connect(server) as client:
        client.sendall(request)
        return receive(client)


class ListenerTests(unittest.TestCase):
    def test_trusted_configuration_and_reserved_example(self):
        selected = landing.validate_config(config(erp_origin="https://ERP.example.invalid:8443/"))
        self.assertEqual(selected.location, "https://erp.example.invalid:8443/internet-expired")
        example = json.loads((ROOT / "tools/billing-landing/config.example.json").read_text())
        self.assertEqual(landing.validate_config(example).host, "192.0.2.10")
        self.assertEqual(selected.networks[0].prefixlen, 32)

    def test_invalid_configuration_fails_before_listening(self):
        invalid = [None, [], {**config(), "unexpected": True}, config(schema=True),
                   config(listen={"host": "0.0.0.0", "port": 8080}),
                   config(listen={"host": "::", "port": 8080}),
                   config(listen={"host": "224.0.0.1", "port": 8080}),
                   config(listen={"host": "169.254.1.1", "port": 8080}),
                   config(listen={"host": "listener.example.invalid", "port": 8080}),
                   *[config(listen={"host": "127.0.0.1", "port": port}) for port in (0, 80, 443, True, 65536)],
                   config(allowed_client_networks=[]), config(allowed_client_networks=["0.0.0.0/0"]),
                   config(allowed_client_networks=["127.0.0.1/24"]),
                   config(allowed_client_networks=["::1/128"]),
                   config(allowed_client_networks=["127.0.0.1/32"] * 2),
                   *[config(max_connections=n) for n in (0, 33, True, "2")],
                   *[config(request_timeout_seconds=n) for n in (0, 6, True, float("nan"), float("inf"))]]
        for value in invalid:
            with self.subTest(value=str(value)[:100]), self.assertRaises((ValueError, TypeError)):
                landing.validate_config(value)
        for origin in ("http://erp.example.invalid", "https://erp.example.invalid/elsewhere",
                       "https://erp.example.invalid?next=elsewhere", "https://erp.example.invalid#private",
                       "https://user:secret@erp.example.invalid", "https://erp.example.invalid\\evil",
                       "https://erp.example.invalid\r\nLocation: elsewhere", "https://0.0.0.0",
                       "https://erp.example.invalid:", "https://a..example.invalid", "https://localhost"):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                landing.validate_config(config(erp_origin=origin))
        for raw in (b'{"schema":1,"schema":1}', b'{"number":NaN}'):
            with self.assertRaises(ValueError):
                landing.strict_json(raw)

    def test_private_credential_same_descriptor_and_symlink_rejection(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            path = directory / "config.json"
            path.write_text(json.dumps(config()))
            path.chmod(0o600)
            with patch.object(landing, "CREDENTIAL_DIRECTORY", directory), \
                    patch.dict(os.environ, {"CREDENTIALS_DIRECTORY": str(directory)}):
                self.assertEqual(landing.credential_config().location, "https://erp.example.invalid/internet-expired")
                for mode in (0o644, 0o640, 0o660, 0o666):
                    path.chmod(mode)
                    with self.assertRaises(ValueError):
                        landing.credential_config()
                path.chmod(0o600)
                target = directory / "separate.json"
                path.rename(target)
                path.symlink_to(target)
                with self.assertRaises(OSError):
                    landing.credential_config()
                path.unlink()
                path.write_bytes(b" " * (landing.MAX_CONFIG_BYTES + 1))
                path.chmod(0o600)
                with self.assertRaises(ValueError):
                    landing.credential_config()
                with patch.dict(os.environ, {"CREDENTIALS_DIRECTORY": str(directory / "other")}):
                    with self.assertRaises(ValueError):
                        landing.credential_config()

    def test_systemd_acl_is_exact_service_uid_read_only(self):
        uid, undefined = 61127, 0xffffffff
        path = landing.CREDENTIAL_DIRECTORY / "config.json"
        info = types.SimpleNamespace(st_mode=stat.S_IFREG | 0o440, st_size=200, st_uid=0)
        acl = struct.pack("<I" + "HHI" * 5, 2, 1, 4, undefined, 2, 4, uid,
                          4, 0, undefined, 16, 4, undefined, 32, 0, undefined)
        with patch.object(landing.os, "geteuid", return_value=uid), \
                patch.dict(os.environ, {"CREDENTIALS_DIRECTORY": str(landing.CREDENTIAL_DIRECTORY)}), \
                patch.object(landing.os, "getxattr", return_value=acl) as get_acl:
            self.assertTrue(landing.private_credential_mode(path, info, 9))
            get_acl.assert_called_with(9, "system.posix_acl_access")
            self.assertFalse(landing.private_credential_mode(path.with_name("other.json"), info, 9))
            for raw in (acl[:-1], acl + b"extra", acl.replace(struct.pack("<I", uid), struct.pack("<I", uid + 1))):
                get_acl.return_value = raw
                self.assertFalse(landing.private_credential_mode(path, info, 9))
            get_acl.side_effect = OSError("No ACL")
            self.assertFalse(landing.private_credential_mode(path, info, 9))
        with patch.object(landing.os, "geteuid", return_value=0):
            self.assertFalse(landing.private_credential_mode(path, info, 9))

    def test_get_discards_path_query_cookies_and_headers(self):
        output, errors = io.StringIO(), io.StringIO()
        request = wire(path=b"/PRIVATE-CLIENT?next=https://foreign.invalid&trx=PRIVATE-TRX",
                       headers=b"Host: attacker.invalid\r\nCookie: session=PRIVATE-COOKIE\r\nAuthorization: Bearer PRIVATE-TOKEN\r\nX-Forwarded-Host: foreign.invalid\r\n")
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors), running() as server:
            with patch.object(landing.socket, "create_connection", side_effect=AssertionError("No outbound IO")), \
                    patch.object(landing.socket, "getaddrinfo", side_effect=AssertionError("No outbound DNS")):
                response = exchange(server, request)
        self.assertTrue(response.startswith(b"HTTP/1.1 302 Found\r\n"))
        self.assertIn(b"Location: https://erp.example.invalid/internet-expired\r\n", response)
        self.assertIn(b"Cache-Control: private, no-store\r\n", response)
        self.assertIn(b"Referrer-Policy: no-referrer\r\n", response)
        self.assertEqual(response.split(b"\r\n\r\n", 1)[1], b"")
        for forbidden in (b"PRIVATE", b"attacker", b"foreign", b"Set-Cookie", b"Authorization", b"X-Forwarded"):
            self.assertNotIn(forbidden, response)
        self.assertEqual(output.getvalue(), "")
        self.assertEqual(errors.getvalue(), "")

    def test_head_fixed_location_and_closed_connection(self):
        with running(config(erp_origin="https://erp.example.invalid:8443")) as server:
            response = exchange(server, wire(method=b"HEAD", path=b"/health?secret=not-returned"))
        self.assertIn(b"Location: https://erp.example.invalid:8443/internet-expired\r\n", response)
        self.assertIn(b"Content-Length: 0\r\nConnection: close\r\n", response)
        self.assertNotIn(b"health", response)
        self.assertNotIn(b"ready", response)
        self.assertEqual(response.split(b"\r\n\r\n", 1)[1], b"")

    def test_methods_bodies_ambiguous_framing_and_proxy_targets_refused(self):
        cases = [(wire(method=method), 405) for method in (b"POST", b"PUT", b"DELETE", b"CONNECT", b"OPTIONS")]
        cases += [(wire(path=target), 400) for target in (b"http://foreign.invalid/private", b"//foreign.invalid", b"*")]
        cases += [(wire(headers=b"Host: one\r\n" + header), 400) for header in (
            b"Host: two\r\n", b"Content-Length: 1\r\n", b"Content-Length: 0\r\nContent-Length: 0\r\n",
            b"Transfer-Encoding: chunked\r\n", b"Expect: 100-continue\r\n", b" folded: value\r\n",
            b"Invalid\r\n", b"X-Private: bad\x00value\r\n")]
        cases += [(wire(headers=b""), 400), (wire() + b"PRIVATE-BODY", 400), (wire() + wire(), 400)]
        with running() as server:
            for request, status in cases:
                with self.subTest(request=request[:90]):
                    response = exchange(server, request)
                    self.assertTrue(response.startswith(("HTTP/1.1 " + str(status) + " ").encode()), response)
                    self.assertNotIn(b"Location:", response)
                    self.assertNotIn(b"PRIVATE", response)
            self.assertTrue(exchange(server, wire(headers=b"Host: one\r\nContent-Length: 0\r\n")).startswith(b"HTTP/1.1 302 "))

    def test_header_and_request_limits(self):
        cases = [(wire(path=b"/" + b"x" * landing.MAX_LINE_BYTES), 400),
                 (wire(headers=b"Host: one\r\nX-Value: " + b"x" * landing.MAX_LINE_BYTES + b"\r\n"), 431),
                 (wire(headers=b"Host: one\r\n" + b"X-A: value\r\n" * landing.MAX_HEADERS), 431),
                 (wire(headers=b"Host: one\r\nX-Value: " + b"x" * landing.MAX_HEADER_BYTES + b"\r\n"), 431)]
        with running() as server:
            for request, status in cases:
                response = exchange(server, request)
                self.assertTrue(response.startswith(("HTTP/1.1 " + str(status) + " ").encode()), response)

    def test_foreign_source_network_refused(self):
        with running(config(allowed_client_networks=["127.0.0.2/32"])) as server:
            response = exchange(server, wire())
        self.assertTrue(response.startswith(b"HTTP/1.1 403 "))
        self.assertNotIn(b"Location:", response)

    @unittest.skipUnless(socket.has_ipv6, "Local IPv6 sockets unavailable")
    def test_ipv6_listener_is_bound_to_its_explicit_family_and_source(self):
        value=config(listen={"host":"::1","port":8080},allowed_client_networks=["::1/128"])
        with running(value) as server:
            self.assertEqual(server.socket.getsockopt(socket.IPPROTO_IPV6,socket.IPV6_V6ONLY),1)
            self.assertTrue(exchange(server,wire()).startswith(b"HTTP/1.1 302 "))

    def test_absolute_header_deadline(self):
        with running(config(request_timeout_seconds=0.2)) as server, connect(server) as client:
            client.sendall(b"G")
            started = time.monotonic()
            response = receive(client)
            self.assertLess(time.monotonic() - started, 1)
            self.assertTrue(response.startswith(b"HTTP/1.1 408 "), response)

        # A continuing byte stream cannot reset the deadline. Drive the same
        # parser with a monotonic clock so this check is independent of CI load.
        deadlines=[]
        slow=types.SimpleNamespace(settimeout=deadlines.append,recv=lambda _:b"G")
        with patch.object(landing.time,"monotonic",side_effect=[0,0.05,0.1,0.16]):
            with self.assertRaises(landing.Rejected) as rejected:
                landing.read_request(slow,0.15)
        self.assertEqual(rejected.exception.status,408)
        self.assertEqual(len(deadlines),2)
        self.assertLess(deadlines[1],deadlines[0])

    def test_concurrency_is_bounded_and_recovers(self):
        entered = threading.Event()
        original = landing.Handler.handle

        def observed(handler):
            entered.set()
            return original(handler)

        with patch.object(landing.Handler, "handle", observed), running(config(max_connections=1)) as server:
            with connect(server) as first:
                first.sendall(b"G")
                self.assertTrue(entered.wait(1))
                overloaded = exchange(server, wire())
                self.assertTrue(overloaded.startswith(b"HTTP/1.1 503 "), overloaded)
                self.assertTrue(receive(first).startswith(b"HTTP/1.1 408 "))
            # Join the completed request thread through the semaphore, then
            # release it; the next request uses the same bounded worker path.
            self.assertTrue(server.slots.acquire(timeout=1))
            server.slots.release()
            self.assertTrue(exchange(server, wire()).startswith(b"HTTP/1.1 302 "))

    def test_unprivileged_service_and_no_auto_activation(self):
        unit = (ROOT / "tools/billing-landing/jupiter-billing-landing.service").read_text()
        for entry in ("DynamicUser=yes", "LoadCredential=config.json:/etc/jupiter-billing-landing/config.json",
                      "NoNewPrivileges=yes", "CapabilityBoundingSet=", "ProtectSystem=strict",
                      "TasksMax=40", "MemoryMax=64M", "RestrictAddressFamilies=AF_INET AF_INET6"):
            self.assertIn(entry, unit)
        self.assertNotIn("[Install]", unit)
        self.assertNotIn("ExecStartPre", unit)
        with patch.object(landing.os, "geteuid", return_value=0), \
                patch.object(landing.sys, "argv", ["listener.py"]), \
                contextlib.redirect_stderr(io.StringIO()), patch.object(landing, "Server") as server:
            self.assertEqual(landing.main(), 2)
            server.assert_not_called()


if __name__ == "__main__":
    unittest.main()
