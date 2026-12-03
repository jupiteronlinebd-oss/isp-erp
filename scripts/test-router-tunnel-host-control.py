#!/usr/bin/env python3
"""Offline trust, persistence and failure-boundary tests; no real VPN/host calls."""
from copy import deepcopy
from contextlib import contextmanager
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
from unittest import mock

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("control", ROOT / "tools/router-tunnel-host/control.py")
control = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = control
spec.loader.exec_module(control)

NOW = 1800000000.125
PSK = "TEST_ONLY_SHARED_IPSEC_SECRET"
PASSWORD = "TEST_ONLY_ACCOUNT_PASSWORD_\u09ac\u09be\u0982\u09b2\u09be"
PUBKEY = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE="
CLIENTKEY = "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI="
PROFILE = "11111111-1111-4111-8111-111111111111"
GENERATION = "22222222-2222-4222-8222-222222222222"
NEXT_GENERATION = "33333333-3333-4333-8333-333333333333"


def assignment(tenant="fixture-tenant", namespace="fixture-a"):
    common = {"endpoint": "vpn.example.test"}
    return {"tenantId": tenant, "namespace": namespace, "pool": {"cidr": "10.44.1.0/24", "gateway": "10.44.1.1"}, "protocols": {
        "wireguard": {**common, "port": 51888, "serverPublicKey": PUBKEY},
        "l2tp": {**common, "port": 1701, "ipsecSecretSha256": hashlib.sha256(PSK.encode()).hexdigest()},
        "sstp": {**common, "port": 44443},
        "openvpn": {**common, "port": 11194, "openvpnTrustVerified": True, "clientCaSha256": "a" * 64,
                    "clientCertificateCommonNames": {"17": "fixture-router-17"}},
    }}


def profile(protocol="wireguard", tenant="fixture-tenant", router=17, address="10.44.1.2", generation=GENERATION):
    policy = assignment()["protocols"][protocol]
    value = {"schemaVersion": 1, "tenantId": tenant, "routerId": router, "profileId": PROFILE, "generation": generation,
             "pool": assignment()["pool"], "address": address, "routerOsVersion": "7.16.2 (stable)",
             "config": {"protocol": protocol, "endpoint": policy["endpoint"], "port": policy["port"], "interfaceName": "fixture-vpn",
                        "managementCidrs": ["10.44.1.0/24"], "serverPublicKey": PUBKEY if protocol == "wireguard" else "",
                        "clientCertificate": "fixture-client-cert" if protocol == "openvpn" else "", "keepalive": 25}}
    if protocol == "wireguard":
        value["clientPublicKey"] = CLIENTKEY
    else:
        value.update(username="TEST_ONLY_ACCOUNT_NAME", password=PASSWORD)
    if protocol == "l2tp":
        value["ipsecSecret"] = PSK
    return value


def public(value):
    return {key: deepcopy(value[key]) for key in control.PUBLIC_FIELDS}


def public_ca(*, ca=True, expired=False):
    """Public-only ephemeral certificate; no private fixture key is persisted."""
    now = datetime.now(timezone.utc)
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Synthetic bootstrap CA")])
    certificate = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(days=2))
        .not_valid_after(now + timedelta(days=-1 if expired else 2))
        .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True).sign(key, hashes.SHA256()))
    return {"pem": certificate.public_bytes(serialization.Encoding.PEM).decode("ascii"), "sha256": certificate.fingerprint(hashes.SHA256()).hex()}


class SimulatedCrash(BaseException):
    pass


