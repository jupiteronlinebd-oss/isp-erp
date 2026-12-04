#!/usr/bin/env python3
"""Synthetic host safety/installer regressions; never runs apt/dpkg/build/services."""
from contextlib import ExitStack, contextmanager, redirect_stderr, redirect_stdout
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import struct
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("tunnel_dependencies", ROOT / "tools/router-tunnel-host/dependencies.py")
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)


def tar(entries, compressed=False):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz" if compressed else "w:") as archive:
        for name, value in entries.items():
            item = tarfile.TarInfo(name)
            if isinstance(value, dict):
                item.type = tarfile.DIRTYPE
                item.mode, item.uid, item.gid = value.get("mode", 0o755), value.get("uid", 0), value.get("gid", 0)
                archive.addfile(item)
            elif isinstance(value, tuple):
                item.type = tarfile.SYMTYPE
                item.linkname = value[0]
                archive.addfile(item)
            else:
                item.size = len(value)
                archive.addfile(item, io.BytesIO(value))
    return out.getvalue()


def elf(arch=183):
    value = bytearray(64)
    value[:6] = b"\x7fELF\x02\x01"
    struct.pack_into("<H", value, 18, arch)
    return bytes(value)


class Fixture(d.System):
    def __init__(self, test, directory):
        self.test, self.root, self.calls, self.fail_install = test, Path(directory), [], False
        self.installed = {name: {"name": name, "status": "installed", "version": "1.0-1", "architecture": "arm64"} for name in d.REQUIRED if name not in ("openvpn", "charon-systemd")}
        self.installed["unrelated-collector"] = {"name": "unrelated-collector", "status": "installed", "version": "9.9", "architecture": "arm64"}
        self.package_data = {name: ("official-deb:" + name).encode() for name in ("openvpn", "charon-systemd")}
        self.package_versions = {name: "2.0-1" for name in self.package_data}
        self.package_depends = {}
        self.package_field_overrides = {}
        self.downloads = []
        self.matching_headers = False
        self.units = {"openvpn": "openvpn.service", "charon-systemd": "strongswan.service"}
        self.extra_package_path = None
        self.extra_package_directories = {}
        self.trusted = "yes"
        self.origin = "Ubuntu"
        self.index = self.root / "Packages.fixture"
        self.index.write_bytes(b"trusted cache fixture")
        self.source = tar({"accel-ppp-" + d.COMMIT + "/CMakeLists.txt": b"reviewed fixture\n",
                           "accel-ppp-" + d.COMMIT + "/include/real.h": b"#define REAL 1\n",
                           "accel-ppp-" + d.COMMIT + "/include/link.h": ("real.h",)}, compressed=True)
        self.source_info = d.SOURCE | {"archiveSha256": d.sha(self.source), "archiveBytes": len(self.source)}
        self.mask = self.root / "units"
        self.mask.mkdir()
        self.hostroot = self.root / "host-files"
        self.hostroot.mkdir()
        self.policy = self.root / "policy-rc.d"
        self.prefix = self.root / "deps" / "accel" / d.COMMIT
        self.manifest_path = self.root / "deps" / "dependencies.json"
        self.lock = self.root / "lock-frontend"
        self.lock.write_bytes(b"")
        self.custom_simulation = None
        self.stage_architecture = 183
        self.unsafe_stage_link = False
        self.python_location = "/usr/lib/python3/dist-packages"
        self.stack = ExitStack()
        test.addCleanup(self.stack.close)
        original_safe_file = d.safe_file
        def safe(path, **kwargs):
            if Path(path).is_relative_to(self.root) or str(path).startswith("/var/tmp/jrt-dependency-build-"):
                return original_safe_file(path, **kwargs)
            return elf()
        for name, value in {"OWNER": os.geteuid(), "SOURCE": self.source_info, "POLICY": self.policy, "PREFIX": self.prefix,
                            "MANIFEST": self.manifest_path, "MASK_ROOT": self.mask, "UNIT_ROOTS": (self.mask,), "FRONTEND_LOCK": self.lock}.items():
            self.stack.enter_context(patch.object(d, name, value))
        self.stack.enter_context(patch.object(d, "PACKAGE_ROOT", self.hostroot))
        self.stack.enter_context(patch.object(d, "safe_file", side_effect=safe))
        self.stack.enter_context(patch.object(d, "platform_info", return_value={"id": "ubuntu", "versionId": "24.04", "codename": "noble", "architecture": "arm64"}))
        self.stack.enter_context(patch.object(d, "apt_configuration", return_value={"reviewed": "sha"}))
        self.stack.enter_context(patch.object(d, "builder_identity", return_value=60000))
        self.stack.enter_context(patch.object(d, "trusted_parent"))
        self.stack.enter_context(patch.object(d.os, "chown"))

    def run(self, argv, **kwargs):
        self.calls.append((list(argv), kwargs))
        if argv == ["/usr/bin/dpkg", "--audit"]:
            return b""
        if argv[0] == "/usr/bin/dpkg-query":
            return "".join("\t".join(record[key] for key in ("name", "status", "version", "architecture")) + "\n" for record in self.installed.values()).encode()
        if argv[0] == "/usr/bin/apt-get" and "--simulate" in argv:
            if self.custom_simulation is not None:
                return self.custom_simulation.encode()
            if self.matching_headers and not any(value.endswith("/packages/libssl-dev.deb") for value in argv):
                # The owner's actual failure: the current cache offers .18,
                # whose exact runtime dependency upgrades installed .16.
                return ("Inst libssl-dev (3.0.13-0ubuntu3.18 Ubuntu:24.04/noble-updates [arm64])\n"
                        "Inst libssl3t64 [3.0.13-0ubuntu3.16] (3.0.13-0ubuntu3.18 Ubuntu:24.04/noble-updates [arm64])\n"
                        "Inst openssl [3.0.13-0ubuntu3.16] (3.0.13-0ubuntu3.18 Ubuntu:24.04/noble-updates [arm64])").encode()
            return "\n".join("Inst " + name + " (" + self.package_versions[name] + " Ubuntu:24.04/noble-updates [arm64])" for name in self.package_data if name not in self.installed).encode()
        if argv[:2] == ["/usr/bin/apt-get", "indextargets"]:
            return ("Identifier: Packages\nTarget-Of: deb\nTrusted: " + self.trusted + "\nOrigin: " + self.origin + "\nCodename: noble\nSuite: noble-updates\nArchitecture: arm64\nFilename: " + str(self.index) + "\n\n").encode()
        if argv[0] == "/usr/lib/apt/apt-helper":
            return "\n".join("Package: " + name + "\nVersion: 2.0-1\nArchitecture: arm64\nSHA256: " + d.sha(data) + "\nFilename: pool/main/" + name[0] + "/" + name + "/" + name + "_2.0-1_arm64.deb\nSize: " + str(len(data)) + "\n" for name, data in self.package_data.items()).encode()
        if argv[0] == "/usr/bin/dpkg-deb":
            name = Path(argv[-1]).stem
            if argv[1] == "--field":
                fields = {"Package": name, "Version": self.package_versions[name], "Architecture": "arm64"}
                if name in self.package_depends:
                    fields["Depends"] = self.package_depends[name]
                fields.update(self.package_field_overrides.get(name, {}))
                return "".join(key + ": " + value + "\n" for key, value in fields.items()).encode()
            if argv[1] == "--fsys-tarfile":
                entries = dict(self.extra_package_directories)
                entries.update({"./usr/lib/systemd/system/" + self.units[name]: b"[Service]\nExecStart=/usr/sbin/fixture\n"} if name in self.units else {"./usr/include/openssl/ssl.h": b"reviewed header\n"})
                if name == "openvpn": entries["./usr/sbin/openvpn"] = elf()
                if self.extra_package_path:
                    entries[self.extra_package_path] = b"forbidden override"
                return tar(entries)
            if argv[1] == "--ctrl-tarfile":
                return tar({"./postinst": b"#!/bin/sh\n# reviewed public maintainer-script fixture\nexit 0\n"})
        if argv[:2] == ["/usr/bin/systemctl", "show"]:
            name = argv[2]
            return ("LoadState=" + ("masked" if (self.mask / name).is_symlink() else "not-found") + "\nActiveState=inactive\n").encode()
        if argv == ["/usr/bin/systemctl", "daemon-reload"]:
            return b""
        if argv[0] == "/usr/bin/dpkg" and "--install" in argv:
            self.test.assertEqual(self.policy.read_bytes(), d.DENY_POLICY if not hasattr(self, "expected_policy") else self.expected_policy)
            self.test.assertEqual(kwargs["env"], d.PACKAGE_ENV)
            for name in self.package_data:
                if name in self.units:
                    self.test.assertEqual(os.readlink(self.mask / self.units[name]), "/dev/null")
            if self.fail_install:
                d.fail("command_unconfirmed")
            for name in self.package_data:
                self.installed[name] = {"name": name, "status": "installed", "version": self.package_versions[name], "architecture": "arm64"}
            return b""
        if argv[0] == "/usr/bin/unshare":
            self.test.assertIn("--no-new-privs", argv)
            self.test.assertIn("--net", argv)
            self.test.assertIn("--clear-groups", argv)
            if "--install" in argv:
                stage = Path(kwargs["env"]["DESTDIR"]) / str(d.PREFIX).lstrip("/")
                for relative in ("sbin/accel-pppd", "bin/accel-cmd", *["lib/accel-ppp/" + name for name in d.MODULES], "share/accel-ppp/l2tp/dictionary"):
                    target = stage / relative
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(b"dictionary" if "dictionary" in relative else elf(self.stage_architecture))
                if self.unsafe_stage_link:
                    (stage / "lib/accel-ppp/bad.so").symlink_to("/etc/shadow")
            return b""
        if argv[0] == "/usr/bin/openssl":
            return b"MD4(stdin)= 31d6cfe0d16ae931b73c59d7e0c089c0\n"
        if argv[0] == "/usr/bin/python3":
            return json.dumps({name: {"version": {"wsproto": "1.2.0", "h11": "0.14.0", "cryptography": "41.0.7"}[name], "location": self.python_location, "module": self.python_location + "/" + name + "/__init__.py"} for name in d.PYTHON}).encode()
        self.test.fail("Unexpected system operation: " + repr(argv))

    def download(self, url, expected, size, target):
        self.downloads.append({"url": url, "sha256": expected, "bytes": size, "target": str(target)})
        data = self.source if "codeload" in url else self.package_data[Path(target).stem]
        self.test.assertEqual(d.sha(data), expected)
        self.test.assertEqual(len(data), size)
        d.new_file(target, data)

    def enable_matching_headers(self):
        self.matching_headers = True
        self.installed.pop("libssl-dev", None)
        version = "3.0.13-0ubuntu3.16"
        for name in ("openssl", "libssl3t64"):
            self.installed[name] = {"name": name, "status": "installed", "version": version, "architecture": "arm64"}
        self.package_data["libssl-dev"] = b"reviewed matching header deb fixture"
        self.package_versions["libssl-dev"] = version
        self.package_depends["libssl-dev"] = "libssl3t64 (= " + version + ")"
        self.matching_pin = json.loads(json.dumps(d.MATCHING_OPENSSL_DEV))
        self.matching_pin.update({"sha256": d.sha(self.package_data["libssl-dev"]), "bytes": len(self.package_data["libssl-dev"])})
        self.stack.enter_context(patch.object(d, "MATCHING_OPENSSL_DEV", self.matching_pin))

    def plan(self):
        bundle = self.root / "review"
        result = d.make_plan(self, bundle)
        return bundle, result

    def mutations(self):
        return [argv for argv, _ in self.calls if argv[0] == "/usr/bin/dpkg" and "--install" in argv or argv[0] == "/usr/bin/unshare"]


