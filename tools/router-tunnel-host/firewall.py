#!/usr/bin/python3
"""Owned IPv4 filter barrier for the separate router-tunnel host.

This module never edits Docker chains, changes an existing policy, flushes a
table/chain, or restores a saved host ruleset. It adds narrowly scoped regular
chains through the host's existing iptables-nft frontend. An exclusive -N and a
single --noflush COMMIT must first pass a real, opt-in, unnamed-network-namespace
probe on this boot and these executable bytes. Offline tests are not that probe.

Integration API (root deployment configuration only):
    scope = scope_from_config(config)
    manager = FirewallManager()
    plan = manager.plan(scope)             # read-only; plan.to_dict() is reviewable
    manager.probe(execute=True)            # explicit isolated prerequisite
    receipt = manager.apply(plan)         # durable intent before one transaction
    manager.verify(scope.digest)          # native readiness barrier
    manager.cleanup(scope.digest)         # exact owned entries only
    manager.reconcile(scope.digest)       # observe an interrupted operation

The installer owns service ordering and requires this barrier before starting
its controller. It must order after the observed firewall loaders and Docker,
without starting/restarting them. A reboot requires a fresh probe and plan;
unknown or changed host policy is never automatically overwritten. A verified
filter receipt proves local rules, not public ingress or a VPN handshake.
"""
from __future__ import annotations

import argparse
import contextlib
from dataclasses import asdict, dataclass
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import platform
import re
import secrets
import selectors
import shlex
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
from typing import Any


STATE_ROOT = Path("/var/lib/jupiter-router-tunnel-firewall")
MAX_OUTPUT = 1024 * 1024
MAX_INPUT = 128 * 1024
MAX_RULES = 4096
MAX_TENANTS = 16
TOOLS = frozenset({"iptables-save", "iptables-restore", "nft", "unshare", "python3", "ip"})
HEX = re.compile(r"[0-9a-f]{64}\Z")
OWNER = re.compile(r"[0-9a-f]{32}\Z")
INTERFACE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,14}\Z")
NAMESPACE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,30}\Z")
PROBE_TESTS = ("exclusive_chain_creation", "noflush_preserves_baseline", "collision_rolls_back_transaction", "exact_cleanup")


class FirewallError(Exception):
    """Only a fixed code and conservative certainty leave the host boundary."""

    def __init__(self, code: str, certainty: str = "rejected"):
        super().__init__(code)
        self.code, self.certainty = code, certainty


def fail(code: str, certainty: str = "rejected"):
    raise FirewallError(code, certainty)


def canonical(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode()


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value)).hexdigest()


def _keys(value: Any, expected: set[str]):
    if not isinstance(value, dict) or set(value) != expected:
        fail("firewall_record_invalid")


def _bounded_json(data: bytes | str, limit: int = MAX_OUTPUT):
    if len(data) > limit:
        fail("firewall_readback_invalid")

    def unique(items):
        result = {}
        for key, value in items:
            if key in result:
                fail("firewall_readback_invalid")
            result[key] = value
        return result

    try:
        value = json.loads(data, object_pairs_hook=unique, parse_constant=lambda _: fail("firewall_readback_invalid"))
    except (ValueError, RecursionError, UnicodeError):
        fail("firewall_readback_invalid")
    count = 0

    def walk(item, depth=0):
        nonlocal count
        count += 1
        if depth > 24 or count > 100000 or isinstance(item, (list, dict)) and len(item) > MAX_RULES:
            fail("firewall_readback_invalid")
        if isinstance(item, dict):
            for key, child in item.items():
                if not isinstance(key, str) or len(key) > 256:
                    fail("firewall_readback_invalid")
                walk(child, depth + 1)
        elif isinstance(item, list):
            for child in item:
                walk(child, depth + 1)
        elif isinstance(item, str) and (len(item) > 4096 or "\x00" in item):
            fail("firewall_readback_invalid")
    walk(value)
    return value


def _ipv4(value: Any) -> str:
    try:
        address = ipaddress.IPv4Address(value)
    except (ipaddress.AddressValueError, TypeError):
        fail("firewall_scope_invalid")
    if not isinstance(value, str) or str(address) != value or address.is_unspecified or address.is_multicast or address.is_loopback:
        fail("firewall_scope_invalid")
    return value


def _port(value: Any) -> int:
    if type(value) is not int or not 1 <= value <= 65535:
        fail("firewall_scope_invalid")
    return value


def _name(value: Any, pattern=INTERFACE) -> str:
    if not isinstance(value, str) or not pattern.fullmatch(value):
        fail("firewall_scope_invalid")
    return value


@dataclass(frozen=True)
class ControllerScope:
    uplink: str
    address: str
    port: int


@dataclass(frozen=True)
class TunnelScope:
    tenant_id: str
    namespace: str
    uplink: str
    host_interface: str
    listen_address: str
    peer_address: str
    bindings: tuple[tuple[str, int], ...]


