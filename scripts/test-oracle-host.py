#!/usr/bin/env python3
"""Offline central Oracle discovery, update and filesystem/service regression tests."""
import copy
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import stat
import struct
from types import SimpleNamespace
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts/mikrotik"


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), SCRIPTS / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def bundle(extra=""):
    files = []
    for name in ("oracle-api-ssl-probe.py", "oracle-host-controller.py"):
        source = (SCRIPTS / name).read_text() + (extra if name == "oracle-host-controller.py" else "")
        files.append({"name": name, "content": source, "sha256": hashlib.sha256(source.encode()).hexdigest()})
    version = hashlib.sha256("".join(f["name"] + ":" + f["sha256"] + "\n" for f in files).encode()).hexdigest()
    return {"schema": 1, "version": version, "capabilities": ["router-api-test"], "files": files}


def policy():
    return {"schema": 1, "mode": "read-only", "allow_pppoe_changes": False,
            "endpoint": "https://erp.example.net/api/nms/agent-config", "poll_interval_seconds": 60,
            "private_networks": ["10.0.0.0/8", "100.64.0.0/10"], "allow_public_api_ssl": True,
            "ca_certificate_path": "/etc/ssl/certs/ca-certificates.crt"}



class PppoeExecutorTests(unittest.TestCase):
    def setUp(self):
        self.probe = load("oracle-api-ssl-probe")
        self.router = {"allow_pppoe_changes": True, "transport": "api",
                       "port": 2207, "access_mode": "private",
                       "private_route_confirmed": True, "expected_routerboard_serial": "FIXTURE-123"}
        self.command = {"id": 7, "customer_id": 9, "username": "fixture-user",
                        "password": "fixture-password", "service": "pppoe", "profile": "HOME",
                        "profile_warning": "", "enabled": True, "force_password": False,
                        "control_version": 4}

    def run_fixture(self, replies, command=None, router=None, authorize=lambda: True,
                    consume=lambda: True, permit_clock=lambda: 0, state_only=False):
        probe = self.probe
        events = []
        incoming = io.BytesIO(b"".join(probe.sentence(words) for words in replies))
        class Socket:
            def __enter__(self): return self
            def __exit__(self, *args): return False
            def settimeout(self, seconds): pass
            def recv(self, n): return incoming.read(n)
            def sendall(self, data): events.append(data)
        def dial(address, timeout):
            events.append(address)
            return Socket()
        result = probe.execute_pppoe_sync(router or self.router, "10.2.3.4", None,
                                          ("fixture-management", "fixture-secret"),
                                          command or self.command, authorize, dial=dial,
                                          consume_authorization=consume, permit_clock=permit_clock,
                                          state_only=state_only)
        self.assertNotIn("fixture-password", json.dumps(result))
        self.assertNotIn("fixture-secret", json.dumps(result))
        return result, events

    def secret(self, disabled="false", profile="HOME"):
        return ["!re", "=.id=*A", "=name=fixture-user", "=service=pppoe",
                "=disabled=" + disabled, "=profile=" + profile]

    def password_readback(self, value="fixture-password", identity="*A"):
        row = ["!re", "=.id=" + identity, "=name=fixture-user"]
        if value is not None:
            row.append("=password=" + value)
        return row

    def test_state_only_cannot_create_convert_or_change_profile_password(self):
        command = {**self.command, "password": "", "profile": ""}
        for extra in ({"password": "fixture-password"}, {"profile": "HOME"},
                      {"force_password": True, "password": "fixture-password"},
                      {"profile_warning": "unapproved profile"}):
            r, events = self.run_fixture([], command={**command, **extra}, state_only=True)
            self.assertEqual(r["outcome"], "rejected_before_write")
            self.assertEqual(events, [])
        login = [["!done"], ["!re", "=serial-number=FIXTURE-123"], ["!done"]]
        for rows in ([["!done"]], [self.secret(), ["!done"]]):
            if len(rows) > 1:
                rows[0] = [word.replace("=service=pppoe", "=service=any") for word in rows[0]]
            r, events = self.run_fixture(login + rows, command=command, state_only=True)
            self.assertEqual(r["outcome"], "rejected_before_write")
            self.assertFalse(any(b"/ppp/secret/add" in e or b"/ppp/secret/set" in e or
                                 b"/ppp/active/remove" in e for e in events if isinstance(e, bytes)))
        r, events = self.run_fixture(login + [self.secret("true", "UNCHANGED"), ["!done"], ["!done"],
                                     self.secret("false", "UNCHANGED"), ["!done"], ["!done"]],
                                     command=command, state_only=True)
        self.assertTrue(r["success"])
        writes = [e for e in events if isinstance(e, bytes) and b"/ppp/secret/set" in e]
        self.assertEqual(len(writes), 1)
        for forbidden in (b"=password=", b"=profile=", b"=service="):
            self.assertNotIn(forbidden, writes[0])

    def test_create_and_readback(self):
        r, events = self.run_fixture([["!done"], ["!re", "=serial-number=FIXTURE-123"], ["!done"],
                                      ["!done"], ["!done"], self.secret(), ["!done"],
                                      self.password_readback(), ["!done"], ["!done"]])
        self.assertTrue(r["success"])
        self.assertEqual(r["control_version"], 4)
        self.assertEqual(r["outcome"], "verified")
        self.assertEqual(sum(b"/ppp/secret/add" in e for e in events if isinstance(e, bytes)), 1)

    def test_existing_enable_preserves_password(self):
        r, events = self.run_fixture([["!done"], ["!re", "=serial-number=FIXTURE-123"], ["!done"],
                                      self.secret("true"), ["!done"], ["!done"],
                                      self.secret(), ["!done"], ["!done"]])
        self.assertTrue(r["success"])
        writes = [e for e in events if isinstance(e, bytes) and b"/ppp/secret/set" in e]
        self.assertEqual(len(writes), 1)
        self.assertNotIn(b"=password=", writes[0])
        self.assertFalse(any(b"=.proplist=.id,name,password" in e for e in events if isinstance(e, bytes)))

    def test_disable_and_verified_session_removal(self):
        active = ["!re", "=.id=*B", "=name=fixture-user", "=service=pppoe"]
        r, events = self.run_fixture([["!done"], ["!re", "=serial-number=FIXTURE-123"], ["!done"],
                                      self.secret(), ["!done"], ["!done"], self.secret("true"), ["!done"],
                                      active, ["!done"], active, ["!done"], ["!done"], ["!done"]],
                                     command={**self.command, "enabled": False})
        self.assertTrue(r["success"])
        self.assertFalse(r["online"])
        self.assertFalse(r["enabled"])
        self.assertEqual(sum(b"/ppp/active/remove" in e for e in events if isinstance(e, bytes)), 1)

    def test_password_and_profile_change(self):
        r, events = self.run_fixture([["!done"], ["!re", "=serial-number=FIXTURE-123"], ["!done"],
                                      self.secret(profile="OLD"), ["!done"], ["!done"],
                                      self.secret(), ["!done"], self.password_readback(), ["!done"],
                                      ["!done"], ["!done"]],
                                     command={**self.command, "force_password": True})
        self.assertTrue(r["success"])
        writes = [e for e in events if isinstance(e, bytes) and b"/ppp/secret/set" in e]
        self.assertEqual(len(writes), 1)
        self.assertIn(b"=password=fixture-password", writes[0])
        self.assertIn(b"=profile=HOME", writes[0])

    def test_password_readback_missing_masked_wrong_or_foreign_is_uncertain(self):
        for rows in ([], [self.password_readback(None)], [self.password_readback("********")],
                     [self.password_readback("other-password")], [self.password_readback(identity="*B")],
                     [self.password_readback(), self.password_readback()]):
            with self.subTest(rows=len(rows)):
                r, events = self.run_fixture([["!done"], ["!re", "=serial-number=FIXTURE-123"], ["!done"],
                                              self.secret(profile="OLD"), ["!done"], ["!done"],
                                              self.secret(), ["!done"], *rows, ["!done"]],
                                             command={**self.command, "force_password": True})
                self.assertFalse(r["success"])
                self.assertEqual(r["outcome"], "write_outcome_unconfirmed")
                self.assertNotIn("other-password", json.dumps(r))
                self.assertEqual(sum(b"/ppp/secret/set" in e for e in events if isinstance(e, bytes)), 1)
                self.assertFalse(any(b"/ppp/active/" in e for e in events if isinstance(e, bytes)))

    def test_create_without_password_readback_is_uncertain(self):
        r, events = self.run_fixture([["!done"], ["!re", "=serial-number=FIXTURE-123"], ["!done"],
                                      ["!done"], ["!done"], self.secret(), ["!done"], ["!done"]])
        self.assertEqual(r["outcome"], "write_outcome_unconfirmed")
        self.assertEqual(sum(b"/ppp/secret/add" in e for e in events if isinstance(e, bytes)), 1)
        self.assertFalse(any(b"/ppp/active/" in e for e in events if isinstance(e, bytes)))

    def test_lost_response_is_uncertain_and_never_retried(self):
        r, events = self.run_fixture([["!done"], ["!re", "=serial-number=FIXTURE-123"], ["!done"],
                                      self.secret("true"), ["!done"]])
        self.assertFalse(r["success"])
        self.assertEqual(r["outcome"], "write_outcome_unconfirmed")
        self.assertEqual(sum(b"/ppp/secret/set" in e for e in events if isinstance(e, bytes)), 1)
        self.assertEqual(sum(isinstance(e, tuple) for e in events), 1)

    def test_identity_and_claim_guard(self):
        r, events = self.run_fixture([["!done"], ["!re", "=serial-number=WRONG"], ["!done"]])
        self.assertEqual(r["outcome"], "rejected_before_write")
        self.assertFalse(any(b"/ppp/secret/" in e for e in events if isinstance(e, bytes)))
        for router, authorize in (({**self.router, "allow_pppoe_changes": False}, lambda: True),
                                  (self.router, lambda: False)):
            r, events = self.run_fixture([], router=router, authorize=authorize)
            self.assertFalse(r["success"])
            self.assertEqual(events, [])
        checks = iter([True, False])
        r, events = self.run_fixture([["!done"], ["!re", "=serial-number=FIXTURE-123"], ["!done"],
                                      self.secret("true"), ["!done"]], authorize=lambda: next(checks))
        self.assertEqual(r["outcome"], "rejected_before_write")
        self.assertFalse(any(b"/ppp/secret/set" in e for e in events if isinstance(e, bytes)))

    def test_one_shot_permit_and_current_checks_are_distinct(self):
        calls = []
        def consume():
            calls.append("permit")
            return len(calls) == 1
        r, events = self.run_fixture([["!done"], ["!re", "=serial-number=FIXTURE-123"], ["!done"],
                                      self.secret("true"), ["!done"], ["!done"],
                                      self.secret(), ["!done"], ["!done"]], consume=consume)
        self.assertEqual(r["outcome"], "verified")
        self.assertEqual(calls, ["permit"])
        self.assertEqual(sum(b"/ppp/secret/set" in e for e in events if isinstance(e, bytes)), 1)

    def test_missing_or_expired_permit_never_writes(self):
        def lost():
            raise OSError("permit response lost")
        for consume, clock in ((lambda: False, lambda: 0), (lost, lambda: 0),
                               (lambda: True, iter([0, self.probe.MAX_SECONDS]).__next__)):
            with self.subTest(consume=consume):
                r, events = self.run_fixture(
                    [["!done"], ["!re", "=serial-number=FIXTURE-123"], ["!done"]],
                    consume=consume, permit_clock=clock)
                self.assertEqual(r["outcome"], "rejected_before_write")
                self.assertFalse(any(b"/ppp/secret/" in e for e in events if isinstance(e, bytes)))

    def test_untrusted_command_and_duplicate_secret(self):
        for command in ({**self.command, "service": "any"},
                        {**self.command, "force_password": True, "password": ""},
                        {**self.command, "extra": "/system/reboot"}):
            r, events = self.run_fixture([], command=command)
            self.assertFalse(r["success"])
            self.assertEqual(events, [])
        r, events = self.run_fixture([["!done"], ["!re", "=serial-number=FIXTURE-123"], ["!done"],
                                      self.secret(), self.secret(), ["!done"]])
        self.assertEqual(r["outcome"], "rejected_before_write")
        self.assertFalse(any(b"/ppp/secret/set" in e for e in events if isinstance(e, bytes)))

    def test_public_plain_is_never_management_transport(self):
        result = self.probe.execute_pppoe_sync(
            {**self.router, "access_mode": "dst_nat", "source_restriction_confirmed": True,
             "allow_public_plain_api": True, "public_plain_api_confirmed": True},
            "8.8.8.8", None, ("fixture-management", "fixture-secret"), self.command,
            lambda: True, state_only=False, consume_authorization=lambda: self.fail("public plaintext permit"),
            dial=lambda *args, **kwargs: self.fail("public plaintext dial"))
        self.assertEqual(result["outcome"], "rejected_before_write")


