#!/usr/bin/env python3
"""Isolated adapter/state/renderer checks; never create a namespace or service.

Native I/O and root-owned filesystem authority are injected boundaries. These
tests do not claim Linux VPN handshakes or production readiness.
"""
import base64
import contextlib
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import time
import types
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
HOST = ROOT / "tools" / "router-tunnel-host"
for name in ("control", "firewall", "native", "installer"):
    spec = importlib.util.spec_from_file_location(name, HOST / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
native, installer = sys.modules["native"], sys.modules["installer"]
AdapterError = sys.modules["control"].AdapterError
PUBLIC = base64.b64encode(bytes(range(32))).decode()
CLIENT = base64.b64encode(bytes(range(1, 33))).decode()


def assignment(protocol="wireguard"):
    protocols = {
        "wireguard": {"endpoint": "vpn.example.invalid", "port": 51820, "serverPublicKey": PUBLIC, "interface": "jrtwg0", "serverPrivateKeyFile": "/root/server.key"},
        "l2tp": {"endpoint": "vpn.example.invalid", "port": 1701, "ipsecSecretSha256": hashlib.sha256(b"fixture ipsec secret").hexdigest(), "ipsecSecretFile": "/root/ipsec.key",
                 "accelDaemonFile": "/opt/reviewed/sbin/accel-pppd", "accelCmdFile": "/opt/reviewed/bin/accel-cmd", "accelDaemonSha256": "1" * 64, "accelCmdSha256": "2" * 64},
        "sstp": {"endpoint": "vpn.example.invalid", "port": 4443, "serverCertificateFile": "/root/server.crt", "serverKeyFile": "/root/server.key", "serverCaFile": "/root/server-ca.crt",
                 "accelDaemonFile": "/opt/reviewed/sbin/accel-pppd", "accelCmdFile": "/opt/reviewed/bin/accel-cmd", "accelDaemonSha256": "1" * 64, "accelCmdSha256": "2" * 64},
        "openvpn": {"endpoint": "vpn.example.invalid", "port": 1194, "serverCertificateFile": "/root/server.crt", "serverKeyFile": "/root/server.key", "serverCaFile": "/root/server-ca.crt",
                    "caCertificateFile": "/root/client-ca.crt", "clientCaSha256": "3" * 64, "openvpnTrustVerified": True, "clientCertificateCommonNames": {"7": "router-seven"}, "auth": "SHA256"},
    }
    return {"tenantId": "fixture-isp", "namespace": "jrt-fixture", "pool": {"cidr": "10.10.1.0/24", "gateway": "10.10.1.1"},
            "network": {"endpointMappingVerified": True, "hostAddress": "100.127.250.1/30", "namespaceAddress": "100.127.250.2/30",
                        "listenAddress": "192.0.2.10", "uplinkInterface": "eth0", "hostInterface": "jrt-host", "namespaceInterface": "jrt-uplink"},
            "protocols": protocols if protocol == "all" else {protocol: protocols[protocol]}}


def profile(protocol="wireguard"):
    value = {"tenantId": "fixture-isp", "routerId": 7, "profileId": "11111111-1111-4111-8111-111111111111", "generation": "22222222-2222-4222-8222-222222222222",
             "address": "10.10.1.2", "config": {"protocol": protocol}, "configurationDigest": "a" * 64, "routerOsVersion": "7.24.5"}
    if protocol == "wireguard":
        value["clientPublicKey"] = CLIENT
    else:
        value.update(username="fixture-router-seven", password="fixture password kept private", ipsecSecret="fixture ipsec secret")
        if protocol == "openvpn":
            value["config"]["clientCertificate"] = "router-client-certificate"
    return value


class LocalAdapter(native.NativeAdapter):
    """Root authority and device I/O are the only replaced production boundaries."""
    def __init__(self, root):
        super().__init__(str(root))
        self.directory = root / "jrt-fixture"
        self.peers = {}
        self.routes = {}
        self.handshakes = {}
        self.sessions = []
        self.commands = []
        self.fail_remove = False
        for path in (self.directory, self.directory / "profiles", self.directory / "sstp", self.directory / "l2tp", self.directory / "openvpn", self.directory / "openvpn" / "clients"):
            path.mkdir(mode=0o700, parents=True, exist_ok=True)

    def _ready(self, assignment, protocol, router_id):
        return self.directory

    def _lock(self, directory):
        return contextlib.nullcontext()

    def _accel(self, assignment, protocol, command):
        self.commands.append((protocol, command))
        if command[:2] == ["terminate", "username"]:
            self.sessions = [row for row in self.sessions if row["username"] != command[2]]
        return ""

    def _sessions(self, assignment, protocol):
        return self.sessions

    def _management(self, assignment, command):
        self.commands.append(("openvpn", command))
        if command.startswith("kill "):
            self.sessions = [row for row in self.sessions if row["username"] != command[5:]]
        return "SUCCESS"

    def _in_namespace(self, assignment, command, data=None):
        self.commands.append(command)
        if command[:2] == ["/usr/bin/wg", "show"]:
            if command[-1] == "allowed-ips":
                return "\n".join(key + "\t" + value for key, value in self.peers.items())
            if command[-1] == "latest-handshakes":
                return "\n".join(key + "\t" + str(value) for key, value in self.handshakes.items())
        if command[:2] == ["/usr/bin/wg", "set"]:
            key = command[4]
            if command[-1] == "remove":
                if not self.fail_remove:
                    self.peers.pop(key, None)
            else:
                self.peers[key] = command[-1]
            return ""
        if command[:3] == ["/usr/bin/ip", "route", "replace"]:
            self.routes[command[3]] = {"dev": command[-1], "prefsrc": command[5]}
            return ""
        if command[:3] == ["/usr/bin/ip", "route", "delete"]:
            self.routes.pop(command[3], None)
            return ""
        if command[:3] == ["/usr/bin/ip", "-j", "route"]:
            route = self.routes.get(command[-1])
            return json.dumps([route] if route else [])
        raise AssertionError("Unexpected native command: " + repr(command))


class AdapterCases(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.adapter = LocalAdapter(self.root)
        self.patches = [mock.patch.object(native, "tool", side_effect=lambda name: "/usr/bin/" + name),
                        mock.patch.object(native, "private_directory", side_effect=lambda path: self.assertEqual(path.stat().st_mode & 0o077, 0)),
                        mock.patch.object(native, "protected_file", side_effect=lambda path, **_: Path(path).read_bytes()),
                        mock.patch.object(native, "run", return_value="MD4(stdin)= 8846f7eaee8fb117ad06bdd830b7586c\n")]
        for patch in self.patches:
            patch.start()

    def tearDown(self):
        for patch in reversed(self.patches):
            patch.stop()
        self.temporary.cleanup()

    def error(self, code, call):
        with self.assertRaises(AdapterError) as caught:
            call()
        self.assertEqual(caught.exception.code, code)

    def test_node_health_reads_real_handler_and_aggregate_sessions_without_router_or_secret(self):
        a = assignment("all")
        self.adapter.handshakes = {CLIENT: int(time.time()) - 15, PUBLIC: 0}
        sessions = {"l2tp": [{"username": "PRIVATE_ACCOUNT", "protocol": "l2tp", "state": "active"},
                             {"username": "OTHER_PRIVATE_ACCOUNT", "protocol": "l2tp", "state": "finish"}],
                    "sstp": [], "openvpn": [{"username": "PRIVATE_OPENVPN_ACCOUNT"}]}
        with mock.patch.object(self.adapter, "_ready", wraps=self.adapter._ready) as readiness, mock.patch.object(self.adapter, "_sessions", side_effect=lambda _, protocol: sessions[protocol]):
            result = self.adapter.node_health(a)
        self.assertEqual([call.args[2] for call in readiness.call_args_list], [None] * 4)
        self.assertTrue(all(item["ready"] for item in result))
        self.assertEqual([item["sessions"]["active"] for item in result], [1, 1, 0, 1])
        self.assertEqual(result[0]["sessions"]["basis"], "recent-handshake-180s")
        self.assertEqual(result[1]["listeners"], [{"transport": "udp", "port": 1701}, {"transport": "udp", "port": 500}, {"transport": "udp", "port": 4500}])
        self.assertNotIn("PRIVATE", json.dumps(result))
        self.assertTrue(all(command[:2] == ["/usr/bin/wg", "show"] for command in self.adapter.commands))

    def test_node_health_never_turns_missing_native_evidence_into_ready_or_zero_sessions(self):
        with mock.patch.object(self.adapter, "_ready", side_effect=AdapterError("namespace_network_unverified")):
            result = self.adapter.node_health(assignment())
        self.assertFalse(result[0]["ready"])
        self.assertEqual(result[0]["code"], "namespace_network_unverified")
        self.assertEqual(result[0]["sessions"]["active"], None)
        self.assertEqual(self.adapter.commands, [])
        with mock.patch.object(self.adapter, "_in_namespace", return_value="private-key-looking-text\tnot-a-timestamp"):
            result = self.adapter.node_health(assignment())
        self.assertTrue(result[0]["ready"], "An independently verified handler remains ready when only its count is unavailable")
        self.assertFalse(result[0]["sessions"]["observed"])
        self.assertIsNone(result[0]["sessions"]["active"])

    def test_wireguard_actual_peer_route_and_handshake_are_distinct(self):
        a, p = assignment(), profile()
        self.assertEqual(self.adapter.observe(a, p).state, "absent")
        self.adapter.prepare(a, p)
        self.assertEqual(self.adapter.observe(a, p).state, "server_ready")
        self.adapter.handshakes[CLIENT] = int(time.time())
        self.assertEqual(self.adapter.observe(a, p).state, "connected")
        self.adapter.handshakes[CLIENT] = int(time.time()) - 181
        self.assertEqual(self.adapter.observe(a, p).state, "server_ready")
        self.assertEqual(self.adapter.observe(a, p).transports, ())
        self.adapter.routes.clear()
        self.error("profile_readback_mismatch", lambda: self.adapter.observe(a, p))

    def test_manifest_cannot_claim_a_nonexistent_wireguard_peer(self):
        a, p = assignment(), profile()
        self.adapter.prepare(a, p)
        self.adapter.peers.clear()
        self.error("profile_readback_mismatch", lambda: self.adapter.observe(a, p))

    def test_wireguard_route_requires_the_reserved_gateway_source(self):
        a, p = assignment(), profile()
        self.adapter.prepare(a, p)
        self.adapter.routes[p["address"] + "/32"]["prefsrc"] = "100.127.250.2"
        self.error("profile_readback_mismatch", lambda: self.adapter.observe(a, p))

    def test_foreign_generation_and_peer_takeover_stop_before_mutation(self):
        a, p = assignment(), profile()
        self.adapter.peers[CLIENT] = "10.10.1.90/32"
        self.error("profile_identity_conflict", lambda: self.adapter.prepare(a, p))
        self.assertFalse((self.adapter.directory / "profiles" / "7.json").exists())
        self.adapter.peers.clear()
        self.adapter.prepare(a, p)
        other = {**p, "generation": "33333333-3333-4333-8333-333333333333"}
        before = copy.deepcopy(self.adapter.peers)
        self.error("profile_identity_conflict", lambda: self.adapter.retire(a, other))
        self.assertEqual(self.adapter.peers, before)

    def test_retirement_requires_absent_native_peer_and_route(self):
        a, p = assignment(), profile()
        self.adapter.prepare(a, p)
        self.adapter.fail_remove = True
        self.error("profile_readback_mismatch", lambda: self.adapter.retire(a, p))
        self.adapter.fail_remove = False
        self.adapter.retire(a, p)
        self.assertEqual(self.adapter.observe(a, p).state, "absent")
        self.assertFalse(self.adapter.routes)
        self.adapter.retire(a, p)

    def test_crashed_retirement_allows_new_generation_only_after_old_native_absence(self):
        for protocol in ("wireguard", "sstp"):
            with self.subTest(protocol=protocol):
                a, p = assignment(protocol), profile(protocol)
                self.adapter.prepare(a, p)
                manifest = self.adapter.directory / "profiles" / "7.json"
                original_unlink = Path.unlink
                def interrupted_unlink(path, *args, **kwargs):
                    if path == manifest:
                        raise OSError("fixture crash after native removal")
                    return original_unlink(path, *args, **kwargs)
                with mock.patch.object(Path, "unlink", interrupted_unlink):
                    with self.assertRaises(OSError):
                        self.adapter.retire(a, p)
                self.assertEqual(self.adapter.observe(a, p).state, "absent")
                next_profile = {**p, "generation": "33333333-3333-4333-8333-333333333333", "configurationDigest": "b" * 64}
                if protocol == "sstp":
                    self.adapter.sessions = [{"username": p["username"], "address": p["address"], "protocol": "sstp", "state": "finish"}]
                    self.error("retirement_unconfirmed", lambda: self.adapter.prepare(a, next_profile))
                    self.adapter.sessions = []
                self.adapter.prepare(a, next_profile)
                self.assertEqual(self.adapter.observe(a, next_profile).state, "server_ready")
                self.adapter.retire(a, next_profile)
                self.assertEqual(self.adapter.observe(a, next_profile).state, "absent")

    def test_ppp_credentials_and_session_evidence(self):
        for protocol in ("sstp", "l2tp", "openvpn"):
            with self.subTest(protocol=protocol):
                a, p = assignment(protocol), profile(protocol)
                self.adapter.prepare(a, p)
                self.assertEqual(self.adapter.observe(a, p).state, "server_ready")
                self.adapter.sessions = [{"username": p["username"], "address": p["address"], "protocol": protocol, "state": "active"}]
                self.assertEqual(self.adapter.observe(a, p).state, "connected")
                persisted = b"".join(path.read_bytes() for path in self.adapter.directory.rglob("*") if path.is_file())
                self.assertNotIn(p["password"].encode(), persisted)
                self.assertNotIn(p["ipsecSecret"].encode(), persisted)
                self.adapter.retire(a, p)
                self.assertEqual(self.adapter.observe(a, p).state, "absent")

    def test_wrong_session_or_password_cannot_certify_profile(self):
        a, p = assignment("openvpn"), profile("openvpn")
        self.adapter.prepare(a, p)
        self.adapter.sessions = [{"username": p["username"], "address": "10.10.1.99"}]
        self.error("profile_readback_mismatch", lambda: self.adapter.observe(a, p))
        self.adapter.sessions = []
        self.error("profile_readback_mismatch", lambda: self.adapter.observe(a, {**p, "password": "wrong"}))

    def test_stale_chap_file_cannot_become_server_ready(self):
        a, p = assignment("sstp"), profile("sstp")
        self.adapter.prepare(a, p)
        (self.adapter.directory / "sstp" / "chap-secrets").write_text("old stale account\n")
        self.error("profile_readback_mismatch", lambda: self.adapter.observe(a, p))

    def test_consistently_wrong_nt_hash_still_cannot_prove_ppp_credentials(self):
        a, p = assignment("sstp"), profile("sstp")
        self.adapter.prepare(a, p)
        target = self.adapter.directory / "sstp"
        accounts = json.loads((target / "accounts.json").read_bytes())
        accounts[p["username"]]["ntHash"] = "F" * 32
        self.adapter._save_accounts(a, target, "sstp", accounts)
        self.error("profile_readback_mismatch", lambda: self.adapter.observe(a, p))

    def test_openvpn_password_and_certificate_common_name_are_both_required(self):
        a, p = assignment("openvpn"), profile("openvpn")
        self.adapter.prepare(a, p)
        credentials = self.root / "credentials"
        credentials.write_text(p["username"] + "\n" + p["password"] + "\n")
        accounts = self.adapter.directory / "openvpn" / "accounts.json"
        with mock.patch.dict(os.environ, {"common_name": "router-seven"}):
            self.assertEqual(native.openvpn_auth(str(accounts), str(credentials)), 0)
        with mock.patch.dict(os.environ, {"common_name": "another-router"}):
            self.assertEqual(native.openvpn_auth(str(accounts), str(credentials)), 1)
        credentials.write_text(p["username"] + "\nwrong\n")
        with mock.patch.dict(os.environ, {"common_name": "router-seven"}):
            self.assertEqual(native.openvpn_auth(str(accounts), str(credentials)), 1)

    def test_openvpn_routeros_cipher_branch_rejects_mismatch(self):
        a, p = assignment("openvpn"), profile("openvpn")
        p["routerOsVersion"] = "6.49.17"
        self.error("openvpn_version_incompatible", lambda: self.adapter.prepare(a, p))
        self.assertFalse((self.adapter.directory / "profiles" / "7.json").exists())

    def test_openvpn_password_tls_requires_explicit_policy_and_authentication(self):
        a, p = assignment("openvpn"), profile("openvpn")
        p["config"]["clientCertificate"] = ""
        self.error("openvpn_client_identity_required", lambda: self.adapter.prepare(a, p))
        a["protocols"]["openvpn"]["allowPasswordTls"] = True
        a["protocols"]["openvpn"].pop("clientCertificateCommonNames")
        self.adapter.prepare(a, p)
        self.assertEqual(self.adapter.observe(a, p).state, "server_ready")
        credentials = self.root / "password-credentials"
        credentials.write_text(p["username"] + "\n" + p["password"] + "\n")
        accounts = self.adapter.directory / "openvpn" / "accounts.json"
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(native.openvpn_auth(str(accounts), str(credentials)), 0)
            credentials.write_text(p["username"] + "\nwrong\n")
            self.assertEqual(native.openvpn_auth(str(accounts), str(credentials)), 1)
            credentials.write_text("\n\n")
            self.assertEqual(native.openvpn_auth(str(accounts), str(credentials)), 1)

    def test_selected_certificate_never_downgrades_with_password_policy_enabled(self):
        a, p = assignment("openvpn"), profile("openvpn")
        a["protocols"]["openvpn"]["allowPasswordTls"] = True
        self.adapter.prepare(a, p)
        accounts = self.adapter.directory / "openvpn" / "accounts.json"
        credentials = self.root / "mtls-credentials"
        credentials.write_text(p["username"] + "\n" + p["password"] + "\n")
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(native.openvpn_auth(str(accounts), str(credentials)), 1)
        with mock.patch.dict(os.environ, {"common_name": "router-seven"}, clear=True):
            self.assertEqual(native.openvpn_auth(str(accounts), str(credentials)), 0)
        a["protocols"]["openvpn"].pop("clientCertificateCommonNames")
        self.error("openvpn_client_identity_required", lambda: self.adapter.observe(a, p))

    def test_declared_openvpn_target_never_becomes_observed_version(self):
        a, p = assignment("openvpn"), profile("openvpn")
        p["routerOsVersion"] = None
        self.error("openvpn_version_incompatible", lambda: self.adapter.prepare(a, p))
        p["config"]["openvpnCompatibility"] = "routeros7"
        self.adapter.prepare(a, p)
        self.assertIsNone(p["routerOsVersion"])
        self.assertEqual(self.adapter.observe(a, p).state, "server_ready")

    def test_explicit_legacy_openvpn_profile_supports_observed_six_seven_or_unknown(self):
        for observed in ("6.49.17", "7.24.5", None):
            with self.subTest(observed=observed):
                a, p = assignment("openvpn"), profile("openvpn")
                a["protocols"]["openvpn"]["auth"] = "SHA1"
                p["routerOsVersion"] = observed
                p["config"]["openvpnCompatibility"] = "routeros6"
                before = copy.deepcopy(p)
                self.adapter.prepare(a, p)
                self.assertEqual(self.adapter.observe(a, p).state, "server_ready")
                self.assertEqual(p, before, "A compatibility profile is not an observed RouterOS version")
                account = self.adapter._accounts(self.adapter.directory / "openvpn")[p["username"]]
                self.assertTrue(account["certificateRequired"], "Explicit compatibility never weakens the selected client certificate")
                self.adapter.retire(a, p)

    def test_openvpn_modern_or_implicit_profile_never_downgrades(self):
        for observed, declared, auth in (("6.49.17", "routeros7", "SHA256"), ("7.24.5", "routeros7", "SHA1"),
                                          ("7.24.5", None, "SHA1"), (None, None, "SHA1"), ("7.24.5", "routeros6", "SHA256")):
            with self.subTest(observed=observed, declared=declared, auth=auth):
                a, p = assignment("openvpn"), profile("openvpn")
                a["protocols"]["openvpn"]["auth"] = auth
                p["routerOsVersion"] = observed
                if declared is not None:
                    p["config"]["openvpnCompatibility"] = declared
                self.error("openvpn_version_incompatible", lambda: self.adapter.prepare(a, p))
                self.assertFalse((self.adapter.directory / "profiles" / "7.json").exists())
                self.assertFalse(self.adapter._accounts(self.adapter.directory / "openvpn"))

    def test_l2tp_enrollment_reads_only_verified_existing_private_tenant_secret(self):
        a = assignment("l2tp")
        path = self.root / "ipsec-private"
        data = b"fixture ipsec secret\n"
        path.write_bytes(data)
        a["protocols"]["l2tp"]["ipsecSecretFile"] = str(path)
        with mock.patch.object(native, "atomic_write") as write, mock.patch.object(self.adapter, "_ready", wraps=self.adapter._ready) as ready:
            self.assertEqual(self.adapter.l2tp_enrollment(a, 7), "fixture ipsec secret")
            ready.assert_called_once_with(a, "l2tp", 7)
            write.assert_not_called()
        self.assertEqual(path.read_bytes(), data)
        self.assertFalse(list((self.adapter.directory / "profiles").iterdir()))
        self.assertNotIn("ipsecSecret", json.dumps(self.adapter.capability_metadata(a, 7, ["l2tp"])))
        for invalid in (b"different", b"x" * 257, b"\xff", b"fixture\nsecret"):
            path.write_bytes(invalid)
            self.error("ipsec_protection_unverified", lambda: self.adapter.l2tp_enrollment(a, 7))
        path.write_bytes(data)
        with mock.patch.object(self.adapter, "_ready", side_effect=AdapterError("protocol_service_unavailable")):
            self.error("protocol_service_unavailable", lambda: self.adapter.l2tp_enrollment(a, 7))


class PublicTrustCases(unittest.TestCase):
    """Real X.509/OpenSSL checks with only root-owned file authority injected."""
    def setUp(self):
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
        self.x509, self.hashes, self.serialization = x509, hashes, serialization
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Fixture public bootstrap CA")])
        now = native.dt.datetime.now(native.dt.timezone.utc)
        self.now = now
        self.ca_builder = (x509.CertificateBuilder().subject_name(self.ca_name).issuer_name(self.ca_name).public_key(self.key.public_key())
                           .serial_number(x509.random_serial_number()).not_valid_before(now - native.dt.timedelta(days=1)).not_valid_after(now + native.dt.timedelta(days=7)))
        self.ca = (self.ca_builder.add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
                   .add_extension(x509.KeyUsage(digital_signature=True, content_commitment=False, key_encipherment=False, data_encipherment=False,
                                               key_agreement=False, key_cert_sign=True, crl_sign=True, encipher_only=False, decipher_only=False), critical=True)
                   .sign(self.key, hashes.SHA256()))
        self.leaf_key = ec.generate_private_key(ec.SECP256R1())
        self.leaf = (x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "erp.example.invalid")]))
                     .issuer_name(self.ca_name).public_key(self.leaf_key.public_key()).serial_number(x509.random_serial_number())
                     .not_valid_before(now - native.dt.timedelta(hours=1)).not_valid_after(now + native.dt.timedelta(days=1))
                     .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
                     .add_extension(x509.SubjectAlternativeName([x509.DNSName("erp.example.invalid")]), critical=False)
                     .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False).sign(self.key, hashes.SHA256()))
        self.ca_path, self.chain_path, self.key_path = self.root / "ca.pem", self.root / "chain.pem", self.root / "private.pem"
        self.ca_path.write_bytes(self.ca.public_bytes(serialization.Encoding.PEM))
        self.chain_path.write_bytes(self.leaf.public_bytes(serialization.Encoding.PEM))
        self.key_path.write_bytes(self.leaf_key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        self.a = assignment("openvpn")
        self.a["installerTrust"] = {"origin": "https://erp.example.invalid", "certificateFile": str(self.chain_path), "caFiles": [str(self.ca_path)]}
        openssl = native.shutil.which("openssl", path="/usr/sbin:/usr/bin:/sbin:/bin")
        self.assertIsNotNone(openssl, "OpenSSL is required for the real offline chain-verification tests")
        def executable(name):
            self.assertEqual(name, "openssl")
            return openssl
        def read(path, secret=False, limit=native.MAX_FILE):
            data = Path(path).read_bytes()
            if len(data) > limit:
                raise AdapterError("namespace_identity_mismatch")
            return data
        self.enterContext(mock.patch.object(native, "protected_file", side_effect=read))
        self.enterContext(mock.patch.object(native, "tool", side_effect=executable))

    def enrolled_fixture(self, checked_at=None):
        chain, ca, receipt_path = self.root / "erp-chain.pem", self.root / "erp-ca.pem", self.root / "receipt.json"
        chain.write_bytes(self.chain_path.read_bytes())
        ca.write_bytes(self.ca_path.read_bytes())
        receipt = {"schemaVersion": 1, "kind": "router-tunnel-public-trust", "state": "complete", "origin": self.a["installerTrust"]["origin"],
                   "checkedAt": (checked_at or self.now).isoformat(timespec="seconds").replace("+00:00", "Z"),
                   "files": {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in (chain, ca)}}
        receipt_path.write_bytes(native.canonical(receipt))
        enrolled = copy.deepcopy(self.a)
        enrolled["installerTrust"].update(certificateFile=str(chain), caFiles=[str(ca)], receiptFile=str(receipt_path))
        return enrolled, receipt, receipt_path

    def clock_at(self, moment):
        real_datetime = native.dt.datetime

        class Clock(real_datetime):
            @classmethod
            def now(cls, tz=None):
                return moment.astimezone(tz) if tz is not None else moment.replace(tzinfo=None)

        return mock.patch.object(native.dt, "datetime", Clock)

    def test_public_bootstrap_chain_is_verified_and_only_ca_pem_and_der_digest_escape(self):
        with mock.patch.object(native, "run", wraps=native.run) as command:
            result = native.installer_trust_material(self.a)
        self.assertEqual(result, {"origin": "https://erp.example.invalid", "certificates": [
            {"pem": self.ca_path.read_text(), "sha256": self.ca.fingerprint(self.hashes.SHA256()).hex()}]})
        self.assertNotEqual(result["certificates"][0]["sha256"], hashlib.sha256(self.ca_path.read_bytes()).hexdigest())
        self.assertNotIn(str(self.root), json.dumps(result))
        self.assertNotIn("PRIVATE KEY", json.dumps(result))
        argv = command.call_args.args[0]
        for flag in ("-no-CAfile", "-no-CApath", "-no-CAstore", "-trusted", "-verify_hostname"):
            self.assertIn(flag, argv)
        self.assertNotIn(str(self.key_path), argv)
        self.assertNotIn("-attime", argv, "Manual three-field enrollment retains current-time chain verification")

    def test_receipted_snapshot_survives_leaf_expiry_but_manual_trust_does_not(self):
        enrolled, receipt, _ = self.enrolled_fixture()
        with self.clock_at(self.now + native.dt.timedelta(days=2)), mock.patch.object(native, "run", wraps=native.run) as command:
            result = native.installer_trust_material(enrolled)
            with self.assertRaises(AdapterError) as caught:
                native.installer_trust_material(self.a)
        self.assertEqual(caught.exception.code, "bootstrap_trust_unverified")
        self.assertEqual(result["origin"], receipt["origin"])
        self.assertEqual(result["certificates"][0]["sha256"], self.ca.fingerprint(self.hashes.SHA256()).hex())
        command.assert_called_once()
        argv = command.call_args.args[0]
        self.assertEqual(argv[argv.index("-attime") + 1], str(int(self.now.timestamp())))
        self.assertNotIn("-no_check_time", argv)
        self.assertNotIn("receiptFile", json.dumps(result))
        self.assertNotIn(str(self.root), json.dumps(result))

    def test_expired_current_ca_is_never_exported_using_historical_receipt(self):
        enrolled, _, _ = self.enrolled_fixture()
        with self.clock_at(self.now + native.dt.timedelta(days=8)), mock.patch.object(native, "run") as command:
            with self.assertRaises(AdapterError) as caught:
                native.installer_trust_material(enrolled)
        self.assertEqual(caught.exception.code, "bootstrap_trust_unverified")
        command.assert_not_called()

    def test_real_openssl_accepts_expired_leaf_and_intermediate_only_at_verified_enrollment(self):
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
        key = ec.generate_private_key(ec.SECP256R1())
        name = self.x509.Name([self.x509.NameAttribute(NameOID.COMMON_NAME, "Fixture rotating intermediate")])
        intermediate = (self.x509.CertificateBuilder().subject_name(name).issuer_name(self.ca_name).public_key(key.public_key())
                        .serial_number(self.x509.random_serial_number()).not_valid_before(self.now - native.dt.timedelta(hours=2))
                        .not_valid_after(self.now - native.dt.timedelta(minutes=5))
                        .add_extension(self.x509.BasicConstraints(ca=True, path_length=0), critical=True).sign(self.key, self.hashes.SHA256()))
        leaf = (self.x509.CertificateBuilder().subject_name(self.leaf.subject).issuer_name(name).public_key(self.leaf_key.public_key())
                .serial_number(self.x509.random_serial_number()).not_valid_before(self.now - native.dt.timedelta(hours=1))
                .not_valid_after(self.now - native.dt.timedelta(minutes=10))
                .add_extension(self.x509.BasicConstraints(ca=False, path_length=None), critical=True)
                .add_extension(self.x509.SubjectAlternativeName([self.x509.DNSName("erp.example.invalid")]), critical=False)
                .add_extension(self.x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False).sign(key, self.hashes.SHA256()))
        self.chain_path.write_bytes(leaf.public_bytes(self.serialization.Encoding.PEM) + intermediate.public_bytes(self.serialization.Encoding.PEM))
        enrolled, _, _ = self.enrolled_fixture(self.now - native.dt.timedelta(minutes=30))
        with mock.patch.object(native, "run", wraps=native.run) as command:
            result = native.installer_trust_material(enrolled)
        self.assertEqual(result["certificates"][0]["sha256"], self.ca.fingerprint(self.hashes.SHA256()).hex())
        argv = command.call_args.args[0]
        position = argv.index("-attime")
        current_time_argv = argv[:position] + argv[position + 2:]
        with self.assertRaises(AdapterError):
            native.run(current_time_argv)

    def test_receipt_time_must_be_past_and_within_leaf_validity(self):
        for moment in (self.now + native.dt.timedelta(seconds=60), self.now - native.dt.timedelta(hours=2)):
            enrolled, _, _ = self.enrolled_fixture(moment)
            with self.subTest(time=moment), mock.patch.object(native, "run") as command:
                with self.assertRaises(AdapterError) as caught:
                    native.installer_trust_material(enrolled)
                self.assertEqual(caught.exception.code, "bootstrap_trust_unverified")
                command.assert_not_called()

    def test_receipt_cannot_fall_back_on_missing_invalid_or_changed_evidence(self):
        enrolled, receipt, receipt_path = self.enrolled_fixture()
        variants = []
        for key, value in (("state", "incomplete"), ("kind", "another-proof"), ("schemaVersion", True),
                           ("origin", "https://other.example.invalid"), ("checkedAt", "2026-01-01T00:00:00+00:00"),
                           ("checkedAt", "2026-99-99T00:00:00Z"), ("files", {**receipt["files"], "unreviewed": "0" * 64})):
            variants.append(native.canonical({**receipt, key: value}))
        for name in receipt["files"]:
            variants.append(native.canonical({**receipt, "files": {**receipt["files"], name: "0" * 64}}))
        variants += [b"{}", b"[]", b"not-json", native.canonical({**receipt, "extra": True}),
                     native.canonical(receipt)[:-1] + b',"state":"complete"}',
                     native.canonical({**receipt, "checkedAt": float("nan")})]
        for raw in variants:
            receipt_path.write_bytes(raw)
            with self.subTest(receipt=raw[:50]), mock.patch.object(native, "run") as command:
                with self.assertRaises(AdapterError) as caught:
                    native.installer_trust_material(enrolled)
                self.assertEqual(caught.exception.code, "bootstrap_trust_unverified")
                command.assert_not_called()
        receipt_path.unlink()
        with self.assertRaises(AdapterError) as caught:
            native.installer_trust_material(enrolled)
        self.assertEqual(caught.exception.code, "bootstrap_trust_unverified")

    def test_receipt_binds_actual_chain_ca_bytes_and_snapshot_paths(self):
        for field in ("certificateFile", "caFiles"):
            enrolled, _, _ = self.enrolled_fixture()
            filename = enrolled["installerTrust"][field]
            path = Path(filename[0] if isinstance(filename, list) else filename)
            # Even a harmless PEM whitespace edit must match the enrolled bytes.
            path.write_bytes(path.read_bytes() + b"\n")
            with self.subTest(field=field), mock.patch.object(native, "run") as command:
                with self.assertRaises(AdapterError) as caught:
                    native.installer_trust_material(enrolled)
                self.assertEqual(caught.exception.code, "bootstrap_trust_unverified")
                command.assert_not_called()
        for field, path in (("certificateFile", str(self.chain_path)), ("caFiles", [str(self.ca_path)])):
            enrolled, _, _ = self.enrolled_fixture()
            enrolled["installerTrust"][field] = path
            with self.subTest(field=field), self.assertRaises(AdapterError):
                native.installer_trust_material(enrolled)

    def test_historical_receipt_does_not_replace_signature_or_hostname_verification(self):
        from cryptography.hazmat.primitives.asymmetric import ec
        for wrong_name in (False, True):
            enrolled, receipt, receipt_path = self.enrolled_fixture()
            if wrong_name:
                enrolled["installerTrust"]["origin"] = "https://other.example.invalid"
                receipt["origin"] = enrolled["installerTrust"]["origin"]
            else:
                # Matching subject and a refreshed receipt hash cannot turn a
                # different signing key into proof for the enrolled leaf.
                other_key = ec.generate_private_key(ec.SECP256R1())
                ca = (self.x509.CertificateBuilder().subject_name(self.ca_name).issuer_name(self.ca_name).public_key(other_key.public_key())
                      .serial_number(self.x509.random_serial_number()).not_valid_before(self.now - native.dt.timedelta(days=1))
                      .not_valid_after(self.now + native.dt.timedelta(days=7))
                      .add_extension(self.x509.BasicConstraints(ca=True, path_length=None), critical=True).sign(other_key, self.hashes.SHA256()))
                ca_path = Path(enrolled["installerTrust"]["caFiles"][0])
                ca_path.write_bytes(ca.public_bytes(self.serialization.Encoding.PEM))
                receipt["files"][ca_path.name] = hashlib.sha256(ca_path.read_bytes()).hexdigest()
            receipt_path.write_bytes(native.canonical(receipt))
            with self.subTest(wrong_name=wrong_name), self.assertRaises(AdapterError) as caught:
                native.installer_trust_material(enrolled)
            self.assertEqual(caught.exception.code, "bootstrap_trust_unverified")

    def test_wrong_origin_or_untrusted_signer_cannot_become_bootstrap_evidence(self):
        bad = copy.deepcopy(self.a)
        bad["installerTrust"]["origin"] = "https://wrong.example.invalid"
        with self.assertRaises(AdapterError) as caught:
            native.installer_trust_material(bad)
        self.assertEqual(caught.exception.code, "bootstrap_trust_unverified")
        from cryptography.hazmat.primitives.asymmetric import ec
        other_key = ec.generate_private_key(ec.SECP256R1())
        now = native.dt.datetime.now(native.dt.timezone.utc)
        other = (self.x509.CertificateBuilder().subject_name(self.ca_name).issuer_name(self.ca_name).public_key(other_key.public_key())
                 .serial_number(self.x509.random_serial_number()).not_valid_before(now - native.dt.timedelta(days=1)).not_valid_after(now + native.dt.timedelta(days=1))
                 .add_extension(self.x509.BasicConstraints(ca=True, path_length=None), critical=True).sign(other_key, self.hashes.SHA256()))
        self.ca_path.write_bytes(other.public_bytes(self.serialization.Encoding.PEM))
        with self.assertRaises(AdapterError) as caught:
            native.installer_trust_material(self.a)
        self.assertEqual(caught.exception.code, "bootstrap_trust_unverified")

    def test_public_ca_export_rejects_leaf_private_key_expired_and_bad_key_usage_material(self):
        invalid_usage = self.ca_builder.add_extension(self.x509.BasicConstraints(ca=True, path_length=None), critical=True).add_extension(
            self.x509.KeyUsage(digital_signature=True, content_commitment=False, key_encipherment=False, data_encipherment=False,
                              key_agreement=False, key_cert_sign=False, crl_sign=False, encipher_only=False, decipher_only=False), critical=True).sign(self.key, self.hashes.SHA256())
        for data in (self.chain_path.read_bytes(), self.ca_path.read_bytes() + self.key_path.read_bytes(), invalid_usage.public_bytes(self.serialization.Encoding.PEM),
                     self.ca_path.read_bytes() * 3, b"x" * 8193):
            with self.subTest(size=len(data)), self.assertRaises(AdapterError) as caught:
                native.public_ca_certificates(data)
            self.assertEqual(caught.exception.code, "bootstrap_trust_unverified")
        with mock.patch.object(native, "_current_certificate", return_value=False):
            with self.assertRaises(AdapterError):
                native.public_ca_certificates(self.ca_path.read_bytes())

    def test_installer_trust_requires_normalized_enrolled_https_origin_and_public_files(self):
        self.assertIsNone(native.installer_trust_material({}))
        for origin in ("http://erp.example.invalid", "https://user@erp.example.invalid", "https://erp.example.invalid/path", "https://erp.example.invalid/", "https://erp.example.invalid:443"):
            bad = copy.deepcopy(self.a)
            bad["installerTrust"]["origin"] = origin
            with self.subTest(origin=origin), self.assertRaises(AdapterError), mock.patch.object(native, "run") as command:
                native.installer_trust_material(bad)
            command.assert_not_called()
        bad = copy.deepcopy(self.a)
        bad["installerTrust"]["certificateFile"] = str(self.key_path)
        with self.assertRaises(AdapterError):
            native.installer_trust_material(bad)

    def test_capability_metadata_exposes_only_actual_available_listener_profile_and_public_ca(self):
        settings = self.a["protocols"]["openvpn"]
        settings.update(auth="SHA1", allowPasswordTls=True, serverCaFile=str(self.ca_path))
        before = copy.deepcopy(self.a)
        adapter = native.NativeAdapter(str(self.root))
        result = adapter.capability_metadata(self.a, 7, ["openvpn"])
        self.assertEqual(len(result["listeners"]), 1)
        listener = result["listeners"][0]
        self.assertEqual({key: listener[key] for key in ("protocol", "endpoint", "port", "auth", "openvpnCompatibility", "allowPasswordTls")},
                         {"protocol": "openvpn", "endpoint": settings["endpoint"], "port": settings["port"], "auth": "SHA1", "openvpnCompatibility": "routeros6", "allowPasswordTls": True})
        self.assertEqual(listener["serverTrust"]["certificates"][0]["sha256"], self.ca.fingerprint(self.hashes.SHA256()).hex())
        self.assertEqual(adapter.capability_metadata(self.a, 7, [])["listeners"], [])
        self.assertEqual(self.a, before)
        for private in ("clientCertificateCommonNames", "serverPrivateKeyFile", "caFiles", str(self.root)):
            self.assertNotIn(private, json.dumps(result))


class FirewallIntegrationCases(unittest.TestCase):
    """Reuse the filter suite's isolated model to check actual installer wiring."""
    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("native_firewall_fixtures", ROOT / "scripts/test-router-tunnel-host-firewall.py")
        cls.fixtures = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.fixtures)
        cls.fixtures.fw = sys.modules["firewall"]

    def setUp(self):
        self.fw = sys.modules["firewall"]
        self.system, self.store = self.fixtures.MemorySystem(), self.fixtures.MemoryStore()
        self.manager = self.fw.FirewallManager(self.system, self.store)
        self.config = installer.bind_firewall_configuration({
            "hostId": "fixture-host", "listenAddress": "0.0.0.0", "listenPort": 8443, "localHttp": False,
            "firewall": {"autoProbeOnBoot": True}, "assignments": {"fixture-isp": assignment()},
            "nativeStateDirectory": "/var/lib/fixture-native", "stateDirectory": "/var/lib/fixture-control",
            "bundleSha256": {name: hashlib.sha256((HOST / name).read_bytes()).hexdigest() for name in installer.RUNTIME_FILES}})
        self.scope = installer.firewall_scope(self.config)
        self.enterContext(mock.patch.object(installer, "FirewallManager", return_value=self.manager))
        self.enterContext(mock.patch.object(native, "FirewallManager", return_value=self.manager))
        self.enterContext(mock.patch.object(installer, "protected_file", side_effect=lambda path, **_: Path(path).read_bytes()))
        self.enterContext(mock.patch.object(native, "protected_file", side_effect=lambda path, **_: Path(path).read_bytes()))

    def installed(self):
        self.manager.probe(execute=True)
        plan = self.manager.plan(self.scope)
        self.manager.apply(plan)
        return plan

    def reboot(self):
        self.system = self.fixtures.MemorySystem()
        self.system.boot = "22222222-2222-4222-8222-222222222222"
        self.manager.system = self.system

    def test_initial_firewall_plan_is_read_only_and_apply_gate_requires_current_probe(self):
        value = installer.firewall_installation_plan(self.config)
        self.assertEqual(value["scopeDigest"], self.scope.digest)
        self.assertFalse(value["probeCurrent"])
        self.assertEqual(self.store.events, [])
        self.assertEqual(self.system.restores, [])
        with self.assertRaises(self.fw.FirewallError) as caught:
            installer.firewall_installation_plan(self.config, live=True)
        self.assertEqual(caught.exception.code, "firewall_probe_required")
        self.manager.probe(execute=True)
        self.assertTrue(installer.firewall_installation_plan(self.config, live=True)["probeCurrent"])
        self.assertFalse(self.system.restores, "The semantic probe runs only inside the fixture child namespace")

    def test_scope_and_module_stamps_cannot_be_rebound_by_a_changed_configuration(self):
        self.assertEqual(installer.installed_firewall_scope(self.config).digest, self.scope.digest)
        changed = copy.deepcopy(self.config)
        changed["assignments"]["fixture-isp"]["protocols"]["wireguard"]["port"] += 1
        with self.assertRaises(self.fw.FirewallError):
            installer.bind_firewall_configuration(changed)
        with self.assertRaises(self.fw.FirewallError):
            installer.installed_firewall_scope(changed)
        changed = copy.deepcopy(self.config)
        changed["assignments"]["fixture-isp"]["firewallProgramSha256"] = "f" * 64
        with self.assertRaises(self.fw.FirewallError):
            installer.installed_firewall_scope(changed)

    def test_native_readiness_requires_current_owned_host_filter_receipt(self):
        a = self.config["assignments"]["fixture-isp"]
        with self.assertRaises(AdapterError) as caught:
            native.verify_host_firewall(a)
        self.assertEqual(caught.exception.code, "namespace_network_unverified")
        plan = self.installed()
        self.assertEqual(native.verify_host_firewall(a).plan.owner, plan.owner)
        self.system.add_rule("INPUT", ("-p", "tcp", "--dport", "12345", "-j", "DROP"), index=0)
        adapter = native.NativeAdapter("/var/lib/fixture-native")
        with mock.patch.object(adapter, "_directory", return_value=Path("/fixture")), mock.patch.object(adapter, "_in_namespace") as command:
            with self.assertRaises(AdapterError) as caught:
                adapter._ready(a, "wireguard", 7)
            self.assertEqual(caught.exception.code, "namespace_network_unverified")
            command.assert_not_called()

    def test_same_boot_service_start_only_verifies_existing_rules(self):
        plan = self.installed()
        before = (len(self.system.restores), self.system.probes, len(self.store.events))
        self.assertEqual(installer.boot_firewall(self.config).plan.owner, plan.owner)
        self.assertEqual((len(self.system.restores), self.system.probes, len(self.store.events)), before)

    def test_approved_reboot_reprobes_and_reapplies_only_after_unchanged_baseline(self):
        old = self.installed()
        self.reboot()
        current = installer.boot_firewall(self.config)
        self.assertEqual(self.system.probes, 1)
        self.assertEqual(len(self.system.restores), 1)
        self.assertEqual(current.plan.scope.digest, old.scope.digest)
        self.assertNotEqual(current.plan.boot_id, old.boot_id)
        self.assertEqual(self.store.read("state")["previousReceipt"]["plan"]["owner"], old.owner)

    def test_reboot_without_opt_in_or_with_baseline_drift_never_changes_host_filter(self):
        self.installed()
        self.reboot()
        config = copy.deepcopy(self.config)
        config["firewall"]["autoProbeOnBoot"] = False
        with self.assertRaises(self.fw.FirewallError) as caught:
            installer.boot_firewall(config)
        self.assertEqual(caught.exception.code, "firewall_probe_explicit_opt_in_required")
        self.assertEqual((self.system.probes, self.system.restores), (0, []))
        self.system.add_rule("INPUT", ("-p", "tcp", "--dport", "12345", "-j", "DROP"), index=0)
        with self.assertRaises(self.fw.FirewallError):
            installer.boot_firewall(self.config)
        self.assertEqual((self.system.probes, self.system.restores), (0, []))

    def test_uncertain_partial_rules_are_observed_without_retry_or_probe(self):
        plan = self.installed()
        self.store.values["state"]["phase"] = "unknown"
        chain = next(name for name in self.system.rules if name.startswith("JRT"))
        self.system.rules[chain].pop()
        before = (self.system.probes, len(self.system.restores))
        with self.assertRaises(self.fw.FirewallError):
            installer.boot_firewall(self.config)
        self.assertEqual((self.system.probes, len(self.system.restores)), before)

    def test_rollback_removes_only_the_owner_issued_by_this_install(self):
        baseline = self.system.snapshot().view()
        plan = self.installed()
        other = self.fw.FirewallPlan.from_dict({**plan.to_dict(), "owner": "f" * 32})
        before = len(self.system.restores)
        with self.assertRaises(self.fw.FirewallError):
            installer.rollback_firewall(other)
        self.assertEqual(len(self.system.restores), before)
        installer.rollback_firewall(plan)
        self.assertEqual(self.system.snapshot().view(), baseline)
        self.assertTrue(self.manager.reconcile(self.scope.digest).absent)

    def test_installer_applies_barrier_before_any_owned_service_activation(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            install, runtime, units = root / "installed", root / "runtime", root / "units"
            units.mkdir()
            config = {**self.config, "nativeStateDirectory": str(root / "native"), "stateDirectory": str(root / "control")}
            self.manager.probe(execute=True)
            activated = []
            def directory(path, created):
                if not path.exists():
                    path.mkdir(mode=0o700, parents=True)
                    created.append(path)
            def command(argv, **options):
                self.manager.verify(self.scope.digest)
                if argv[1:3] == ["enable", "--now"]:
                    activated.append(argv[3])
                return ""
            with mock.patch.object(installer, "INSTALL_ROOT", install), mock.patch.object(installer, "RUNTIME_ROOT", runtime), \
                 mock.patch.object(installer, "UNIT_ROOT", units), mock.patch.object(installer, "create_directory", side_effect=directory), \
                 mock.patch.object(installer, "atomic_write", side_effect=lambda path, data: path.write_bytes(data)), \
                 mock.patch.object(installer, "assert_unit_absent"), mock.patch.object(installer, "tool", side_effect=lambda name: "/usr/bin/" + name), \
                 mock.patch.object(installer, "run", side_effect=command), mock.patch.object(native.NativeAdapter, "_ready", return_value=root / "native"), \
                 mock.patch.object(installer, "write_unit", wraps=installer.write_unit):
                result = installer._apply(config, root / "source.json", [], [], [], [])
            self.assertTrue(result["installed"])
            self.assertEqual(activated[0], installer.FIREWALL_UNIT)
            self.assertEqual(activated[-1], installer.CONTROLLER_UNIT)
            for unit in (installer.CONTROLLER_UNIT, "jupiter-router-tunnel-jrt-fixture-network.service"):
                self.assertIn("Requires=" + installer.FIREWALL_UNIT, (units / unit).read_text())
            barrier = (units / installer.FIREWALL_UNIT).read_text()
            self.assertIn("After=network-online.target " + " ".join(installer.FIREWALL_LOADER_UNITS), barrier)
            self.assertNotIn("Wants=docker", barrier)
            self.assertNotIn("Requires=docker", barrier)
            self.assertNotIn("ExecStop=", barrier)

    def test_missing_probe_rejects_actual_installer_before_any_resource_creation(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            config = {**self.config, "nativeStateDirectory": str(root / "native"), "stateDirectory": str(root / "control")}
            with mock.patch.object(installer, "INSTALL_ROOT", root / "installed"), mock.patch.object(installer, "RUNTIME_ROOT", root / "runtime"), \
                 mock.patch.object(installer, "UNIT_ROOT", root / "units"), mock.patch.object(installer, "assert_unit_absent"), \
                 mock.patch.object(installer, "create_directory") as create, mock.patch.object(installer, "atomic_write") as write, \
                 mock.patch.object(installer, "run") as command:
                with self.assertRaises(self.fw.FirewallError) as caught:
                    installer._apply(config, root / "source.json", [], [], [], [])
                self.assertEqual(caught.exception.code, "firewall_probe_required")
                create.assert_not_called()
                write.assert_not_called()
                command.assert_not_called()
            self.assertEqual(self.store.events, [])
            self.assertEqual(self.system.restores, [])

    def test_uncertain_barrier_rollback_preserves_owned_installation_evidence(self):
        plan = self.installed()
        self.store.values["state"]["phase"] = "unknown"
        chain = next(name for name in self.system.rules if name.startswith("JRT"))
        self.system.rules[chain].pop()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            directory = root / "installed"
            directory.mkdir()
            evidence = directory / "owned-config.json"
            evidence.write_text("private recovery evidence")
            config = {**self.config, "nativeStateDirectory": str(root / "native"), "stateDirectory": str(root / "control")}
            def failed(_, __, directories, units, started, barriers):
                directories.append(directory)
                barriers.append(plan)
                raise AdapterError("native_command_failed")
            with mock.patch.object(installer, "_apply", side_effect=failed), mock.patch.object(installer.shutil, "rmtree") as remove:
                with self.assertRaises(AdapterError):
                    installer.apply_locked(config, root / "source.json")
                remove.assert_not_called()
            self.assertEqual(evidence.read_text(), "private recovery evidence")


class StandardToolCases(unittest.TestCase):
    """Model Ubuntu usrmerge/alternatives without invoking host commands."""
    def setUp(self):
        self.aliases = {
            "/bin": "usr/bin", "/sbin": "usr/sbin",
            "/usr/sbin/modprobe": "../bin/kmod", "/usr/sbin/modinfo": "../bin/kmod",
            "/usr/sbin/iptables-save": "/etc/alternatives/iptables-save",
            "/usr/sbin/ip6tables-save": "/etc/alternatives/ip6tables-save",
            "/etc/alternatives/iptables-save": "/usr/sbin/iptables-nft-save",
            "/etc/alternatives/ip6tables-save": "/usr/sbin/ip6tables-nft-save",
            "/usr/sbin/iptables-nft-save": "xtables-nft-multi",
            "/usr/sbin/ip6tables-nft-save": "xtables-nft-multi",
        }
        self.found = {name: "/usr/sbin/" + name for name in ("modprobe", "modinfo", "iptables-save", "ip6tables-save", "ip", "nft", "sysctl")}
        self.found.update({name: "/usr/bin/" + name for name in ("ss", "getent", "systemctl")})
        directories = ("/", "/usr", "/usr/bin", "/usr/sbin", "/etc", "/etc/alternatives")
        executables = ("/usr/bin/kmod", "/usr/sbin/xtables-nft-multi", "/usr/sbin/ip", "/usr/sbin/nft", "/usr/sbin/sysctl", "/usr/bin/ss", "/usr/bin/getent", "/usr/bin/systemctl")
        self.metadata = {path: (0, stat.S_IFDIR | 0o755) for path in directories}
        self.metadata.update({path: (0, stat.S_IFREG | 0o755) for path in executables})
        self.metadata.update({path: (0, stat.S_IFLNK | 0o777) for path in self.aliases})

        def metadata(path):
            if str(path) not in self.metadata:
                raise FileNotFoundError(str(path))
            owner, mode = self.metadata[str(path)]
            return types.SimpleNamespace(st_uid=owner, st_mode=mode)

        self.which = self.enterContext(mock.patch.object(native.shutil, "which", side_effect=lambda name, path: self.found.get(name)))
        self.enterContext(mock.patch.object(Path, "lstat", autospec=True, side_effect=metadata))
        self.readlink = self.enterContext(mock.patch.object(native.os, "readlink", side_effect=lambda path: self.aliases[str(path)]))

    def test_multicall_aliases_preserve_requested_command_and_usrmerge_path(self):
        for name in ("modprobe", "modinfo", "iptables-save", "ip6tables-save"):
            with self.subTest(name=name):
                self.assertEqual(native.tool(name), self.found[name])
        self.found["ip"] = "/sbin/ip"
        self.assertEqual(native.tool("ip"), "/sbin/ip")
        self.assertTrue(all(call.kwargs["path"] == "/usr/sbin:/usr/bin:/sbin:/bin" for call in self.which.call_args_list))

    def test_every_alias_ancestor_and_final_executable_must_remain_root_controlled(self):
        cases = (
            ("/usr/sbin/iptables-save", (1000, stat.S_IFLNK | 0o777)),
            ("/etc/alternatives/iptables-save", (1000, stat.S_IFLNK | 0o777)),
            ("/etc/alternatives", (0, stat.S_IFDIR | 0o775)),
            ("/etc", (1000, stat.S_IFDIR | 0o755)),
            ("/usr/sbin/xtables-nft-multi", (0, stat.S_IFREG | 0o775)),
            ("/usr/sbin/xtables-nft-multi", (1000, stat.S_IFREG | 0o755)),
            ("/usr/sbin/xtables-nft-multi", (0, stat.S_IFREG | 0o644)),
            ("/usr/sbin/xtables-nft-multi", (0, stat.S_IFDIR | 0o755)),
        )
        for path, changed in cases:
            with self.subTest(path=path, changed=changed), mock.patch.dict(self.metadata, {path: changed}):
                with self.assertRaises(AdapterError) as caught:
                    native.tool("iptables-save")
                self.assertEqual(caught.exception.code, "native_dependency_missing")

    def test_alias_cycles_missing_targets_and_unlisted_commands_fail_closed(self):
        with mock.patch.dict(self.aliases, {"/usr/sbin/modprobe": "modprobe"}):
            with self.assertRaises(AdapterError):
                native.tool("modprobe")
            self.assertLessEqual(self.readlink.call_count, 16)
        with mock.patch.dict(self.aliases, {"/usr/sbin/modprobe": "/missing/kmod"}):
            with self.assertRaises(AdapterError):
                native.tool("modprobe")
        with mock.patch.dict(self.found, {"modprobe": "/home/operator/modprobe"}):
            with self.assertRaises(AdapterError):
                native.tool("modprobe")
        self.which.reset_mock()
        with self.assertRaises(AdapterError):
            native.tool("sh")
        self.which.assert_not_called()

    def test_real_inventory_tool_resolution_retains_read_only_multicall_dispatch(self):
        commands = []
        def execute(command, **options):
            commands.append(command)
            name = Path(command[0]).name
            if name == "modprobe":
                self.assertEqual(command[1:3], ["--dry-run", "--ignore-install"])
                if command[-1] == "wireguard":
                    raise AdapterError("native_command_failed")
                return ""
            if name == "modinfo":
                self.assertEqual(command[1:], ["-F", "filename", "wireguard"])
                return "(builtin)\n"
            if name in ("iptables-save", "ip6tables-save"):
                if command[1:] == ["--version"]:
                    return name + " v1.8.10 (nf_tables)\n"
                self.assertEqual(len(command), 1)
                return "*filter\n:FORWARD DROP [0:0]\n-A FORWARD -j REJECT\nCOMMIT\n"
            if name == "ip":
                self.assertIn(command[1:], (["-j", "address", "show"], ["-j", "route", "show", "table", "all"], ["netns", "list"]))
                return "[]" if command[1] == "-j" else ""
            if name == "nft":
                if command[1:] == ["-a", "-j", "list", "table", "ip", "filter"]:
                    return json.dumps({"nftables": [{"table": {"family": "ip", "name": "filter", "handle": 1}},
                                                   {"chain": {"family": "ip", "table": "filter", "name": "FORWARD", "handle": 2, "hook": "forward", "prio": 0, "policy": "drop"}},
                                                   {"rule": {"family": "ip", "table": "filter", "chain": "FORWARD", "handle": 3, "expr": [{"xt": {"name": "REJECT", "type": "target"}}]}}]})
                self.assertEqual(command[1:], ["-j", "list", "ruleset"])
                return '{"nftables": []}'
            if name == "sysctl":
                self.assertEqual(command[1:], ["-n", "net.ipv4.ip_forward"])
                return "1\n"
            if name == "ss":
                self.assertEqual(command[1:], ["-H", "-lntu"])
                return ""
            if name == "getent":
                self.assertEqual(command[1:], ["ahostsv4", "vpn.example.invalid"])
                return "192.0.2.10 STREAM fixture\n"
            if name == "systemctl":
                self.assertEqual(command[1:], ["show", *installer.FIREWALL_LOADER_UNITS, "--property=Id,LoadState,ActiveState,UnitFileState", "--all", "--no-pager"])
                self.assertEqual(options, {"success_codes": (0, 4)})
                return "\n\n".join("Id=" + unit + "\nLoadState=" + ("loaded\nActiveState=active\nUnitFileState=enabled" if unit == "docker.service" else "not-found\nActiveState=inactive\nUnitFileState=")
                                    for unit in installer.FIREWALL_LOADER_UNITS)
            raise AssertionError("Changed multicall dispatch or unexpected inventory command: " + repr(command))
        with mock.patch.object(Path, "exists", return_value=False), mock.patch.object(installer, "run", side_effect=execute):
            result = installer.inventory("vpn.example.invalid", "192.0.2.10")
        self.assertEqual(result["kernelSupport"]["wireguard"], "builtin")
        self.assertEqual(result["kernelSupport"]["ppp_mppe"], "loadable_dry_run")
        for key in ("iptables", "ip6tables"):
            self.assertTrue(result[key]["verifiedReadback"])
            self.assertEqual(result[key]["value"][-2], ["-A", "FORWARD", "-j", "REJECT"])
            self.assertEqual(result[key + "Backend"], {"verifiedReadback": True, "value": {"version": "1.8.10", "backend": "nf_tables"}})
            self.assertIn([self.found["iptables-save" if key == "iptables" else "ip6tables-save"], "--version"], commands)
        self.assertTrue(result["ipv4FilterAnchors"]["verifiedReadback"])
        self.assertEqual(result["ipv4FilterAnchors"]["value"]["nftables"][-1]["rule"]["handle"], 3)
        self.assertTrue(result["firewallLoaderServices"]["verifiedReadback"])
        self.assertEqual(result["firewallLoaderServices"]["value"][-1], {"Id": "firewalld.service", "LoadState": "not-found", "ActiveState": "inactive", "UnitFileState": ""})
        self.assertEqual(sum(Path(command[0]).name == "systemctl" for command in commands), 1)
        self.assertTrue(result["readOnly"])
        self.assertFalse(result["productionTunnelsVerified"])
        self.assertFalse(result["endpointMappingVerified"])
        self.assertTrue(commands)


class RenderingCases(unittest.TestCase):
    def test_filter_anchor_view_preserves_handles_order_policy_and_redacts_private_data(self):
        table = {"family": "ip", "name": "filter", "handle": 8, "comment": "private table annotation"}
        chain = {"family": "ip", "table": "filter", "name": "FORWARD", "handle": 9, "type": "filter", "hook": "forward", "prio": 0, "policy": "drop"}
        common = {"family": "ip", "table": "filter", "chain": "FORWARD"}
        rules = [{**common, "handle": 10, "expr": [{"jump": {"target": "DOCKER-USER"}}]},
                 {**common, "handle": 11, "comment": "private rule annotation", "expr": [
                     {"match": {"left": {"payload": {"protocol": "ether", "field": "saddr"}}, "op": "==", "right": "00:11:22:33:44:55"}},
                     {"log": {"prefix": "private log prefix", "level": "warn"}}, {"counter": {"packets": 4, "bytes": 256}}, {"xt": {"name": "REJECT", "type": "target"}}]}]
        raw = {"nftables": [{"metainfo": {"version": "fixture"}}, {"table": table}, {"chain": chain}, *({"rule": rule} for rule in rules)]}
        result = installer.ipv4_filter_anchors(json.dumps(raw))
        rows = result["nftables"]
        self.assertEqual(rows[0]["table"], {"family": "ip", "name": "filter", "handle": 8})
        self.assertEqual(rows[1]["chain"], chain)
        self.assertEqual([row["rule"]["handle"] for row in rows[2:]], [10, 11])
        self.assertEqual(rows[2]["rule"]["expr"], [{"jump": {"target": "DOCKER-USER"}}])
        self.assertEqual(rows[3]["rule"]["expr"][-1], {"xt": {"name": "REJECT", "type": "target"}})
        self.assertEqual(rows[3]["rule"]["expr"][1], {"log": {"level": "warn"}})
        self.assertIn("[redacted-mac]", json.dumps(result))
        for private in ("00:11:22:33:44:55", "private", '"packets"', '"bytes"'):
            self.assertNotIn(private, json.dumps(result))
        stable = installer.normalize_firewall(raw)
        self.assertNotIn('"handle"', json.dumps(stable), "The existing ruleset representation stays unchanged")

    def test_backend_and_anchor_decoders_refuse_invalid_or_oversized_evidence(self):
        self.assertEqual(installer.iptables_backend("ip6tables-save v1.8.10 (legacy)\n", "ip6tables-save"), {"version": "1.8.10", "backend": "legacy"})
        for text in ("iptables-save v1.8.10", "iptables-save v1.8.10 (other)", "iptables v1.8.10 (nf_tables)", "private diagnostic" * 30):
            with self.subTest(text=text[:60]), self.assertRaises(ValueError):
                installer.iptables_backend(text, "iptables-save")
        base = {"nftables": [{"table": {"family": "ip", "name": "filter", "handle": 1}}]}
        for handle in (True, 0, -1, "2", 2 ** 64):
            invalid = copy.deepcopy(base)
            invalid["nftables"].append({"chain": {"family": "ip", "table": "filter", "name": "INPUT", "handle": handle}})
            with self.subTest(handle=handle), self.assertRaises(ValueError):
                installer.ipv4_filter_anchors(json.dumps(invalid))
        nested = "fixture"
        for _ in range(30):
            nested = [nested]
        deep = copy.deepcopy(base)
        deep["nftables"].append({"rule": {"family": "ip", "table": "filter", "chain": "INPUT", "handle": 2, "expr": nested}})
        excessive = {"nftables": base["nftables"] * 4097}
        oversized = copy.deepcopy(base)
        oversized["nftables"].append({"rule": {"family": "ip", "table": "filter", "chain": "INPUT", "handle": 2, "expr": [{"fixture": "x" * (512 * 1024)}]}})
        for text in (json.dumps(deep), json.dumps(excessive), json.dumps(oversized), " " * (1024 * 1024 + 1), '{"nftables": []}'):
            with self.assertRaises(ValueError):
                installer.ipv4_filter_anchors(text)

    def test_firewall_loader_parser_accepts_only_complete_fixed_unit_properties(self):
        output = "\n\n".join("Id=" + unit + "\nLoadState=not-found\nActiveState=inactive\nUnitFileState=" for unit in installer.FIREWALL_LOADER_UNITS)
        self.assertEqual([item["Id"] for item in installer.firewall_loader_states(output)], list(installer.FIREWALL_LOADER_UNITS))
        for invalid in (output.replace("docker.service", "unrelated.service"), output + "\nEnvironment=private", output + "\nId=duplicate", output.split("\n\n")[0], "x" * (16 * 1024 + 1)):
            with self.assertRaises(ValueError):
                installer.firewall_loader_states(invalid)

    def test_unsupported_inventory_backend_and_anchor_probes_are_explicitly_unverified(self):
        def execute(command, **options):
            if command[0].endswith("tables-save"):
                return "unsupported private diagnostic" if command[1:] == ["--version"] else "*filter\nCOMMIT\n"
            if command[0].endswith("nft"):
                return '{"nftables": []}'
            if command[0].endswith("ip") and "-j" in command:
                return "[]"
            return ""
        with mock.patch.object(installer, "tool", side_effect=lambda name: "/usr/bin/" + name), \
             mock.patch.object(installer, "run", side_effect=execute), mock.patch.object(installer, "kernel_support", return_value={}):
            result = installer.inventory()
        for key in ("iptablesBackend", "ip6tablesBackend", "ipv4FilterAnchors", "firewallLoaderServices"):
            self.assertEqual(result[key], {"verifiedReadback": False, "reason": "command_unavailable_failed_or_invalid_readback"})
        self.assertTrue(result["iptables"]["verifiedReadback"])
        self.assertTrue(result["nftables"]["verifiedReadback"])
        self.assertNotIn("unsupported private diagnostic", json.dumps(result))

    def test_protected_paths_refuse_replaceable_ancestors_and_allow_owned_temp_staging(self):
        permissions = {}
        def metadata(path):
            owner, mode, kind = permissions.get(str(path), (0, 0o755, stat.S_IFDIR))
            return types.SimpleNamespace(st_uid=owner, st_mode=kind | mode)
        target = Path("/var/tmp/reviewed-host/key")
        permissions["/var/tmp"] = (0, 0o1777, stat.S_IFDIR)
        permissions["/var/tmp/reviewed-host"] = (0, 0o700, stat.S_IFDIR)
        with mock.patch.object(Path, "lstat", autospec=True, side_effect=metadata):
            native._owned_ancestors(target)
            for bad in ((1000, 0o700, stat.S_IFDIR), (0, 0o775, stat.S_IFDIR), (0, 0o700, stat.S_IFLNK)):
                permissions["/var/tmp/reviewed-host"] = bad
                with self.assertRaises(ValueError):
                    native._owned_ancestors(target)
            permissions["/var/tmp/reviewed-host"] = (0, 0o700, stat.S_IFDIR)
            permissions["/var/tmp"] = (0, 0o777, stat.S_IFDIR)
            with self.assertRaises(ValueError):
                native._owned_ancestors(target)

    def test_actual_controller_preflight_rejects_before_native_writes(self):
        base = {"hostId": "fixture-host", "responseKeyId": "fixture-response", "assignments": {"fixture-isp": assignment()},
                "stateDirectory": "/var/lib/control", "nativeStateDirectory": "/var/lib/native", "listenAddress": "127.0.0.1", "listenPort": 8443, "localHttp": True,
                "responsePrivateKeyFile": "/fixture/signing", "storageKeyFile": "/fixture/storage", "requestKeys": {}}
        for update in ({"listenAddress": "192.0.2.10"}, {"listenPort": 70000}, {}):
            with self.subTest(update=update), mock.patch.object(installer.os, "geteuid", return_value=0), \
                 mock.patch.object(sys.modules["control"], "_safe_file", side_effect=lambda path, **_: b"s" * 32 if str(path).endswith("signing") else b"k" * 32), \
                 mock.patch.object(installer, "create_directory") as create, mock.patch.object(installer, "atomic_write") as write, \
                 mock.patch.object(installer, "run") as command:
                with self.assertRaises(AdapterError) as caught:
                    installer.apply({**base, **update}, Path("/fixture/config.json"))
                self.assertEqual(caught.exception.code, "controller_configuration_invalid")
                create.assert_not_called()
                write.assert_not_called()
                command.assert_not_called()

    def test_one_request_deadline_spans_mutation_readback_and_nested_calls(self):
        adapter = native.NativeAdapter("/var/lib/native")
        clock = [100.0]
        with mock.patch.object(native.time, "monotonic", side_effect=lambda: clock[0]):
            with self.assertRaises(AdapterError) as caught:
                with adapter.request_context(10):
                    self.assertEqual(native.remaining(5), 5)
                    clock[0] = 108
                    self.assertEqual(native.remaining(5), 2)
                    with adapter.request_context(10):
                        self.assertEqual(native.remaining(5), 2)
                    clock[0] = 111
            self.assertEqual(caught.exception.code, "native_command_failed")
            self.assertEqual(caught.exception.certainty, "unknown")
            self.assertIsNone(native.REQUEST_DEADLINE.get())

    def test_native_subprocess_is_killed_when_shared_request_budget_expires(self):
        adapter = native.NativeAdapter("/var/lib/native")
        before = time.monotonic()
        with self.assertRaises(AdapterError):
            with adapter.request_context(0.025):
                native.run([sys.executable, "-I", "-c", "import time; time.sleep(5)"])
        self.assertLess(time.monotonic() - before, 2)

    def test_namespaces_and_networking_require_explicit_validated_assignment(self):
        a = assignment()
        self.assertEqual(native.namespace_name(a), "jrt-fixture")
        for change in ({"namespace": "../existing"}, {"namespace": "jrt-" + "a" * 28}, {"network": {}}, {"network": {**a["network"], "namespaceAddress": "100.127.251.2/30"}}):
            with self.subTest(change=change), self.assertRaises(AdapterError):
                native.network_policy({**a, **change})

    def test_firewalls_are_additive_owned_and_default_deny_between_clients(self):
        a = assignment("all")
        namespace = installer.render_namespace_firewall(a)
        host = installer.render_host_firewall(a)
        self.assertIn("udp dport 1701 ipsec in reqid 1 accept", namespace)
        self.assertIn("chain forward { type filter hook forward priority filter; policy drop; }", namespace)
        self.assertNotIn("dport 1701", host)
        self.assertNotIn("flush", namespace + host)
        self.assertIn("192.0.2.10 udp dport 500", host)
        self.assertIn("100.127.250.2", host)
        self.assertNotIn("10.10.1.0/24", host, "Overlapping tenant pools never become host routes or host NAT selectors")
        self.assertTrue(host.startswith("create table ip "), "The transaction must refuse an existing host table")

    def test_rendered_services_use_dedicated_paths_and_authentication(self):
        a = assignment("all")
        directory = Path("/var/lib/jupiter-router-tunnel/native/jrt-fixture")
        runtime = Path("/run/jupiter-router-tunnel/jrt-fixture")
        sstp = native.render_accel(a, "sstp", directory / "sstp", runtime / "sstp")
        self.assertIn("encrypted=1", sstp)
        self.assertIn("username-hash=sha256", sstp)
        self.assertIn("auth_mschap_v2", sstp)
        self.assertNotIn("auth_pap", sstp)
        self.assertIn("accept=ssl", sstp)
        self.assertIn("tcp=127.0.0.1:2002", sstp)
        ovpn = native.render_openvpn(a, directory / "openvpn", runtime / "openvpn", Path("/opt/jupiter-router-tunnel/native.py"))
        self.assertIn("verify-client-cert require", ovpn)
        self.assertIn("ccd-exclusive", ovpn)
        self.assertIn("native.py openvpn-auth", ovpn)
        self.assertNotIn("duplicate-cn", ovpn)
        self.assertNotIn("client-to-client", ovpn)
        a["protocols"]["openvpn"]["allowPasswordTls"] = True
        optional = native.render_openvpn(a, directory / "openvpn", runtime / "openvpn", Path("/opt/jupiter-router-tunnel/native.py"))
        self.assertIn("verify-client-cert optional", optional)
        self.assertIn("auth-user-pass-verify", optional)
        self.assertNotIn("auth-user-pass-optional", optional)
        with mock.patch.object(installer, "tool", side_effect=lambda name: "/usr/bin/" + name):
            service = installer.render_service(a, "sstp", directory.parent)
        self.assertIn("NetworkNamespacePath=/run/netns/jrt-fixture", service)
        self.assertNotIn("collector", service)
        self.assertNotIn("oracle", service)

    def test_native_session_parsers_require_matching_columns(self):
        accel = " username | ip | type | state\nrouter-seven | 10.10.1.2 | sstp | active\nrouter-eight | 10.10.1.3 | l2tp | finish\n"
        self.assertEqual(len(native.parse_accel_sessions(accel)), 2)
        with self.assertRaises(AdapterError):
            native.parse_accel_sessions("unrelated output")
        ovpn = "HEADER\tCLIENT_LIST\tCommon Name\tReal Address\tVirtual Address\nCLIENT_LIST\trouter-seven\t198.51.100.1:12345\t10.10.1.2\nEND\n"
        self.assertEqual(native.parse_openvpn_sessions(ovpn), [{"username": "router-seven", "address": "10.10.1.2"}])
        with self.assertRaises(AdapterError):
            native.parse_openvpn_sessions("SUCCESS unconnected\n")
        with self.assertRaises(AdapterError):
            native.parse_openvpn_sessions("HEADER\tCLIENT_LIST\tCommon Name\tVirtual Address\n")
        self.assertEqual(native.parse_accel_sessions("username | ip | type | state\nrouter-seven | | sstp | start\n")[0]["state"], "start")
        with self.assertRaises(AdapterError):
            native.parse_accel_sessions("username | ip | type | state\npartial malformed session\n")

    def test_dependency_modules_dictionary_and_unlisted_files_are_verified(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            prefix = root / "accel"
            files = {}
            for name in ["lib/accel-ppp/" + module for module in ("libtriton.so", "libl2tp.so", "libsstp.so", "libauth_mschap_v2.so", "libchap-secrets.so")] + ["share/accel-ppp/l2tp/dictionary"]:
                path = prefix / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(name.encode())
                files[name] = hashlib.sha256(path.read_bytes()).hexdigest()
            manifest = root / "dependencies.json"
            manifest.write_bytes(native.canonical({"accelFiles": {"path": str(prefix), "files": files}}))
            a = {"dependencyManifestFile": str(manifest), "dependencyManifestSha256": hashlib.sha256(manifest.read_bytes()).hexdigest()}
            with mock.patch.object(native, "protected_file", side_effect=lambda path, **_: path.read_bytes()):
                native.verify_accel_artifact(a)
                extra = prefix / "lib" / "unexpected.so"
                extra.write_bytes(b"unreviewed")
                with self.assertRaises(AdapterError):
                    native.verify_accel_artifact(a)
                extra.unlink()
                (prefix / "lib/accel-ppp/libsstp.so").write_bytes(b"different build")
                with self.assertRaises(AdapterError):
                    native.verify_accel_artifact(a)

    def test_loaded_configuration_is_tied_to_the_actual_pid_and_immutable_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            directory = root / "jrt-fixture"
            target = directory / "l2tp"
            target.mkdir(parents=True, mode=0o700)
            (target / "service.conf").write_bytes(b"reviewed daemon configuration\n")
            binary = root / "accel-pppd"
            binary.write_bytes(b"reviewed daemon executable")
            a = assignment("l2tp")
            a["protocols"]["l2tp"]["accelDaemonFile"] = str(binary)
            config = {"nativeStateDirectory": str(root), "assignments": {"fixture-isp": a}}
            reader = lambda path, **_: Path(path).read_bytes()
            with mock.patch.object(native, "protected_file", side_effect=reader), \
                 mock.patch.object(installer, "protected_file", side_effect=reader), \
                 mock.patch.object(native, "private_directory"), \
                 mock.patch.object(native.NativeAdapter, "_directory", return_value=directory), \
                 mock.patch.object(native.NativeAdapter, "_service", return_value=123):
                installer.service_configuration(config, "fixture-isp", "l2tp", False)
                installer.service_configuration(config, "fixture-isp", "l2tp", True)
                self.assertFalse((target / "pending-config.json").exists())
                adapter = native.NativeAdapter(str(root))
                adapter._loaded_configuration(config["assignments"]["fixture-isp"], "l2tp", 123)
                with self.assertRaises(AdapterError):
                    adapter._loaded_configuration(config["assignments"]["fixture-isp"], "l2tp", 124)
                (target / "service.conf").write_bytes(b"changed after daemon loaded it\n")
                with self.assertRaises(AdapterError):
                    adapter._loaded_configuration(config["assignments"]["fixture-isp"], "l2tp", 123)
                installer.service_configuration(config, "fixture-isp", "l2tp", False)
                (target / "service.conf").write_bytes(b"changed during daemon start\n")
                with self.assertRaises(AdapterError):
                    installer.service_configuration(config, "fixture-isp", "l2tp", True)

    def test_existing_loopback_ports_remain_available_but_public_or_wildcard_collisions_fail(self):
        self.assertFalse(installer.listener_conflicts("UNCONN 0 0 127.0.0.1:500 0.0.0.0:*\n", "192.0.2.10", 500))
        self.assertFalse(installer.listener_conflicts("LISTEN 0 128 [::1]:4443 [::]:*\n", "192.0.2.10", 4443))
        for address in ("192.0.2.10", "0.0.0.0", "*", "[::]"):
            self.assertTrue(installer.listener_conflicts(f"UNCONN 0 0 {address}:500 0.0.0.0:*\n", "192.0.2.10", 500))
        self.assertTrue(installer.listener_conflicts("LISTEN 0 128 127.0.0.1:443 0.0.0.0:*\n", "0.0.0.0", 443))
        self.assertFalse(installer.addresses_overlap("127.0.0.1", "192.0.2.10"))
        self.assertTrue(installer.addresses_overlap("::", "192.0.2.10"))

    def test_rejected_existing_installation_never_enters_cleanup(self):
        config = {"assignments": {"fixture-isp": assignment()}, "nativeStateDirectory": "/var/lib/native", "stateDirectory": "/var/lib/control"}
        with mock.patch.object(installer, "_apply", side_effect=AdapterError("namespace_identity_mismatch")), \
             mock.patch.object(installer, "run") as command, mock.patch.object(installer.shutil, "rmtree") as remove:
            with self.assertRaises(AdapterError):
                installer.apply_locked(config, Path("/root/control.json"))
            command.assert_not_called()
            remove.assert_not_called()

    def test_uncertain_new_service_stop_preserves_owned_recovery_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            directory = root / "native" / "jrt-fixture"
            directory.mkdir(parents=True)
            evidence = directory / "owner.json"
            evidence.write_bytes(b"private recovery evidence")
            config = {"assignments": {"fixture-isp": assignment()}, "nativeStateDirectory": str(root / "native"), "stateDirectory": str(root / "control")}
            def partial_install(_, __, directories, units, started, barriers):
                directories.append(directory)
                units.append("jupiter-router-tunnel-jrt-fixture-network.service")
                started.extend(units)
                raise AdapterError("native_command_failed")
            with mock.patch.object(installer, "_apply", side_effect=partial_install), \
                 mock.patch.object(installer, "tool", return_value="/usr/bin/systemctl"), \
                 mock.patch.object(installer, "run", side_effect=AdapterError("native_command_failed")), \
                 mock.patch.object(installer.shutil, "rmtree") as remove:
                with self.assertRaises(AdapterError):
                    installer.apply_locked(config, root / "config.json")
                remove.assert_not_called()
            self.assertEqual(evidence.read_bytes(), b"private recovery evidence")

    def test_firewall_cleanup_requires_exact_observed_table_and_deletes_by_handle(self):
        owned = {"handle": 7, "sha256": "a" * 64}
        with mock.patch.object(installer, "host_table_identity", return_value=owned), \
             mock.patch.object(installer, "tool", return_value="/usr/bin/nft"), \
             mock.patch.object(installer, "run") as command:
            installer.remove_owned_host_table("jrt-fixture", owned)
            command.assert_called_once_with(["/usr/bin/nft", "delete", "table", "ip", "handle", "7"])
            command.reset_mock()
            with self.assertRaises(AdapterError):
                installer.remove_owned_host_table("jrt-fixture", {"handle": 8, "sha256": "a" * 64})
            command.assert_not_called()

    def test_existing_vendor_or_generated_unit_cannot_be_shadowed(self):
        name = "jupiter-router-tunnel-jrt-fixture-sstp.service"
        with mock.patch.object(installer.Path, "exists", side_effect=lambda: False), \
             mock.patch.object(installer.Path, "is_symlink", return_value=False), \
             mock.patch.object(installer, "tool", return_value="/usr/bin/systemctl"), \
             mock.patch.object(installer, "run", return_value="loaded\n"):
            with self.assertRaises(AdapterError):
                installer.assert_unit_absent(name)
        with mock.patch.object(installer.Path, "exists", return_value=False), \
             mock.patch.object(installer.Path, "is_symlink", return_value=False), \
             mock.patch.object(installer, "tool", return_value="/usr/bin/systemctl"), \
             mock.patch.object(installer, "run", return_value="not-found\n"):
            installer.assert_unit_absent(name)

    def test_read_only_inventory_preserves_firewall_order_policy_and_omits_annotations(self):
        nft = {"nftables": [{"metainfo": {"version": "1.0"}}, {"chain": {"family": "ip", "table": "filter", "name": "FORWARD", "hook": "forward", "prio": 0, "policy": "drop", "handle": 2}},
                            {"rule": {"family": "ip", "table": "filter", "chain": "FORWARD", "handle": 3, "comment": "private operator annotation", "expr": [{"jump": {"target": "DOCKER-USER"}}]}},
                            {"rule": {"family": "ip", "table": "filter", "chain": "FORWARD", "expr": [{"drop": None}]}}]}
        nft["nftables"].extend({"rule": {"family": "ip", "table": "filter", "chain": "FORWARD", "expr": [{"accept": None}]}} for _ in range(150))
        iptables = '*filter\n:FORWARD DROP [0:0]\n-A FORWARD -j DOCKER-USER\n-A FORWARD -m comment --comment "private operator annotation" -j DROP\nCOMMIT\n'
        def execute(command, **options):
            if command[0].endswith("nft"):
                return json.dumps(nft)
            if command[0].endswith("tables-save"):
                return iptables
            if command[0].endswith("sysctl"):
                return "1\n"
            if command[0].endswith("getent"):
                return "192.0.2.10 STREAM fixture\n"
            if command[0].endswith("ip") and "address" in command:
                return json.dumps([{"ifname": "eth0", "operstate": "UP", "mtu": 1500, "flags": ["UP"], "address": "00:11:22:33:44:55", "broadcast": "ff:ff:ff:ff:ff:ff",
                                    "addr_info": [{"family": "inet", "local": "192.0.2.10", "prefixlen": 24, "scope": "global"}, {"family": "inet6", "local": "fe80::1"}]}])
            if command[0].endswith("ip") and "-j" in command:
                return "[]"
            return ""
        with mock.patch.object(installer, "tool", side_effect=lambda name: "/usr/bin/" + name), \
             mock.patch.object(installer, "run", side_effect=execute) as command, \
             mock.patch.object(installer, "kernel_support", return_value={"wireguard": "unverified"}):
            result = installer.inventory("vpn.example.invalid", "192.0.2.10")
        self.assertTrue(result["readOnly"])
        self.assertFalse(result["endpointMappingVerified"])
        self.assertFalse(result["productionTunnelsVerified"])
        self.assertNotIn("private operator annotation", json.dumps(result))
        self.assertNotIn("00:11:22:33:44:55", json.dumps(result))
        self.assertNotIn("ff:ff:ff:ff:ff:ff", json.dumps(result))
        self.assertEqual(result["addresses"]["value"][0]["addresses"], [{"local": "192.0.2.10", "prefixlen": 24, "scope": "global"}])
        rules = result["nftables"]["value"]["nftables"]
        self.assertGreater(len(rules), 128)
        self.assertEqual(rules[0]["chain"]["policy"], "drop")
        self.assertEqual(rules[0]["chain"]["prio"], 0)
        self.assertEqual(rules[1]["rule"]["expr"], [{"jump": {"target": "DOCKER-USER"}}])
        self.assertEqual(result["iptables"]["value"][-2], ["-A", "FORWARD", "-j", "DROP"])
        self.assertTrue(all("add" not in call.args[0] and "delete" not in call.args[0] and "-w" not in call.args[0] for call in command.call_args_list))

    def test_kernel_probe_uses_dry_run_and_unknown_never_means_absent(self):
        def execute(command):
            if command[0].endswith("modprobe"):
                self.assertIn("--dry-run", command)
                self.assertIn("--ignore-install", command)
                raise AdapterError("native_command_failed")
            if command[-1] == "wireguard":
                return "(builtin)\n"
            raise AdapterError("native_command_failed")
        with mock.patch.object(installer.Path, "exists", return_value=False), \
             mock.patch.object(installer, "tool", side_effect=lambda name: "/usr/bin/" + name), \
             mock.patch.object(installer, "run", side_effect=execute):
            self.assertEqual(installer.kernel_support({"wireguard", "ppp_generic"}), {"ppp_generic": "unverified", "wireguard": "builtin"})

    def test_preflight_failure_precedes_all_persistent_installation_writes(self):
        with mock.patch.object(installer, "validate_prerequisites", side_effect=AdapterError("native_dependency_missing")), \
             mock.patch.object(installer, "create_directory") as create, mock.patch.object(installer, "atomic_write") as write, \
             mock.patch.object(installer, "run") as command:
            with self.assertRaises(AdapterError):
                installer.apply({"assignments": {}, "nativeStateDirectory": "/var/lib/native", "stateDirectory": "/var/lib/control"}, Path("/root/control.json"))
            create.assert_not_called()
            write.assert_not_called()
            command.assert_not_called()

    def test_runtime_service_wrong_command_cannot_prove_readiness(self):
        adapter = native.NativeAdapter("/var/lib/jupiter-router-tunnel/native")
        a = assignment("sstp")
        with mock.patch.object(native, "tool", return_value="/usr/bin/systemctl"), \
             mock.patch.object(native, "run", return_value="ActiveState=active\nMainPID=123\n"), \
             mock.patch.object(native.os, "stat", return_value=types.SimpleNamespace(st_ino=99)), \
             mock.patch("builtins.open", mock.mock_open(read_data=b"/usr/sbin/unrelated\0-c\0/etc/unrelated.conf\0")):
            with self.assertRaises(AdapterError) as caught:
                adapter._service(a, "sstp")
            self.assertEqual(caught.exception.code, "protocol_service_unavailable")

    def test_runtime_listener_requires_namespace_address_and_daemon_pid(self):
        adapter = native.NativeAdapter("/var/lib/native")
        a = assignment("sstp")
        with mock.patch.object(native, "tool", return_value="/usr/bin/ss"), \
             mock.patch.object(adapter, "_in_namespace", return_value='LISTEN 0 128 100.127.250.2:4443 0.0.0.0:* users:(("accel-pppd",pid=123,fd=9))\n'):
            adapter._listener(a, "tcp", 4443, 123)
            with self.assertRaises(AdapterError):
                adapter._listener(a, "tcp", 4443, 124)
        with mock.patch.object(native, "tool", return_value="/usr/bin/ss"), \
             mock.patch.object(adapter, "_in_namespace", return_value='LISTEN 0 128 127.0.0.1:4443 0.0.0.0:* users:(("accel-pppd",pid=123,fd=9))\n'):
            with self.assertRaises(AdapterError):
                adapter._listener(a, "tcp", 4443, 123)


if __name__ == "__main__":
    unittest.main(verbosity=2)
