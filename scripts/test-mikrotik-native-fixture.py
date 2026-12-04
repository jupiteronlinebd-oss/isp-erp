"""Native QA factory and serial-login checks; no QEMU or router is started."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import traceback
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("native_chr_fixture", Path(__file__).with_name("test-mikrotik-native-chr.py"))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

spec = importlib.util.spec_from_file_location("tunnel_chr_fixture", Path(__file__).with_name("test-mikrotik-tunnel-chr.py"))
tunnel = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tunnel)


# An actual PTY child emits the first-boot dialogue and a stale prompt/error
# frame. It records only event names. Credentials arrive through the PTY, never
# in argv or the event file; no RouterOS command leaves this local process.
SERIAL_PEER = r'''
import json
import sys

scenario, version, events = sys.argv[1:]
prompt = "[admin@Fixture] > "

def emit(value):
    sys.stdout.write(value)
    sys.stdout.flush()

def record(value):
    with open(events, "a", encoding="utf-8") as output:
        output.write(json.dumps(value) + "\n")

def read():
    value = sys.stdin.readline()
    if not value:
        raise SystemExit(0)
    return value.rstrip("\r\n")

emit("Fixture login: ")
if read() != "admin+ct":
    raise SystemExit(1)
emit("Password: ")
if read() != "":
    raise SystemExit(1)
emit("Read the software license? [y/n]")
if read() != "n":
    raise SystemExit(1)
emit("new password: ")
password = read()
emit("repeat new password: ")
if read() != password:
    raise SystemExit(1)
emit("press Enter to continue")
if read() != "":
    raise SystemExit(1)
record("initial-prompt")
emit(prompt)
record("stale-frame")
emit("\r\nfailure: stale startup frame " + password + "\r\n" + prompt)
synchronized = False
while True:
    line = read()
    if line == ':put ("API-FIXTURE-" . "READY")':
        record("marker-command")
        # A split-literal command echo contains no complete readiness marker.
        # The harness must wait for the separately produced reply below.
        emit(line + "\r\n")
        if scenario == "ready-eof":
            emit("failure: incomplete startup " + password + "\r\n")
            raise SystemExit(0)
        if scenario == "ready-timeout":
            emit("failure: incomplete startup " + password + "\r\n")
            read()
            raise SystemExit(0)
        synchronized = True
        record("marker-reply")
        emit("API-FIXTURE-READY\r\n" + prompt)
    elif line.startswith('/user set [find where name="admin"] password='):
        record("credential-after-sync" if synchronized else "credential-before-sync")
        if not synchronized or scenario == "credential-rejected":
            emit("\r\nfailure: fixture credential rejected " + password + "\r\n" + prompt)
        elif scenario == "credential-eof":
            emit("failure: fixture credential interrupted " + password + "\r\n")
            raise SystemExit(0)
        elif scenario == "credential-timeout":
            emit("failure: fixture credential interrupted " + password + "\r\n")
            read()
            raise SystemExit(0)
        else:
            if line != '/user set [find where name="admin"] password="' + password + '"':
                raise SystemExit(1)
            emit("\r\n" + prompt)
    elif line == ':put [/system resource get version]':
        record("version-request")
        emit("\r\n" + version + " (stable)\r\n" + prompt)
    else:
        record("unexpected-command")
        emit("\r\nfailure: unexpected fixture command\r\n" + prompt)
'''


class NativeLoginTests(unittest.TestCase):
    secret = "Synthetic_Login_Private_9zQp38"

    def serial_guest(self, kind, *, scenario="ready", version="7.24.5"):
        temporary = tempfile.TemporaryDirectory(prefix="chr-login-fixture-")
        self.addCleanup(temporary.cleanup)
        events = Path(temporary.name) / "events.jsonl"
        guest_class = fixture.Guest if kind == "native" else tunnel.BootstrapGuest
        guest = guest_class.__new__(guest_class)
        guest.label = "local-serial-fixture"
        guest.process = fixture.pexpect.spawn(sys.executable, ["-I", "-u", "-c", SERIAL_PEER, scenario, version, str(events)],
            echo=False, encoding="utf-8", codec_errors="strict", timeout=5)
        self.addCleanup(guest.close)
        return guest, events

    def events(self, path):
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def login(self, guest, kind, major=7):
        if kind == "native":
            guest.login(self.secret)
        else:
            guest.login(self.secret, major)

    def failure(self, guest, kind, major=7):
        try:
            self.login(guest, kind, major)
        except AssertionError as error:
            formatted = "".join(traceback.format_exception(type(error), error, error.__traceback__))
            self.assertNotIn(self.secret, formatted, "A login failure must not expose buffered credential text")
            self.assertNotIn("pexpect.exceptions", formatted, "Raw PTY context must not escape a sensitive login failure")
            return str(error)
        self.fail("The invalid or incomplete login must fail")

    def test_stale_startup_frame_is_consumed_before_credentials(self):
        for kind, version, major in (("native", "7.24.5", 7), ("tunnel", "7.24.5", 7), ("tunnel", "6.49.23", 6)):
            with self.subTest(kind=kind, version=version):
                guest, path = self.serial_guest(kind, version=version)
                self.login(guest, kind, major)
                self.assertEqual(self.events(path), ["initial-prompt", "stale-frame", "marker-command", "marker-reply",
                    "credential-after-sync", "version-request"])
                if kind == "tunnel":
                    self.assertEqual(guest.version, version)

    def test_split_marker_echo_without_reply_never_authorizes_credentials(self):
        for kind in ("native", "tunnel"):
            for scenario in ("ready-eof", "ready-timeout"):
                with self.subTest(kind=kind, scenario=scenario):
                    guest, path = self.serial_guest(kind, scenario=scenario)
                    self.failure(guest, kind)
                    self.assertEqual(self.events(path), ["initial-prompt", "stale-frame", "marker-command"])

    def test_real_credential_rejection_is_not_ignored_or_retried(self):
        for kind in ("native", "tunnel"):
            with self.subTest(kind=kind):
                guest, path = self.serial_guest(kind, scenario="credential-rejected")
                self.assertIn("rejected", self.failure(guest, kind))
                self.assertEqual(self.events(path), ["initial-prompt", "stale-frame", "marker-command", "marker-reply", "credential-after-sync"])

    def test_sensitive_credential_timeout_and_eof_are_redacted(self):
        for kind in ("native", "tunnel"):
            for scenario in ("credential-eof", "credential-timeout"):
                with self.subTest(kind=kind, scenario=scenario):
                    guest, path = self.serial_guest(kind, scenario=scenario)
                    self.failure(guest, kind)
                    self.assertEqual(self.events(path), ["initial-prompt", "stale-frame", "marker-command", "marker-reply", "credential-after-sync"])

    def test_native_and_explicit_tunnel_version_pins_remain_strict(self):
        for kind, version, major in (("native", "7.24.4", 7), ("native", "6.49.23", 7),
            ("tunnel", "7.24.4", 7), ("tunnel", "6.49.23", 7), ("tunnel", "7.24.5", 6), ("tunnel", "6.48.7", 6)):
            with self.subTest(kind=kind, version=version, requested_major=major):
                guest, path = self.serial_guest(kind, version=version)
                message = self.failure(guest, kind, major)
                self.assertIn("requires RouterOS 7.24.5" if kind == "native" else "version", message)
                self.assertEqual(self.events(path)[-2:], ["credential-after-sync", "version-request"])


class NativeFactoryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.directory = Path(self.temporary.name)
        self.source = self.directory / "factory.qcow2"
        self.source.write_bytes(b"QFI\xfbfixture-only-image")
        self.manifest = self.source.with_suffix(".json")
        self.metadata = {"version": "7.24.5", "guest_arch": "x86_64", "sha256": hashlib.sha256(self.source.read_bytes()).hexdigest()}
        self.manifest.write_text(json.dumps(self.metadata))
        self.source.chmod(0o444)
        self.manifest.chmod(0o444)

    def owned_readonly(self, path):
        real = os.lstat(path)
        fields = list(real)
        fields[4] = 0  # Only fixture metadata is mocked; content/checksum remains real.
        return os.stat_result(fields)

    def test_factory_contract_and_checksum(self):
        with patch.object(Path, "lstat", lambda path: self.owned_readonly(path)):
            self.assertEqual(fixture.verified_factory_image(self.source), self.source)
            self.source.chmod(0o644)
            with self.assertRaisesRegex(AssertionError, "read-only"):
                fixture.verified_factory_image(self.source)
            self.source.chmod(0o444)
            self.metadata["version"] = "unexpected"
            self.manifest.chmod(0o644)
            self.manifest.write_text(json.dumps(self.metadata))
            self.manifest.chmod(0o444)
            with self.assertRaisesRegex(AssertionError, "version or architecture"):
                fixture.verified_factory_image(self.source)
            self.metadata["version"] = "7.24.5"
            self.metadata["sha256"] = "0" * 64
            self.manifest.chmod(0o644)
            self.manifest.write_text(json.dumps(self.metadata))
            self.manifest.chmod(0o444)
            with self.assertRaisesRegex(AssertionError, "checksum"):
                fixture.verified_factory_image(self.source)

    def test_no_argument_path_converts_to_private_temporary_disk(self):
        output = self.directory / "output"
        output.mkdir()
        invoked = []
        def convert(args, **kwargs):
            invoked.append(args)
            Path(args[-1]).write_bytes(b"synthetic converted raw image")
        with patch.object(fixture, "verified_factory_image", return_value=self.source) as resolver, patch.object(fixture.subprocess, "run", side_effect=convert):
            result = fixture.isolated_image(output)
        resolver.assert_called_once_with()
        self.assertEqual(invoked, [["qemu-img", "convert", "-f", "qcow2", "-O", "raw", str(self.source), str(output / "chr.img")]])
        self.assertEqual(result.parent, output)
        self.assertEqual(stat.S_IMODE(result.stat().st_mode), 0o600)
        self.assertEqual(self.source.read_bytes(), b"QFI\xfbfixture-only-image")

    def test_explicit_local_raw_fixture_is_copied(self):
        source = self.directory / "local.img"
        source.write_bytes(b"explicit synthetic raw image")
        output = self.directory / "output"
        output.mkdir()
        with patch.object(fixture, "verified_factory_image", side_effect=AssertionError("must not use Oracle default")), patch.object(fixture.subprocess, "run", side_effect=AssertionError("raw needs no converter")):
            result = fixture.isolated_image(output, source)
        self.assertNotEqual(result, source)
        self.assertEqual(result.read_bytes(), source.read_bytes())

    def test_factory_symlinks_fail_before_read(self):
        linked = self.directory / "linked.qcow2"
        linked.symlink_to(self.source)
        with self.assertRaisesRegex(AssertionError, "read-only"):
            fixture.verified_factory_image(linked)


if __name__ == "__main__":
    unittest.main()