class ControllerTests(unittest.TestCase):
    def setUp(self):
        self.controller = load("oracle-host-controller")
        self.probe = load("oracle-api-ssl-probe")
        self.grant = {"success": True, "router_id": 5, "telemetry_router_id": 9,
                      "revision": "a" * 64, "result": "pending", "host": "10.2.3.4", "port": 8728,
                      "transport": "api", "access_mode": "private", "private_route_confirmed": True,
                      "expected_routerboard_serial": None,
                      "tls_server_name": None, "credential": {"username": "reader", "password": "PRIVATE-PASSWORD"},
                      "collection_active": False, "erp_ingest_verified": False}
        self.item = {k: v for k, v in self.grant.items() if k != "credential"}
        self.calls, self.dials = [], []

    def manifest(self, endpoint, token, query, probe):
        self.assertEqual(query["controller_version"], "b" * 64)
        return {"success": True, "version": "b" * 64, "generation": "c" * 64,
                "routers": [self.item], "next_cursor": None,
                "collection_active": False, "erp_ingest_verified": False}

    def request(self, endpoint, inv, token, body=None):
        self.calls.append(body)
        return self.grant if body is None else {**self.grant, **body}

    def run_probe(self, router, ip, ca, ping, **kwargs):
        self.dials.append((router, ip, ca, ping, kwargs))
        return {"resource_verified": True, "identity_verified": False}

    def cycle(self, config=None):
        return self.controller.cycle(config or policy(), "d" * 64, "b" * 64, self.probe,
                                     manifest=self.manifest, request=self.request, run=self.run_probe)

    def test_discovers_new_router_and_dynamic_port_without_local_entry(self):
        result = self.cycle()
        self.assertEqual(result["passed"], 1)
        self.assertTrue(self.dials[0][4]["test_only"])
        self.assertFalse(self.dials[0][3])
        self.assertEqual(self.calls[-1]["revision"], "a" * 64)
        self.grant.update(router_id=6, telemetry_router_id=10, host="100.64.1.2", port=28728, revision="e" * 64)
        self.item = {k: v for k, v in self.grant.items() if k != "credential"}
        self.assertEqual(self.cycle()["passed"], 1)
        self.assertEqual(self.dials[-1][0]["port"], 28728)
        self.assertEqual(self.dials[-1][0]["erp_inventory_router_id"], 6)

    def test_typed_grant_binding_rejects_coercion_and_failed_terminal_receipt(self):
        original = dict(self.grant)
        for changes in ({"router_id": 5.0}, {"telemetry_router_id": 9.0},
                        {"port": 8728.0}, {"success": False, "result": "passed"},
                        {"router_id": 5.0, "result": "passed"}):
            with self.subTest(changes=changes):
                self.grant = {**original, **changes}
                self.calls.clear()
                self.assertEqual(self.cycle()["unavailable"], 1)
                self.assertEqual(self.calls, [None])
                self.assertEqual(self.dials, [])

    def test_manifest_revision_race_skips_without_socket_or_ack(self):
        self.grant.update(revision="f" * 64, host="10.9.8.7")
        result = self.cycle()
        self.assertEqual(result["unavailable"], 1)
        self.assertEqual(self.calls, [None])
        self.assertEqual(self.dials, [])

    def test_empty_filtered_page_continues_to_next_valid_router(self):
        original = self.manifest
        pages = []
        def manifest(endpoint, token, query, probe):
            pages.append(query["cursor"])
            page = original(endpoint, token, query, probe)
            if query["cursor"] == 0:
                page.update(routers=[], next_cursor=4)
            return page
        self.manifest = manifest
        self.assertEqual(self.cycle()["passed"], 1)
        self.assertEqual(pages, [0, 4])

    def test_invalid_manifest_identity_rejects_before_grant_or_device_io(self):
        original = self.manifest
        page = original(None, None, {"controller_version": "b" * 64}, self.probe)
        missing = dict(page)
        del missing["generation"]
        invalid = [(missing, "invalid manifest generation"), ([], "invalid host manifest page"),
                   ({**page, "version": None}, "invalid approved bundle version")]
        invalid.extend(({**page, "generation": value}, "invalid manifest generation")
                       for value in (None, "fixture", "C" * 64, {}, "a" * 63))
        for payload, error in invalid:
            with self.subTest(error=error, payload_type=type(payload).__name__):
                self.manifest = lambda *args: payload
                with self.assertRaisesRegex(ValueError, error):
                    self.cycle()
                self.assertEqual(self.calls, [])
                self.assertEqual(self.dials, [])

    def test_manifest_identity_change_rejects_next_page_before_grant(self):
        original = self.manifest
        for field in ("generation", "version"):
            with self.subTest(field=field):
                pages = []
                def manifest(endpoint, token, query, probe):
                    page = original(endpoint, token, query, probe)
                    pages.append(query["cursor"])
                    if query["cursor"] == 0:
                        page.update(routers=[], next_cursor=50)
                    else:
                        page[field] = "f" * 64
                    return page
                self.manifest = manifest
                with self.assertRaisesRegex(ValueError, "manifest changed during pagination"):
                    self.cycle()
                self.assertEqual(pages, [0, 50])
                self.assertEqual(self.calls, [])
                self.assertEqual(self.dials, [])

    def test_nonempty_first_page_is_not_processed_before_complete_snapshot(self):
        original = self.manifest
        for failure in ("generation", "version", "duplicate", "cursor", "malformed", "valid"):
            with self.subTest(failure=failure):
                self.calls.clear()
                self.dials.clear()
                pages = []
                def manifest(endpoint, token, query, probe):
                    self.assertEqual(self.calls, [])
                    self.assertEqual(self.dials, [])
                    page = original(endpoint, token, query, probe)
                    pages.append(query["cursor"])
                    if query["cursor"] == 0:
                        page["next_cursor"] = 50
                    elif failure in ("generation", "version"):
                        page[failure] = "f" * 64
                    elif failure == "cursor":
                        page.update(routers=[], next_cursor=50)
                    elif failure == "malformed":
                        page["routers"] = None
                    elif failure == "valid":
                        page["routers"] = []
                    return page
                self.manifest = manifest
                if failure == "valid":
                    self.assertEqual(self.cycle()["passed"], 1)
                    self.assertEqual(len(self.dials), 1)
                else:
                    with self.assertRaises(ValueError):
                        self.cycle()
                    self.assertEqual(self.calls, [])
                    self.assertEqual(self.dials, [])
                self.assertEqual(pages, [0, 50])

    def test_manifest_keyset_boundaries_reject_before_new_device_io(self):
        original = self.manifest
        for failure in ("prior_id", "equal_id", "cursor_behind", "cursor_overflow",
                        "invalid_revision", "uppercase_revision", "unsorted", "duplicate_telemetry"):
            with self.subTest(failure=failure):
                self.calls.clear()
                self.dials.clear()
                def manifest(endpoint, token, query, probe):
                    page = original(endpoint, token, query, probe)
                    if query["cursor"] == 0:
                        page["next_cursor"] = 50
                        if failure == "cursor_behind":
                            page["next_cursor"] = 4
                        elif failure == "cursor_overflow":
                            page["next_cursor"] = 9007199254740992
                        elif failure == "unsorted":
                            page["routers"] = [self.item, {**self.item, "router_id": 4, "telemetry_router_id": 10}]
                    else:
                        item = {**self.item, "router_id": 55, "telemetry_router_id": 10}
                        if failure == "prior_id":
                            item["router_id"] = 49
                        elif failure == "equal_id":
                            item["router_id"] = 50
                        elif failure == "invalid_revision":
                            item["revision"] = None
                        elif failure == "uppercase_revision":
                            item["revision"] = "A" * 64
                        elif failure == "duplicate_telemetry":
                            item["telemetry_router_id"] = self.item["telemetry_router_id"]
                        page["routers"] = [item]
                    return page
                self.manifest = manifest
                with self.assertRaises(ValueError):
                    self.cycle()
                self.assertEqual(self.calls, [])
                self.assertEqual(self.dials, [])

    def test_terminal_exact_receipt_without_endpoint_is_counted_without_dial_or_ack(self):
        self.grant = {k: self.grant[k] for k in ("success", "router_id", "telemetry_router_id", "revision", "collection_active", "erp_ingest_verified")}
        self.grant.update(result="passed", reason="verified")
        self.assertEqual(self.cycle()["passed"], 1)
        self.assertEqual(self.calls, [None])
        self.assertEqual(self.dials, [])

    def test_restart_after_lost_terminal_ack_does_not_repeat_device_probe(self):
        # Model a committed ERP receipt followed by a lost HTTP response.
        original_request = self.request
        def lost_ack(endpoint, inv, token, body=None):
            reply = original_request(endpoint, inv, token, body)
            if body is not None:
                self.grant = {key: reply[key] for key in
                              ("success", "router_id", "telemetry_router_id",
                               "revision", "result", "reason", "collection_active",
                               "erp_ingest_verified")}
                raise OSError("fixture connection lost after commit")
            return reply
        self.request = lost_ack
        self.assertEqual(self.cycle()["unavailable"], 1)
        self.assertEqual(len(self.dials), 1)
        self.assertEqual(self.grant["result"], "passed")
        # A fresh process has no in-memory result; the exact ERP receipt is
        # authoritative even if the manifest still contains endpoint metadata.
        self.controller = load("oracle-host-controller")
        self.probe = load("oracle-api-ssl-probe")
        self.request = original_request
        self.calls.clear()
        self.assertEqual(self.cycle()["passed"], 1)
        self.assertEqual(self.calls, [None])
        self.assertEqual(len(self.dials), 1)

    def test_restart_with_terminal_failed_receipt_does_not_restage(self):
        self.grant = {key: self.grant[key] for key in
                      ("success", "router_id", "telemetry_router_id",
                       "revision", "collection_active", "erp_ingest_verified")}
        self.grant.update(result="failed", reason="api_login_failed")
        self.controller = load("oracle-host-controller")
        self.probe = load("oracle-api-ssl-probe")
        self.assertEqual(self.cycle()["failed"], 1)
        self.assertEqual(self.calls, [None])
        self.assertEqual(self.dials, [])

    def test_mapping_pin_transport_and_sni_races_skip_without_ack(self):
        for field, value in (("telemetry_router_id", 100), ("expected_routerboard_serial", "CHANGED-PIN"),
                             ("transport", "api-ssl"), ("tls_server_name", "new.example.net"), ("port", 8729)):
            with self.subTest(field=field):
                previous = self.grant[field]
                self.grant[field] = value
                self.calls.clear()
                self.assertEqual(self.cycle()["unavailable"], 1)
                self.assertEqual(self.calls, [None])
                self.assertEqual(self.dials, [])
                self.grant[field] = previous

    def test_explicit_path_attestation_race_skips_without_dial_or_ack(self):
        for field in ("private_route_confirmed", "source_restriction_confirmed"):
            with self.subTest(field=field):
                previous = dict(self.item)
                self.item[field] = False if field in self.grant else True
                self.calls.clear()
                self.assertEqual(self.cycle()["unavailable"], 1)
                self.assertEqual(self.calls, [None])
                self.assertEqual(self.dials, [])
                self.item = previous

    def test_provided_pin_still_requires_identity(self):
        self.grant["expected_routerboard_serial"] = self.item["expected_routerboard_serial"] = "EXPECTED-PIN"
        self.assertEqual(self.cycle()["failed"], 1)
        self.assertEqual(self.calls[-1]["reason"], "api_identity_or_resource_failed")

    def test_pending_grant_requires_explicit_path_attestation_before_socket(self):
        original = dict(self.grant)
        for mode, field, host in (("private", "private_route_confirmed", "10.2.3.4"),
                                  ("dst_nat", "source_restriction_confirmed", "8.8.8.8")):
            for transport in ("api", "api-ssl"):
                for value in (None, False, 0, 1, "true", [], {}, True):
                    with self.subTest(mode=mode, transport=transport, value=value):
                        self.grant = {**original, "access_mode": mode, "host": host,
                                      "transport": transport}
                        self.grant.pop("private_route_confirmed", None)
                        if mode == "dst_nat" and transport == "api":
                            self.grant["public_plain_api_confirmed"] = True
                        if value is not None:
                            self.grant[field] = value
                        self.item = {k: v for k, v in self.grant.items() if k != "credential"}
                        self.calls.clear()
                        self.dials.clear()
                        result = self.cycle({**policy(), "allow_public_plain_api": True})
                        if value is True:
                            self.assertEqual(result["passed"], 1)
                            self.assertEqual(len(self.dials), 1)
                            self.assertIs(self.dials[0][0][field], True)
                        else:
                            self.assertEqual(result["failed"] + result["unavailable"], 1)
                            self.assertEqual(self.dials, [])

    def test_private_policy_remains_authoritative(self):
        self.grant["host"] = self.item["host"] = "192.168.1.1"
        self.assertEqual(self.cycle()["failed"], 1)
        self.assertEqual(self.calls[-1]["reason"], "local_policy_rejected")
        self.assertEqual(self.dials, [])

    def test_tls_server_name_from_exact_grant_and_system_ca(self):
        self.grant.pop("private_route_confirmed")
        self.grant.update(transport="api-ssl", access_mode="dst_nat", host="8.8.8.8", port=28729,
                          source_restriction_confirmed=True, tls_server_name="router.example.net")
        self.item = {k: v for k, v in self.grant.items() if k != "credential"}
        self.assertEqual(self.cycle()["passed"], 1)
        self.assertEqual(self.dials[-1][0]["tls_server_name"], "router.example.net")
        self.assertEqual(self.dials[-1][2], "/etc/ssl/certs/ca-certificates.crt")
        self.assertEqual(self.cycle({**policy(), "allow_public_api_ssl": False})["unavailable"], 1)

    def test_public_plain_requires_both_local_opt_in_and_exact_attestations(self):
        self.grant.update(access_mode="dst_nat", host="8.8.8.8", port=4011)
        self.grant.update(public_plain_api_confirmed=True, source_restriction_confirmed=True)
        self.item = {k: v for k, v in self.grant.items() if k != "credential"}
        self.assertEqual(self.cycle()["unavailable"], 1)
        self.assertEqual(self.dials, [])
        enabled = {**policy(), "allow_public_plain_api": True}
        for field in ("public_plain_api_confirmed", "source_restriction_confirmed"):
            self.grant[field] = self.item[field] = False
            self.assertEqual(self.cycle(enabled)["unavailable"], 1)
            self.assertEqual(self.dials, [])
            self.grant[field] = self.item[field] = True
        self.assertEqual(self.cycle(enabled)["passed"], 1)
        router, ip, ca, ping, kwargs = self.dials[-1]
        self.assertEqual((ip, router["port"], ca, ping), ("8.8.8.8", 4011, None, False))
        self.assertTrue(kwargs["test_only"])
        with self.assertRaises(ValueError):
            self.probe.connection_plan(router, ip, test_only=False)
        self.assertEqual(self.calls[-1]["revision"], self.grant["revision"])

    def test_no_public_plaintext_and_no_password_in_summary(self):
        self.grant["access_mode"] = self.item["access_mode"] = "dst_nat"
        self.grant["host"] = self.item["host"] = "8.8.8.8"
        result = self.cycle()
        self.assertEqual(result["unavailable"], 1)
        self.assertEqual(self.dials, [])
        self.assertNotIn("PRIVATE-PASSWORD", json.dumps(result))