@dataclass(frozen=True)
class FirewallScope:
    host_id: str
    controllers: tuple[ControllerScope, ...]
    tunnels: tuple[TunnelScope, ...]

    def validate(self):
        if not isinstance(self.host_id, str) or not 1 <= len(self.host_id) <= 128 or any(ord(c) < 32 for c in self.host_id):
            fail("firewall_scope_invalid")
        if not isinstance(self.tunnels, tuple) or not isinstance(self.controllers, tuple) or not 1 <= len(self.tunnels) <= MAX_TENANTS or len(self.controllers) > MAX_TENANTS:
            fail("firewall_scope_invalid")
        names, tenants, interfaces, peers, listeners, controllers = set(), set(), set(), set(), set(), set()
        for tunnel in self.tunnels:
            if not isinstance(tunnel, TunnelScope) or not isinstance(tunnel.tenant_id, str) or not 1 <= len(tunnel.tenant_id) <= 128 or any(ord(c) < 32 for c in tunnel.tenant_id):
                fail("firewall_scope_invalid")
            _name(tunnel.namespace, NAMESPACE)
            _name(tunnel.uplink); _name(tunnel.host_interface)
            _ipv4(tunnel.listen_address); _ipv4(tunnel.peer_address)
            if tunnel.namespace in names or tunnel.tenant_id in tenants or tunnel.host_interface in interfaces or tunnel.peer_address in peers or tunnel.uplink == tunnel.host_interface or tunnel.peer_address == tunnel.listen_address:
                fail("firewall_scope_invalid")
            names.add(tunnel.namespace); tenants.add(tunnel.tenant_id)
            interfaces.add(tunnel.host_interface); peers.add(tunnel.peer_address)
            if not isinstance(tunnel.bindings, tuple) or not 1 <= len(tunnel.bindings) <= 5 or any(not isinstance(row, tuple) or len(row) != 2 or not isinstance(row[0], str) or type(row[1]) is not int for row in tunnel.bindings) or len(set(tunnel.bindings)) != len(tunnel.bindings):
                fail("firewall_scope_invalid")
            for transport, port in tunnel.bindings:
                if transport not in ("tcp", "udp"):
                    fail("firewall_scope_invalid")
                _port(port)
                binding = (tunnel.uplink, tunnel.listen_address, transport, port)
                if binding in listeners or transport == "udp" and port == 1701:
                    fail("firewall_scope_collision")
                listeners.add(binding)
        if interfaces & {t.uplink for t in self.tunnels}:
            fail("firewall_scope_collision")
        for controller in self.controllers:
            if not isinstance(controller, ControllerScope):
                fail("firewall_scope_invalid")
            _name(controller.uplink); _ipv4(controller.address); _port(controller.port)
            binding = (controller.uplink, controller.address, "tcp", controller.port)
            if binding in listeners or binding in controllers or controller.address in peers:
                fail("firewall_scope_collision")
            controllers.add(binding)
        return self

    def to_dict(self):
        self.validate()
        return json.loads(canonical(asdict(self)))

    @property
    def digest(self):
        return digest(self.to_dict())

    @classmethod
    def from_dict(cls, value):
        _keys(value, {"host_id", "controllers", "tunnels"})
        if not isinstance(value["controllers"], list) or not isinstance(value["tunnels"], list):
            fail("firewall_record_invalid")
        controllers, tunnels = [], []
        for item in value["controllers"]:
            _keys(item, {"uplink", "address", "port"})
            controllers.append(ControllerScope(**item))
        for item in value["tunnels"]:
            _keys(item, {"tenant_id", "namespace", "uplink", "host_interface", "listen_address", "peer_address", "bindings"})
            if not isinstance(item["bindings"], list) or any(not isinstance(row, list) or len(row) != 2 for row in item["bindings"]):
                fail("firewall_record_invalid")
            tunnels.append(TunnelScope(**{**item, "bindings": tuple(tuple(row) for row in item["bindings"])}))
        return cls(value["host_id"], tuple(controllers), tuple(tunnels)).validate()


def scope_from_config(config: dict) -> FirewallScope:
    """Only deployment-owned assignments are accepted, never request payloads."""
    try:
        assignments = config["assignments"]
        if not isinstance(assignments, dict) or not assignments:
            fail("firewall_scope_invalid")
        tunnels, controller_mappings = [], set()
        listen = ipaddress.IPv4Address(config.get("listenAddress", "127.0.0.1"))
        control_port = _port(config.get("listenPort", 8443))
        if config.get("localHttp") is True and not listen.is_loopback:
            fail("firewall_scope_invalid")
        for tenant, assignment in sorted(assignments.items()):
            network = assignment["network"]
            if assignment.get("tenantId") != tenant:
                fail("firewall_scope_invalid")
            bindings = []
            for protocol, settings in sorted(assignment["protocols"].items()):
                if protocol == "l2tp":
                    if settings.get("port") != 1701:
                        fail("firewall_scope_invalid")
                    bindings.extend((("udp", 500), ("udp", 4500)))
                elif protocol in ("wireguard", "sstp", "openvpn"):
                    bindings.append(("udp" if protocol == "wireguard" else "tcp", _port(settings["port"])))
                else:
                    fail("firewall_scope_invalid")
            peer = str(ipaddress.IPv4Interface(network["namespaceAddress"]).ip)
            tunnels.append(TunnelScope(tenant, assignment["namespace"], network["uplinkInterface"], network["hostInterface"], network["listenAddress"], peer, tuple(sorted(bindings))))
            if not listen.is_loopback and (listen.is_unspecified or str(listen) == network["listenAddress"]):
                controller_mappings.add((network["uplinkInterface"], network["listenAddress"], control_port))
        if not listen.is_loopback and not controller_mappings:
            fail("firewall_scope_invalid")
        return FirewallScope(config["hostId"], tuple(ControllerScope(*row) for row in sorted(controller_mappings)), tuple(tunnels)).validate()
    except (KeyError, TypeError, ValueError):
        fail("firewall_scope_invalid")


def _counterless(value):
    if isinstance(value, list):
        return [_counterless(child) for child in value]
    if isinstance(value, dict):
        return {key: (None if key == "counter" else _counterless(child)) for key, child in value.items() if key not in {"index"}}
    return value


@dataclass(frozen=True)
class Snapshot:
    policies: dict[str, str]
    rules: dict[str, tuple[tuple[str, ...], ...]]
    table_handle: int
    chain_handles: dict[str, int]
    rule_handles: dict[str, tuple[int, ...]]
    rule_hashes: dict[str, tuple[str, ...]]

    def view(self, *, exclude_chains=(), exclude_rules=(), identities=False):
        excluded = set(exclude_chains)
        removed = set(exclude_rules)
        rules, handles = {}, {}
        for chain, rows in self.rules.items():
            if chain in excluded:
                continue
            keep = [i for i in range(len(rows)) if (chain, self.rule_handles[chain][i]) not in removed]
            rules[chain] = [rows[i] for i in keep]
            if identities:
                handles[chain] = {"chain": self.chain_handles[chain], "rules": [(self.rule_handles[chain][i], self.rule_hashes[chain][i]) for i in keep]}
        value = {"policies": {name: policy for name, policy in self.policies.items() if name not in excluded}, "rules": rules}
        if identities:
            value.update(table=self.table_handle, handles=handles)
        return value

    def anchor(self, chain: str):
        rows = self.rules.get(chain, ())
        if self.policies.get(chain) not in ("ACCEPT", "DROP") or not rows:
            fail("firewall_anchor_unverified")
        terminal = list(rows[-1])
        if "--comment" in terminal:
            index = terminal.index("--comment")
            if index < 2 or terminal[index - 2:index] != ["-m", "comment"]:
                fail("firewall_anchor_unverified")
            del terminal[index - 2:index + 2]
        if terminal not in (["-j", "REJECT"], ["-j", "REJECT", "--reject-with", "icmp-host-prohibited"],
                            ["-j", "REJECT", "--reject-with", "icmp-port-unreachable"], ["-j", "REJECT", "--reject-with", "icmp-admin-prohibited"]):
            fail("firewall_anchor_unverified")
        return {"chainHandle": self.chain_handles[chain], "ruleHandle": self.rule_handles[chain][-1], "index": len(rows), "ruleSha256": digest(rows[-1])}


