"""Read sysName, sysObjectID and sysUpTime of one explicitly assigned LAN device."""
import hmac
import http.client
import ipaddress
import json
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


def decode(raw, request_id, community):
    message = Reader(raw)
    frame = Reader(message.take(48))
    message.end()
    if frame.take(2) != b"\x01" or not hmac.compare_digest(frame.take(4), community):
        raise ValueError("Response credentials mismatch")
    pdu = Reader(frame.take(162))
    frame.end()
    if number(pdu.take(2), 0x7fffffff) != request_id or pdu.take(2) != b"\x00" or pdu.take(2) != b"\x00":
        raise ValueError("Response mismatch")
    bindings = Reader(pdu.take(48))
    pdu.end()
    values = []
    for oid, tag in zip(SCALARS, (4, 6, 67)):
        item = Reader(bindings.take(48))
        if item.take(6) != oid:
            raise ValueError("Unexpected OID")
        values.append(item.take(tag))
        item.end()
    bindings.end()
    return values[0].decode("utf-8"), object_id(values[1]), number(values[2], 0xffffffff)


def observe(task, networks):
    address = ipaddress.IPv4Address(task["host"])
    if not any(address in ipaddress.ip_network(n) for n in networks):
        return {"result": "host_policy"}
    port = task["port"]
    community = task["community"].encode("utf-8")
    if type(port) is not int or not 1 <= port <= 65535 or not 1 <= len(community) <= 255:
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
        result = observe(task, config["private_networks"])
        post({"op": "ack", "device": task["device"], "lease": task["lease"], **result})
