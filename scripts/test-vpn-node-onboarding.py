#!/usr/bin/env python3
"""Offline source pins, real identity/CSR/certificate signatures, and host gates.

No package install, service, firewall or remote HTTP mutation is performed.
Only owned temporary fixtures and real offline OpenSSL verification are used.
"""
import argparse
import base64
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

REPO = Path(__file__).resolve().parents[1]
SOURCE = REPO / 'tools/router-tunnel-host'
spec = importlib.util.spec_from_file_location('node_onboard_test_subject', SOURCE / 'onboard.py')
onboard = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = onboard
spec.loader.exec_module(onboard)
NODE = '11111111-2222-4333-8444-555555555555'
TOKEN = base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip('=')
ORIGIN = 'https://erp.fixture.invalid'


def public(key):
    return base64.urlsafe_b64encode(key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)).decode().rstrip('=')


def certificate(name, key, ca_key=None, ca=None, *, uri=None, is_ca=False):
    now = datetime.now(timezone.utc)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    builder = (x509.CertificateBuilder().subject_name(subject).issuer_name(ca.subject if ca else subject).public_key(key)
               .serial_number(x509.random_serial_number()).not_valid_before(now-timedelta(minutes=5)).not_valid_after(now+timedelta(days=2))
               .add_extension(x509.BasicConstraints(ca=is_ca, path_length=None), critical=True))
    if not is_ca:
        sans = [x509.DNSName(name)] + ([x509.UniformResourceIdentifier(uri)] if uri else [])
        builder = builder.add_extension(x509.SubjectAlternativeName(sans), critical=False).add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH, ExtendedKeyUsageOID.CLIENT_AUTH]), critical=False)
    return builder.sign(ca_key, hashes.SHA256())


def pem(cert):
    return cert.public_bytes(serialization.Encoding.PEM).decode()


def fixture_node():
    connection = {'vpnEndpoint': 'vpn.fixture.invalid', 'publicAddress': '8.8.4.1', 'controlOrigin': 'https://control.fixture.invalid:8443', 'controlPort': 8443,
                  'allowedPorts': [{'protocol': p, 'transport': 'udp' if p in ('wireguard', 'l2tp_ike', 'l2tp_nat_t') else 'tcp', 'port': port}
                                   for p, port in zip(onboard.PROTOCOLS, (51820, 500, 4500, 443, 1194, 8443))],
                  'subnetCidr': '10.40.1.0/24', 'gateway': '10.40.1.1', 'hostId': 'fixture-host', 'namespace': 'jrt-fixture'}
    checksum = hashlib.sha256(json.dumps(connection, separators=(',', ':')).encode()).hexdigest()
    return {'id': NODE, 'name': 'Synthetic fixture node', 'tenantId': 'fixture-tenant', 'revision': 2, 'configurationRevision': 1,
            'configurationSha256': checksum, 'lifecycle': 'enrolling', 'enrollment': None, 'health': None,
            'createdAt': onboard.timestamp(), 'updatedAt': onboard.timestamp(), **connection}


