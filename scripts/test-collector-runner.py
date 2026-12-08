#!/usr/bin/env python3
"""Actual node observer and service guards with synthetic GitHub/systemd replies."""
import importlib.util
import json
from pathlib import Path
import stat
import struct
import tempfile
import types
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("collector_node_runner", Path(__file__).parent / "mikrotik" / "collector-node.py")
node = importlib.util.module_from_spec(spec)
spec.loader.exec_module(node)

RUNNER = {"repository": "fixture/erp", "name": "test-runner", "id": 71,
          "unit": "actions.runner.fixture-erp.test-runner.service", "control_enabled": True}
TOKEN = "ghp_" + "secretfixture" * 4
POLICY = {"runner": RUNNER}


def identity(**overrides):
    return {"id": 71, "name": "test-runner", "os": "linux", "status": "online", "busy": False, **overrides}


def job(**overrides):
    return {"id": 300, "run_id": 200, "runner_id": 71, "runner_name": "test-runner", "head_sha": "a" * 40,
            "workflow_name": "Web checks", "name": "Local QA", "status": "in_progress", "conclusion": None,
            "started_at": "2026-12-08T00:00:00Z", "completed_at": None,
            "steps": [{"number": 1, "name": "Typecheck", "status": "in_progress", "conclusion": None}], **overrides}