class MeasurementControllerTests(unittest.TestCase):
    def setUp(self):
        self.controller = load("oracle-host-controller")
        self.probe = load("oracle-api-ssl-probe")
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        self.state = Path(self.root.name)
        self.now = self.controller.datetime(2026, 11, 26, 13, 40, tzinfo=self.controller.timezone.utc)
        self.config = {**policy(), "allow_router_collection": True}
        self.descriptor = {"revision": "e"*64, "device_id": 7, "bandwidth_interface": "ether1", "ping_enabled": True}
        self.item = {"router_id": 5, "telemetry_router_id": 9, "revision": "a"*64,
                     "result": "passed", "host": "10.2.3.4", "port": 2208,
                     "transport": "api-ssl", "access_mode": "private", "private_route_confirmed": True,
                     "tls_server_name": None, "expected_routerboard_serial": "FIXTURE-123",
                     "collection": self.descriptor}
        self.grant = {**{k:v for k,v in self.item.items() if k not in ("collection","revision","result")},
                      **self.descriptor, "test_revision": self.item["revision"], "success": True,
                      "collection_active": False, "erp_ingest_verified": False,
                      "credential": {"username": "fixture-reader", "password": "PRIVATE-PASSWORD"},
                      "ingest_token": "f"*64}
        self.reads, self.sends, self.receipt_sends = [], [], []
        self.committed_receipt = None
        self.failure = None

    def fetch(self, endpoint, token, query, probe):
        self.assertEqual(token, "d"*64)
        self.assertEqual(query, {"router_id": 5, "collection": 1, "revision": self.descriptor["revision"]})
        return copy.deepcopy(self.grant)

    def read(self, router, ip, ca, ping, **kwargs):
        self.reads.append((router, ip, ping, kwargs))
        self.assertEqual(ip, "10.2.3.4")
        self.assertEqual(router["port"], 2208)
        self.assertTrue(kwargs["measure"])
        self.assertFalse(router["allow_pppoe_changes"])
        return {"inventory_router_id": 5, "telemetry_router_id": 9,
                "api_authenticated": True, "api_ssl_authenticated": True,
                "measured": {"cpu_load_percent": 15, "memory_total_bytes": 8192,
                             "memory_free_bytes": 4096, "active_pppoe_sessions": 10,
                             "rx_bps": 2500, "tx_bps": 1000, "sample_seconds": 3.0},
                "ping": {"target": "1.1.1.1", "sent": 3, "received": 2,
                         "packet_loss_percent": 33.33, "min_rtt_us": 100,
                         "avg_rtt_us": 150.0, "max_rtt_us": 200}}

    def send(self, endpoint, inv, token, raw, probe):
        self.assertEqual(token, "f"*64)
        self.sends.append(raw)
        if self.failure == "outage":
            raise OSError("fixture outage")
        body = probe.strict_json(raw)
        ack = self.controller.measurement_ack(inv, self.descriptor, body, lambda: self.now)
        if self.failure == "lost_ack":
            self.committed_receipt = copy.deepcopy(ack)
            raise OSError("fixture committed but lost ACK")
        if self.failure == "bad_ack":
            ack["device_id"] = 8
        return dict(reversed(list(ack.items())))

    def receipt(self, endpoint, inv, token, expected, probe):
        self.assertEqual(token, "f"*64)
        self.receipt_sends.append(copy.deepcopy(expected))
        if self.committed_receipt is None:
            raise self.controller.MeasurementRejected("fixture receipt not retained")
        self.assertEqual(expected, self.committed_receipt)
        return copy.deepcopy(self.committed_receipt)

    def collect(self):
        return self.controller.collect_router(self.config, "d"*64, self.item, self.probe,
                                              self.fetch, self.read, self.send, self.state, lambda: self.now,
                                              receipt_send=self.receipt)

    def test_collection_grant_and_observation_require_exact_scalar_types(self):
        original = dict(self.grant)
        for changes in ({"device_id": 7.0}, {"ping_enabled": 1},
                        {"router_id": 5.0}, {"private_route_confirmed": 1}, {"port": 2208.0}):
            with self.subTest(changes=changes):
                self.grant = {**original, **changes}
                with self.assertRaisesRegex(ValueError, "collection grant superseded"):
                    self.collect()
                self.assertEqual(self.reads, [])
                self.assertEqual(self.sends, [])
        self.grant = original
        read = self.read
        self.read = lambda *args, **kwargs: {**read(*args, **kwargs), "inventory_router_id": 5.0}
        with self.assertRaisesRegex(ValueError, "unverified measurement source"):
            self.collect()
        self.assertEqual(self.sends, [])
        self.assertEqual(list((self.state/"router-measurements").iterdir()), [])

    def test_exact_ack_and_restart_retry_without_new_poll(self):
        self.failure = "outage"
        with self.assertRaises(OSError):
            self.collect()
        self.assertEqual(len(self.reads), 1)
        files = list((self.state/"router-measurements").iterdir())
        self.assertEqual(len(files), 1)
        saved = files[0].read_bytes()
        self.assertNotIn(b"PRIVATE-PASSWORD", saved)
        self.assertNotIn(b"f"*64, saved)
        self.assertEqual(stat.S_IMODE(files[0].stat().st_mode), 0o600)
        self.failure = None
        # Reopen the module like a new controller process.
        self.controller = load("oracle-host-controller")
        self.assertEqual(self.collect(), "replayed")
        self.assertEqual(len(self.reads), 1)
        self.assertEqual(self.sends[0], self.sends[1])
        self.assertEqual(list((self.state/"router-measurements").iterdir()), [])
        self.assertEqual(self.collect(), "collected")
        self.assertEqual(len(self.reads), 2)

    def test_concurrent_measurement_cycle_defers_without_replay_or_poll(self):
        self.failure = "outage"
        with self.assertRaises(OSError):
            self.collect()
        pending = next((self.state/"router-measurements").iterdir())
        saved = pending.read_bytes()
        self.failure = None
        with self.controller.measurement_directory(self.state) as fd:
            self.controller.fcntl.flock(fd, self.controller.fcntl.LOCK_EX | self.controller.fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):
                self.collect()
            self.assertEqual(pending.read_bytes(), saved)
            self.assertEqual(len(self.reads), 1)
            self.assertEqual(len(self.sends), 1)
        self.assertEqual(self.collect(), "replayed")
        self.assertEqual(self.sends[0], self.sends[1])
        self.assertEqual(len(self.reads), 1)
        with self.controller.measurement_directory(self.state) as fd:
            self.controller.fcntl.flock(fd, self.controller.fcntl.LOCK_EX | self.controller.fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):
                self.collect()
            self.assertEqual(len(self.reads), 1)
            self.assertEqual(len(self.sends), 2)
            self.assertEqual(list((self.state/"router-measurements").iterdir()), [])
        self.assertEqual(self.collect(), "collected")
        self.assertEqual(len(self.reads), 2)

    def test_receipt_lookup_is_get_without_body_and_legacy_405_is_transient(self):
        import urllib.parse
        captured = []
        expected = {"revision": "e"*64, "event_id": "a"*64,
                    "source_timestamp": "2026-11-26T13:40:00.000Z", "payload_hash": "b"*64}
        class Connection:
            def request(self, method, path, **kwargs):
                captured.append((method, path, kwargs))
            def getresponse(self):
                return SimpleNamespace(status=405)
            def close(self):
                pass
        with self.assertRaises(OSError):
            self.controller.measurement_receipt(self.config["endpoint"], 5, "f"*64,
                                                expected, self.probe, connect=lambda *a, **k: Connection())
        method, path, kwargs = captured[0]
        self.assertEqual(method, "GET")
        self.assertNotIn("body", kwargs)
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(path).query)
        self.assertEqual(query["receipt_only"], ["1"])
        self.assertEqual(query["router_id"], ["5"])
        self.assertEqual(query["payload_hash"], [expected["payload_hash"]])

    def test_missing_stale_receipt_is_read_only_retry_until_restored(self):
        self.failure = "lost_ack"
        with self.assertRaises(OSError):
            self.collect()
        pending = next((self.state/"router-measurements").iterdir())
        saved = pending.read_bytes()
        self.now += self.controller.datetime.resolution * 660000000
        self.failure = None
        captured = []
        status = 404
        committed = self.committed_receipt

        class Connection:
            def request(self, method, path, **kwargs):
                captured.append((method, path, kwargs))

            def getresponse(self):
                return SimpleNamespace(status=status,
                                       read=lambda _: json.dumps(committed).encode())

            def close(self):
                pass

        def lookup(endpoint, inv, token, expected, probe):
            return self.controller.measurement_receipt(
                endpoint, inv, token, expected, probe, connect=lambda *a, **k: Connection())

        self.receipt = lookup
        for _ in range(2):
            with self.assertRaises(OSError):
                self.collect()
            self.assertEqual(pending.read_bytes(), saved)
            self.assertEqual(list((self.state/"router-measurements").iterdir()), [pending])
            self.assertEqual(len(self.reads), 1)
            self.assertEqual(len(self.sends), 1)
        status = 200
        self.controller = load("oracle-host-controller")
        self.assertEqual(self.collect(), "replayed")
        self.assertEqual(len(captured), 3)
        self.assertTrue(all(method == "GET" and "body" not in kwargs
                            for method, _, kwargs in captured))
        self.assertTrue(all(path == captured[0][1] for _, path, _ in captured))
        self.assertEqual(len(self.reads), 1)
        self.assertEqual(len(self.sends), 1)
        self.assertEqual(list((self.state/"router-measurements").iterdir()), [])

    def test_authoritative_missing_receipt_archives_exact_pending_without_reposting(self):
        self.failure = "lost_ack"
        with self.assertRaises(OSError):
            self.collect()
        pending = next((self.state/"router-measurements").iterdir())
        saved = pending.read_bytes()
        original = self.committed_receipt
        negative = {k: v for k, v in original.items() if k != "accepted_metrics"}
        negative.update(success=False, receipt_state="not_retained", error="Exact receipt not retained")
        self.now += self.controller.datetime.resolution * 660000000
        self.failure = None
        captured = []
        reply = {**negative, "device_id": 8}
        class Connection:
            def request(self, method, path, **kwargs):
                captured.append((method, path, kwargs))

            def getresponse(self):
                return SimpleNamespace(status=404, read=lambda _: json.dumps(reply).encode())

            def close(self):
                pass

        def lookup(endpoint, inv, token, expected, probe):
            return self.controller.measurement_receipt(
                endpoint, inv, token, expected, probe, connect=lambda *a, **k: Connection())

        self.receipt = lookup
        with self.assertRaises(OSError):
            self.collect()
        self.assertEqual(pending.read_bytes(), saved)
        self.assertEqual(len(self.sends), 1)
        reply = negative
        archive = pending.with_name(pending.name + ".unconfirmed." + original["event_id"])
        # Simulate a crash after linking, before unlinking the original.
        os.link(pending, archive)
        self.controller = load("oracle-host-controller")
        self.assertEqual(self.collect(), "archived")
        self.assertFalse(pending.exists())
        self.assertEqual(archive.read_bytes(), saved)
        self.assertEqual(stat.S_IMODE(archive.stat().st_mode), 0o600)
        self.assertEqual(len(self.reads), 1)
        self.assertEqual(len(self.sends), 1)
        self.assertTrue(all(method == "GET" and "body" not in kwargs for method, _, kwargs in captured))
        self.assertEqual(self.collect(), "collected")
        self.assertEqual(len(self.reads), 2)
        self.assertEqual(len(self.sends), 2)
        self.assertNotEqual(self.sends[0], self.sends[1])
        self.assertEqual(archive.read_bytes(), saved)

    def test_long_outage_uses_exact_receipt_not_expired_post(self):
        self.failure = "lost_ack"
        with self.assertRaises(OSError):
            self.collect()
        self.now += self.controller.datetime.resolution * 660000000
        self.failure = None
        self.controller = load("oracle-host-controller")
        self.assertEqual(self.collect(), "replayed")
        self.assertEqual(len(self.reads), 1)
        self.assertEqual(len(self.sends), 1)
        self.assertEqual(self.receipt_sends, [self.committed_receipt])
        self.assertEqual(list((self.state/"router-measurements").iterdir()), [])
        self.assertEqual(self.collect(), "collected")
        self.assertEqual(len(self.reads), 2)

    def test_crash_before_pending_publication_recovers_original_sample(self):
        self.failure = "outage"
        with self.assertRaises(OSError):
            self.collect()
        file = next((self.state/"router-measurements").iterdir())
        raw = file.read_bytes()
        file.rename(file.with_name(file.name + ".staging"))
        self.failure = None
        self.controller = load("oracle-host-controller")
        self.assertEqual(self.collect(), "replayed")
        self.assertEqual(len(self.reads), 1)
        self.assertEqual(self.sends[0], self.sends[1])
        self.assertEqual(list((self.state/"router-measurements").iterdir()), [])
        self.assertNotIn(b"PRIVATE-PASSWORD", raw)

    def test_durable_measurement_identity_rejects_coerced_ids(self):
        self.failure = "outage"
        with self.assertRaises(OSError):
            self.collect()
        pending = next((self.state/"router-measurements").iterdir())
        original = pending.read_bytes()
        self.failure = None
        for staged in (False, True):
            path = pending
            if staged:
                path = pending.with_name(pending.name + ".staging")
                pending.rename(path)
            for key in ("router_id", "telemetry_router_id", "device_id"):
                with self.subTest(staged=staged, key=key):
                    record = json.loads(original)
                    record["binding"][key] = float(record["binding"][key])
                    path.write_text(json.dumps(record))
                    saved = path.read_bytes()
                    with self.assertRaisesRegex(ValueError, "observation scope changed"):
                        self.collect()
                    self.assertEqual(path.read_bytes(), saved)
                    self.assertEqual(len(self.reads), 1)
                    self.assertEqual(len(self.sends), 1)
            path.write_bytes(original)
            if staged:
                path.rename(pending)
        self.assertEqual(self.collect(), "replayed")
        self.assertEqual(len(self.reads), 1)
        self.assertEqual(self.sends[0], self.sends[1])
        self.assertEqual(list((self.state/"router-measurements").iterdir()), [])

    def test_incomplete_stage_is_preserved_without_repoll(self):
        self.failure = "outage"
        with self.assertRaises(OSError):
            self.collect()
        file = next((self.state/"router-measurements").iterdir())
        stage = file.with_name(file.name + ".staging")
        file.rename(stage)
        stage.write_bytes(b"{")
        self.failure = None
        with self.assertRaises(ValueError):
            self.collect()
        self.assertEqual(stage.read_bytes(), b"{")
        self.assertEqual(len(self.reads), 1)
        self.assertEqual(len(self.sends), 1)

    def test_missing_opt_in_and_changed_revision_never_poll(self):
        self.config["allow_router_collection"] = False
        with self.assertRaises(ValueError):
            self.collect()
        self.config["allow_router_collection"] = True
        self.grant["test_revision"] = "c"*64
        with self.assertRaises(ValueError):
            self.collect()
        self.assertEqual(self.reads, [])
        self.assertEqual(self.sends, [])

    def test_public_plain_and_unpinned_path_cannot_collect(self):
        for bad in ({"expected_routerboard_serial": None},
                    {"host": "8.8.8.8", "transport": "api", "access_mode": "dst_nat",
                     "private_route_confirmed": None, "source_restriction_confirmed": True,
                     "public_plain_api_confirmed": True}):
            before_item, before_grant = dict(self.item), dict(self.grant)
            self.item.update(bad); self.grant.update(bad)
            with self.assertRaises(ValueError):
                self.collect()
            self.item, self.grant = before_item, before_grant
        self.assertEqual(self.reads, [])
        self.assertEqual(self.sends, [])

    def test_explicit_ping_target_and_exact_grant(self):
        target = "192.0.2.9"
        self.descriptor["ping_target"] = target
        self.grant["ping_target"] = "192.0.2.10"
        with self.assertRaises(ValueError):
            self.collect()
        self.assertEqual(self.reads, [])
        self.grant["ping_target"] = target
        original = self.read
        def dynamic_read(router, ip, ca, ping, **kwargs):
            self.assertEqual(router["ping_target"], target)
            result = original(router, ip, ca, ping, **kwargs)
            result["ping"]["target"] = target
            return result
        self.read = dynamic_read
        self.assertEqual(self.collect(), "collected")
        self.assertEqual(len(self.reads), 1)
        self.assertEqual(self.probe.strict_json(self.sends[0])["ping"]["target"], target)

    def test_invalid_explicit_ping_target_never_polls(self):
        for target in ("127.0.0.1", "224.0.0.1", "192.0.02.9", "192.0.2.256", "192.0.2.9\n"):
            self.descriptor["ping_target"] = self.grant["ping_target"] = target
            with self.assertRaises(ValueError):
                self.collect()
        self.assertEqual(self.reads, [])
        self.assertEqual(self.sends, [])

    def test_terminal_receipt_mismatch_retains_and_blocks(self):
        self.failure = "bad_ack"
        with self.assertRaises(self.controller.MeasurementRejected):
            self.collect()
        self.failure = None
        with self.assertRaises(ValueError):
            self.collect()
        self.assertEqual(len(self.reads), 1)
        self.assertEqual(len(self.sends), 1)
        self.assertEqual(len(list((self.state/"router-measurements").iterdir())), 2)

    def test_expired_and_revised_pending_data_are_not_rewritten(self):
        self.failure = "outage"
        with self.assertRaises(OSError):
            self.collect()
        file = next((self.state/"router-measurements").iterdir())
        saved = file.read_bytes()
        self.failure = None
        self.descriptor["revision"] = "b"*64
        self.grant["revision"] = "b"*64
        with self.assertRaises(ValueError):
            self.collect()
        self.descriptor["revision"] = "e"*64
        self.grant["revision"] = "e"*64
        self.now += self.controller.datetime.resolution * 600000000
        with self.assertRaises(ValueError):
            self.collect()
        self.assertEqual(file.read_bytes(), saved)
        self.assertEqual(len(self.reads), 1)
        self.assertEqual(len(self.sends), 1)
        self.assertEqual(len(self.receipt_sends), 1)
        self.assertTrue(file.with_name(file.name + ".blocked").exists())
        with self.assertRaises(ValueError):
            self.collect()
        self.assertEqual(len(self.receipt_sends), 1)

    def test_terminal_grant_in_existing_host_cycle_and_opt_in(self):
        def manifest(endpoint, token, query, probe):
            self.assertEqual(query.get("collections"), 1 if self.config["allow_router_collection"] else None)
            return {"success": True, "version": "a"*64, "generation": "c"*64,
                    "routers": [self.item], "next_cursor": None,
                    "collection_active": False, "erp_ingest_verified": False}
        def receipt(endpoint, inv, token, body=None):
            self.assertIsNone(body)
            return {"success": True, "router_id": inv, "telemetry_router_id": 9,
                    "revision": self.item["revision"], "result": "passed",
                    "collection_active": False, "erp_ingest_verified": False}
        def cycle():
            return self.controller.cycle(self.config, "d"*64, "a"*64, self.probe,
                         manifest=manifest, request=receipt, run=self.read, measurement_fetch=self.fetch,
                         measurement_send=self.send, state_root=self.state, clock=lambda: self.now)
        self.config["allow_router_collection"] = False
        self.assertEqual(cycle()["passed"], 1)
        self.assertEqual(self.reads, [])
        self.config["allow_router_collection"] = True
        result = cycle()
        self.assertEqual(result["measurements_committed"], 1)
        self.assertEqual(result["measurements_unavailable"], 0)
        self.assertEqual(len(self.reads), 1)