def parse_snapshot(saved: str, nft_data: bytes | str) -> Snapshot:
    if not isinstance(saved, str) or len(saved.encode()) > MAX_OUTPUT:
        fail("firewall_readback_invalid")
    policies, rules, active, committed = {}, {}, False, False
    for line in saved.splitlines():
        if not line or line.startswith("#"):
            continue
        if line == "*filter" and not active and not committed:
            active = True
            continue
        if line == "COMMIT" and active:
            active, committed = False, True
            continue
        if not active or len(line) > 8192:
            fail("firewall_readback_invalid")
        declaration = re.fullmatch(r":([^\s:]{1,64}) (ACCEPT|DROP|-) \[[0-9]+:[0-9]+\]", line)
        if declaration:
            name, policy = declaration.group(1, 2)
            if name in policies:
                fail("firewall_readback_invalid")
            policies[name], rules[name] = policy, []
            continue
        try:
            fields = shlex.split(line)
        except ValueError:
            fail("firewall_readback_invalid")
        if len(fields) < 4 or fields[0] != "-A" or fields[1] not in rules or len(fields) > 128 or any(len(word) > 1024 or any(ord(c) < 32 for c in word) for word in fields):
            fail("firewall_readback_invalid")
        rules[fields[1]].append(tuple(fields[2:]))
    if active or not committed or len(policies) > 256 or sum(map(len, rules.values())) > MAX_RULES:
        fail("firewall_readback_invalid")
    raw = _bounded_json(nft_data)
    _keys(raw, {"nftables"})
    if not isinstance(raw["nftables"], list):
        fail("firewall_readback_invalid")
    table_handle, chains, handles, hashes = None, {}, {name: [] for name in policies}, {name: [] for name in policies}
    used_handles = set()
    for wrapper in raw["nftables"]:
        if not isinstance(wrapper, dict) or len(wrapper) != 1:
            fail("firewall_readback_invalid")
        kind, item = next(iter(wrapper.items()))
        if kind == "metainfo":
            continue
        if kind not in ("table", "chain", "rule") or not isinstance(item, dict) or item.get("family") != "ip" or item.get("name" if kind == "table" else "table") != "filter":
            fail("firewall_readback_invalid")
        handle = item.get("handle")
        if type(handle) is not int or not 0 < handle < 2 ** 64:
            fail("firewall_readback_invalid")
        if kind == "table":
            if table_handle is not None:
                fail("firewall_readback_invalid")
            table_handle = handle
            continue
        if handle in used_handles:
            fail("firewall_readback_invalid")
        used_handles.add(handle)
        if kind == "chain":
            name = item.get("name")
            if name not in policies or name in chains:
                fail("firewall_readback_invalid")
            if policies[name] != "-" and (item.get("type") != "filter" or item.get("hook") != name.lower() or item.get("prio") != 0 or item.get("policy") != policies[name].lower()):
                fail("firewall_readback_invalid")
            if policies[name] == "-" and any(key in item for key in ("hook", "policy", "type", "prio")):
                fail("firewall_readback_invalid")
            chains[name] = handle
        else:
            name = item.get("chain")
            if name not in policies or not isinstance(item.get("expr"), list):
                fail("firewall_readback_invalid")
            handles[name].append(handle)
            hashes[name].append(digest(_counterless({key: value for key, value in item.items() if key != "handle"})))
    if table_handle is None or set(chains) != set(policies) or any(len(rules[name]) != len(handles[name]) for name in policies):
        fail("firewall_readback_invalid")
    return Snapshot(policies, {name: tuple(rows) for name, rows in rules.items()}, table_handle, chains,
                    {name: tuple(rows) for name, rows in handles.items()}, {name: tuple(rows) for name, rows in hashes.items()})


def _owned_normal_form(tokens):
    """iptables-save may reorder modules, CIDRs and conntrack state names."""
    values, modules, index = {}, [], 0
    fields = {"-s", "-d", "-i", "-o", "-p", "--sport", "--dport", "--ctstate", "--ctdir", "--ctorigdst", "--ctorigdstport", "--comment", "-j"}
    while index < len(tokens):
        option = tokens[index]
        if index + 1 >= len(tokens):
            fail("firewall_owned_rules_changed")
        value = tokens[index + 1]
        if option == "-m":
            if value not in ("tcp", "udp", "conntrack", "comment") or value in modules:
                fail("firewall_owned_rules_changed")
            modules.append(value)
        elif option in fields and option not in values:
            if option in ("-s", "-d", "--ctorigdst"):
                try:
                    value = str(ipaddress.IPv4Network(value, strict=False))
                except ValueError:
                    fail("firewall_owned_rules_changed")
            elif option == "--ctstate":
                value = ",".join(sorted(value.split(",")))
            values[option] = value
        else:
            fail("firewall_owned_rules_changed")
        index += 2
    return {"fields": values, "modules": sorted(modules)}


@dataclass(frozen=True)
class OwnedRule:
    chain: str
    arguments: tuple[str, ...]


