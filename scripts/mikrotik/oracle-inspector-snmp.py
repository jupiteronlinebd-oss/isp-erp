"""Read sysName, sysObjectID and sysUpTime of one explicitly assigned LAN device."""
import hmac
import http.client
import ipaddress
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path
import secrets
import socket


SCALARS = tuple(bytes([43, 6, 1, 2, 1, 1, number, 0]) for number in (5, 2, 3))


def field(tag, value):
    n = len(value)
    size = n.to_bytes(max(1, (n.bit_length() + 7) // 8), "big")
    length = size if n < 128 else bytes([128 + len(size)]) + size
    return bytes([tag]) + length + value


class Reader:
    def __init__(self, value):
        self.value = value

    def take(self, tag):
        b = self.value
        if len(b) < 2 or b[0] != tag:
            raise ValueError("Invalid response field")
        n, offset = b[1], 2
        if n >= 128:
            width = n - 128
            if not 1 <= width <= 2 or len(b) < offset + width:
                raise ValueError("Invalid response length")
            n = int.from_bytes(b[offset:offset + width], "big")
            offset += width
        if n > len(b) - offset:
            raise ValueError("Truncated response")
        self.value = b[offset + n:]
        return b[offset:offset + n]

    def end(self):
        if self.value:
            raise ValueError("Unexpected response fields")


def number(value, maximum):
    if not 1 <= len(value) <= 5 or value[0] & 128:
        raise ValueError("Invalid unsigned integer")
    n = int.from_bytes(value, "big")
    if n > maximum:
        raise ValueError("Oversized unsigned integer")
    return n


def object_id(encoded):
    if not encoded or len(encoded) > 100:
        raise ValueError("Invalid object identifier")
    arcs, part = [], 0
    for byte in encoded:
        part = (part << 7) | (byte & 127)
        if part > 0xffffffff:
            raise ValueError("Invalid subidentifier")
        if byte < 128:
            arcs.append(part)
            part = 0
    if encoded[-1] >= 128:
        raise ValueError("Incomplete object identifier")
    first = min(arcs[0] // 40, 2)
    return ".".join(map(str, [first, arcs[0] - first * 40, *arcs[1:]]))


def packet(request_id, community):
    bindings = b"".join(field(48, field(6, oid) + field(5, b"")) for oid in SCALARS)
    integer = request_id.to_bytes(max(1, (request_id.bit_length() + 8) // 8), "big")
    header = field(2, integer) + field(2, b"\x00") * 2
    return field(48, field(2, b"\x01") + field(4, community) + field(160, header + field(48, bindings)))


class AgentError(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def decode(raw, request_id, community):
    message = Reader(raw)
    frame = Reader(message.take(48))
    message.end()
    if frame.take(2) != b"\x01" or not hmac.compare_digest(frame.take(4), community):
        raise ValueError("Response credentials mismatch")
    pdu = Reader(frame.take(162))
    frame.end()
    if number(pdu.take(2), 0x7fffffff) != request_id:
        raise ValueError("Response mismatch")
    status = number(pdu.take(2), 255)
    index = number(pdu.take(2), 255)
    if status:
        raise AgentError({2:"unknown_oid",6:"access_denied",16:"access_denied"}.get(status,"agent_error"))
    if index:
        raise ValueError("Invalid response index")
    bindings = Reader(pdu.take(48))
    pdu.end()
    values = []
    for oid, tag in zip(SCALARS, (4, 6, 67)):
        item = Reader(bindings.take(48))
        if item.take(6) != oid:
            raise ValueError("Unexpected OID")
        if item.value[:1] in (bytes([128]),bytes([129]),bytes([130])):
            raise AgentError("unknown_oid")
        values.append(item.take(tag))
        item.end()
    bindings.end()
    return values[0].decode("utf-8"), object_id(values[1]), number(values[2], 0xffffffff)


V3_ERRORS = (("unknown user", "unknown_user"), ("authentication", "authentication"),
             ("decryption", "privacy"), ("privacy protocol", "unsupported_protocol"),
             ("authentication protocol", "unsupported_protocol"), ("authorization", "access_denied"),
             ("timeout", "timeout"), ("no response", "timeout"))


def read_v3(task, address, port):
    # Use the distribution's USM implementation. Only fixed scalar GETs are allowed.
    user = task["usm"]
    if (user.get("authProtocol") not in ("SHA", "SHA-256", "SHA-384", "SHA-512", "MD5")
            or user.get("privProtocol") not in ("AES", "AES-256", "DES")
            or not re.fullmatch(r"[-\w.@]{1,255}", user.get("user", ""))):
        return {"result": "unsupported_protocol"}
    settings = {"defAuthPassphrase": user.get("auth"), "defPrivPassphrase": user.get("priv")}
    oids = ["." + object_id(oid) for oid in SCALARS]
    with tempfile.TemporaryDirectory(prefix="collector-usm-") as tmp:
        # Never pass secrets in argv, diagnostics, or the child's inherited environment.
        filename = Path(tmp) / "snmp.conf"
        with os.fdopen(os.open(filename, os.O_EXCL | os.O_CREAT | os.O_WRONLY, 0o600), "w", encoding="utf-8") as fh:
            for key, value in settings.items():
                if not isinstance(value,str) or not 8 <= len(value) <= 128 or any(ord(c)<32 or ord(c)==127 for c in value):
                    return {"result": "authentication"}
                escaped = value.replace(chr(92),chr(92)*2).replace('"',chr(92)+'"')
                fh.write(key + ' "' + escaped + '"\n')
        args = ["/usr/bin/snmpget", "-v3", "-l", "authPriv", "-u", user["user"], "-a", user["authProtocol"],
                "-x", user["privProtocol"], "-Onqet", "-r", "0", "-t", "2", "udp:" + str(address) + ":" + str(port), *oids]
        try:
            reply = subprocess.run(args, capture_output=True, timeout=6,
                                   env={"SNMPCONFPATH":tmp,"SNMP_PERSISTENT_DIR":tmp,"HOME":tmp,"MIBS":"","LC_ALL":"C"})
        except OSError:
            return {"result": "v3_unavailable"}
        except subprocess.TimeoutExpired:
            return {"result": "timeout"}
    if reply.returncode:
        diagnostic = reply.stderr[:4096].decode(errors="replace").lower()
        return {"result": next((code for pattern,code in reversed(V3_ERRORS) if pattern in diagnostic), "invalid_reply")}
    try:
        lines = reply.stdout.decode().strip().splitlines()
        if len(lines)!=3:
            raise ValueError()
        values = []
        for expected,line in zip(oids,lines):
            key,value = line.split(None,1)
            if key!=expected:
                raise ValueError()
            if value.startswith(("No Such","No more variables")):
                return {"result":"unknown_oid"}
            values.append(value.strip())
        name = json.loads(values[0]) if values[0].startswith('"') else values[0]
        ident,ticks = values[1].lstrip("."),int(values[2])
        if not 0 <= ticks <= 0xffffffff:
            raise ValueError()
    except (ValueError,UnicodeError):
        return {"result":"invalid_reply"}
    if name != task["sysName"] or ident != task["sysObject"]:
        return {"result":"identity_mismatch"}
    return {"result":"read","sysName":name,"sysObject":ident,"ticks":ticks}


def observe(task, networks, public_enabled=False):
    address = ipaddress.IPv4Address(task["host"])
    access = task.get("access", "private")
    if access == "dst_nat":
        if (not public_enabled or task.get("version") != "3" or not address.is_global
                or address.is_multicast or address.is_reserved or "community" in task):
            return {"result": "host_policy"}
    elif access != "private" or not any(address in ipaddress.ip_network(n) for n in networks):
        return {"result": "host_policy"}
    port = task["port"]
    if type(port) is not int or not 1 <= port <= 65535:
        return {"result":"host_policy"}
    if task.get("version") == "3":
        return read_v3(task,address,port)
    community = task["community"].encode("utf-8")
    if not 1 <= len(community) <= 255:
        return {"result": "host_policy"}
    rid = secrets.randbelow(0x7fffffff) + 1
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.settimeout(2)
            sock.connect((str(address), port))
            sock.send(packet(rid, community))
            raw = sock.recv(4097)
        if len(raw) > 4096:
            raise ValueError("Response too large")
        name, oid, ticks = decode(raw, rid, community)
    except TimeoutError:
        return {"result": "timeout"}
    except OSError:
        return {"result": "unreachable"}
    except AgentError as exc:
        return {"result":exc.code}
    except (UnicodeError, ValueError):
        return {"result": "invalid_reply"}
    if name != task["sysName"] or oid != task["sysObject"]:
        return {"result": "identity_mismatch"}
    return {"result": "read", "sysName": name, "sysObject": oid, "ticks": ticks}


def run(config, token, probe):
    url = probe.sync_endpoint(config["endpoint"])
    path = url.path + "?collector=oracle-router&inspector_snmp=1"

    def post(body):
        connection = http.client.HTTPSConnection(url.hostname, url.port or 443, timeout=8)
        try:
            connection.request("POST", path, body=json.dumps(body), headers={
                "Authorization": "Bearer " + token, "Content-Type": "application/json"})
            response = connection.getresponse()
            raw = response.read(8193)
            if response.status != 200 or len(raw) > 8192:
                raise ValueError("Oracle inspector request denied")
            return probe.strict_json(raw)
        finally:
            connection.close()

    for _ in range(8):
        task = post({"op": "poll"})["task"]
        if task is None:
            break
        # A private-only host can veto public transport. Each public task also
        # requires a new device-specific authPriv grant from this installation.
        public_enabled = config.get("allow_public_snmp_v3", config.get("allow_public_api_ssl", False)) is True
        result = observe(task, config["private_networks"], public_enabled)
        post({"op": "ack", "device": task["device"], "lease": task["lease"], **result})