class DestinationTests(unittest.TestCase):
    review = Path("/var/tmp/jupiter-vpn-review.NVCY55S9")

    @contextmanager
    def host_paths(self, overrides=None):
        # Model the real owner's root-created review shape, without relying on
        # the test runner's UID, /var/tmp symlink or container mount ownership.
        # Exercise the production check itself, not Fixture's mocked guard.
        entries = {name: (stat.S_IFDIR | 0o755, 0) for name in
                   ("/", "/var", "/opt", "/usr", "/usr/sbin", "/etc", "/etc/systemd", "/etc/systemd/system")}
        entries.update({"/var/tmp": (stat.S_IFDIR | 0o1777, 0),
                        str(self.review): (stat.S_IFDIR | 0o700, 0),
                        "/opt/jupiterbd": (stat.S_IFDIR | 0o755, 1000)})
        entries.update(overrides or {})

        def lstat(path):
            if str(path) not in entries:
                raise FileNotFoundError(2, "fixture path absent")
            mode, uid = entries[str(path)]
            return os.stat_result((mode, 1, 1, 1, uid, uid, 0, 0, 0, 0))

        def exists(path):
            value = entries.get(str(path))
            # All modeled symlinks are dangling: exists() must not hide them.
            return value is not None and not stat.S_ISLNK(value[0])

        with patch.object(d, "OWNER", 0), patch.object(Path, "lstat", autospec=True, side_effect=lstat), patch.object(Path, "exists", autospec=True, side_effect=exists):
            yield

    def test_private_owner_review_and_separate_dependency_root_accept_without_chown(self):
        self.assertEqual(d.PREFIX, Path("/opt/jupiter-router-tunnel-deps/accel-ppp") / d.COMMIT)
        self.assertEqual(d.MANIFEST, Path("/opt/jupiter-router-tunnel-deps/dependencies.json"))
        for path in (d.PREFIX, d.MANIFEST):
            self.assertFalse(path.is_relative_to("/opt/jupiterbd"))
            self.assertFalse(path.is_relative_to("/opt/jupiter-router-tunnel"))
        with self.host_paths(), patch.object(d.os, "chown") as chown, patch.object(Path, "mkdir") as mkdir:
            d.trusted_parent(self.review / "dependencies")
            d.trusted_parent(d.PREFIX)
            d.trusted_parent(d.MANIFEST)
            with self.assertRaisesRegex(d.Refusal, "unsafe_destination"):
                d.trusted_parent(Path("/opt/jupiterbd/router-tunnel/deps/accel-ppp") / d.COMMIT)
            chown.assert_not_called()
            mkdir.assert_not_called()

    def test_private_review_ancestors_keep_owner_mode_type_and_sticky_boundaries(self):
        cases = (
            (str(self.review), stat.S_IFDIR | 0o700, 1000, "owner_mismatch"),
            (str(self.review), stat.S_IFDIR | 0o770, 0, "writable_ancestor"),
            (str(self.review), stat.S_IFDIR | 0o1777, 0, "writable_ancestor"),
            (str(self.review), stat.S_IFLNK | 0o777, 0, "not_directory"),
            (str(self.review), stat.S_IFREG | 0o600, 0, "not_directory"),
            ("/var/tmp", stat.S_IFDIR | 0o1777, 1000, "owner_mismatch"),
            ("/var/tmp", stat.S_IFDIR | 0o777, 0, "writable_ancestor"),
            ("/var/tmp", stat.S_IFLNK | 0o777, 0, "not_directory"),
        )
        for path, mode, uid, reason in cases:
            with self.subTest(path=path, mode=oct(mode), uid=uid), self.host_paths({path: (mode, uid)}):
                with self.assertRaisesRegex(d.Refusal, "unsafe_destination") as raised:
                    d.trusted_parent(self.review / "dependencies", destination="review_bundle")
                self.assertEqual(raised.exception.destination, {
                    "kind": "review_bundle", "path": str(self.review / "dependencies"),
                    "reason": reason, "ancestor": path, "ownerUid": uid,
                    "mode": format(stat.S_IMODE(mode), "04o"),
                })

    def test_destination_diagnostics_are_bounded_and_do_not_expose_raw_errors(self):
        with self.host_paths({str(self.review): (stat.S_IFDIR | 0o770, 0)}):
            def blocked(system, bundle):
                d.trusted_parent(bundle, destination="review_bundle")
            with patch.object(d, "make_plan", side_effect=blocked), redirect_stderr(io.StringIO()) as output:
                self.assertEqual(d.main(["plan", "--bundle", str(self.review / "dependencies")]), 1)
            value = json.loads(output.getvalue())
            self.assertEqual(value["code"], "unsafe_destination")
            self.assertEqual(value["destination"]["reason"], "writable_ancestor")
            self.assertEqual(value["destination"]["ancestor"], str(self.review))
            self.assertEqual(value["nativeTunnelAcceptance"], "not_performed")
        for path in (Path("/var/tmp/" + "x" * 1000), Path("/var/tmp/PRIVATE\nunsafe")):
            with self.host_paths({"/var/tmp": (stat.S_IFDIR | 0o777, 0)}):
                with self.assertRaisesRegex(d.Refusal, "unsafe_destination") as raised:
                    d.trusted_parent(path, destination="review_bundle")
                self.assertEqual(raised.exception.destination["path"], "[non-displayable path]")
                self.assertNotIn("PRIVATE", json.dumps(raised.exception.destination))

    def test_actual_planner_identifies_refused_destination_before_artifact_work(self):
        legacy = Path("/opt/jupiterbd/router-tunnel/deps/accel-ppp") / d.COMMIT
        bundle = self.review / "dependencies"
        with self.host_paths(), patch.object(d, "platform_info", return_value={}), patch.object(d, "inventory", return_value={}), patch.object(d, "apt_configuration", return_value={}), patch.object(d, "policy_snapshot", return_value={}), patch.object(d, "resolve", side_effect=d.Refusal("artifact_resolution_reached")) as resolve, patch.object(d.System, "download") as download, patch.object(Path, "mkdir") as mkdir, patch.object(d.os, "chown") as chown:
            with patch.object(d, "PREFIX", legacy), redirect_stderr(io.StringIO()) as errors:
                self.assertEqual(d.main(["plan", "--bundle", str(bundle)]), 1)
            result = json.loads(errors.getvalue())
            self.assertEqual(result["code"], "unsafe_destination")
            self.assertEqual(result["destination"], {
                "kind": "accel_prefix", "path": str(legacy), "reason": "owner_mismatch",
                "ancestor": "/opt/jupiterbd", "ownerUid": 1000, "mode": "0755",
            })
            resolve.assert_not_called()
            # With the new independent prefix, the same application ownership
            # and root-created review shape pass every real ancestor guard.
            with self.assertRaisesRegex(d.Refusal, "artifact_resolution_reached"):
                d.make_plan(d.System(), bundle)
            resolve.assert_called_once()
            download.assert_not_called()
            mkdir.assert_not_called()
            chown.assert_not_called()

    def test_apply_rechecks_review_ancestry_before_reading_or_installing(self):
        bundle = self.review / "dependencies"
        with self.host_paths({str(self.review): (stat.S_IFDIR | 0o770, 0)}), patch.object(d.os, "geteuid", return_value=0), patch.object(d, "safe_file") as read, patch.object(d.System, "run") as run:
            with self.assertRaisesRegex(d.Refusal, "unsafe_destination") as raised:
                d.verify_bundle(d.System(), bundle, "0" * 64)
            self.assertEqual(raised.exception.destination["kind"], "review_bundle")
            self.assertEqual(raised.exception.destination["ancestor"], str(self.review))
            read.assert_not_called()
            run.assert_not_called()


