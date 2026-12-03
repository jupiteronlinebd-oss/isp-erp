#!/usr/bin/env python3
"""Offline safety and truthfulness checks for the optional host inventory."""
import argparse
from contextlib import redirect_stdout, redirect_stderr
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("tunnel_preflight", ROOT / "tools/router-tunnel-host/preflight.py")
preflight = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preflight)


def options(**overrides):
    value = dict(pool=[], port=[], certificate=[], accel_package=None, accel_sha256=None)
    return argparse.Namespace(**(value | overrides))


class Fixture:
    def __init__(self):
        self.calls, self.reads, self.observations = [], [], {}
        self.replies = {
            "architecture": "arm64\n",
            "packages": "openvpn\tinstalled\t2.6.9-1ubuntu4\tarm64\nwireguard-tools\tinstalled\t1.0.20210914-1\tarm64\nunrelated\tinstalled\tPRIVATE_DATA\tarm64\n",
            "package_candidates": "accel-ppp:\n  Installed: (none)\n  Candidate: (none)\nopenvpn:\n  Candidate: 2.6.9-1ubuntu4\n        https://PRIVATE_CREDENTIAL@apt.invalid/index\n",
            "interfaces": json.dumps([{"ifname": "enp0s1", "address": "PRIVATE_MAC", "addr_info": [{"local": "10.20.0.4", "prefixlen": 24, "secret": "PRIVATE_DATA"}]}]),
            "routes": json.dumps([{"dst": "default", "gateway": "10.20.0.1", "dev": "enp0s1"}, {"dst": "10.20.0.0/24", "dev": "enp0s1", "table": "main", "password": "PRIVATE_DATA"}]),
            "listeners": "tcp LISTEN 0 4096 0.0.0.0:8443 198.51.100.22:PRIVATE_PEER\nudp UNCONN 0 0 [::]:51600 [::]:*\n",
            "namespaces": "existing-tenant (id: 3)\n",
            "firewall_tables": '{"nftables":[{"table":{"family":"inet","name":"existing-firewall","comment":"PRIVATE_DATA"}}]}',
            "services": "Id=jupiterbd-oracle-host.service\nLoadState=loaded\nActiveState=active\nSubState=running\nEnvironment=PRIVATE_DATA\n\nId=accel-ppp.service\nLoadState=not-found\nActiveState=inactive\nSubState=dead\n",
        }

    def command(self, key, args):
        self.calls.append((key, args))
        result = self.replies.get(key)
        self.observations[key] = "observed" if result is not None else "unavailable"
        return result

    def read(self, path, limit=preflight.LIMIT):
        self.reads.append(path)
        if path == "/etc/os-release":
            return 'ID=ubuntu\nVERSION_ID="24.04"\nVERSION_CODENAME=noble\nSECRET=PRIVATE_DATA\n'
        if path == "/proc/modules":
            return "wireguard 102400 0 - Live 0xPRIVATE_POINTER\n"
        if path.startswith("/boot/config-"):
            return "CONFIG_PPP=y\nCONFIG_TUN=m\n"
        if path.endswith("/modules.dep"):
            return "kernel/drivers/net/tun.ko.zst:\n"
        return None


