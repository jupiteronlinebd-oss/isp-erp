#!/usr/bin/env python3
"""Pinned, unprivileged launcher for same-origin ERP-approved Oracle code bundles.

Only the authenticated ERP bundle endpoint supplies code. Router metadata never
supplies a URL, command, filename or executable. Failed updates retain a working
previous version, without changing this launcher or any system service.
"""
import argparse
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode, urlsplit

MAX_BUNDLE_BYTES = 2 * 1024 * 1024
MAX_FILE_BYTES = 512 * 1024
REQUIRED = {"oracle-host-controller.py", "oracle-api-ssl-probe.py"}
HASH = re.compile(r"[0-9a-f]{64}\Z")
FILENAME = re.compile(r"[a-z][a-z0-9-]{0,63}\.py\Z")
ROOT_UID = 0
VISIBLE_STATE = Path("/var/lib/jupiterbd-oracle-host")
PRIVATE_STATE = Path("/var/lib/private/jupiterbd-oracle-host")


# systemd v255 LoadCredential may keep root ownership and grant the service
# UID ACL_READ; the POSIX ACL mask then appears as group-read in st_mode.
# Launcher and independently executed bundle controller both enforce this
# boundary. Never accept arbitrary group-readable local policy files.
def private_credential_mode(path, info, fd):
    mode = stat.S_IMODE(info.st_mode)
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 16384:
        return False
    if mode in (0o400, 0o600):
        return info.st_uid == ROOT_UID
    directory = Path("/run/credentials/jupiterbd-oracle-host.service")
    uid = os.geteuid()
    if (mode != 0o440 or info.st_uid != 0 or uid == 0
            or path != directory / "host.json"
            or os.environ.get("CREDENTIALS_DIRECTORY") != str(directory)):
        return False
    # Linux POSIX ACL xattr: version 2, little-endian tag/permissions/id.
    # Only root and this exact named service UID can read; group object
    # and other must have no access, and no extra named entries are allowed.
    try:
        raw = os.getxattr(fd, "system.posix_acl_access")
    except OSError:
        return False
    undefined = 0xffffffff
    expected = struct.pack("<I" + "HHI" * 5, 2,
                           1, 4, undefined, 2, 4, uid,
                           4, 0, undefined, 16, 4, undefined,
                           32, 0, undefined)
    return raw == expected


def read_host_policy(path):
    # Open once, refuse symlinks/special files, and validate/read the same fd.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        if not private_credential_mode(path, os.fstat(fd), fd):
            raise ValueError("private host policy required")
        with os.fdopen(fd, "rb", closefd=False) as handle:
            raw = handle.read(16385)
        if not 0 < len(raw) <= 16384:
            raise ValueError("private host policy required")
        return raw
    finally:
        os.close(fd)


def strict_json(raw):
    def pairs(values):
        result = {}
        for key, value in values:
            if key in result:
                raise ValueError("duplicate JSON field")
            result[key] = value
        return result
    def reject(_):
        raise ValueError("nonfinite JSON")
    result = json.loads(raw.decode("utf-8"), object_pairs_hook=pairs, parse_constant=reject)
    if not isinstance(result, dict):
        raise ValueError("JSON object required")
    return result


def endpoint(value):
    if not isinstance(value, str) or not value.startswith("https://") or any(c.isspace() for c in value):
        raise ValueError("HTTPS endpoint required")
    url = urlsplit(value)
    if (not url.hostname or url.username is not None or url.password is not None
            or url.path != "/api/nms/agent-config" or url.query or url.fragment):
        raise ValueError("same-origin ERP endpoint required")
    return url