class DependencyTests(unittest.TestCase):
    def fixture(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        return Fixture(self, directory.name)

    def test_upgrade_refusal_reports_every_validated_package_without_raw_sources(self):
        records = {"openssl": {"status": "installed", "version": "3.0.13-0ubuntu3.4"},
                   "libssl3t64:arm64": {"status": "installed", "version": "3.0.13-0ubuntu3.4"}}
        output = ("Inst openssl [3.0.13-0ubuntu3.4] (3.0.13-0ubuntu3.18 private://hidden [arm64])\n"
                  "Inst libssl-dev (3.0.13-0ubuntu3.18 private://hidden [arm64])\n"
                  "Inst libssl3t64:arm64 [3.0.13-0ubuntu3.4] (3.0.13-0ubuntu3.18 private://hidden [arm64])\n"
                  "Conf openssl (3.0.13-0ubuntu3.18 Ubuntu [arm64])\n")
        with self.assertRaises(d.PackageChangeRefusal) as raised:
            d.parse_simulation(output, records)
        self.assertEqual([item["name"] for item in raised.exception.package_changes], ["libssl3t64", "openssl"])
        self.assertEqual(raised.exception.package_changes[0]["installedVersion"], "3.0.13-0ubuntu3.4")
        self.assertEqual(raised.exception.package_changes[0]["proposedVersion"], "3.0.13-0ubuntu3.18")
        self.assertNotIn("private", json.dumps(raised.exception.package_changes))
        with self.assertRaises(d.PackageChangeRefusal):
            d.parse_simulation("Inst openssl (3.0.13-0ubuntu3.4 Ubuntu [arm64])", records)

    def test_diagnostic_is_read_only_bounded_and_retains_no_apt_urls_or_descriptions(self):
        f = self.fixture()
        f.custom_simulation = ("Inst openssl [1.0-1] (2.0-1 private://hidden [arm64])\n"
                               "Inst openvpn (2.0-1 private://hidden [arm64])\n"
                               "Inst charon-systemd (2.0-1 private://hidden [arm64])")
        original = f.run
        def run(argv, **kwargs):
            if argv[0] == "/usr/bin/apt-cache" and "show" in argv:
                f.calls.append((argv, kwargs))
                return ("Package: openssl\nVersion: 2.0-1\nArchitecture: arm64\nDepends: libssl3t64 (= 2.0-1),\n libc6 (>= 2.38)\n"
                        "Filename: private://secret/source\nDescription: hidden details\n\n"
                        "Package: openvpn\nVersion: 2.0-1\nArchitecture: arm64\nDepends: libc6 (>= 2.38)\n\n").encode()
            return original(argv, **kwargs)
        with patch.object(f, "run", side_effect=run), patch.object(f, "download") as download, patch.object(Path, "mkdir") as mkdir:
            result = d.diagnose_resolution(f)
        self.assertFalse(result["allowedMissingOnlyPlan"])
        self.assertEqual(result["refusalCode"], "package_upgrade_or_reinstall_refused")
        self.assertTrue(result["systemReadOnly"])
        self.assertFalse(result["packageInstallationPerformed"])
        self.assertEqual(result["simulation"]["existingPackageChanges"][0]["name"], "openssl")
        self.assertEqual(result["availablePackages"][0]["depends"], "libssl3t64 (= 2.0-1), libc6 (>= 2.38)")
        self.assertFalse(any(word in json.dumps(result) for word in ("private://", "secret", "hidden details")))
        self.assertTrue(all(argv[0] in ("/usr/bin/dpkg", "/usr/bin/dpkg-query", "/usr/bin/apt-get", "/usr/bin/apt-cache") for argv, _ in f.calls))
        self.assertTrue(all("--simulate" in argv for argv, _ in f.calls if argv[0] == "/usr/bin/apt-get"))
        self.assertTrue(all("Dir::Cache::pkgcache=" in argv and "Dir::Cache::srcpkgcache=" in argv for argv, _ in f.calls if argv[0] in ("/usr/bin/apt-get", "/usr/bin/apt-cache")))
        download.assert_not_called()
        mkdir.assert_not_called()
        self.assertEqual(f.mutations(), [])

    def test_diagnostic_rejects_unbounded_or_non_version_package_fields(self):
        for output in ("Inst openssl [https://secret] (2.0 Ubuntu [arm64])", "Inst " + "a" * 129 + " (2.0 Ubuntu [arm64])",
                       "Inst openssl (" + "1" * 129 + " Ubuntu [arm64])", "Conf https://secret (2.0 Ubuntu [arm64])"):
            with self.subTest(output=output[:40]), self.assertRaises(d.Refusal):
                d.inspect_simulation(output, {})
        with self.assertRaisesRegex(d.Refusal, "package_graph_unverified"):
            d.inspect_simulation("\n".join("Inst package-" + str(i) + " (2.0 Ubuntu [arm64])" for i in range(129)), {})

    def test_cli_upgrade_error_includes_specific_public_package_versions(self):
        error = d.PackageChangeRefusal([{"name": "openssl", "installedVersion": "1.0", "proposedVersion": "2.0", "simulationPreviousVersion": "1.0"}])
        output = io.StringIO()
        with patch.object(d, "make_plan", side_effect=error), redirect_stderr(output):
            self.assertEqual(d.main(["plan", "--bundle", "/var/tmp/new-review"]), 1)
        report = json.loads(output.getvalue())
        self.assertEqual(report["code"], "package_upgrade_or_reinstall_refused")
        self.assertEqual(report["packageChanges"], error.package_changes)

    def test_diagnostic_cli_needs_no_bundle_and_never_calls_plan_or_apply(self):
        output = io.StringIO()
        with patch.object(d, "diagnose_resolution", return_value={"systemReadOnly": True}) as diagnose, patch.object(d, "make_plan") as plan, patch.object(d, "apply") as apply, redirect_stdout(output):
            self.assertEqual(d.main(["diagnose"]), 0)
        diagnose.assert_called_once()
        plan.assert_not_called()
        apply.assert_not_called()
        self.assertEqual(json.loads(output.getvalue()), {"systemReadOnly": True})

    def test_official_pin_is_immutable_and_no_unpinned_source_or_kernel_build(self):
        self.assertEqual(d.COMMIT, "d80cdc61e82f7beb578f6c8232644f508ec95bb5")
        self.assertEqual(d.SOURCE["archiveSha256"], "509c07f828cce069cd8b1d763ae43676014269007ce48dcf3bf571caf0133440")
        self.assertTrue(d.SOURCE["archiveUrl"].endswith(d.COMMIT))
        self.assertNotIn("master", d.SOURCE["archiveUrl"])
        self.assertIn("-DBUILD_PPPOSEQ_DRIVER=FALSE", d.CMAKE_FLAGS)
        self.assertNotIn("-DCRYPTO=OPENSSL", d.CMAKE_FLAGS)

    def test_matching_header_pin_records_observed_official_bytes_without_claiming_signed_index(self):
        pin = d.MATCHING_OPENSSL_DEV
        self.assertEqual((pin["name"], pin["version"], pin["architecture"]), ("libssl-dev", "3.0.13-0ubuntu3.16", "arm64"))
        self.assertEqual(pin["bytes"], 2379194)
        self.assertEqual(pin["sha256"], "a5026a035b9461fa9783e26a027f8c91bad7606ef0eeb7250382a532308bf61d")
        self.assertEqual(pin["url"], "https://ports.ubuntu.com/ubuntu-ports/pool/main/o/openssl/libssl-dev_3.0.13-0ubuntu3.16_arm64.deb")
        self.assertEqual(pin["reviewedPin"]["depends"], "libssl3t64 (= 3.0.13-0ubuntu3.16)")
        self.assertFalse(pin["reviewedPin"]["signedPackageIndexVerified"])
        self.assertTrue(pin["reviewedPin"]["publicationUrl"].endswith("/primary/+binarypub/250499577"))

    def test_matching_header_plan_selects_local_16_when_cache_18_would_upgrade_runtime(self):
        f = self.fixture()
        f.enable_matching_headers()
        before = json.loads(json.dumps(f.installed))
        with self.assertRaises(d.PackageChangeRefusal) as raised:
            d.resolve(f, d.inventory(f))
        self.assertEqual([value["name"] for value in raised.exception.package_changes], ["libssl3t64", "openssl"])
        self.assertEqual({value["proposedVersion"] for value in raised.exception.package_changes}, {"3.0.13-0ubuntu3.18"})
        f.calls.clear()
        bundle, result = f.plan()
        plan = result["plan"]
        self.assertEqual(plan["matchingOpenSslDev"], f.matching_pin)
        self.assertEqual(plan["resolver"], "apt-cli-trusted-indexes+reviewed-openssl-dev-pin")
        header = next(value for value in plan["newPackages"] if value["name"] == "libssl-dev")
        self.assertEqual({key: value for key, value in header.items() if key != "review"}, f.matching_pin)
        self.assertEqual(f.downloads[0]["target"], str(bundle / "packages/libssl-dev.deb"))
        simulations = [argv for argv, _ in f.calls if argv[0] == "/usr/bin/apt-get" and "--simulate" in argv]
        self.assertEqual(len(simulations), 1)
        self.assertIn(str(bundle / "packages/libssl-dev.deb"), simulations[0])
        self.assertNotIn("libssl-dev", simulations[0])
        for flag in ("--no-upgrade", "--no-remove", "APT::Get::AllowUnauthenticated=false", "Acquire::AllowInsecureRepositories=false"):
            self.assertIn(flag, simulations[0])
        self.assertEqual(f.installed, before)
        self.assertEqual(f.mutations(), [])
        self.assertFalse(f.policy.exists())
        self.assertFalse(any(set(argv) & {"update", "upgrade", "dist-upgrade", "start", "restart"} for argv, _ in f.calls))

    def test_matching_header_apply_revalidates_local_deb_and_preserves_all_existing_packages(self):
        f = self.fixture()
        f.enable_matching_headers()
        before = json.loads(json.dumps(f.installed))
        bundle, result = f.plan()
        receipt = d.apply(f, bundle, result["planSha256"])
        for name, value in before.items():
            self.assertEqual(f.installed[name], value)
        self.assertEqual(f.installed["libssl-dev"]["version"], "3.0.13-0ubuntu3.16")
        simulations = [argv for argv, _ in f.calls if argv[0] == "/usr/bin/apt-get" and "--simulate" in argv]
        self.assertEqual(len(simulations), 2)
        self.assertTrue(all(str(bundle / "packages/libssl-dev.deb") in argv and "libssl-dev" not in argv for argv in simulations))
        installs = [argv for argv, _ in f.calls if argv[0] == "/usr/bin/dpkg" and "--install" in argv]
        self.assertEqual(len(installs), 1)
        self.assertEqual(set(installs[0][4:]), {str(bundle / "packages" / (name + ".deb")) for name in ("libssl-dev", "openvpn", "charon-systemd")})
        self.assertEqual(next(value["version"] for value in receipt["packages"] if value["name"] == "openssl"), "3.0.13-0ubuntu3.16")
        self.assertFalse(f.policy.exists())

    def test_matching_header_is_limited_to_missing_headers_and_exact_installed_runtime(self):
        version = d.MATCHING_OPENSSL_DEV["version"]
        base = {name: {"name": name, "status": "installed", "version": version, "architecture": "arm64"} for name in ("libssl3t64", "openssl")}
        self.assertEqual(d.matching_openssl_dev(base), d.MATCHING_OPENSSL_DEV)
        for change in ("runtime_version", "runtime_arch", "runtime_absent", "cli_version", "cli_arch", "headers_installed"):
            values = json.loads(json.dumps(base))
            if change == "runtime_version": values["libssl3t64"]["version"] = "3.0.13-0ubuntu3.15"
            if change == "runtime_arch": values["libssl3t64"]["architecture"] = "amd64"
            if change == "runtime_absent": del values["libssl3t64"]
            if change == "cli_version": values["openssl"]["version"] = "3.0.13-0ubuntu3.18"
            if change == "cli_arch": values["openssl"]["architecture"] = "amd64"
            if change == "headers_installed": values["libssl-dev"] = values["openssl"] | {"name": "libssl-dev"}
            with self.subTest(change=change):
                self.assertIsNone(d.matching_openssl_dev(values))

    def test_matching_header_never_bypasses_existing_package_mutation_guards(self):
        cases = (
            ("Inst openssl [3.0.13-0ubuntu3.16] (3.0.13-0ubuntu3.18 Ubuntu [arm64])", "package_upgrade_or_reinstall_refused"),
            ("Inst libssl3t64 (3.0.13-0ubuntu3.16 Ubuntu [arm64])", "package_upgrade_or_reinstall_refused"),
            ("Remv unrelated-collector [9.9]", "package_removal_refused"),
            ("Conf openssl (3.0.13-0ubuntu3.16 Ubuntu [arm64])", "existing_package_reconfiguration_refused"),
        )
        for output, code in cases:
            with self.subTest(code=code, output=output), tempfile.TemporaryDirectory() as directory:
                f = Fixture(self, directory)
                try:
                    f.enable_matching_headers()
                    f.custom_simulation = output
                    with self.assertRaisesRegex(d.Refusal, code):
                        f.plan()
                    self.assertEqual(f.mutations(), [])
                    self.assertFalse((f.root / "review/plan.json").exists())
                    self.assertFalse(f.policy.exists())
                    self.assertEqual(list(f.mask.iterdir()), [])
                finally:
                    f.stack.close()

    def test_matching_header_identity_and_dependency_are_verified_before_apt_simulation(self):
        for field, value in (("Package", "foreign"), ("Version", "3.0.13-0ubuntu3.18"), ("Architecture", "amd64"), ("Depends", "libssl3t64 (= 3.0.13-0ubuntu3.18)")):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as directory:
                f = Fixture(self, directory)
                try:
                    f.enable_matching_headers()
                    f.package_field_overrides["libssl-dev"] = {field: value}
                    with self.assertRaisesRegex(d.Refusal, "matching_openssl_metadata_mismatch"):
                        f.plan()
                    self.assertFalse(any(argv[0] == "/usr/bin/apt-get" for argv, _ in f.calls))
                    self.assertEqual(f.mutations(), [])
                finally:
                    f.stack.close()

    def test_matching_header_candidate_drift_and_untrusted_other_packages_still_fail(self):
        for problem in ("wrong_selected_version", "untrusted_other_packages", "old_header_configuration"):
            with self.subTest(problem=problem), tempfile.TemporaryDirectory() as directory:
                f = Fixture(self, directory)
                try:
                    f.enable_matching_headers()
                    code = "matching_openssl_version_not_selected"
                    if problem == "wrong_selected_version":
                        f.custom_simulation = ("Inst libssl-dev (3.0.13-0ubuntu3.18 Ubuntu [arm64])\n"
                                               "Inst openvpn (2.0-1 Ubuntu [arm64])\nInst charon-systemd (2.0-1 Ubuntu [arm64])")
                    if problem == "untrusted_other_packages":
                        f.trusted = "no"
                        code = "trusted_noble_package_metadata_missing"
                    if problem == "old_header_configuration":
                        f.installed["libssl-dev:arm64"] = {"name": "libssl-dev:arm64", "status": "config-files", "version": "older", "architecture": "arm64"}
                        code = "previous_package_configuration_requires_review"
                    with self.assertRaisesRegex(d.Refusal, code):
                        f.plan()
                    self.assertEqual(f.mutations(), [])
                finally:
                    f.stack.close()

    def test_matching_header_apply_refuses_artifact_metadata_runtime_and_forged_pin_changes(self):
        for problem in ("artifact", "metadata", "runtime", "pin_url", "pin_version", "pin_authentication", "package_pin", "new_upgrade"):
            with self.subTest(problem=problem), tempfile.TemporaryDirectory() as directory:
                f = Fixture(self, directory)
                try:
                    f.enable_matching_headers()
                    bundle, result = f.plan()
                    approved = result["planSha256"]
                    if problem == "artifact":
                        (bundle / "packages/libssl-dev.deb").write_bytes(b"substituted header")
                    if problem == "metadata":
                        f.package_field_overrides["libssl-dev"] = {"Depends": "foreign-package"}
                    if problem == "runtime":
                        f.installed["libssl3t64"]["version"] = "3.0.13-0ubuntu3.18"
                    if problem == "new_upgrade":
                        f.custom_simulation = "Inst openssl [3.0.13-0ubuntu3.16] (3.0.13-0ubuntu3.18 Ubuntu [arm64])"
                    if problem.startswith("pin_") or problem == "package_pin":
                        plan = json.loads((bundle / "plan.json").read_text())
                        if problem == "pin_url": plan["matchingOpenSslDev"]["url"] = "https://ports.ubuntu.com/unreviewed.deb"
                        if problem == "pin_version": plan["matchingOpenSslDev"]["version"] = "3.0.13-0ubuntu3.18"
                        if problem == "pin_authentication": plan["matchingOpenSslDev"]["reviewedPin"]["signedPackageIndexVerified"] = True
                        if problem == "package_pin":
                            next(value for value in plan["newPackages"] if value["name"] == "libssl-dev")["sha256"] = "0" * 64
                        (bundle / "plan.json").write_bytes(d.canonical(plan) + b"\n")
                        approved = d.sha(d.canonical(plan))
                    with self.assertRaises(d.Refusal):
                        d.apply(f, bundle, approved)
                    self.assertEqual(f.mutations(), [])
                    self.assertFalse((bundle / "apply-started.json").exists())
                    self.assertFalse(f.policy.exists())
                    self.assertEqual(list(f.mask.iterdir()), [])
                finally:
                    f.stack.close()

    def test_plan_has_exact_artifacts_review_scripts_masks_and_no_system_mutation(self):
        f = self.fixture()
        bundle, result = f.plan()
        plan = result["plan"]
        self.assertEqual(result["planSha256"], d.sha(d.canonical(plan)))
        self.assertEqual(plan["serviceMasks"], ["openvpn.service", "strongswan.service"])
        self.assertEqual(plan["policy"], {"state": "absent"})
        self.assertTrue(plan["systemReadOnly"])
        self.assertFalse(plan["packageUpgrades"])
        self.assertEqual(plan["resolver"], "apt-cli-trusted-indexes")
        self.assertEqual(f.mutations(), [])
        self.assertFalse(f.policy.exists())
        self.assertEqual(list(f.mask.iterdir()), [])
        self.assertEqual({entry["name"] for entry in plan["newPackages"]}, {"openvpn", "charon-systemd"})
        self.assertTrue((bundle / "maintainer-scripts/openvpn.postinst").is_file())
        self.assertNotIn("unrelated-collector", json.dumps(plan))
        self.assertFalse(any(set(argv) & {"update", "upgrade", "dist-upgrade", "autoremove", "start", "restart", "stop", "disable", "flush"} for argv, _ in f.calls))

    def test_apply_installs_exact_graph_preserves_existing_packages_and_publishes_actual_manifest(self):
        f = self.fixture()
        bundle, result = f.plan()
        before = json.loads(json.dumps(f.installed))
        installed = d.apply(f, bundle, result["planSha256"])
        for name, record in before.items():
            self.assertEqual(f.installed[name], record)
        self.assertFalse(f.policy.exists())
        self.assertEqual(installed["accelFiles"]["path"], str(f.prefix))
        self.assertTrue({"lib/accel-ppp/" + name for name in d.MODULES} <= installed["accelFiles"]["files"].keys())
        self.assertIn("share/accel-ppp/l2tp/dictionary", installed["accelFiles"]["files"])
        self.assertEqual(installed["python"]["wsproto"]["version"], "1.2.0")
        self.assertEqual(installed["python"]["h11"]["distroVersion"], "1.0-1")
        self.assertEqual(set(installed["strongswanPlugins"]["files"]), {"libstrongswan-" + name + ".so" for name in d.STRONGSWAN_MODULES})
        self.assertEqual(installed["nativeTunnelAcceptance"], "not_performed")
        self.assertEqual(json.loads(f.manifest_path.read_text()), installed)
        self.assertEqual(f.manifest_path.stat().st_mode & 0o777, 0o644)
        for relative, digest in installed["accelFiles"]["files"].items():
            self.assertEqual(d.sha((f.prefix / relative).read_bytes()), digest)
            self.assertFalse((f.prefix / relative).is_symlink())
        dpkg_calls = [argv for argv, _ in f.calls if argv[0] == "/usr/bin/dpkg" and "--install" in argv]
        self.assertEqual(len(dpkg_calls), 1)
        self.assertEqual(set(dpkg_calls[0][4:]), {str(bundle / item["file"]) for item in result["plan"]["newPackages"]})
        with self.assertRaises(d.Refusal):
            d.apply(f, bundle, result["planSha256"])
        self.assertEqual(len([argv for argv, _ in f.calls if argv[0] == "/usr/bin/dpkg" and "--install" in argv]), 1)

    def test_existing_known_deny_policy_is_not_rewritten_even_on_failure(self):
        f = self.fixture()
        f.expected_policy = b"#!/bin/sh\nexit 101\n"
        d.new_file(f.policy, f.expected_policy, 0o755)
        before = f.policy.stat()
        bundle, result = f.plan()
        f.fail_install = True
        with self.assertRaisesRegex(d.Refusal, "command_unconfirmed"):
            d.apply(f, bundle, result["planSha256"])
        self.assertEqual(f.policy.read_bytes(), f.expected_policy)
        self.assertEqual(f.policy.stat().st_ino, before.st_ino)
        self.assertEqual(f.policy.stat().st_mtime_ns, before.st_mtime_ns)
        self.assertTrue((bundle / "apply-started.json").exists())
        self.assertFalse((bundle / "apply-complete.json").exists())
        with self.assertRaisesRegex(d.Refusal, "previous_apply_requires_review"):
            d.apply(f, bundle, result["planSha256"])

    def test_failure_restores_own_temporary_policy_but_keeps_new_service_masks(self):
        f = self.fixture()
        bundle, result = f.plan()
        f.fail_install = True
        with self.assertRaises(d.Refusal):
            d.apply(f, bundle, result["planSha256"])
        self.assertFalse(f.policy.exists())
        self.assertEqual(os.readlink(f.mask / "openvpn.service"), "/dev/null")
        self.assertFalse(f.manifest_path.exists())

    def test_custom_symlink_or_tampered_service_policy_never_overwritten(self):
        f = self.fixture()
        d.new_file(f.policy, b"#!/bin/sh\ncustom-policy\n", 0o755)
        with self.assertRaisesRegex(d.Refusal, "existing_service_policy_requires_review"):
            f.plan()
        self.assertEqual(f.mutations(), [])
        self.assertEqual(f.policy.read_bytes(), b"#!/bin/sh\ncustom-policy\n")
        f.policy.unlink()
        f.policy.symlink_to("/dev/null")
        with self.assertRaisesRegex(d.Refusal, "untrusted_local_file"):
            d.policy_snapshot()
        f.policy.unlink()
        with self.assertRaisesRegex(d.Refusal, "service_policy_changed_during_install"):
            with d.policy_guard({"state": "absent"}):
                f.policy.write_bytes(b"administrator replacement")
        self.assertEqual(f.policy.read_bytes(), b"administrator replacement")

    def test_upgrade_removal_reinstall_and_partial_state_denied_before_mutation(self):
        f = self.fixture()
        for output, code in (("Inst openssl [1.0-1] (2.0-1 Ubuntu [arm64])", "package_upgrade_or_reinstall_refused"),
                             ("Inst openssl (1.0-1 Ubuntu [arm64])", "package_upgrade_or_reinstall_refused"),
                             ("Conf openssl (1.0-1 Ubuntu [arm64])", "existing_package_reconfiguration_refused"),
                             ("Remv unrelated-collector [9.9]", "package_removal_refused"),
                             ("Inst ;reboot (1 Ubuntu)", "apt_simulation_unverified")):
            with self.subTest(output=output), self.assertRaisesRegex(d.Refusal, code):
                d.parse_simulation(output, f.installed)
        f.installed["partial"] = {"name": "partial", "status": "unpacked", "version": "1", "architecture": "arm64"}
        with self.assertRaisesRegex(d.Refusal, "dpkg_state_requires_review"):
            f.plan()
        self.assertEqual(f.mutations(), [])

    def test_untrusted_or_foreign_package_indexes_and_service_collisions_rejected(self):
        f = self.fixture()
        for trusted, origin in (("no", "Ubuntu"), ("yes", "Untrusted private origin")):
            f.trusted, f.origin = trusted, origin
            with self.assertRaisesRegex(d.Refusal, "trusted_noble_package_metadata_missing"):
                f.plan()
        self.assertEqual(f.mutations(), [])
        f.trusted, f.origin = "yes", "Ubuntu"
        (f.mask / "openvpn.service").write_text("existing unrelated service")
        with self.assertRaisesRegex(d.Refusal, "existing_service_requires_review"):
            f.plan()
        self.assertEqual((f.mask / "openvpn.service").read_text(), "existing unrelated service")
        self.assertEqual(f.mutations(), [])

    def test_all_apt_boolean_trust_bypasses_are_refused(self):
        for truth in ("true", "yes", "1", "on", "TRUE", "YES", "ON"):
            for flag in ("trusted", "allow-insecure", "allow-weak", "allow-downgrade-to-insecure"):
                for separator in ("=", ": "):
                    with self.subTest(flag=flag, truth=truth, separator=separator):
                        self.assertTrue(d.unsafe_trust_override(flag + separator + truth))
                        self.assertTrue(d.unsafe_trust_override("[" + flag + separator + truth + "]"))
            for flag in ("AllowUnauthenticated", "AllowInsecureRepositories", "AllowWeakRepositories", "AllowDowngradeToInsecureRepositories"):
                self.assertTrue(d.unsafe_trust_override('Acquire::' + flag + ' "' + truth + '";'))
        for false in ("false", "no", "0", "off"):
            self.assertFalse(d.unsafe_trust_override('APT::Get::AllowUnauthenticated "' + false + '";'))
            self.assertFalse(d.unsafe_trust_override("Trusted: " + false))

    def test_missing_package_cannot_overwrite_manually_installed_payload(self):
        f = self.fixture()
        target = f.hostroot / "usr/sbin/openvpn"
        target.parent.mkdir(parents=True)
        target.write_bytes(b"existing manual binary")
        with self.assertRaisesRegex(d.Refusal, "package_payload_collision"):
            f.plan()
        self.assertEqual(target.read_bytes(), b"existing manual binary")
        self.assertEqual(f.mutations(), [])
        self.assertEqual(list(f.mask.iterdir()), [])
        self.assertFalse(f.policy.exists())

    def test_dpkg_preserves_protected_directory_metadata_that_differs_from_archive(self):
        f = self.fixture()
        parent = f.hostroot / "usr"
        shared = parent / "share"
        shared.mkdir(parents=True)
        parent.chmod(0o751)
        shared.chmod(0o750)
        f.extra_package_directories = {"./usr/": {"mode": 0o755}, "./usr/share/": {"mode": 0o755}}
        before = {str(path): path.stat() for path in (parent, shared)}
        bundle, result = f.plan()
        for item in result["plan"]["newPackages"]:
            differences = {value["path"]: value for value in item["review"]["preservedDirectoryDifferences"]}
            self.assertEqual(differences["/usr"]["current"]["mode"], "0751")
            self.assertEqual(differences["/usr/share"]["current"]["mode"], "0750")
            self.assertEqual(differences["/usr/share"]["archive"]["mode"], "0755")
        d.apply(f, bundle, result["planSha256"])
        for path in (parent, shared):
            self.assertEqual(path.stat(), before[str(path)])

    def test_directory_refusals_include_all_packages_and_exact_public_metadata(self):
        f = self.fixture()
        parent = f.hostroot / "usr"
        parent.mkdir()
        parent.chmod(0o775)
        f.extra_package_directories = {"./usr/": {"mode": 0o755}}
        with self.assertRaises(d.PackageDirectoryRefusal) as caught:
            f.plan()
        conflicts = caught.exception.directory_conflicts
        self.assertEqual({item["package"] for item in conflicts}, {"openvpn", "charon-systemd"})
        self.assertTrue(all(item["path"] == "/usr" and item["reason"] == "writable_directory" for item in conflicts))
        self.assertTrue(all(item["current"]["mode"] == "0775" and item["archive"]["mode"] == "0755" for item in conflicts))
        self.assertEqual(stat.S_IMODE(parent.stat().st_mode), 0o775)
        self.assertEqual(f.mutations(), [])
        self.assertFalse((f.root / "review/plan.json").exists())
        self.assertFalse(caught.exception.conflicts_truncated)

    def test_sticky_writable_directory_is_not_a_generic_payload_bypass(self):
        f = self.fixture()
        shared = f.hostroot / "tmp"
        shared.mkdir()
        shared.chmod(0o1777)
        f.extra_package_directories = {"./tmp/": {"mode": 0o1777}}
        f.extra_package_path = "./tmp/new-file"
        with self.assertRaises(d.PackageDirectoryRefusal) as caught:
            f.plan()
        self.assertTrue(all(item["path"] == "/tmp" and item["reason"] == "writable_directory" for item in caught.exception.directory_conflicts))
        self.assertEqual(f.mutations(), [])

    def test_directory_owner_and_file_ancestors_are_rejected(self):
        f = self.fixture()
        parent = f.hostroot / "usr"
        parent.mkdir()
        f.extra_package_directories = {"./usr/": {"mode": 0o755}}
        original = Path.lstat
        def wrong_owner(path):
            info = original(path)
            if path == parent:
                data = list(info)
                data[4] = os.geteuid() + 1
                return os.stat_result(data)
            return info
        with patch.object(Path, "lstat", wrong_owner), self.assertRaises(d.PackageDirectoryRefusal) as caught:
            f.plan()
        self.assertTrue(all(item["reason"] == "owner_mismatch" for item in caught.exception.directory_conflicts))
        self.assertEqual(f.mutations(), [])
        parent.rmdir()
        parent.write_bytes(b"existing administrator file")
        review = d.DirectoryReview({"name": "openvpn", "version": "2.0-1"})
        review.capture(d.PurePosixPath("usr"))
        with self.assertRaises(d.PackageDirectoryRefusal) as caught:
            review.finish()
        self.assertEqual(caught.exception.directory_conflicts[0]["reason"], "not_directory")
        self.assertEqual(parent.read_bytes(), b"existing administrator file")

    def test_standard_usrmerge_alias_is_preserved_and_target_drift_refused(self):
        f = self.fixture()
        (f.hostroot / "usr/lib").mkdir(parents=True)
        alias = f.hostroot / "lib"
        alias.symlink_to("usr/lib")
        f.extra_package_directories = {"./lib/": {"mode": 0o755}}
        f.extra_package_path = "./lib/new-module.so"
        bundle, result = f.plan()
        for item in result["plan"]["newPackages"]:
            paths = {entry["path"]: entry for entry in item["review"]["existingDirectories"]}
            self.assertEqual(paths["/lib"]["target"], "usr/lib")
            self.assertEqual(paths["/usr/lib"]["type"], "directory")
        d.assert_preserved_directories(result["plan"]["newPackages"])
        alias.unlink()
        alias.symlink_to("usr")
        with self.assertRaises(d.PackageDirectoryRefusal):
            d.apply(f, bundle, result["planSha256"])
        self.assertEqual(f.mutations(), [])

    def test_implicit_untrusted_ancestor_and_arbitrary_symlink_are_refused(self):
        f = self.fixture()
        (f.hostroot / "usr").mkdir()
        foreign = f.root / "foreign"
        foreign.mkdir()
        (f.hostroot / "usr/local").symlink_to(foreign)
        f.extra_package_path = "./usr/local/new-package-file"
        with self.assertRaises(d.PackageDirectoryRefusal) as caught:
            f.plan()
        self.assertTrue(all(item["path"] == "/usr/local" and item["reason"] == "symlink_target_requires_review" for item in caught.exception.directory_conflicts))
        self.assertEqual(list(foreign.iterdir()), [])
        self.assertEqual(f.mutations(), [])

    def test_usrmerge_alias_cannot_hide_additional_symlink_traversal(self):
        f = self.fixture()
        (f.hostroot / "usr/lib").mkdir(parents=True)
        (f.hostroot / "lib").symlink_to("tmp/../usr/lib")
        f.extra_package_directories = {"./lib/": {"mode": 0o755}}
        with self.assertRaises(d.PackageDirectoryRefusal) as caught:
            f.plan()
        self.assertTrue(all(item["path"] == "/lib" and item["reason"] == "symlink_target_requires_review" for item in caught.exception.directory_conflicts))
        self.assertEqual(f.mutations(), [])

    def test_reviewed_directory_drift_is_rejected_before_package_dispatch(self):
        f = self.fixture()
        parent = f.hostroot / "usr"
        parent.mkdir()
        parent.chmod(0o750)
        bundle, result = f.plan()
        parent.chmod(0o751)
        with self.assertRaisesRegex(d.Refusal, "package_review_changed"):
            d.apply(f, bundle, result["planSha256"])
        self.assertEqual(f.mutations(), [])

    def test_package_maintainer_directory_change_prevents_manifest_and_replay(self):
        f = self.fixture()
        parent = f.hostroot / "usr"
        parent.mkdir()
        parent.chmod(0o750)
        bundle, result = f.plan()
        original = f.run
        def altered(argv, **kwargs):
            output = original(argv, **kwargs)
            if argv[0] == "/usr/bin/dpkg" and "--install" in argv:
                parent.chmod(0o751)
            return output
        with patch.object(f, "run", side_effect=altered), self.assertRaises(d.PackageDirectoryRefusal) as caught:
            d.apply(f, bundle, result["planSha256"])
        self.assertTrue(any(item["reason"] == "reviewed_directory_changed" and item["path"] == "/usr" for item in caught.exception.directory_conflicts))
        self.assertFalse(f.manifest_path.exists())
        self.assertTrue((bundle / "apply-started.json").exists())
        self.assertFalse(f.policy.exists())

    def test_directory_public_error_is_bounded_and_omits_raw_paths_and_errors(self):
        conflicts = []
        for index in range(100):
            review = d.DirectoryReview({"name": "openvpn", "version": "2.0-1"})
            review.issue(d.PurePosixPath("private\ncredential-" + str(index)), "metadata_unreadable")
            review.conflicts[0]["package"] = "fixture-" + str(index)
            conflicts.extend(review.conflicts)
        error = d.PackageDirectoryRefusal(conflicts)
        output = io.StringIO()
        with patch.object(d, "diagnose_resolution", side_effect=error), redirect_stderr(output):
            self.assertEqual(d.main(["diagnose"]), 1)
        public = json.loads(output.getvalue())
        self.assertTrue(public["directoryConflictsTruncated"])
        self.assertLess(len(json.dumps(public["directoryConflicts"])), 32768)
        self.assertNotIn("credential", output.getvalue())
        self.assertEqual(public["directoryConflicts"][0]["path"], "[non-displayable package path]")

    def test_new_package_cannot_override_policy_or_existing_systemd_configuration(self):
        f = self.fixture()
        f.extra_package_path = "./usr/sbin/policy-rc.d"
        with self.assertRaisesRegex(d.Refusal, "package_service_override_refused"):
            f.plan()
        self.assertEqual(f.mutations(), [])

    def test_plan_hash_package_source_and_snapshot_drift_fail_before_any_install(self):
        for corruption in ("hash", "deb", "source", "package", "apt", "policy", "service"):
            with self.subTest(corruption=corruption):
                with tempfile.TemporaryDirectory() as directory:
                    f = Fixture(self, directory)
                    try:
                        bundle, result = f.plan()
                        approved = result["planSha256"]
                        if corruption == "hash": approved = "0" * 64
                        if corruption == "deb": (bundle / "packages/openvpn.deb").write_bytes(b"changed")
                        if corruption == "source": (bundle / "accel-source.tar.gz").write_bytes(b"changed")
                        if corruption == "package": f.installed["openssl"]["version"] = "changed"
                        if corruption == "apt": f.stack.enter_context(patch.object(d, "apt_configuration", return_value={"changed": True}))
                        if corruption == "policy": d.new_file(f.policy, b"#!/bin/sh\nexit 101\n", 0o755)
                        if corruption == "service": (f.mask / "openvpn.service").write_bytes(b"new unrelated service")
                        with self.assertRaises(d.Refusal): d.apply(f, bundle, approved)
                        self.assertEqual(f.mutations(), [])
                        self.assertFalse((bundle / "apply-started.json").exists())
                    finally:
                        f.stack.close()

    def test_source_internal_header_links_flattened_but_escape_cycle_and_devices_denied(self):
        f = self.fixture()
        archive = f.root / "source.tar.gz"
        archive.write_bytes(f.source)
        destination = f.root / "source"
        d.source_tree(archive, destination)
        self.assertEqual((destination / "include/link.h").read_bytes(), b"#define REAL 1\n")
        self.assertFalse((destination / "include/link.h").is_symlink())
        for i, target in enumerate(("../../etc/shadow", "/etc/shadow", "link.h")):
            archive.write_bytes(tar({"accel-ppp-" + d.COMMIT + "/link.h": (target,)}, compressed=True))
            with self.assertRaisesRegex(d.Refusal, "source_archive_invalid"):
                d.source_tree(archive, f.root / ("invalid" + str(i)))
            self.assertFalse((f.root / ("invalid" + str(i))).exists())

    def test_wrong_architecture_or_symlink_build_output_never_published(self):
        for invalid in ("architecture", "symlink"):
            with self.subTest(invalid=invalid), tempfile.TemporaryDirectory() as directory:
                f = Fixture(self, directory)
                try:
                    bundle, result = f.plan()
                    if invalid == "architecture": f.stage_architecture = 62
                    if invalid == "symlink": f.unsafe_stage_link = True
                    with self.assertRaisesRegex(d.Refusal, "build_(architecture_mismatch|output_untrusted)"):
                        d.build_accel(f, bundle, result["plan"])
                    self.assertFalse(f.prefix.exists())
                finally:
                    f.stack.close()

    def test_shadow_python_package_and_missing_native_plugin_never_publish_manifest(self):
        for invalid in ("python", "plugin"):
            with self.subTest(invalid=invalid), tempfile.TemporaryDirectory() as directory:
                f = Fixture(self, directory)
                try:
                    bundle, result = f.plan()
                    if invalid == "python":
                        f.python_location = "/usr/local/lib/python3.12/site-packages"
                    else:
                        original = d.safe_file
                        def missing(path, **kwargs):
                            if str(path).endswith("libstrongswan-vici.so"):
                                raise FileNotFoundError()
                            return original(path, **kwargs)
                        f.stack.enter_context(patch.object(d, "safe_file", side_effect=missing))
                    with self.assertRaisesRegex(d.Refusal, "python_dependency_unverified|strongswan_plugins_unverified"):
                        d.apply(f, bundle, result["planSha256"])
                    self.assertFalse(f.manifest_path.exists())
                    self.assertFalse(f.policy.exists())
                finally:
                    f.stack.close()

    def test_no_download_redirect_proxy_custom_origin_or_arbitrary_errors_are_printed(self):
        for url in ("http://ports.ubuntu.com/a", "https://evil.invalid/a", "https://user:PRIVATE@ports.ubuntu.com/a", "file:///etc/shadow"):
            with self.assertRaisesRegex(d.Refusal, "artifact_origin_untrusted"):
                d.System().download(url, "0" * 64, 1, Path("/unused"))
        with patch.object(d, "make_plan", side_effect=RuntimeError("PRIVATE secret error")), redirect_stderr(io.StringIO()) as output:
            self.assertEqual(d.main(["plan", "--bundle", "/unused"]), 1)
        self.assertNotIn("PRIVATE", output.getvalue())
        self.assertEqual(json.loads(output.getvalue())["code"], "dependency_operation_unconfirmed")


if __name__ == "__main__":
    unittest.main()
