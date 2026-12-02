#!/usr/bin/env python3
"""Synthetic CPE executor acceptance: no device, ACS, or production network access."""
import copy
from datetime import datetime, timezone
import importlib.util
import json
from pathlib import Path
import socket
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch
from uuid import uuid4

SOURCE = Path(__file__).resolve().parent / "mikrotik" / "collector-node.py"
spec = importlib.util.spec_from_file_location("customer_router_collector", SOURCE)
node = importlib.util.module_from_spec(spec)
spec.loader.exec_module(node)


def iso(stamp):
    return datetime.fromtimestamp(stamp, timezone.utc).isoformat().replace("+00:00", "Z")


class AcsFixture:
    def __init__(self):
        self.now = 1800000000.0
        self.calls = []
        self.refresh = True
        self.status = 200
        self.pending = True
        self.cancel_error = False
        self.raise_write = False
        self.reboot_return = False
        self.return_needs_uptime = False
        self.metadata_writable = True
        self.task_id = "a" * 24
        self.serial = "SERIAL-001"
        self.device = "AABBCC-CPE-SERIAL-001"
        self.ssid_path = "Device.WiFi.SSID.1.SSID"
        self.password_path = "Device.WiFi.AccessPoint.1.Security.KeyPassphrase"
        self.policy = node.cpe_policy({"customer_router_support": {
            "enabled": True, "acs_urls": ["https://acs.example.test/nbi"],
            "reboot_verify_seconds": 15, "request_timeout_seconds": 5, "task_timeout_ms": 2000}})
        self.cpe = {"session_id": str(uuid4()), "profile_revision": 1, "device_id": self.device,
                    "expected_serial": self.serial, "expected_manufacturer": "TP-Link",
                    "expected_product_class": "TestCPE", "acs": {"url": "https://acs.example.test/nbi",
                    "username": "fixture-user", "password": "ACS-SECRET-DO-NOT-LOG"},
                    "wifi": {"ssid_path": self.ssid_path, "password_path": self.password_path}}
        self.document = {"_id": self.device, "_deviceId": {"_SerialNumber": self.serial,
                         "_Manufacturer": "TP-Link", "_ProductClass": "TestCPE"},
                         "_lastInform": iso(self.now - 60), "Device": {"DeviceInfo": {},
                         "WiFi": {"SSID": {"1": {"SSID": {"_writable": True}}},
                                  "AccessPoint": {"1": {"Security": {"KeyPassphrase": {"_writable": True}}}}}}}
        for name, value in {"SerialNumber": self.serial, "Manufacturer": "TP-Link",
                            "ProductClass": "TestCPE", "SoftwareVersion": "fixture-1", "UpTime": 4000}.items():
            self.document["Device"]["DeviceInfo"][name] = {"_value": value, "_timestamp": iso(self.now - 60)}

    def job(self, operation="cpe-inspect"):
        return {"id": str(uuid4()), "lease": str(uuid4()), "operation": operation, "target": "10",
                "expires_ms": int((self.now + 600) * 1000), "cpe": copy.deepcopy(self.cpe)}

    def authorize(self, job):
        return {"authorized": True, "expires_ms": job["expires_ms"]}

    def request(self, acs, policy, method, suffix, payload=None):
        self.calls.append((method, suffix, copy.deepcopy(payload)))
        if method == "GET" and suffix.startswith("/devices/"):
            return 200, [copy.deepcopy(self.document)]
        if method == "GET" and suffix.startswith("/tasks/"):
            return 200, [{"_id": self.task_id, "device": self.device}] if self.pending else []
        if method == "DELETE":
            if self.cancel_error:
                raise OSError("Synthetic interruption")
            self.pending = False
            return 200, None
        if method == "POST":
            if payload["name"] == "getParameterValues":
                if self.return_needs_uptime and payload["parameterNames"] == ["Device.DeviceInfo.UpTime"]:
                    self.document["Device"]["DeviceInfo"]["UpTime"]["_value"] = 1
                if self.refresh:
                    self.document["_lastInform"] = iso(self.now)
                    for value in self.document["Device"]["DeviceInfo"].values():
                        value["_timestamp"] = iso(self.now)
                return 200, {"_id": "b" * 24}
            if payload["name"] == "provisions":
                for path in (self.ssid_path, self.password_path):
                    node.cpe_parameter(self.document, path)["_writable"] = self.metadata_writable
                return 200, {"_id": "c" * 24}
            if self.raise_write:
                raise TimeoutError("Provider raw secret must never appear in outcome")
            if payload["name"] == "reboot" and self.reboot_return:
                self.document["_lastInform"] = iso(self.now + 1)
                self.document["Device"]["DeviceInfo"]["UpTime"]["_value"] = 1
            elif payload["name"] == "reboot" and self.return_needs_uptime:
                self.document["_lastInform"] = iso(self.now + 1)
            return self.status, {"_id": self.task_id}
        raise AssertionError("Unexpected synthetic request")

    def pause(self, seconds):
        self.now += seconds

    def run(self, job=None, authorize=None):
        with patch.object(node.time, "time", lambda: self.now):
            return node.cpe_execute(job or self.job(), self.policy, authorize or self.authorize,
                                    request=self.request, pause=self.pause)