def _rules(scope: FirewallScope, owner: str):
    scope.validate()
    if not isinstance(owner, str) or not OWNER.fullmatch(owner):
        fail("firewall_record_invalid")
    chains, rules, jumps = [], [], {"INPUT": [], "FORWARD": []}
    serial = 0

    def rule(chain, arguments, *, parent=False):
        nonlocal serial
        serial += 1
        # The marker is generated locally. It contains no tenant or credential.
        tokens = tuple(arguments[:-2]) + ("-m", "comment", "--comment", f"jrt-v1:{owner}:{serial}") + tuple(arguments[-2:])
        item = OwnedRule(chain, tokens)
        (jumps[chain] if parent else rules).append(item)

    if scope.controllers:
        chain = "JRTI" + owner[:16]
        chains.append(chain)
        for controller in scope.controllers:
            args = ["-d", controller.address + "/32", "-i", controller.uplink, "-p", "tcp", "-m", "tcp", "--dport", str(controller.port)]
            rule("INPUT", args + ["-j", chain], parent=True)
            rule(chain, args + ["-m", "conntrack", "--ctstate", "NEW,ESTABLISHED", "-j", "ACCEPT"])
        rule(chain, ["-j", "RETURN"])
    for tunnel in scope.tunnels:
        chain = "JRTF" + hashlib.sha256((owner + "\0" + tunnel.namespace).encode()).hexdigest()[:16]
        chains.append(chain)
        incoming = ["-d", tunnel.peer_address + "/32", "-i", tunnel.uplink, "-o", tunnel.host_interface]
        outgoing = ["-s", tunnel.peer_address + "/32", "-i", tunnel.host_interface, "-o", tunnel.uplink]
        rule("FORWARD", incoming + ["-j", chain], parent=True)
        rule("FORWARD", outgoing + ["-j", chain], parent=True)
        for transport, port in tunnel.bindings:
            tracked = ["-m", "conntrack", "--ctorigdst", tunnel.listen_address + "/32", "--ctorigdstport", str(port)]
            rule(chain, incoming + ["-p", transport, "-m", transport, "--dport", str(port)] + tracked + ["--ctstate", "NEW,ESTABLISHED", "--ctdir", "ORIGINAL", "-j", "ACCEPT"])
            rule(chain, outgoing + ["-p", transport, "-m", transport, "--sport", str(port)] + tracked + ["--ctstate", "ESTABLISHED", "--ctdir", "REPLY", "-j", "ACCEPT"])
        # RELATED ICMP is confined to the new namespace, not arbitrary host or
        # Docker traffic. It permits PMTU/errors without new outbound sessions.
        rule(chain, incoming + ["-p", "icmp", "-m", "conntrack", "--ctstate", "RELATED", "-j", "ACCEPT"])
        rule(chain, outgoing + ["-p", "icmp", "-m", "conntrack", "--ctstate", "RELATED", "-j", "ACCEPT"])
        rule(chain, ["-j", "RETURN"])
    return tuple(chains), tuple(rules), {key: tuple(value) for key, value in jumps.items() if value}


@dataclass(frozen=True)
class FirewallPlan:
    scope: FirewallScope
    owner: str
    backend: dict
    boot_id: str
    baseline_sha256: str
    baseline_identity: str
    anchors: dict

    def to_dict(self):
        return json.loads(canonical({"schemaVersion": 1, "scope": self.scope.to_dict(), "owner": self.owner, "backend": self.backend,
                "bootId": self.boot_id, "baselineSha256": self.baseline_sha256, "baselineIdentity": self.baseline_identity, "anchors": self.anchors}))

    @property
    def digest(self):
        return digest(self.to_dict())

    @classmethod
    def from_dict(cls, value):
        _keys(value, {"schemaVersion", "scope", "owner", "backend", "bootId", "baselineSha256", "baselineIdentity", "anchors"})
        if value["schemaVersion"] != 1 or not isinstance(value["owner"], str) or not OWNER.fullmatch(value["owner"]):
            fail("firewall_record_invalid")
        if any(not isinstance(value[key], str) or not HEX.fullmatch(value[key]) for key in ("baselineSha256", "baselineIdentity")):
            fail("firewall_record_invalid")
        scope = FirewallScope.from_dict(value["scope"])
        _, _, jumps = _rules(scope, value["owner"])
        if not isinstance(value["anchors"], dict) or set(value["anchors"]) != set(jumps) or not isinstance(value["backend"], dict) or not re.fullmatch(r"[0-9a-f-]{36}", value["bootId"]):
            fail("firewall_record_invalid")
        for anchor in value["anchors"].values():
            _keys(anchor, {"chainHandle", "ruleHandle", "index", "ruleSha256"})
            if any(type(anchor[key]) is not int or not 0 < anchor[key] < 2 ** 64 for key in ("chainHandle", "ruleHandle", "index")) or anchor["index"] > MAX_RULES or not HEX.fullmatch(anchor["ruleSha256"]):
                fail("firewall_record_invalid")
        return cls(scope, value["owner"], value["backend"], value["bootId"], value["baselineSha256"], value["baselineIdentity"], value["anchors"])


@dataclass(frozen=True)
class FirewallReceipt:
    plan: FirewallPlan
    table_handle: int
    chain_handles: dict[str, int]
    rules: tuple[dict, ...]

    def to_dict(self):
        return json.loads(canonical({"schemaVersion": 1, "kind": "router-tunnel-filter-receipt", "plan": self.plan.to_dict(),
                "tableHandle": self.table_handle, "chainHandles": self.chain_handles, "rules": list(self.rules)}))


@dataclass(frozen=True)
class ProbeReceipt:
    boot_id: str
    backend: dict
    tests: tuple[str, ...] = PROBE_TESTS

    def to_dict(self):
        return json.loads(canonical({"schemaVersion": 1, "kind": "router-tunnel-isolated-filter-probe", "bootId": self.boot_id,
                "backend": self.backend, "tests": list(self.tests), "hostFilterMutation": False}))


@dataclass(frozen=True)
class CleanupReceipt:
    scope_digest: str
    owner: str
    absent: bool

    def to_dict(self):
        return {"schemaVersion": 1, "scopeDigest": self.scope_digest, "owner": self.owner, "absent": self.absent}


def render_apply(plan: FirewallPlan) -> bytes:
    plan = FirewallPlan.from_dict(plan.to_dict())
    chains, rules, jumps = _rules(plan.scope, plan.owner)
    lines = ["*filter", *("-N " + name for name in chains)]
    lines.extend(shlex.join(("-A", row.chain, *row.arguments)) for row in rules)
    for parent, rows in jumps.items():
        for offset, row in enumerate(rows):
            lines.append(shlex.join(("-I", parent, str(plan.anchors[parent]["index"] + offset), *row.arguments)))
    data = ("\n".join([*lines, "COMMIT", ""])).encode()
    if len(data) > MAX_INPUT:
        fail("firewall_scope_invalid")
    return data


def render_cleanup(plan: FirewallPlan) -> bytes:
    chains, rules, jumps = _rules(plan.scope, plan.owner)
    ordered = [row for rows in jumps.values() for row in rows] + list(rules)
    lines = ["*filter", *(shlex.join(("-D", row.chain, *row.arguments)) for row in ordered), *("-X " + chain for chain in reversed(chains)), "COMMIT", ""]
    return "\n".join(lines).encode()


