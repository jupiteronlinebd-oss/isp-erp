#!/usr/bin/env python3
"""Isolated deployment-contract checks. No Docker/systemd/network mutations."""
import base64
import contextlib
import copy
import http.server
import importlib.util
import json
import os
from pathlib import Path
import stat
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "packages/genieacs-server"
spec = importlib.util.spec_from_file_location("genieacs_server", ASSETS / "server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


@contextlib.contextmanager
def root_fixture(base):
    """Simulate root ownership only for temporary files; never require sudo."""
    original = Path.stat
    def synthetic_stat(path, *args, **kwargs):
        value = original(path, *args, **kwargs)
        if path == base or base in path.parents:
            fields = list(value)
            fields[4] = 0
            return os.stat_result(fields)
        return value
    with patch.object(Path, "stat", synthetic_stat):
        yield


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.cfg = server.config(json.loads((ASSETS / "config.example.json").read_text()))
        self.lock = server.load_lock(ASSETS)
        self.stack = server.compose(self.cfg, self.lock, "sha256:" + "a" * 64)

    def test_configuration_rejects_injection_unbounded_values_and_mismatched_url(self):
        invalid = [{"acs_url": "http://acs.example.invalid:7547"},
                   {"acs_url": "https://user:secret@acs.example.invalid:7547"},
                   {"acs_url": "https://acs.example.invalid:7547/path"},
                   {"acs_url": "https://acs.example.invalid:7548"},
                   {"acs_url": "https://acs.example.invalid:7547;touch"},
                   {"cwmp_bind": "$(id)"}, {"cwmp_bind": "224.0.0.1"},
                   {"nbi_port": 7547}, {"cwmp_workers": True}, {"cwmp_workers": 99},
                   {"deployment_id": "../another"}, {"minimum_free_memory_mb": 1024},
                   {"tls_key": "/tmp/a\nExecStart=/bin/sh"}, {"extra": "unsupported"}]
        for item in invalid:
            with self.subTest(item=item), self.assertRaises(server.SetupError):
                server.config({**self.cfg, **item})

    def test_only_authenticated_loopback_nbi_and_tls_cwmp_are_published(self):
        services = self.stack["services"]
        published = {name: value["ports"] for name, value in services.items() if value.get("ports")}
        self.assertEqual(set(published), {"cwmp", "proxy"})
        self.assertEqual(published["proxy"][0]["host_ip"], "127.0.0.1")
        self.assertEqual(published["proxy"][0]["published"], str(self.cfg["nbi_port"]))
        self.assertIn("GENIEACS_CWMP_SSL_KEY", services["cwmp"]["environment"])
        self.assertIn("auth_basic_user_file", server.NGINX)
        self.assertIn("proxy_next_upstream off", server.NGINX)
        self.assertNotIn("ui", services)
        self.assertNotIn("fs", services)

    def test_persistent_private_mongo_and_least_privilege_application(self):
        services = self.stack["services"]
        self.assertTrue(self.stack["networks"]["database"]["internal"])
        self.assertEqual(services["mongo"]["networks"], ["database"])
        self.assertIn("database:/data/db", services["mongo"]["volumes"])
        for role in ("seed", "cwmp", "nbi"):
            self.assertTrue(services[role]["read_only"])
            self.assertEqual(services[role]["user"], "1000:1000")
            self.assertEqual(services[role]["cap_drop"], ["ALL"])
            self.assertEqual(services[role]["pull_policy"], "never")
            self.assertNotIn("privileged", services[role])
        for role in ("cwmp", "nbi"):
            self.assertNotIn("mongo-root-password", json.dumps(services[role]))
        self.assertIn("mongo-root-password", json.dumps(services["seed"]))
        self.assertNotIn("docker.sock", json.dumps(self.stack))

    def test_enrollment_mount_and_health_are_read_only_and_bounded(self):
        for role in ("seed", "cwmp", "nbi"):
            mount = next(m for m in self.stack["services"][role]["volumes"] if m["target"] == "/run/jupiter")
            self.assertTrue(mount["read_only"])
            self.assertFalse(mount["bind"]["create_host_path"])
        for role in ("cwmp", "nbi"):
            check = self.stack["services"][role]["healthcheck"]
            self.assertEqual(check["interval"], "30s")
            self.assertEqual(check["test"][-2:], ["health", role])

    def test_start_seeds_before_exposing_services(self):
        events = []
        with patch.object(server, "assert_ownership"), patch.object(server, "status", return_value={"ready": True}), \
                patch.object(server, "compose_command", side_effect=lambda *args, **kwargs: events.append(args)):
            server.start(self.cfg)
        self.assertEqual(events[0][-1], "mongo")
        self.assertIn("--wait", events[0])
        self.assertEqual(events[1], ("run", "--rm", "--no-deps", "seed"))
        self.assertEqual(events[2][-3:], ("cwmp", "nbi", "proxy"))

    def test_seed_failure_never_starts_endpoints_or_drops_data(self):
        events = []
        def command(*args, **kwargs):
            events.append(args)
            if args[0] == "run":
                raise server.SetupError("fixture seed rejected")
        with patch.object(server, "assert_ownership"), patch.object(server, "compose_command", side_effect=command), \
                self.assertRaises(server.SetupError):
            server.start(self.cfg)
        self.assertEqual(len(events), 3)
        self.assertEqual(events[-1], ("stop", "--timeout", "15", "cwmp", "nbi", "proxy"))
        self.assertNotIn("down", str(events))
        self.assertNotIn("volume", str(events))

    def test_policy_merge_preserves_other_services_and_rejects_conflicts(self):
        original = {"diagnostic_networks": ["10.0.0.0/8"], "slots": ["syslog"], "other": {"a": 1}}
        updated = server.merge_policy(original, self.cfg)
        self.assertEqual(original, {"diagnostic_networks": ["10.0.0.0/8"], "slots": ["syslog"], "other": {"a": 1}})
        self.assertEqual(updated["slots"], original["slots"])
        self.assertEqual(updated["customer_router_support"]["acs_urls"], ["http://127.0.0.1:7557"])
        self.assertIs(server.merge_policy(updated, self.cfg), updated)
        for conflict in ({"enabled": False}, {"enabled": True, "acs_urls": ["https://elsewhere.example.invalid"]}):
            with self.assertRaises(server.SetupError):
                server.merge_policy({**original, "customer_router_support": conflict}, self.cfg)

    def test_registry_matches_runtime_percent_encoding_and_rejects_whole_invalid_input(self):
        password = "p" * 64
        good = {"schema": 1, "devices": {"A1B2C3-Model-SERIAL%2D1": {"password": password}}}
        self.assertEqual(server.validate_registry(good), good)
        for device in ("BAD%", "BAD%GG", "has space", "../slash", "", "a" * 513):
            with self.subTest(device=device), self.assertRaises(server.SetupError):
                server.validate_registry({"schema": 1, "devices": {device: {"password": password}}})
        for bad in ({**good, "extra": 1}, {"schema": True, "devices": {}},
                    {"schema": 1, "devices": {"a": {"password": "too-short"}}}):
            with self.assertRaises(server.SetupError):
                server.validate_registry(bad)
        with self.assertRaises(server.SetupError):
            server.validate_registry({"schema": 1, "devices": {str(i): {"password": password} for i in range(10001)}})

    def test_enroll_writes_private_receipt_and_does_not_rotate_or_corrupt_registry(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            (base / "enrollment").mkdir()
            registry = base / "enrollment/enrollments.json"
            registry.write_text('{"schema":1,"devices":{}}')
            with root_fixture(base), patch.object(server, "ETC", base), patch.object(server, "read_config", return_value=self.cfg):
                result = server.enroll("A1B2C3-Model-SERIAL", None)
                receipt = Path(result["credential_file"])
                self.assertEqual(stat.S_IMODE(receipt.stat().st_mode), 0o600)
                self.assertNotIn("password", result)
                before = registry.read_bytes()
                credentials = json.loads(receipt.read_text())
                self.assertEqual(credentials["password"], json.loads(before)["devices"][credentials["device_id"]]["password"])
                for invalid in ("A1B2C3-Model-SERIAL", "BAD%GG"):
                    with self.assertRaises(server.SetupError):
                        server.enroll(invalid, base / "new.private.json")
                self.assertEqual(registry.read_bytes(), before)

    def test_shared_directory_is_traversable_only_below_private_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            with root_fixture(base), patch.object(server, "ETC", base):
                server.root_directory(base / "enrollment", shared=True)
                self.assertEqual(stat.S_IMODE((base / "enrollment").stat().st_mode), 0o755)
                self.assertEqual(stat.S_IMODE(base.stat().st_mode), 0o700)

    def test_credential_receipt_never_clobbers_an_existing_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            destination = Path(tmp) / "secret.json"
            destination.write_text("preserve")
            with self.assertRaises(FileExistsError):
                server.private_new(destination, "replace")
            self.assertEqual(destination.read_text(), "preserve")

    def test_mongo_health_requires_final_authenticated_server_not_temporary_bootstrap(self):
        script = self.stack["services"]["mongo"]["healthcheck"]["test"][-1]
        self.assertIn("getCmdLineOpts", script)
        self.assertIn("authorization==='enabled'", script)
        self.assertIn("readFileSync('/run/secrets/mongo-root-password'", script)
        self.assertIn("catch (_) { quit(1); }", script)

    def test_fixed_service_keeps_management_and_data_lifetimes_separate(self):
        unit = server.unit_text()
        self.assertIn("jupiter-genieacs/server.py --start", unit)
        self.assertIn("jupiter-genieacs/server.py --stop", unit)
        self.assertNotIn("collector-node.service", unit)
        self.assertNotIn("down", unit)
        self.assertNotIn("rm ", unit)
        self.assertNotIn("sudo", unit)

    def test_ownership_rejects_existing_unrelated_volume(self):
        def fake(argv, **kwargs):
            class Reply:
                returncode = 0
                stdout = ""
            reply = Reply()
            if "volume" in argv:
                reply.stdout = '[{"Labels":{}}]'
            return reply
        with patch.object(server, "run", side_effect=fake), self.assertRaises(server.SetupError):
            server.assert_ownership(self.cfg)

    def test_plan_contains_no_credentials_and_no_live_side_effects(self):
        with patch.object(server, "run", side_effect=AssertionError("unexpected command")):
            result = server.plan(self.cfg)
        self.assertEqual(result["router_commands"], 0)
        self.assertEqual(result["host_package_installs"], 0)
        self.assertEqual(result["nbi"]["authentication"], "required")
        self.assertNotIn("password", json.dumps(result))

    def test_changed_installer_revision_is_rejected_before_overwriting_owned_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            etc, app, state = base / "etc", base / "app", base / "state"
            for directory in (etc, app, state):
                directory.mkdir(mode=0o700)
            (etc / "installation.json").write_text(json.dumps({"schema": 1, "deployment_id": self.cfg["deployment_id"], "files": {"old": "revision"}}))
            (app / "server.py").write_text("keep-existing-release")
            with patch.object(server, "ETC", etc), patch.object(server, "APP", app), patch.object(server, "STATE", state), \
                    patch.object(server, "UNIT", base / "unit"), patch.object(server, "NODE_POLICY", base / "no-policy"), \
                    patch.object(server, "preflight"), patch.object(server, "assert_ownership"), \
                    patch.object(server, "protected_file"), patch.object(server, "run", side_effect=AssertionError("unexpected host mutation")), \
                    self.assertRaisesRegex(server.SetupError, "different installer revision"):
                server.install(self.cfg, ASSETS)
            self.assertEqual((app / "server.py").read_text(), "keep-existing-release")

    def test_unmanaged_existing_directory_is_not_claimed_or_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            etc, app, state = base / "etc", base / "app", base / "state"
            etc.mkdir(mode=0o700)
            app.mkdir(mode=0o700)
            (app / "server.py").write_text("unrelated-owner")
            with patch.object(server, "ETC", etc), patch.object(server, "APP", app), patch.object(server, "STATE", state), \
                    patch.object(server, "UNIT", base / "unit"), patch.object(server, "NODE_POLICY", base / "no-policy"), \
                    patch.object(server, "preflight"), patch.object(server, "assert_ownership"), \
                    patch.object(server, "run", side_effect=AssertionError("unexpected host mutation")), \
                    self.assertRaisesRegex(server.SetupError, "unmanaged application"):
                server.install(self.cfg, ASSETS)
            self.assertEqual((app / "server.py").read_text(), "unrelated-owner")
            self.assertFalse((etc / "installation.json").exists())

    def test_status_proves_proxy_denies_anonymous_and_accepts_only_private_credentials(self):
        wanted = "Basic " + base64.b64encode(b"erp:fixture-password").decode()
        calls = []
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(inner):
                calls.append((inner.path, inner.headers.get("Authorization")))
                inner.send_response(200 if inner.headers.get("Authorization") == wanted else 401)
                inner.end_headers()
                inner.wfile.write(b"[]")
            def log_message(*_):
                pass
        with http.server.HTTPServer(("127.0.0.1", 0), Handler) as httpd, tempfile.TemporaryDirectory() as tmp:
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            base = Path(tmp)
            (base / "erp-connector.private.json").write_text('{"username":"erp","password":"fixture-password"}')
            rows = [{"Service": name, "State": "running", "Health": "healthy" if name != "proxy" else ""}
                    for name in ("mongo", "cwmp", "nbi", "proxy")]
            reply = type("Reply", (), {"stdout": json.dumps(rows)})()
            try:
                with patch.object(server, "ETC", base), patch.object(server, "assert_ownership"), \
                        patch.object(server, "compose_command", return_value=reply):
                    result = server.status({**self.cfg, "nbi_port": httpd.server_port}, enforce=True)
                self.assertTrue(result["ready"])
                self.assertEqual([auth for _, auth in calls], [None, wanted])
                self.assertTrue(all(path.startswith("/devices/?") for path, _ in calls))
            finally:
                httpd.shutdown()
                thread.join()


if __name__ == "__main__":
    unittest.main(verbosity=2)
