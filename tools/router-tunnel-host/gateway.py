#!/usr/bin/env python3
"""Bounded, signed WebSocket transport for the existing ERP RouterOS API writer.

The gateway never parses or creates RouterOS commands, retries a socket, chooses
an arbitrary target, logs payloads, or advertises router identity/authentication.
The encrypted controller resolves the exact current generation's private address.
Linux setns is used only while creating its AF_INET socket; the calling thread's
original namespace is restored before connect/TLS/I/O. API-SSL uses normal CA
and hostname verification; plain API remains an explicit supported transport.

Protocol engine: wsproto >=1.2,<2 (Ubuntu python3-wsproto). Public APIs used:
https://python-hyper.org/projects/wsproto/en/1.2.0/api.html
https://python-hyper.org/projects/wsproto/en/1.2.0/basic-usage.html
No WebSocket frame parsing or framing is reimplemented here. The HTTP server
has already parsed the upgrade; wsproto performs/validates its handshake.

GET /v1/router-tunnels/connect carries base64url(canonical signed request) in
X-Jupiter-VPN-Request. HTTP101 carries base64url(canonical signed response) in
X-Jupiter-VPN-Response. Authenticated non101 errors carry the signed envelope in
both that response header and JSON body. Nonce replay never yields another
socket. A stream_open receipt proves only this bounded socket was established;
the existing ERP native adapter still verifies RouterOS identity and credentials.
"""
from __future__ import annotations

import base64
import ipaddress
import os
from pathlib import Path
import re
import select
import socket
import ssl
import stat
import threading
import time

from control import (ControlError, SignedControlError, StreamGrant, b64url,
                     canonical, iso_time, _safe_file)

MAX_HEADER = 8192
MAX_DURATION = 300.0
MAX_BYTES = 32 * 1024 * 1024
CHUNK = 16 * 1024
PATH = "/v1/router-tunnels/connect"


def decode_header(value: str) -> bytes:
    if type(value) is not str or not 1 <= len(value) <= MAX_HEADER or not re.fullmatch(r"[A-Za-z0-9_-]+", value):
        raise ControlError("invalid_request")
    try:
        result = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except ValueError:
        raise ControlError("invalid_request") from None
    if b64url(result) != value:
        raise ControlError("invalid_request")
    return result