def _observe(plan: FirewallPlan, snapshot: Snapshot, *, baseline=True) -> FirewallReceipt:
    chains, rules, jumps = _rules(plan.scope, plan.owner)
    all_rules = list(rules) + [row for rows in jumps.values() for row in rows]
    records, removed = [], []
    for chain in chains:
        if snapshot.policies.get(chain) != "-":
            fail("firewall_owned_rules_changed")
        expected = [row for row in rules if row.chain == chain]
        observed = snapshot.rules[chain]
        if len(expected) != len(observed) or any(_owned_normal_form(row.arguments) != _owned_normal_form(actual) for row, actual in zip(expected, observed)):
            fail("firewall_owned_rules_changed")
    for row in all_rules:
        matches = [i for i, actual in enumerate(snapshot.rules.get(row.chain, ())) if _owned_match(actual, row.arguments)]
        if len(matches) != 1:
            fail("firewall_owned_rules_changed")
        index = matches[0]
        handle = snapshot.rule_handles[row.chain][index]
        records.append({"chain": row.chain, "arguments": list(row.arguments), "handle": handle, "nativeSha256": snapshot.rule_hashes[row.chain][index]})
        if row.chain not in chains:
            removed.append((row.chain, handle))
    for parent, rows in jumps.items():
        anchor = snapshot.anchor(parent)
        original = plan.anchors[parent]
        if any(anchor[key] != original[key] for key in ("chainHandle", "ruleHandle", "ruleSha256")):
            fail("firewall_anchor_changed")
        expected = [_owned_normal_form(row.arguments) for row in rows]
        actual = snapshot.rules[parent][-1 - len(rows):-1]
        if len(actual) != len(expected) or any(_owned_normal_form(row) != value for row, value in zip(actual, expected)):
            fail("firewall_anchor_changed")
    if baseline and (digest(snapshot.view(exclude_chains=chains, exclude_rules=removed)) != plan.baseline_sha256 or
                     digest(snapshot.view(exclude_chains=chains, exclude_rules=removed, identities=True)) != plan.baseline_identity):
        fail("firewall_baseline_changed")
    return FirewallReceipt(plan, snapshot.table_handle, {name: snapshot.chain_handles[name] for name in chains}, tuple(records))


def _owned_match(actual, expected):
    try:
        return _owned_normal_form(actual) == _owned_normal_form(expected)
    except FirewallError:
        return False


def _absent(plan: FirewallPlan, snapshot: Snapshot):
    chains, _, _ = _rules(plan.scope, plan.owner)
    marker = "jrt-v1:" + plan.owner + ":"
    return not set(chains) & set(snapshot.policies) and not any(any(token.startswith(marker) for token in row) for rows in snapshot.rules.values() for row in rows)


def _ancestors(path: Path):
    for parent in path.parents:
        info = parent.lstat()
        temporary_root = parent in (Path("/tmp"), Path("/var/tmp")) and info.st_uid == 0 and bool(info.st_mode & stat.S_ISVTX)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022 and not temporary_root:
            fail("firewall_protected_path_invalid")