class HostConfigTests(unittest.TestCase):
    """Real key/certificate parsing with owned temporary files, no host writes."""
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="tunnel-host-enrollment-fixture-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        request = Ed25519PrivateKey.from_private_bytes(bytes(range(32)))
        self.config = {"hostId": "fixture-host", "responseKeyId": "fixture-response",
            "responsePrivateKeyFile": str(self.owned_file("response.key", bytes(range(32, 64)))),
            "storageKeyFile": str(self.owned_file("storage.key", bytes(range(64, 96)))),
            "requestKeys": {"erp-key": {"publicKey": control.b64url(request.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)),
                "tenantIds": ["fixture-tenant"]}}, "assignments": {"fixture-tenant": assignment()},
            "listenAddress": "127.0.0.1", "listenPort": 18787, "localHttp": True,
            "stateDirectory": str(self.root / "not-created-state"), "nativeStateDirectory": str(self.root / "not-created-native"),
            "managementGateway": {"enabled": True, "maxStreams": 8, "maxPerRouter": 2}}
        # The production function always requests owner=0. Isolated tests may
        # run as a non-root QA user, so fixture ownership follows that user only.
        original = control._safe_file
        def read_fixture(path, *, private, owner=None, limit=control.MAX_BODY):
            self.assertEqual(owner, 0)
            self.assertTrue(path.is_relative_to(self.root))
            return original(path, private=private, owner=os.geteuid(), limit=limit)
        patcher = mock.patch.object(control, "_safe_file", side_effect=read_fixture)
        patcher.start()
        self.addCleanup(patcher.stop)

    def owned_file(self, name, contents):
        path = self.root / name
        path.write_bytes(contents)
        path.chmod(0o600)
        return path

    def tls(self, *, expired=False, wrong_key=False):
        now = datetime.now(timezone.utc)
        ca_key = ec.generate_private_key(ec.SECP256R1())
        ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Fixture control CA")])
        ca = (x509.CertificateBuilder().subject_name(ca_name).issuer_name(ca_name).public_key(ca_key.public_key())
              .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(days=3)).not_valid_after(now + timedelta(days=3))
              .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True).sign(ca_key, hashes.SHA256()))
        key = ec.generate_private_key(ec.SECP256R1())
        cert = (x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "control.example.test")]))
                .issuer_name(ca_name).public_key(key.public_key()).serial_number(x509.random_serial_number())
                .not_valid_before(now - timedelta(days=2)).not_valid_after(now + timedelta(days=-1 if expired else 2))
                .add_extension(x509.SubjectAlternativeName([x509.DNSName("control.example.test")]), critical=False)
                .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False).sign(ca_key, hashes.SHA256()))
        saved_key = ec.generate_private_key(ec.SECP256R1()) if wrong_key else key
        self.config.update(localHttp=False, listenAddress="0.0.0.0", tlsServerName="control.example.test",
            tlsCertificateFile=str(self.owned_file("control.pem", cert.public_bytes(serialization.Encoding.PEM))),
            tlsPrivateKeyFile=str(self.owned_file("control-key.pem", saved_key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))),
            tlsCaFile=str(self.owned_file("control-ca.pem", ca.public_bytes(serialization.Encoding.PEM))))

    def test_validation_reads_enrollment_without_creating_state_or_socket(self):
        before = {str(path) for path in self.root.rglob("*")}
        with mock.patch.object(control, "Controller", side_effect=AssertionError("No state creation")), mock.patch.object(control, "BoundedServer", side_effect=AssertionError("No socket bind")):
            result = control.validate_host_config(self.config)
        self.assertEqual(result.address, "127.0.0.1")
        self.assertTrue(result.local_http)
        self.assertIsNone(result.tls_context)
        self.assertEqual(result.request_keys["erp-key"].tenant_ids, frozenset({"fixture-tenant"}))
        self.assertEqual(before, {str(path) for path in self.root.rglob("*")})

    def test_unsafe_listener_and_invalid_key_scopes_are_rejected_before_state(self):
        variants = []
        for field, value in (("listenAddress", "0.0.0.0"), ("listenAddress", "224.0.0.1"), ("listenPort", True), ("hostId", "bad id")):
            item = deepcopy(self.config); item[field] = value; variants.append(item)
        for tenant_ids in ([], ["unassigned"], ["fixture-tenant", "fixture-tenant"], "fixture-tenant"):
            item = deepcopy(self.config); item["requestKeys"]["erp-key"]["tenantIds"] = tenant_ids; variants.append(item)
        item = deepcopy(self.config); item["managementGateway"]["maxStreams"] = 9; variants.append(item)
        item = deepcopy(self.config); item["storageKeyFile"] = item["responsePrivateKeyFile"]; variants.append(item)
        item = deepcopy(self.config)
        item["requestKeys"]["erp-key"]["publicKey"] = control.b64url(Ed25519PrivateKey.from_private_bytes(bytes(range(32, 64))).public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw))
        variants.append(item)
        for item in variants:
            with self.subTest(fields=tuple(item)), self.assertRaises((ValueError, control.ControlError)):
                control.validate_host_config(item)
        self.assertFalse(Path(self.config["stateDirectory"]).exists())
        self.assertFalse(Path(self.config["nativeStateDirectory"]).exists())

    def test_public_tls_requires_explicit_matching_valid_certificate_and_key(self):
        self.tls()
        result = control.validate_host_config(self.config)
        self.assertIsNotNone(result.tls_context)
        self.assertFalse(result.local_http)
        self.config["tlsServerName"] = "wrong.example.test"
        with self.assertRaises(ValueError):
            control.validate_host_config(self.config)
        self.config.pop("tlsServerName")
        with self.assertRaises(ValueError):
            control.validate_host_config(self.config)
        self.tls(expired=True)
        with self.assertRaises(ValueError):
            control.validate_host_config(self.config)
        self.tls(wrong_key=True)
        with self.assertRaises(ValueError):
            control.validate_host_config(self.config)
        self.assertFalse(Path(self.config["stateDirectory"]).exists())

    def test_owned_file_cannot_use_writable_or_symlink_ancestors(self):
        unsafe = self.root / "writable"
        unsafe.mkdir(mode=0o700)
        source = self.owned_file("writable/signing.key", bytes(range(32, 64)))
        self.config["responsePrivateKeyFile"] = str(source)
        unsafe.chmod(0o777)
        with self.assertRaises(ValueError):
            control.validate_host_config(self.config)
        unsafe.chmod(0o700)
        link = self.root / "aliased"
        link.symlink_to(unsafe, target_is_directory=True)
        self.config["responsePrivateKeyFile"] = str(link / "signing.key")
        with self.assertRaises(ValueError):
            control.validate_host_config(self.config)
        self.assertFalse(Path(self.config["stateDirectory"]).exists())

    def test_installer_enrollment_is_public_only_bounded_and_protected_before_state(self):
        self.tls()
        enrolled = self.config["assignments"]["fixture-tenant"]
        enrolled["installerTrust"] = {"origin": "https://control.example.test", "certificateFile": self.config["tlsCertificateFile"], "caFiles": [self.config["tlsCaFile"]]}
        control.validate_host_config(self.config)
        self.assertFalse(Path(self.config["stateDirectory"]).exists())
        baseline = deepcopy(enrolled["installerTrust"])
        for change in ({"origin": "http://control.example.test"}, {"origin": "https://control.example.test/path"}, {"origin": "https://user@control.example.test"},
                       {"caFiles": []}, {"caFiles": [self.config["tlsCaFile"]] * 3}, {"certificateFile": self.config["tlsPrivateKeyFile"]}):
            enrolled["installerTrust"] = {**baseline, **change}
            with self.assertRaises(ValueError):
                control.validate_host_config(self.config)
            self.assertFalse(Path(self.config["stateDirectory"]).exists())
        enrolled["installerTrust"] = baseline
        Path(self.config["tlsCaFile"]).chmod(0o666)
        with self.assertRaises(ValueError):
            control.validate_host_config(self.config)

    def test_receipted_installer_enrollment_is_bound_and_validated_before_state(self):
        self.tls()
        assignment = self.config["assignments"]["fixture-tenant"]
        chain = self.owned_file("erp-chain.pem", Path(self.config["tlsCertificateFile"]).read_bytes())
        ca = self.owned_file("erp-ca.pem", Path(self.config["tlsCaFile"]).read_bytes())
        moment = control.datetime.now(control.timezone.utc)
        receipt = {"schemaVersion": 1, "kind": "router-tunnel-public-trust", "state": "complete", "origin": "https://control.example.test",
                   "checkedAt": moment.isoformat(timespec="seconds").replace("+00:00", "Z"),
                   "files": {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in (chain, ca)}}
        receipt_path = self.owned_file("receipt.json", control.canonical(receipt))
        assignment["installerTrust"] = {"origin": receipt["origin"], "certificateFile": str(chain), "caFiles": [str(ca)], "receiptFile": str(receipt_path)}
        control.validate_host_config(self.config)
        self.assertFalse(Path(self.config["stateDirectory"]).exists())
        baseline = deepcopy(assignment["installerTrust"])
        for change in ({"receiptFile": str(self.root / "missing.json")}, {"receiptFile": None}, {"receiptFile": "relative/receipt.json"},
                       {"certificateFile": self.config["tlsCertificateFile"]}, {"caFiles": [self.config["tlsCaFile"]]}):
            assignment["installerTrust"] = {**baseline, **change}
            with self.subTest(change=change), self.assertRaises((ValueError, OSError)):
                control.validate_host_config(self.config)
        assignment["installerTrust"] = baseline
        for change in ({"state": "incomplete"}, {"origin": "https://other.example.test"},
                       {"files": {**receipt["files"], "erp-chain.pem": "0" * 64}}):
            receipt_path.write_bytes(control.canonical({**receipt, **change}))
            with self.subTest(change=change), self.assertRaises(ValueError):
                control.validate_host_config(self.config)
            self.assertFalse(Path(self.config["stateDirectory"]).exists())
        receipt_path.write_bytes(control.canonical(receipt))
        receipt_path.chmod(0o644)
        with self.assertRaises(ValueError):
            control.validate_host_config(self.config)


