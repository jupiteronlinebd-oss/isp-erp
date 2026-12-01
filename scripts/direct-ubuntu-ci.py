#!/usr/bin/env python3
"""Non-deploying Git coordinator for a dedicated Ubuntu CI account.

Only Git transport runs on the host. Candidate npm/code runs in a provisioned,
immutable Docker image without host credentials or production filesystem access.
"""
from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import selectors
import shutil
import signal
import subprocess
import sys
import time
from urllib.parse import urlsplit
import uuid

SHA = re.compile(r"[0-9a-f]{40}\Z")
IMAGE = re.compile(r"(?:sha256:|[^\s,@]+@sha256:)[0-9a-f]{64}\Z")
BRANCH = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,199}\Z")
MARKERS = [f"ERP_CI_STAGE {stage}/{event}" for stage in ("typecheck", "tests", "build") for event in ("start", "success")]
LOG_LIMIT = 8 * 1024 * 1024
HOST_PATH = "/usr/local/bin:/usr/bin:/bin"


class CIError(RuntimeError):
    """A safe, credential-free failure description."""


class CIInterrupted(CIError):
    """Stop all subsequent branches after cleaning up the active stage."""


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def branch_name(value):
    if not isinstance(value, str) or not BRANCH.fullmatch(value) or any(
        part in ("", ".", "..") or part.startswith(".") or part.endswith((".", ".lock"))
        for part in value.split("/")
    ) or ".." in value or value.startswith(("refs/", "pull/")):
        raise CIError("Invalid branch name; only explicit branch names are accepted")
    return value


def absolute_path(value, name):
    if not isinstance(value, str) or any(c in value for c in ("\n", "\r", "\0", ",")):
        raise CIError(f"Invalid {name} path")
    path = Path(value)
    if not path.is_absolute() or path != path.resolve():
        raise CIError(f"{name} must be an absolute path without symlinks")
    return path


def private_file(path):
    stat = path.lstat()
    if not path.is_file() or path.is_symlink() or stat.st_uid != os.getuid() or stat.st_mode & 0o077:
        raise CIError("Configuration must be an owner-only regular file (chmod 600)")


def private_directory(path):
    if path.is_symlink() or not path.is_dir() or path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077:
        raise CIError("CI state directories must be owned by this account with mode 700")