def _protected_bytes(path: Path, limit=MAX_OUTPUT):
    try:
        _ancestors(path)
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        with os.fdopen(descriptor, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022 or info.st_nlink != 1 or info.st_size > limit:
                fail("firewall_protected_path_invalid")
            data = stream.read(limit + 1)
            if len(data) > limit:
                fail("firewall_protected_path_invalid")
            return data
    except OSError:
        fail("firewall_protected_path_invalid")


def _standard_tool(name: str):
    if name not in TOOLS:
        fail("firewall_backend_unverified")
    roots = ("/usr/sbin", "/usr/bin", "/sbin", "/bin")
    found = shutil.which(name, path=":".join(roots))
    if found not in {root + "/" + name for root in roots}:
        fail("firewall_backend_unverified")
    try:
        pending, current, links, steps = list(Path(found).parts[1:]), Path("/"), 0, 0
        root = current.lstat()
        if root.st_uid != 0 or root.st_mode & 0o022 or not stat.S_ISDIR(root.st_mode):
            fail("firewall_backend_unverified")
        while pending:
            steps += 1
            if steps > 256:
                fail("firewall_backend_unverified")
            part = pending.pop(0)
            if part == "..":
                current = current.parent
                continue
            target = current / part
            info = target.lstat()
            if info.st_uid != 0:
                fail("firewall_backend_unverified")
            if stat.S_ISLNK(info.st_mode):
                links += 1
                if links > 16:
                    fail("firewall_backend_unverified")
                link = Path(os.readlink(target))
                if link.is_absolute():
                    current = Path("/")
                pending = list(link.parts[1:] if link.is_absolute() else link.parts) + pending
            else:
                if info.st_mode & 0o022 or pending and not stat.S_ISDIR(info.st_mode):
                    fail("firewall_backend_unverified")
                current = target
        info = current.lstat()
        if not stat.S_ISREG(info.st_mode) or not info.st_mode & 0o111:
            fail("firewall_backend_unverified")
        return found, current
    except (OSError, ValueError):
        fail("firewall_backend_unverified")


class System:
    """Fixed programs, no shell, no inherited network fds, bounded I/O/time."""

    def __init__(self, *, remaining=None):
        # Native integration may pass its shared request-deadline function.
        # The installer has no request deadline; each command is still bounded.
        self.remaining = remaining
        self._isolated_child = False

    def budget(self, limit=5.0):
        value = min(limit, float(self.remaining(limit))) if self.remaining else limit
        if value <= 0:
            fail("firewall_command_timeout", "unknown")
        return value

    def require_root(self):
        if os.geteuid() != 0:
            fail("firewall_root_required")

    def run(self, name: str, arguments=(), data: bytes | None = None, *, timeout=5.0, allowed=(0,)):
        timeout = self.budget(timeout)
        executable, _ = _standard_tool(name)
        if len(arguments) > 128 or any(not isinstance(arg, str) or len(arg) > 4096 or any(ord(c) < 32 for c in arg) for arg in arguments) or data is not None and len(data) > MAX_INPUT or not 0 < timeout <= 60:
            fail("firewall_command_invalid")
        try:
            process = subprocess.Popen([executable, *arguments], stdin=subprocess.PIPE if data is not None else subprocess.DEVNULL,
                                       stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, close_fds=True, start_new_session=not self._isolated_child,
                                       env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C", "LC_ALL": "C"})
        except OSError:
            fail("firewall_command_failed", "unknown")
        output, offset, deadline = bytearray(), 0, time.monotonic() + timeout
        try:
            with selectors.DefaultSelector() as selector:
                os.set_blocking(process.stdout.fileno(), False)
                selector.register(process.stdout, selectors.EVENT_READ)
                if data is not None:
                    os.set_blocking(process.stdin.fileno(), False)
                    selector.register(process.stdin, selectors.EVENT_WRITE)
                while selector.get_map():
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        fail("firewall_command_timeout", "unknown")
                    for key, event in selector.select(min(remaining, .1)):
                        if event & selectors.EVENT_WRITE:
                            if offset < len(data):
                                try:
                                    offset += os.write(key.fd, data[offset:offset + 4096])
                                except BrokenPipeError:
                                    offset = len(data)
                            if offset == len(data):
                                selector.unregister(key.fileobj); key.fileobj.close()
                        else:
                            chunk = os.read(key.fd, 65536)
                            if not chunk:
                                selector.unregister(key.fileobj)
                            else:
                                output.extend(chunk)
                                if len(output) > MAX_OUTPUT:
                                    fail("firewall_readback_invalid", "unknown")
            try:
                code = process.wait(timeout=max(.001, deadline - time.monotonic()))
            except subprocess.TimeoutExpired:
                fail("firewall_command_timeout", "unknown")
            if code not in allowed:
                fail("firewall_command_failed", "unknown")
            return bytes(output).decode("utf-8", errors="strict"), code
        except (OSError, UnicodeError):
            fail("firewall_command_failed", "unknown")
        finally:
            if process.poll() is None:
                try:
                    if self._isolated_child:
                        process.kill()
                    else:
                        os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait(timeout=3)
            for stream in (process.stdin, process.stdout):
                if stream is not None:
                    stream.close()

    def snapshot(self):
        saved, _ = self.run("iptables-save", ("-t", "filter"))
        native, _ = self.run("nft", ("-a", "-j", "list", "table", "ip", "filter"))
        after, _ = self.run("iptables-save", ("-t", "filter"))
        snapshot = parse_snapshot(saved, native)
        if parse_snapshot(after, native).view(identities=True) != snapshot.view(identities=True):
            fail("firewall_readback_changed")
        self.budget()
        return snapshot

    def restore(self, data):
        # --wait is not a lock against nft writers; correctness also requires
        # immediate pre/post snapshots and exact, safe owned match scopes.
        return self.run("iptables-restore", ("--noflush", "--wait", "3"), data)

    def boot_id(self):
        try:
            value = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
        except OSError:
            fail("firewall_backend_unverified")
        if not re.fullmatch(r"[0-9a-f-]{36}", value):
            fail("firewall_backend_unverified")
        return value

    def namespace_id(self, path="/proc/self/ns/net"):
        try:
            info = os.stat(path)
            return f"{info.st_dev}:{info.st_ino}"
        except OSError:
            fail("firewall_probe_unverified")

    def identity(self):
        binaries, versions = {}, {}
        for name in ("iptables-save", "iptables-restore", "nft", "unshare", "python3", "ip"):
            self.budget()
            alias, target = _standard_tool(name)
            data = _protected_bytes(target, 32 * 1024 * 1024)
            binaries[name] = {"alias": alias, "target": str(target), "sha256": hashlib.sha256(data).hexdigest()}
            if name.startswith("iptables-"):
                output, _ = self.run(name, ("--version",))
                match = re.fullmatch(r"iptables(?:-nft)?-(?:save|restore) v([0-9]+(?:\.[0-9]+){1,3}) \(nf_tables\)\s*", output)
                if not match or len(output) > 256:
                    fail("firewall_backend_unverified")
                versions[name] = match[1]
        if len(set(versions.values())) != 1:
            fail("firewall_backend_unverified")
        module = _protected_bytes(Path(__file__).absolute(), 256 * 1024)
        self.budget()
        return {"version": versions["iptables-save"], "backend": "nf_tables", "binaries": binaries,
                "kernel": platform.release(), "architecture": platform.machine(), "moduleSha256": hashlib.sha256(module).hexdigest(),
                "hostNamespace": self.namespace_id()}

    def isolated_probe(self, challenge: str):
        python, _ = _standard_tool("python3")
        source = Path(__file__).absolute()
        _protected_bytes(source, 256 * 1024)
        parent = self.namespace_id()
        output, _ = self.run("unshare", ("--net", "--fork", "--kill-child=KILL", "--", python, "-I", "-B", str(source),
                                          "_probe-child", "--parent-netns", parent, "--challenge", challenge), timeout=60)
        result = _bounded_json(output, 8192)
        expected = {"schemaVersion": 1, "challenge": challenge, "tests": list(PROBE_TESTS), "parentNetns": parent}
        if not isinstance(result, dict) or set(result) != {*expected, "childNetns"} or any(result[key] != value for key, value in expected.items()) or result["childNetns"] == parent or not re.fullmatch(r"[0-9]+:[0-9]+", result["childNetns"]):
            fail("firewall_probe_unverified")
        return result


class FileStore:
    """Only two fixed private JSON records and one private lock are writable."""

    def _directory(self, *, create=False):
        try:
            _ancestors(STATE_ROOT)
            if create:
                try:
                    STATE_ROOT.mkdir(mode=0o700)
                except FileExistsError:
                    pass
            info = STATE_ROOT.lstat()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
                fail("firewall_protected_path_invalid")
        except FileNotFoundError:
            if create:
                fail("firewall_protected_path_invalid")
            return False
        except OSError:
            fail("firewall_protected_path_invalid")
        return True

    def read(self, name):
        if name not in ("state", "probe"):
            fail("firewall_record_invalid")
        if not self._directory():
            return None
        path = STATE_ROOT / (name + ".json")
        try:
            info = path.lstat()
        except FileNotFoundError:
            return None
        if info.st_mode & 0o077:
            fail("firewall_protected_path_invalid")
        return _bounded_json(_protected_bytes(path))

    def check_layout(self):
        """A prior explicit probe may create this root before installation."""
        if not self._directory():
            return
        for path in STATE_ROOT.iterdir():
            if path.name not in ("state.json", "probe.json", "lock"):
                fail("firewall_protected_path_invalid")
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077 or info.st_nlink != 1:
                fail("firewall_protected_path_invalid")

    def write(self, name, value):
        if name not in ("state", "probe"):
            fail("firewall_record_invalid")
        self._directory(create=True)
        data = canonical(value)
        if len(data) > MAX_OUTPUT:
            fail("firewall_record_invalid")
        target = STATE_ROOT / (name + ".json")
        if target.exists() or target.is_symlink():
            self.read(name)
        fd, temporary = tempfile.mkstemp(prefix=".pending-", dir=STATE_ROOT)
        try:
            with os.fdopen(fd, "wb") as stream:
                os.fchmod(stream.fileno(), 0o600)
                stream.write(data); stream.flush(); os.fsync(stream.fileno())
            os.replace(temporary, target)
            directory = os.open(STATE_ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)

    @contextlib.contextmanager
    def lock(self):
        self._directory(create=True)
        descriptor = os.open(STATE_ROOT / "lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            info = os.fstat(descriptor)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077 or info.st_nlink != 1:
                fail("firewall_protected_path_invalid")
            deadline = time.monotonic() + 3
            while True:
                try:
                    fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        fail("firewall_operation_busy")
                    time.sleep(.025)
            yield
        finally:
            os.close(descriptor)


class FirewallManager:
    def __init__(self, system: System | None = None, store: FileStore | None = None):
        self.system = system or System()
        self.store = store or FileStore()

    def plan(self, scope: FirewallScope) -> FirewallPlan:
        self.system.require_root()
        scope.validate()
        backend, boot = self.system.identity(), self.system.boot_id()
        snapshot = self.system.snapshot()
        owner = secrets.token_hex(16)
        chains, _, jumps = _rules(scope, owner)
        if set(chains) & set(snapshot.policies):
            fail("firewall_owned_name_collision")
        anchors = {parent: snapshot.anchor(parent) for parent in jumps}
        plan = FirewallPlan(scope, owner, backend, boot, digest(snapshot.view()), digest(snapshot.view(identities=True)), anchors)
        render_apply(plan)
        return plan

    def preflight(self, scope: FirewallScope):
        """Read-only initial-install gate; a reviewed probe-only root is valid."""
        self.system.require_root()
        scope.validate()
        self.store.check_layout()
        state = self.store.read("state")
        if state is not None:
            state, _ = self._state(scope.digest)
            if state["phase"] != "absent":
                fail("firewall_existing_intent")
        proof = self.store.read("probe")
        current = ProbeReceipt(self.system.boot_id(), self.system.identity()).to_dict()
        return {"state": "absent" if state else "probe_only" if proof else "new", "probeCurrent": proof == current}

    def probe(self, *, execute=False) -> ProbeReceipt:
        if execute is not True:
            fail("firewall_probe_explicit_opt_in_required")
        self.system.require_root()
        with self.store.lock():
            backend, boot = self.system.identity(), self.system.boot_id()
            before = self.system.snapshot()
            self.system.isolated_probe(secrets.token_hex(16))
            if self.system.identity() != backend or self.system.boot_id() != boot or self.system.snapshot().view(identities=True) != before.view(identities=True):
                fail("firewall_probe_host_changed")
            receipt = ProbeReceipt(boot, backend)
            self.store.write("probe", receipt.to_dict())
            return receipt

    def _current(self, plan: FirewallPlan, *, probe=False):
        if self.system.boot_id() != plan.boot_id or self.system.identity() != plan.backend:
            fail("firewall_backend_changed")
        if probe and self.store.read("probe") != ProbeReceipt(plan.boot_id, plan.backend).to_dict():
            fail("firewall_probe_required")

    def _state(self, expected_scope_digest):
        if not isinstance(expected_scope_digest, str) or not HEX.fullmatch(expected_scope_digest):
            fail("firewall_scope_invalid")
        state = self.store.read("state")
        if not isinstance(state, dict) or set(state) != {"schemaVersion", "phase", "plan", "receipt", "previousReceipt"} or state["schemaVersion"] != 1 or state["phase"] not in ("applying", "installed", "unknown", "cleaning", "absent"):
            fail("firewall_not_installed")
        plan = FirewallPlan.from_dict(state["plan"])
        if plan.scope.digest != expected_scope_digest:
            fail("firewall_scope_changed")
        return state, plan

    def _write(self, phase, plan, receipt=None):
        previous = self.store.read("state")
        prior_receipt = previous.get("previousReceipt") if isinstance(previous, dict) else None
        if isinstance(previous, dict) and previous.get("plan") != plan.to_dict():
            prior_receipt = previous.get("receipt") or prior_receipt
        current_receipt = receipt.to_dict() if isinstance(receipt, FirewallReceipt) else receipt
        if current_receipt is None and phase == "absent" and isinstance(previous, dict) and previous.get("plan") == plan.to_dict():
            current_receipt = previous.get("receipt")
        self.store.write("state", {"schemaVersion": 1, "phase": phase, "plan": plan.to_dict(), "receipt": current_receipt,
                                  "previousReceipt": prior_receipt})

    def apply(self, plan: FirewallPlan) -> FirewallReceipt:
        self.system.require_root()
        plan = FirewallPlan.from_dict(plan.to_dict())
        with self.store.lock():
            existing = self.store.read("state")
            if existing is not None and not isinstance(existing, dict):
                fail("firewall_record_invalid")
            if existing and existing.get("phase") != "absent":
                if existing.get("phase") == "installed" and existing.get("plan") == plan.to_dict():
                    return self.verify(plan.scope.digest)
                fail("firewall_reconciliation_required")
            self._current(plan, probe=True)
            before = self.system.snapshot()
            if existing:
                previous = FirewallPlan.from_dict(existing.get("plan"))
                if previous.scope.digest != plan.scope.digest or previous.baseline_sha256 != plan.baseline_sha256 or not _absent(previous, before):
                    fail("firewall_reconciliation_required")
            if digest(before.view()) != plan.baseline_sha256 or digest(before.view(identities=True)) != plan.baseline_identity or any(before.anchor(parent) != anchor for parent, anchor in plan.anchors.items()):
                fail("firewall_baseline_changed")
            if not _absent(plan, before):
                fail("firewall_owned_name_collision")
            self._write("applying", plan)
            receipt = None
            try:
                try:
                    self.system.restore(render_apply(plan))
                except FirewallError:
                    # A timeout may have committed. One independent readback
                    # may settle that uncertainty; never execute the batch twice.
                    pass
                after = self.system.snapshot()
                receipt = _observe(plan, after, baseline=False)
                _observe(plan, after)
                self._current(plan)
                self._write("installed", plan, receipt)
                return receipt
            except Exception:
                self._write("unknown", plan, receipt)
                fail("firewall_apply_unconfirmed", "unknown")

    def verify(self, expected_scope_digest: str) -> FirewallReceipt:
        self.system.require_root()
        state, plan = self._state(expected_scope_digest)
        if state["phase"] != "installed":
            fail("firewall_reconciliation_required", "unknown")
        self._current(plan)
        receipt = _observe(plan, self.system.snapshot())
        if receipt.to_dict() != state["receipt"]:
            fail("firewall_owned_identity_changed")
        return receipt

    def reconcile(self, expected_scope_digest: str):
        self.system.require_root()
        with self.store.lock():
            state, plan = self._state(expected_scope_digest)
            snapshot = self.system.snapshot()
            if self.system.boot_id() != plan.boot_id:
                # Reboot legitimately removes this add-on's transient rules.
                # Only exact absence plus the same pre-install policy permits
                # a new, freshly probed plan. Never replay old handles/batches.
                if not _absent(plan, snapshot) or digest(snapshot.view()) != plan.baseline_sha256:
                    fail("firewall_baseline_changed")
                self._write("absent", plan)
                return CleanupReceipt(plan.scope.digest, plan.owner, True)
            self._current(plan)
            if _absent(plan, snapshot):
                self._write("absent", plan)
                return CleanupReceipt(plan.scope.digest, plan.owner, True)
            receipt = _observe(plan, snapshot)
            if state["receipt"] is not None and receipt.to_dict() != state["receipt"]:
                fail("firewall_owned_identity_changed")
            if state["phase"] != "installed":
                self._write("installed", plan, receipt)
            return receipt

    def cleanup(self, expected_scope_digest: str) -> CleanupReceipt:
        self.system.require_root()
        with self.store.lock():
            state, plan = self._state(expected_scope_digest)
            self._current(plan)
            before = self.system.snapshot()
            if _absent(plan, before):
                self._write("absent", plan)
                return CleanupReceipt(plan.scope.digest, plan.owner, True)
            # Unrelated baseline drift does not grant permission to restore it.
            # Every owned rule, handle, chain and original anchor must still match.
            receipt = _observe(plan, before, baseline=False)
            if state["receipt"] is None or receipt.to_dict() != state["receipt"]:
                fail("firewall_reconciliation_required", "unknown")
            self._write("cleaning", plan, receipt)
            chains, _, jumps = _rules(plan.scope, plan.owner)
            removed = [(row["chain"], row["handle"]) for row in receipt.rules if row["chain"] in jumps]
            expected = before.view(exclude_chains=chains, exclude_rules=removed, identities=True)
            try:
                try:
                    self.system.restore(render_cleanup(plan))
                except FirewallError:
                    pass
                after = self.system.snapshot()
                if not _absent(plan, after) or after.view(identities=True) != expected:
                    fail("firewall_cleanup_unconfirmed", "unknown")
                self._write("absent", plan)
                return CleanupReceipt(plan.scope.digest, plan.owner, True)
            except Exception:
                self._write("unknown", plan, receipt)
                fail("firewall_cleanup_unconfirmed", "unknown")


def _probe_child(system: System, parent: str, challenge: str):
    """The only probe mutations occur after proving an unnamed empty netns."""
    system.require_root()
    if not re.fullmatch(r"[0-9]+:[0-9]+", parent) or not OWNER.fullmatch(challenge):
        fail("firewall_probe_unverified")
    child = system.namespace_id()
    if child in (parent, system.namespace_id("/proc/1/ns/net")):
        fail("firewall_probe_namespace_required")
    # Keep nested tools in the unshare parent's process group, so an outer
    # timeout kills every probe process and releases the unnamed namespace.
    system._isolated_child = True
    links, _ = system.run("ip", ("-j", "link", "show"))
    tables, _ = system.run("nft", ("-j", "list", "tables"))
    observed_links, observed_tables = _bounded_json(links), _bounded_json(tables)
    if not isinstance(observed_links, list) or len(observed_links) != 1 or observed_links[0].get("ifname") != "lo" or any("table" in item for item in observed_tables.get("nftables", [])):
        fail("firewall_probe_namespace_required")
    initial = b"*filter\n:INPUT DROP [0:0]\n:FORWARD DROP [0:0]\n:OUTPUT ACCEPT [0:0]\n:DOCKER-USER - [0:0]\n-A DOCKER-USER -j RETURN\n-A INPUT -p tcp -m tcp --dport 22 -j ACCEPT\n-A INPUT -j REJECT --reject-with icmp-host-prohibited\n-A FORWARD -j DOCKER-USER\n-A FORWARD -j REJECT --reject-with icmp-host-prohibited\nCOMMIT\n"
    system.restore(initial)
    baseline = system.snapshot()
    # TEST-NET addresses exist only in this empty disposable namespace. No
    # interface, route, socket, daemon, or public listener is created.
    scope = FirewallScope("isolated-probe", (ControllerScope("probe0", "192.0.2.1", 8443),),
                          (TunnelScope("isolated-probe", "probe", "probe0", "probe1", "192.0.2.1", "192.0.2.2", (("udp", 51820), ("tcp", 4443))),))
    owner = challenge
    _, _, jumps = _rules(scope, owner)
    plan = FirewallPlan(scope, owner, {}, "00000000-0000-0000-0000-000000000000", digest(baseline.view()), digest(baseline.view(identities=True)), {name: baseline.anchor(name) for name in jumps})
    system.restore(render_apply(plan))
    installed = system.snapshot()
    _observe(plan, installed)
    chains, _, _ = _rules(scope, owner)
    temporary = "JRTX" + owner[:16]
    collision = (f"*filter\n-N {temporary}\n-A {temporary} -j RETURN\n-N {chains[0]}\nCOMMIT\n").encode()
    rejected = False
    try:
        system.restore(collision)
    except FirewallError:
        rejected = True
    if not rejected or system.snapshot().view(identities=True) != installed.view(identities=True):
        fail("firewall_probe_atomicity_failed")
    system.restore(render_cleanup(plan))
    if system.snapshot().view(identities=True) != baseline.view(identities=True):
        fail("firewall_probe_cleanup_failed")
    return {"schemaVersion": 1, "challenge": challenge, "tests": list(PROBE_TESTS), "parentNetns": parent, "childNetns": child}


def main(argv=None):
    parser = argparse.ArgumentParser(description="Explicit isolated iptables-nft semantic prerequisite; no production apply command.")
    parser.add_argument("operation", choices=("probe", "_probe-child"))
    parser.add_argument("--execute-isolated-probe", action="store_true")
    parser.add_argument("--parent-netns")
    parser.add_argument("--challenge")
    args = parser.parse_args(argv)
    try:
        if args.operation == "probe":
            if args.parent_netns is not None or args.challenge is not None:
                fail("firewall_record_invalid")
            result = FirewallManager().probe(execute=args.execute_isolated_probe).to_dict()
        else:
            if args.execute_isolated_probe or not args.parent_netns or not args.challenge:
                fail("firewall_probe_unverified")
            result = _probe_child(System(), args.parent_netns, args.challenge)
        print(json.dumps(result, sort_keys=True))
        return 0
    except FirewallError as error:
        print(json.dumps({"ok": False, "code": error.code, "certainty": error.certainty}), file=sys.stderr)
        return 1
    except Exception:
        print(json.dumps({"ok": False, "code": "firewall_operation_unconfirmed", "certainty": "unknown"}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