class ManagementJournalTests(unittest.TestCase):
    def setUp(self):
        self.controller = load("oracle-host-controller")
        self.probe = load("oracle-api-ssl-probe")
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.endpoint = policy()["endpoint"]
        self.claim = {"attempt": "a"*64, "revision": "b"*64}
        self.command = {"id": 7, "customer_id": 11, "control_version": 3,
                        "username": "fixture-customer", "password": "", "service": "pppoe",
                        "profile": "", "profile_warning": "", "enabled": False, "force_password": False}
        self.router = {"allow_pppoe_changes": True, "erp_inventory_router_id": 5,
                       "telemetry_router_id": 9, "transport": "api", "port": 2207,
                       "access_mode": "private", "private_route_confirmed": True,
                       "expected_routerboard_serial": "FIXTURE-123"}
        self.executions, self.acks, self.permits = [], [], []
        self.fail_ack = False
        self.bad_ack = False
        self.crash = False
        self.authorized = True
        self.probe.execute_pppoe_sync = self.execute

    def execute(self, router, ip, ca, credential, command, authorize, *, consume_authorization, state_only):
        self.assertIs(state_only, True)
        self.executions.append(command["id"])
        self.assertTrue(authorize())
        self.assertTrue(consume_authorization())
        self.assertTrue(authorize())
        if self.crash:
            raise SystemExit("fixture interrupted after device I/O")
        return {"id": 7, "control_version": 3, "success": True, "outcome": "verified",
                "password": "PRIVATE-PASSWORD", "username": "fixture-customer"}

    def ack(self, record):
        self.acks.append(copy.deepcopy(record))
        if self.fail_ack:
            raise OSError("fixture lost ACK")
        if self.bad_ack:
            record["binding"]["telemetry_router_id"] = 10
        return record

    def run_claim(self):
        return self.controller.execute_claim_once(
            self.root, self.endpoint, 5, 9, self.claim, self.command, self.router,
            "10.2.3.4", None, ("fixture-user", "PRIVATE-CREDENTIAL"), self.probe,
            lambda binding: binding if self.authorized else {}, self.ack,
            consume_authorization=self.permit)

    def permit(self, binding):
        self.permits.append(copy.deepcopy(binding))
        return binding if len(self.permits) == 1 else {}

    def assert_no_secret(self):
        for path in (self.root/"router-management").iterdir():
            for secret in (b"PRIVATE-PASSWORD", b"PRIVATE-CREDENTIAL", b"fixture-customer"):
                self.assertNotIn(secret, path.read_bytes())

    def test_lost_ack_restarts_without_executing_again(self):
        self.fail_ack = True
        with self.assertRaises(OSError):
            self.run_claim()
        self.controller = load("oracle-host-controller")
        self.fail_ack = False
        self.authorized = False
        self.assertEqual(self.run_claim()["outcome"], "verified")
        self.assertEqual(self.run_claim()["outcome"], "verified")
        self.assertEqual(self.executions, [7])
        self.assertEqual(len(self.acks), 2)
        self.assertEqual(self.acks[0], self.acks[1])
        self.assertEqual(len(self.permits), 1)
        self.assert_no_secret()

    def test_interrupted_after_intent_is_uncertain_and_never_reexecuted(self):
        self.crash = True
        with self.assertRaises(SystemExit):
            self.run_claim()
        self.controller = load("oracle-host-controller")
        self.crash = False
        self.assertEqual(self.run_claim()["outcome"], "write_outcome_unconfirmed")
        self.assertEqual(self.executions, [7])
        self.assert_no_secret()
        self.claim["attempt"] = "c"*64
        with self.assertRaises(ValueError):
            self.run_claim()
        self.assertEqual(self.executions, [7])

    def test_denied_or_wrong_router_never_executes(self):
        self.authorized = False
        with self.assertRaises(ValueError):
            self.run_claim()
        self.authorized = True
        self.router["telemetry_router_id"] = 10
        with self.assertRaises(ValueError):
            self.run_claim()
        self.assertEqual(self.executions, [])
        self.assertEqual(self.acks, [])

    def test_callback_cannot_mutate_journal_path(self):
        self.permit = lambda binding: (binding["path"].update(port=65535) or binding)
        result = self.run_claim()
        self.assertEqual(result["outcome"], "write_outcome_unconfirmed")
        self.assertEqual(self.acks[0]["binding"]["path"]["port"], 2207)
        self.assertEqual(self.run_claim()["outcome"], "write_outcome_unconfirmed")
        self.assertEqual(self.executions, [7])

    def test_concurrent_controller_does_not_report_false_uncertainty(self):
        original = self.probe.execute_pppoe_sync

        def concurrent(router, ip, ca, credential, command, authorize, *, consume_authorization, state_only):
            # Intent already fsynced, but first write has not finished.
            with self.assertRaisesRegex(ValueError, "management journal busy"):
                self.run_claim()
            self.assertEqual(self.acks, [])
            return original(router, ip, ca, credential, command, authorize,
                            consume_authorization=consume_authorization, state_only=state_only)

        self.probe.execute_pppoe_sync = concurrent
        self.assertEqual(self.run_claim()["outcome"], "verified")
        self.assertEqual(self.executions, [7])
        self.assertEqual(len(self.acks), 1)
        self.assertEqual(self.run_claim()["outcome"], "verified")
        self.assertEqual(len(self.acks), 1)
        self.assert_no_secret()

    def test_concurrent_ack_recovery_does_not_publish_second_receipt(self):
        original = self.ack

        def concurrent_ack(record):
            with self.assertRaisesRegex(ValueError, "management journal busy"):
                self.run_claim()
            return original(record)

        self.ack = concurrent_ack
        self.assertEqual(self.run_claim()["outcome"], "verified")
        self.assertEqual(self.executions, [7])
        self.assertEqual(len(self.acks), 1)
        self.assert_no_secret()

    def test_changed_username_or_state_cannot_reuse_journal(self):
        self.fail_ack = True
        with self.assertRaises(OSError):
            self.run_claim()
        self.fail_ack = False
        for field, value in (("username", "other-customer"), ("enabled", True)):
            with self.subTest(field=field):
                old = self.command[field]
                self.command[field] = value
                with self.assertRaisesRegex(ValueError, "management claim changed"):
                    self.run_claim()
                self.command[field] = old
        self.assertEqual(self.executions, [7])
        self.assertEqual(self.run_claim()["outcome"], "verified")
        self.assertEqual(self.acks[0]["binding"]["desired_state"], "off")
        self.assertEqual(len(self.acks[0]["binding"]["username_hash"]), 64)
        self.assert_no_secret()

    def test_exact_management_ack_transport_and_retained_errors(self):
        self.run_claim()
        record = self.acks[0]
        calls = []
        response = {"status": 200, "raw": self.controller.wire_bytes(record)}
        class Connection:
            def __init__(self, host, **kwargs):
                calls.append(("connect", host, kwargs))
            def request(self, method, path, **kwargs):
                calls.append((method, path, kwargs))
            def getresponse(self):
                class Response:
                    status = response["status"]
                    def read(self, limit):
                        return response["raw"][:limit]
                return Response()
            def close(self):
                calls.append(("close",))
        def send(value=record, key="c"*64, attempt="d"*64):
            return self.controller.management_ack_post(self.endpoint, key, attempt, value,
                                                       self.probe, connect=Connection)
        self.assertEqual(send(), record)
        self.assertEqual(calls[1][0:2], ("POST", "/api/nms/agent-config?collector=oracle-router&router_id=5&management_ack=1"))
        headers = calls[1][2]["headers"]
        self.assertEqual(headers["Authorization"], "Bearer " + "c"*64)
        self.assertEqual(headers["X-Oracle-Attempt-Token"], "d"*64)
        self.assertNotIn(b"fixture-customer", calls[1][2]["body"])
        self.assertNotIn(b"PRIVATE-", calls[1][2]["body"])
        self.assertEqual(calls[-1], ("close",))
        before = len(calls)
        for bad in (dict(record, password="fixture"), dict(record, binding=dict(record["binding"], endpoint="https://other.invalid/api/nms/agent-config"))):
            with self.assertRaises(ValueError):
                send(bad)
        with self.assertRaises(ValueError):
            send(key="d"*64)
        self.assertEqual(len(calls), before)
        for status in (302, 403, 409, 429, 503):
            response["status"] = status
            with self.assertRaises(OSError if status in (429, 503) else ValueError):
                send()
            self.assertEqual(calls[-1], ("close",))
        response["status"] = 200
        for raw in (b"{}", b"x"*4097, self.controller.wire_bytes(dict(record, extra=True))):
            response["raw"] = raw
            with self.assertRaises(ValueError):
                send()
            self.assertEqual(calls[-1], ("close",))
        response["raw"] = self.controller.wire_bytes(record)
        self.assertEqual(send(), record)
        self.assertEqual(self.executions, [7])

    def test_unconsumed_terminal_resolution_is_exact_and_not_success(self):
        self.run_claim()
        record = copy.deepcopy(self.acks[0])
        record["result"].update(success=False, outcome="write_outcome_unconfirmed")
        terminal = copy.deepcopy(record)
        terminal["result"]["outcome"] = "rejected_before_write"
        resolution = {"resolution": "unconsumed_permit", "terminal": terminal}
        self.assertEqual(self.controller.management_ack_result(record, resolution,
                         allow_resolution=True), terminal["result"])
        with self.assertRaises(ValueError):
            self.controller.management_ack_result(record, resolution)
        for bad in (dict(resolution, resolution="unknown"), dict(resolution, extra=True),
                    dict(resolution, terminal=dict(terminal, binding=dict(terminal["binding"], router_id=99))),
                    dict(resolution, terminal=dict(terminal, result=dict(terminal["result"], success=True)))):
            with self.assertRaises(ValueError):
                self.controller.management_ack_result(record, bad, allow_resolution=True)
        with self.assertRaises(ValueError):
            self.controller.management_ack_result(self.acks[0], resolution, allow_resolution=True)
        response = {"status": 409, "raw": self.controller.wire_bytes(resolution)}
        class Connection:
            def __init__(self, *args, **kwargs): pass
            def request(self, *args, **kwargs): pass
            def getresponse(self):
                class Response:
                    status = response["status"]
                    def read(self, limit): return response["raw"][:limit]
                return Response()
            def close(self): pass
        def send():
            return self.controller.management_ack_post(self.endpoint, "c"*64, "d"*64,
                                                       record, self.probe, connect=Connection)
        self.assertEqual(send(), resolution)
        response["status"] = 200
        with self.assertRaises(ValueError):
            send()
        response["status"] = 409
        response["raw"] = self.controller.wire_bytes(record)
        with self.assertRaises(ValueError):
            send()
        self.assertEqual(self.executions, [7])

    def test_exact_management_authorization_transport_fails_closed(self):
        self.run_claim()
        binding = self.acks[0]["binding"]
        calls = []
        response = {"status": 200, "raw": self.controller.wire_bytes(binding)}
        class Connection:
            def __init__(self, host, **kwargs):
                calls.append(("connect", host, kwargs))
            def request(self, method, path, **kwargs):
                calls.append((method, path, kwargs))
            def getresponse(self):
                class Response:
                    status = response["status"]
                    def read(self, limit):
                        return response["raw"][:limit]
                return Response()
            def close(self):
                calls.append(("close",))
        def send(mode="check", value=binding, key="c"*64, attempt="d"*64):
            return self.controller.management_authorization_post(self.endpoint, key, attempt,
                value, mode, self.probe, connect=Connection)
        for mode in ("check", "consume"):
            self.assertEqual(send(mode), binding)
            self.assertEqual(calls[-2][0:2], ("POST", "/api/nms/agent-config?collector=oracle-router&router_id=5&management_authorize="+mode))
            self.assertEqual(self.probe.strict_json(calls[-2][2]["body"]), binding)
            self.assertEqual(calls[-2][2]["headers"]["X-Oracle-Attempt-Token"], "d"*64)
        before = len(calls)
        for mode, value, key in (("retry", binding, "c"*64), ("check", dict(binding, extra=True), "c"*64),
                ("check", dict(binding, endpoint="https://other.invalid/api/nms/agent-config"), "c"*64),
                ("check", binding, "d"*64)):
            with self.assertRaises(ValueError):
                send(mode, value, key)
        self.assertEqual(len(calls), before)
        for status in (302, 403, 409, 429, 503):
            response["status"] = status
            before = len(calls)
            with self.assertRaises(OSError if status in (429, 503) else ValueError):
                send("consume")
            self.assertEqual(len(calls)-before, 3)
        response["status"] = 200
        for raw in (b"{}", b"x"*4097, self.controller.wire_bytes(dict(binding, extra=True))):
            response["raw"] = raw
            with self.assertRaises(ValueError):
                send("consume")
        self.assertEqual(self.executions, [7])

    def exact_delivery(self):
        username = self.command["username"]
        username_hash = self.controller.hashlib.sha256(("oracle-pppoe-state-v1\n" +
                         self.claim["attempt"] + "\n" + username).encode("utf-8")).hexdigest()
        return {"binding": {"endpoint": self.endpoint, "router_id": 5, "telemetry_router_id": 9,
                "command_id": 7, "customer_id": 11, "control_version": 3, **self.claim,
                "desired_state": "off", "username_hash": username_hash,
                "path": {"ip": "10.2.3.4", "port": 2207, "transport": "api", "access_mode": "private",
                         "tls_server_name": None, "serial": "FIXTURE-123"}},
                "username": username, "attempt_token": "d"*64}

    def delivered(self, delivery):
        return self.controller.execute_delivered_claim(
            self.root, self.endpoint, delivery, self.router, "10.2.3.4", None,
            ("fixture-user", "PRIVATE-CREDENTIAL"), "c"*64, self.probe)

    def test_native_delivery_exact_check_consume_and_ack_only_retry(self):
        delivery = self.exact_delivery()
        modes = []
        def authorize(endpoint, key, attempt, binding, mode, probe):
            self.assertEqual((endpoint, key, attempt), (self.endpoint, "c"*64, "d"*64))
            self.assertEqual(binding, delivery["binding"])
            modes.append(mode)
            return binding
        self.fail_ack = True
        with patch.object(self.controller, "management_authorization_post", side_effect=authorize), \
             patch.object(self.controller, "management_ack_post",
                          side_effect=lambda endpoint, key, attempt, record, probe: self.ack(record)):
            with self.assertRaises(OSError):
                self.delivered(delivery)
            self.assertEqual(modes, ["check", "check", "consume", "check"])
            self.fail_ack = False
            self.assertEqual(self.delivered(delivery)["outcome"], "verified")
            self.assertEqual(self.delivered(delivery)["outcome"], "verified")
        self.assertEqual(modes, ["check", "check", "consume", "check"])
        self.assertEqual(self.executions, [7])
        self.assertEqual(len(self.acks), 2)
        self.assertEqual(self.acks[0], self.acks[1])
        self.assert_no_secret()

    def test_native_delivery_mismatched_intent_never_touches_router_or_journal(self):
        delivery = self.exact_delivery()
        changes = [dict(delivery, username="other-customer"), dict(delivery, password="not-allowed"),
                   dict(delivery, binding=dict(delivery["binding"], telemetry_router_id=10)),
                   dict(delivery, binding=dict(delivery["binding"], path=dict(delivery["binding"]["path"], port=65535))),
                   dict(delivery, binding=dict(delivery["binding"], username_hash="e"*64)),
                   dict(delivery, attempt_token="c"*64)]
        with patch.object(self.controller, "management_authorization_post") as authorize, \
             patch.object(self.controller, "management_ack_post") as ack:
            for changed in changes:
                with self.subTest(changed=changed):
                    with self.assertRaises(ValueError):
                        self.delivered(changed)
            authorize.assert_not_called()
            ack.assert_not_called()
        self.assertFalse((self.root/"router-management").exists())
        self.assertEqual(self.executions, [])

    def test_native_delivery_lost_consume_never_replays(self):
        delivery = self.exact_delivery()
        modes = []
        def authorize(endpoint, key, attempt, binding, mode, probe):
            modes.append(mode)
            if mode == "consume":
                raise OSError("fixture lost consume response")
            return binding
        with patch.object(self.controller, "management_authorization_post", side_effect=authorize), \
             patch.object(self.controller, "management_ack_post",
                          side_effect=lambda endpoint, key, attempt, record, probe: self.ack(record)):
            self.assertEqual(self.delivered(delivery)["outcome"], "write_outcome_unconfirmed")
            self.assertEqual(self.delivered(delivery)["outcome"], "write_outcome_unconfirmed")
        self.assertEqual(modes, ["check", "check", "consume"])
        self.assertEqual(self.executions, [7])
        self.assertEqual(len(self.acks), 1)

    def test_builtin_ack_transport_retries_receipt_only(self):
        def run():
            return self.controller.execute_claim_once(
                self.root, self.endpoint, 5, 9, self.claim, self.command, self.router,
                "10.2.3.4", None, ("fixture-user", "PRIVATE-CREDENTIAL"), self.probe,
                lambda binding: binding, None, consume_authorization=self.permit,
                installation_token="c"*64, attempt_token="d"*64)
        self.fail_ack = True
        with patch.object(self.controller, "management_ack_post", side_effect=lambda endpoint, key, attempt, record, probe: self.ack(record)):
            with self.assertRaises(OSError):
                run()
            self.fail_ack = False
            self.assertEqual(run()["outcome"], "verified")
        self.assertEqual(self.executions, [7])
        self.assertEqual(self.acks[0], self.acks[1])
        self.assert_no_secret()

    def test_retained_ack_credential_is_private_bound_and_removed_after_receipt(self):
        def run():
            return self.controller.execute_claim_once(
                self.root, self.endpoint, 5, 9, self.claim, self.command, self.router,
                "10.2.3.4", None, ("fixture-user", "PRIVATE-CREDENTIAL"), self.probe,
                lambda binding: binding, None, consume_authorization=self.permit,
                installation_token="c"*64, attempt_token="d"*64)
        self.fail_ack = True
        with patch.object(self.controller, "management_ack_post",
                          side_effect=lambda endpoint, key, attempt, record, probe: self.ack(record)):
            with self.assertRaises(OSError):
                run()
        directory = self.root/"router-management"
        sidecars = list(directory.glob("*.credential"))
        self.assertEqual(len(sidecars), 1)
        self.assertEqual(sidecars[0].stat().st_mode & 0o777, 0o600)
        self.assertNotIn(b"c"*64, sidecars[0].read_bytes())
        self.assertIn(b"d"*64, sidecars[0].read_bytes())
        for path in directory.iterdir():
            if path != sidecars[0]:
                self.assertNotIn(b"d"*64, path.read_bytes())
        self.controller = load("oracle-host-controller")
        self.command.clear()
        self.router.clear()
        self.probe.execute_pppoe_sync = lambda *a, **kw: self.fail("receipt retry performed device I/O")
        def send(endpoint, key, token, record, probe):
            self.assertEqual(key, "c"*64)
            self.assertEqual(token, "d"*64)
            return self.ack(record)
        def retry(key="c"*64, token=None):
            return self.controller.retry_management_receipt(
                self.root, self.endpoint, 5, 7, self.claim["attempt"], key, token, self.probe,
                send=send)
        with self.assertRaisesRegex(ValueError, "credential mismatch"):
            retry("e"*64)
        with self.assertRaisesRegex(ValueError, "credential mismatch"):
            retry(token="e"*64)
        self.assertEqual(len(self.acks), 1)
        self.fail_ack = False
        self.assertEqual(retry()["outcome"], "verified")
        self.assertEqual(list(directory.glob("*.credential")), [])
        self.assertEqual(self.executions, [7])
        self.assertEqual(len(self.acks), 2)
        self.assertEqual(self.acks[0], self.acks[1])
        self.assert_no_secret()

    def retry_receipt(self, attempt=None):
        return self.controller.retry_management_receipt(
            self.root, self.endpoint, 5, 7, attempt or self.claim["attempt"],
            "c"*64, "d"*64, self.probe,
            send=lambda endpoint, key, token, record, probe: self.ack(record))

    def test_receipt_only_after_credential_or_grant_revocation(self):
        self.fail_ack = True
        with self.assertRaises(OSError):
            self.run_claim()
        self.controller = load("oracle-host-controller")
        self.fail_ack = False
        self.authorized = False
        self.command.clear()
        self.router.clear()
        self.probe.execute_pppoe_sync = lambda *a, **kw: self.fail("receipt retry performed device I/O")
        with self.assertRaisesRegex(ValueError, "binding changed"):
            self.retry_receipt("e"*64)
        self.assertEqual(len(self.acks), 1)
        self.assertEqual(self.retry_receipt()["outcome"], "verified")
        self.assertEqual(self.retry_receipt()["outcome"], "verified")
        self.assertEqual(self.executions, [7])
        self.assertEqual(len(self.acks), 2)
        self.assertEqual(self.acks[0], self.acks[1])
        self.assert_no_secret()

    def test_receipt_only_recovers_interrupted_intent(self):
        self.crash = True
        with self.assertRaises(SystemExit):
            self.run_claim()
        self.controller = load("oracle-host-controller")
        self.command.clear()
        self.router.clear()
        self.probe.execute_pppoe_sync = lambda *a, **kw: self.fail("receipt retry performed device I/O")
        self.fail_ack = True
        with self.assertRaises(OSError):
            self.retry_receipt()
        self.fail_ack = False
        self.assertEqual(self.retry_receipt()["outcome"], "write_outcome_unconfirmed")
        self.assertEqual(self.executions, [7])
        self.assertEqual(self.acks[0], self.acks[1])
        self.assert_no_secret()

    def test_receipt_only_does_not_create_missing_intent(self):
        with self.assertRaisesRegex(ValueError, "missing intent"):
            self.retry_receipt()
        self.assertEqual(list((self.root/"router-management").iterdir()), [])
        self.assertEqual(self.acks, [])
        self.assertEqual(self.executions, [])

    def test_interrupted_credential_publication_recovers_uncertainty_without_write(self):
        delivery = self.exact_delivery()
        original = self.controller.persist_pending
        def interrupt(fd, name, value):
            if name.endswith(".json"):
                raise SystemExit("fixture interrupted before intent publication")
            return original(fd, name, value)
        def authorize(endpoint, key, attempt, binding, mode, probe):
            self.assertEqual(mode, "check")
            return binding
        with patch.object(self.controller, "management_authorization_post", side_effect=authorize), \
             patch.object(self.controller, "persist_pending", side_effect=interrupt):
            with self.assertRaises(SystemExit):
                self.delivered(delivery)
        self.assertEqual(self.executions, [])
        self.controller = load("oracle-host-controller")
        with patch.object(self.controller, "management_authorization_post") as check:
            with self.assertRaisesRegex(ValueError, "receipt recovery required"):
                self.delivered(delivery)
            check.assert_not_called()
        def send(endpoint, key, attempt, record, probe):
            self.assertEqual((endpoint, key, attempt), (self.endpoint, "c"*64, "d"*64))
            return self.ack(record)
        self.fail_ack = True
        counts = self.controller.resume_management_receipts(
            self.root, self.endpoint, "c"*64, self.probe, send=send)
        self.assertEqual(counts["management_receipts_deferred"], 1)
        self.fail_ack = False
        counts = self.controller.resume_management_receipts(
            self.root, self.endpoint, "c"*64, self.probe, send=send)
        self.assertEqual(counts["management_receipts_acked"], 1)
        self.assertEqual(self.acks[0], self.acks[1])
        self.assertEqual(self.acks[0]["result"]["outcome"], "write_outcome_unconfirmed")
        self.assertEqual(self.executions, [])
        self.assertEqual(list((self.root/"router-management").glob("*.credential")), [])
        self.assert_no_secret()

    def test_late_unconsumed_resolution_retains_original_and_never_replays(self):
        delivery = self.exact_delivery()
        original = self.controller.persist_pending
        def interrupt(fd, name, value):
            if name.endswith(".json"):
                raise SystemExit("fixture interrupted before intent publication")
            return original(fd, name, value)
        with patch.object(self.controller, "management_authorization_post",
                          side_effect=lambda endpoint,key,attempt,binding,mode,probe: binding), \
             patch.object(self.controller, "persist_pending", side_effect=interrupt):
            with self.assertRaises(SystemExit):
                self.delivered(delivery)
        self.controller = load("oracle-host-controller")
        responses = []
        def send(endpoint, key, attempt, record, probe):
            self.assertEqual(record["result"]["outcome"], "write_outcome_unconfirmed")
            terminal = copy.deepcopy(record)
            terminal["result"]["outcome"] = "rejected_before_write"
            responses.append({"resolution": "unconsumed_permit", "terminal": terminal})
            return responses[-1]
        counts = self.controller.resume_management_receipts(self.root, self.endpoint, "c"*64,
                                                            self.probe, send=send)
        self.assertEqual(counts["management_receipts_acked"], 1)
        state = self.root/"router-management"
        result = json.loads(next(state.glob("*.result")).read_text())
        self.assertEqual(result["result"]["outcome"], "write_outcome_unconfirmed")
        self.assertEqual(json.loads(next(state.glob("*.acked")).read_text()), responses[0])
        self.assertEqual(list(state.glob("*.credential")), [])
        with patch.object(self.controller, "management_authorization_post") as authorize, \
             patch.object(self.controller, "management_ack_post") as ack:
            self.assertEqual(self.delivered(delivery)["outcome"], "rejected_before_write")
            authorize.assert_not_called()
            ack.assert_not_called()
        self.assertEqual(self.executions, [])
        self.assert_no_secret()

    def test_credential_only_wrong_key_and_legacy_sidecar_remain_fenced(self):
        binding = self.exact_delivery()["binding"]
        name = hashlib.sha256(self.controller.wire_bytes([self.endpoint, 5, 7])).hexdigest() + ".json"
        with self.controller.measurement_directory(self.root, "router-management") as fd:
            self.controller.retained_management_token(fd, name, binding, "c"*64, "d"*64,
                                                      self.probe, create=True)
        with patch.object(self.controller, "management_ack_post") as send:
            counts = self.controller.resume_management_receipts(self.root, self.endpoint, "e"*64, self.probe)
            self.assertEqual(counts["management_receipts_deferred"], 1)
            send.assert_not_called()
        sidecar = self.root/"router-management"/(name+".credential")
        record = json.loads(sidecar.read_text())
        record.pop("binding")
        sidecar.write_text(json.dumps(record))
        with patch.object(self.controller, "management_ack_post") as send:
            counts = self.controller.resume_management_receipts(self.root, self.endpoint, "c"*64, self.probe)
            self.assertEqual(counts["management_receipts_deferred"], 1)
            send.assert_not_called()
        self.assertFalse((self.root/"router-management"/name).exists())
        self.assertEqual(self.executions, [])
        self.assertEqual(self.acks, [])

    def test_host_cycle_recovers_retained_receipt_before_manifest(self):
        self.fail_ack = True
        with patch.object(self.controller, "management_ack_post",
                          side_effect=lambda endpoint, key, attempt, record, probe: self.ack(record)):
            with self.assertRaises(OSError):
                self.controller.execute_claim_once(
                    self.root, self.endpoint, 5, 9, self.claim, self.command, self.router,
                    "10.2.3.4", None, ("fixture-user", "PRIVATE-CREDENTIAL"), self.probe,
                    lambda binding: binding, None, consume_authorization=self.permit,
                    installation_token="c"*64, attempt_token="d"*64)
        self.controller = load("oracle-host-controller")
        self.command.clear()
        self.router.clear()
        self.probe.execute_pppoe_sync = lambda *a, **kw: self.fail("receipt recovery performed device I/O")
        def send(endpoint, key, attempt, record, probe):
            self.assertEqual((endpoint, key, attempt), (self.endpoint, "c"*64, "d"*64))
            return self.ack(record)
        def manifest(*args):
            self.assertEqual(len(self.acks), 2)
            raise OSError("fixture manifest unavailable")
        self.fail_ack = False
        with self.assertRaises(OSError):
            self.controller.cycle(policy(), "c"*64, "b"*64, self.probe,
                                  manifest=manifest, state_root=self.root, management_send=send)
        self.assertEqual(self.executions, [7])
        self.assertEqual(self.acks[0], self.acks[1])
        self.assertEqual(list((self.root/"router-management").glob("*.credential")), [])
        self.assertEqual(self.controller.resume_management_receipts(
            self.root, self.endpoint, "c"*64, self.probe, send=send)["management_receipts_pending"], 0)
        self.assertEqual(len(self.acks), 2)

    def test_receipt_discovery_is_bounded_and_does_not_create_missing_state(self):
        counts = self.controller.resume_management_receipts(self.root, self.endpoint, "c"*64, self.probe)
        self.assertEqual(counts, {"management_receipts_pending": 0, "management_receipts_acked": 0,
                                 "management_receipts_deferred": 0})
        self.assertFalse((self.root/"router-management").exists())
        with self.controller.measurement_directory(self.root, "router-management") as fd:
            for i in range(6):
                name = hashlib.sha256(self.controller.wire_bytes([self.endpoint, 5, i+1])).hexdigest() + ".json"
                self.controller.persist_pending(fd, name, {"binding": {"endpoint": self.endpoint,
                    "router_id": 5, "command_id": i+1, "attempt": "a"*64}})
                self.controller.persist_pending(fd, name + ".credential", {"fixture": True})
        with patch.object(self.controller, "retry_management_receipt", side_effect=OSError("fixture outage")) as retry:
            counts = self.controller.resume_management_receipts(self.root, self.endpoint, "c"*64, self.probe)
        self.assertEqual(counts, {"management_receipts_pending": 6, "management_receipts_acked": 0,
                                 "management_receipts_deferred": 6})
        self.assertEqual(retry.call_count, 4)
        self.assertEqual(len(list((self.root/"router-management").glob("*.credential"))), 6)

    def test_receipt_recovery_clears_only_already_published_staging_aliases(self):
        self.fail_ack = True
        delivery = self.exact_delivery()
        with patch.object(self.controller, "management_authorization_post",
                          side_effect=lambda endpoint,key,attempt,binding,mode,probe: (
                              self.permit(binding) if mode == "consume" else binding)), \
             patch.object(self.controller, "management_ack_post",
                          side_effect=lambda endpoint,key,attempt,record,probe: self.ack(record)):
            with self.assertRaises(OSError):
                self.delivered(delivery)
        state = self.root/"router-management"
        intent = next(state.glob("*.json"))
        for suffix in ("", ".result", ".credential"):
            final = state/(intent.name + suffix)
            os.link(final, final.with_name(final.name + ".staging"))
        self.controller = load("oracle-host-controller")
        self.fail_ack = False
        counts = self.controller.resume_management_receipts(
            self.root, self.endpoint, "c"*64, self.probe,
            send=lambda endpoint,key,attempt,record,probe: self.ack(record))
        self.assertEqual(counts["management_receipts_acked"], 1)
        self.assertEqual(self.acks[0], self.acks[1])
        self.assertEqual(self.executions, [7])
        self.assertEqual(list(state.glob("*.staging")), [])
        self.assertEqual(list(state.glob("*.credential")), [])
        self.assert_no_secret()

    def test_published_ack_alias_recovery_never_resends_or_replays(self):
        delivery = self.exact_delivery()
        original = self.controller.persist_pending
        def interrupt(fd, name, value):
            original(fd, name, value)
            if name.endswith(".acked"):
                os.link(name, name + ".staging", src_dir_fd=fd, dst_dir_fd=fd)
                raise SystemExit("fixture interrupted after ACK publication")
        with patch.object(self.controller, "management_authorization_post",
                          side_effect=lambda endpoint,key,attempt,binding,mode,probe: (
                              self.permit(binding) if mode == "consume" else binding)), \
             patch.object(self.controller, "management_ack_post",
                          side_effect=lambda endpoint,key,attempt,record,probe: self.ack(record)), \
             patch.object(self.controller, "persist_pending", side_effect=interrupt):
            with self.assertRaises(SystemExit):
                self.delivered(delivery)
        self.controller = load("oracle-host-controller")
        state = self.root/"router-management"
        counts = self.controller.resume_management_receipts(
            self.root, self.endpoint, "c"*64, self.probe,
            send=lambda *args: self.fail("published ACK was resent"))
        self.assertEqual(counts["management_receipts_acked"], 1)
        self.assertEqual(self.executions, [7])
        self.assertEqual(len(self.acks), 1)
        self.assertEqual(list(state.glob("*.staging")), [])
        self.assertEqual(list(state.glob("*.credential")), [])
        self.assert_no_secret()

    def test_receipt_discovery_retains_staging_and_unreadable_state(self):
        with patch.object(Path, "lstat", side_effect=PermissionError("fixture")):
            counts = self.controller.resume_management_receipts(self.root, self.endpoint, "c"*64, self.probe)
        self.assertEqual(counts["management_receipts_deferred"], 1)
        name = hashlib.sha256(self.controller.wire_bytes([self.endpoint, 5, 7])).hexdigest() + ".json"
        with self.controller.measurement_directory(self.root, "router-management") as fd:
            self.controller.persist_pending(fd, name, {"binding": {"endpoint": self.endpoint,
                "router_id": 5, "command_id": 7, "attempt": "a"*64}})
            self.controller.persist_pending(fd, name + ".credential", {"fixture": True})
            self.controller.persist_pending(fd, name + ".credential.staging", {"fixture": True})
        with patch.object(self.controller, "retry_management_receipt") as retry:
            counts = self.controller.resume_management_receipts(self.root, self.endpoint, "c"*64, self.probe)
        retry.assert_not_called()
        self.assertEqual(counts, {"management_receipts_pending": 1, "management_receipts_acked": 0,
                                 "management_receipts_deferred": 1})

    def test_mismatched_ack_never_reexecutes(self):
        self.bad_ack = True
        with self.assertRaises(ValueError):
            self.run_claim()
        self.bad_ack = False
        self.assertEqual(self.run_claim()["outcome"], "verified")
        self.assertEqual(self.executions, [7])
        self.assertEqual(len(self.acks), 2)