class PreflightTests(unittest.TestCase):
    def test_inventory_never_claims_installation_or_exposes_unrequested_fields(self):
        fixture = Fixture()
        result = preflight.collect(options(pool=["10.20.0.0/24"], port=[("tcp", 8443)]), fixture)
        encoded = json.dumps(result)
        self.assertNotIn("PRIVATE", encoded)
        self.assertNotIn("198.51.100.22", encoded)
        self.assertFalse(result["configuration_modified"])
        self.assertFalse(result["installation_verified"])
        self.assertFalse(result["production_tunnels_verified"])
        self.assertEqual(result["packages"]["openvpn"]["version"], "2.6.9-1ubuntu4")
        self.assertFalse(result["packages"]["accel-ppp"]["installed"])
        self.assertIn("reviewed_pinned_accel_ppp_arm64_package_required", result["remaining_gates"])
        self.assertTrue(result["kernel_support"]["wireguard"]["loaded"])
        self.assertTrue(result["kernel_support"]["ppp_generic"]["built_in"])
        self.assertTrue(result["kernel_support"]["tun"]["module_file_observed"])
        self.assertEqual(result["services"][0]["ActiveState"], "active")
        self.assertEqual({args[0] for _, args in fixture.calls}, {"dpkg", "dpkg-query", "apt-cache", "ip", "ss", "systemctl", "nft"})
        self.assertEqual(result["firewall"]["tables"], [{"family": "inet", "name": "existing-firewall"}])
        self.assertFalse(result["firewall"]["rules_reviewed"])
        self.assertTrue(all(not set(args) & {"sudo", "install", "start", "restart", "stop", "add", "delete", "flush", "modprobe", "-p", "--all"} for key, args in fixture.calls if key != "services"))
        self.assertTrue(all("Environment" not in args and "ExecStart" not in args for _, args in fixture.calls))
        self.assertFalse(any("credential" in path or "private" in path for path in fixture.reads))

    def test_default_route_is_not_pool_collision_and_listener_failure_is_unknown(self):
        fixture = Fixture()
        result = preflight.network(fixture, ["10.30.0.0/24"], [("tcp", 8443), ("tcp", 9443)])
        self.assertEqual(result["requested_pool_overlaps"], [])
        self.assertEqual([r["state"] for r in result["requested_listener_checks"]], ["occupied", "no_current_listener"])
        self.assertFalse(result["requested_listener_checks"][1]["public_ingress_verified"])
        fixture.replies["listeners"] = None
        result = preflight.network(fixture, ["10.20.0.0/24"], [("tcp", 9443)])
        self.assertEqual(result["requested_listener_checks"][0]["state"], "unknown")
        self.assertFalse(result["listener_inventory_complete"])
        self.assertTrue(result["requested_pool_overlaps"])
        fixture.replies["routes"] = "not-json"
        fixture.replies["interfaces"] = "{}"
        result = preflight.network(fixture, ["10.20.0.0/24"], [])
        self.assertFalse(result["route_inventory_complete"])
        self.assertFalse(result["interface_inventory_complete"])

    def test_input_validation_rejects_injection_and_public_pools(self):
        for value in ("tcp:443;reboot", "udp:0", "tcp:65536", "https:443"):
            with self.assertRaises(argparse.ArgumentTypeError):
                preflight.parse_port(value)
        for value in ("192.0.2.0/24", "10.20.0.3/24", "10.0.0.1/32", "0.0.0.0/0", "100.64.0.0/24"):
            with self.assertRaises(argparse.ArgumentTypeError):
                preflight.parse_pool(value)
        self.assertEqual(preflight.parse_pool("172.20.2.0/24"), "172.20.2.0/24")
        for value in ("relative.pem", "/tmp/cert\nprivate"):
            with self.assertRaises(argparse.ArgumentTypeError):
                preflight.public_path(value)

    def test_certificate_is_only_examined_when_selected_and_never_emits_key_text(self):
        fixture = Fixture()
        self.assertEqual(preflight.collect(options(), fixture)["certificates"], [])
        self.assertFalse(any(args[0] == "openssl" for _, args in fixture.calls))
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / "public;certificate.pem")
            Path(path).write_text("PUBLIC_CERT_FIXTURE")
            key = "certificate_" + hashlib.sha256(path.encode()).hexdigest()[:12]
            fixture.replies[key] = "subject=CN=vpn.example.invalid\nissuer=CN=Fixture CA\nnotBefore=Jan  1 00:00:00 2026 GMT\nnotAfter=Jan  1 00:00:00 2030 GMT\nsha256 Fingerprint=" + ":".join(["AB"] * 32) + "\nX509v3 Subject Alternative Name:\n  DNS:vpn.example.invalid, IP Address:192.0.2.1\npassword=PRIVATE_DATA\n-----BEGIN PRIVATE KEY-----\nPRIVATE_DATA\n"
            result = preflight.certificate(fixture, path)
            self.assertTrue(result["parsed"])
            self.assertFalse(result["chain_and_hostname_verified"])
            self.assertNotIn("PRIVATE", json.dumps(result))
            self.assertEqual(fixture.calls[-1][1][3], path)
            self.assertEqual(result["public_identities"], ["vpn.example.invalid", "192.0.2.1"])

    def test_reviewed_package_needs_matching_checksum_architecture_and_package(self):
        fixture = Fixture()
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / "reviewed.deb")
            Path(path).write_bytes(b"isolated-package-fixture")
            digest = hashlib.sha256(Path(path).read_bytes()).hexdigest()
            self.assertFalse(preflight.reviewed_accel_package(fixture, path, "0" * 64, "arm64")["checksum_verified"])
            self.assertEqual(fixture.calls, [])
            fixture.replies["accel_package_metadata"] = "Package: accel-ppp\nVersion: 1.13.0-reviewed1\nArchitecture: arm64\n"
            self.assertTrue(preflight.reviewed_accel_package(fixture, path, digest, "arm64")["compatible"])
            self.assertFalse(preflight.reviewed_accel_package(fixture, path, digest, "amd64")["compatible"])
            fixture.replies["accel_package_metadata"] = "Package: unrelated\nVersion: 1\nArchitecture: arm64\n"
            self.assertFalse(preflight.reviewed_accel_package(fixture, path, digest, "arm64")["compatible"])

    def test_output_is_opt_in_new_file_only_and_refuses_symlinks(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(preflight, "collect", return_value={"read_only": True}):
            with redirect_stdout(io.StringIO()) as output:
                self.assertEqual(preflight.main([]), 0)
            self.assertTrue(json.loads(output.getvalue())["read_only"])
            self.assertEqual(list(Path(directory).iterdir()), [])
            target = Path(directory) / "report.json"
            self.assertEqual(preflight.main(["--output", str(target)]), 0)
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)
            original = target.read_bytes()
            link = Path(directory) / "alias.json"
            link.symlink_to(target)
            for filename in (target, link):
                with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                    preflight.main(["--output", str(filename)])
            self.assertEqual(target.read_bytes(), original)

    def test_runner_bounds_stdout_and_time_and_omits_stderr(self):
        probe = preflight.Probe()
        value = probe.command("stderr", [sys.executable, "-c", "import sys; print('public'); print('PRIVATE_DATA', file=sys.stderr)"])
        self.assertEqual(value, "public\n")
        self.assertIsNone(probe.command("large", [sys.executable, "-c", "print('x' * 300000)"]))
        self.assertEqual(probe.observations["large"], "output_limit")
        probe.deadline = time.monotonic() + 0.15
        started = time.monotonic()
        self.assertIsNone(probe.command("slow", [sys.executable, "-c", "import time; time.sleep(5)"]))
        self.assertLess(time.monotonic() - started, 2)
        self.assertEqual(probe.observations["slow"], "timeout")


if __name__ == "__main__":
    unittest.main()
