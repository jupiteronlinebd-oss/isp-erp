#!/usr/bin/python3
"""Reviewable one-time Ubuntu Noble/ARM64 dependencies, never a controller action.

``plan --bundle NEW_DIRECTORY`` reads the host and downloads public, checksum-
verified artifacts into a new review bundle. It does not refresh APT, install
packages, change services or run upstream code. ``apply`` requires that exact
plan's SHA-256, root ownership and an unchanged package/configuration snapshot.
Only missing packages are installed; an upgrade/removal/reinstall is an error.
See dependencies.md for the source pin and the explicit acceptance boundary.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path, PurePosixPath
import platform
import posixpath
import pwd
import re
import selectors
import shutil
import signal
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler

OWNER = 0
COMMIT = "d80cdc61e82f7beb578f6c8232644f508ec95bb5"
SOURCE = {
    "repository": "https://github.com/accel-ppp/accel-ppp",
    "release": "1.15.0", "commit": COMMIT,
    "archiveUrl": "https://codeload.github.com/accel-ppp/accel-ppp/tar.gz/" + COMMIT,
    "archiveSha256": "509c07f828cce069cd8b1d763ae43676014269007ce48dcf3bf571caf0133440",
    "archiveBytes": 1988602,
    "releasePublishedAt": "2026-10-29T10:06:34Z",
    "commitSignature": "GitHub verified: valid; 2026-10-29T10:05:09Z",
    "checksumProvenance": "SHA-256 computed from the immutable official codeload archive; no upstream checksum asset",
}
# One reviewed missing development package can match an already-installed
# Noble runtime. This is not a caller-controlled version/URL override. The
# publisher's primary-archive record and HTTPS artifact were independently
# retrieved; the historical Packages index could not be retrieved, so this
# pin deliberately does not claim signed-package-index verification.
MATCHING_OPENSSL_DEV = {
    "name": "libssl-dev", "version": "3.0.13-0ubuntu3.16", "architecture": "arm64",
    "sha256": "a5026a035b9461fa9783e26a027f8c91bad7606ef0eeb7250382a532308bf61d",
    "bytes": 2379194,
    "url": "https://ports.ubuntu.com/ubuntu-ports/pool/main/o/openssl/libssl-dev_3.0.13-0ubuntu3.16_arm64.deb",
    "file": "packages/libssl-dev.deb", "origin": "Ubuntu", "suite": "noble-updates",
    "reviewedPin": {
        "purpose": "match-installed-openssl-runtime",
        "depends": "libssl3t64 (= 3.0.13-0ubuntu3.16)",
        "checksumProvenance": "SHA-256 measured from the exact official HTTPS artifact",
        "signedPackageIndexVerified": False,
        "publicationUrl": "https://api.launchpad.net/1.0/ubuntu/+archive/primary/+binarypub/250499577",
        "publishedAt": "2026-09-29T19:40:00.638493+00:00",
        "buildUrl": "https://api.launchpad.net/1.0/~ubuntu-security/+archive/ubuntu/ppa/+build/33622183",
    },
}
# Keep privileged dependencies outside the existing application owner's tree
# and outside the native installer's separately created installation root.
DEPENDENCY_ROOT = Path("/opt/jupiter-router-tunnel-deps")
PREFIX = DEPENDENCY_ROOT / "accel-ppp" / COMMIT
MANIFEST = DEPENDENCY_ROOT / "dependencies.json"
FRONTEND_LOCK = Path("/var/lib/dpkg/lock-frontend")
PACKAGE_ROOT = Path("/")
POLICY = Path("/usr/sbin/policy-rc.d")
MASK_ROOT = Path("/etc/systemd/system")
UNIT_ROOTS = (MASK_ROOT, Path("/run/systemd/system"), Path("/usr/lib/systemd/system"), Path("/lib/systemd/system"))
DENY_POLICY = b"#!/bin/sh\n# Temporary Jupiter router tunnel dependency installation guard.\nexit 101\n"
KNOWN_DENY_POLICIES = (DENY_POLICY, b"#!/bin/sh\nexit 101\n", b"#!/bin/sh\n\nexit 101\n")
REQUIRED = tuple(sorted(("build-essential", "cmake", "libssl-dev", "libpcre2-dev", "openvpn",
                        "charon-systemd", "strongswan-swanctl", "libstrongswan-standard-plugins",
                        "wireguard-tools", "iproute2", "nftables", "kmod", "openssl",
                        "python3-cryptography", "python3-wsproto", "python3-h11")))
MODULES = {"libtriton.so", "libl2tp.so", "libsstp.so", "libauth_mschap_v2.so", "libchap-secrets.so"}
STRONGSWAN_MODULES = ("aes", "gmp", "hmac", "kdf", "kernel-netlink", "nonce", "random", "sha1", "sha2", "socket-default", "vici")
PYTHON = {"cryptography": "python3-cryptography", "wsproto": "python3-wsproto", "h11": "python3-h11"}
NAME = re.compile(r"[a-z0-9][a-z0-9+.-]*(?::(?:arm64|all))?\Z")
VERSION = re.compile(r"[0-9A-Za-z.+:~_-]+\Z")
HEX = re.compile(r"[0-9a-f]{64}\Z")
UNIT = re.compile(r"[A-Za-z0-9_.@:-]+\.(?:service|socket|timer|path|target)\Z")
CMAKE_FLAGS = ("-DCMAKE_BUILD_TYPE=Release", "-DLIB_SUFFIX=", "-DBUILD_TESTING=FALSE",
               "-DBUILD_IPOE_DRIVER=FALSE", "-DBUILD_VLAN_MON_DRIVER=FALSE", "-DBUILD_PPPOSEQ_DRIVER=FALSE",
               "-DRADIUS=FALSE", "-DSHAPER=FALSE", "-DLUA=FALSE", "-DNETSNMP=FALSE", "-DLOG_PGSQL_DEPRECATED=FALSE")
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C", "LC_ALL": "C"}
PACKAGE_ENV = {"DEBIAN_FRONTEND": "noninteractive", "NEEDRESTART_MODE": "l",
               "SYSTEMD_OFFLINE": "1", "DPKG_FRONTEND_LOCKED": "true"}


class Refusal(Exception):
    """Only fixed codes escape command, package and network failures."""


class PackageChangeRefusal(Refusal):
    """Validated package identities explain a refusal without raw APT output."""

    def __init__(self, changes):
        super().__init__("package_upgrade_or_reinstall_refused")
        self.package_changes = changes


class PackageDirectoryRefusal(Refusal):
    """Only bounded package identities and filesystem metadata are public."""

    def __init__(self, conflicts, *, truncated=False):
        super().__init__("package_directory_requires_review")
        unique = {}
        for item in conflicts:
            key = canonical({field: item.get(field) for field in ("package", "path", "reason", "current")})
            unique.setdefault(key, item)
        self.directory_conflicts = []
        for item in unique.values():
            candidate = self.directory_conflicts + [item]
            if len(candidate) > 64 or len(canonical(candidate)) > 24000:
                break
            self.directory_conflicts = candidate
        self.conflicts_truncated = truncated or len(unique) > len(self.directory_conflicts)


class UnsafeDestination(Refusal):
    """Bounded filesystem metadata explains a refusal without raw errors."""

    def __init__(self, kind, path, reason, ancestor=None, info=None):
        super().__init__("unsafe_destination")

        def display(value):
            text = str(value)
            return text if len(text) <= 512 and re.fullmatch(r"/[A-Za-z0-9_./-]*", text) else "[non-displayable path]"

        self.destination = {"kind": kind, "path": display(path), "reason": reason}
        if ancestor is not None:
            self.destination["ancestor"] = display(ancestor)
        if info is not None:
            self.destination.update({"ownerUid": info.st_uid, "mode": format(stat.S_IMODE(info.st_mode), "04o")})


def fail(code: str):
    raise Refusal(code)


def canonical(value) -> bytes:
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":")).encode()


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def safe_file(path: Path, limit=128 * 1024 * 1024, executable=False) -> bytes:
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != OWNER or info.st_mode & 0o022 or info.st_nlink != 1 or info.st_size > limit:
        fail("untrusted_local_file")
    if executable and not info.st_mode & 0o111:
        fail("untrusted_local_file")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        if os.fstat(fd) != info:
            fail("local_file_changed")
        chunks, length = [], 0
        while chunk := os.read(fd, min(65536, limit + 1 - length)):
            chunks.append(chunk)
            length += len(chunk)
            if length > limit:
                fail("local_file_changed")
        data = b"".join(chunks)
        if len(data) != info.st_size or len(data) > limit:
            fail("local_file_changed")
        return data
    finally:
        os.close(fd)


def trusted_parent(path: Path, *, destination="destination"):
    """Existing ancestors cannot redirect a privileged destination."""
    if not path.is_absolute() or any(part in ("..", ".") for part in path.parts):
        raise UnsafeDestination(destination, path, "invalid_path")
    for parent in reversed(path.parents):
        try:
            # lstat also detects dangling symlinks; exists() would hide them.
            info = parent.lstat()
        except FileNotFoundError:
            continue
        except OSError:
            raise UnsafeDestination(destination, path, "ancestor_unreadable", parent) from None
        if not stat.S_ISDIR(info.st_mode):
            raise UnsafeDestination(destination, path, "not_directory", parent, info)
        if info.st_uid != OWNER:
            raise UnsafeDestination(destination, path, "owner_mismatch", parent, info)
        # Only the standard root-owned sticky temporary roots may be writable
        # by others. Every private descendant still needs a trusted owner/mode.
        temporary_root = parent in (Path("/tmp"), Path("/var/tmp")) and info.st_uid == 0 and info.st_mode & stat.S_ISVTX
        if info.st_mode & 0o022 and not temporary_root:
            raise UnsafeDestination(destination, path, "writable_ancestor", parent, info)


def new_file(path: Path, data: bytes, mode=0o600):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    try:
        with os.fdopen(fd, "wb", closefd=False) as stream:
            stream.write(data)
            stream.flush()
            os.fsync(fd)
    finally:
        os.close(fd)


class System:
    def run(self, argv: list[str], *, timeout=60, limit=8 * 1024 * 1024, env=None, cwd=None) -> bytes:
        executable = Path(argv[0])
        safe_file(executable.resolve(), executable=True)
        process = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                   env=ENV | (env or {}), cwd=cwd, start_new_session=True)
        result = bytearray()
        deadline = time.monotonic() + timeout
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ)
                while selector.get_map():
                    if time.monotonic() >= deadline:
                        fail("command_unconfirmed")
                    for key, _ in selector.select(0.2):
                        data = os.read(key.fd, 65536)
                        if not data:
                            selector.unregister(key.fd)
                        else:
                            result.extend(data)
                            if len(result) > limit:
                                fail("command_output_exceeded")
            if process.wait(timeout=max(0.1, deadline - time.monotonic())):
                fail("command_unconfirmed")
            return bytes(result)
        finally:
            # Terminate remaining children in this owned process group too.
            # No unrelated host process or service is a signal target.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            if process.poll() is None:
                process.wait()
            process.stdout.close()

    def text(self, argv, **kwargs):
        try:
            return self.run(argv, **kwargs).decode("utf-8")
        except UnicodeError:
            fail("command_output_invalid")

    def download(self, url: str, expected: str, size: int, target: Path):
        # No redirect to another origin, credentials, proxy environment or local URL.
        parsed = urlsplit(url)
        if parsed.scheme != "https" or parsed.hostname not in {"ports.ubuntu.com", "codeload.github.com"} or parsed.username or parsed.password or parsed.port not in (None, 443) or parsed.query or parsed.fragment:
            fail("artifact_origin_untrusted")
        class NoRedirect(HTTPRedirectHandler):
            def redirect_request(self, *args, **kwargs):
                fail("artifact_redirect_refused")
        from urllib.request import ProxyHandler
        opener = build_opener(ProxyHandler({}), NoRedirect())
        digest = hashlib.sha256()
        received = 0
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            with opener.open(Request(url, headers={"User-Agent": "Reviewed-Router-Tunnel-Dependencies/1"}), timeout=30) as response, os.fdopen(fd, "wb", closefd=False) as stream:
                if response.status != 200:
                    fail("artifact_download_unconfirmed")
                while chunk := response.read(65536):
                    received += len(chunk)
                    if received > size:
                        fail("artifact_size_mismatch")
                    digest.update(chunk)
                    stream.write(chunk)
                stream.flush()
                os.fsync(fd)
            if received != size or digest.hexdigest() != expected:
                fail("artifact_checksum_mismatch")
        except Refusal:
            raise
        except Exception:
            fail("artifact_download_unconfirmed")
        finally:
            os.close(fd)


def stanzas(text: str):
    current, key = {}, None
    for line in text.splitlines() + [""]:
        if not line:
            if current:
                yield current
            current, key = {}, None
        elif line[0] in " \t":
            if key is None:
                fail("apt_metadata_invalid")
            current[key] += "\n" + line[1:]
        elif ":" in line:
            key, value = line.split(":", 1)
            key = key.lower()
            if key in current:
                fail("apt_metadata_invalid")
            current[key] = value.strip()
        else:
            fail("apt_metadata_invalid")


def platform_info(system: System):
    values = {}
    for line in Path("/etc/os-release").read_text().splitlines():
        if "=" in line:
            key, value = line.split("=", 1)
            values[key] = value.strip('"\'')
    architecture = system.text(["/usr/bin/dpkg", "--print-architecture"]).strip()
    if (values.get("ID"), values.get("VERSION_ID"), values.get("VERSION_CODENAME"), architecture, platform.machine()) != ("ubuntu", "24.04", "noble", "arm64", "aarch64"):
        fail("requires_ubuntu_noble_arm64")
    return {"id": "ubuntu", "versionId": "24.04", "codename": "noble", "architecture": "arm64"}


def inventory(system: System):
    if system.text(["/usr/bin/dpkg", "--audit"]).strip():
        fail("dpkg_state_requires_review")
    text = system.text(["/usr/bin/dpkg-query", "-W", "-f=${binary:Package}\t${db:Status-Status}\t${Version}\t${Architecture}\n"])
    result = {}
    for line in text.splitlines():
        parts = line.split("\t")
        if len(parts) != 4:
            fail("dpkg_state_unverified")
        name, status, version, architecture = parts
        if status not in ("installed", "config-files", "not-installed"):
            fail("dpkg_state_requires_review")
        result[name] = {"name": name, "status": status, "version": version, "architecture": architecture}
    return result


def installed_record(records: dict, name: str):
    for key in (name, name + ":arm64", name + ":all"):
        record = records.get(key)
        if record and record["status"] == "installed":
            return record
    return None


def unsafe_trust_override(active: str):
    truth = r"(?:true|yes|on|1)(?=[\s\"';\]}]|$)"
    source = r"\b(?:trusted|allow-insecure|allow-weak|allow-downgrade-to-insecure)\s*(?:=|:)\s*[\"']?" + truth
    global_flag = r"\b(?:AllowUnauthenticated|AllowInsecureRepositories|AllowWeakRepositories|AllowDowngradeToInsecureRepositories)\s*[\"']?" + truth
    return bool(re.search(source, active, re.IGNORECASE) or re.search(global_flag, active, re.IGNORECASE))


def apt_configuration():
    paths = [Path("/etc/apt/sources.list")]
    paths += sorted(Path("/etc/apt/sources.list.d").glob("*.list")) + sorted(Path("/etc/apt/sources.list.d").glob("*.sources"))
    paths += sorted(Path("/etc/apt/apt.conf.d").glob("*")) + [Path("/etc/apt/apt.conf"), Path("/etc/apt/preferences")]
    paths += sorted(Path("/etc/apt/preferences.d").glob("*"))
    paths += [Path("/etc/dpkg/dpkg.cfg")] + sorted(Path("/etc/dpkg/dpkg.cfg.d").glob("*"))
    result = {}
    for path in paths:
        if path.exists() or path.is_symlink():
            data = safe_file(path, limit=1024 * 1024)
            active = "\n".join(line for line in data.decode().splitlines() if not line.lstrip().startswith(("#", "//")))
            if "/dpkg/" in str(path) and re.search(r"(?im)^\s*(?:pre-invoke|post-invoke|root|admindir|instdir|force-(?:all|confnew|overwrite))\b", active):
                fail("dpkg_configuration_requires_review")
            if unsafe_trust_override(active):
                fail("apt_trust_override_requires_review")
            # APT hooks remain hashed but are never executed by direct dpkg.
            result[str(path)] = sha(data)
    return result


def policy_snapshot():
    if not POLICY.exists() and not POLICY.is_symlink():
        return {"state": "absent"}
    data = safe_file(POLICY, limit=4096, executable=True)
    if data not in KNOWN_DENY_POLICIES:
        fail("existing_service_policy_requires_review")
    return {"state": "preserve_deny_101", "sha256": sha(data), "mode": stat.S_IMODE(POLICY.stat().st_mode)}


def inspect_simulation(output: str, records: dict):
    changes, existing, removals, configured = [], [], [], []
    for line in output.splitlines():
        if line.startswith(("Remv ", "Purg ")):
            parts = line.split()
            if len(parts) < 2 or len(parts[1]) > 128 or not NAME.fullmatch(parts[1]):
                fail("apt_simulation_unverified")
            removals.append(parts[1].split(":")[0])
            continue
        if line.startswith("Conf "):
            parts = line.split()
            if len(parts) < 2 or len(parts[1]) > 128 or not NAME.fullmatch(parts[1]):
                fail("apt_simulation_unverified")
            configured.append(parts[1].split(":")[0])
            continue
        if not line.startswith("Inst "):
            continue
        match = re.fullmatch(r"Inst ([^ ]+) (?:\[([^\]]+)\] )?\(([^ ()]+) .+\)", line)
        if not match or len(match[1]) > 128 or not NAME.fullmatch(match[1]) or len(match[3]) > 128 or not VERSION.fullmatch(match[3]) or match[2] and (len(match[2]) > 128 or not VERSION.fullmatch(match[2])):
            fail("apt_simulation_unverified")
        name = match[1].split(":")[0]
        installed = installed_record(records, name)
        if installed and (not isinstance(installed.get("version"), str) or len(installed["version"]) > 128 or not VERSION.fullmatch(installed["version"])):
            fail("dpkg_state_unverified")
        if match[2] or installed:
            existing.append({"name": name, "installedVersion": installed["version"] if installed else match[2],
                             "proposedVersion": match[3], "simulationPreviousVersion": match[2]})
        else:
            changes.append({"name": name, "version": match[3]})
    actions = changes + existing
    if len(actions) > 128 or len({entry["name"] for entry in actions}) != len(actions) or len(removals) > 128 or len(configured) > 256:
        fail("package_graph_unverified")
    names = {entry["name"] for entry in actions}
    return {"newPackages": sorted(changes, key=lambda entry: entry["name"]),
            "existingPackageChanges": sorted(existing, key=lambda entry: entry["name"]),
            "removals": sorted(set(removals)), "extraReconfigurations": sorted(set(configured) - names)}


def parse_simulation(output: str, records: dict):
    review = inspect_simulation(output, records)
    if review["removals"]:
        fail("package_removal_refused")
    if review["existingPackageChanges"]:
        raise PackageChangeRefusal(review["existingPackageChanges"])
    for item in review["newPackages"]:
        name = item["name"]
        if any(records.get(key, {}).get("status") == "config-files" for key in (name, name + ":arm64", name + ":all")):
            fail("previous_package_configuration_requires_review")
    if review["extraReconfigurations"]:
        fail("existing_package_reconfiguration_refused")
    return review["newPackages"]


def simulation_command(missing):
    return ["/usr/bin/apt-get", "--simulate", "--no-install-recommends", "--no-remove", "--no-upgrade",
            "-o", "APT::Get::AllowUnauthenticated=false", "-o", "Acquire::AllowInsecureRepositories=false",
            "-o", "Dir::Cache::pkgcache=", "-o", "Dir::Cache::srcpkgcache=", "install", *missing]


def matching_openssl_dev(records: dict):
    """Return only the immutable reviewed pin for this exact installed ABI."""
    if installed_record(records, "libssl-dev") is not None:
        return None
    runtime = installed_record(records, "libssl3t64")
    if runtime is None or runtime.get("version") != MATCHING_OPENSSL_DEV["version"] or runtime.get("architecture") != "arm64":
        return None
    # A mixed/foreign CLI installation still needs its own diagnosis. Do not
    # use a compatible header as a reason to repair another installed package.
    cli = installed_record(records, "openssl")
    if cli is not None and (cli.get("version") != runtime["version"] or cli.get("architecture") != "arm64"):
        return None
    return json.loads(canonical(MATCHING_OPENSSL_DEV))


def verified_openssl_dev_path(system: System, records: dict, bundle: Path):
    record = matching_openssl_dev(records)
    if record is None:
        fail("matching_openssl_runtime_changed")
    target = bundle / record["file"]
    trusted_parent(target, destination="review_bundle")
    data = safe_file(target, limit=record["bytes"])
    if len(data) != record["bytes"] or sha(data) != record["sha256"]:
        fail("artifact_checksum_mismatch")
    fields = list(stanzas(system.text(["/usr/bin/dpkg-deb", "--field", str(target)])))
    if len(fields) != 1 or any(fields[0].get(field) != record[field] for field in ("version", "architecture")) or fields[0].get("package") != record["name"] or fields[0].get("depends") != record["reviewedPin"]["depends"]:
        fail("matching_openssl_metadata_mismatch")
    return str(target)


def resolve(system: System, records: dict, matching_bundle: Path | None = None):
    missing = [name for name in REQUIRED if not installed_record(records, name)]
    if not missing:
        return []
    requested = missing
    if matching_bundle is not None:
        local_deb = verified_openssl_dev_path(system, records, matching_bundle)
        requested = [local_deb if name == "libssl-dev" else name for name in missing]
    output = system.text(simulation_command(requested), timeout=90)
    changes = parse_simulation(output, records)
    if not set(missing) <= {entry["name"] for entry in changes}:
        fail("package_graph_incomplete")
    if matching_bundle is not None and {"name": "libssl-dev", "version": MATCHING_OPENSSL_DEV["version"]} not in changes:
        fail("matching_openssl_version_not_selected")
    return changes


def diagnose_resolution(system: System):
    """Read the failing graph only: no download, bundle, APT refresh or install."""
    host = platform_info(system)
    records = inventory(system)
    apt_configuration()
    missing = [name for name in REQUIRED if not installed_record(records, name)]
    output = system.text(simulation_command(missing), timeout=90) if missing else ""
    review = inspect_simulation(output, records)
    code = None
    try:
        changes = parse_simulation(output, records)
        if not set(missing) <= {item["name"] for item in changes}:
            fail("package_graph_incomplete")
    except Refusal as error:
        code = str(error)
    # Only public package/version/dependency fields leave this boundary. APT
    # source URLs, credentials, hooks, raw diagnostics and descriptions do not.
    names = sorted(set(missing) | {item["name"] for item in review["existingPackageChanges"]})
    if len(names) > 64:
        fail("package_graph_unverified")
    available = []
    if names:
        metadata = system.text(["/usr/bin/apt-cache", "-o", "Dir::Cache::pkgcache=", "-o", "Dir::Cache::srcpkgcache=", "show", *names], timeout=60)
        for item in stanzas(metadata):
            if item.get("package") not in names or item.get("architecture") not in ("arm64", "all"):
                continue
            if len(item.get("version", "")) > 128 or not VERSION.fullmatch(item.get("version", "")):
                fail("apt_metadata_invalid")
            public = {key: item[key] for key in ("package", "version", "architecture")}
            for key in ("depends", "pre-depends", "breaks", "conflicts", "provides"):
                value = item.get(key)
                if value is not None:
                    if len(value) > 4096:
                        fail("apt_metadata_invalid")
                    value = re.sub(r"[ \t\n]+", " ", value).strip()
                    if not re.fullmatch(r"[A-Za-z0-9+.:~_|,<=>()\[\] /-]+", value) or "://" in value:
                        fail("apt_metadata_invalid")
                    public[key] = value
            available.append(public)
            if len(available) > 256:
                fail("package_graph_unverified")
    if inventory(system) != records:
        fail("package_state_changed")
    return {"schemaVersion": 1, "kind": "router-tunnel-dependency-resolution-diagnostic", "systemReadOnly": True,
            "platform": host, "allowedMissingOnlyPlan": code is None, "refusalCode": code,
            "missingRequired": missing, "simulation": review, "availablePackages": available,
            "automaticAptRefresh": False, "packageInstallationPerformed": False, "nativeTunnelAcceptance": "not_performed"}


def package_artifacts(system: System, changes: list[dict]):
    if not changes:
        return []
    wanted = {(item["name"], item["version"]) for item in changes}
    found = {}
    output = system.text(["/usr/bin/apt-get", "indextargets", "Identifier: Packages", "Target-Of: deb"])
    for target in stanzas(output):
        if target.get("trusted", "").lower() != "yes" or target.get("origin") != "Ubuntu" or target.get("codename") != "noble" or target.get("suite") not in ("noble", "noble-updates", "noble-security") or target.get("architecture") not in ("arm64", "all"):
            continue
        filename = Path(target.get("filename", ""))
        if not filename.is_absolute():
            fail("apt_metadata_invalid")
        safe_file(filename, limit=256 * 1024 * 1024)
        # apt-helper supports the installed cache's own compression format;
        # python3-apt is deliberately not a bootstrap requirement.
        contents = system.text(["/usr/lib/apt/apt-helper", "cat-file", str(filename)], timeout=120, limit=256 * 1024 * 1024)
        for item in stanzas(contents):
            key = (item.get("package"), item.get("version"))
            if key not in wanted or item.get("architecture") not in ("arm64", "all"):
                continue
            relative = item.get("filename", "")
            parts = PurePosixPath(relative).parts
            if not parts or parts[0] != "pool" or ".." in parts or not re.fullmatch(r"pool/[A-Za-z0-9_+./~%-]+\.deb", relative) or not HEX.fullmatch(item.get("sha256", "")):
                fail("apt_metadata_invalid")
            size = int(item.get("size", "0"))
            if not 0 < size <= 128 * 1024 * 1024:
                fail("artifact_size_exceeded")
            record = {"name": key[0], "version": key[1], "architecture": item["architecture"], "sha256": item["sha256"],
                      "bytes": size, "url": "https://ports.ubuntu.com/ubuntu-ports/" + relative,
                      "file": "packages/" + key[0] + ".deb", "origin": "Ubuntu", "suite": target["suite"]}
            if key in found and any(found[key][field] != record[field] for field in ("sha256", "architecture", "bytes")):
                fail("conflicting_package_artifacts")
            found[key] = record
    if set(found) != wanted:
        fail("trusted_noble_package_metadata_missing")
    return sorted(found.values(), key=lambda item: item["name"])


# Existing directory aliases supported by Ubuntu's merged-/usr layout. An
# arbitrary administrator-created link needs review even when it is root-owned.
DIRECTORY_ALIASES = {"bin": "usr/bin", "sbin": "usr/sbin", "lib": "usr/lib", "lib64": "usr/lib64",
                     "var/run": "run", "var/lock": "run/lock"}


def public_package_path(path):
    value = "/" + str(path).lstrip("/") if str(path) != "." else "/"
    return value if len(value) <= 512 and re.fullmatch(r"/[A-Za-z0-9_+.,:@%/=-]*", value) else "[non-displayable package path]"


def directory_metadata(info):
    kind = "directory" if stat.S_ISDIR(info.st_mode) else "symlink" if stat.S_ISLNK(info.st_mode) else "other"
    return {"type": kind, "uid": info.st_uid, "gid": info.st_gid, "mode": format(stat.S_IMODE(info.st_mode), "04o"),
            "device": info.st_dev, "inode": info.st_ino}


class DirectoryReview:
    """Snapshot protected ancestors and directories that dpkg leaves in place.

    Dpkg 1.22.6's tarobject() returns for an existing directory before applying
    archive ownership/mode. Comparing those two modes as if unpack would chmod
    the directory is incorrect. Retain the host metadata instead, and check it
    again before and after dispatch. No chmod/chown or directory replacement is
    part of this review.
    """

    def __init__(self, record):
        self.record, self.snapshots, self.cache, self.conflicts = record, {}, {}, []
        self.issue_keys = set()

    def issue(self, path, reason, info=None, archive=None, expected=None):
        item = {"package": self.record["name"], "version": self.record["version"],
                "path": public_package_path(path), "reason": reason}
        if info is not None:
            item["current"] = directory_metadata(info)
        if archive is not None:
            item["archive"] = {"uid": archive.uid, "gid": archive.gid, "mode": format(archive.mode, "04o")}
        if expected is not None:
            item["reviewed"] = expected
        # Each package/ancestor refusal is emitted once even when thousands of
        # files share it. All packages can still be inspected in the same plan.
        key = (item["path"], reason)
        if key not in self.issue_keys:
            self.issue_keys.add(key)
            self.conflicts.append(item)

    def capture(self, path: PurePosixPath, archive=None):
        key = path.as_posix()
        if key in self.cache:
            # An ancestor may first be encountered through a file member; add
            # its exact archive metadata when a later directory entry exists.
            if archive is not None:
                for issue in self.conflicts:
                    if issue["path"] == public_package_path(path) and "archive" not in issue:
                        issue["archive"] = {"uid": archive.uid, "gid": archive.gid, "mode": format(archive.mode, "04o")}
            return self.cache[key]
        if len(self.cache) >= 16384:
            fail("package_directory_inventory_exceeded")
        self.cache[key] = None
        if path.parts and self.capture(path.parent) is None:
            return None
        target = PACKAGE_ROOT.joinpath(*path.parts)
        try:
            info = target.lstat()
        except FileNotFoundError:
            return None
        except OSError:
            self.issue(path, "metadata_unreadable", archive=archive)
            return None
        if info.st_uid != OWNER:
            self.issue(path, "owner_mismatch", info, archive)
            return None
        shown_path = public_package_path(path)
        if shown_path.startswith("["):
            self.issue(path, "path_requires_review", info, archive)
            return None
        state = {"path": shown_path} | directory_metadata(info)
        if stat.S_ISLNK(info.st_mode):
            expected = DIRECTORY_ALIASES.get(key)
            try:
                link = os.readlink(target)
            except OSError:
                self.issue(path, "symlink_unreadable", info, archive)
                return None
            # Require the actual standard link spelling, not merely a lexical
            # normalization that could hide traversal through another symlink.
            allowed = {"/" + expected, posixpath.relpath(expected, path.parent.as_posix())} if expected else set()
            if link not in allowed or self.capture(PurePosixPath(expected)) is None:
                self.issue(path, "symlink_target_requires_review", info, archive)
                return None
            state["target"] = link
        elif not stat.S_ISDIR(info.st_mode):
            self.issue(path, "not_directory", info, archive)
            return None
        elif info.st_mode & 0o022:
            # Even a sticky directory cannot safely authorize new package
            # paths below it. Do not silently broaden this to shared paths.
            self.issue(path, "writable_directory", info, archive)
            return None
        self.snapshots[key] = state
        self.cache[key] = state
        return state

    def finish(self):
        if self.conflicts:
            raise PackageDirectoryRefusal(self.conflicts)
        return [self.snapshots[key] for key in sorted(self.snapshots)]


def inspect_deb(system: System, file: Path, record: dict, controls: Path | None):
    info = list(stanzas(system.text(["/usr/bin/dpkg-deb", "--field", str(file)])))
    if len(info) != 1 or any(info[0].get(field) != record[field] for field in ("version", "architecture")) or info[0].get("package") != record["name"]:
        fail("package_identity_mismatch")
    raw = system.run(["/usr/bin/dpkg-deb", "--fsys-tarfile", str(file)], limit=512 * 1024 * 1024, timeout=120)
    units, init_scripts, payload = set(), set(), []
    directories = DirectoryReview(record)
    preserved_differences = []
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as archive:
        for member in archive:
            path = PurePosixPath(member.name.removeprefix("./"))
            if path.is_absolute() or ".." in path.parts:
                fail("package_path_invalid")
            target = PACKAGE_ROOT.joinpath(*path.parts)
            current = directories.capture(path if member.isdir() else path.parent, member if member.isdir() else None)
            if not member.isdir():
                # Dpkg will overwrite an unowned manually installed file even
                # when this package is absent. New dependencies cannot acquire
                # an existing payload path implicitly (including symlinks).
                if current is not None and (target.exists() or target.is_symlink()):
                    fail("package_payload_collision")
            elif current is not None:
                # Dpkg skips this directory entry, preserving administrator
                # metadata. Record the difference; do not chmod it to the tar.
                archive_metadata = {"uid": member.uid, "gid": member.gid, "mode": format(member.mode, "04o")}
                if current["type"] == "symlink" or any(current[field] != archive_metadata[field] for field in archive_metadata):
                    preserved_differences.append({"path": public_package_path(path), "current": current, "archive": archive_metadata})
            payload.append({"path": path.as_posix(), "type": member.type.decode("ascii"), "mode": member.mode, "uid": member.uid, "gid": member.gid})
            if len(path.parts) >= 4 and path.parts[:3] in (("usr", "lib", "systemd"), ("usr", "share", "systemd")) or len(path.parts) >= 3 and path.parts[:2] == ("lib", "systemd"):
                if "user" in path.parts and not member.isdir():
                    fail("new_user_service_requires_review")
                if "system" in path.parts and UNIT.fullmatch(path.name):
                    units.add(path.name)
            if len(path.parts) == 3 and path.parts[:2] == ("etc", "init.d") and not member.isdir():
                if not re.fullmatch(r"[A-Za-z0-9_.-]+", path.name):
                    fail("package_path_invalid")
                units.add(path.name + ".service")
                init_scripts.add(str(path))
            if path == PurePosixPath("usr/sbin/policy-rc.d") or path.parts[:3] == ("etc", "systemd", "system") and not member.isdir():
                fail("package_service_override_refused")
    control = system.run(["/usr/bin/dpkg-deb", "--ctrl-tarfile", str(file)], limit=16 * 1024 * 1024)
    hashes = {}
    with tarfile.open(fileobj=io.BytesIO(control), mode="r:") as archive:
        for member in archive:
            name = member.name.removeprefix("./")
            if name not in ("preinst", "postinst", "prerm", "postrm", "triggers", "conffiles"):
                continue
            if not member.isfile() or member.size > 1024 * 1024:
                fail("package_maintainer_script_unverified")
            data = archive.extractfile(member).read()
            if controls is not None:
                new_file(controls / (record["name"] + "." + name), data)
            hashes[name] = sha(data)
    return {"units": sorted(units), "initScripts": sorted(init_scripts), "maintainerScripts": hashes,
            "existingDirectories": directories.finish(), "preservedDirectoryDifferences": preserved_differences,
            "payloadEntries": len(payload), "payloadSha256": sha(canonical(payload))}


def assert_preserved_directories(packages):
    conflicts = []
    for record in packages:
        review = DirectoryReview(record)
        for expected in record["review"]["existingDirectories"]:
            path = PurePosixPath(expected["path"].lstrip("/"))
            current = review.capture(path)
            if current != expected:
                try:
                    info = PACKAGE_ROOT.joinpath(*path.parts).lstat() if current is not None else None
                except OSError:
                    info = None
                review.issue(path, "reviewed_directory_changed", info, expected=expected)
        conflicts.extend(review.conflicts)
    if conflicts:
        raise PackageDirectoryRefusal(conflicts)


def assert_new_services(system: System, units: list[str], init_scripts: list[str]):
    for script in init_scripts:
        path = Path("/") / script
        if path.exists() or path.is_symlink():
            fail("existing_service_requires_review")
    for name in units:
        if not UNIT.fullmatch(name):
            fail("service_name_invalid")
        if any((root / name).exists() or (root / name).is_symlink() for root in UNIT_ROOTS):
            fail("existing_service_requires_review")
        state = system.text(["/usr/bin/systemctl", "show", name, "--property=LoadState,ActiveState", "--no-pager"])
        values = dict(line.split("=", 1) for line in state.splitlines() if "=" in line)
        if values != {"LoadState": "not-found", "ActiveState": "inactive"}:
            fail("existing_service_requires_review")


def builder_identity():
    occupied = {entry.pw_uid for entry in pwd.getpwall()} | {entry.pw_gid for entry in pwd.getpwall()}
    import grp
    occupied |= {entry.gr_gid for entry in grp.getgrall()}
    for file in Path("/proc").glob("[0-9]*/status"):
        try:
            for line in file.read_text().splitlines():
                if line.startswith(("Uid:", "Gid:")):
                    occupied.update(int(value) for value in line.split()[1:])
        except FileNotFoundError:
            continue
        except PermissionError:
            fail("build_identity_unverified")
    for uid in range(60000, 61000):
        if uid not in occupied:
            return uid
    fail("build_identity_unavailable")


def make_plan(system: System, bundle: Path):
    host = platform_info(system)
    records = inventory(system)
    config = apt_configuration()
    policy = policy_snapshot()
    if PREFIX.exists() or PREFIX.is_symlink() or MANIFEST.exists() or MANIFEST.is_symlink():
        fail("dependency_installation_already_present")
    for destination, path in (("accel_prefix", PREFIX), ("dependency_manifest", MANIFEST),
                              ("service_policy", POLICY), ("service_masks", MASK_ROOT / "unused.service"),
                              ("review_bundle", bundle)):
        trusted_parent(path, destination=destination)
    matching = matching_openssl_dev(records)
    if matching is not None:
        # APT can resolve an exact local .deb without adding a source, changing
        # preferences or refreshing the host cache. Only this fixed, missing
        # header package is staged before the usual strict graph inspection.
        safe_file(Path("/usr/bin/dpkg-deb").resolve(), executable=True)
        bundle.mkdir(mode=0o700)
        (bundle / "packages").mkdir(mode=0o700)
        (bundle / "maintainer-scripts").mkdir(mode=0o700)
        system.download(matching["url"], matching["sha256"], matching["bytes"], bundle / matching["file"])
    changes = resolve(system, records, bundle if matching is not None else None)
    artifacts = package_artifacts(system, [item for item in changes if matching is None or item["name"] != matching["name"]])
    if matching is not None:
        artifacts.append(json.loads(canonical(matching)))
        artifacts.sort(key=lambda item: item["name"])
    uid = builder_identity()
    # Validate bootstrap tools before the first host package mutation.
    for path in ("/usr/bin/unshare", "/usr/bin/setpriv", "/usr/bin/dpkg-deb", "/usr/bin/systemctl", "/usr/bin/python3"):
        safe_file(Path(path).resolve(), executable=True)
    if sha(canonical(inventory(system))) != sha(canonical(records)):
        fail("package_state_changed")
    if matching is None:
        bundle.mkdir(mode=0o700)
        (bundle / "packages").mkdir(mode=0o700)
        (bundle / "maintainer-scripts").mkdir(mode=0o700)
    system.download(SOURCE["archiveUrl"], SOURCE["archiveSha256"], SOURCE["archiveBytes"], bundle / "accel-source.tar.gz")
    units, scripts, directory_conflicts = set(), set(), []
    directory_conflicts_truncated = False
    for record in artifacts:
        target = bundle / record["file"]
        if matching is None or record["name"] != matching["name"]:
            system.download(record["url"], record["sha256"], record["bytes"], target)
        try:
            review = inspect_deb(system, target, record, bundle / "maintainer-scripts")
        except PackageDirectoryRefusal as error:
            directory_conflicts.extend(error.directory_conflicts)
            directory_conflicts_truncated |= error.conflicts_truncated
            continue
        record["review"] = review
        units.update(review["units"])
        scripts.update(review["initScripts"])
    if directory_conflicts:
        raise PackageDirectoryRefusal(directory_conflicts, truncated=directory_conflicts_truncated)
    assert_new_services(system, sorted(units), sorted(scripts))
    plan = {"schemaVersion": 1, "kind": "router-tunnel-dependency-plan", "systemReadOnly": True,
            "installerSha256": sha(safe_file(Path(__file__).resolve(), limit=1024 * 1024)),
            "platform": host, "source": SOURCE, "prefix": str(PREFIX), "manifest": str(MANIFEST),
            "required": list(REQUIRED), "installedRequired": [installed_record(records, name) for name in REQUIRED if installed_record(records, name)],
            "packageStateSha256": sha(canonical(records)), "aptConfigurationSha256": sha(canonical(config)),
            "pythonAptAvailable": importlib.util.find_spec("apt") is not None,
            "resolver": "apt-cli-trusted-indexes+reviewed-openssl-dev-pin" if matching else "apt-cli-trusted-indexes",
            "matchingOpenSslDev": matching,
            "policy": policy, "newPackages": artifacts, "serviceMasks": sorted(units), "initScripts": sorted(scripts),
            "buildUid": uid, "cmakeFlags": list(CMAKE_FLAGS), "existingServicesChanged": False,
            "packageUpgrades": False, "packageRemovals": False, "automaticAptRefresh": False,
            "nativeTunnelAcceptance": "not_performed"}
    new_file(bundle / "plan.json", canonical(plan) + b"\n")
    return {"plan": plan, "planSha256": sha(canonical(plan))}


@contextmanager
def policy_guard(expected: dict):
    if policy_snapshot() != expected:
        fail("service_policy_changed")
    created = expected["state"] == "absent"
    own = None
    if created:
        new_file(POLICY, DENY_POLICY, 0o755)
        own = POLICY.lstat()
    try:
        yield
    finally:
        if created:
            try:
                current = POLICY.lstat()
                if (current.st_dev, current.st_ino) != (own.st_dev, own.st_ino) or safe_file(POLICY, limit=4096) != DENY_POLICY:
                    fail("service_policy_changed_during_install")
                POLICY.unlink()
            except FileNotFoundError:
                fail("service_policy_changed_during_install")


def verify_bundle(system: System, bundle: Path, approved: str):
    if os.geteuid() != OWNER:
        fail("root_required")
    trusted_parent(bundle / "plan.json", destination="review_bundle")
    info = bundle.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != OWNER or info.st_mode & 0o077:
        fail("untrusted_review_bundle")
    plan = json.loads(safe_file(bundle / "plan.json", limit=1024 * 1024))
    if not HEX.fullmatch(approved) or sha(canonical(plan)) != approved:
        fail("reviewed_plan_hash_mismatch")
    if plan.get("installerSha256") != sha(safe_file(Path(__file__).resolve(), limit=1024 * 1024)):
        fail("reviewed_installer_changed")
    if plan.get("schemaVersion") != 1 or plan.get("kind") != "router-tunnel-dependency-plan" or plan.get("source") != SOURCE or plan.get("required") != list(REQUIRED) or plan.get("cmakeFlags") != list(CMAKE_FLAGS) or plan.get("prefix") != str(PREFIX) or plan.get("manifest") != str(MANIFEST):
        fail("plan_contract_mismatch")
    if platform_info(system) != plan["platform"] or policy_snapshot() != plan["policy"]:
        fail("host_state_changed")
    if sha(canonical(apt_configuration())) != plan["aptConfigurationSha256"]:
        fail("apt_configuration_changed")
    records = inventory(system)
    if sha(canonical(records)) != plan["packageStateSha256"]:
        fail("package_state_changed")
    matching = matching_openssl_dev(records)
    if plan.get("matchingOpenSslDev") != matching:
        fail("matching_openssl_review_changed")
    expected_resolver = "apt-cli-trusted-indexes+reviewed-openssl-dev-pin" if matching else "apt-cli-trusted-indexes"
    if plan.get("resolver") != expected_resolver:
        fail("plan_contract_mismatch")
    pinned = [item for item in plan["newPackages"] if "reviewedPin" in item]
    if matching is None and pinned or matching is not None and (len(pinned) != 1 or {key: value for key, value in pinned[0].items() if key != "review"} != matching):
        fail("matching_openssl_review_changed")
    expected = [{"name": item["name"], "version": item["version"]} for item in plan["newPackages"]]
    if resolve(system, records, bundle if matching is not None else None) != expected:
        fail("package_graph_changed")
    if builder_identity() != plan["buildUid"]:
        fail("build_identity_changed")
    if PREFIX.exists() or PREFIX.is_symlink() or MANIFEST.exists() or MANIFEST.is_symlink():
        fail("dependency_installation_already_present")
    if (bundle / "apply-started.json").exists() or (bundle / "apply-started.json").is_symlink():
        fail("previous_apply_requires_review")
    for destination, path in (("accel_prefix", PREFIX), ("dependency_manifest", MANIFEST),
                              ("service_policy", POLICY), ("service_masks", MASK_ROOT / "unused.service")):
        trusted_parent(path, destination=destination)
    if sha(safe_file(bundle / "accel-source.tar.gz", limit=20 * 1024 * 1024)) != SOURCE["archiveSha256"]:
        fail("artifact_checksum_mismatch")
    derived_units, derived_scripts = set(), set()
    for item in plan["newPackages"]:
        if not NAME.fullmatch(item["name"]) or item["file"] != "packages/" + item["name"] + ".deb" or installed_record(records, item["name"]):
            fail("package_identity_mismatch")
        if sha(safe_file(bundle / item["file"])) != item["sha256"]:
            fail("artifact_checksum_mismatch")
        if inspect_deb(system, bundle / item["file"], item, None) != item["review"]:
            fail("package_review_changed")
        derived_units.update(item["review"]["units"])
        derived_scripts.update(item["review"]["initScripts"])
        for name, digest in item["review"]["maintainerScripts"].items():
            if name not in ("preinst", "postinst", "prerm", "postrm", "triggers", "conffiles") or sha(safe_file(bundle / "maintainer-scripts" / (item["name"] + "." + name))) != digest:
                fail("maintainer_review_changed")
    if sorted(derived_units) != plan["serviceMasks"] or sorted(derived_scripts) != plan["initScripts"]:
        fail("service_review_changed")
    assert_new_services(system, plan["serviceMasks"], plan["initScripts"])
    return plan, records


def source_tree(archive: Path, destination: Path):
    prefix = "accel-ppp-" + COMMIT
    total = 0
    with tarfile.open(fileobj=io.BytesIO(safe_file(archive, limit=20 * 1024 * 1024)), mode="r:gz") as source:
        members = source.getmembers()
        if len(members) > 4096:
            fail("source_archive_invalid")
        table = {item.name: item for item in members}
        if len(table) != len(members):
            fail("source_archive_invalid")
        def regular_target(item):
            # Upstream header links are flattened to regular files; no link is
            # created and every target must remain inside this exact archive.
            for _ in range(16):
                if item.isfile():
                    return item
                if not item.issym() or item.linkname.startswith("/"):
                    fail("source_archive_invalid")
                target = posixpath.normpath(posixpath.join(posixpath.dirname(item.name), item.linkname))
                if not target.startswith(prefix + "/") or target not in table:
                    fail("source_archive_invalid")
                item = table[target]
            fail("source_archive_invalid")
        for item in members:
            parts = PurePosixPath(item.name).parts
            if not parts or parts[0] != prefix or ".." in parts or item.name.startswith("/") or not (item.isfile() or item.isdir() or item.issym()):
                fail("source_archive_invalid")
            total += 0 if item.isdir() else regular_target(item).size
            if total > 64 * 1024 * 1024:
                fail("source_archive_invalid")
        destination.mkdir(mode=0o755)
        for item in members:
            parts = PurePosixPath(item.name).parts[1:]
            if not parts:
                continue
            path = destination.joinpath(*parts)
            if item.isdir():
                path.mkdir(mode=0o755, parents=True, exist_ok=True)
            else:
                path.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
                new_file(path, source.extractfile(regular_target(item)).read(), 0o644)


CRYPTO_PROBE = b'''#include <openssl/md4.h>
#include <openssl/des.h>
#include <string.h>
int main(void) {
 unsigned char d[16], expected[16]={0x31,0xd6,0xcf,0xe0,0xd1,0x6a,0xe9,0x31,0xb7,0x3c,0x59,0xd7,0xe0,0xc0,0x89,0xc0};
 MD4_CTX m; if(!MD4_Init(&m)||!MD4_Update(&m,"",0)||!MD4_Final(d,&m)||memcmp(d,expected,16)) return 1;
 DES_cblock key={0x13,0x34,0x57,0x79,0x9b,0xbc,0xdf,0xf1}, in={1,0x23,0x45,0x67,0x89,0xab,0xcd,0xef}, out;
 unsigned char result[8]={0x85,0xe8,0x13,0x54,0x0f,0x0a,0xb4,0x05}; DES_key_schedule schedule;
 if(DES_set_key_checked(&key,&schedule)) return 2; DES_ecb_encrypt(&in,&out,&schedule,DES_ENCRYPT);
 return memcmp(out,result,8) ? 3 : 0;
}
'''


def build_accel(system: System, bundle: Path, plan: dict):
    uid = plan["buildUid"]
    with tempfile.TemporaryDirectory(prefix="jrt-dependency-build-", dir="/var/tmp") as temporary:
        root = Path(temporary)
        os.chmod(root, 0o711)
        source = root / "source"
        source_tree(bundle / "accel-source.tar.gz", source)
        work, stage = root / "work", root / "stage"
        for path in (work, stage):
            path.mkdir(mode=0o700)
            os.chown(path, uid, uid)
        prefix = ["/usr/bin/unshare", "--net", "--", "/usr/bin/setpriv", "--reuid=" + str(uid), "--regid=" + str(uid), "--clear-groups", "--no-new-privs", "--"]
        # Every upstream configure/build/install command is an unprivileged
        # child in its own empty network namespace. No package user is created.
        new_file(source / "jrt-crypto-probe.c", CRYPTO_PROBE, 0o644)
        system.run([*prefix, "/usr/bin/cc", "-Wno-deprecated-declarations", str(source / "jrt-crypto-probe.c"), "-lcrypto", "-o", str(work / "crypto-probe")], timeout=60)
        system.run([*prefix, str(work / "crypto-probe")], timeout=10)
        system.run([*prefix, "/usr/bin/cmake", "-S", str(source), "-B", str(work / "build"), "-DCMAKE_INSTALL_PREFIX=" + str(PREFIX), *CMAKE_FLAGS], timeout=180)
        system.run([*prefix, "/usr/bin/cmake", "--build", str(work / "build"), "--parallel", "2"], timeout=1200)
        system.run([*prefix, "/usr/bin/cmake", "--install", str(work / "build")], env={"DESTDIR": str(stage)}, timeout=180)
        staged = stage / str(PREFIX).lstrip("/")
        return publish_accel(staged)


def publish_accel(staged: Path):
    selected, total = {}, 0
    for file in staged.rglob("*"):
        relative = file.relative_to(staged).as_posix()
        info = file.lstat()
        if stat.S_ISLNK(info.st_mode) or not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
            fail("build_output_untrusted")
        if not stat.S_ISREG(info.st_mode):
            continue
        if relative not in ("sbin/accel-pppd", "bin/accel-cmd") and not relative.startswith(("lib/accel-ppp/", "share/accel-ppp/l2tp/")):
            continue
        if info.st_nlink != 1 or info.st_mode & 0o7000:
            fail("build_output_untrusted")
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            opened = os.fstat(fd)
            if (opened.st_dev, opened.st_ino, opened.st_mode, opened.st_nlink, opened.st_size) != (info.st_dev, info.st_ino, info.st_mode, info.st_nlink, info.st_size) or info.st_size > 128 * 1024 * 1024:
                fail("build_output_untrusted")
            with os.fdopen(fd, "rb", closefd=False) as stream:
                data = stream.read(128 * 1024 * 1024 + 1)
            final = os.fstat(fd)
            if len(data) != info.st_size or (final.st_size, final.st_mtime_ns, final.st_ctime_ns) != (opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns):
                fail("build_output_untrusted")
        finally:
            os.close(fd)
        total += len(data)
        if len(selected) >= 256 or total > 128 * 1024 * 1024:
            fail("build_output_exceeded")
        if relative.startswith(("bin/", "sbin/", "lib/")) and (len(data) < 20 or data[:6] != b"\x7fELF\x02\x01" or struct.unpack_from("<H", data, 18)[0] != 183):
            fail("build_architecture_mismatch")
        selected[relative] = data
    if not {"sbin/accel-pppd", "bin/accel-cmd", "share/accel-ppp/l2tp/dictionary"} <= selected.keys() or not {"lib/accel-ppp/" + name for name in MODULES} <= selected.keys():
        fail("build_modules_missing")
    trusted_parent(PREFIX, destination="accel_prefix")
    PREFIX.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    PREFIX.mkdir(mode=0o755)
    for relative, data in sorted(selected.items()):
        destination = PREFIX / relative
        destination.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
        new_file(destination, data, 0o755 if relative.startswith(("bin/", "sbin/", "lib/")) else 0o644)
    return {"path": str(PREFIX), "files": {name: sha(data) for name, data in sorted(selected.items())}}


def manifest(system: System, plan: dict, approved: str, files: dict):
    after = inventory(system)
    packages = []
    for name in sorted(set(REQUIRED) | {item["name"] for item in plan["newPackages"]}):
        record = installed_record(after, name)
        if record is None:
            fail("installed_package_unverified")
        packages.append({key: record[key] for key in ("name", "version", "architecture")})
    for item in plan["newPackages"]:
        record = installed_record(after, item["name"])
        if record["version"] != item["version"] or record["architecture"] != item["architecture"]:
            fail("installed_package_unverified")
    python_code = "import importlib.metadata,importlib.util,json;print(json.dumps({n:{'version':importlib.metadata.version(n),'location':str(importlib.metadata.distribution(n).locate_file('')),'module':importlib.util.find_spec(n).origin} for n in ('cryptography','wsproto','h11')},sort_keys=True))"
    versions = json.loads(system.text(["/usr/bin/python3", "-I", "-B", "-c", python_code]))
    if set(versions) != set(PYTHON) or any(not isinstance(value, dict) or not VERSION.fullmatch(value.get("version", "")) or value.get("location", "").rstrip("/") != "/usr/lib/python3/dist-packages" or not value.get("module", "").startswith("/usr/lib/python3/dist-packages/" + name + "/") for name, value in versions.items()):
        fail("python_dependency_unverified")
    python = {name: {"version": versions[name]["version"], "distroPackage": package, "distroVersion": installed_record(after, package)["version"]} for name, package in PYTHON.items()}
    binaries = {}
    for name, path in {"accelDaemon": PREFIX / "sbin/accel-pppd", "accelCmd": PREFIX / "bin/accel-cmd", "openvpn": Path("/usr/sbin/openvpn"), "charonSystemd": Path("/usr/lib/ipsec/charon-systemd")}.items():
        binaries[name] = {"path": str(path), "sha256": sha(safe_file(path, executable=True))}
    plugins = {}
    for module in STRONGSWAN_MODULES:
        name = "libstrongswan-" + module + ".so"
        try:
            data = safe_file(Path("/usr/lib/ipsec/plugins") / name)
        except (FileNotFoundError, Refusal):
            fail("strongswan_plugins_unverified")
        if len(data) < 20 or data[:6] != b"\x7fELF\x02\x01" or struct.unpack_from("<H", data, 18)[0] != 183:
            fail("strongswan_plugins_unverified")
        plugins[name] = sha(data)
    result = {"schemaVersion": 1, "kind": "router-tunnel-dependencies", "platform": plan["platform"], "source": SOURCE,
              "planSha256": approved, "installedAt": datetime.now(timezone.utc).isoformat(), "packages": packages,
              "python": python, "binaries": binaries, "accelFiles": files,
              "strongswanPlugins": {"path": "/usr/lib/ipsec/plugins", "files": plugins},
              "accelModules": {"path": str(PREFIX / "lib/accel-ppp"), "files": {Path(name).name: digest for name, digest in files["files"].items() if name.startswith("lib/accel-ppp/")}},
              "genericServicesMasked": plan["serviceMasks"], "existingServicesChanged": False,
              "nativeTunnelAcceptance": "not_performed"}
    return result


def apply(system: System, bundle: Path, approved: str):
    plan, before = verify_bundle(system, bundle, approved)
    # The frontend lock prevents another APT installer crossing the reviewed
    # snapshot while direct dpkg takes its own database lock in the child.
    lock = os.open(FRONTEND_LOCK, os.O_RDWR | os.O_NOFOLLOW)
    try:
        try:
            fcntl.lockf(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            fail("package_manager_busy")
        if sha(canonical(inventory(system))) != plan["packageStateSha256"] or policy_snapshot() != plan["policy"]:
            fail("host_state_changed")
        assert_new_services(system, plan["serviceMasks"], plan["initScripts"])
        assert_preserved_directories(plan["newPackages"])
        system.run(["/usr/bin/unshare", "--net", "--", "/usr/bin/setpriv", "--reuid=" + str(plan["buildUid"]), "--regid=" + str(plan["buildUid"]), "--clear-groups", "--no-new-privs", "--", "/usr/bin/true"], timeout=10)
        new_file(bundle / "apply-started.json", canonical({"planSha256": approved, "automaticReplay": False}) + b"\n")
        # Only units from NEW, reviewed packages can receive these persistent
        # masks. No existing service is stopped, disabled, reconfigured or reset.
        for name in plan["serviceMasks"]:
            os.symlink("/dev/null", MASK_ROOT / name)
        with policy_guard(plan["policy"]):
            if plan["newPackages"]:
                system.run(["/usr/bin/dpkg", "--force-confdef", "--force-confold", "--install", *[str(bundle / item["file"]) for item in plan["newPackages"]]], timeout=1200, env=PACKAGE_ENV)
        assert_preserved_directories(plan["newPackages"])
        after = inventory(system)
        for name, record in before.items():
            if record["status"] == "installed" and after.get(name) != record:
                fail("existing_package_changed")
        if plan["serviceMasks"]:
            system.run(["/usr/bin/systemctl", "daemon-reload"])
            for name in plan["serviceMasks"]:
                values = dict(line.split("=", 1) for line in system.text(["/usr/bin/systemctl", "show", name, "--property=LoadState,ActiveState", "--no-pager"]).splitlines() if "=" in line)
                if values != {"LoadState": "masked", "ActiveState": "inactive"}:
                    fail("generic_service_state_unconfirmed")
        legacy = system.text(["/usr/bin/openssl", "dgst", "-provider", "legacy", "-md4"], timeout=10)
        if "31d6cfe0d16ae931b73c59d7e0c089c0" not in legacy:
            fail("openssl_legacy_crypto_unverified")
        files = build_accel(system, bundle, plan)
        result = manifest(system, plan, approved, files)
        MANIFEST.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
        new_file(MANIFEST, canonical(result) + b"\n", 0o644)
        new_file(bundle / "apply-complete.json", canonical({"manifest": str(MANIFEST), "sha256": sha(canonical(result) + b"\n"), "nativeTunnelAcceptance": "not_performed"}) + b"\n")
        return result
    finally:
        os.close(lock)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    plan = commands.add_parser("plan", help="read host state and prepare a new public-artifact review bundle")
    plan.add_argument("--bundle", type=Path, required=True)
    commands.add_parser("diagnose", help="read only the package graph and report bounded package/version conflicts")
    install = commands.add_parser("apply", help="install exactly a reviewed plan once; no automatic replay")
    install.add_argument("--bundle", type=Path, required=True)
    install.add_argument("--approve-sha256", required=True)
    args = parser.parse_args(argv)
    try:
        if args.action == "diagnose":
            result = diagnose_resolution(System())
        else:
            if not args.bundle.is_absolute():
                fail("absolute_bundle_required")
            result = make_plan(System(), args.bundle) if args.action == "plan" else apply(System(), args.bundle, args.approve_sha256)
        print(json.dumps(result, sort_keys=True, indent=2))
        return 0
    except Refusal as error:
        result = {"ok": False, "code": str(error), "nativeTunnelAcceptance": "not_performed"}
        if isinstance(error, UnsafeDestination):
            result["destination"] = error.destination
        if isinstance(error, PackageChangeRefusal):
            result["packageChanges"] = error.package_changes
        if isinstance(error, PackageDirectoryRefusal):
            result["directoryConflicts"] = error.directory_conflicts
            result["directoryConflictsTruncated"] = error.conflicts_truncated
        print(json.dumps(result), file=sys.stderr)
        return 1
    except Exception:
        # No raw subprocess, URL, source-list, package-script or filesystem error
        # is emitted. A partial apply needs inspection, never automatic replay.
        print(json.dumps({"ok": False, "code": "dependency_operation_unconfirmed", "nativeTunnelAcceptance": "not_performed"}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