def load_config(path):
    path = absolute_path(str(path), "configuration")
    private_file(path)
    try:
        config = json.loads(path.read_text())
    except (ValueError, OSError):
        raise CIError("Configuration is not valid readable JSON") from None
    defaults = dict(remote="origin", push_branches=[], poll_seconds=120,
                    timeout_seconds=3600, retain_runs=10, memory="8g", cpus="4")
    required = {"schema_version", "repository", "source_branches", "state_dir", "container_image"}
    if not isinstance(config, dict) or required - config.keys() or config.keys() - required - defaults.keys():
        raise CIError("Configuration has missing or unknown fields")
    config = {**defaults, **config}
    if config["schema_version"] != 1:
        raise CIError("Unsupported configuration schema")
    for key in ("source_branches", "push_branches"):
        values = config[key]
        if not isinstance(values, list) or len(values) > 16 or (key == "source_branches" and not values):
            raise CIError(f"{key} must contain explicit approved branches")
        for value in values:
            branch_name(value)
        if len(set(values)) != len(values):
            raise CIError(f"Duplicate {key}")
    if not set(config["push_branches"]).issubset(config["source_branches"]):
        raise CIError("Push branches must also be approved source branches")
    if {"main", "master"} & set(config["push_branches"]):
        raise CIError("Push to main/master is prohibited")
    if not isinstance(config["remote"], str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", config["remote"]):
        raise CIError("Invalid Git remote name")
    if not isinstance(config["container_image"], str) or not IMAGE.fullmatch(config["container_image"]):
        raise CIError("container_image must be an immutable sha256 image ID or digest")
    for key, lower, upper in (("poll_seconds", 60, 86400), ("timeout_seconds", 60, 14400), ("retain_runs", 1, 50)):
        value = config[key]
        if type(value) is not int or not lower <= value <= upper:
            raise CIError(f"Invalid {key}")
    if not isinstance(config["memory"], str) or not re.fullmatch(r"[1-9][0-9]{0,2}[mg]", config["memory"]):
        raise CIError("memory must be a bounded Docker memory value such as 8g")
    try:
        cpus = float(config["cpus"])
    except (TypeError, ValueError):
        raise CIError("Invalid CPU limit") from None
    if not 0.25 <= cpus <= 64:
        raise CIError("Invalid CPU limit")
    config["cpus"] = str(cpus)
    repo = absolute_path(config["repository"], "repository")
    state = absolute_path(config["state_dir"], "state_dir")
    if not repo.is_dir() or state == repo or repo in state.parents or state in repo.parents:
        raise CIError("State and source checkout must be separate dedicated directories")
    if repo.stat().st_uid != os.getuid():
        raise CIError("Repository must belong to the dedicated CI account")
    return config


def host_env(auth=False):
    env = {"PATH": HOST_PATH, "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "GIT_TERMINAL_PROMPT": "0"}
    for key in ("HOME", "XDG_RUNTIME_DIR"):
        if key in os.environ:
            env[key] = os.environ[key]
    if not auth:
        env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="/dev/null")
    return env


def command(args, cwd=None, auth=False, timeout=120):
    try:
        result = subprocess.run(args, cwd=cwd, env=host_env(auth), stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=timeout, check=False, text=True)
    except (OSError, subprocess.TimeoutExpired):
        raise CIError(f"{Path(args[0]).name} command unavailable or timed out") from None
    if result.returncode:
        # Credential helpers may write sensitive diagnostics. Never replay them.
        raise CIError(f"{Path(args[0]).name} command failed (exit {result.returncode}); inspect the host privately")
    return result.stdout.strip()


def atomic_json(path, data):
    temp = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    with temp.open("x", encoding="utf-8") as handle:
        os.chmod(temp, 0o600)
        json.dump(data, handle, indent=2, sort_keys=True)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temp, path)


