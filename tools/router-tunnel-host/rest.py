#!/usr/bin/env python3
"""Signed bounded HTTPS transport for the existing ERP REST operation writer.

The ERP remains the single source of identity, authorization, exact-session and
mutation semantics. This host gate mirrors its allowed resource/field/method
surface before forwarding one HTTPS request to the durable private address.
There are no redirects, socket retries, external targets or generic commands.
Basic auth and optional request JSON exist only in memory, never the host DB or
logs. Raw response bytes are bounded to 16 MiB and authenticated by a signed hash
and exact scope/status/type/length metadata in X-Jupiter-VPN-Response.

Transport APIs: https://docs.python.org/3.12/library/http.client.html
TLS/setns socket creation is shared with gateway.NamespaceDialer. The standard
HTTP parser is used over that already verified socket, without DNS/proxy fallback.
"""
from __future__ import annotations

import base64
from dataclasses import dataclass
import hashlib
import http.client
import ipaddress
import re
import select
import socket
import threading
import time
from urllib.parse import parse_qsl, unquote, urlsplit

from control import ControlError, MAX_BODY, SignedControlError, b64url, canonical, iso_time, load_json, text_value
from gateway import NamespaceDialer

PATH = "/v1/router-tunnels/rest"
MAX_RESPONSE = 16 * 1024 * 1024
# These are the existing JS adapter's read fields, not a second command writer.
# The offline contract check fails if its canonical source changes independently.
READ_FIELDS = {
    "/ip/neighbor": ("interface", "interface-name", "identity", "address", "address6", "mac-address", "platform", "board", "version", "discovered-by"),
    "/ppp/secret": (".id", "name", "profile", "disabled", "service", "comment", "caller-id"),
    "/ip/hotspot/user": (".id", "name", "profile", "disabled"),
    "/ppp/profile": ("name", "local-address", "remote-address", "rate-limit"),
    "/ip/pool": ("name", "ranges"),
    "/queue/simple": (".id", "name", "target", "max-limit", "rate", "disabled"),
    "/ppp/active": (".id", "name", "service", "uptime", "address", "caller-id", "session-id", "bytes-in", "bytes-out"),
    "/interface": (".id", "name", "type", "running", "disabled", "mtu", "actual-mtu", "mac-address", "rx-byte", "tx-byte", "last-link-up-time", "last-link-down-time"),
    "/system/resource": ("version", "board-name", "uptime", "cpu-load", "free-memory", "total-memory"),
    "/system/identity": ("name",),
    "/system/routerboard": ("serial-number", "routerboard", "model"),
    "/system/license": ("software-id", "system-id"),
    "/ip/cloud": ("public-address",),
    "/ip/address": ("address", "interface"),
    "/ip/route": ("dst-address", "gateway", "immediate-gw", "active"),
}


@dataclass(frozen=True, repr=False)
class RestRequest:
    path: str
    method: str
    authorization: str
    body: bytes | None


