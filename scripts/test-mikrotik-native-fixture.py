"""Safety checks for native QA's no-argument Oracle factory resolver."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("native_chr_fixture", Path(__file__).with_name("test-mikrotik-native-chr.py"))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)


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