def namespace_socket(namespace: str) -> socket.socket:
    """Create one socket in a named installed namespace without subprocesses.

    setns changes only this dedicated HTTP request thread. A restoration failure
    closes the socket and aborts that thread's request; it never continues I/O.
    """
    if (type(namespace) is not str or not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,30}", namespace) or
            not hasattr(os, "setns") or not hasattr(os, "CLONE_NEWNET")):
        raise ControlError("namespace_switch_unavailable")
    original = target = None
    opened = None
    switched = False
    try:
        directory = Path("/run/netns")
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
            raise ControlError("namespace_switch_unavailable")
        original = os.open("/proc/thread-self/ns/net", os.O_RDONLY | os.O_CLOEXEC)
        target = os.open(directory / namespace, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        target_info = os.fstat(target)
        if target_info.st_uid != 0 or target_info.st_mode & 0o022:
            raise ControlError("namespace_switch_unavailable")
        os.setns(target, os.CLONE_NEWNET)
        switched = True
        opened = socket.socket(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP)
    except ControlError:
        raise
    except OSError:
        raise ControlError("namespace_switch_unavailable") from None
    finally:
        try:
            if switched:
                try:
                    os.setns(original, os.CLONE_NEWNET)
                except OSError:
                    if opened is not None:
                        opened.close()
                    raise ControlError("namespace_restore_failed") from None
        finally:
            for descriptor in (target, original):
                if descriptor is not None:
                    os.close(descriptor)
    if opened is None:
        raise ControlError("namespace_switch_unavailable")
    return opened


class NamespaceDialer:
    def __init__(self, socket_factory=namespace_socket, certificate_reader=None):
        # Dependency injection is for isolated tests. No request/config field can
        # select a callable, executable, module or destination resolver.
        self.socket_factory = socket_factory
        self.certificate_reader = certificate_reader or (lambda path: _safe_file(Path(path), private=False, owner=0, limit=1024 * 1024))

    def open(self, grant: StreamGrant) -> socket.socket:
        opened = None
        deadline = time.monotonic() + grant.timeout_ms / 1000
        try:
            address = ipaddress.IPv4Address(grant.scope["address"])
            if str(address) != grant.scope["address"] or address not in ipaddress.IPv4Network(grant.assignment["pool"]["cidr"], strict=True):
                raise ControlError("stream_generation_unavailable")
            opened = self.socket_factory(grant.assignment["namespace"])
            opened.settimeout(max(0.01, deadline - time.monotonic()))
            # The socket remains in its creation namespace after setns restores
            # this thread. Use its installed private gateway as the source so a
            # veth/uplink address cannot escape the router's management routes.
            opened.bind((grant.assignment["pool"]["gateway"], 0))
            opened.connect((str(address), grant.port))
            if grant.transport in ("api_ssl", "direct_rest"):
                # PROTOCOL_TLS_CLIENT enables certificate/hostname verification;
                # load the ordinary system roots without honoring SSLKEYLOGFILE.
                context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
                context.load_default_certs(ssl.Purpose.SERVER_AUTH)
                if grant.transport == "direct_rest":
                    context.set_alpn_protocols(["http/1.1"])
                additional_ca = grant.assignment.get("management", {}).get("caCertificateFile")
                if additional_ca is not None:
                    context.load_verify_locations(cadata=self.certificate_reader(additional_ca).decode("ascii"))
                # No insecure/verify=False branch; serverName never controls the
                # IP being connected or triggers a separate DNS connection.
                opened.settimeout(max(0.01, deadline - time.monotonic()))
                opened = context.wrap_socket(opened, server_hostname=grant.server_name)
            return opened
        except ssl.SSLCertVerificationError:
            raise ControlError("private_tls_validation_failed") from None
        except (socket.timeout, TimeoutError):
            raise ControlError("private_connection_timeout") from None
        except ConnectionRefusedError:
            raise ControlError("private_connection_refused") from None
        except ControlError:
            raise
        except (OSError, ValueError, UnicodeError, KeyError):
            raise ControlError("private_connection_failed") from None
        finally:
            # The return path alone transfers ownership to the relay. Detect
            # active exceptions without including their text in any output.
            if __import__("sys").exc_info()[0] is not None and opened is not None:
                opened.close()


def _protocol():
    try:
        import wsproto
        from wsproto.connection import ConnectionState
        from wsproto.events import AcceptConnection, BytesMessage, CloseConnection, Ping, Request, TextMessage
        from wsproto.utilities import LocalProtocolError, RemoteProtocolError
        version = tuple(int(v) for v in wsproto.__version__.split(".")[:2])
        if version[0] != 1 or version[1] < 2:
            raise ImportError()
        return (wsproto, ConnectionState, AcceptConnection, BytesMessage, CloseConnection, Ping, Request, TextMessage,
                LocalProtocolError, RemoteProtocolError)
    except (ImportError, AttributeError, ValueError, IndexError):
        raise ControlError("websocket_unavailable") from None


class Gateway:
    def __init__(self, controller, *, dialer=None, max_streams=8, max_per_router=2, duration=MAX_DURATION, byte_limit=MAX_BYTES):
        if (type(max_streams) is not int or not 1 <= max_streams <= 8 or type(max_per_router) is not int or not 1 <= max_per_router <= 2 or
                not 0 < duration <= MAX_DURATION or type(byte_limit) is not int or not 1 <= byte_limit <= MAX_BYTES):
            raise ValueError("Invalid bounded gateway limits.")
        self.controller = controller
        self.dialer = dialer or NamespaceDialer()
        self.max_streams, self.max_per_router = max_streams, max_per_router
        self.duration, self.byte_limit = duration, byte_limit
        self.active = {}
        self.lock = threading.Lock()
        self.controller.on_retire = self.revoke

    @staticmethod
    def _close(connection):
        try:
            connection.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        connection.close()

    def revoke(self, peer_key: str):
        with self.lock:
            sockets = [pair for key, (peer, pair) in self.active.items() if peer == peer_key]
        for pair in sockets:
            for connection in pair:
                self._close(connection)

    def _error(self, handler, error: ControlError, grant: StreamGrant | None = None):
        if isinstance(error, SignedControlError):
            response = error.response
        elif grant is not None:
            response = self.controller._response(grant.request, grant.request_hash, error.status,
                {"schemaVersion": 1, "ok": False, "code": error.code, "message": str(error)})
        else:
            handler._send(error.status, {"schemaVersion": 1, "ok": False, "code": error.code, "message": str(error)})
            return
        encoded = canonical(response)
        handler.send_response(response["status"])
        handler.send_header("Content-Type", "application/json")
        handler.send_header("Content-Length", str(len(encoded)))
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Connection", "close")
        handler.send_header("X-Jupiter-VPN-Response", b64url(encoded))
        handler.end_headers()
        handler.wfile.write(encoded)
        handler.close_connection = True

    def handle_http(self, handler):
        grant = None
        destination = None
        upgraded = False
        try:
            request_headers = handler.headers.get_all("X-Jupiter-VPN-Request", [])
            lengths = handler.headers.get_all("Content-Length", [])
            if (handler.command != "GET" or handler.path != PATH or len(request_headers) != 1 or
                    len(lengths) > 1 or lengths and lengths != ["0"] or handler.headers.get("Transfer-Encoding") is not None or
                    any(len(handler.headers.get_all(key, [])) != 1 for key in ("Host", "Sec-WebSocket-Key", "Sec-WebSocket-Version"))):
                raise ControlError("invalid_request")
            raw = decode_header(request_headers[0])
            # Authenticate before any native socket or capability dispatch. The
            # grant consumes the nonce even if handshake/dial subsequently fails.
            grant = self.controller.grant_stream(raw, handler.path, max_streams=self.max_streams, max_per_router=self.max_per_router)
            wsproto, _, AcceptConnection, _, _, _, Request, _, _, _ = _protocol()
            protocol = wsproto.WSConnection(wsproto.ConnectionType.SERVER)
            headers = [(key.encode("ascii"), value.encode("latin1")) for key, value in handler.headers.raw_items()]
            protocol.initiate_upgrade_connection(headers, PATH)
            events = list(protocol.events())
            if len(events) != 1 or not isinstance(events[0], Request):
                raise ControlError("invalid_request")
            destination = self.dialer.open(grant)
            with self.lock:
                self.active[grant.lease_key] = (grant.peer_key, (handler.connection, destination))
            if not self.controller.stream_current(grant):
                raise ControlError("stream_generation_unavailable")
            body = {"schemaVersion": 1, **grant.scope, "transport": grant.transport, "port": grant.port,
                    "serverName": grant.server_name, "state": "stream_open", "checkedAt": iso_time(self.controller.clock()),
                    "code": "private_stream_open", "maxDurationMs": int(self.duration * 1000), "maxBytes": self.byte_limit}
            response = self.controller._response(grant.request, grant.request_hash, 101, body)
            accepted = protocol.send(AcceptConnection(extra_headers=[(b"X-Jupiter-VPN-Response", b64url(canonical(response)).encode("ascii")),
                                                                     (b"Cache-Control", b"no-store")]))
            handler.connection.sendall(accepted)
            upgraded = True
            handler.close_connection = True
            self.relay(protocol, handler.connection, destination, grant, reader=handler.rfile)
        except ControlError as error:
            if not upgraded:
                self._error(handler, error, grant)
        except Exception:
            if not upgraded:
                self._error(handler, ControlError("private_connection_failed"), grant)
        finally:
            if grant is not None:
                with self.lock:
                    self.active.pop(grant.lease_key, None)
                self.controller.finish_stream(grant)
            if destination is not None:
                self._close(destination)
            handler.close_connection = True

    def relay(self, protocol, websocket, destination, grant, *, reader=None):
        _, ConnectionState, _, BytesMessage, CloseConnection, Ping, _, TextMessage, LocalError, RemoteError = _protocol()
        deadline = min(time.monotonic() + self.duration, time.monotonic() + max(0, grant.expires_at - self.controller.clock()))
        consumed = 0

        def send(connection, data):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError()
            connection.settimeout(min(2.0, remaining))
            connection.sendall(data)

        def close(code, reason):
            if protocol.state == ConnectionState.OPEN:
                send(websocket, protocol.send(CloseConnection(code=code, reason=reason)))

        try:
            while time.monotonic() < deadline:
                if not self.controller.stream_current(grant):
                    close(1008, "Tunnel generation is no longer current.")
                    return
                # RFC6455 clients wait for HTTP101 before sending frames. read1
                # consumes each available chunk without accumulating a message.
                readable, _, _ = select.select([websocket, destination], [], [], min(0.25, max(0, deadline - time.monotonic())))
                if isinstance(destination, ssl.SSLSocket) and destination.pending() and destination not in readable:
                    readable.append(destination)
                if isinstance(websocket, ssl.SSLSocket) and websocket.pending() and websocket not in readable:
                    readable.append(websocket)
                for connection in readable:
                    connection.settimeout(min(2.0, max(0.001, deadline - time.monotonic())))
                    data = reader.read1(CHUNK) if connection is websocket and reader is not None else connection.recv(CHUNK)
                    consumed += len(data)
                    if consumed > self.byte_limit:
                        close(1009, "Private stream byte limit reached.")
                        return
                    if connection is destination:
                        if not data:
                            close(1000, "Private API stream closed.")
                            return
                        send(websocket, protocol.send(BytesMessage(data=data)))
                        continue
                    protocol.receive_data(data or None)
                    for event in protocol.events():
                        if isinstance(event, BytesMessage):
                            if event.data:
                                send(destination, event.data)
                        elif isinstance(event, Ping):
                            send(websocket, protocol.send(event.response()))
                        elif isinstance(event, TextMessage):
                            close(1003, "Only binary API bytes are accepted.")
                            return
                        elif isinstance(event, CloseConnection):
                            if protocol.state == ConnectionState.REMOTE_CLOSING:
                                send(websocket, protocol.send(event.response()))
                            return
                    if not data:
                        return
            close(1000, "Private stream duration limit reached.")
        except (OSError, ValueError, TimeoutError, LocalError, RemoteError):
            try:
                close(1011, "Private stream ended without a retry.")
            except (OSError, ValueError, TimeoutError, LocalError, RemoteError):
                pass


if __name__ == "__main__":
    raise SystemExit("Run the authenticated controller; no standalone target or command relay exists.")