class RunnerTests(unittest.TestCase):
    def setUp(self):
        node.RUNNER_OBSERVATION = None
        node.RUNNER_POLICY = None

    def test_no_policy_no_api_and_only_reviewed_unit_names_are_eligible(self):
        with patch.object(node, "github_read", side_effect=AssertionError("Unexpected GitHub request")):
            result = node.runner_observation({})
        self.assertFalse(result["configured"])
        self.assertIsNone(result["busy"])
        self.assertEqual(result["status"], "unknown")
        for unit in ("jupiterbd-oracle-host.service", "ssh.service", "../actions.runner.bad.service", "actions.runner.a;reboot.service"):
            self.assertIsNone(node.runner_config({"runner": {**RUNNER, "unit": unit}}))
        self.assertEqual(node.runner_config({"runner": {**RUNNER, "unit": node.LEGACY_RUNNER_UNIT}})["unit"], node.LEGACY_RUNNER_UNIT)
        self.assertIsNone(node.runner_config({"runner": {**RUNNER, "repository": "fixture/erp/../../secrets"}}))
        self.assertIsNone(node.runner_config({"runner": {**RUNNER, "id": True}}))

    def test_controls_require_explicit_local_opt_in_and_exact_target(self):
        self.assertNotIn("github-runner", node.service_units({"runner": {**RUNNER, "control_enabled": False}}))
        self.assertEqual(node.service_units(POLICY)["github-runner"], RUNNER["unit"])
        self.assertNotIn(RUNNER["unit"], node.rules())
        self.assertIn(RUNNER["unit"], node.rules(POLICY))
        self.assertNotIn(node.UNIT, node.rules(POLICY))
        self.assertNotIn("ssh.service", node.rules(POLICY))
        self.assertNotIn("jupiterbd-oracle-runner.service", node.rules(POLICY))

    def test_standard_and_existing_custom_unit_require_matching_local_registration(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            program = directory / "run.sh"
            program.write_text("#!/bin/sh\nexit 0\n")
            program.chmod(0o755)
            registration = directory / ".runner"
            metadata = {"agentId": RUNNER["id"], "agentName": RUNNER["name"], "gitHubUrl": "https://github.com/" + RUNNER["repository"]}
            registration.write_text(json.dumps(metadata))
            registration.chmod(0o600)
            # Only the public registration file is needed, never a credential.
            (directory / ".credentials").write_text("must not be read")
            properties = {"LoadState": "loaded", "ActiveState": "active", "User": "fixture_runner",
                          "WorkingDirectory": str(directory), "ExecStart": "{ path=" + str(program) + " ; argv[]=" + str(program) + " ; ignore_errors=no ; }"}
            def observed(config, changes=None):
                output = "\n".join(key + "=" + value for key, value in (properties | (changes or {})).items())
                with patch.object(node, "command", return_value=types.SimpleNamespace(stdout=output, returncode=0)), \
                        patch.object(node.pwd, "getpwnam", return_value=types.SimpleNamespace(pw_uid=node.os.getuid() or 1000)):
                    return node.runner_unit_state(config)
            for unit in (RUNNER["unit"], node.LEGACY_RUNNER_UNIT):
                config = {**RUNNER, "unit": unit}
                self.assertEqual(observed(config), "active")
                for field, value in (("agentId", 72), ("agentName", "another-runner"), ("gitHubUrl", "https://github.com/another/repo")):
                    registration.write_text(json.dumps(metadata | {field: value}))
                    self.assertEqual(observed(config), "unknown")
                registration.write_text(json.dumps(metadata))
                for change in ({"ExecStart": "{ path=/usr/bin/bash ; argv[]=/usr/bin/bash ; }"},
                               {"ExecStart": properties["ExecStart"].replace(" ; ignore_errors", " --token hidden ; ignore_errors")},
                               {"WorkingDirectory": str(directory / "other")}, {"LoadState": "not-found"}):
                    self.assertIn(observed(config, change), ("unknown", "not-installed"))
            registration.chmod(0o666)
            self.assertEqual(observed(RUNNER), "unknown")
            registration.chmod(0o600)
            registration.write_text(" " * 16385)
            self.assertEqual(observed(RUNNER), "unknown")
            registration.unlink()
            registration.symlink_to(directory / ".credentials")
            self.assertEqual(observed(RUNNER), "unknown")

    def test_unverified_custom_service_is_not_advertised_or_controlled(self):
        policy = {"runner": {**RUNNER, "unit": node.LEGACY_RUNNER_UNIT}}
        with patch.object(node, "runner_unit_state", return_value="unknown"), \
                patch.object(node, "command", return_value=types.SimpleNamespace(stdout="loaded", returncode=0)) as command, \
                patch.object(node, "available", return_value=["restart"]), patch.object(node, "runner_token", return_value=TOKEN), \
                patch.object(node, "runner_identity", return_value=identity()):
            self.assertNotIn("github-runner", node.installed_targets(policy))
            with self.assertRaises(ValueError):
                node.execute({"operation": "restart", "target": "github-runner"}, policy, Path("."))
            self.assertFalse(any("--no-ask-password" in call.args[0] for call in command.call_args_list))

    def test_relay_control_requires_fixed_ip_approval_and_explicit_endpoints(self):
        valid = {"fixed_ip_required": True, "control_enabled": True, "approved_endpoints": ["https://merchant.example/verify"]}
        self.assertEqual(node.service_units({"payment_relay": valid})["payment-relay"], node.RELAY_UNIT)
        for change in ({"fixed_ip_required": False}, {"control_enabled": False}, {"approved_endpoints": []},
                       {"approved_endpoints": ["http://merchant.example/verify"]}, {"approved_endpoints": ["https://x:password@merchant.example/"]},
                       {"approved_endpoints": ["https://merchant.example:bad/"]}, {"approved_endpoints": ["https://merchant.example/?token=abc"]}):
            self.assertNotIn("payment-relay", node.service_units({"payment_relay": {**valid, **change}}))
        with patch.object(node, "unit_state", return_value="active"):
            observed = node.operations_snapshot({"payment_relay": valid})["relay"]
        self.assertEqual(observed["state"], "active")
        self.assertFalse(observed["ready"], "Active unit is not verified merchant connectivity")

    def test_token_is_private_and_never_read_from_general_policy(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "runner-observer.json"
            file.write_text(json.dumps({"token": TOKEN}))
            file.chmod(0o600)
            with patch.dict(node.os.environ, {"CREDENTIALS_DIRECTORY": tmp}):
                self.assertEqual(node.runner_token(), TOKEN)
                file.chmod(0o644)
                with self.assertRaises(ValueError):
                    node.runner_token()

    def test_systemd_runner_credential_accepts_only_exact_service_read_acl(self):
        directory = Path("/run/credentials") / node.UNIT
        path, uid, undefined = directory / "runner-observer.json", 61123, 0xffffffff
        entries = [(1, 4, undefined), (2, 4, uid), (4, 0, undefined), (16, 4, undefined), (32, 0, undefined)]
        def acl(values):
            return struct.pack("<I" + "HHI" * len(values), 2, *(value for entry in values for value in entry))
        info = types.SimpleNamespace(st_mode=stat.S_IFREG | 0o440, st_size=100, st_uid=0)
        with patch.dict(node.os.environ, {"CREDENTIALS_DIRECTORY": str(directory)}), \
                patch.object(node.os, "geteuid", return_value=uid), \
                patch.object(node.os, "getxattr", return_value=acl(entries)) as xattr:
            self.assertTrue(node.runner_credential_mode(path, info, 42))
            xattr.assert_called_once_with(42, "system.posix_acl_access")
            for index, replacement in ((1, (2, 4, uid + 1)), (1, (2, 6, uid)),
                                       (2, (4, 4, undefined)), (4, (32, 4, undefined)),
                                       (0, (1, 6, undefined)), (3, (16, 6, undefined))):
                changed = list(entries)
                changed[index] = replacement
                xattr.return_value = acl(changed)
                self.assertFalse(node.runner_credential_mode(path, info, 42), str(replacement))
            for raw in (b"", acl(entries + [(8, 4, uid + 1)]), acl(entries)[:-1]):
                xattr.return_value = raw
                self.assertFalse(node.runner_credential_mode(path, info, 42))
            xattr.return_value = acl(entries)
            for other_path in (Path("/etc/jupiter-collector-node/runner-observer.json"), directory / "node.json"):
                self.assertFalse(node.runner_credential_mode(other_path, info, 42))
            for key, value in (("st_uid", uid), ("st_mode", stat.S_IFREG | 0o640),
                               ("st_mode", stat.S_IFIFO | 0o440), ("st_size", 0), ("st_size", 2049)):
                changed = types.SimpleNamespace(**(vars(info) | {key: value}))
                self.assertFalse(node.runner_credential_mode(path, changed, 42))
            with patch.dict(node.os.environ, {"CREDENTIALS_DIRECTORY": "/tmp/credential-fixture"}):
                self.assertFalse(node.runner_credential_mode(path, info, 42))
            with patch.object(node.os, "geteuid", return_value=0):
                self.assertFalse(node.runner_credential_mode(path, info, 42))
            xattr.side_effect = OSError("ACL unavailable")
            self.assertFalse(node.runner_credential_mode(path, info, 42))

    def test_private_runner_credential_modes_and_bounded_nofollow_reader(self):
        source = Path("/etc/jupiter-collector-node/runner-observer.json")
        with patch.object(node.os, "geteuid", return_value=61123), \
                patch.object(node.os, "getxattr", side_effect=AssertionError("Private files need no ACL exception")):
            for mode in (0o400, 0o600):
                for owner in (0, 61123, 61124):
                    info = types.SimpleNamespace(st_mode=stat.S_IFREG | mode, st_size=100, st_uid=owner)
                    self.assertEqual(node.runner_credential_mode(source, info, 42), owner != 61124)
            for mode in (0o440, 0o640, 0o644, 0o660):
                info = types.SimpleNamespace(st_mode=stat.S_IFREG | mode, st_size=100, st_uid=0)
                self.assertFalse(node.runner_credential_mode(source, info, 42))
        with tempfile.TemporaryDirectory() as temp, patch.dict(node.os.environ, {"CREDENTIALS_DIRECTORY": temp}):
            target, link = Path(temp) / "private-source.json", Path(temp) / "runner-observer.json"
            target.write_text(json.dumps({"token": TOKEN}))
            target.chmod(0o600)
            link.symlink_to(target)
            with self.assertRaises(OSError):
                node.runner_token()
            link.unlink()
            for raw in (b"", b"x" * 2049):
                link.write_bytes(raw)
                link.chmod(0o600)
                with self.assertRaises(ValueError):
                    node.runner_token()

    def test_runner_runtime_acl_is_checked_on_the_descriptor_that_is_read(self):
        directory = Path("/run/credentials") / node.UNIT
        uid, undefined = 61123, 0xffffffff
        acl = struct.pack("<I" + "HHI" * 5, 2, 1, 4, undefined, 2, 4, uid,
                          4, 0, undefined, 16, 4, undefined, 32, 0, undefined)
        with tempfile.TemporaryDirectory() as temp:
            file = Path(temp) / "private-fixture.json"
            raw = json.dumps({"token": TOKEN}).encode()
            file.write_bytes(raw)
            file.chmod(0o600)
            info = types.SimpleNamespace(st_mode=stat.S_IFREG | 0o440, st_size=len(raw), st_uid=0)
            original_open = node.os.open
            for observed_acl, allowed in ((acl, True), (b"invalid", False)):
                with patch.dict(node.os.environ, {"CREDENTIALS_DIRECTORY": str(directory)}), \
                        patch.object(node.os, "geteuid", return_value=uid), \
                        patch.object(node.os, "open", side_effect=lambda path, flags: original_open(file, flags)) as opened, \
                        patch.object(node.os, "fstat", return_value=info) as inspected, \
                        patch.object(node.os, "getxattr", return_value=observed_acl) as xattr:
                    if allowed:
                        self.assertEqual(node.runner_token(), TOKEN)
                    else:
                        with self.assertRaises(ValueError):
                            node.runner_token()
                opened.assert_called_once_with(directory / "runner-observer.json", node.os.O_RDONLY | node.os.O_NOFOLLOW | node.os.O_NONBLOCK)
                fd = inspected.call_args.args[0]
                xattr.assert_called_once_with(fd, "system.posix_acl_access")
                with self.assertRaises(OSError):
                    node.os.fstat(fd)

    def test_github_transport_get_only_exact_origin_no_redirects_and_bounded_reply(self):
        for status, raw in ((302, b"{}"), (403, b"{}"), (200, b"x" * 262145)):
            response = types.SimpleNamespace(status=status, read=lambda _: raw)
            connection = unittest.mock.Mock()
            connection.getresponse.return_value = response
            with patch.object(node.http.client, "HTTPSConnection", return_value=connection) as connect:
                with self.assertRaises(ValueError):
                    node.github_read(RUNNER, "/runners/71", TOKEN)
            connect.assert_called_once_with("api.github.com", timeout=8)
            self.assertEqual(connection.request.call_args.args[:2], ("GET", "/repos/fixture/erp/actions/runners/71"))
            connection.close.assert_called_once()
        with self.assertRaises(ValueError):
            node.github_read(RUNNER, "/runs/200/logs", TOKEN)

    def test_api_or_credential_failure_remains_unknown_never_idle(self):
        with patch.object(node, "runner_token", side_effect=OSError()):
            self.assertEqual(node.runner_observation(POLICY)["error"], "credentials_unavailable")
        for reply in (identity(id=72), identity(name="other"), identity(os="windows"), identity(busy="false")):
            with patch.object(node, "runner_token", return_value=TOKEN), patch.object(node, "github_read", return_value=reply):
                result = node.runner_observation(POLICY)
            self.assertEqual(result["status"], "unknown")
            self.assertIsNone(result["busy"])
            self.assertIsNone(result["checked_at_ms"])

    def test_only_pinned_runner_jobs_and_sanitized_step_metadata_leave_host(self):
        calls = []
        def api(config, path, token):
            calls.append(path)
            self.assertEqual(config, RUNNER)
            self.assertEqual(token, TOKEN)
            if path.startswith("/runners/"):
                return identity(busy=True)
            if "/jobs" in path:
                return {"total_count": 3, "jobs": [job(runner_id=22), job(runner_name="other"), job(
                    name="Bearer " + TOKEN,
                    steps=[{"number": n, "name": "token=" + TOKEN + " https://private.example/?secret=other", "status": "completed", "conclusion": "success"} for n in range(1, 7)]
                    + [{"number": 7, "name": "Typecheck", "status": "in_progress", "conclusion": None}]) ]}
            return {"total_count": 1, "workflow_runs": [{"id": 200, "name": "QA"}]}
        with patch.object(node, "runner_token", return_value=TOKEN), patch.object(node, "github_read", side_effect=api):
            result = node.runner_observation(POLICY)
        self.assertTrue(result["busy"])
        self.assertEqual(len(result["jobs"]), 1)
        self.assertEqual(len(result["jobs"][0]["steps"]), 4)
        self.assertEqual(result["jobs"][0]["steps"][0]["number"], 7)
        self.assertTrue(result["truncated"])
        self.assertNotIn(TOKEN, json.dumps(result))
        self.assertNotIn("https://", json.dumps(result))
        self.assertLess(len(json.dumps(result)), 6000)
        self.assertIn("/runs?status=in_progress&per_page=3", calls)
        self.assertEqual(len(calls), 4)

    def test_metadata_redacts_header_values_and_bounds_utf8_bytes(self):
        for text in ("Authorization: Basic c2VjcmV0", "password='secret with spaces'", "API_KEY = private-value"):
            self.assertEqual(node.safe_label(text), "[redacted]")
        self.assertLessEqual(len(node.safe_label("বাংলা" * 100).encode("utf-8")), 80)

    def test_stale_or_other_config_snapshot_cannot_appear_current(self):
        node.RUNNER_POLICY = RUNNER
        node.RUNNER_OBSERVATION = {**node.empty_runner(RUNNER), "busy": False, "status": "online", "checked_at_ms": 1000}
        with patch.object(node.time, "time", return_value=122), patch.object(node, "unit_state", return_value="active"), patch.object(node, "runner_unit_state", return_value="active"), patch.object(node, "github_read", side_effect=AssertionError("Management poll must not query GitHub")):
            result = node.operations_snapshot(POLICY)
            self.assertIsNone(result["runner"]["busy"])
            self.assertEqual(result["runner"]["status"], "unknown")
            other = node.operations_snapshot({"runner": {**RUNNER, "id": 72}})
            self.assertIsNone(other["runner"]["checked_at_ms"])

    def test_busy_offline_and_unavailable_runner_deny_every_mutation(self):
        for incoming in (identity(busy=True), identity(status="offline"), None):
            with patch.object(node, "available", return_value=["start", "stop", "restart"]), \
                    patch.object(node, "runner_token", return_value=TOKEN), \
                    patch.object(node, "runner_identity", side_effect=ValueError("No API") if incoming is None else None, return_value=incoming), \
                    patch.object(node, "runner_unit_state", return_value="active"), \
                    patch.object(node, "command", return_value=types.SimpleNamespace(stdout="loaded", returncode=0)) as command:
                with self.assertRaises(ValueError):
                    node.execute({"operation": "restart", "target": "github-runner"}, POLICY, Path("."))
                self.assertFalse(any("--no-ask-password" in call.args[0] for call in command.call_args_list))

    def test_idle_exact_runner_control_rechecks_actual_api_then_uses_exact_unit(self):
        def system(argv, **_):
            self.assertEqual(argv[-1], RUNNER["unit"])
            return types.SimpleNamespace(stdout="loaded" if "LoadState" in argv else "active", returncode=0)
        with patch.object(node, "available", return_value=["start", "stop", "restart"]), \
                patch.object(node, "runner_token", return_value=TOKEN), patch.object(node, "runner_identity", return_value=identity()) as query, \
                patch.object(node, "runner_unit_state", return_value="active"), patch.object(node, "command", side_effect=system) as command:
            result = node.execute({"operation": "restart", "target": "github-runner"}, POLICY, Path("."))
        self.assertTrue(result[0])
        query.assert_called_once_with(RUNNER, TOKEN)
        self.assertEqual(command.call_args_list[1].args[0], [node.SYSTEMCTL, "--no-ask-password", "restart", RUNNER["unit"]])

    def test_runner_connection_error_is_explicit_local_denial(self):
        with patch.object(node, "available", return_value=["restart"]), \
                patch.object(node, "runner_token", return_value=TOKEN), \
                patch.object(node, "runner_identity", side_effect=node.http.client.HTTPException("Untrusted body")), \
                patch.object(node, "command", return_value=types.SimpleNamespace(stdout="loaded", returncode=0)) as command:
            with self.assertRaisesRegex(ValueError, "Runner current state unavailable"):
                node.execute({"operation": "restart", "target": "github-runner"}, POLICY, Path("."))
            self.assertEqual(command.call_count, 1)

    def test_non_root_or_mutable_policy_is_rejected(self):
        fake = unittest.mock.Mock()
        fake.is_symlink.return_value = False
        for uid, mode, size in ((1000, 0o644, 2), (0, 0o666, 2), (0, 0o644, 8193)):
            fake.stat.return_value = types.SimpleNamespace(st_uid=uid, st_mode=mode, st_size=size)
            parent = unittest.mock.MagicMock()
            parent.__truediv__.return_value = fake
            with patch.object(node, "ETC", parent), self.assertRaises(ValueError):
                node.local_policy()


if __name__ == "__main__":
    unittest.main()