def host_valid(host) -> bool:
    if not text_value(host, 253) or re.search(r"[\s/\\?#@%]", host):
        return False
    if ":" in host:
        try:
            ipaddress.IPv6Address(host[1:-1] if host.startswith("[") and host.endswith("]") else host)
            return True
        except ValueError:
            return False
    if re.fullmatch(r"[0-9.]+", host):
        try:
            return str(ipaddress.IPv4Address(host)) == host
        except ValueError:
            return False
    value = host[:-1] if host.endswith(".") else host
    return all(re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", label) for label in value.split("."))


def validate_request(value: dict) -> RestRequest:
    def reject():
        raise ControlError("private_rest_operation_rejected")
    path, method, authorization, body = (value.get(key) for key in ("path", "method", "authorization", "body"))
    if (type(path) is not str or not 1 <= len(path) <= 2053 or not path.startswith("/rest/") or re.search(r"[^\x21-\x7e]", path) or
            "#" in path or "\\" in path or path.count("?") > 1 or re.search(r"%(?![0-9a-fA-F]{2})", path) or
            method not in ("GET", "POST", "PUT", "PATCH", "DELETE") or type(authorization) is not str or len(authorization) > 4096 or
            not re.fullmatch(r"Basic [A-Za-z0-9+/]+={0,2}", authorization) or body is not None and (type(body) is not str or len(body.encode("utf-8")) > 8192)):
        reject()
    try:
        auth = base64.b64decode(authorization[6:], validate=True)
        if base64.b64encode(auth).decode("ascii") != authorization[6:]:
            reject()
        credentials = auth.decode("utf-8", errors="strict")
        if ":" not in credentials or not text_value(credentials.split(":", 1)[0], 128) or re.search(r"[\x00-\x1f\x7f]", credentials):
            reject()
        url = urlsplit(path)
        if url.scheme or url.netloc or url.fragment:
            reject()
        base = url.path[5:]
        pairs = parse_qsl(url.query, keep_blank_values=True, strict_parsing=True, encoding="utf-8", errors="strict", max_num_fields=8)
        if len({key for key, _ in pairs}) != len(pairs):
            reject()
        query = dict(pairs)
        attributes = load_json(body.encode("utf-8")) if body is not None else {}
    except (ValueError, UnicodeError, ControlError):
        reject()
    if method == "GET":
        if body is not None or base not in READ_FIELDS or ".proplist" not in query:
            reject()
        fields = query[".proplist"].split(",")
        if not fields or len(set(fields)) != len(fields) or any(field not in READ_FIELDS[base] for field in fields):
            reject()
        for key, value in query.items():
            if key == ".proplist":
                continue
            if base == "/ip/route":
                if key != "dst-address" or value != "0.0.0.0/0":
                    reject()
            elif key not in ("name", "service", "interface", ".id", "session-id") or not text_value(value, 255):
                reject()
        if base == "/ip/route" and query.get("dst-address") != "0.0.0.0/0":
            reject()
        return RestRequest(path, method, authorization, None)
    if query or "?" in path or not all(type(item) is str and len(item) <= 512 and not re.search(r"[\x00-\x1f\x7f]", item) for item in attributes.values()):
        reject()
    if method == "POST" and base == "/ping":
        if set(attributes) != {"address", "count"} or not host_valid(attributes["address"]) or not re.fullmatch(r"[1-4]", attributes["count"]):
            reject()
    elif method == "POST" and base == "/interface/monitor-traffic":
        name = attributes.get("interface")
        if set(attributes) != {"interface", "once"} or attributes["once"] != "true" or not text_value(name, 128) or "," in name or name.lower() in ("all", "*"):
            reject()
    else:
        resource, _, record = base.rpartition("/")
        record = unquote(record, encoding="utf-8", errors="strict")
        exact_id = bool(re.fullmatch(r"\*[0-9a-fA-F]+", record))
        if exact_id and method == "DELETE" and resource in ("/ppp/secret", "/ip/hotspot/user", "/ppp/active") and not attributes:
            pass
        elif exact_id and method == "PATCH" and resource in ("/ppp/secret", "/ip/hotspot/user") and set(attributes) == {"disabled"} and attributes["disabled"] in ("true", "false"):
            pass
        elif (base == "/ppp/secret" and method == "PUT" and attributes.get("service") == "pppoe" and text_value(attributes.get("name"), 255) and
              text_value(attributes.get("password"), 512) and text_value(attributes.get("profile"), 128) and attributes.get("disabled") in ("true", "false") and
              set(attributes) <= {"name", "password", "service", "profile", "comment", "disabled"}):
            pass
        else:
            reject()
    return RestRequest(path, method, authorization, body.encode("utf-8") if body is not None else None)


class ScopedConnection(http.client.HTTPConnection):
    """Use exactly the already authenticated TLS socket; never reconnect/DNS."""
    def __init__(self, grant, opened):
        super().__init__(grant.server_name, grant.port, timeout=grant.timeout_ms / 1000)
        self.opened_socket = opened
        self.used = False

    def connect(self):
        if self.used:
            raise ControlError("stream_replayed")
        self.used = True
        self.sock = self.opened_socket


class RestRelay:
    def __init__(self, controller, gateway, *, dialer=None, maximum_response=MAX_RESPONSE):
        if type(maximum_response) is not int or not 1 <= maximum_response <= MAX_RESPONSE:
            raise ValueError("Invalid bounded response limit.")
        self.controller, self.gateway = controller, gateway
        self.dialer = dialer or NamespaceDialer()
        self.maximum_response = maximum_response

    def handle_http(self, handler):
        grant = destination = connection = response = watcher = deadline_timer = None
        finished = threading.Event()
        reason = []
        response_started = False
        try:
            lengths = handler.headers.get_all("Content-Length", [])
            if (handler.command != "POST" or handler.path != PATH or len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,5}", lengths[0]) or
                    not 0 < int(lengths[0]) <= MAX_BODY or handler.headers.get("Transfer-Encoding") is not None or handler.headers.get_content_type() != "application/json"):
                raise ControlError("invalid_request")
            raw = handler.rfile.read(int(lengths[0]))
            if len(raw) != int(lengths[0]):
                raise ControlError("invalid_request")
            grant = self.controller.grant_stream(raw, PATH, max_streams=self.gateway.max_streams, max_per_router=self.gateway.max_per_router)
            selected = validate_request(load_json(raw)["body"])
            deadline = time.monotonic() + grant.timeout_ms / 1000
            destination = self.dialer.open(grant)
            with self.gateway.lock:
                self.gateway.active[grant.lease_key] = (grant.peer_key, (handler.connection, destination))
            if time.monotonic() >= deadline:
                raise ControlError("private_connection_timeout")
            if not self.controller.stream_current(grant):
                raise ControlError("stream_generation_unavailable")

            def watch():
                # A hard wall-clock deadline also interrupts a response whose
                # headers/body arrive slowly enough to reset socket timeouts.
                poller = select.poll()
                poller.register(handler.connection, select.POLLHUP | select.POLLERR | getattr(select, "POLLRDHUP", 0))
                while not finished.wait(min(0.1, max(0, deadline - time.monotonic()))):
                    code = "private_connection_timeout" if time.monotonic() >= deadline else None
                    if code is None and not self.controller.stream_current(grant):
                        code = "stream_generation_unavailable"
                    if code is None and poller.poll(0):
                        code = "private_connection_failed"
                    if code is not None:
                        reason.append(code)
                        self.gateway._close(destination)
                        return

            watcher = threading.Thread(target=watch, daemon=True)
            def time_out():
                if not finished.is_set():
                    reason.append("private_connection_timeout")
                    self.gateway._close(destination)
            deadline_timer = threading.Timer(max(0.001, deadline - time.monotonic()), time_out)
            deadline_timer.daemon = True
            deadline_timer.start()
            watcher.start()
            destination.settimeout(max(0.001, deadline - time.monotonic()))
            connection = ScopedConnection(grant, destination)
            connection.request(selected.method, selected.path, body=selected.body,
                headers={"Authorization": selected.authorization, "Accept": "application/json", "Content-Type": "application/json",
                         "Accept-Encoding": "identity", "Connection": "close"})
            response = connection.getresponse()
            if not 200 <= response.status <= 599 or response.getheader("Content-Encoding", "identity").lower() not in ("", "identity"):
                raise ControlError("private_rest_invalid_response")
            lengths = response.headers.get_all("Content-Length", [])
            encodings = response.headers.get_all("Transfer-Encoding", [])
            if (len(lengths) > 1 or lengths and (not re.fullmatch(r"[0-9]+", lengths[0]) or int(lengths[0]) > self.maximum_response) or
                    len(encodings) > 1 or encodings and (encodings[0].lower() != "chunked" or lengths)):
                raise ControlError("private_rest_response_limit" if lengths and lengths[0].isdigit() and int(lengths[0]) > self.maximum_response else "private_rest_invalid_response")
            content_type = response.getheader("Content-Type") or "application/octet-stream"
            if not re.fullmatch(r"[\x20-\x7e]{1,200}", content_type):
                raise ControlError("private_rest_invalid_response")
            output = bytearray()
            while True:
                if time.monotonic() >= deadline or reason:
                    raise ControlError(reason[0] if reason else "private_connection_timeout")
                if not self.controller.stream_current(grant):
                    raise ControlError("stream_generation_unavailable")
                chunk = response.read1(min(65536, self.maximum_response - len(output) + 1))
                if not chunk:
                    break
                output.extend(chunk)
                if len(output) > self.maximum_response:
                    raise ControlError("private_rest_response_limit")
            finished.set()
            watcher.join(0.2)
            if reason or not self.controller.stream_current(grant):
                raise ControlError(reason[0] if reason else "stream_generation_unavailable")
            # read1() can report EOF without raising IncompleteRead. Never sign
            # a truncated but syntactically complete JSON document as a full
            # response. A 304's Content-Length may describe its cached variant.
            if (response.status not in (204, 205, 304) and lengths and len(output) != int(lengths[0]) or
                    response.status in (204, 205, 304) and output):
                raise ControlError("private_rest_invalid_response")
            body = bytes(output)
            metadata = {"schemaVersion": 1, **grant.scope, "transport": "direct_rest", "port": grant.port, "serverName": grant.server_name,
                        "status": response.status, "contentType": content_type, "bodySha256": hashlib.sha256(body).hexdigest(), "bodyLength": len(body),
                        "checkedAt": iso_time(self.controller.clock()), "code": "private_rest_response"}
            signed = self.controller._response(grant.request, grant.request_hash, response.status, metadata)
            handler.send_response(response.status)
            handler.send_header("Content-Type", content_type)
            if response.status not in (204, 205, 304):
                handler.send_header("Content-Length", str(len(body)))
            handler.send_header("Cache-Control", "no-store")
            handler.send_header("Connection", "close")
            handler.send_header("X-Jupiter-VPN-Response", b64url(canonical(signed)))
            handler.end_headers()
            response_started = True
            handler.wfile.write(body)
        except ControlError as error:
            if not response_started:
                self.gateway._error(handler, error, grant)
        except (TimeoutError, socket.timeout):
            if not response_started:
                self.gateway._error(handler, ControlError("private_connection_timeout"), grant)
        except Exception:
            if not response_started:
                self.gateway._error(handler, ControlError(reason[0] if reason else "private_connection_failed"), grant)
        finally:
            finished.set()
            if deadline_timer is not None:
                deadline_timer.cancel()
            if watcher is not None:
                watcher.join(0.2)
            if response is not None:
                response.close()
            if connection is not None:
                connection.close()
            if destination is not None:
                self.gateway._close(destination)
            if grant is not None:
                with self.gateway.lock:
                    self.gateway.active.pop(grant.lease_key, None)
                self.controller.finish_stream(grant)
            handler.close_connection = True


if __name__ == "__main__":
    raise SystemExit("Run the authenticated controller; no standalone REST target or writer exists.")