class FixtureSystem(onboard.System):
    def __init__(self, test):
        self.test = test
        self.calls = []
        self.reports = []
        self.node = fixture_node()
        shipped = sorted(SOURCE.glob('*.py'))
        test.assertEqual({item.name for item in shipped}, onboard.FILES, 'The TS source exporter ships every host .py; bootstrap must accept exactly that complete bundle')
        self.bundle = json.dumps({'schemaVersion': 1, 'files': [{'path': item.name, 'sha256': onboard.digest(item.read_bytes()), 'content': item.read_text()} for item in shipped]}, separators=(',', ':')).encode() + b'\n'
        self.bundle_sha = onboard.digest(self.bundle)
        self.request_signer = ed25519.Ed25519PrivateKey.generate()
        self.ca_key = ec.generate_private_key(ec.SECP256R1())
        self.ca = certificate('Fixture tenant CA', self.ca_key.public_key(), self.ca_key, is_ca=True)
        self.error = None
        self.report_failure = False
        self.consumed = False
        self.transport_certificate = None

    def request(self, origin, route, payload, *, limit=onboard.MAX_REPORT):
        self.test.assertEqual(origin, ORIGIN)
        self.calls.append(('http', route, payload))
        if route.startswith('/downloads/'):
            return self.bundle
        if route.endswith('/host-report'):
            if self.report_failure:
                onboard.fail('erp_tls_or_network_unavailable')
            unsigned = {k: v for k, v in payload.items() if k != 'signature'}
            signature = base64.urlsafe_b64decode(payload['signature'] + '==')
            response = ed25519.Ed25519PublicKey.from_public_bytes(base64.urlsafe_b64decode(self.node['enrollment']['responsePublicKey'] + '='))
            response.verify(signature, onboard.canonical(unsigned))
            self.test.assertNotIn(TOKEN, json.dumps(payload))
            self.test.assertEqual(set(payload['report']), {'kind', 'state', 'code', 'directory', 'dependencyPlanSha256', 'packages', 'applyCommand', 'stages', 'activated', 'productionTunnelsVerified'})
            self.reports.append(deepcopy(payload))
            return b'{"ok":true,"stored":true}'
        self.test.assertEqual(route, '/api/network/vpn-nodes/enroll')
        self.test.assertEqual(payload['token'], TOKEN)
        self.test.assertEqual(payload['nodeId'], NODE)
        self.test.assertEqual(payload['revision'], 2)
        if payload.get('phase') == 'prepare':
            return onboard.canonical({'ok': True, 'schemaVersion': 1, 'node': self.node, 'observedPublicAddress': '1.1.1.1', 'externalIngressVerified': False})
        self.test.assertFalse(self.consumed, 'One-time enrollment is not silently replayed')
        self.consumed = True
        csr = x509.load_pem_x509_csr(payload['csrPem'].encode())
        self.test.assertTrue(csr.is_signature_valid)
        uri = 'urn:erp:vpn:fixture-tenant:' + NODE + ':' + self.node['configurationSha256']
        issued = certificate('control.fixture.invalid', csr.public_key(), self.ca_key, self.ca, uri=uri)
        value = {'enrolledAt': onboard.timestamp(), 'requestKeyId': 'erp-request-fixture', 'requestPublicKey': public(self.request_signer),
                 'responseKeyId': payload['responseKeyId'], 'responsePublicKey': payload['responsePublicKey'], 'wireguardPublicKey': payload['wireguardPublicKey'],
                 'csrPem': payload['csrPem'].rstrip(), 'csrSha256': onboard.digest(csr.public_bytes(serialization.Encoding.DER)),
                 'certificatePem': pem(issued), 'certificateSha256': issued.fingerprint(hashes.SHA256()).hex(),
                 'caPem': pem(self.ca), 'caSha256': self.ca.fingerprint(hashes.SHA256()).hex(),
                 'certificateExpiresAt': (datetime.now(timezone.utc)+timedelta(days=1)).isoformat(timespec='milliseconds').replace('+00:00', 'Z')}
        self.node = {**self.node, 'revision': 3, 'enrollment': value}
        return onboard.canonical({'ok': True, 'schemaVersion': 1, 'node': self.node, 'enrollment': value, 'observedPublicAddress': '1.1.1.1', 'externalIngressVerified': False})

    def kernel(self, arguments):
        if arguments == ['address', 'show']:
            return [{'ifname': 'eth0', 'addr_info': [{'local': '10.0.1.157', 'family': 'inet', 'scope': 'global'}]}]
        self.test.assertEqual(arguments, ['route', 'show', 'table', 'all'])
        return [{'dst': 'default', 'dev': 'eth0', 'gateway': '10.0.1.1', 'metric': 100}, {'dst': '10.0.1.0/24', 'dev': 'eth0'}, {'dst': '172.18.0.0/16', 'dev': 'docker0'}]

    def dns(self, hostname):
        self.test.assertEqual(hostname, self.node['vpnEndpoint'])
        return [self.node['publicAddress']]

    def command(self, arguments, **options):
        self.calls.append(('command', arguments))
        self.test.assertEqual(arguments[:3], ['/usr/bin/python3', '-I', '-B'])
        program = Path(arguments[3]).stem
        if self.error == program:
            return 1, b'', b'{"code":"package_directory_requires_review","directoryConflicts":[]}'
        if program == 'dependencies' and arguments[4] == 'plan':
            bundle = Path(arguments[6]);bundle.mkdir(mode=0o700)
            plan = {'newPackages': [{'name': 'fixture-package', 'version': '1.2.3-1', 'architecture': 'arm64', 'sha256': 'a'*64, 'bytes': 123,
                                    'url': 'https://ports.ubuntu.com/ubuntu-ports/pool/main/f/fixture.deb',
                                    'review': {'maintainerScripts': {'postinst': 'b'*64, 'triggers': 'c'*64}, 'units': ['fixture-vpn.service'], 'initScripts': [],
                                               'existingDirectories': [], 'preservedDirectoryDifferences': []}}],
                    'platform': {'id': 'ubuntu', 'versionId': '24.04', 'architecture': 'arm64'}, 'serviceMasks': ['fixture-vpn.service']}
            onboard.write_file(bundle / 'plan.json', onboard.canonical(plan))
            return 0, onboard.canonical({'plan': plan, 'planSha256': onboard.digest(onboard.canonical(plan))}), b''
        if program == 'dependencies' and arguments[4] == 'apply':
            self.test.assertEqual(arguments[5], '--bundle');self.test.assertEqual(arguments[7], '--approve-sha256')
            return 0, b'{"kind":"router-tunnel-dependencies"}', b''
        if program == 'firewall':
            self.test.assertEqual(arguments[4:], ['probe', '--execute-isolated-probe'])
            return 0, b'{"hostFilterMutation":false}', b''
        if program == 'installer':
            self.test.assertIn(arguments[4], ['plan', 'apply'])
            self.test.assertEqual(arguments[5], '--config')
            return 0, b'{"installed":true,"productionTunnelsVerified":false}', b''
        self.test.fail('Unexpected host command ' + str(arguments))


class OnboardingTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='vpn-node-test-', dir=str(Path(tempfile.gettempdir()).resolve()))
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.system = FixtureSystem(self)
        self.addCleanup(self.clear_modules)
        self.clear_modules()
        for name, value in [('ROOT', self.root / 'reviews'), ('IDENTITY_ROOT', self.root / 'identities'), ('LEGACY_IDENTITY', self.root / 'legacy'),
                            ('DEPENDENCY_MANIFEST', self.root / 'dependency-manifest.json'), ('INSTALL_ROOT', self.root / 'existing-installation'), ('CONTROLLER_UNIT', self.root / 'existing.service')]:
            patcher = mock.patch.object(onboard, name, value);patcher.start();self.addCleanup(patcher.stop)
        actual_module = onboard.module
        def load(directory, name):
            value = actual_module(directory, name)
            if name == 'enrollment' and not getattr(value, '_onboarding_fixture', False):
                original_trust = value.acquire_erp_trust
                class OfflineOpenSSL(value.OpenSSLSystem):
                    def run(self, args):
                        # Actual offline verification; the executor exposes
                        # system file ownership through its non-root namespace.
                        self_outer.assertEqual(args[0], 'verify')
                        result = subprocess.run(['/usr/bin/openssl', *args], capture_output=True, timeout=10, check=False)
                        return value.CommandResult(result.returncode, result.stdout)
                self_outer = self
                value.OpenSSLSystem = OfflineOpenSSL
                ca_key = ec.generate_private_key(ec.SECP256R1())
                ca = certificate('Fixture ERP CA', ca_key.public_key(), ca_key, is_ca=True)
                server_key = ec.generate_private_key(ec.SECP256R1())
                server = certificate('erp.fixture.invalid', server_key.public_key(), ca_key, ca)
                class TrustFixture(value.OpenSSLSystem):
                    def trust_bundle(self):
                        return pem(ca).encode()
                    def run(self, args):
                        if args[0] == 's_client':
                            return value.CommandResult(0, (pem(server)+pem(ca)).encode())
                        return super().run(args)
                value.acquire_erp_trust = lambda location, **kwargs: original_trust(location, system=TrustFixture(), **kwargs)
                value._onboarding_fixture = True
            if name == 'control' and os.geteuid() != 0 and not getattr(value, '_onboarding_fixture', False):
                original_safe = value._safe_file
                def safe(path, **kwargs):
                    self.assertEqual(kwargs.get('owner'), 0);self.assertTrue(path.is_relative_to(self.root))
                    return original_safe(path, **{**kwargs, 'owner': os.geteuid()})
                value._safe_file = safe;value._onboarding_fixture = True
            if name == 'native' and os.geteuid() != 0 and not getattr(value, '_onboarding_fixture', False):
                enrollment = load(directory, 'enrollment')
                def protected(path, *, secret=False, limit=1024*1024):
                    self.assertTrue(path.is_relative_to(self.root))
                    return enrollment.protected_file(path, owner=os.geteuid(), private=secret, limit=limit)
                value.protected_file = protected;value._onboarding_fixture = True
                def tool(name):
                    self.assertEqual(name,'openssl');return '/usr/bin/openssl'
                def run(args):
                    self.assertEqual(args[:2],['/usr/bin/openssl','verify'])
                    result = subprocess.run(args,capture_output=True,timeout=10,check=False)
                    if result.returncode:
                        value.fail('tls_certificate_invalid')
                    return result.stdout.decode()
                value.tool = tool;value.run = run
            return value
        patcher = mock.patch.object(onboard, 'module', side_effect=load);patcher.start();self.addCleanup(patcher.stop)

    def clear_modules(self):
        for name in ('control', 'dependencies', 'enrollment', 'firewall', 'gateway', 'installer', 'native', 'preflight', 'rest'):
            sys.modules.pop(name, None)

    def args(self, **changes):
        return argparse.Namespace(erp_origin=ORIGIN, node_id=NODE, revision=2, bundle_url=ORIGIN+'/downloads/vpn-node-bundle.json?sha256='+self.system.bundle_sha,
                                  bundle_sha256=self.system.bundle_sha, grant_stdin=True, directory=None, identity_directory=None,
                                  tls_certificate=None, tls_private_key=None, tls_ca=None, listen_address=None, uplink_interface=None, **changes)

    def prepare(self):
        with mock.patch.object(sys, 'stdin', io.TextIOWrapper(io.BytesIO((TOKEN+'\n').encode()))):
            return onboard.prepare(self.args(), self.system)

    def transport(self, state):
        identity = Path(state['identityDirectory'])
        key = serialization.load_pem_private_key((identity / 'control.key.pem').read_bytes(), password=None)
        ca_key = ec.generate_private_key(ec.SECP256R1())
        ca = certificate('Separate fixture transport CA', ca_key.public_key(), ca_key, is_ca=True)
        server = certificate('control.fixture.invalid', key.public_key(), ca_key, ca)
        onboard.write_file(identity / 'control.crt.pem', pem(server).encode())
        onboard.write_file(identity / 'control-ca.pem', pem(ca).encode())

    def apply_args(self, directory, state, **changes):
        fields = vars(self.args());fields.update(directory=str(directory), approve_dependency_plan=state['planSha256']);fields.update(changes)
        return argparse.Namespace(**fields)

    def test_prepare_enrolls_real_csr_and_never_binds_nat_egress_or_claims_ingress(self):
        directory, state = self.prepare()
        self.assertTrue(state['completed']);self.assertEqual(state['stage'], 'prepared');self.assertEqual(state['code'], 'transport_tls_required')
        self.assertEqual(state['observedPublicAddress'], '1.1.1.1');self.assertEqual(state['node']['publicAddress'], '8.8.4.1')
        self.assertEqual(state['node']['enrollment']['csrPem']+'\n', state['identity']['controlTls']['csrPem'])
        self.assertTrue(state['reportUploaded']);self.assertEqual(len(self.system.reports), 1)
        report = self.system.reports[0]['report'];self.assertFalse(report['activated']);self.assertFalse(report['productionTunnelsVerified'])
        self.assertEqual(report['applyCommand'], ['sudo','/usr/bin/python3','-I','-B',str(directory/'source/onboard.py'),'apply','--directory',str(directory),'--approve-dependency-plan',state['planSha256']])
        serialized = (directory/'state.json').read_text()+(directory/'public-report.json').read_text()+json.dumps(self.system.reports)
        self.assertNotIn(TOKEN, serialized);self.assertNotIn('PRIVATE KEY', serialized)
        identity_path = Path(state['identityDirectory'])
        for key in ('response.raw32','storage.raw32','wireguard.key','l2tp-ipsec.psk','control.key.pem'):
            raw = (identity_path/key).read_bytes()
            self.assertNotIn(base64.b64encode(raw).decode(), serialized)
        self.assertEqual(state['networkEvidence']['externalIngressVerified'], False)
        self.assertEqual([call[1][4] for call in self.system.calls if call[0]=='command'], ['plan'])

    def test_preserves_matching_existing_identity_without_rewriting_keys(self):
        stage = self.root/'source-stage';stage.mkdir(mode=0o700)
        onboard.stage_bundle(stage, ORIGIN, self.args().bundle_url, self.system.bundle_sha, self.system)
        enrollment = onboard.module(stage, 'enrollment')
        expected = {'schemaVersion':1,'hostId':'fixture-host','tenantId':'fixture-tenant','vpnEndpoint':'vpn.fixture.invalid','controlOrigin':'https://control.fixture.invalid:8443','erpOrigin':ORIGIN}
        enrollment.initialize(expected, onboard.LEGACY_IDENTITY, owner=os.geteuid())
        before = {file.name: file.read_bytes() for file in onboard.LEGACY_IDENTITY.iterdir() if file.is_file()}
        self.clear_modules()
        _, state = self.prepare()
        self.assertEqual(state['identityDirectory'], str(onboard.LEGACY_IDENTITY))
        self.assertEqual(before, {name:(onboard.LEGACY_IDENTITY/name).read_bytes() for name in before})

    def test_dependency_failure_still_reports_enrollment_and_preserves_private_evidence(self):
        self.system.error = 'dependencies'
        directory, state = self.prepare()
        self.assertFalse(state['completed']);self.assertEqual(state['code'], 'package_directory_requires_review')
        self.assertTrue(state['node']['enrollment']);self.assertTrue(state['reportUploaded']);self.assertTrue((directory/'public-enrollment.json').exists())
        self.assertEqual(self.system.reports[-1]['report']['state'], 'incomplete')
        self.assertTrue(list(directory.glob('dependencies-*.private-stderr')))
        self.assertNotIn('private-stderr', json.dumps(self.system.reports))

    def test_report_transport_failure_keeps_completed_prepare_and_can_retry(self):
        self.system.report_failure = True
        directory, state = self.prepare()
        self.assertTrue(state['completed']);self.assertFalse(state['reportUploaded'])
        self.system.report_failure = False
        onboard.upload_report(directory, state, self.system)
        self.assertTrue(state['reportUploaded']);self.assertTrue(self.system.consumed)

    def test_bundle_checksum_path_and_module_mutation_fail_before_enrollment(self):
        directory = self.root/'review';directory.mkdir(mode=0o700)
        with self.assertRaisesRegex(onboard.OnboardingError, 'source_bundle_checksum_mismatch'):
            onboard.stage_bundle(directory, ORIGIN, ORIGIN+'/downloads/vpn-node-bundle.json?sha256='+'f'*64, 'f'*64, self.system)
        with self.assertRaisesRegex(onboard.OnboardingError, 'source_bundle_origin_mismatch'):
            onboard.stage_bundle(directory, ORIGIN, 'https://untrusted.fixture.invalid/downloads/vpn-node-bundle.json?sha256='+self.system.bundle_sha, self.system.bundle_sha, self.system)
        onboard.stage_bundle(directory, ORIGIN, self.args().bundle_url, self.system.bundle_sha, self.system)
        (directory/'source/control.py').write_text('unreviewed replacement')
        with self.assertRaisesRegex(onboard.OnboardingError, 'source_bundle_checksum_mismatch'):
            onboard.verify_source(directory)
        self.assertFalse(self.system.consumed)

    def test_symlink_directory_refused(self):
        link = self.root/'redirect';link.symlink_to(self.root)
        with self.assertRaisesRegex(onboard.OnboardingError, 'unsafe_onboarding_path'):
            onboard.mkdir(link)

    def test_missing_crypto_fails_before_grant_use_or_identity_creation(self):
        with mock.patch.object(onboard.importlib.util,'find_spec',return_value=None):
            with self.assertRaisesRegex(onboard.OnboardingError,'bootstrap_cryptography_required'):
                self.prepare()
        self.assertEqual(self.system.calls,[]);self.assertFalse(onboard.ROOT.exists());self.assertFalse(onboard.IDENTITY_ROOT.exists())

    def test_configuration_hash_and_dns_changes_are_rejected(self):
        changed = fixture_node();changed['hostId'] = 'another-host'
        with self.assertRaisesRegex(onboard.OnboardingError, 'node_configuration_mismatch'):
            onboard.validate_node(changed, NODE)
        with mock.patch.object(self.system, 'dns', return_value=['1.1.1.1']):
            with self.assertRaisesRegex(onboard.OnboardingError, 'vpn_endpoint_dns_mismatch'):
                onboard.network_plan(fixture_node(), self.system)

    def test_apply_requires_exact_review_and_preserves_existing_controller(self):
        directory, state = self.prepare()
        calls = len(self.system.calls)
        with self.assertRaisesRegex(onboard.OnboardingError, 'exact_reviewed_dependency_plan_required'):
            onboard.apply(self.apply_args(directory, state, approve_dependency_plan='f'*64), self.system)
        self.assertEqual(len(self.system.calls), calls)
        onboard.INSTALL_ROOT.mkdir(mode=0o700)
        with self.assertRaisesRegex(onboard.OnboardingError, 'existing_controller_requires_separate_instance'):
            onboard.apply(self.apply_args(directory, state), self.system)
        self.assertEqual(len(self.system.calls), calls)

    def test_apply_missing_transport_retries_without_mutating_packages(self):
        directory, state = self.prepare()
        _, refused = onboard.apply(self.apply_args(directory, state), self.system)
        self.assertEqual(refused['stage'], 'prepared');self.assertEqual(refused['code'], 'transport_tls_required')
        self.assertFalse((directory/'apply-started.json').exists())
        self.assertEqual([call[1][4] for call in self.system.calls if call[0]=='command'], ['plan'])

    def test_apply_runs_existing_gates_in_order_and_cannot_replay(self):
        directory, state = self.prepare();self.transport(state)
        identity = Path(state['identityDirectory']);before = {name:(identity/name).read_bytes() for name in ('response.raw32','storage.raw32','wireguard.key','l2tp-ipsec.psk','control.key.pem')}
        _, installed = onboard.apply(self.apply_args(directory, state), self.system)
        self.assertTrue(installed.get('installed'), installed.get('code'))
        actual = [(Path(call[1][3]).stem, call[1][4]) for call in self.system.calls if call[0]=='command']
        self.assertEqual(actual, [('dependencies','plan'),('dependencies','apply'),('firewall','probe'),('installer','plan'),('installer','apply')])
        self.assertEqual(before, {name:(identity/name).read_bytes() for name in before})
        config = json.loads((directory/'installation-config.json').read_text())
        self.assertEqual(list(config['assignments']), ['fixture-tenant']);self.assertEqual(list(config['requestKeys']), ['erp-request-fixture'])
        self.assertEqual(config['assignments']['fixture-tenant']['nodeEnrollment']['nodeId'], NODE)
        self.assertNotIn('PRIVATE KEY', (directory/'installation-config.json').read_text())
        report = self.system.reports[-1]['report'];self.assertEqual(report['kind'], 'vpn-node-host-installation');self.assertEqual(report['state'], 'installed');self.assertFalse(report['productionTunnelsVerified'])
        commands = len(actual);onboard.apply(self.apply_args(directory, state), self.system)
        self.assertEqual(len([call for call in self.system.calls if call[0]=='command']), commands)

    def test_dependency_apply_failure_never_starts_native_installer_or_replays(self):
        directory, state = self.prepare();self.transport(state);self.system.error = 'dependencies'
        _, failed = onboard.apply(self.apply_args(directory, state), self.system)
        self.assertEqual(failed['stage'], 'installation_incomplete');self.assertFalse(failed.get('installed', False))
        self.assertFalse(any(call[0]=='command' and Path(call[1][3]).stem in ('firewall','installer') for call in self.system.calls))
        with self.assertRaisesRegex(onboard.OnboardingError, 'exact_reviewed_dependency_plan_required|installation_started_review_required'):
            onboard.apply(self.apply_args(directory, state), self.system)

    def test_apply_rechecks_current_enrollment_before_package_or_service_changes(self):
        directory, state = self.prepare();self.transport(state);self.system.report_failure = True
        _, failed = onboard.apply(self.apply_args(directory, state), self.system)
        self.assertEqual(failed['stage'],'prepared');self.assertEqual(failed['code'],'erp_enrollment_recheck_required')
        self.assertFalse((directory/'apply-started.json').exists())
        self.assertEqual([(Path(call[1][3]).stem,call[1][4]) for call in self.system.calls if call[0]=='command'],[('dependencies','plan')])
        self.system.report_failure = False
        _, retried = onboard.apply(self.apply_args(directory,state),self.system)
        self.assertTrue(retried.get('installed'),retried.get('code'))

    def test_concurrent_apply_rejected_without_commands(self):
        directory, state = self.prepare();calls = len(self.system.calls)
        with onboard.directory_lock(directory):
            with self.assertRaisesRegex(onboard.OnboardingError, 'onboarding_operation_busy'):
                onboard.apply(self.apply_args(directory, state), self.system)
        self.assertEqual(len(self.system.calls), calls)


if __name__ == '__main__':
    unittest.main()