class LauncherTests(unittest.TestCase):
    def setUp(self):
        self.launcher = load("oracle-host-launcher")
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.state = Path(self.temp.name) / "state"
        self.state.mkdir(mode=0o700)
        self.bootstrap = Path(self.temp.name) / "bootstrap"
        self.bootstrap.mkdir(mode=0o700)
        self.old = bundle()
        for entry in self.old["files"]:
            (self.bootstrap / entry["name"]).write_text(entry["content"])
        (self.bootstrap / "bundle.json").write_text(json.dumps(self.old))
        # Test root is owned by the test user. Production still requires UID0
        # for immutable bootstrap, and the service UID for writable state.
        self.launcher.ROOT_UID = os.geteuid()

    def test_systemd_private_state_link_and_read_only_credential_mode(self):
        parent = Path(self.temp.name) / "var/lib"
        private = parent / "private"
        private.mkdir(parents=True, mode=0o755)
        target = private / "jupiterbd-oracle-host"
        target.mkdir(mode=0o700)
        visible = parent / "jupiterbd-oracle-host"
        visible.symlink_to("private/jupiterbd-oracle-host", target_is_directory=True)
        self.launcher.VISIBLE_STATE, self.launcher.PRIVATE_STATE = visible, target
        # DynamicUser must never traverse /var/lib/private directly. Its
        # private parent is root-only on a real systemd host.
        original_secure_path = self.launcher.secure_path
        def deny_direct_private_access(path, **kwargs):
            if path == private or path == target:
                raise PermissionError("DynamicUser cannot traverse /var/lib/private")
            return original_secure_path(path, **kwargs)
        with patch.object(self.launcher, "secure_path", side_effect=deny_direct_private_access):
            self.assertEqual(self.launcher.state_directory(visible), visible)
        # Even with a correctly named systemd link, reject an unsafe target.
        target.chmod(0o777)
        with self.assertRaisesRegex(ValueError, "unsafe systemd state directory"):
            self.launcher.state_directory(visible)
        target.chmod(0o700)
        visible.unlink()
        visible.symlink_to(self.bootstrap, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "unexpected systemd state link target"):
            self.launcher.state_directory(visible)
        credential = Path(self.temp.name) / "host.json"
        credential.write_text(json.dumps(policy()))
        credential.chmod(0o400)
        self.assertEqual(credential.stat().st_mode & 0o077, 0)
        controller = load("oracle-host-controller")
        self.assertEqual(controller.policy(json.loads(credential.read_text()), load("oracle-api-ssl-probe")), policy())

    def test_systemd_credential_acl_is_exact_and_local_group_read_is_rejected(self):
        controller = load("oracle-host-controller")
        directory = Path("/run/credentials/jupiterbd-oracle-host.service")
        source = directory / "host.json"
        uid = 61123
        undefined = 0xffffffff
        entries = [(1, 4, undefined), (2, 4, uid), (4, 0, undefined),
                   (16, 4, undefined), (32, 0, undefined)]

        def acl(items):
            return struct.pack("<I" + "HHI" * len(items), 2, *(v for e in items for v in e))

        for module in (self.launcher, controller):
            with self.subTest(module=module.__name__):
                info = SimpleNamespace(st_mode=stat.S_IFREG | 0o440, st_size=300, st_uid=0)
                with patch.dict(os.environ, {"CREDENTIALS_DIRECTORY": str(directory)}), \
                     patch.object(module.os, "geteuid", return_value=uid), \
                     patch.object(module.os, "getxattr", return_value=acl(entries)) as xattr:
                    self.assertTrue(module.private_credential_mode(source, info, 123))
                    xattr.assert_called_with(123, "system.posix_acl_access")
                    self.assertFalse(module.private_credential_mode(source, SimpleNamespace(st_mode=stat.S_IFREG | 0o600, st_size=300, st_uid=uid+1), 123))
                    self.assertFalse(module.private_credential_mode(Path("/tmp/host.json"), info, 123))
                    for bad in ([(1, 4, undefined), (2, 4, uid + 1), *entries[2:]],
                                [*entries[:2], (4, 4, undefined), *entries[3:]],
                                [*entries[:4], (32, 4, undefined)],
                                [*entries[:3], (8, 4, 123), *entries[3:]],
                                [*entries[:3], (16, 6, undefined), entries[4]]):
                        xattr.return_value = acl(bad)
                        self.assertFalse(module.private_credential_mode(source, info, 123))
                    xattr.return_value = acl(entries)
                    with patch.dict(os.environ, {"CREDENTIALS_DIRECTORY": "/tmp"}):
                        self.assertFalse(module.private_credential_mode(source, info, 123))
                    xattr.side_effect = OSError("ACL unavailable")
                    self.assertFalse(module.private_credential_mode(source, info, 123))
                    info.st_uid = uid
                    self.assertFalse(module.private_credential_mode(source, info, 123))
                    info.st_mode = stat.S_IFREG | 0o444
                    self.assertFalse(module.private_credential_mode(source, info, 123))
                local = Path(self.temp.name) / (module.__name__ + "-local-host.json")
                module.ROOT_UID = os.geteuid()
                local.write_bytes(b"{}")
                for mode in (0o400, 0o600):
                    local.chmod(mode)
                    self.assertEqual(module.read_host_policy(local), b"{}")
                local.chmod(0o440)
                with self.assertRaises(ValueError):
                    module.read_host_policy(local)
                local.chmod(0o400)
                link = local.with_suffix(".link")
                link.symlink_to(local)
                try:
                    with self.assertRaises(OSError):
                        module.read_host_policy(link)
                finally:
                    link.unlink()

    def test_systemd_credential_0440_startup_accepts_only_managed_acl(self):
        directory = Path("/run/credentials/jupiterbd-oracle-host.service")
        credential = directory / "host.json"
        uid, undefined = 61123, 0xffffffff
        raw_acl = struct.pack("<I" + "HHI" * 5, 2, 1, 4, undefined,
                              2, 4, uid, 4, 0, undefined,
                              16, 4, undefined, 32, 0, undefined)
        local = Path(self.temp.name) / "startup-policy.json"
        local.write_text(json.dumps(policy()))
        local.chmod(0o400)
        real_open = os.open
        for mode, path, expected_stage in (
                (0o440, credential, "credential_environment"),
                (0o440, Path("/tmp/host.json"), "credential_file"),
                (0o460, credential, "credential_file"),
                (0o444, credential, "credential_file")):
            with self.subTest(mode=oct(mode), path=path):
                argv = ["launcher", "--config", str(path), "--state", str(self.state),
                        "--bootstrap", str(self.bootstrap)]
                output = io.StringIO()
                with patch.object(self.launcher.sys, "argv", argv), \
                     patch.dict(os.environ, {"JUPITER_ORACLE_CONFIG_TOKEN": "invalid",
                                             "CREDENTIALS_DIRECTORY": str(directory)}), \
                     patch.object(self.launcher.os, "open", side_effect=lambda p, flags: real_open(local, flags)), \
                     patch.object(self.launcher.os, "fstat", return_value=SimpleNamespace(
                         st_mode=stat.S_IFREG | mode, st_size=300, st_uid=0)), \
                     patch.object(self.launcher.os, "geteuid", return_value=uid), \
                     patch.object(self.launcher.os, "getxattr", return_value=raw_acl), \
                     redirect_stdout(output), self.assertRaises(SystemExit) as stopped:
                    self.launcher.main()
                self.assertEqual(stopped.exception.code, 2)
                record = json.loads(output.getvalue())
                self.assertEqual(record["startup_stage"], expected_stage)
                self.assertEqual(record["error_category"], "invalid_value")

    def test_managed_state_link_supports_atomic_adoption_and_rollback(self):
        parent = Path(self.temp.name) / "var/lib"
        private = parent / "private"
        private.mkdir(parents=True, mode=0o755)
        target = private / "jupiterbd-oracle-host"
        target.mkdir(mode=0o700)
        visible = parent / "jupiterbd-oracle-host"
        visible.symlink_to("private/jupiterbd-oracle-host", target_is_directory=True)
        self.launcher.VISIBLE_STATE, self.launcher.PRIVATE_STATE = visible, target
        state = self.launcher.state_directory(visible)
        candidate = bundle("\n# managed state fixture\n")
        result = self.launcher.tick(policy(), "/fixture/host.json", "d" * 64, state, self.bootstrap,
                                    fetch=self.fetch(candidate), check=lambda _: None, run=lambda *_: True)
        self.assertEqual(result["version"], candidate["version"])
        self.assertEqual(self.launcher.pointer(state)["current"], candidate["version"])
        result = self.launcher.tick(policy(), "/fixture/host.json", "d" * 64, state, self.bootstrap,
                                    fetch=self.fetch(candidate), check=lambda _: None,
                                    run=lambda p, c, v: v == self.old["version"])
        self.assertEqual(result["state"], "rolled_back")
        self.assertEqual(self.launcher.pointer(state)["current"], self.old["version"])
        alias = parent / "unmanaged"
        alias.symlink_to(target, target_is_directory=True)
        with self.assertRaises(ValueError):
            self.launcher.atomic(alias / "unmanaged.json", b"no")
        self.assertFalse((target / "unmanaged.json").exists())

    def test_startup_failures_emit_only_bounded_stage_and_category(self):
        credential = Path(self.temp.name) / "host.json"
        credential.write_text(json.dumps(policy()))
        credential.chmod(0o400)
        argv = ["launcher", "--config", str(credential), "--state", str(self.state),
                "--bootstrap", str(self.bootstrap)]
        cases = [
            ("credential_file", "not_found", "", None),
            ("credential_environment", "invalid_value", "invalid-PRIVATE_TOKEN", None),
            ("state_directory", "permission_denied", "d" * 64, PermissionError("PRIVATE_PATH")),
            ("lock_file", "io_error", "d" * 64, OSError("PRIVATE_PATH")),
            ("lock_acquire", "lock_busy", "d" * 64, BlockingIOError("PRIVATE_PATH")),
        ]
        for stage, category, token, error in cases:
            with self.subTest(stage=stage):
                args = argv.copy()
                if stage == "credential_file":
                    args[2] += ".missing"
                stdout = io.StringIO()
                real_open = os.open
                def open_with_lock_fixture(path, *flags, **kwargs):
                    if Path(path).name == "host.lock":
                        if stage == "lock_file":
                            raise error
                        return 123
                    return real_open(path, *flags, **kwargs)
                with patch.object(self.launcher.sys, "argv", args), \
                     patch.dict(os.environ, {"JUPITER_ORACLE_CONFIG_TOKEN": token}), \
                     patch.object(self.launcher, "state_directory", return_value=self.state,
                                  side_effect=error if stage == "state_directory" else None), \
                     patch.object(self.launcher.os, "open", side_effect=open_with_lock_fixture), \
                     patch.object(self.launcher.fcntl, "flock",
                                  side_effect=error if stage == "lock_acquire" else None), \
                     redirect_stdout(stdout), self.assertRaises(SystemExit) as failed:
                    self.launcher.main()
                self.assertEqual(failed.exception.code, 2)
                self.assertEqual(json.loads(stdout.getvalue()), {
                    "state": "invalid_or_duplicate_host_setup", "startup_stage": stage,
                    "error_category": category, "collection_active": False})
                self.assertNotIn("PRIVATE", stdout.getvalue())

    def fetch(self, candidate):
        def request(config, token, query):
            self.assertEqual(token, "d" * 64)
            return {"success": True, "version": candidate["version"]} if "host_manifest" in query else {"success": True, "bundle": candidate}
        return request

    def test_valid_update_selftests_then_atomic_adoption(self):
        candidate = bundle("\n# approved update fixture\n")
        called = []
        result = self.launcher.tick(policy(), "/fixture/host.json", "d" * 64, self.state, self.bootstrap,
                                    fetch=self.fetch(candidate), run=lambda path, config, version: called.append(version) or True)
        self.assertEqual(result["version"], candidate["version"])
        self.assertEqual(called, [candidate["version"]])
        saved = self.launcher.pointer(self.state)
        self.assertEqual(saved, {"current": candidate["version"], "previous": self.old["version"]})
        self.assertEqual(self.launcher.checked_directory(self.state / "versions" / candidate["version"]), candidate["version"])

    def test_failed_update_rolls_back_and_does_not_retry_rejected_version(self):
        candidate = bundle("\n# failing update fixture\n")
        calls = []
        def run(path, config, version):
            calls.append(version)
            return version == self.old["version"]
        result = self.launcher.tick(policy(), "/fixture/host.json", "d" * 64, self.state, self.bootstrap,
                                    fetch=self.fetch(candidate), check=lambda _: None, run=run)
        self.assertEqual(result["state"], "rolled_back")
        self.assertEqual(calls, [candidate["version"], self.old["version"]])
        calls.clear()
        self.launcher.tick(policy(), "/fixture/host.json", "d" * 64, self.state, self.bootstrap,
                           fetch=self.fetch(candidate), check=lambda _: self.fail("retested rejected update"), run=run)
        self.assertEqual(calls, [self.old["version"]])

    def test_failure_after_adoption_falls_back_to_bootstrap_across_restarts(self):
        candidate = bundle("\n# adopted update fixture\n")
        self.launcher.tick(policy(), "/fixture/host.json", "d" * 64, self.state, self.bootstrap,
                           fetch=self.fetch(candidate), check=lambda _: None, run=lambda *_: True)
        run = lambda path, config, version: version == self.old["version"]
        result = self.launcher.tick(policy(), "/fixture/host.json", "d" * 64, self.state, self.bootstrap,
                                    fetch=self.fetch(candidate), check=lambda _: None, run=run)
        self.assertEqual(result["state"], "rolled_back")
        again = self.launcher.tick(policy(), "/fixture/host.json", "d" * 64, self.state, self.bootstrap,
                                   fetch=self.fetch(candidate), check=lambda _: None, run=run)
        self.assertEqual(again["version"], self.old["version"])

    def test_offline_restart_preserves_adopted_bundle_until_erp_recovers(self):
        candidate = bundle("\n# adopted before outage fixture\n")
        self.launcher.tick(policy(), "/fixture/host.json", "d" * 64,
                           self.state, self.bootstrap, fetch=self.fetch(candidate),
                           check=lambda _: None, run=lambda *_: True)
        saved = (self.state / "active.json").read_bytes()
        self.launcher = load("oracle-host-launcher")
        self.launcher.ROOT_UID = os.geteuid()
        calls = []
        def unavailable(*args):
            raise OSError("fixture ERP outage")
        def run(path, config, version):
            self.assertEqual(path, self.state / "versions" / candidate["version"])
            calls.append(version)
            return True
        for fetch in (unavailable, self.fetch(candidate)):
            result = self.launcher.tick(
                policy(), "/fixture/host.json", "d" * 64, self.state,
                self.bootstrap, fetch=fetch, check=lambda _: self.fail("unexpected bundle staging"),
                run=run)
            self.assertEqual(result["version"], candidate["version"])
            self.assertFalse(result["collection_active"])
            self.assertEqual((self.state / "active.json").read_bytes(), saved)
        self.assertEqual(calls, [candidate["version"], candidate["version"]])

    def test_hash_path_duplicate_and_size_rejected(self):
        candidates = []
        bad = bundle(); bad["files"][0]["content"] += "tampered"; candidates.append(bad)
        bad = bundle(); bad["files"][0]["name"] = "../root.py"; candidates.append(bad)
        bad = bundle(); bad["files"].append(copy.deepcopy(bad["files"][0])); candidates.append(bad)
        bad = bundle(); bad["files"][0]["content"] = "x" * (self.launcher.MAX_FILE_BYTES + 1); candidates.append(bad)
        for bad in candidates:
            with self.assertRaises(ValueError):
                self.launcher.validate_bundle(bad)
        calls = []
        result = self.launcher.tick(policy(), "/fixture/host.json", "d" * 64, self.state, self.bootstrap,
                                    fetch=self.fetch(candidates[0]), run=lambda p, c, v: calls.append(v) or True)
        self.assertEqual(result["version"], self.old["version"])
        self.assertEqual(calls, [self.old["version"]])

    def test_safe_future_source_addition_and_no_arbitrary_entrypoint(self):
        candidate = bundle()
        content = "# Future approved capability helper.\n"
        candidate["files"].append({"name": "approved-helper.py", "sha256": hashlib.sha256(content.encode()).hexdigest(), "content": content})
        candidate["files"].sort(key=lambda f: f["name"])
        candidate["version"] = hashlib.sha256("".join(f["name"] + ":" + f["sha256"] + "\n" for f in candidate["files"]).encode()).hexdigest()
        self.launcher.validate_bundle(candidate)
        candidate["entrypoint"] = "approved-helper.py"
        with self.assertRaises(ValueError):
            self.launcher.validate_bundle(candidate)

    def test_symlink_state_and_failed_selftest_preserve_bootstrap(self):
        (self.state / "versions").symlink_to(self.bootstrap, target_is_directory=True)
        with self.assertRaises(ValueError):
            self.launcher.stage_bundle(self.state, bundle("\n# new\n"))
        (self.state / "versions").unlink()
        def failed(_):
            raise ValueError("offline check failed")
        result = self.launcher.tick(policy(), "/fixture/host.json", "d" * 64, self.state, self.bootstrap,
                                    fetch=self.fetch(bundle("\n# new\n")), check=failed, run=lambda *_: True)
        self.assertEqual(result["version"], self.old["version"])
        self.assertFalse((self.state / "active.json").exists())

    def test_redirect_is_not_followed_or_given_bearer_at_another_origin(self):
        calls = []
        class Connection:
            def __init__(self, host, **kwargs): calls.append(host)
            def request(self, method, path, headers): calls.append((method, path, headers))
            def getresponse(self): return type("Response", (), {"status": 302})()
            def close(self): pass
        with self.assertRaises(ValueError):
            self.launcher.request(policy(), "d" * 64, {"host_bundle": 1}, connect=Connection)
        self.assertEqual(calls[0], "erp.example.net")
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[1][2]["Authorization"], "Bearer " + "d" * 64)


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.installer = load("oracle-host-install")
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.installer.ROOT, self.installer.OWNER_UID = self.root, os.geteuid()
        ca = self.root / "etc/ssl/certs/ca-certificates.crt"
        ca.parent.mkdir(parents=True, mode=0o755)
        shutil.copyfile("/etc/ssl/certs/ca-certificates.crt", ca)
        ca.chmod(0o644)
        self.commands, self.enabled, self.active, self.dropins = [], False, False, ""
        self.installer.systemctl = self.systemctl
        self.payload = {"origin": "https://erp.example.net", "oracle_key": "a" * 64,
                        "key_from_existing_host_required": False,
                        "policy": {"private_networks": ["10.0.0.0/8"], "allow_public_api_ssl": True},
                        "launcher": (SCRIPTS / "oracle-host-launcher.py").read_text(), "bundle": bundle()}

    def systemctl(self, *args, required=True):
        self.commands.append(args)
        if args[0] == "--version": return 0, "systemd 255 (fixture)"
        if args[0] == "show":
            if "--property=DropInPaths" in args: return 0, self.dropins
            return 0, self.installer.UNIT_PATH if self.installer.disk(self.installer.UNIT_PATH).exists() else ""
        if args[0] == "is-enabled": return (0, "enabled") if self.enabled else (1, "disabled")
        if args[0] == "is-active": return (0, "active") if self.active else (3, "inactive")
        if args[0] == "enable": self.enabled = True
        if args[0] in ("start", "restart"): self.active = True
        return 0, ""

    def put(self, name, raw, mode=0o600):
        path = self.installer.disk(name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
        path.chmod(mode)
        return path

    def snapshot(self):
        return {str(p.relative_to(self.root)): p.read_bytes() for p in self.root.rglob("*") if p.is_file() and not p.is_symlink()}

    def assert_blocked(self, reason):
        before = self.snapshot()
        with self.assertRaisesRegex(self.installer.InstallError, reason):
            self.installer.install(self.payload)
        self.assertEqual(self.snapshot(), before)
        self.assertFalse(any(c[0] in ("start", "restart", "enable", "daemon-reload") for c in self.commands))

    def test_install_is_private_idempotent_and_only_starts_selected_service(self):
        sentinels = {"/etc/systemd/system/jupiterbd-oracle-runner.service": b"receiver untouched\n",
                     "/etc/jupiterbd/olt-agent.json": b"existing olt\n", "/etc/jupiterbd/switch-agent.json": b"existing switch\n"}
        for name, content in sentinels.items(): self.put(name, content)
        output = io.StringIO()
        with redirect_stdout(output), redirect_stderr(output):
            result = self.installer.install(self.payload)
        self.assertEqual(result["service"], "active")
        self.assertFalse(result["collection_active"])
        for name in (self.installer.CONFIG, self.installer.ENV, self.installer.RECEIPT):
            self.assertEqual(self.installer.disk(name).stat().st_mode & 0o777, 0o600)
        config = json.loads(self.installer.disk(self.installer.CONFIG).read_text())
        self.assertNotIn("routers", config)
        unit = self.installer.disk(self.installer.UNIT_PATH).read_text()
        self.assertIn("DynamicUser=yes", unit)
        self.assertIn("LoadCredential=host.json:", unit)
        self.assertIn("ProtectSystem=strict", unit)
        self.assertNotIn(self.payload["oracle_key"], unit + output.getvalue() + json.dumps(result))
        self.assertTrue(all(c[1] == self.installer.UNIT for c in self.commands if c[0] in ("start", "restart", "enable")))
        self.commands.clear()
        before = self.snapshot()
        result = self.installer.install(self.payload)
        self.assertEqual(result["setup"], "unchanged")
        self.assertFalse(any(c[0] in ("start", "restart", "enable", "daemon-reload") for c in self.commands))
        self.assertEqual(self.snapshot(), before)
        for name, content in sentinels.items(): self.assertEqual(self.installer.disk(name).read_bytes(), content)

    def test_public_plain_policy_update_preserves_existing_key_and_network_policy(self):
        self.installer.install(self.payload)
        config_path = self.installer.disk(self.installer.CONFIG)
        before = json.loads(config_path.read_text())
        key_before = self.installer.disk(self.installer.ENV).read_bytes()
        self.payload["policy"].update(allow_public_plain_api=True, private_networks=["192.168.0.0/16"], allow_public_api_ssl=False)
        self.installer.install(self.payload)
        self.assertEqual(json.loads(config_path.read_text()), {**before, "allow_public_plain_api": True})
        self.assertEqual(self.installer.disk(self.installer.ENV).read_bytes(), key_before)
        self.payload["policy"]["allow_public_plain_api"] = False
        self.installer.install(self.payload)
        self.assertEqual(json.loads(config_path.read_text()), {**before, "allow_public_plain_api": False})

    def test_protected_collection_policy_update_preserves_existing_host_and_read_only(self):
        self.installer.install(self.payload)
        config_path = self.installer.disk(self.installer.CONFIG)
        before = json.loads(config_path.read_text())
        key_before = self.installer.disk(self.installer.ENV).read_bytes()
        self.payload["policy"].update(allow_router_collection=True, private_networks=["192.168.0.0/16"], allow_public_api_ssl=False)
        enabled = self.installer.install(self.payload)
        self.assertEqual(json.loads(config_path.read_text()), {**before, "allow_router_collection": True})
        self.assertTrue(enabled["collection_policy_enabled"])
        self.assertFalse(enabled["collection_active"])
        self.assertEqual(self.installer.disk(self.installer.ENV).read_bytes(), key_before)
        self.payload["policy"].update(allow_router_collection=False)
        disabled = self.installer.install(self.payload)
        self.assertEqual(json.loads(config_path.read_text()), {**before, "allow_router_collection": False})
        self.assertFalse(disabled["collection_policy_enabled"])
        self.assertEqual(self.installer.disk(self.installer.ENV).read_bytes(), key_before)
        self.payload["policy"].pop("allow_router_collection")
        self.payload["policy"].update(private_networks=before["private_networks"],allow_public_api_ssl=before["allow_public_api_ssl"])
        self.assertEqual(self.installer.install(self.payload)["setup"], "unchanged")
        self.assertFalse(json.loads(config_path.read_text())["allow_router_collection"])
        self.payload["policy"]["allow_router_collection"] = "true"
        self.commands.clear()
        self.assert_blocked("invalid_global_policy")

    def test_fresh_collection_opt_in_does_not_enable_public_plain_or_writes(self):
        self.payload["policy"]["allow_router_collection"] = True
        result = self.installer.install(self.payload)
        config = json.loads(self.installer.disk(self.installer.CONFIG).read_text())
        self.assertTrue(result["collection_policy_enabled"])
        self.assertFalse(result["collection_active"])
        self.assertTrue(config["allow_router_collection"])
        self.assertFalse(config["allow_pppoe_changes"])
        self.assertFalse(config.get("allow_public_plain_api", False))
        self.assertEqual(config["mode"], "read-only")

    def test_existing_different_key_is_never_overwritten(self):
        self.put(self.installer.ENV, ("JUPITER_ORACLE_CONFIG_TOKEN=" + "b" * 64 + "\n").encode())
        self.assert_blocked("existing_key_differs_no_rotation_performed")

    def test_legacy_reuses_existing_key_without_prompt(self):
        raw = ("# retained comment\nJUPITER_ORACLE_CONFIG_TOKEN=" + "b" * 64 + "\n").encode()
        self.put(self.installer.ENV, raw)
        self.payload.update(oracle_key=None, key_from_existing_host_required=True)
        self.installer.hidden_legacy_key = lambda: self.fail("unexpected key prompt")
        self.installer.install(self.payload)
        self.assertEqual(self.installer.disk(self.installer.ENV).read_bytes(), raw)

    def test_legacy_missing_key_has_one_hidden_prompt(self):
        self.payload.update(oracle_key=None, key_from_existing_host_required=True)
        prompts = []
        self.installer.hidden_legacy_key = lambda: prompts.append(True) or "c" * 64
        self.installer.install(self.payload)
        self.assertEqual(prompts, [True])
        self.assertEqual(self.installer.disk(self.installer.ENV).read_text(), "JUPITER_ORACLE_CONFIG_TOKEN=" + "c" * 64 + "\n")

    def test_symlink_key_and_unknown_service_are_rejected_before_writes(self):
        elsewhere = self.put("/elsewhere", b"untouched")
        self.installer.disk(self.installer.ENV).parent.mkdir(parents=True, exist_ok=True)
        self.installer.disk(self.installer.ENV).symlink_to(elsewhere)
        self.assert_blocked("unsafe_file_ownership_or_mode")
        self.installer.disk(self.installer.ENV).unlink()
        self.put(self.installer.UNIT_PATH, b"unknown unit", 0o644)
        self.assert_blocked("existing_unmanaged_host_setup")

    def test_legacy_sync_process_and_unit_override_require_handover(self):
        self.put("/proc/123/cmdline", b"python3\0/opt/old/oracle-api-ssl-probe.py\0--sync-test\0--watch\0")
        self.assert_blocked("existing_manual_oracle_test_requires_handover")
        self.installer.disk("/proc/123/cmdline").unlink()
        self.dropins = "/etc/systemd/system/jupiterbd-oracle-host.service.d/local.conf"
        self.assert_blocked("existing_unmanaged_service_or_override")

    def test_edited_owned_config_is_not_silently_overwritten(self):
        self.installer.install(self.payload)
        self.installer.disk(self.installer.CONFIG).write_text('{"manual":"edit"}')
        self.commands.clear()
        self.assert_blocked("existing_host_setup_changed_outside_installer")

    def test_unmanaged_state_is_not_adopted_or_chowned(self):
        self.put("/var/lib/jupiterbd-oracle-host/unrelated.txt", b"preserve another installation")
        self.assert_blocked("existing_unmanaged_host_state")

    def test_managed_state_accepts_only_exact_systemd_private_link(self):
        self.installer.install(self.payload)
        private = self.installer.disk("/var/lib/private/jupiterbd-oracle-host")
        private.mkdir(parents=True, mode=0o700)
        visible = self.installer.disk("/var/lib/jupiterbd-oracle-host")
        visible.symlink_to("private/jupiterbd-oracle-host", target_is_directory=True)
        self.commands.clear()
        self.assertEqual(self.installer.install(self.payload)["setup"], "unchanged")
        visible.unlink()
        visible.symlink_to(self.root / "etc", target_is_directory=True)
        self.commands.clear()
        self.assert_blocked("unexpected_systemd_state_link")

    def test_policy_or_origin_injection_cannot_become_commands(self):
        for origin in ("http://erp.example.net", "https://a.example/@evil", "https://u:p@erp.example.net", "https://erp.example.net\n$(touch /tmp/pwn)"):
            with self.subTest(origin=origin):
                self.payload["origin"] = origin
                self.assert_blocked("invalid_erp_origin")
        self.payload["origin"] = "https://erp.example.net"
        self.payload["policy"]["private_networks"] = ["0.0.0.0/0"]
        self.assert_blocked("private_network_outside_approved_classes")


if __name__ == "__main__":
    unittest.main(verbosity=2)