class FixtureAdapter:
    """Explicit offline side-effect/readback model, not a native capability test."""
    def __init__(self, clock):
        self.clock = clock
        self.prepares, self.retires, self.observes = [], [], []
        self.installed = {}
        self.supported = list(control.PROTOCOLS)
        self.prepare_mode = "normal"
        self.retire_mode = "normal"
        self.observation_change = lambda observation: observation
        self.block_entered = None
        self.block_release = None

    @staticmethod
    def key(profile):
        return profile["tenantId"], profile["profileId"], profile["generation"]

    def capabilities(self, assignment, router_id):
        return list(self.supported)

    def prepare(self, assignment, profile):
        self.prepares.append(deepcopy(profile))
        if self.block_entered:
            self.block_entered.set()
            if not self.block_release.wait(3):
                raise AssertionError("Fixture synchronization failed")
        if self.prepare_mode != "without_effect":
            self.installed[self.key(profile)] = deepcopy(profile)
        if self.prepare_mode == "crash_after_effect":
            raise SimulatedCrash()
        if self.prepare_mode == "error_after_effect":
            raise RuntimeError(PASSWORD)

    def retire(self, assignment, profile):
        self.retires.append(deepcopy(profile))
        if self.retire_mode != "without_effect":
            self.installed.pop(self.key(profile), None)
        if self.retire_mode == "crash_after_effect":
            raise SimulatedCrash()
        if self.retire_mode == "without_effect":
            raise control.AdapterError("native_command_failed")

    def observe(self, assignment, profile):
        self.observes.append(deepcopy(profile))
        state = "server_ready" if self.key(profile) in self.installed else "absent"
        observation = control.Observation(profile["tenantId"], profile["routerId"], profile["profileId"], profile["generation"], profile["address"],
                                          profile["config"]["protocol"], profile["configurationDigest"], state, control.iso_time(self.clock()), (), "verified")
        return self.observation_change(observation)


class ControlTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="tunnel-control-fixture-")
        self.addCleanup(self.tmp.cleanup)
        self.state = str(Path(self.tmp.name) / "state")
        self.now = NOW
        self.clock = lambda: self.now
        self.request_key = Ed25519PrivateKey.from_private_bytes(bytes(range(32)))
        self.response_key = Ed25519PrivateKey.from_private_bytes(bytes(range(32, 64)))
        self.storage_key = bytes(range(64, 96))
        self.assignments = {"fixture-tenant": assignment(), "second-tenant": assignment("second-tenant", "fixture-b")}
        self.adapter = FixtureAdapter(self.clock)
        self.counter = 0
        self.controllers = []
        self.addCleanup(self.close_all)
        self.host = self.make_controller()

    def close_all(self):
        for controller in self.controllers:
            controller.close()
        self.controllers.clear()

    def make_controller(self, **overrides):
        options = dict(host_id="fixture-host", response_key_id="host-key-1", response_private_key=self.response_key,
                       request_keys={"erp-key-1": control.TrustedKey(self.request_key.public_key(), frozenset({"fixture-tenant"})),
                                     "erp-key-2": control.TrustedKey(self.request_key.public_key(), frozenset({"second-tenant"}))},
                       assignments=self.assignments, state_directory=self.state, storage_key=self.storage_key,
                       adapter=self.adapter, clock=self.clock)
        options.update(overrides)
        result = control.Controller(**options)
        self.controllers.append(result)
        return result

    def request(self, operation, body, **overrides):
        self.counter += 1
        value = {"schemaVersion": 1, "hostId": "fixture-host", "keyId": "erp-key-1", "timestamp": control.iso_time(self.now),
                 "nonce": control.b64url(self.counter.to_bytes(16, "big")), "operation": operation,
                 "path": "/v1/router-tunnels/" + operation, "body": deepcopy(body)}
        value.update(overrides)
        value["signature"] = control.b64url(self.request_key.sign(control.canonical(value)))
        return value

    def send(self, operation, body, host=None, **overrides):
        request = self.request(operation, body, **overrides)
        return self.handle(request, host=host)

    def handle(self, request, host=None):
        result = (host or self.host).handle(control.canonical(request), request["path"])
        signed = {key: value for key, value in result.items() if key != "signature"}
        self.response_key.public_key().verify(control.unb64url(result["signature"], 64, 64), control.canonical(signed))
        expected = hashlib.sha256(control.canonical({key: value for key, value in request.items() if key != "signature"})).hexdigest()
        self.assertEqual(result["requestHash"], expected)
        self.assertEqual((result["nonce"], result["operation"], result["path"]), (request["nonce"], request["operation"], request["path"]))
        return result

    def test_signed_protocol_receipts_require_independent_matching_readback(self):
        for protocol in control.PROTOCOLS:
            with self.subTest(protocol=protocol):
                value = profile(protocol, generation=GENERATION)
                result = self.send("prepare", value)
                self.assertEqual(result["status"], 200)
                self.assertEqual(result["body"]["state"], "server_ready")
                self.assertEqual(result["body"]["transports"], [])
                self.assertEqual(self.adapter.prepares[-1], self.adapter.observes[-1])
                self.assertNotIn("password", json.dumps(result))
                self.assertNotIn("configurationDigest", result["body"])
                self.assertEqual(self.send("retire", public(value))["body"]["state"], "retired")
                # A new fixture state per subtest; never reactivate a tombstone.
                if protocol != control.PROTOCOLS[-1]:
                    self.close_all()
                    self.state = str(Path(self.tmp.name) / ("state-" + protocol))
                    self.host = self.make_controller()

    def test_node_health_is_signed_tenant_scoped_and_bound_without_router_identity(self):
        body = {"schemaVersion": 1, "tenantId": "fixture-tenant", "nodeId": "fixture-node", "configurationSha256": "d" * 64,
                "challenge": "fixture-probe-challenge-0123456789"}
        self.assertEqual(self.send("node-health", body)["body"]["code"], "node_enrollment_mismatch")
        self.host.assignments["fixture-tenant"]["nodeEnrollment"] = {"nodeId": body["nodeId"], "configurationSha256": body["configurationSha256"]}
        observations = []
        for protocol, setting in assignment()["protocols"].items():
            listeners = [{"transport": "udp" if protocol in ("wireguard", "l2tp") else "tcp", "port": setting["port"]}]
            if protocol == "l2tp":
                listeners += [{"transport": "udp", "port": 500}, {"transport": "udp", "port": 4500}]
            observations.append({"protocol": protocol, "ready": True, "code": "verified", "listeners": listeners,
                                 "sessions": {"active": 0, "observed": True, "basis": "recent-handshake-180s" if protocol == "wireguard" else "connected-session"}})
        self.adapter.node_health = mock.Mock(return_value=observations)
        reply = self.send("node-health", body)
        self.assertEqual(reply["status"], 200)
        self.assertTrue(reply["body"]["ready"])
        self.assertEqual(reply["body"]["challenge"], body["challenge"])
        self.assertEqual(reply["body"]["configurationSha256"], body["configurationSha256"])
        self.assertEqual(reply["body"]["hostId"], "fixture-host")
        self.assertNotIn("routerId", reply["body"])
        self.assertNotIn(PASSWORD, json.dumps(reply))
        self.assertEqual(self.adapter.node_health.call_count, 1)
        for change in ({"nodeId": "other-node"}, {"configurationSha256": "e" * 64}):
            self.assertEqual(self.send("node-health", {**body, **change})["body"]["code"], "node_enrollment_mismatch")
        for change in ({"schemaVersion": True}, {"routerId": 17}, {"challenge": "short"}):
            self.assertEqual(self.send("node-health", {**body, **change})["body"]["code"], "invalid_request")
        with self.assertRaises(control.ControlError) as denied:
            self.send("node-health", {**body, "tenantId": "second-tenant"})
        self.assertEqual(denied.exception.code, "tenant_not_authorized")
        self.assertEqual(self.adapter.node_health.call_count, 1, "Invalid bindings never call the native adapter")

    def test_node_health_rejects_invented_ports_secrets_or_session_observations(self):
        body = {"schemaVersion": 1, "tenantId": "fixture-tenant", "nodeId": "fixture-node", "configurationSha256": "d" * 64,
                "challenge": "fixture-probe-challenge-0123456789"}
        scoped = self.host.assignments["fixture-tenant"]
        scoped["protocols"] = {"wireguard": scoped["protocols"]["wireguard"]}
        scoped["nodeEnrollment"] = {"nodeId": body["nodeId"], "configurationSha256": body["configurationSha256"]}
        base = {"protocol": "wireguard", "ready": False, "code": "wireguard_identity_mismatch", "listeners": [{"transport": "udp", "port": 51888}],
                "sessions": {"active": None, "observed": False, "basis": "recent-handshake-180s"}}
        self.adapter.node_health = mock.Mock(return_value=[base])
        reply = self.send("node-health", body)
        self.assertEqual(reply["status"], 200); self.assertFalse(reply["body"]["ready"])
        variants = [{**base, "password": PASSWORD}, {**base, "listeners": [{"transport": "udp", "port": 1234}]},
                    {**base, "ready": True}, {**base, "sessions": {"active": 0, "observed": True, "basis": "recent-handshake-180s"}}]
        for item in variants:
            self.adapter.node_health.return_value = [item]
            result = self.send("node-health", body)
            self.assertEqual(result["body"]["code"], "adapter_unconfirmed")
            self.assertNotIn(PASSWORD, json.dumps(result))

    def test_native_request_context_spans_prepare_and_independent_readback_once(self):
        entered, active = [], []
        @contextmanager
        def deadline(seconds):
            entered.append(seconds)
            active.append(True)
            try:
                yield
            finally:
                active.pop()
        prepare, observe = self.adapter.prepare, self.adapter.observe
        def checked_prepare(*args):
            self.assertEqual(active, [True])
            return prepare(*args)
        def checked_observe(*args):
            self.assertEqual(active, [True])
            return observe(*args)
        self.adapter.request_context = deadline
        self.adapter.prepare, self.adapter.observe = checked_prepare, checked_observe
        self.assertEqual(self.send("prepare", profile())["status"], 200)
        self.assertEqual(entered, [10.0])
        self.assertEqual(active, [])

    def test_signature_host_scope_time_and_path_rejected_before_adapter(self):
        cases = [("host_mismatch", {"hostId": "wrong-host"}),
                 ("tenant_not_authorized", {"body": {"schemaVersion": 1, "tenantId": "second-tenant", "routerId": 17}}),
                 ("request_expired", {"timestamp": control.iso_time(self.now - 61)}),
                 ("request_expired", {"timestamp": control.iso_time(self.now + 6)})]
        base = {"schemaVersion": 1, "tenantId": "fixture-tenant", "routerId": 17}
        for code, overrides in cases:
            request = self.request("capabilities", overrides.get("body", base), **{k: v for k, v in overrides.items() if k != "body"})
            with self.assertRaises(control.ControlError) as failure:
                self.handle(request)
            self.assertEqual(failure.exception.code, code)
        tampered = self.request("prepare", profile())
        tampered["body"]["address"] = "10.44.1.3"
        with self.assertRaises(control.ControlError) as failure:
            self.handle(tampered)
        self.assertEqual(failure.exception.code, "invalid_signature")
        with self.assertRaises(control.ControlError):
            self.host.handle(control.canonical(self.request("prepare", profile())), "/v1/router-tunnels/status")
        self.assertEqual(self.adapter.prepares, [])
        self.assertEqual(self.host.db.execute("SELECT COUNT(*) FROM requests").fetchone()[0], 0)

    def test_canonical_wire_unicode_and_malformed_json(self):
        self.assertEqual(control.canonical({"z": "বাংলা", "a": [1, True, "\n\\\""]}), '{"a":[1,true,"\\n\\\\\\\""],"z":"বাংলা"}'.encode())
        for raw in (b'{"a":1,"a":2}', b'{"a":1.0}', b'{"a":NaN}', b'{"a":-0}', b'{"a":9007199254740992}', b'{"a":"\\ud800"}', b'[]', b'{"a":' + b'[' * 200):
            with self.subTest(raw=raw[:40]), self.assertRaises(control.ControlError):
                control.load_json(raw)
        with self.assertRaises(control.ControlError):
            control.load_json(b" " * (control.MAX_BODY + 1))

    def test_exact_nonce_replay_is_read_only_and_changed_content_is_rejected(self):
        request = self.request("prepare", profile())
        first = self.handle(request)
        self.now += 3
        repeated = self.handle(request)
        self.assertEqual(first["body"], repeated["body"])
        self.assertNotEqual(first["timestamp"], repeated["timestamp"])
        self.assertEqual(len(self.adapter.prepares), 1)
        self.assertEqual(len(self.adapter.observes), 1)
        changed = self.request("prepare", profile(address="10.44.1.3"), nonce=request["nonce"], timestamp=request["timestamp"])
        self.assertEqual(self.handle(changed)["body"]["code"], "replay_conflict")
        self.assertEqual(len(self.adapter.prepares), 1)

    def test_new_nonce_same_generation_reconciles_and_never_repeats_prepare(self):
        value = profile()
        self.assertEqual(self.send("prepare", value)["status"], 200)
        self.assertEqual(self.send("prepare", value)["status"], 200)
        self.assertEqual(len(self.adapter.prepares), 1)
        self.assertEqual(len(self.adapter.observes), 2)
        changed = deepcopy(value)
        changed["clientPublicKey"] = PUBKEY
        self.assertEqual(self.send("prepare", changed)["body"]["code"], "generation_conflict")

    def test_crash_after_effect_is_durable_across_reopen_and_only_observed(self):
        self.adapter.prepare_mode = "crash_after_effect"
        request = self.request("prepare", profile("sstp"))
        with self.assertRaises(SimulatedCrash):
            self.handle(request)
        self.assertEqual(self.host.db.execute("SELECT state FROM peers").fetchone()[0], "preparing")
        self.close_all()
        self.host = self.make_controller()
        self.assertEqual(self.handle(request)["body"]["code"], "request_unconfirmed")
        self.assertEqual(self.send("status", public(profile("sstp")))["body"]["state"], "server_ready")
        self.assertEqual(self.send("prepare", profile("sstp"))["body"]["state"], "server_ready")
        self.assertEqual(len(self.adapter.prepares), 1)
        self.assertEqual(self.adapter.observes[-1]["password"], PASSWORD)

    def test_command_success_without_readback_never_confirms_or_frees_reservation(self):
        self.adapter.prepare_mode = "without_effect"
        value = profile()
        result = self.send("prepare", value)
        self.assertEqual(result["body"]["code"], "adapter_unconfirmed")
        self.assertEqual(self.host.db.execute("SELECT state FROM peers").fetchone()[0], "unconfirmed")
        self.assertEqual(self.send("prepare", profile(generation=NEXT_GENERATION))["body"]["code"], "generation_conflict")
        self.assertEqual(len(self.adapter.prepares), 1)

    def test_observation_scope_digest_state_and_freshness_are_verified(self):
        self.assertEqual(self.send("prepare", profile())["status"], 200)
        cases = [("observation_mismatch", {"tenant_id": "second-tenant"}), ("observation_mismatch", {"router_id": 99}),
                 ("observation_mismatch", {"generation": NEXT_GENERATION}), ("observation_mismatch", {"configuration_digest": "0" * 64}),
                 ("observation_mismatch", {"transports": ("shell",)}), ("observation_stale", {"checked_at": control.iso_time(self.now - 91)}),
                 ("observation_stale", {"checked_at": control.iso_time(self.now + 6)}), ("adapter_unconfirmed", {"state": "unconfirmed"})]
        for expected, updates in cases:
            self.adapter.observation_change = lambda value, updates=updates: replace(value, **updates)
            self.assertEqual(self.send("status", public(profile()))["body"]["code"], expected)
            self.assertEqual(self.host.db.execute("SELECT state FROM peers").fetchone()[0], "unconfirmed")
        self.adapter.observation_change = lambda value: replace(value, state="connected", transports=("api", "api_ssl"), code="peer_connected")
        self.assertEqual(self.send("status", public(profile()))["body"]["transports"], ["api", "api_ssl"])

    def test_adapter_exception_text_never_escapes_and_readback_can_resolve_error(self):
        self.adapter.prepare_mode = "error_after_effect"
        result = self.send("prepare", profile("sstp"))
        self.assertEqual(result["status"], 200)
        self.assertNotIn("TEST_ONLY", json.dumps(result))
        self.adapter.observation_change = lambda _: (_ for _ in ()).throw(RuntimeError(PASSWORD))
        result = self.send("status", public(profile("sstp")))
        self.assertEqual(result["body"]["code"], "adapter_unconfirmed")
        self.assertNotIn("TEST_ONLY", json.dumps(result))

    def test_profiles_responses_and_indexes_do_not_persist_credentials_in_plaintext(self):
        self.assertEqual(self.send("prepare", profile("l2tp"))["status"], 200)
        for path in Path(self.state).iterdir():
            if path.is_file():
                raw = path.read_bytes()
                for secret in (PASSWORD, PSK, "TEST_ONLY_ACCOUNT_NAME", "fixture-tenant", "10.44.1.2"):
                    self.assertNotIn(secret.encode(), raw)
        row = self.host.db.execute("SELECT * FROM peers").fetchone()
        damaged = bytearray(row["profile_blob"])
        damaged[-1] ^= 1
        self.host.db.execute("UPDATE peers SET profile_blob=? WHERE peer_key=?", (bytes(damaged), row["peer_key"]))
        self.assertEqual(self.send("status", public(profile("l2tp")))["body"]["code"], "state_unavailable")
        with self.assertRaises(sqlite3.DatabaseError):
            self.host.db.execute("DELETE FROM audit")

    def test_router_address_and_account_fencing_allow_separate_tenant_namespace(self):
        self.assertEqual(self.send("prepare", profile("sstp"))["status"], 200)
        for value in (profile("sstp", generation=NEXT_GENERATION), profile("sstp", router=18), profile("sstp", router=18, address="10.44.1.3")):
            value["profileId"] = "44444444-4444-4444-8444-444444444444"
            self.assertEqual(self.send("prepare", value)["body"]["code"], "generation_conflict")
        other = profile("sstp", tenant="second-tenant")
        self.assertEqual(self.send("prepare", other, keyId="erp-key-2")["status"], 200)
        self.assertEqual(len(self.adapter.prepares), 2)

    def test_l2tp_shared_secret_and_openvpn_trust_cannot_be_silently_weakened(self):
        value = profile("l2tp")
        value["ipsecSecret"] = "DIFFERENT_TEST_ONLY_PSK"
        self.assertEqual(self.send("prepare", value)["body"]["code"], "l2tp_shared_psk_mismatch")
        self.host.assignments["fixture-tenant"]["protocols"]["openvpn"]["openvpnTrustVerified"] = False
        self.assertEqual(self.send("prepare", profile("openvpn"))["body"]["code"], "openvpn_trust_unverified")
        caps = self.send("capabilities", {"schemaVersion": 1, "tenantId": "fixture-tenant", "routerId": 17})
        self.assertNotIn("openvpn", caps["body"]["protocols"])
        self.assertEqual(self.adapter.prepares, [])

    def test_unknown_router_version_is_preserved_without_fabricated_identity(self):
        value = profile()
        value["routerOsVersion"] = None
        result = self.send("prepare", value)
        self.assertEqual(result["status"], 200)
        self.assertIsNone(self.adapter.prepares[-1]["routerOsVersion"])
        changed = public(value)
        changed["routerOsVersion"] = "7.19.1"
        self.assertEqual(self.send("status", changed)["body"]["code"], "generation_conflict")
        self.assertEqual(self.send("status", public(value))["status"], 200)
        old = profile(router=18, address="10.44.1.3", generation=NEXT_GENERATION)
        old["routerOsVersion"] = "6.49.18"
        self.assertEqual(self.send("prepare", old)["body"]["code"], "routeros_identity_required")

    def test_password_tls_requires_explicit_policy_and_never_downgrades_selected_certificate(self):
        value = profile("openvpn")
        value["config"]["clientCertificate"] = ""
        setting = self.host.assignments["fixture-tenant"]["protocols"]["openvpn"]
        self.assertEqual(self.send("prepare", value)["body"]["code"], "openvpn_trust_unverified")
        setting.update(allowPasswordTls=True, openvpnTrustVerified=False)
        setting.pop("clientCertificateCommonNames")
        caps = self.send("capabilities", {"schemaVersion": 1, "tenantId": "fixture-tenant", "routerId": 17})
        self.assertIn("openvpn", caps["body"]["protocols"])
        selected = profile("openvpn")
        self.assertEqual(self.send("prepare", selected)["body"]["code"], "openvpn_trust_unverified")
        self.assertEqual(self.adapter.prepares, [])
        self.assertEqual(self.send("prepare", value)["status"], 200)
        self.assertEqual(self.adapter.prepares[-1]["config"]["clientCertificate"], "")

    def test_declared_openvpn_compatibility_is_separate_from_observed_version(self):
        value = profile("openvpn")
        value["routerOsVersion"] = None
        self.assertEqual(self.send("prepare", value)["body"]["code"], "openvpn_version_incompatible")
        value["config"]["openvpnCompatibility"] = "routeros7"
        contradiction = deepcopy(value)
        contradiction["routerOsVersion"] = "6.49.18"
        self.assertEqual(self.send("prepare", contradiction)["body"]["code"], "openvpn_version_incompatible")
        self.assertEqual(self.adapter.prepares, [])
        self.assertEqual(self.send("prepare", value)["status"], 200)
        prepared = self.adapter.prepares[-1]
        self.assertIsNone(prepared["routerOsVersion"])
        self.assertEqual(prepared["config"]["openvpnCompatibility"], "routeros7")
        omitted = public(value)
        omitted["config"].pop("openvpnCompatibility")
        self.assertEqual(self.send("status", omitted)["body"]["code"], "generation_conflict")
        for protocol in ("wireguard", "l2tp", "sstp"):
            wrong = profile(protocol)
            wrong["config"]["openvpnCompatibility"] = "routeros7"
            self.assertEqual(self.send("prepare", wrong)["body"]["code"], "invalid_profile")

    def test_legacy_sha1_listener_accepts_explicit_v7_choice_without_downgrading_modern_profiles(self):
        self.host.assignments["fixture-tenant"]["protocols"]["openvpn"]["auth"] = "SHA1"
        value = profile("openvpn")
        self.assertEqual(self.send("prepare", value)["body"]["code"], "openvpn_version_incompatible", "An omitted legacy field retains observed v7 modern semantics")
        value["config"]["openvpnCompatibility"] = "routeros7"
        self.assertEqual(self.send("prepare", value)["body"]["code"], "openvpn_version_incompatible")
        self.assertEqual(self.host.db.execute("SELECT COUNT(*) FROM peers").fetchone()[0], 0, "Listener mismatch fails before prepare_intent")
        self.assertEqual(self.adapter.prepares, [])
        value["config"]["openvpnCompatibility"] = "routeros6"
        self.assertEqual(self.send("prepare", value)["status"], 200)
        self.assertTrue(self.adapter.prepares[-1]["routerOsVersion"].startswith("7."))
        self.assertEqual(self.adapter.prepares[-1]["config"]["openvpnCompatibility"], "routeros6")

    def test_private_l2tp_enrollment_is_exact_scoped_read_only_and_encrypted_at_rest(self):
        source = profile("l2tp")
        query = {key: deepcopy(source[key]) for key in ("schemaVersion", "tenantId", "routerId", "profileId", "generation", "pool")}
        query.update(protocol="l2tp", endpoint=source["config"]["endpoint"], port=1701)
        reads = []
        self.adapter.l2tp_enrollment = lambda assignment, router_id: reads.append((assignment["tenantId"], router_id)) or PSK
        for change in ({"pool": {**query["pool"], "gateway": "10.44.1.8"}}, {"endpoint": "foreign.example.test"}, {"port": 1702}, {"password": PASSWORD}):
            self.assertNotEqual(self.send("enrollment", {**query, **change})["status"], 200)
        self.assertEqual(reads, [])
        request = self.request("enrollment", query)
        result = self.handle(request)
        self.assertEqual(result["status"], 200)
        self.assertEqual(result["body"], {**query, "ipsecSecret": PSK, "checkedAt": control.iso_time(self.now)})
        self.assertEqual(self.handle(request), result, "An exact replay returns the authenticated encrypted stored reply")
        self.assertEqual(reads, [("fixture-tenant", 17)])
        self.assertEqual(self.adapter.prepares, [])
        self.assertEqual(self.adapter.retires, [])
        self.assertEqual(self.host.db.execute("SELECT COUNT(*) FROM peers").fetchone()[0], 0)
        capabilities = self.send("capabilities", {"schemaVersion": 1, "tenantId": "fixture-tenant", "routerId": 17})
        self.assertNotIn(PSK, json.dumps(capabilities))
        for path in Path(self.state).rglob("*"):
            if path.is_file():
                self.assertNotIn(PSK.encode(), path.read_bytes(), "Enrollment replies use encrypted persistence")
        self.adapter.l2tp_enrollment = lambda *_: "WRONG_TEST_ONLY_SECRET"
        refusal = self.send("enrollment", query)
        self.assertEqual(refusal["body"]["code"], "enrollment_unavailable")
        self.assertNotIn("WRONG_TEST_ONLY_SECRET", json.dumps(refusal))

    def test_capability_public_trust_has_real_fingerprints_exact_listener_and_no_secret_fields(self):
        ca = public_ca()
        assignment = self.host.assignments["fixture-tenant"]
        assignment["installerTrust"] = {"origin": "https://erp.example.test"}
        assignment["protocols"]["openvpn"]["auth"] = "SHA1"
        metadata = {"installerTrust": {"origin": "https://erp.example.test", "certificates": [ca]}, "listeners": []}
        for protocol, setting in assignment["protocols"].items():
            item = {"protocol": protocol, "endpoint": setting["endpoint"], "port": setting["port"]}
            if protocol == "wireguard":
                item["serverPublicKey"] = setting["serverPublicKey"]
            if protocol in ("sstp", "openvpn"):
                item["serverTrust"] = {"certificates": [ca]}
            if protocol == "openvpn":
                item.update(openvpnCompatibility="routeros6", auth="SHA1", allowPasswordTls=False)
            metadata["listeners"].append(item)
        self.adapter.capability_metadata = lambda *_: deepcopy(metadata)
        query = {"schemaVersion": 1, "tenantId": "fixture-tenant", "routerId": 17}
        good = self.send("capabilities", query)
        self.assertEqual(good["status"], 200)
        self.assertEqual(good["body"]["installerTrust"]["certificates"][0]["sha256"], ca["sha256"])
        self.assertEqual(next(item for item in good["body"]["listeners"] if item["protocol"] == "openvpn")["auth"], "SHA1")
        self.assertNotIn(PSK, json.dumps(good))
        baseline = deepcopy(metadata)
        mutations = [lambda item: item["installerTrust"].update(origin="https://foreign.example.test"),
            lambda item: item["installerTrust"]["certificates"][0].update(sha256="0" * 64),
            lambda item: item["listeners"][0].update(serverPublicKey=CLIENTKEY),
            lambda item: item["listeners"][1].update(ipsecSecret=PSK),
            lambda item: item["installerTrust"].update(certificates=[public_ca(expired=True)]),
            lambda item: item["installerTrust"].update(certificates=[public_ca(ca=False)]),
            lambda item: item["installerTrust"]["certificates"][0].update(pem=ca["pem"] + "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n")]
        for mutate in mutations:
            metadata = deepcopy(baseline)
            mutate(metadata)
            refusal = self.send("capabilities", query)
            self.assertEqual(refusal["body"]["code"], "bootstrap_trust_unverified")
            self.assertNotIn(PSK, json.dumps(refusal))
            self.assertNotIn("PRIVATE KEY", json.dumps(refusal))
        self.assertEqual(self.adapter.prepares, [])

    def test_unsafe_native_account_is_rejected_before_reserving_a_generation(self):
        for name in ("name with space", "name;reload", "..", "\u09a8\u09be\u09ae"):
            value = profile("sstp")
            value["username"] = name
            self.assertEqual(self.send("prepare", value)["body"]["code"], "invalid_tunnel_account")
        self.assertEqual(self.adapter.prepares, [])
        self.assertEqual(self.host.db.execute("SELECT COUNT(*) FROM peers").fetchone()[0], 0)
        value = profile("sstp")
        value["username"] = "r" + "a" * 127
        value["password"] = "p" * 256
        self.assertEqual(self.send("prepare", value)["status"], 200)

    def test_capabilities_are_adapter_observations_and_no_protocol_is_invented(self):
        self.adapter.supported = []
        query = {"schemaVersion": 1, "tenantId": "fixture-tenant", "routerId": 17}
        self.assertEqual(self.send("capabilities", query)["body"]["protocols"], [])
        self.assertEqual(self.send("prepare", profile())["body"]["code"], "protocol_not_available")
        self.adapter.supported = ["arbitrary-root-command"]
        self.assertEqual(self.send("capabilities", query)["body"]["code"], "adapter_unconfirmed")
        self.assertEqual(self.adapter.prepares, [])

    def test_status_accepts_no_credentials_and_no_changed_configuration(self):
        self.assertEqual(self.send("prepare", profile("sstp"))["status"], 200)
        value = public(profile("sstp"))
        value["password"] = PASSWORD
        self.assertEqual(self.send("status", value)["body"]["code"], "invalid_profile")
        value = public(profile("sstp"))
        value["config"]["endpoint"] = "wrong.example.test"
        self.assertEqual(self.send("status", value)["body"]["code"], "generation_conflict")
        value = public(profile("sstp"))
        value["routerOsVersion"] = "7.17"
        self.assertEqual(self.send("retire", value)["body"]["code"], "generation_conflict")
        self.assertEqual(self.adapter.retires, [])

    def test_assignment_change_is_not_a_way_to_retarget_an_existing_generation(self):
        self.assertEqual(self.send("prepare", profile())["status"], 200)
        self.host.assignments["fixture-tenant"]["namespace"] = "different-namespace"
        self.assertEqual(self.send("retire", public(profile()))["body"]["code"], "assignment_changed")
        self.assertEqual(self.adapter.retires, [])

    def test_retirement_unknown_keeps_reservation_and_status_reconciles_without_mutation(self):
        value = profile()
        self.assertEqual(self.send("prepare", value)["status"], 200)
        self.adapter.retire_mode = "without_effect"
        self.assertEqual(self.send("retire", public(value))["body"]["code"], "native_command_failed")
        self.assertEqual(self.send("prepare", profile(generation=NEXT_GENERATION))["body"]["code"], "generation_conflict")
        self.assertEqual(self.send("retire", public(value))["body"]["code"], "retirement_unconfirmed")
        self.assertEqual(len(self.adapter.retires), 1)
        self.adapter.installed.clear()
        receipt = self.send("status", public(value))["body"]
        self.assertEqual(receipt["state"], "retired")
        self.assertEqual(receipt["profileId"], value["profileId"])
        self.assertEqual(self.send("prepare", profile(generation=NEXT_GENERATION))["status"], 200)
        self.assertEqual(self.send("prepare", value)["body"]["code"], "generation_retired")
        self.now += 3600
        repeat = self.send("retire", public(value))["body"]
        self.assertTrue(repeat["alreadyRetired"])
        self.assertEqual(repeat["checkedAt"], receipt["checkedAt"])
        self.assertEqual(len(self.adapter.retires), 1)

    def test_retirement_crash_then_reopen_only_reads_actual_absence(self):
        value = profile("sstp")
        self.assertEqual(self.send("prepare", value)["status"], 200)
        self.adapter.retire_mode = "crash_after_effect"
        with self.assertRaises(SimulatedCrash):
            self.send("retire", public(value))
        self.close_all()
        self.host = self.make_controller()
        self.assertEqual(self.send("status", public(value))["body"]["state"], "retired")
        self.assertEqual(len(self.adapter.retires), 1)
        self.assertEqual(self.adapter.observes[-1]["password"], PASSWORD)

    def test_concurrent_process_controller_cannot_dispatch_during_other_mutation(self):
        other = self.make_controller()
        self.adapter.block_entered, self.adapter.block_release = threading.Event(), threading.Event()
        result = []
        thread = threading.Thread(target=lambda: result.append(self.send("prepare", profile())))
        thread.start()
        self.assertTrue(self.adapter.block_entered.wait(2))
        try:
            self.assertEqual(self.send("prepare", profile(), host=other)["body"]["code"], "host_busy")
        finally:
            self.adapter.block_release.set()
            thread.join(3)
        self.assertFalse(thread.is_alive())
        self.assertEqual(result[0]["status"], 200)
        self.assertEqual(len(self.adapter.prepares), 1)

    def test_private_state_permissions_symlinks_and_namespace_overlap_fail_closed(self):
        linked = Path(self.tmp.name) / "linked"
        linked.symlink_to(self.state, target_is_directory=True)
        with self.assertRaises(ValueError):
            self.make_controller(state_directory=str(linked))
        public_state = Path(self.tmp.name) / "insecure"
        public_state.mkdir(mode=0o755)
        with self.assertRaises(ValueError):
            self.make_controller(state_directory=str(public_state))
        duplicate = deepcopy(self.assignments)
        duplicate["second-tenant"]["namespace"] = duplicate["fixture-tenant"]["namespace"]
        with self.assertRaises(ValueError):
            self.make_controller(assignments=duplicate)

    def test_http_surface_enforces_signed_post_and_body_bounds(self):
        server = control.BoundedServer(("127.0.0.1", 0), control.handler_for(self.host))
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        try:
            connection = http.client.HTTPConnection(*server.server_address, timeout=2)
            connection.request("GET", "/v1/router-tunnels/capabilities")
            response = connection.getresponse()
            self.assertEqual(response.status, 405)
            response.read()
            connection.close()
            request = self.request("capabilities", {"schemaVersion": 1, "tenantId": "fixture-tenant", "routerId": 17})
            connection = http.client.HTTPConnection(*server.server_address, timeout=2)
            connection.request("POST", request["path"], body=control.canonical(request), headers={"Content-Type": "application/json"})
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            self.assertIn("signature", json.loads(response.read()))
            connection.close()
            connection = http.client.HTTPConnection(*server.server_address, timeout=2)
            connection.request("POST", request["path"], body=b"{}", headers={"Content-Type": "application/json", "Content-Length": str(control.MAX_BODY + 1)})
            response = connection.getresponse()
            self.assertEqual(response.status, 400)
            response.read()
            connection.close()
        finally:
            server.shutdown()
            server.server_close()
            thread.join(2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
