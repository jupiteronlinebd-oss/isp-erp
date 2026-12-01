#!/usr/bin/env python3
"""Exercise canonical direct-CI orchestration with fake external commands.

No ERP checks, dependency installs, browser downloads or builds are run here.
The contract under test is stage ordering and fail-closed behavior in the real
shell script; actual application/browser acceptance remains a separate run.
"""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


SOURCE = Path(__file__).resolve().with_name("cloudflare-workers-build.sh")
SHA = "a" * 40
MARKERS = [
    "ERP_CI_STAGE typecheck/start",
    "ERP_CI_STAGE typecheck/success",
    "ERP_CI_STAGE tests/start",
    "ERP_CI_STAGE tests/success",
    "ERP_CI_STAGE build/start",
    "ERP_CI_STAGE build/success",
]


class DirectCanonicalTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="direct-ci-contract-")
        self.root = Path(self.temporary.name)
        self.addCleanup(self.temporary.cleanup)
        (self.root / "scripts").mkdir()
        shutil.copyfile(SOURCE, self.root / "scripts" / SOURCE.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.log = self.root / "commands.jsonl"
        mock = self.bin / "mock"
        mock.write_text("#!" + sys.executable + "\n" + r'''
import json, os, pathlib, sys
name = pathlib.Path(sys.argv[0]).name
args = sys.argv[1:]
with open(os.environ['CONTRACT_LOG'], 'a') as output:
    output.write(json.dumps({'name': name, 'args': args,
                            'metrics': os.environ.get('WRANGLER_SEND_METRICS')}) + '\n')
command = ' '.join([name] + args)
if command == os.environ.get('FAIL_COMMAND'):
    sys.exit(71)
if name == 'git':
    print('a' * 40)
elif name == 'node' and args == ['--version']:
    print('v22.23.5')
elif name == 'node' and args == ['--input-type=commonjs']:
    sys.stdin.read()
    print('/provisioned/chromium', end='')
elif name == 'python3' and args == ['--version']:
    print('Python 3.13.0')
elif name in ('npx', 'apt-get', 'dpkg', 'sudo', 'curl', 'wget'):
    sys.exit(91)
''')
        mock.chmod(0o755)
        for command in ("git", "node", "npm", "python3", "npx", "apt-get", "dpkg", "sudo", "curl", "wget"):
            (self.bin / command).symlink_to(mock)

    def run_script(self, *, variables=None, fail=None):
        self.log.unlink(missing_ok=True)
        environment = {
            "PATH": str(self.bin) + os.pathsep + os.defpath,
            "HOME": str(self.root),
            "ERP_CI_MODE": "direct",
            "CONTRACT_LOG": str(self.log),
            "WORKERS_CI_COMMIT_SHA": SHA,
        }
        if fail:
            environment["FAIL_COMMAND"] = fail
        environment.update(variables or {})
        completed = subprocess.run(
            ["bash", str(self.root / "scripts" / SOURCE.name)],
            env=environment, text=True, capture_output=True, timeout=30,
        )
        commands = [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []
        return completed, commands

    def test_direct_runs_canonical_checks_without_installers(self):
        result, commands = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        markers = [line for line in result.stdout.splitlines() if line.startswith("ERP_CI_STAGE ")]
        self.assertEqual(markers, MARKERS)
        calls = [" ".join([item["name"], *item["args"]]) for item in commands]
        for script in (
            "test-accounting-corrections.mjs", "test-phase2-business.mjs",
            "test-backup-isolated.mjs", "test-backup-d1-verify.mjs",
            "test-backup-d1-export.mjs", "test-network-config-backup.mjs",
            "test-turbo-boost.mjs", "test-olt-switch-browser.cjs",
            "test-client-roster-browser.cjs", "test-worker-navigation.mjs",
        ):
            self.assertEqual(calls.count("node scripts/" + script), 1, script)
        self.assertLess(calls.index("npm run typecheck"), calls.index("node scripts/test-international-foundation.mjs"))
        self.assertLess(calls.index("node scripts/test-client-roster-browser.cjs"), calls.index("npm run build"))
        self.assertLess(calls.index("npm run build"), calls.index("node scripts/test-worker-navigation.mjs"))
        self.assertFalse(any(item["name"] in ("npx", "apt-get", "dpkg", "sudo", "curl", "wget") for item in commands))
        self.assertFalse(any(item["name"] == "npm" and item["args"][0] in ("install", "ci") for item in commands))
        self.assertTrue(all(item["metrics"] == "false" for item in commands))

    def test_failed_stage_never_reports_success_or_runs_later_stage(self):
        cases = (
            ("npm run typecheck", "typecheck", "tests/start"),
            ("node scripts/test-phase2-business.mjs", "tests", "build/start"),
            ("node scripts/test-olt-switch-browser.cjs", "tests", "build/start"),
            ("npm run build", "build", "build/success"),
            ("node scripts/test-worker-navigation.mjs", "build", "build/success"),
        )
        for command, stage, forbidden in cases:
            with self.subTest(command=command):
                result, _ = self.run_script(fail=command)
                self.assertEqual(result.returncode, 71, result.stderr)
                self.assertIn("ERP_CI_STAGE " + stage + "/start", result.stdout)
                self.assertNotIn("ERP_CI_STAGE " + stage + "/success", result.stdout)
                self.assertNotIn("ERP_CI_STAGE " + forbidden, result.stdout)

    def test_missing_provisioned_browser_blocks_without_download(self):
        result, commands = self.run_script(fail="node --input-type=commonjs")
        self.assertEqual(result.returncode, 71)
        self.assertNotIn("ERP_CI_STAGE typecheck/start", result.stdout)
        self.assertFalse(any(item["name"] in ("npm", "npx", "apt-get") for item in commands))

    def test_deployment_credentials_are_rejected_without_values_in_output(self):
        for name in ("CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_KEY", "CF_API_TOKEN", "WRANGLER_API_TOKEN"):
            with self.subTest(name=name):
                secret = "synthetic-do-not-print-" + name
                result, commands = self.run_script(variables={name: secret})
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(commands, [])
                self.assertNotIn(secret, result.stdout + result.stderr)

    def test_local_runtime_environment_files_are_rejected(self):
        for name in (".dev.vars", ".dev.vars.production", ".env.production"):
            with self.subTest(name=name):
                local_file = self.root / name
                local_file.write_text("SYNTHETIC=value\n")
                result, commands = self.run_script()
                local_file.unlink()
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(commands, [])

    def test_wrong_sha_or_unknown_mode_stops_before_tests(self):
        for variables in ({"WORKERS_CI_COMMIT_SHA": "b" * 40}, {"ERP_CI_MODE": "typo"}):
            with self.subTest(variables=variables):
                result, commands = self.run_script(variables=variables)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn("ERP_CI_STAGE", result.stdout)
                self.assertFalse(any(item["name"] in ("node", "npm", "python3") for item in commands))

    def test_legacy_dependency_setup_is_retained(self):
        command = "npm install --include=optional --no-audit --no-fund"
        result, commands = self.run_script(variables={"ERP_CI_MODE": "legacy"}, fail=command)
        self.assertEqual(result.returncode, 71)
        self.assertEqual(commands[-1]["args"], command.split()[1:])
        self.assertNotIn("ERP_CI_STAGE", result.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
