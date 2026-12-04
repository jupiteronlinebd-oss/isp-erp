#!/usr/bin/env python3
"""Offline enrollment fixtures; no Oracle, Cloudflare, TLS network, or install.

Real temporary keys/certificates and local OpenSSL verify exercise the trust
boundary. The remote TLS transcript is supplied by a fixture, not a live peer.
"""
from contextlib import redirect_stdout
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import ast
import base64
import fcntl
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ed25519, rsa, x25519
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("tunnel_enrollment", ROOT / "tools/router-tunnel-host/enrollment.py")
e = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = e
spec.loader.exec_module(e)
OWNER = os.geteuid()
PUBLIC = {"schemaVersion": 1, "hostId": "fixture-host", "tenantId": "fixture-tenant", "vpnEndpoint": "vpn.example.test",
          "controlOrigin": "https://control.example.test:8443", "erpOrigin": "https://erp.example.test"}
SESSION_MARKER = b"FIXTURE-TLS-SESSION-KEY-DO-NOT-RETURN"


def make_ca(key, common_name, now):
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])
    return (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(days=1)).not_valid_after(now + timedelta(days=10))
            .add_extension(x509.BasicConstraints(ca=True, path_length=1), critical=True)
            .add_extension(x509.KeyUsage(False, False, False, False, False, True, True, False, False), critical=True)
            .sign(key, hashes.SHA256()))


def make_leaf(key, ca, ca_key, now, host="erp.example.test", expired=False, server_auth=True):
    builder = (x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, host)]))
               .issuer_name(ca.subject).public_key(key.public_key()).serial_number(x509.random_serial_number())
               .not_valid_before(now - timedelta(days=2)).not_valid_after(now - timedelta(days=1) if expired else now + timedelta(days=3))
               .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
               .add_extension(x509.SubjectAlternativeName([x509.DNSName(host)]), critical=False))
    if server_auth:
        builder = builder.add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
    return builder.sign(ca_key, hashes.SHA256())


def pem(certificate):
    return certificate.public_bytes(serialization.Encoding.PEM)


class TranscriptSystem(e.OpenSSLSystem):
    """Only handshake is simulated; every selected CA is really verified."""
    def __init__(self, roots, chain, handshake_code=0):
        super().__init__()
        self.bundle, self.chain = roots, chain
        self.handshake_code = handshake_code
        self.calls = []

    def trust_bundle(self):
        return self.bundle

    def run(self, arguments):
        self.calls.append(list(arguments))
        if arguments[0] == "s_client":
            return e.CommandResult(self.handshake_code, b"CONNECTED\n" + self.chain + b"\n" + SESSION_MARKER)
        return super().run(arguments)


class EnrollmentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.shared = tempfile.TemporaryDirectory(prefix="tunnel-enrollment-fixture-")
        cls.base = Path(cls.shared.name) / "identity"
        cls.now = datetime.now(timezone.utc)
        cls.initial_report = e.initialize(PUBLIC, cls.base, owner=OWNER, now=cls.now)
        cls.ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.other_ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.leaf_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.ca = make_ca(cls.ca_key, "Fixture system root", cls.now)
        cls.other_ca = make_ca(cls.other_ca_key, "Fixture system root", cls.now)
        cls.leaf = make_leaf(cls.leaf_key, cls.ca, cls.ca_key, cls.now)
        cls.control_key = serialization.load_pem_private_key((cls.base / "control.key.pem").read_bytes(), password=None)
        cls.control_leaf = make_leaf(cls.control_key, cls.ca, cls.ca_key, cls.now, host="control.example.test")

    @classmethod
    def tearDownClass(cls):
        cls.shared.cleanup()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="tunnel-enrollment-case-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.identity = self.root / "identity"
        shutil.copytree(self.base, self.identity)
        # This execution image labels its packaged /usr tree as uid65534.
        # Model the reviewed Oracle executable for these OFFLINE subprocesses;
        # production root ownership checks remain mandatory and unchanged.
        real_protected = e.protected_file
        def fixture_binary(path, *args, **kwargs):
            if path == e.OPENSSL:
                return path.read_bytes()
            return real_protected(path, *args, **kwargs)
        self.addCleanup(mock.patch.stopall)
        mock.patch.object(e, "protected_file", side_effect=fixture_binary).start()

    def error(self, code, function, *args, **kwargs):
        with self.assertRaises(e.EnrollmentError) as raised:
            function(*args, **kwargs)
        self.assertEqual(raised.exception.code, code)

    def trust_system(self, **kwargs):
        return TranscriptSystem(pem(self.ca), pem(self.leaf), **kwargs)

    def control_inputs(self, leaf=None, ca=None):
        certificate, authority = self.root / "issued-control.pem", self.root / "issued-ca.pem"
        certificate.write_bytes(pem(leaf or self.control_leaf))
        authority.write_bytes(pem(ca or self.ca))
        return certificate, authority

    def control_install(self, **kwargs):
        return e.install_control_certificate(self.identity, *self.control_inputs(), owner=OWNER, now=self.now, **kwargs)

    def test_fresh_identity_has_only_protected_expected_files(self):
        self.assertEqual(stat.S_IMODE(self.identity.stat().st_mode), 0o700)
        self.assertEqual({p.name for p in self.identity.iterdir()}, set(e.IDENTITY_FILES) | {"receipt.json"})
        for path in self.identity.iterdir():
            self.assertEqual(path.stat().st_uid, OWNER)
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        receipt = json.loads((self.identity / "receipt.json").read_text())
        self.assertEqual(receipt["state"], "complete")
        self.assertEqual(set(receipt["files"]), set(e.IDENTITY_FILES))

    def test_report_contains_public_data_and_never_private_key_or_psk(self):
        report = e.identity_report(self.identity, owner=OWNER)
        encoded = e.canonical(report)
        for name in ("response.raw32", "request.pkcs8", "storage.raw32", "wireguard.key", "l2tp-ipsec.psk", "vpn-ca.key.pem", "vpn-server.key.pem", "control.key.pem"):
            raw = (self.identity / name).read_bytes()
            self.assertNotIn(raw.strip(), encoded)
            self.assertNotIn(e.b64url(raw).encode(), encoded)
        self.assertNotIn(b"PRIVATE KEY", encoded)
        self.assertNotIn(b"privateKeyPkcs8", encoded)
        self.assertFalse(report["activated"])
        self.assertIn("BEGIN CERTIFICATE REQUEST", report["controlTls"]["csrPem"])

    def test_independent_signing_storage_and_wireguard_identities_match_bridge(self):
        response = ed25519.Ed25519PrivateKey.from_private_bytes((self.identity / "response.raw32").read_bytes())
        request = serialization.load_der_private_key((self.identity / "request.pkcs8").read_bytes(), password=None)
        self.assertIsInstance(request, ed25519.Ed25519PrivateKey)
        raw_request = request.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption())
        self.assertEqual(len((self.identity / "storage.raw32").read_bytes()), 32)
        self.assertEqual(len(set(((self.identity / "response.raw32").read_bytes(), raw_request, (self.identity / "storage.raw32").read_bytes()))), 3)
        wg = x25519.X25519PrivateKey.from_private_bytes(base64.b64decode((self.identity / "wireguard.key").read_bytes().strip(), validate=True))
        report = e.identity_report(self.identity, owner=OWNER)
        self.assertEqual(report["wireguard"]["serverPublicKey"], base64.b64encode(e.public_key(wg)).decode())
        bridge = json.loads((self.identity / "bridge-config.json").read_text())
        connection = bridge["connections"][0]
        self.assertEqual(set(connection), {"tenantIds", "hostId", "keyId", "endpoint", "privateKeyPkcs8", "responseKeys"})
        self.assertEqual(connection["privateKeyPkcs8"], e.b64url((self.identity / "request.pkcs8").read_bytes()))
        self.assertEqual(connection["responseKeys"][0]["publicKey"], e.b64url(e.public_key(response)))
        self.assertEqual(connection["keyId"], report["requestKey"]["keyId"])
        self.assertEqual(connection["tenantIds"], [PUBLIC["tenantId"]])
        self.assertEqual(connection["endpoint"], PUBLIC["controlOrigin"])

    def test_vpn_ca_and_server_have_real_chain_and_explicit_server_purpose(self):
        ca = x509.load_pem_x509_certificate((self.identity / "vpn-ca.pem").read_bytes())
        server = x509.load_pem_x509_certificate((self.identity / "vpn-server.pem").read_bytes())
        self.assertEqual(ca.public_key().key_size, 3072)
        self.assertEqual(server.public_key().key_size, 3072)
        self.assertEqual(ca.extensions.get_extension_for_class(x509.BasicConstraints).value, x509.BasicConstraints(True, 0))
        self.assertEqual(server.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.DNSName), [PUBLIC["vpnEndpoint"]])
        self.assertIn(ExtendedKeyUsageOID.SERVER_AUTH, server.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value)
        result = e.OpenSSLSystem().run(["verify", "-purpose", "sslserver", "-verify_hostname", PUBLIC["vpnEndpoint"], "-CAfile", str(self.identity / "vpn-ca.pem"),
                                      "-no-CApath", "-no-CAstore", str(self.identity / "vpn-server.pem")])
        self.assertEqual(result.returncode, 0)

    def test_control_csr_is_separate_and_binds_chosen_hostname(self):
        csr = x509.load_pem_x509_csr((self.identity / "control.csr.pem").read_bytes())
        key = serialization.load_pem_private_key((self.identity / "control.key.pem").read_bytes(), password=None)
        self.assertTrue(csr.is_signature_valid)
        self.assertEqual(csr.public_key().public_numbers(), key.public_key().public_numbers())
        self.assertEqual(csr.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.DNSName), ["control.example.test"])
        vpn = serialization.load_pem_private_key((self.identity / "vpn-server.key.pem").read_bytes(), password=None)
        self.assertNotEqual(key.public_key().public_numbers(), vpn.public_key().public_numbers())

    def test_spec_rejects_urls_credentials_extra_fields_and_ambiguous_origins(self):
        cases = [dict(PUBLIC, schemaVersion=True), dict(PUBLIC, extra="field"), dict(PUBLIC, tenantId="bad\nvalue"),
                 dict(PUBLIC, vpnEndpoint="https://vpn.example.test"), dict(PUBLIC, controlOrigin=PUBLIC["erpOrigin"])]
        for bad in ("http://erp.example.test", "https://user:password@erp.example.test", "https://erp.example.test/", "https://ERP.example.test",
                    "https://erp.example.test:443", "https://erp.example.test:0", "https://erp.example.test?x=1", "https://erp.example.test#fragment"):
            cases.append(dict(PUBLIC, erpOrigin=bad))
        for value in cases:
            with self.subTest(value=value):
                self.error("invalid_public_spec", e.validate_spec, value)

    def test_origin_ipv4_ipv6_and_wildcard_validation_are_explicit(self):
        self.assertEqual(e.origin("https://192.0.2.7:8443"), ("192.0.2.7", 8443))
        self.assertEqual(e.origin("https://[2001:db8::7]"), ("2001:db8::7", 443))
        self.error("invalid_public_spec", e.endpoint, "*.example.test")
        wildcard = make_leaf(self.leaf_key, self.ca, self.ca_key, self.now, host="*.example.test")
        e.validate_leaf(wildcard, "erp.example.test", self.now)
        self.error("public_trust_unverified", e.validate_leaf, wildcard, "nested.erp.example.test", self.now)

    def test_existing_destination_never_generates_or_overwrites_identity(self):
        before = {path.name: path.read_bytes() for path in self.identity.iterdir()}
        with mock.patch.object(e, "create_vpn_certificates", side_effect=AssertionError("must not generate")):
            self.error("existing_destination", e.initialize, PUBLIC, self.identity, owner=OWNER)
        self.assertEqual(before, {path.name: path.read_bytes() for path in self.identity.iterdir()})
        link = self.root / "link"
        link.symlink_to(self.identity, target_is_directory=True)
        self.error("existing_destination", e.initialize, PUBLIC, link, owner=OWNER)

    def test_partial_initialization_is_durable_and_never_retried(self):
        target = self.root / "partial"
        real_write = e.Directory.write
        key = serialization.load_pem_private_key((self.identity / "control.key.pem").read_bytes(), password=None)
        vpn_values = (serialization.load_pem_private_key((self.identity / "vpn-ca.key.pem").read_bytes(), password=None),
                      x509.load_pem_x509_certificate((self.identity / "vpn-ca.pem").read_bytes()),
                      serialization.load_pem_private_key((self.identity / "vpn-server.key.pem").read_bytes(), password=None),
                      x509.load_pem_x509_certificate((self.identity / "vpn-server.pem").read_bytes()))
        def failing_write(directory, name, data):
            if name == "storage.raw32":
                raise OSError("fixture interruption")
            real_write(directory, name, data)
        with mock.patch.object(e.Directory, "write", failing_write), mock.patch.object(e, "create_vpn_certificates", return_value=vpn_values), \
                mock.patch.object(e.rsa, "generate_private_key", return_value=key):
            with self.assertRaises(OSError):
                e.initialize(PUBLIC, target, owner=OWNER)
        receipt = json.loads((target / "receipt.json").read_text())
        self.assertEqual(receipt["state"], "incomplete")
        self.assertTrue((target / "response.raw32").exists())
        preserved = (target / "response.raw32").read_bytes()
        self.error("initialization_incomplete", e.identity_report, target, owner=OWNER)
        self.error("existing_destination", e.initialize, PUBLIC, target, owner=OWNER)
        self.assertEqual((target / "response.raw32").read_bytes(), preserved)

    def test_unsafe_parent_symlink_hardlink_and_mode_are_refused(self):
        unsafe = self.root / "writable"
        unsafe.mkdir(mode=0o777)
        unsafe.chmod(0o777)
        self.error("unsafe_destination", e.initialize, PUBLIC, unsafe / "identity", owner=OWNER)
        link = self.root / "parent-link"
        link.symlink_to(self.root, target_is_directory=True)
        self.error("unsafe_destination", e.initialize, PUBLIC, link / "new", owner=OWNER)
        secret = self.identity / "response.raw32"
        os.link(secret, self.root / "second-link")
        self.error("unsafe_destination", e.identity_report, self.identity, owner=OWNER)
        (self.root / "second-link").unlink()
        secret.chmod(0o644)
        self.error("unsafe_destination", e.identity_report, self.identity, owner=OWNER)

    def test_modified_identity_or_spec_is_not_used_for_network(self):
        (self.identity / "spec.json").write_bytes(e.canonical(dict(PUBLIC, erpOrigin="https://other.example.test")))
        system = self.trust_system()
        self.error("identity_changed", e.acquire_erp_trust, self.identity, owner=OWNER, system=system)
        self.assertEqual(system.calls, [])

    def test_verified_public_trust_has_native_contract_and_no_transcript(self):
        system = self.trust_system()
        result = e.acquire_erp_trust(self.identity, owner=OWNER, system=system, now=self.now)
        trust = result["installerTrust"]
        self.assertEqual(set(trust), {"origin", "certificateFile", "caFiles", "receiptFile"})
        self.assertEqual(trust["receiptFile"], str(Path(result["snapshotDirectory"]) / "receipt.json"))
        self.assertEqual(trust["origin"], PUBLIC["erpOrigin"])
        self.assertEqual(len(trust["caFiles"]), 1)
        self.assertEqual(Path(trust["caFiles"][0]).read_bytes(), pem(self.ca))
        self.assertEqual(Path(trust["certificateFile"]).read_bytes(), pem(self.leaf))
        self.assertFalse(result["activated"])
        self.assertEqual(json.loads((Path(result["snapshotDirectory"]) / "receipt.json").read_text())["state"], "complete")
        for path in Path(result["snapshotDirectory"]).iterdir():
            self.assertNotIn(SESSION_MARKER, path.read_bytes())
            self.assertNotIn(b"PRIVATE KEY", path.read_bytes())
        self.assertNotIn(SESSION_MARKER, e.canonical(result))
        handshake = system.calls[0]
        self.assertEqual(handshake[handshake.index("-connect") + 1], "erp.example.test:443")
        self.assertEqual(handshake[handshake.index("-servername") + 1], "erp.example.test")
        for option in ("-verify_return_error", "-verify_hostname", "-no-CApath", "-no-CAstore", "-no_ign_eof"):
            self.assertIn(option, handshake)
        self.assertNotIn("-proxy", handshake)
        self.assertNotIn("-crl_download", handshake)

    def test_handshake_failure_does_not_output_or_activate_untrusted_chain(self):
        system = self.trust_system(handshake_code=1)
        output = io.StringIO()
        with redirect_stdout(output):
            self.error("public_trust_unverified", e.acquire_erp_trust, self.identity, owner=OWNER, system=system)
        self.assertEqual(output.getvalue(), "")
        snapshots = list(self.identity.glob("erp-trust-*"))
        self.assertEqual(len(snapshots), 1)
        self.assertEqual(json.loads((snapshots[0] / "receipt.json").read_text())["state"], "incomplete")
        self.assertFalse((snapshots[0] / "erp-chain.pem").exists())

    def test_leaf_hostname_expiry_and_server_auth_all_checked(self):
        for extra in ({"host": "wrong.example.test"}, {"expired": True}, {"server_auth": False}):
            leaf = make_leaf(self.leaf_key, self.ca, self.ca_key, self.now, **extra)
            system = TranscriptSystem(pem(self.ca), pem(leaf))
            self.error("public_trust_unverified", e.acquire_erp_trust, self.identity, owner=OWNER, system=system, now=self.now)
            self.assertEqual(len(system.calls), 1)

    def test_real_verify_rejects_same_subject_untrusted_root(self):
        system = TranscriptSystem(pem(self.other_ca), pem(self.leaf))
        self.error("public_trust_unverified", e.acquire_erp_trust, self.identity, owner=OWNER, system=system, now=self.now)
        self.assertEqual([call[0] for call in system.calls], ["s_client", "verify"])

    def test_same_subject_candidates_require_independent_successful_chain(self):
        system = TranscriptSystem(pem(self.other_ca) + pem(self.ca), pem(self.leaf))
        result = e.acquire_erp_trust(self.identity, owner=OWNER, system=system, now=self.now)
        self.assertEqual([call[0] for call in system.calls], ["s_client", "verify", "verify"])
        self.assertEqual(Path(result["installerTrust"]["caFiles"][0]).read_bytes(), pem(self.ca))

    def test_real_intermediate_chain_selects_system_root(self):
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Fixture intermediate")])
        intermediate = (x509.CertificateBuilder().subject_name(name).issuer_name(self.ca.subject).public_key(key.public_key())
                        .serial_number(x509.random_serial_number()).not_valid_before(self.now - timedelta(days=1)).not_valid_after(self.now + timedelta(days=5))
                        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
                        .add_extension(x509.KeyUsage(False, False, False, False, False, True, True, False, False), critical=True)
                        .sign(self.ca_key, hashes.SHA256()))
        leaf = make_leaf(self.leaf_key, intermediate, key, self.now)
        result = e.acquire_erp_trust(self.identity, owner=OWNER, system=TranscriptSystem(pem(self.ca), pem(leaf) + pem(intermediate)), now=self.now)
        self.assertEqual(Path(result["installerTrust"]["certificateFile"]).read_bytes(), pem(leaf) + pem(intermediate))
        self.assertEqual(Path(result["installerTrust"]["caFiles"][0]).read_bytes(), pem(self.ca))

    def test_refresh_is_new_snapshot_and_preserves_old_identity_and_trust(self):
        before = {name: (self.identity / name).read_bytes() for name in e.IDENTITY_FILES}
        first = e.acquire_erp_trust(self.identity, owner=OWNER, system=self.trust_system(), now=self.now)
        old = {path.name: path.read_bytes() for path in Path(first["snapshotDirectory"]).iterdir()}
        second = e.acquire_erp_trust(self.identity, owner=OWNER, system=self.trust_system(), now=self.now)
        self.assertNotEqual(first["snapshotDirectory"], second["snapshotDirectory"])
        self.assertEqual(old, {path.name: path.read_bytes() for path in Path(first["snapshotDirectory"]).iterdir()})
        self.assertEqual(before, {name: (self.identity / name).read_bytes() for name in e.IDENTITY_FILES})

    def test_bad_system_bundle_is_refused_before_snapshot_or_network(self):
        system = TranscriptSystem(pem(self.ca) + b"-----BEGIN PRIVATE KEY-----\nPRIVATE\n", pem(self.leaf))
        self.error("public_trust_unverified", e.acquire_erp_trust, self.identity, owner=OWNER, system=system)
        self.assertEqual(system.calls, [])
        self.assertEqual(list(self.identity.glob("erp-trust-*")), [])

    def test_certificate_bounds_and_duplicate_json_are_enforced(self):
        self.error("public_trust_unverified", e.parse_certificates, pem(self.ca) * 2, 2)
        self.error("public_trust_unverified", e.parse_certificates, b"x" * (256 * 1024 + 1), 4, transcript=True)
        self.error("invalid_public_spec", e.decode_json, b'{"schemaVersion":1,"schemaVersion":1}')
        self.error("invalid_public_spec", e.decode_json, b'{"schemaVersion":NaN}')
        self.error("invalid_public_spec", e.decode_json, b" " * 32769)

    def test_control_certificate_verifies_real_chain_and_preserves_every_identity_file(self):
        before = {p.name: p.read_bytes() for p in self.identity.iterdir()}
        system = TranscriptSystem(b"", b"")
        result = self.control_install(certificate_sha256=self.control_leaf.fingerprint(hashes.SHA256()).hex(),
                                      ca_sha256=self.ca.fingerprint(hashes.SHA256()).hex(), system=system)
        self.assertEqual(result["kind"], "router-tunnel-public-control-certificate")
        self.assertEqual(result["action"], "installed")
        for flag in ("activated", "keysRotated", "servicesStarted"):
            self.assertFalse(result[flag])
        self.assertEqual(result["csrSha256"], self.initial_report["controlTls"]["csrSha256"])
        self.assertEqual(result["controlTls"], {"tlsServerName": "control.example.test", "tlsCertificateFile": str(self.identity / "control.crt.pem"),
                         "tlsPrivateKeyFile": str(self.identity / "control.key.pem"), "tlsCaFile": str(self.identity / "control-ca.pem")})
        self.assertEqual((self.identity / "control.crt.pem").read_bytes(), pem(self.control_leaf))
        self.assertEqual((self.identity / "control-ca.pem").read_bytes(), pem(self.ca))
        for name in ("control.crt.pem", "control-ca.pem", "control-tls-receipt.json"):
            info = (self.identity / name).stat()
            self.assertEqual(stat.S_IMODE(info.st_mode), 0o600)
            self.assertEqual(info.st_nlink, 1)
        receipt = json.loads((self.identity / "control-tls-receipt.json").read_bytes())
        self.assertEqual(receipt["state"], "complete")
        self.assertEqual(before, {name: (self.identity / name).read_bytes() for name in before})
        e.identity_report(self.identity, owner=OWNER)
        self.assertEqual([call[0] for call in system.calls], ["verify"])
        for option in ("-no-CAfile", "-no-CApath", "-no-CAstore", "-trusted", "-verify_hostname"):
            self.assertIn(option, system.calls[0])
        self.assertNotIn(b"PRIVATE KEY", e.canonical(result))
        self.assertNotIn((self.identity / "l2tp-ipsec.psk").read_bytes().strip(), e.canonical(result))

    def test_identical_completed_control_certificate_repeat_writes_nothing(self):
        self.control_install()
        before = {str(p.relative_to(self.identity)): (p.read_bytes(), p.stat().st_mtime_ns) for p in self.identity.rglob("*") if p.is_file()}
        with mock.patch.object(e.Directory, "write", side_effect=AssertionError("must not write")), \
                mock.patch.object(e, "create_vpn_certificates", side_effect=AssertionError("must not rotate")):
            result = self.control_install()
        self.assertEqual(result["action"], "already_present")
        self.assertEqual(before, {str(p.relative_to(self.identity)): (p.read_bytes(), p.stat().st_mtime_ns) for p in self.identity.rglob("*") if p.is_file()})

    def test_control_certificate_wrong_key_fails_before_any_enrollment_file(self):
        issued = make_leaf(self.leaf_key, self.ca, self.ca_key, self.now, host="control.example.test")
        self.error("control_certificate_key_mismatch", e.install_control_certificate, self.identity, *self.control_inputs(issued), owner=OWNER)
        self.assertFalse((self.identity / "control-tls-receipt.json").exists())
        self.assertEqual(list(self.identity.glob("control-tls-stage-*")), [])

    def test_control_certificate_requires_exact_san_expiry_and_server_auth(self):
        for extra in ({"host": "wrong.example.test"}, {"host": "*.example.test"}, {"expired": True}, {"server_auth": False}):
            with self.subTest(extra=extra):
                leaf = make_leaf(self.control_key, self.ca, self.ca_key, self.now, **{"host": "control.example.test", **extra})
                self.error("public_trust_unverified", e.install_control_certificate, self.identity, *self.control_inputs(leaf), owner=OWNER)
                self.assertFalse((self.identity / "control.crt.pem").exists())
        self.assertEqual(list(self.identity.glob("control-tls-stage-*")), [])

    def test_control_certificate_rejects_bad_pins_and_non_certificate_data(self):
        for field in ("certificate_sha256", "ca_sha256"):
            self.error("certificate_pin_invalid", self.control_install, **{field: "not-a-digest"})
            self.error("certificate_pin_mismatch", self.control_install, **{field: "0" * 64})
        certificate, ca = self.control_inputs()
        certificate.write_bytes(pem(self.control_leaf) + b"PRIVATE DATA")
        self.error("public_trust_unverified", e.install_control_certificate, self.identity, certificate, ca, owner=OWNER)
        self.assertFalse((self.identity / "control.crt.pem").exists())

    def test_control_certificate_same_subject_wrong_ca_fails_real_openssl_verify(self):
        system = TranscriptSystem(b"", b"")
        self.error("public_trust_unverified", e.install_control_certificate, self.identity,
                   *self.control_inputs(ca=self.other_ca), owner=OWNER, system=system)
        self.assertEqual([call[0] for call in system.calls], ["verify"])
        self.assertFalse((self.identity / "control-tls-receipt.json").exists())
        self.assertFalse((self.identity / "control.crt.pem").exists())

    def test_control_certificate_rejects_unsafe_sources_without_modifying_identity(self):
        certificate, ca = self.control_inputs()
        link = self.root / "certificate-link.pem"
        link.symlink_to(certificate)
        self.error("unsafe_destination", e.install_control_certificate, self.identity, link, ca, owner=OWNER)
        link.unlink()
        os.link(ca, link)
        self.error("unsafe_destination", e.install_control_certificate, self.identity, certificate, ca, owner=OWNER)
        link.unlink()
        certificate.chmod(0o666)
        self.error("unsafe_destination", e.install_control_certificate, self.identity, certificate, ca, owner=OWNER)
        self.assertFalse((self.identity / "control.crt.pem").exists())

    def test_control_certificate_changed_csr_or_private_key_cannot_enroll(self):
        original = (self.identity / "control.csr.pem").read_bytes()
        (self.identity / "control.csr.pem").write_bytes(original + b"\n")
        self.error("identity_changed", self.control_install)
        (self.identity / "control.csr.pem").write_bytes(original)
        values = e.identity_material(self.identity, OWNER)[1]
        values["control.key.pem"] = e.pem_key(self.leaf_key)
        self.error("identity_changed", e._control_identity, PUBLIC, values)
        self.assertFalse((self.identity / "control.crt.pem").exists())

    def test_control_certificate_invalid_csr_signature_is_refused(self):
        values = e.identity_material(self.identity, OWNER)[1]
        csr = x509.load_pem_x509_csr(values["control.csr.pem"])
        der = bytearray(csr.public_bytes(serialization.Encoding.DER))
        der[-1] ^= 1
        values["control.csr.pem"] = x509.load_der_x509_csr(bytes(der)).public_bytes(serialization.Encoding.PEM)
        self.error("identity_changed", e._control_identity, PUBLIC, values)

    def test_control_certificate_concurrent_enrollment_stops_before_writes(self):
        with e.Directory(self.identity, OWNER) as directory:
            fcntl.flock(directory.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            try:
                self.error("certificate_enrollment_busy", self.control_install)
            finally:
                fcntl.flock(directory.fd, fcntl.LOCK_UN)
        self.assertFalse((self.identity / "control.crt.pem").exists())

    def test_control_certificate_partial_publication_is_preserved_and_not_replayed(self):
        real_publish = e._publish_control_file
        def interrupted(stage, directory, name):
            if name == "control-ca.pem":
                raise OSError("fixture publication interruption")
            return real_publish(stage, directory, name)
        with mock.patch.object(e, "_publish_control_file", side_effect=interrupted):
            with self.assertRaises(OSError):
                self.control_install()
        self.assertEqual((self.identity / "control.crt.pem").read_bytes(), pem(self.control_leaf))
        self.assertFalse((self.identity / "control-ca.pem").exists())
        self.assertEqual(json.loads((self.identity / "control-tls-receipt.json").read_bytes())["state"], "incomplete")
        self.error("control_certificate_incomplete", self.control_install)
        self.assertFalse((self.identity / "control-ca.pem").exists())
        e.identity_report(self.identity, owner=OWNER)

    def test_control_certificate_conflicting_publication_is_never_overwritten(self):
        real_publish = e._publish_control_file
        foreign = b"foreign protected certificate content\n"
        def collision(stage, directory, name):
            if name == "control-ca.pem":
                directory.write(name, foreign)
            return real_publish(stage, directory, name)
        with mock.patch.object(e, "_publish_control_file", side_effect=collision):
            self.error("control_certificate_conflict", self.control_install)
        self.assertEqual((self.identity / "control-ca.pem").read_bytes(), foreign)
        self.assertEqual(json.loads((self.identity / "control-tls-receipt.json").read_bytes())["state"], "incomplete")

    def test_control_certificate_complete_existing_mismatch_is_not_replaced(self):
        self.control_install()
        first = (self.identity / "control.crt.pem").read_bytes()
        other = make_leaf(self.control_key, self.ca, self.ca_key, self.now, host="control.example.test")
        self.error("control_certificate_conflict", e.install_control_certificate, self.identity, *self.control_inputs(other), owner=OWNER)
        self.assertEqual((self.identity / "control.crt.pem").read_bytes(), first)
        (self.identity / "control-ca.pem").write_bytes(pem(self.other_ca))
        self.error("control_certificate_conflict", self.control_install)

    def test_control_certificate_cli_dispatches_pinned_public_inputs(self):
        output = io.StringIO()
        with mock.patch.object(e.os, "geteuid", return_value=0), mock.patch.object(e, "install_control_certificate", return_value={"ok": True}) as install, redirect_stdout(output):
            self.assertEqual(e.main(["control-certificate", "--directory", "/fixture", "--certificate-file", "/issued.pem", "--ca-file", "/authority.pem",
                                    "--certificate-sha256", "a" * 64, "--ca-sha256", "b" * 64]), 0)
        install.assert_called_once_with(Path("/fixture"), Path("/issued.pem"), Path("/authority.pem"), certificate_sha256="a" * 64, ca_sha256="b" * 64)
        self.assertEqual(json.loads(output.getvalue()), {"ok": True})

    def test_cli_requires_root_before_reading_spec_or_mutating(self):
        output = io.StringIO()
        with mock.patch.object(e.os, "geteuid", return_value=1000), mock.patch.object(e, "protected_file", side_effect=AssertionError("must not read")), redirect_stdout(output):
            self.assertEqual(e.main(["init", "--spec", "/does-not-exist", "--directory", "/also-not-created"]), 1)
        self.assertEqual(json.loads(output.getvalue()), {"ok": False, "code": "host_privileges_required"})

    def test_commands_are_fixed_and_environment_does_not_inherit_credentials(self):
        actual = subprocess.Popen
        with mock.patch.object(e.subprocess, "Popen", wraps=actual) as process, mock.patch.dict(os.environ, {"SSLKEYLOGFILE": "/never-create", "HTTPS_PROXY": "http://private.invalid"}):
            result = e.OpenSSLSystem().run(["version"])
        self.assertEqual(result.returncode, 0)
        argv, options = process.call_args.args[0], process.call_args.kwargs
        self.assertEqual(argv, ["/usr/bin/openssl", "version"])
        self.assertTrue(options["close_fds"])
        self.assertTrue(options["start_new_session"])
        self.assertEqual(options["stdin"], subprocess.DEVNULL)
        self.assertEqual(options["env"], {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C", "OPENSSL_CONF": "/dev/null"})

    def test_command_deadline_is_not_extended(self):
        system = e.OpenSSLSystem(timeout=-1)
        with mock.patch.object(e.subprocess, "Popen", side_effect=AssertionError("must not execute")):
            self.error("trust_command_timeout", system.run, ["version"])

    def test_actual_command_output_limit_discards_unprinted_bytes(self):
        output = io.StringIO()
        with redirect_stdout(output):
            self.error("trust_command_output_limit", e.OpenSSLSystem().run, ["rand", str(256 * 1024 + 1)])
        self.assertEqual(output.getvalue(), "")

    def test_unexpected_exception_text_never_reaches_cli_output(self):
        output = io.StringIO()
        with mock.patch.object(e.os, "geteuid", return_value=0), mock.patch.object(e, "identity_report", side_effect=RuntimeError("PRIVATE_FIXTURE_VALUE")), redirect_stdout(output):
            self.assertEqual(e.main(["report", "--directory", "/fixture"]), 1)
        self.assertEqual(json.loads(output.getvalue()), {"ok": False, "code": "enrollment_failed"})

    def test_owner_wrapper_syntax_and_heredocs_parse_without_execution(self):
        path = ROOT / "scripts/router-tunnel-owner-enrollment.sh"
        subprocess.run(["/bin/bash", "-n", str(path)], check=True, capture_output=True)
        source = path.read_text()
        for label in ("CHECK_ARGS", "PY"):
            block = source.split("<<'" + label + "'\n", 1)[1].split("\n" + label + "\n", 1)[0]
            ast.parse(block)

    def test_owner_wrapper_invalid_arguments_stop_before_git_sudo_or_network(self):
        path = ROOT / "scripts/router-tunnel-owner-enrollment.sh"
        valid = ["a" * 40, "b" * 64, "fixture-host", "fixture-tenant", "vpn.example.test", "https://control.example.test:8443", "https://erp.example.test", str(ROOT)]
        cases = [[], ["not-a-commit", *valid[1:]], [*valid[:4], "https://bad.example.test", *valid[5:]],
                 [*valid[:4], "0.0.0.0", *valid[5:]], [*valid[:5], "https://user:password@control.example.test", *valid[6:]]]
        for arguments in cases:
            with self.subTest(arguments=arguments):
                # All mutable/network commands would be unavailable if reached.
                result = subprocess.run(["/bin/bash", str(path), *arguments], capture_output=True, timeout=5, env={"PATH": "/nonexistent", "LC_ALL": "C"})
                self.assertEqual(result.returncode, 2)
                self.assertNotIn(b"command not found", result.stderr)
                self.assertEqual(result.stdout, b"")


if __name__ == "__main__":
    unittest.main(verbosity=2)