class CustomerRouterExecutorTests(unittest.TestCase):
    def test_default_off_and_validated_local_policy(self):
        self.assertIsNone(node.cpe_policy({}))
        self.assertFalse(set(node.CPE_OPERATIONS) & set(node.available({})))
        valid = {"customer_router_support": {"enabled": True, "acs_urls": ["https://acs.example.test"]}}
        self.assertTrue(set(node.CPE_OPERATIONS).issubset(node.available(valid)))
        for change in ({"acs_urls": ["http://acs.example.test"]}, {"acs_urls": ["http://127.0.0.1:7557"]},
                       {"acs_urls": ["https://user:secret@acs.example.test"]}, {"concurrency": True},
                       {"concurrency": 9}, {"acs_urls": ["https://acs.example.test/../other"]},
                       {"acs_urls": ["https://acs.example.test?redirect=other"]}):
            local = {"customer_router_support": {**valid["customer_router_support"], **change}}
            with self.assertRaises(ValueError):
                node.cpe_policy(local)
            self.assertFalse(set(node.CPE_OPERATIONS) & set(node.available(local)))
        self.assertIsNotNone(node.cpe_policy({"customer_router_support": {"enabled": True,
            "acs_urls": ["http://127.0.0.1:7557"], "allow_loopback_http": True}}))

    def test_inspect_requires_live_parameter_refresh(self):
        fixture = AcsFixture()
        ok, summary, evidence = fixture.run()
        self.assertTrue(ok)
        self.assertEqual(evidence["state"], "verified")
        self.assertEqual(evidence["serial"], fixture.serial)
        self.assertTrue(evidence["capabilities"]["wifi"])
        posts = [call[2] for call in fixture.calls if call[0] == "POST"]
        self.assertEqual([task["name"] for task in posts], ["getParameterValues", "provisions"])
        self.assertNotIn(fixture.password_path, posts[0]["parameterNames"])
        self.assertEqual(posts[1]["provisions"], [["refresh", path, 1, False, "writable"]
                                                for path in (fixture.ssid_path, fixture.password_path)])
        self.assertTrue(all(task["expiry"] == iso(fixture.now + 600) for task in posts))
        projection = fixture.calls[0][1]
        self.assertIn("_writable", projection)
        self.assertNotIn("ACS-SECRET", json.dumps(evidence))
        stale = AcsFixture()
        stale.refresh = False
        with self.assertRaisesRegex(ValueError, "Fresh CPE"):
            stale.run()

    def test_identity_mismatch_fails_before_any_task(self):
        for field, value in (("SerialNumber", "OTHER-SERIAL"), ("Manufacturer", "OtherVendor"),
                             ("ProductClass", "OtherModel")):
            fixture = AcsFixture()
            fixture.document["Device"]["DeviceInfo"][field]["_value"] = value
            with self.assertRaises(ValueError):
                fixture.run(fixture.job("cpe-reboot"))
            self.assertFalse(any(call[0] == "POST" for call in fixture.calls))

    def test_published_manufacturer_aliases_are_normalized(self):
        for expected, actual in (("TP-Link", "TP-LINK TECHNOLOGIES CO., LTD."),
                                 ("Tenda", "Shenzhen Tenda Technology Co., Ltd.")):
            fixture = AcsFixture()
            fixture.cpe["expected_manufacturer"] = expected
            fixture.document["Device"]["DeviceInfo"]["Manufacturer"]["_value"] = actual
            self.assertTrue(fixture.run()[0])

    def test_wifi_changes_only_configured_writable_paths_without_secret_receipts(self):
        fixture = AcsFixture()
        job = fixture.job("cpe-wifi")
        job["cpe"]["wifi"].update(ssid="Customer WiFi", password="NEW-SECRET-123")
        ok, summary, evidence = fixture.run(job)
        self.assertTrue(ok)
        self.assertEqual(evidence["state"], "acknowledged")
        tasks = [call[2] for call in fixture.calls if call[0] == "POST"]
        self.assertEqual(tasks[-1], {"name": "setParameterValues", "expiry": iso(fixture.now + 600), "parameterValues": [
            [fixture.ssid_path, "Customer WiFi", "xsd:string"],
            [fixture.password_path, "NEW-SECRET-123", "xsd:string"]]})
        self.assertNotIn("NEW-SECRET", json.dumps([summary, evidence]))
        self.assertNotIn("Customer WiFi", json.dumps(evidence))
        for value in ("Device.ManagementServer.Password", "Device.WiFi.SSID.1.SSID"):
            with self.assertRaises(ValueError):
                node.cpe_wifi_paths({"ssid_path": fixture.ssid_path, "password_path": value})

    def test_wifi_rechecks_current_writable_metadata(self):
        fixture = AcsFixture()
        fixture.metadata_writable = False
        job = fixture.job("cpe-wifi")
        job["cpe"]["wifi"]["password"] = "NEW-SECRET-123"
        with self.assertRaisesRegex(ValueError, "not writable"):
            fixture.run(job)
        self.assertFalse(any(call[0] == "POST" and call[2]["name"] == "setParameterValues" for call in fixture.calls))

    def test_reboot_only_profile_has_no_optional_wifi_requirements(self):
        fixture = AcsFixture()
        fixture.cpe["wifi"] = {"ssid_path": "", "password_path": ""}
        del fixture.document["Device"]["DeviceInfo"]["SoftwareVersion"]
        ok, _, evidence = fixture.run()
        self.assertTrue(ok)
        self.assertFalse(evidence["capabilities"]["wifi"])
        self.assertNotIn("firmware", evidence)

    def test_revoked_or_expired_job_cannot_mutate(self):
        fixture = AcsFixture()
        job = fixture.job("cpe-reboot")
        count = 0
        def authorize(action):
            nonlocal count
            count += 1
            return {"authorized": count <= 2, "expires_ms": action["expires_ms"]}
        with self.assertRaisesRegex(ValueError, "revoked"):
            fixture.run(job, authorize)
        self.assertEqual([call[2]["name"] for call in fixture.calls if call[0] == "POST"], ["getParameterValues"])
        job["expires_ms"] = int((fixture.now - 1) * 1000)
        with self.assertRaisesRegex(ValueError, "expired"):
            fixture.run(job)

    def test_queued_task_cancelled_and_never_reported_applied(self):
        fixture = AcsFixture()
        fixture.status = 202
        ok, summary, evidence = fixture.run(fixture.job("cpe-reboot"))
        self.assertFalse(ok)
        self.assertEqual(evidence["state"], "pending_cancelled")
        self.assertIn("unconfirmed", summary)
        self.assertEqual(len([call for call in fixture.calls if call[0] == "DELETE"]), 1)
        self.assertEqual(len([call for call in fixture.calls if call[0] == "POST" and call[2]["name"] == "reboot"]), 1)
        fixture = AcsFixture()
        fixture.status, fixture.cancel_error = 202, True
        self.assertEqual(fixture.run(fixture.job("cpe-reboot"))[2]["state"], "uncertain")

    def test_disappeared_pending_task_is_ambiguous_and_not_deleted_blindly(self):
        fixture = AcsFixture()
        fixture.status, fixture.pending = 202, False
        ok, _, evidence = fixture.run(fixture.job("cpe-reboot"))
        self.assertFalse(ok)
        self.assertEqual(evidence["state"], "uncertain")
        self.assertFalse(any(call[0] == "DELETE" for call in fixture.calls))

    def test_ambiguous_write_is_never_retried(self):
        fixture = AcsFixture()
        fixture.raise_write = True
        ok, summary, evidence = fixture.run(fixture.job("cpe-reboot"))
        self.assertFalse(ok)
        self.assertEqual(evidence["state"], "uncertain")
        self.assertNotIn("Provider raw", summary)
        self.assertEqual(len([call for call in fixture.calls if call[0] == "POST" and call[2]["name"] == "reboot"]), 1)

    def test_reboot_acknowledgement_is_distinct_from_verified_return(self):
        fixture = AcsFixture()
        self.assertEqual(fixture.run(fixture.job("cpe-reboot"))[2]["state"], "acknowledged")
        fixture = AcsFixture()
        fixture.reboot_return = True
        ok, _, evidence = fixture.run(fixture.job("cpe-reboot"))
        self.assertTrue(ok)
        self.assertEqual(evidence["state"], "verified")
        self.assertEqual(evidence["uptime"], 1)

    def test_reboot_return_reads_missing_uptime_once_without_repeating_reboot(self):
        fixture = AcsFixture()
        fixture.return_needs_uptime = True
        ok, _, evidence = fixture.run(fixture.job("cpe-reboot"))
        self.assertTrue(ok)
        self.assertEqual(evidence["state"], "verified")
        self.assertEqual(evidence["uptime_before"], 4000)
        tasks = [call[2] for call in fixture.calls if call[0] == "POST"]
        self.assertEqual(sum(task["name"] == "reboot" for task in tasks), 1)
        self.assertEqual(sum(task.get("parameterNames") == ["Device.DeviceInfo.UpTime"] for task in tasks), 1)

    def test_task_device_id_is_percent_encoded(self):
        fixture = AcsFixture()
        fixture.device = "AA-Model%2DPart-SERIAL-001"
        fixture.cpe["device_id"] = fixture.device
        fixture.document["_id"] = fixture.device
        fixture.run()
        self.assertIn("Model%252DPart", next(call[1] for call in fixture.calls if call[0] == "POST"))

    def test_native_http_rejects_redirects_oversize_and_link_local_dns(self):
        fixture = AcsFixture()
        connection = types.SimpleNamespace(request=lambda *a, **k: None, close=lambda: None)
        good_dns = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.10.1.2", 443))]
        for status, data in ((302, b"{}"), (200, b"x" * 131073), (200, b"not-json")):
            connection.getresponse = lambda: types.SimpleNamespace(status=status, read=lambda size: data)
            with patch.object(node.socket, "getaddrinfo", return_value=good_dns), patch.object(
                    node.http.client, "HTTPSConnection", return_value=connection):
                with self.assertRaises(ValueError):
                    node.cpe_request(fixture.cpe["acs"], fixture.policy, "GET", "/devices/")
        with patch.object(node.socket, "getaddrinfo", return_value=[(socket.AF_INET, socket.SOCK_STREAM,
                          6, "", ("169.254.169.254", 443))]), patch.object(node.http.client, "HTTPSConnection") as connect:
            with self.assertRaises(ValueError):
                node.cpe_request(fixture.cpe["acs"], fixture.policy, "GET", "/devices/")
            connect.assert_not_called()

    def test_explicit_ipv6_loopback_http_and_exact_url_allowlist(self):
        acs = {"url": "http://[::1]:7557", "username": "fixture", "password": "fixture"}
        policy = node.cpe_policy({"customer_router_support": {"enabled": True,
            "acs_urls": [acs["url"]], "allow_loopback_http": True}})
        response = types.SimpleNamespace(status=200, read=lambda size: b"[]")
        connection = types.SimpleNamespace(request=lambda *a, **k: None, close=lambda: None,
                                           getresponse=lambda: response)
        with patch.object(node.socket, "getaddrinfo", return_value=[(socket.AF_INET6, socket.SOCK_STREAM,
                          6, "", ("::1", 7557, 0, 0))]), patch.object(node.http.client, "HTTPConnection", return_value=connection):
            self.assertEqual(node.cpe_request(acs, policy, "GET", "/devices/"), (200, []))
        with self.assertRaises(ValueError):
            node.cpe_endpoint_allowed({**acs, "url": "http://127.0.0.1:7557"}, policy)

    def test_idle_queue_never_contacts_a_device(self):
        fixture = AcsFixture()
        with tempfile.TemporaryDirectory() as tmp, patch.object(node, "cpe_execute") as execute:
            calls = []
            result = node.drain_cpe({"customer_router_support": fixture.policy}, Path(tmp),
                                    lambda body: calls.append(body) or {"job": None})
            self.assertFalse(result)
            execute.assert_not_called()
            self.assertEqual([c["op"] for c in calls], ["cpe-poll"])

    def test_bounded_burst_intersects_server_limits_and_persists_only_receipts(self):
        fixture = AcsFixture()
        policy = {"customer_router_support": {**fixture.policy, "max_jobs_per_cycle": 8, "concurrency": 4}}
        jobs = [fixture.job() for _ in range(5)]
        calls, executed, lock = [], [], threading.Lock()
        def submit(body):
            with lock:
                calls.append(body)
                if body["op"] == "cpe-poll":
                    return {"job": jobs.pop(0) if jobs else None, "limits": {"batch_size": 2, "concurrency": 1}}
                return {"accepted": True}
        def execute(job, local, authorize):
            executed.append(job["id"])
            return True, "Fixture verified", {"state": "verified"}
        with tempfile.TemporaryDirectory() as tmp, patch.object(node, "cpe_execute", side_effect=execute):
            root = Path(tmp)
            self.assertTrue(node.drain_cpe(policy, root, submit))
            self.assertEqual(len(executed), 2)
            self.assertEqual(len(jobs), 3)
            self.assertEqual(list(root.iterdir()), [])
            receipts = [body for body in calls if body["op"] == "cpe-ack"]
            self.assertEqual(len(receipts), 2)
            self.assertNotIn("ACS-SECRET", json.dumps(receipts))

    def test_server_concurrency_ten_is_intersected_not_rejected_after_claim(self):
        fixture = AcsFixture()
        calls = []
        def submit(body):
            calls.append(body)
            if body["op"] == "cpe-poll":
                return {"job": fixture.job(), "limits": {"batch_size": 1, "concurrency": 10}}
            return {"accepted": True}
        with tempfile.TemporaryDirectory() as tmp, patch.object(node, "cpe_execute", return_value=(True, "Fixture", {"state": "verified"})) as execute:
            self.assertTrue(node.drain_cpe({"customer_router_support": fixture.policy}, Path(tmp), submit))
            self.assertEqual(execute.call_count, 1)

    def test_lost_ack_replays_sanitized_receipt_without_rerunning_device_action(self):
        fixture = AcsFixture()
        job = fixture.job("cpe-wifi")
        job["cpe"]["wifi"]["password"] = "NEW-SECRET-123"
        def interrupted(body):
            if body["op"] == "cpe-poll":
                return {"job": job, "limits": {"batch_size": 1, "concurrency": 1}}
            raise OSError("Synthetic ERP connection loss")
        with tempfile.TemporaryDirectory() as tmp, patch.object(node, "cpe_execute", return_value=(True, "Acknowledged", {"state": "acknowledged"})) as execute:
            root = Path(tmp)
            with self.assertRaises(OSError):
                node.drain_cpe({"customer_router_support": fixture.policy}, root, interrupted)
            files = list(root.iterdir())
            self.assertEqual(len(files), 1)
            receipt = files[0].read_text()
            self.assertNotIn("NEW-SECRET", receipt)
            self.assertNotIn("ACS-SECRET", receipt)
            self.assertNotIn("acs.example", receipt)
            delivered = []
            def recovered(body):
                delivered.append(body)
                return {"accepted": True} if body["op"] == "cpe-ack" else {"job": None}
            self.assertFalse(node.drain_cpe({"customer_router_support": fixture.policy}, root, recovered))
            self.assertEqual([b["op"] for b in delivered], ["cpe-ack", "cpe-poll"])
            self.assertEqual(execute.call_count, 1)
            self.assertEqual(list(root.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