class Runner:
    def __init__(self, config, config_path=None):
        self.config = config
        self.config_path = Path(config_path) if config_path else None
        self.repo = Path(config["repository"])
        self.state = Path(config["state_dir"])
        self.state.mkdir(mode=0o700, parents=True, exist_ok=True)
        private_directory(self.state)
        (self.state / "runs").mkdir(mode=0o700, exist_ok=True)
        private_directory(self.state / "runs")
        self.latest_path = self.state / "latest.json"
        self.image = None
        self.pinned_remote = None
        self.unconfirmed_container = None
        self.push_attempted = False

    @contextlib.contextmanager
    def lock(self):
        descriptor = os.open(self.state / "run.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            try:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise CIError("Another direct CI operation is active") from None
            yield
        finally:
            os.close(descriptor)

    def git(self, *args, repo=None, auth=False, local=False):
        return command(["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
                        "-c", "protocol.ext.allow=never", "-c", f"protocol.file.allow={'always' if local else 'never'}",
                        "-C", str(repo or self.repo), *args], auth=auth)

    def remote_url(self):
        remote = self.config["remote"]
        fetch_url = self.git("remote", "get-url", remote, auth=True)
        push_url = self.git("remote", "get-url", "--push", remote, auth=True)
        try:
            parsed = urlsplit(fetch_url)
        except ValueError:
            raise CIError("Invalid HTTPS repository URL") from None
        if (fetch_url != push_url or parsed.scheme != "https" or not parsed.hostname or
                parsed.username or parsed.password or parsed.query or parsed.fragment or
                any(c.isspace() for c in fetch_url) or not parsed.path.strip("/")):
            raise CIError("Git remote must use the same credential-free HTTPS repository for fetch and push")
        return fetch_url

    def preflight(self):
        if platform.system() != "Linux" or os.geteuid() == 0:
            raise CIError("Direct CI requires a dedicated non-root Linux account")
        top = self.git("rev-parse", "--show-toplevel")
        if Path(top).resolve() != self.repo:
            raise CIError("repository must name the exact dedicated checkout root")
        self.remote_url()
        try:
            endpoint = json.loads(command(["docker", "context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"] ))
            security = json.loads(command(["docker", "info", "--format", "{{json .SecurityOptions}}"] ))
        except ValueError:
            raise CIError("Unable to inspect the local Docker isolation configuration") from None
        if not isinstance(endpoint, str) or not endpoint.startswith("unix://"):
            raise CIError("Direct CI requires an approved local Unix-socket Docker daemon")
        if not isinstance(security, list) or any("rootless" in item or "userns" in item for item in security):
            raise CIError("Rootless/userns Docker mappings are not qualified for these private bind mounts; no permissions were changed")
        details = command(["docker", "image", "inspect", "--format", "{{.Id}} {{.Os}} {{.Architecture}}",
                           self.config["container_image"]]).split()
        arch = {"aarch64": "arm64", "arm64": "arm64", "x86_64": "amd64"}.get(platform.machine())
        if len(details) != 3 or not IMAGE.fullmatch(details[0]) or details[1:] != ["linux", arch]:
            raise CIError("Provisioned Docker image must match this Linux host architecture")
        self.image = {"id": details[0], "os": details[1], "architecture": details[2]}
        latest = self.latest()
        for receipt in latest.values():
            pending = receipt.get("cleanup_unconfirmed")
            if not pending:
                continue
            if not isinstance(pending, str) or not re.fullmatch(r"erp-direct-ci-[0-9a-f]{32}", pending):
                raise CIError("Invalid pending cleanup receipt; inspect host state privately")
            if command(["docker", "ps", "--all", "--quiet", "--filter", f"name=^/{pending}$"]):
                raise CIError("A previous direct CI container still requires cleanup; no new work started")
            receipt["cleanup_confirmed_at"] = now()
            receipt.pop("cleanup_unconfirmed")
        if latest:
            atomic_json(self.latest_path, latest)

    def latest(self):
        try:
            private_file(self.latest_path)
            value = json.loads(self.latest_path.read_text())
            if not isinstance(value, dict):
                raise ValueError()
            return value
        except FileNotFoundError:
            return {}
        except (ValueError, OSError):
            raise CIError("Local CI receipt index is unreadable") from None

    def remote_state(self, branch):
        result = self.git("ls-remote", "--symref", self.pinned_remote or self.remote_url(), "HEAD", f"refs/heads/{branch}", auth=True)
        default, sha = None, None
        for line in result.splitlines():
            fields = line.split("\t")
            if len(fields) != 2:
                continue
            if fields[1] == "HEAD" and fields[0].startswith("ref: refs/heads/"):
                default = fields[0][len("ref: refs/heads/"):]
            if fields[1] == f"refs/heads/{branch}" and SHA.fullmatch(fields[0]):
                sha = fields[0]
        if default is None:
            raise CIError("Cannot verify the remote default branch; publishing is blocked")
        return default, sha

    def resolve(self, branch, expected, push):
        branch_name(branch)
        if branch not in self.config["source_branches"]:
            raise CIError("Branch is not in source_branches")
        if expected is not None and not SHA.fullmatch(expected):
            raise CIError("Expected commit must be the full 40-character SHA")
        if push:
            if branch not in self.config["push_branches"] or branch in ("main", "master") or expected is None:
                raise CIError("Publishing requires an approved non-main branch and exact expected SHA")
            default, remote_sha = self.remote_state(branch)
            if branch == default:
                raise CIError("Publishing to the remote default branch is prohibited")
            sha = self.git("rev-parse", "--verify", f"refs/heads/{branch}^{{commit}}")
        else:
            self.git("fetch", "--no-tags", "--no-recurse-submodules", self.pinned_remote or self.remote_url(),
                     f"+refs/heads/{branch}:refs/remotes/{self.config['remote']}/{branch}", auth=True)
            sha = self.git("rev-parse", "--verify", f"refs/remotes/{self.config['remote']}/{branch}^{{commit}}")
            remote_sha = sha
        if not SHA.fullmatch(sha) or expected and sha != expected:
            raise CIError("The selected branch does not match the expected commit")
        return sha, remote_sha

    def snapshot(self, sha, checkout):
        checkout.mkdir(mode=0o700)
        self.git("init", "--quiet", str(checkout))
        self.git("fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--depth=1",
                 str(self.repo), sha, repo=checkout, local=True)
        self.git("checkout", "--quiet", "--detach", sha, repo=checkout)
        if self.git("rev-parse", "HEAD", repo=checkout) != sha:
            raise CIError("Isolated checkout identity mismatch")
        # No credentials, hooks or repository remotes are copied from the source.
        if self.git("remote", repo=checkout):
            raise CIError("Unexpected remote in isolated checkout")
        script = checkout / "scripts/cloudflare-workers-build.sh"
        if script.is_symlink() or not script.is_file() or script.stat().st_size > 1024 * 1024 or "# ERP_DIRECT_CI_CONTRACT=1" not in script.read_text().splitlines():
            raise CIError("Selected commit lacks canonical direct CI contract 1; use the approved setup branch until it is integrated")

    def container_command(self, checkout, home, name, sha, dependencies):
        args = ["docker", "run", "--rm", "--pull=never", "--name", name,
                "--read-only", "--user", f"{os.getuid()}:{os.getgid()}", "--cap-drop=ALL",
                "--security-opt=no-new-privileges", "--pids-limit=512", "--memory", self.config["memory"],
                "--cpus", self.config["cpus"], "--network", "bridge" if dependencies else "none",
                "--tmpfs", "/tmp:rw,nosuid,nodev,size=1g", "--workdir", "/workspace",
                "--mount", f"type=bind,src={checkout},dst=/workspace",
                "--mount", f"type=bind,src={checkout / '.git'},dst=/workspace/.git,readonly",
                "--mount", f"type=bind,src={home},dst=/ci-home", "--entrypoint", "/usr/bin/env", self.image["id"],
                "-i", "PATH=/opt/ci-browser/node_modules/.bin:/usr/local/bin:/usr/bin:/bin", "HOME=/ci-home",
                "LANG=C.UTF-8", "CI=true", "WRANGLER_SEND_METRICS=false", "NPM_CONFIG_USERCONFIG=/dev/null",
                "NPM_CONFIG_GLOBALCONFIG=/dev/null", "PLAYWRIGHT_BROWSERS_PATH=/ms-playwright",
                "NODE_PATH=/opt/ci-browser/node_modules", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null",
                "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=safe.directory", "GIT_CONFIG_VALUE_0=/workspace"]
        if dependencies:
            return args + ["npm", "ci", "--include=optional", "--ignore-scripts", "--no-audit", "--no-fund"]
        return args + ["ERP_CI_MODE=direct", f"WORKERS_CI_COMMIT_SHA={sha}", "bash", "scripts/cloudflare-workers-build.sh"]

    def run_container(self, args, logfile, name):
        """Stream bounded output; remove only our own container on every exit."""
        started = time.monotonic()
        found, pending, written, timed_out = [], b"", 0, False
        process = None
        cleanup_unconfirmed = False
        try:
            with logfile.open("xb") as log:
                os.chmod(logfile, 0o600)
                process = subprocess.Popen(args, env=host_env(), stdout=subprocess.PIPE,
                                           stderr=subprocess.STDOUT, start_new_session=True)
                with selectors.DefaultSelector() as selector:
                    selector.register(process.stdout, selectors.EVENT_READ)
                    while selector.get_map():
                        if time.monotonic() - started > self.config["timeout_seconds"]:
                            timed_out = True
                            break
                        for key, _ in selector.select(timeout=0.25):
                            chunk = os.read(key.fileobj.fileno(), 65536)
                            if not chunk:
                                selector.unregister(key.fileobj)
                                continue
                            if written < LOG_LIMIT:
                                bounded = chunk[:LOG_LIMIT - written]
                                log.write(bounded)
                                written += len(bounded)
                            pending += chunk
                            lines = pending.split(b"\n")
                            pending = lines.pop()[-4096:]
                            for line in lines:
                                marker = line.decode("utf-8", "replace").strip()
                                if marker in MARKERS and len(found) <= len(MARKERS):
                                    found.append(marker)
                if timed_out:
                    raise CIError("Container stage timed out")
                code = process.wait(timeout=10)
                return {"exit_code": code, "markers": found, "log_bytes": written}
        except (OSError, subprocess.TimeoutExpired):
            raise CIError("Container stage could not complete") from None
        finally:
            # Killing the client alone does not stop a running Docker container.
            try:
                command(["docker", "rm", "--force", name], timeout=30)
            except CIError:
                # Client exit does not prove the daemon-side container stopped.
                # A successful empty query is the only fallback absence proof.
                if process is not None:
                    try:
                        cleanup_unconfirmed = bool(command(["docker", "ps", "--all", "--quiet", "--filter",
                                                            f"name=^/{name}$"], timeout=30))
                    except CIError:
                        cleanup_unconfirmed = True
            if process is not None and process.poll() is None:
                try:
                    os.killpg(process.pid, signal.SIGTERM)
                    process.wait(timeout=5)
                except (ProcessLookupError, subprocess.TimeoutExpired):
                    with contextlib.suppress(ProcessLookupError):
                        os.killpg(process.pid, signal.SIGKILL)
                    process.wait(timeout=5)
            if process is not None and process.stdout is not None:
                process.stdout.close()
            if cleanup_unconfirmed:
                self.unconfirmed_container = name
                raise CIInterrupted(f"Container cleanup could not be confirmed for {name}; further work stopped")

    def publish(self, branch, sha, remote_before, receipt=None, receipt_path=None):
        if self.remote_url() != self.pinned_remote:
            raise CIError("Configured Git destination changed during verification; nothing was pushed")
        if self.git("rev-parse", "--verify", f"refs/heads/{branch}^{{commit}}") != sha:
            raise CIError("Local source branch moved during verification; nothing was pushed")
        default, remote_now = self.remote_state(branch)
        if branch == default or branch in ("main", "master") or remote_now != remote_before:
            raise CIError("Remote branch changed or became protected; nothing was pushed")
        # Ordinary Git push retains server-side fast-forward/ruleset protections.
        # There is no force, force-with-lease, auto-merge or automatic retry.
        self.push_attempted = True
        if receipt is not None and receipt_path is not None:
            receipt.update(pushed=None, push_status="unconfirmed", push_attempted_at=now())
            atomic_json(receipt_path, receipt)
        self.git("push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no",
                 self.pinned_remote, f"{sha}:refs/heads/{branch}", auth=True)
        if self.remote_state(branch)[1] != sha:
            raise CIError("Push completed but the remote moved; inspect the remote before continuing")

    def check_source(self, checkout, sha, run_dir, receipt):
        if self.git("rev-parse", "HEAD", repo=checkout) != sha:
            raise CIError("Verification changed commit identity; publishing is blocked")
        changed = self.git("diff", "HEAD", "--name-only", repo=checkout).splitlines()
        generated = "worker-configuration.d.ts"
        if generated in changed:
            declaration = checkout / generated
            index = self.git("ls-tree", sha, "--", generated, repo=checkout)
            if not index.startswith(("100644 blob ", "100755 blob ")) or declaration.is_symlink() or not declaration.is_file() or declaration.stat().st_size > 16 * 1024 * 1024:
                raise CIError("Generated Worker declaration was removed or changed to an unsafe file type")
            content = declaration.read_bytes()
            artifact = run_dir / "generated-worker-configuration.d.ts"
            artifact.write_bytes(content)
            artifact.chmod(0o600)
            receipt["generated_declaration"] = {"path": generated, "sha256": hashlib.sha256(content).hexdigest(),
                                                 "artifact": artifact.name, "restored_to_source_sha": sha}
            # Wrangler's canonical typegen changes this tracked generated file.
            # Preserve evidence, restore only in this disposable checkout, and
            # never stage or publish the generated declaration.
            self.git("restore", f"--source={sha}", "--worktree", "--", generated, repo=checkout)
        if self.git("rev-parse", "HEAD", repo=checkout) != sha or self.git("status", "--porcelain", "--untracked-files=no", repo=checkout):
            raise CIError("Verification changed tracked source or commit identity; publishing is blocked")

    def retain(self):
        completed = sorted((p for p in (self.state / "runs").iterdir()
                            if p.is_dir() and not p.is_symlink() and (p / "receipt.json").is_file()),
                           key=lambda p: p.name, reverse=True)
        for path in completed[self.config["retain_runs"]:]:
            shutil.rmtree(path)

    def run(self, branch, expected=None, push=False, deduplicate=False):
        if self.image is None:
            self.preflight()
        self.pinned_remote = self.remote_url()
        sha, remote_before = self.resolve(branch, expected, push)
        identity = dict(config=self.config, source_sha=sha, branch=branch, image=self.image, remote=self.pinned_remote,
                        controller=hashlib.sha256(Path(__file__).read_bytes()).hexdigest())
        cache_key = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
        previous = self.latest().get(branch)
        if deduplicate and previous and previous.get("outcome") in ("passed", "failed") and previous.get("cache_key") == cache_key:
            return {**previous, "deduplicated": True}
        run_id = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex[:12]
        run_dir = self.state / "runs" / run_id
        run_dir.mkdir(mode=0o700)
        checkout, home = run_dir / "source", run_dir / "home"
        home.mkdir(mode=0o700)
        self.push_attempted = False
        receipt = dict(schema_version=1, run_id=run_id, branch=branch, source_sha=sha,
                       cache_key=cache_key, image=self.image, started_at=now(),
                       remote=self.pinned_remote, host_architecture=platform.machine(), outcome="running", pushed=False,
                       push_status="not_attempted" if push else "not_requested", stages={})
        try:
            self.snapshot(sha, checkout)
            for stage in ("dependencies", "verification"):
                name = "erp-direct-ci-" + uuid.uuid4().hex
                receipt["stages"][stage] = {"started_at": now(), "container_name": name}
                atomic_json(run_dir / "receipt.json", receipt)
                result = self.run_container(self.container_command(checkout, home, name, sha, stage == "dependencies"),
                                            run_dir / (stage + ".log"), name)
                receipt["stages"][stage].update(result, finished_at=now())
                if result["exit_code"] != 0:
                    raise CIError(f"{stage} failed; no push is allowed")
                if stage == "verification" and result["markers"] != MARKERS:
                    raise CIError("Verification did not confirm every required stage in order")
            self.check_source(checkout, sha, run_dir, receipt)
            if push:
                self.publish(branch, sha, remote_before, receipt, run_dir / "receipt.json")
                receipt["pushed"] = True
                receipt["push_status"] = "confirmed"
            receipt["outcome"] = "passed"
        except CIInterrupted as error:
            receipt.update(outcome="interrupted", error=str(error))
            if self.unconfirmed_container:
                receipt["cleanup_unconfirmed"] = self.unconfirmed_container
            raise
        except (CIError, OSError) as error:
            receipt.update(outcome="failed", error=str(error) if isinstance(error, CIError) else "Local filesystem operation failed")
        finally:
            if self.push_attempted and receipt["pushed"] is not True:
                # A transport/readback error after issuing push cannot establish
                # that the remote was unchanged. Reconcile by reading; never retry.
                receipt.update(pushed=None, push_status="unconfirmed")
            receipt["finished_at"] = now()
            atomic_json(run_dir / "receipt.json", receipt)
            latest = self.latest()
            latest[branch] = receipt
            atomic_json(self.latest_path, latest)
            self.retain()
        return receipt

    def poll(self):
        self.preflight()
        results = []
        for branch in self.config["source_branches"]:
            try:
                result = self.run(branch, deduplicate=True)
            except CIInterrupted:
                raise
            except CIError as error:
                result = {"branch": branch, "outcome": "blocked", "error": str(error), "finished_at": now(), "pushed": False}
                latest = self.latest()
                latest[branch] = result
                atomic_json(self.latest_path, latest)
            results.append(result)
        return results

    def install_user(self):
        self.preflight()
        if self.config_path is None:
            raise CIError("An absolute config path is required for installation")
        unit_dir = Path.home() / ".config/systemd/user"
        absolute_path(str(unit_dir), "systemd unit directory")
        unit_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        if unit_dir.stat().st_uid != os.getuid() or unit_dir.stat().st_mode & 0o022:
            raise CIError("User unit directory must be owner-controlled")
        service, timer = unit_dir / "erp-direct-ci.service", unit_dir / "erp-direct-ci.timer"
        marker = "# Direct CI config: " + str(self.config_path)
        for path in (service, timer):
            if path.is_symlink():
                raise CIError("Refusing a symlink at a direct CI unit path")
            if path.exists():
                private_file(path)
                if marker not in path.read_text().splitlines():
                    raise CIError("Existing direct CI unit belongs to a different configuration; refusing replacement")
        controller = self.state / "controller.py"
        if controller.is_symlink():
            raise CIError("Refusing a symlink at the installed controller path")
        shutil.copyfile(Path(__file__), controller) if Path(__file__).resolve() != controller else None
        controller.chmod(0o700)
        def quote(value):
            return json.dumps(str(value), ensure_ascii=False).replace("%", "%%").replace("$", "$$")
        timeout = self.config["timeout_seconds"] * 2 * len(self.config["source_branches"]) + 300
        service.write_text(marker + "\n[Unit]\nDescription=Direct ERP CI on approved Ubuntu host\nAfter=network-online.target\n"
                           "[Service]\nType=oneshot\nUMask=0077\nNoNewPrivileges=true\n"
                           f"TimeoutStartSec={timeout}\nExecStart=" + " ".join(map(quote, [sys.executable, controller, "--config", self.config_path, "poll"])) + "\n")
        timer.write_text(marker + "\n[Unit]\nDescription=Check approved ERP branches for new commits\n"
                         f"[Timer]\nOnBootSec=30s\nOnUnitInactiveSec={self.config['poll_seconds']}s\nAccuracySec=10s\n"
                         "Unit=erp-direct-ci.service\n[Install]\nWantedBy=timers.target\n")
        service.chmod(0o600)
        timer.chmod(0o600)
        command(["systemctl", "--user", "daemon-reload"])
        command(["systemctl", "--user", "enable", "--now", "erp-direct-ci.timer"])
        active = command(["systemctl", "--user", "is-active", "erp-direct-ci.timer"])
        if active != "active":
            raise CIError("User timer activation was not confirmed")
        return {"timer": "active", "config": str(self.config_path), "host_execution": "pending first receipt"}


def main(argv=None):
    os.umask(0o077)
    def interrupt(_signum, _frame):
        raise CIInterrupted("Direct CI interrupted; active stage cleanup requested")
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGINT, interrupt)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True, type=Path)
    actions = parser.add_subparsers(dest="action", required=True)
    for name in ("status", "poll", "install-user"):
        actions.add_parser(name)
    for name in ("run", "verify-and-push"):
        sub = actions.add_parser(name)
        sub.add_argument("--branch", required=True)
        sub.add_argument("--expected-sha", required=name == "verify-and-push")
    args = parser.parse_args(argv)
    try:
        runner = Runner(load_config(args.config), args.config)
        if args.action == "status":
            print(json.dumps({"receipts": runner.latest()}, indent=2))
            return 0
        with runner.lock():
            if args.action == "install-user":
                result = runner.install_user()
            elif args.action == "poll":
                result = runner.poll()
            else:
                result = runner.run(args.branch, args.expected_sha, push=args.action == "verify-and-push")
        print(json.dumps(result, indent=2))
        receipts = result if isinstance(result, list) else [result]
        return 1 if any(item.get("outcome") in ("failed", "blocked") for item in receipts) else 0
    except (CIError, OSError) as error:
        print(json.dumps({"outcome": "blocked", "error": str(error) if isinstance(error, CIError) else "Local prerequisite unavailable"}), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
