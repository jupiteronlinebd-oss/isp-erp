"""Run the real deployment script against private fixtures; no host service access."""
import json
import os
from pathlib import Path
import stat
import subprocess
import tarfile
import tempfile
import unittest


SOURCES = (
    "receiver.py", "backup.py", "history.py", "history_series.py", "history_live.py", "recovery/module_stage.py",
    "recovery/module_reconcile.py", "recovery/module_plan.py", "recovery/snapshot.py",
)


def tree(path):
    result = {}
    for child in sorted(path.rglob("*")):
        name = str(child.relative_to(path))
        mode = stat.S_IMODE(child.lstat().st_mode)
        if child.is_symlink():
            result[name] = ("link", mode, os.readlink(child))
        elif child.is_dir():
            result[name] = ("directory", mode)
        else:
            result[name] = ("file", mode, child.read_bytes())
    return result


class CodeDeploymentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="receiver-deploy-test-")
        self.addCleanup(self.temp.cleanup)
        self.fixture = Path(self.temp.name)
        self.stage_temp = tempfile.TemporaryDirectory(prefix="jupiterbd-receiver-stage-", dir="/tmp")
        self.addCleanup(self.stage_temp.cleanup)
        self.stage = Path(self.stage_temp.name)
        self.root = self.fixture / "service"
        self.app = self.root / "app"
        self.app.mkdir(parents=True)
        self.app.chmod(0o755)
        self.old_sources = {"receiver.py": "VERSION = 'old receiver'\n", "backup.py": "VERSION = 'old backup'\n"}
        for name, body in self.old_sources.items():
            (self.app / name).write_text(body)
        (self.app / "operator-note.txt").write_text("Preserve existing unrelated app file\n")
        (self.root / "config").mkdir()
        (self.root / "data").mkdir()
        (self.root / "config/receiver.env").write_text("COLLECTOR_TOKEN=fixture-only\n")
        (self.root / "data/receiver.db").write_bytes(b"opaque fixture database; never opened")
        (self.root / "compose.yaml").write_text("fixture compose; must remain unchanged\n")
        self.protected = {name: (self.root / name).read_bytes() for name in
                          ("config/receiver.env", "data/receiver.db", "compose.yaml")}
        (self.stage / "recovery").mkdir(mode=0o700)
        self.new_sources = {name: "VERSION = " + repr("new " + name) + "\n" for name in SOURCES}
        for name, body in self.new_sources.items():
            (self.stage / name).write_text(body)

        original = Path(__file__).with_name("deploy-code-only.sh").read_text()
        self.assertEqual(original.count("ROOT=/opt/jupiterbd-collector\n"), 1)
        self.assertEqual(original.count("LOCK=/tmp/jupiterbd-oracle-receiver-deploy.lock\n"), 1)
        # Only fixed fixture roots are substituted; the deployment logic is exact.
        original = original.replace("ROOT=/opt/jupiterbd-collector\n", f"ROOT={self.root}\n")
        original = original.replace("LOCK=/tmp/jupiterbd-oracle-receiver-deploy.lock\n",
                                    f"LOCK={self.fixture / 'deploy.lock'}\n")
        self.script = self.fixture / "deploy.sh"
        self.script.write_text(original)
        self.bin = self.fixture / "bin"
        self.bin.mkdir()
        self.mock("sudo", "#!/usr/bin/env bash\nset -eu\n[[ ${1:-} == -n ]] || exit 91\nshift\nexec \"$@\"\n")
        self.mock("sleep", "#!/usr/bin/env bash\nexit 0\n")
        self.mock("docker", r'''#!/usr/bin/env python3
import json, os, pathlib, sys
root = pathlib.Path(os.environ['DEPLOY_TEST_ROOT'])
expected = ['compose', '-f', str(root/'compose.yaml'), '--project-directory', str(root), 'up', '-d', '--no-deps', '--force-recreate', 'receiver']
if sys.argv[1:] != expected:
    raise SystemExit(93)
log = pathlib.Path(os.environ['DEPLOY_TEST_LOG'])
calls = log.read_text().splitlines() if log.exists() else []
names = json.loads(os.environ['DEPLOY_TEST_SOURCES'])
code = {name: (root/'app'/name).read_text() if (root/'app'/name).is_file() else None for name in names}
with log.open('a') as output:
    output.write(json.dumps(code) + '\n')
failure = os.environ.get('DEPLOY_TEST_FAIL_START')
if failure == 'always' or (not calls and failure == '1'):
    raise SystemExit(47)
''')
        self.mock("curl", r'''#!/usr/bin/env python3
import os, pathlib, sys
if sys.argv[-1] != 'http://127.0.0.1:18080/health':
    raise SystemExit(94)
receiver = (pathlib.Path(os.environ['DEPLOY_TEST_ROOT'])/'app/receiver.py').read_text()
log = pathlib.Path(os.environ['DEPLOY_TEST_LOG'])
if os.environ.get('DEPLOY_TEST_FAIL_ROLLBACK_HEALTH') == '1' and log.exists() and len(log.read_text().splitlines()) >= 2:
    print('{"status": "degraded"}')
    raise SystemExit(0)
if os.environ.get('DEPLOY_TEST_FAIL_HEALTH') == '1' and "'new receiver.py'" in receiver:
    raise SystemExit(22)
print('{"status": "ok"}')
''')
        self.env = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ["PATH"],
                        DEPLOY_TEST_ROOT=str(self.root), DEPLOY_TEST_LOG=str(self.fixture / "docker.jsonl"),
                        DEPLOY_TEST_SOURCES=json.dumps(SOURCES))

    def mock(self, name, body):
        path = self.bin / name
        path.write_text(body)
        path.chmod(0o755)

    def deploy(self, expect_recovery=False, **env):
        result = subprocess.run(["bash", str(self.script), str(self.stage)], env={**self.env, **env},
                                text=True, capture_output=True, timeout=20)
        for name, expected in self.protected.items():
            self.assertEqual((self.root / name).read_bytes(), expected)
        self.assertFalse((self.stage / "__pycache__").exists())
        remaining = list(self.root.glob(".receiver-code.*"))
        self.assertEqual(len(remaining), int(expect_recovery), result.stdout + result.stderr)
        return result

    def calls(self):
        path = self.fixture / "docker.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def check_backup(self, old):
        backups = list((self.root / "backups/code").glob("*.tar.gz"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(stat.S_IMODE(backups[0].stat().st_mode), 0o600)
        with tarfile.open(backups[0]) as archive:
            for name, entry in old.items():
                if entry[0] == "file":
                    self.assertEqual(archive.extractfile("app/" + name).read(), entry[2])
        return backups[0]

    def previous_history(self):
        (self.app / "history.py").write_text("VERSION = 'old history'\n")
        (self.app / "recovery").mkdir(mode=0o700)
        (self.app / "recovery/module_stage.py").write_text("VERSION = 'old helper'\n")
        (self.app / "recovery/operator-helper.py").write_text("VERSION = 'preserve extra helper'\n")

    def test_complete_new_bundle_is_present_before_service_recreation(self):
        old = tree(self.app)
        result = self.deploy()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.calls(), [self.new_sources])
        for name, content in self.new_sources.items():
            self.assertEqual((self.app / name).read_text(), content)
        self.assertEqual((self.app / "operator-note.txt").read_bytes(), old["operator-note.txt"][2])
        self.assertEqual(stat.S_IMODE(self.app.stat().st_mode), 0o755)
        self.check_backup(old)

    def test_success_preserves_other_recovery_files_and_directory_mode(self):
        self.previous_history()
        old = tree(self.app)
        result = self.deploy()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.calls(), [self.new_sources])
        self.assertEqual((self.app / "recovery/operator-helper.py").read_bytes(), old["recovery/operator-helper.py"][2])
        self.assertEqual(stat.S_IMODE((self.app / "recovery").stat().st_mode), 0o700)
        self.check_backup(old)

    def test_previous_compiled_helpers_are_not_reused(self):
        self.previous_history()
        cache = self.app / "recovery/__pycache__"
        cache.mkdir()
        (cache / "module_stage.cpython-312.pyc").write_bytes(b"stale compiled helper")
        (cache / "operator_helper.cpython-312.pyc").write_bytes(b"unrelated cached helper")
        (self.app / "history.pyc").write_bytes(b"legacy compiled history")
        old = tree(self.app)
        result = self.deploy()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse((cache / "module_stage.cpython-312.pyc").exists())
        self.assertFalse((self.app / "history.pyc").exists())
        self.assertEqual((cache / "operator_helper.cpython-312.pyc").read_bytes(), b"unrelated cached helper")
        self.assertEqual(self.calls(), [self.new_sources])
        self.check_backup(old)

    def test_missing_helper_fails_before_any_code_or_service_change(self):
        old = tree(self.app)
        (self.stage / "recovery/snapshot.py").unlink()
        result = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(tree(self.app), old)
        self.assertEqual(self.calls(), [])
        self.assertFalse((self.root / "backups").exists())

    def test_invalid_helper_syntax_fails_before_any_code_or_service_change(self):
        old = tree(self.app)
        (self.stage / "recovery/module_stage.py").write_text("def broken(:\n")
        result = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(tree(self.app), old)
        self.assertEqual(self.calls(), [])

    def test_failed_recreation_restores_previously_absent_files_and_directory(self):
        old = tree(self.app)
        result = self.deploy(DEPLOY_TEST_FAIL_START="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(tree(self.app), old)
        calls = self.calls()
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0], self.new_sources)
        self.assertEqual(calls[1], {name: self.old_sources.get(name) for name in SOURCES})
        self.assertFalse((self.app / "history.py").exists())
        self.assertFalse((self.app / "recovery").exists())
        self.check_backup(old)

    def test_failed_health_restores_existing_complete_code_generation(self):
        self.previous_history()
        old = tree(self.app)
        result = self.deploy(DEPLOY_TEST_FAIL_HEALTH="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(tree(self.app), old)
        self.assertEqual(len(self.calls()), 2)
        self.assertEqual(self.calls()[0], self.new_sources)
        self.check_backup(old)

    def test_failed_rollback_recreation_keeps_both_code_generations(self):
        old = tree(self.app)
        result = self.deploy(expect_recovery=True, DEPLOY_TEST_FAIL_START="always")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(tree(self.app), old)
        self.assertEqual(len(self.calls()), 2)
        candidate = next(self.root.glob(".receiver-code.*")) / "app"
        for name, content in self.new_sources.items():
            self.assertEqual((candidate / name).read_text(), content)
        self.assertIn("Receiver recreation failed during rollback", result.stdout)
        self.check_backup(old)

    def test_failed_rollback_health_keeps_both_code_generations(self):
        old = tree(self.app)
        result = self.deploy(expect_recovery=True, DEPLOY_TEST_FAIL_START="1", DEPLOY_TEST_FAIL_ROLLBACK_HEALTH="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(tree(self.app), old)
        self.assertEqual(len(self.calls()), 2)
        candidate = next(self.root.glob(".receiver-code.*")) / "app"
        for name, content in self.new_sources.items():
            self.assertEqual((candidate / name).read_text(), content)
        self.assertIn("Receiver health failed during rollback", result.stdout)
        self.check_backup(old)

    def test_symlinked_staged_helper_is_rejected(self):
        old = tree(self.app)
        helper = self.stage / "recovery/module_plan.py"
        helper.unlink()
        helper.symlink_to(self.stage / "receiver.py")
        result = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(tree(self.app), old)
        self.assertEqual(self.calls(), [])

    def test_symlinked_existing_recovery_directory_is_rejected(self):
        outside = self.fixture / "outside"
        outside.mkdir()
        (outside / "module_stage.py").write_text("VERSION = 'outside untouched'\n")
        (self.app / "recovery").symlink_to(outside, target_is_directory=True)
        old = tree(self.app)
        result = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(tree(self.app), old)
        self.assertEqual((outside / "module_stage.py").read_text(), "VERSION = 'outside untouched'\n")
        self.assertEqual(self.calls(), [])


if __name__ == "__main__":
    unittest.main()
