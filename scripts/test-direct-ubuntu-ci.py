#!/usr/bin/env python3
"""Synthetic coordinator tests: real local Git, mocked Docker verification.

No Oracle host, GitHub, Cloudflare, application build or production data is used.
"""
import contextlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

SPEC = importlib.util.spec_from_file_location("direct_ci", Path(__file__).with_name("direct-ubuntu-ci.py"))
ci = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ci)


def git(repo, *args):
    env = {**os.environ, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
           "GIT_AUTHOR_NAME": "Synthetic CI", "GIT_COMMITTER_NAME": "Synthetic CI",
           "GIT_AUTHOR_EMAIL": "ci@example.invalid", "GIT_COMMITTER_EMAIL": "ci@example.invalid"}
    return subprocess.check_output(["git", "-c", "core.hooksPath=/dev/null", "-C", str(repo), *args],
                                   env=env, stderr=subprocess.DEVNULL, text=True).strip()


class LocalRunner(ci.Runner):
    """Test-only local transport and synthetic container, absent from the CLI."""
    def __init__(self, config, remote, **kwargs):
        super().__init__(config, **kwargs)
        self.test_remote = str(remote)
        self.calls = []
        self.fail_stage = None
        self.fail_markers = []
        self.after_verify = None

    def preflight(self):
        self.image = {"id": "sha256:" + "1" * 64, "os": "linux", "architecture": "arm64"}

    def remote_url(self):
        return self.test_remote

    def git(self, *args, **kwargs):
        # Local file transport is enabled only in this test subclass.
        kwargs["local"] = True
        return super().git(*args, **kwargs)

    def run_container(self, args, logfile, name):
        stage = "dependencies" if "ci" in args[-6:] else "verification"
        self.calls.append((stage, args))
        logfile.write_text("synthetic container output\n")
        logfile.chmod(0o600)
        if stage == "verification" and self.after_verify:
            self.after_verify(logfile.parent / "source")
        failed = stage == self.fail_stage
        return {"exit_code": 1 if failed else 0, "markers": self.fail_markers if failed else (ci.MARKERS[:] if stage == "verification" else []), "log_bytes": logfile.stat().st_size}


class CoordinatorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.remote, self.repo = self.root / "remote.git", self.root / "source"
        self.remote.mkdir()
        self.repo.mkdir()
        git(self.remote, "init", "--bare", "--initial-branch=main", "--quiet")
        git(self.repo, "init", "--initial-branch=main", "--quiet")
        (self.repo / "source.txt").write_text("baseline\n")
        (self.repo / "worker-configuration.d.ts").write_text("original declaration\n")
        (self.repo / "scripts").mkdir()
        (self.repo / "scripts/cloudflare-workers-build.sh").write_text("#!/bin/bash\n# ERP_DIRECT_CI_CONTRACT=1\n")
        git(self.repo, "add", ".")
        git(self.repo, "commit", "--quiet", "-m", "Synthetic baseline")
        self.base = git(self.repo, "rev-parse", "HEAD")
        git(self.repo, "remote", "add", "origin", str(self.remote))
        git(self.repo, "push", "--quiet", "origin", "main")
        git(self.repo, "checkout", "--quiet", "-b", "approved/feature")
        git(self.repo, "push", "--quiet", "origin", "approved/feature")
        (self.repo / "source.txt").write_text("candidate\n")
        git(self.repo, "commit", "--quiet", "-am", "Synthetic candidate")
        self.sha = git(self.repo, "rev-parse", "HEAD")
        self.config = dict(schema_version=1, repository=str(self.repo), remote="origin",
                           source_branches=["main", "approved/feature"], push_branches=["approved/feature"],
                           state_dir=str(self.root / "state"), container_image="sha256:" + "1" * 64,
                           poll_seconds=120, timeout_seconds=60, retain_runs=3, memory="8g", cpus="4")
        self.runner = LocalRunner(self.config, self.remote)

    def tearDown(self):
        self.temp.cleanup()

    def remote_head(self):
        return git(self.remote, "rev-parse", "refs/heads/approved/feature")

    def push_run(self):
        with self.runner.lock():
            return self.runner.run("approved/feature", self.sha, push=True)

    def test_success_publishes_only_exact_verified_commit(self):
        result = self.push_run()
        self.assertEqual(result["outcome"], "passed")
        self.assertTrue(result["pushed"])
        self.assertEqual(self.remote_head(), self.sha)
        self.assertEqual([x[0] for x in self.runner.calls], ["dependencies", "verification"])
        self.assertEqual(result["stages"]["verification"]["markers"], ci.MARKERS)

    def test_global_follow_tags_setting_cannot_publish_unapproved_tags(self):
        git(self.repo, "config", "push.followTags", "true")
        git(self.repo, "tag", "-a", "unapproved-tag", "-m", "Synthetic tag")
        self.assertEqual(self.push_run()["outcome"], "passed")
        self.assertEqual(git(self.remote, "tag", "--list"), "")

    def test_lost_push_response_records_unknown_instead_of_false_no_write(self):
        original = self.runner.git
        def lost_response(*args, **kwargs):
            value = original(*args, **kwargs)
            if args[0] == "push":
                raise ci.CIError("Synthetic lost push response")
            return value
        with mock.patch.object(self.runner, "git", lost_response):
            result = self.push_run()
        self.assertEqual(self.remote_head(), self.sha)
        self.assertEqual(result["outcome"], "failed")
        self.assertIsNone(result["pushed"])
        self.assertEqual(result["push_status"], "unconfirmed")

    def test_every_failed_verification_stage_blocks_push(self):
        self.runner.fail_stage = "verification"
        for length in (1, 3, 5):
            with self.subTest(stage=ci.MARKERS[length - 1]):
                self.runner.fail_markers = ci.MARKERS[:length]
                result = self.push_run()
                self.assertEqual(result["outcome"], "failed")
                self.assertFalse(result["pushed"])
                self.assertEqual(self.remote_head(), self.base)

    def test_dependency_failure_blocks_all_checks_and_push(self):
        self.runner.fail_stage = "dependencies"
        result = self.push_run()
        self.assertEqual(result["outcome"], "failed")
        self.assertEqual([x[0] for x in self.runner.calls], ["dependencies"])
        self.assertEqual(self.remote_head(), self.base)

    def test_missing_or_reordered_success_markers_block_push(self):
        original = self.runner.run_container
        for markers in (ci.MARKERS[:-1], list(reversed(ci.MARKERS)), ci.MARKERS + ci.MARKERS):
            def altered(*args):
                result = original(*args)
                if result["markers"]:
                    result["markers"] = markers
                return result
            with mock.patch.object(self.runner, "run_container", altered):
                self.assertEqual(self.push_run()["outcome"], "failed")
                self.assertEqual(self.remote_head(), self.base)

    def test_dirty_original_checkout_is_preserved(self):
        (self.repo / "source.txt").write_text("uncommitted work must survive\n")
        (self.repo / "private-untracked.txt").write_text("not part of the candidate\n")
        def inspect(checkout):
            self.assertEqual((checkout / "source.txt").read_text(), "candidate\n")
            self.assertFalse((checkout / "private-untracked.txt").exists())
            self.assertEqual(git(checkout, "remote"), "")
        self.runner.after_verify = inspect
        self.assertEqual(self.push_run()["outcome"], "passed")
        self.assertEqual((self.repo / "source.txt").read_text(), "uncommitted work must survive\n")
        self.assertTrue((self.repo / "private-untracked.txt").exists())

    def test_local_branch_movement_blocks_push(self):
        self.runner.after_verify = lambda _: git(self.repo, "commit", "--quiet", "--allow-empty", "-m", "Concurrent local work")
        result = self.push_run()
        self.assertEqual(result["outcome"], "failed")
        self.assertIn("Local source branch moved", result["error"])
        self.assertEqual(self.remote_head(), self.base)

    def move_remote(self):
        moved = git(self.repo, "commit-tree", git(self.repo, "rev-parse", "HEAD^{tree}"), "-p", self.base, "-m", "Concurrent remote work")
        git(self.repo, "push", "--quiet", str(self.remote), moved + ":refs/heads/approved/feature")
        return moved

    def test_remote_movement_blocks_push(self):
        moved = []
        self.runner.after_verify = lambda _: moved.append(self.move_remote())
        result = self.push_run()
        self.assertEqual(result["outcome"], "failed")
        self.assertIn("Remote branch changed", result["error"])
        self.assertEqual(self.remote_head(), moved[0])

    def test_divergent_race_after_remote_check_is_rejected_by_git(self):
        original = self.runner.remote_state
        calls, moved = [], []
        def raced(branch):
            state = original(branch)
            calls.append(branch)
            if len(calls) == 2:
                moved.append(self.move_remote())
            return state
        with mock.patch.object(self.runner, "remote_state", raced):
            result = self.push_run()
        self.assertEqual(result["outcome"], "failed")
        self.assertEqual(self.remote_head(), moved[0])

    def test_main_default_tag_and_unapproved_refs_are_rejected(self):
        for branch in ("main", "master", "unapproved", "refs/tags/v1", "refs/pull/1/head", "../evil", "-bad"):
            with self.subTest(branch=branch), self.assertRaises(ci.CIError):
                self.runner.run(branch, self.sha, push=True)
        git(self.remote, "symbolic-ref", "HEAD", "refs/heads/approved/feature")
        with self.assertRaisesRegex(ci.CIError, "default branch"):
            self.push_run()
        self.assertEqual(self.runner.calls, [])

    def test_expected_sha_is_required_and_must_match(self):
        for expected in (None, self.base, "abc"):
            with self.subTest(expected=expected), self.assertRaises(ci.CIError):
                self.runner.run("approved/feature", expected, push=True)
        self.assertEqual(self.runner.calls, [])

    def test_poll_deduplicates_same_sha_and_configuration(self):
        first = self.runner.run("main", deduplicate=True)
        second = self.runner.run("main", deduplicate=True)
        self.assertEqual(first["outcome"], "passed")
        self.assertTrue(second["deduplicated"])
        self.assertEqual(len(self.runner.calls), 2)
        self.runner.config["memory"] = "6g"
        third = self.runner.run("main", deduplicate=True)
        self.assertNotIn("deduplicated", third)
        self.assertEqual(len(self.runner.calls), 4)

    def test_failed_poll_is_deduplicated_but_explicit_run_retries(self):
        self.runner.fail_stage = "verification"
        self.assertEqual(self.runner.run("main", deduplicate=True)["outcome"], "failed")
        self.assertTrue(self.runner.run("main", deduplicate=True)["deduplicated"])
        self.runner.fail_stage = None
        self.assertEqual(self.runner.run("main")["outcome"], "passed")
        self.assertEqual(len(self.runner.calls), 4)

    def test_global_lock_released_after_failure(self):
        other = LocalRunner(self.config, self.remote)
        with self.runner.lock():
            with self.assertRaisesRegex(ci.CIError, "active"), other.lock():
                pass
        with other.lock():
            self.runner.fail_stage = "verification"
            self.assertEqual(self.runner.run("main")["outcome"], "failed")
        with self.runner.lock():
            pass

    def test_docker_mounts_network_limits_and_clean_environment(self):
        self.runner.preflight()
        checkout, home = self.root / "run-source", self.root / "run-home"
        for dependencies in (True, False):
            args = self.runner.container_command(checkout, home, "erp-direct-ci-fixture", self.sha, dependencies)
            self.assertEqual(args[args.index("--network") + 1], "bridge" if dependencies else "none")
            self.assertIn("--read-only", args)
            self.assertIn("--cap-drop=ALL", args)
            self.assertIn("--security-opt=no-new-privileges", args)
            self.assertIn(f"type=bind,src={checkout / '.git'},dst=/workspace/.git,readonly", args)
            self.assertEqual(args[args.index("--entrypoint") + 1], "/usr/bin/env")
            self.assertIn("-i", args)
            self.assertNotIn("docker.sock", " ".join(args))
            self.assertEqual("--ignore-scripts" in args, dependencies)
            self.assertNotIn("NPM_CONFIG_IGNORE_SCRIPTS", " ".join(args))
        with mock.patch.dict(os.environ, {"CLOUDFLARE_API_TOKEN": "SYNTHETIC_SECRET", "GIT_TRACE": "1", "GIT_SSH_COMMAND": "bad"}):
            env = ci.host_env(auth=True)
            self.assertNotIn("CLOUDFLARE_API_TOKEN", env)
            self.assertNotIn("GIT_TRACE", env)
            self.assertNotIn("GIT_SSH_COMMAND", env)

    def test_only_generated_worker_declaration_is_preserved_and_normalized(self):
        def generate(checkout):
            (checkout / "worker-configuration.d.ts").write_text("synthetic regenerated declarations\n")
        self.runner.after_verify = generate
        result = self.push_run()
        self.assertEqual(result["outcome"], "passed")
        generated = result["generated_declaration"]
        run = self.runner.state / "runs" / result["run_id"]
        self.assertEqual((run / generated["artifact"]).read_text(), "synthetic regenerated declarations\n")
        self.assertEqual((run / "source/worker-configuration.d.ts").read_text(), "original declaration\n")
        self.assertEqual((self.repo / "worker-configuration.d.ts").read_text(), "original declaration\n")

    def test_any_other_tracked_change_blocks_push(self):
        self.runner.after_verify = lambda checkout: (checkout / "source.txt").write_text("changed during build\n")
        result = self.push_run()
        self.assertEqual(result["outcome"], "failed")
        self.assertEqual(self.remote_head(), self.base)

    def test_generated_declaration_deletion_or_symlink_is_rejected(self):
        for symlink in (False, True):
            def mutate(checkout):
                path = checkout / "worker-configuration.d.ts"
                path.unlink()
                if symlink:
                    path.symlink_to("source.txt")
            self.runner.after_verify = mutate
            with self.subTest(symlink=symlink):
                self.assertEqual(self.push_run()["outcome"], "failed")
                self.assertEqual(self.remote_head(), self.base)

    def test_receipts_are_private_and_retention_is_bounded(self):
        self.runner.config["retain_runs"] = 2
        for _ in range(3):
            self.runner.run("main")
        runs = list((self.runner.state / "runs").iterdir())
        self.assertEqual(len(runs), 2)
        self.assertEqual(self.runner.latest_path.stat().st_mode & 0o777, 0o600)
        for run in runs:
            self.assertEqual((run / "receipt.json").stat().st_mode & 0o777, 0o600)

    def test_timeout_removes_container_and_terminates_client(self):
        self.runner.config["timeout_seconds"] = 0.01
        removed, children = [], []
        popen = subprocess.Popen
        def spawn(*args, **kwargs):
            child = popen(*args, **kwargs)
            children.append(child)
            return child
        def cleanup(args, **_):
            removed.append(args)
            return ""
        with mock.patch.object(ci, "command", cleanup), mock.patch.object(ci.subprocess, "Popen", spawn):
            with self.assertRaisesRegex(ci.CIError, "timed out"):
                ci.Runner.run_container(self.runner, ["python3", "-c", "import time; time.sleep(30)"], self.root / "timeout.log", "erp-direct-ci-synthetic")
        self.assertIn(["docker", "rm", "--force", "erp-direct-ci-synthetic"], removed)
        self.assertIsNotNone(children[0].poll())

    def test_failed_timeout_cleanup_is_reported_and_stops_further_work(self):
        self.runner.config["timeout_seconds"] = 0.01
        name = "erp-direct-ci-" + "a" * 32
        with mock.patch.object(ci, "command", side_effect=ci.CIError("Synthetic daemon unavailable")):
            with self.assertRaisesRegex(ci.CIInterrupted, "cleanup could not be confirmed"):
                ci.Runner.run_container(self.runner, ["python3", "-c", "import time; time.sleep(30)"], self.root / "cleanup.log", name)
        self.assertEqual(self.runner.unconfirmed_container, name)

    def test_exited_client_with_unconfirmed_daemon_cleanup_stops_poll(self):
        original_stage, original_command = self.runner.run_container, ci.command
        def stage(args, logfile, name):
            if "ci" in args[-6:]:
                return original_stage(args, logfile, name)
            return ci.Runner.run_container(self.runner, ["python3", "-c", "raise SystemExit(2)"], logfile, name)
        def command(args, **kwargs):
            if args[0] == "docker":
                raise ci.CIError("Synthetic daemon connection lost")
            return original_command(args, **kwargs)
        with mock.patch.object(self.runner, "run_container", stage), mock.patch.object(ci, "command", command):
            with self.assertRaisesRegex(ci.CIInterrupted, "cleanup could not be confirmed"):
                self.runner.poll()
        latest = self.runner.latest()
        self.assertEqual(latest["main"]["outcome"], "interrupted")
        self.assertEqual(latest["main"]["cleanup_unconfirmed"], latest["main"]["stages"]["verification"]["container_name"])
        self.assertNotIn("approved/feature", latest)

    def test_log_is_bounded_and_markers_survive_output_cap(self):
        self.runner.config["timeout_seconds"] = 10
        code = "print('x'*4096);" + ";".join("print(" + repr(value) + ")" for value in ci.MARKERS)
        with mock.patch.object(ci, "command", return_value=""), mock.patch.object(ci, "LOG_LIMIT", 128):
            result = ci.Runner.run_container(self.runner, ["python3", "-c", code], self.root / "bounded.log", "erp-direct-ci-synthetic")
        self.assertEqual(result["exit_code"], 0)
        self.assertEqual(result["markers"], ci.MARKERS)
        self.assertEqual((self.root / "bounded.log").stat().st_size, 128)

    def test_config_rejects_wide_permissions_unknown_keys_and_source_state_overlap(self):
        path = self.root / "config.json"
        for patch in ({"state_dir": str(self.repo / "state")}, {"surprise": True}, {"push_branches": ["main"]},
                      {"container_image": "node:latest"}, {"source_branches": ["refs/pull/1/head"]}):
            path.write_text(json.dumps({**self.config, **patch}))
            path.chmod(0o600)
            with self.subTest(patch=patch), self.assertRaises(ci.CIError):
                ci.load_config(path)
        path.write_text(json.dumps(self.config))
        path.chmod(0o644)
        with self.assertRaisesRegex(ci.CIError, "owner-only"):
            ci.load_config(path)
        path.chmod(0o600)
        self.assertEqual(ci.load_config(path)["repository"], str(self.repo))

    def test_https_remote_rejects_credentials_ssh_and_split_push_target(self):
        real = ci.Runner(self.config)
        for fetch, push in (("https://user:token@example.invalid/repo.git",) * 2,
                            ("ssh://example.invalid/repo.git",) * 2,
                            ("https://example.invalid/repo.git", "https://example.invalid/other.git")):
            with mock.patch.object(real, "git", side_effect=[fetch, push]), self.assertRaises(ci.CIError):
                real.remote_url()

    def test_install_refuses_rebinding_existing_user_timer(self):
        home = self.root / "user-home"
        units = home / ".config/systemd/user"
        units.mkdir(parents=True)
        (units / "erp-direct-ci.service").write_text("# Direct CI config: /different/config.json\n")
        (units / "erp-direct-ci.service").chmod(0o600)
        self.runner.config_path = self.root / "config.json"
        with mock.patch.object(ci.Path, "home", return_value=home), mock.patch.object(ci, "command") as execute:
            with self.assertRaisesRegex(ci.CIError, "different configuration"):
                self.runner.install_user()
            execute.assert_not_called()

    def test_remote_destination_change_cannot_redirect_a_tested_push(self):
        other = self.root / "other.git"
        git(self.root, "clone", "--quiet", "--bare", str(self.remote), str(other))
        self.runner.after_verify = lambda _: setattr(self.runner, "test_remote", str(other))
        result = self.push_run()
        self.assertEqual(result["outcome"], "failed")
        self.assertIn("destination changed", result["error"])
        self.assertEqual(self.remote_head(), self.base)
        self.assertEqual(git(other, "rev-parse", "refs/heads/approved/feature"), self.base)

    def test_old_canonical_script_is_blocked_before_dependency_execution(self):
        (self.repo / "scripts/cloudflare-workers-build.sh").write_text("#!/bin/bash\necho legacy\n")
        git(self.repo, "commit", "--quiet", "-am", "Synthetic old canonical contract")
        self.sha = git(self.repo, "rev-parse", "HEAD")
        result = self.push_run()
        self.assertEqual(result["outcome"], "failed")
        self.assertIn("lacks canonical direct CI contract", result["error"])
        self.assertEqual(self.runner.calls, [])

    def test_deleted_source_branch_does_not_starve_later_poll_branches(self):
        self.runner.config["source_branches"] = ["deleted", "main"]
        result = self.runner.poll()
        self.assertEqual([r["outcome"] for r in result], ["blocked", "passed"])
        self.assertEqual(self.runner.latest()["deleted"]["outcome"], "blocked")

    def test_running_receipt_is_never_deduplicated(self):
        first = self.runner.run("main")
        latest = self.runner.latest()
        latest["main"]["outcome"] = "running"
        ci.atomic_json(self.runner.latest_path, latest)
        second = self.runner.run("main", deduplicate=True)
        self.assertNotEqual(first["run_id"], second["run_id"])
        self.assertNotIn("deduplicated", second)

    def test_symlink_state_runs_or_unit_paths_are_refused(self):
        target = self.root / "unrelated"
        target.mkdir(mode=0o700)
        state = self.root / "other-state"
        state.mkdir(mode=0o700)
        (state / "runs").symlink_to(target, target_is_directory=True)
        with self.assertRaisesRegex(ci.CIError, "state directories"):
            ci.Runner({**self.config, "state_dir": str(state)})
        home = self.root / "user-home"
        units = home / ".config/systemd/user"
        units.mkdir(parents=True)
        protected = target / "preserve.txt"
        protected.write_text("preserve\n")
        (units / "erp-direct-ci.service").symlink_to(protected)
        self.runner.config_path = self.root / "config.json"
        with mock.patch.object(ci.Path, "home", return_value=home), self.assertRaisesRegex(ci.CIError, "symlink"):
            self.runner.install_user()
        self.assertEqual(protected.read_text(), "preserve\n")

    def test_unqualified_docker_userns_mapping_is_blocked(self):
        real = ci.Runner(self.config)
        with mock.patch.object(real, "git", return_value=str(self.repo)), mock.patch.object(real, "remote_url", return_value="https://example.invalid/repo.git"), \
             mock.patch.object(ci, "command", side_effect=[json.dumps("unix:///var/run/docker.sock"), json.dumps(["name=rootless"])]):
            with self.assertRaisesRegex(ci.CIError, "Rootless/userns"):
                real.preflight()

    def test_interrupted_poll_records_receipt_and_stops_before_next_branch(self):
        def interrupt(_):
            raise ci.CIInterrupted("Synthetic interruption")
        self.runner.after_verify = interrupt
        with self.assertRaises(ci.CIInterrupted):
            self.runner.poll()
        self.assertEqual([stage for stage, _ in self.runner.calls], ["dependencies", "verification"])
        latest = self.runner.latest()
        self.assertEqual(latest["main"]["outcome"], "interrupted")
        self.assertNotIn("approved/feature", latest)
        self.runner.after_verify = None
        result = self.runner.run("main", deduplicate=True)
        self.assertEqual(result["outcome"], "passed")
        self.assertNotIn("deduplicated", result)


if __name__ == "__main__":
    unittest.main(verbosity=2)