def request(config, token, query, connect=http.client.HTTPSConnection):
    url = endpoint(config["endpoint"])
    if not isinstance(token, str) or not HASH.fullmatch(token):
        raise ValueError("protected host key required")
    conn = connect(url.hostname, port=url.port or 443, timeout=15)
    try:
        conn.request("GET", url.path + "?" + urlencode({"collector": "oracle-router", **query}),
                     headers={"Authorization": "Bearer " + token, "Accept": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("approved ERP source unavailable")
        raw = response.read(MAX_BUNDLE_BYTES + 1)
        if len(raw) > MAX_BUNDLE_BYTES:
            raise ValueError("bundle response limit")
        result = strict_json(raw)
        if result.get("success") is not True:
            raise ValueError("approved ERP source unavailable")
        return result
    finally:
        conn.close()


def validate_bundle(bundle):
    if not isinstance(bundle, dict) or set(bundle) != {"schema", "version", "capabilities", "files"} or bundle.get("schema") != 1:
        raise ValueError("invalid bundle schema")
    capabilities = bundle.get("capabilities")
    if (not isinstance(capabilities, list) or not 1 <= len(capabilities) <= 16
            or len(set(capabilities)) != len(capabilities)
            or any(not isinstance(c, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,63}", c) for c in capabilities)
            or "router-api-test" not in capabilities):
        raise ValueError("invalid bundle capabilities")
    entries = bundle.get("files")
    if not isinstance(entries, list) or not 2 <= len(entries) <= 16:
        raise ValueError("bounded source files required")
    files, total = {}, 0
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {"name", "sha256", "content"}:
            raise ValueError("invalid source entry")
        name, digest, content = entry.get("name"), entry.get("sha256"), entry.get("content")
        if (not isinstance(name, str) or not FILENAME.fullmatch(name) or name in files
                or not isinstance(digest, str) or not HASH.fullmatch(digest) or not isinstance(content, str)):
            raise ValueError("invalid source name/hash")
        raw = content.encode("utf-8")
        total += len(raw)
        if not raw or len(raw) > MAX_FILE_BYTES or total > MAX_BUNDLE_BYTES or hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError("source hash/size mismatch")
        compile(content, name, "exec", dont_inherit=True)
        files[name] = (raw, digest)
    if not REQUIRED.issubset(files):
        raise ValueError("fixed entrypoint missing")
    fingerprint = "".join(name + ":" + files[name][1] + "\n" for name in sorted(files))
    version = hashlib.sha256(fingerprint.encode("ascii")).hexdigest()
    if bundle.get("version") != version:
        raise ValueError("bundle version mismatch")
    return version, files


def secure_path(path, *, directory=False, root_owned=False):
    info = path.lstat()
    if (stat.S_ISLNK(info.st_mode) or (not stat.S_ISDIR(info.st_mode) if directory else not stat.S_ISREG(info.st_mode))
            or info.st_uid != (ROOT_UID if root_owned else os.geteuid()) or info.st_mode & 0o022):
        raise ValueError("unsafe bundle storage")
    return info


def state_directory(path):
    # DynamicUser StateDirectory uses this one systemd-created link. Accept
    # only its exact protected target; links within version storage remain
    # forbidden. Some systemd namespace versions expose a direct directory.
    if path != VISIBLE_STATE:
        raise ValueError("unexpected systemd state directory")
    secure_path(path.parent, directory=True, root_owned=True)
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode):
        if info.st_uid != ROOT_UID:
            raise ValueError("state link is not owned by systemd")
        target = Path(os.readlink(path))
        if not target.is_absolute():
            target = path.parent / target
        if target != PRIVATE_STATE:
            raise ValueError("unexpected systemd state link target")
        # systemd makes /var/lib/private root-only (0700). A DynamicUser
        # cannot traverse that parent directly, even though its StateDirectory
        # is accessible through the managed visible link / mount namespace.
        # Validate the *resolved directory* via that exact link instead.
        # Keep the visible path for all subsequent file and lock operations.
        resolved = path.stat()
        if (not stat.S_ISDIR(resolved.st_mode) or resolved.st_uid != os.geteuid()
                or resolved.st_mode & 0o022):
            raise ValueError("unsafe systemd state directory")
        return path
    secure_path(path, directory=True)
    return path


def atomic(path, content):
    # Only the exact systemd-managed state root may be a symlink. All
    # nested version directories and other destinations remain link-free.
    if path.parent == VISIBLE_STATE:
        state_directory(path.parent)
    else:
        secure_path(path.parent, directory=True)
    if path.exists() or path.is_symlink():
        secure_path(path)
    fd, temporary = tempfile.mkstemp(prefix=".new-", dir=path.parent)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def checked_directory(directory, expected_version=None, *, root_owned=False):
    secure_path(directory, directory=True, root_owned=root_owned)
    manifest = directory / "bundle.json"
    info = secure_path(manifest, root_owned=root_owned)
    if info.st_size > MAX_BUNDLE_BYTES:
        raise ValueError("stored bundle too large")
    bundle = strict_json(manifest.read_bytes())
    version, files = validate_bundle(bundle)
    if expected_version is not None and version != expected_version:
        raise ValueError("stored version mismatch")
    if set(p.name for p in directory.iterdir()) != set(files) | {"bundle.json"}:
        raise ValueError("unexpected bundle files")
    for name, (raw, _) in files.items():
        file_path = directory / name
        info = secure_path(file_path, root_owned=root_owned)
        if info.st_size != len(raw) or file_path.read_bytes() != raw:
            raise ValueError("stored source changed")
    return version


def offline_checks(directory, execute=subprocess.run):
    # The two fixed entrypoints provide explicit offline self-tests. No token,
    # credential, shell or per-device configuration is available to these runs.
    for name in sorted(REQUIRED):
        result = execute([sys.executable, "-I", "-B", str(directory / name), "--self-test"],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         env={"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}, timeout=45, check=False)
        if result.returncode != 0:
            raise ValueError("approved source self-test failed")


def stage_bundle(state, bundle, check=offline_checks):
    version, files = validate_bundle(bundle)
    versions = state / "versions"
    if not versions.exists():
        versions.mkdir(mode=0o700)
    secure_path(versions, directory=True)
    target = versions / version
    if target.exists() or target.is_symlink():
        checked_directory(target, version)
        return target, version
    temporary = Path(tempfile.mkdtemp(prefix=".stage-", dir=versions))
    try:
        for name, (raw, _) in files.items():
            atomic(temporary / name, raw)
        atomic(temporary / "bundle.json", json.dumps(bundle, separators=(",", ":")).encode())
        checked_directory(temporary, version)
        check(temporary)
        os.rename(temporary, target)
    finally:
        if temporary.exists():
            shutil.rmtree(temporary)
    return target, version


def pointer(state):
    path = state / "active.json"
    if not path.exists() and not path.is_symlink():
        return {}
    info = secure_path(path)
    if info.st_size > 1024:
        raise ValueError("invalid active version")
    result = strict_json(path.read_bytes())
    if set(result) - {"current", "previous", "rejected"}:
        raise ValueError("invalid active pointer")
    if any(not isinstance(v, str) or not HASH.fullmatch(v) for v in result.values()):
        raise ValueError("invalid active hash")
    return result


def worker(directory, config_path, version, execute=subprocess.run):
    result = execute([sys.executable, "-I", "-B", str(directory / "oracle-host-controller.py"),
                      "--config", str(config_path), "--version", version, "--once"],
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     timeout=3600, check=False)
    return result.returncode == 0


def tick(config, config_path, token, state, bootstrap, fetch=request, check=offline_checks, run=worker):
    saved = pointer(state)
    bootstrap_version = checked_directory(bootstrap, root_owned=True)
    if saved.get("current"):
        active = bootstrap if saved["current"] == bootstrap_version else state / "versions" / saved["current"]
        version = checked_directory(active, saved["current"], root_owned=active == bootstrap)
    else:
        version = bootstrap_version
        active = bootstrap
    selected, selected_version = active, version
    try:
        manifest = fetch(config, token, {"host_manifest": 1, "cursor": 0, "controller_version": version})
        advertised = manifest.get("version")
        if not isinstance(advertised, str) or not HASH.fullmatch(advertised):
            raise ValueError("invalid approved version")
        if advertised != version and advertised != saved.get("rejected"):
            reply = fetch(config, token, {"host_bundle": 1})
            bundle = reply.get("bundle")
            if not isinstance(bundle, dict) or bundle.get("version") != advertised:
                raise ValueError("manifest/bundle mismatch")
            selected, selected_version = stage_bundle(state, bundle, check)
    except (OSError, ValueError, TypeError, KeyError, SyntaxError, subprocess.SubprocessError, http.client.HTTPException):
        # A network or invalid update cannot displace the current version.
        pass
    try:
        healthy = run(selected, config_path, selected_version)
    except (OSError, subprocess.SubprocessError):
        healthy = False
    if healthy:
        if selected_version != version:
            saved = {"current": selected_version, "previous": version}
            atomic(state / "active.json", json.dumps(saved, separators=(",", ":")).encode())
        return {"state": "running", "version": selected_version, "collection_active": False}
    if selected_version != version:
        saved["rejected"] = selected_version
        atomic(state / "active.json", json.dumps(saved, separators=(",", ":")).encode())
        try:
            if run(active, config_path, version):
                return {"state": "rolled_back", "version": version, "collection_active": False}
        except (OSError, subprocess.SubprocessError):
            pass
    elif saved.get("previous"):
        previous = saved["previous"]
        previous_path = bootstrap if bootstrap_version == previous else state / "versions" / previous
        checked_directory(previous_path, previous, root_owned=previous_path == bootstrap)
        try:
            if run(previous_path, config_path, previous):
                atomic(state / "active.json", json.dumps({"current": previous, "rejected": version}, separators=(",", ":")).encode())
                return {"state": "rolled_back", "version": previous, "collection_active": False}
        except (OSError, subprocess.SubprocessError):
            pass
    return {"state": "controller_unavailable", "version": version, "collection_active": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True)
    parser.add_argument("--bootstrap", required=True)
    parser.add_argument("--state", required=True)
    args = parser.parse_args()
    os.umask(0o077)
    stage = "credential_file"
    try:
        config_path, state, bootstrap = Path(args.config), Path(args.state), Path(args.bootstrap)
        raw = read_host_policy(config_path)
        stage = "host_policy"
        config = strict_json(raw)
        endpoint(config.get("endpoint"))
        interval = config.get("poll_interval_seconds", 60)
        if type(interval) is not int or not 30 <= interval <= 3600:
            raise ValueError("invalid interval")
        stage = "credential_environment"
        token = os.environ.get("JUPITER_ORACLE_CONFIG_TOKEN", "")
        if not HASH.fullmatch(token):
            raise ValueError("protected host key required")
        stage = "state_directory"
        state = state_directory(state)
        stage = "lock_file"
        descriptor = os.open(state / "host.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        stage = "lock_acquire"
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        stage = "running"
        while True:
            try:
                result = tick(config, config_path, token, state, bootstrap)
            except (OSError, ValueError, TypeError, KeyError, SyntaxError, subprocess.SubprocessError):
                result = {"state": "local_state_unavailable", "collection_active": False}
            print(json.dumps(result, separators=(",", ":")), flush=True)
            time.sleep(interval)
    except (OSError, ValueError, TypeError, KeyError) as exc:
        # Fixed stage and category only: never log paths, config, token,
        # exception strings or other operator/device supplied values.
        category = ("permission_denied" if isinstance(exc, PermissionError) else
                    "not_found" if isinstance(exc, FileNotFoundError) else
                    "lock_busy" if isinstance(exc, BlockingIOError) else
                    "io_error" if isinstance(exc, OSError) else "invalid_value")
        print(json.dumps({"state": "invalid_or_duplicate_host_setup",
                          "startup_stage": stage, "error_category": category,
                          "collection_active": False}, separators=(",", ":")), flush=True)
        sys.exit(2)


if __name__ == "__main__":
    main()
