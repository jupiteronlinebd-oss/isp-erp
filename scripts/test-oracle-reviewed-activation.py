"""Offline archive and stage-order checks; never invoke a real installer/service."""
import argparse
import base64
import contextlib
import copy
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('reviewed_activation', SCRIPTS / 'oracle-deploy/activate-reviewed.py')
activation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(activation)
SHA = '1' * 40
ARTIFACT = 'docs/fixture-control-tls.json'


def archive_bytes(extra=(), omit=(), comment=SHA):
    value = io.BytesIO()
    with tarfile.open(fileobj=value, mode='w', format=tarfile.PAX_FORMAT,
                      pax_headers={'comment': comment} if comment is not None else {}) as archive:
        for name in sorted(activation.REQUIRED - set(omit)):
            member = tarfile.TarInfo(name)
            body = b'fixture\n'
            member.size, member.mode = len(body), 0o644
            archive.addfile(member, io.BytesIO(body))
        for entry in extra:
            if type(entry) is tuple:
                member = tarfile.TarInfo(entry[0])
                body = entry[1]
                member.size = len(body)
            else:
                member, body = entry, b''
            archive.addfile(member, io.BytesIO(body))
    return value.getvalue()


def pem(value):
    return '-----BEGIN CERTIFICATE-----\n' + base64.b64encode(value).decode() + '\n-----END CERTIFICATE-----\n'


def public_artifact():
    # Synthetic public DER bytes suffice here: actual CSR/chain validation belongs
    # to the existing enrollment action, whose process boundary is mocked below.
    return {'schemaVersion': 1, 'kind': 'router-tunnel-public-control-tls-artifact',
            'hostId': 'fixture-host', 'controlOrigin': 'https://control.example.net:8443',
            'csrSha256': '2' * 64, 'certificateSha256': activation.digest(b'leaf'),
            'caSha256': activation.digest(b'root'), 'certificatePem': pem(b'leaf'), 'caPem': pem(b'root')}


def enrollment_reports(value):
    before = {'kind': 'router-tunnel-public-enrollment', 'activated': False,
              'spec': {'hostId': value['hostId'], 'controlOrigin': value['controlOrigin']},
              'controlTls': {'csrSha256': value['csrSha256']}}
    after = {'kind': 'router-tunnel-public-control-certificate', 'activated': False,
             'keysRotated': False, 'servicesStarted': False, 'csrSha256': value['csrSha256'],
             'certificate': {'sha256': value['certificateSha256']}, 'authority': {'sha256': value['caSha256']},
             'controlTls': {'tlsServerName': 'control.example.net'}}
    return before, after


class ArchiveTests(unittest.TestCase):
    def verify(self, value, artifact=None, digest=None, commit=SHA):
        return activation.verify_archive(value, commit, digest or activation.digest(value), artifact)

    def test_exact_archive_and_git_comment_are_required(self):
        value = archive_bytes()
        self.assertEqual(set(self.verify(value)), activation.REQUIRED)
        for digest, commit in (('0' * 64, SHA), ('bad', SHA), (activation.digest(value), 'bad')):
            with self.subTest(digest=digest, commit=commit), self.assertRaises(activation.ActivationError):
                self.verify(value, digest=digest, commit=commit)
        for comment in (None, '3' * 40, SHA + '\n'):
            with self.subTest(comment=comment), self.assertRaisesRegex(activation.ActivationError, 'archive_commit_mismatch'):
                self.verify(archive_bytes(comment=comment))

    def test_git_archive_pax_header_is_accepted(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            for name in activation.REQUIRED:
                target = repo / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(b'fixture\n')
            def git(*arguments):
                return subprocess.run(['git', '-C', str(repo), *arguments], check=True, capture_output=True,
                                      timeout=10, env={**os.environ, 'GIT_CONFIG_GLOBAL': os.devnull}).stdout
            git('init', '--quiet')
            git('add', '.')
            git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Fixture')
            commit = git('rev-parse', 'HEAD').decode().strip()
            raw = git('archive', '--format=tar', commit)
            self.assertEqual(set(self.verify(raw, commit=commit)), activation.REQUIRED)

    def test_scope_and_canonical_paths(self):
        for name in ('README.md', 'scripts/not-reviewed.py', 'tools/other.py', 'docs/unrequested.json',
                     '/scripts/oracle-deploy/bad', 'scripts/oracle-deploy/../bad', './scripts/oracle-deploy/bad',
                     'scripts//oracle-deploy/bad', 'scripts/oracle-deploy/./bad', 'scripts/oracle-deploy\\bad',
                     'scripts/oracle-deploy/.hidden', 'scripts/oracle-deploy/bad/'):
            with self.subTest(name=name), self.assertRaisesRegex(activation.ActivationError, 'archive_member_rejected'):
                self.verify(archive_bytes([(name, b'fixture')]))

    def test_link_device_fifo_sparse_and_special_modes_are_rejected(self):
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.FIFOTYPE, tarfile.CHRTYPE, tarfile.BLKTYPE, tarfile.GNUTYPE_SPARSE):
            member = tarfile.TarInfo('scripts/oracle-deploy/bad')
            member.type, member.linkname = kind, '/etc/fixture'
            with self.subTest(kind=kind), self.assertRaises(activation.ActivationError):
                self.verify(archive_bytes([member]))
        for mode in (0o4644, 0o2644, 0o1644):
            member = tarfile.TarInfo('scripts/oracle-deploy/bad')
            member.mode = mode
            with self.subTest(mode=mode), self.assertRaisesRegex(activation.ActivationError, 'archive_member_rejected'):
                self.verify(archive_bytes([member]))

    def test_duplicates_and_parent_file_collisions_are_rejected(self):
        for extra in ([('package-lock.json', b'duplicate')],
                      [('scripts/oracle-deploy/nested', b'file'), ('scripts/oracle-deploy/nested/child', b'child')]):
            with self.subTest(extra=extra), self.assertRaises(activation.ActivationError):
                self.verify(archive_bytes(extra))
        directory = tarfile.TarInfo('scripts/oracle-deploy/nested/')
        directory.type = tarfile.DIRTYPE
        duplicate = tarfile.TarInfo('scripts/oracle-deploy/nested')
        duplicate.type = tarfile.DIRTYPE
        with self.assertRaises(activation.ActivationError):
            self.verify(archive_bytes([directory, duplicate]))

    def test_bounds_required_files_and_malformed_tar(self):
        with self.assertRaisesRegex(activation.ActivationError, 'archive_required_file_missing'):
            self.verify(archive_bytes(omit={'package-lock.json'}))
        with self.assertRaises(activation.ActivationError):
            self.verify(b'not a tar')
        with patch.object(activation, 'MAX_FILE', 4), self.assertRaises(activation.ActivationError):
            self.verify(archive_bytes())
        with patch.object(activation, 'MAX_ARCHIVE', 10), self.assertRaises(activation.ActivationError):
            self.verify(archive_bytes())
        with self.assertRaisesRegex(activation.ActivationError, 'archive_member_limit'):
            self.verify(archive_bytes([('scripts/oracle-deploy/file' + str(i), b'') for i in range(513)]))

    def test_optional_artifact_is_exactly_scoped(self):
        extra = [(ARTIFACT, b'{}'), ('tools/router-tunnel-host/enrollment.py', b'fixture')]
        raw = archive_bytes(extra)
        self.assertIn(ARTIFACT, self.verify(raw, artifact=ARTIFACT))
        with self.assertRaises(activation.ActivationError):
            self.verify(raw)
        for artifact in ('docs/../private.json', 'docs/nested/file.json', '/docs/file.json'):
            with self.subTest(artifact=artifact), self.assertRaisesRegex(activation.ActivationError, 'invalid_control_artifact_path'):
                self.verify(raw, artifact=artifact)
        with self.assertRaisesRegex(activation.ActivationError, 'archive_required_file_missing'):
            self.verify(archive_bytes(), artifact=ARTIFACT)


class FilesystemTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='reviewed-activation-test.', dir=Path(tempfile.gettempdir()).resolve())
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.root.chmod(0o700)

    def test_regular_private_archive_is_read_without_following_links(self):
        target = self.root / 'archive.tar'
        target.write_bytes(b'archive')
        target.chmod(0o600)
        self.assertEqual(activation.read_archive(target), b'archive')
        link = self.root / 'link'
        link.symlink_to(target)
        with self.assertRaises(OSError):
            activation.read_archive(link)
        hard = self.root / 'hard'
        os.link(target, hard)
        with self.assertRaisesRegex(activation.ActivationError, 'unprotected_or_oversized_archive'):
            activation.read_archive(target)
        hard.unlink()
        target.chmod(0o644)
        with self.assertRaises(activation.ActivationError):
            activation.read_archive(target)
        fifo = self.root / 'fifo'
        os.mkfifo(fifo, 0o600)
        with self.assertRaises(activation.ActivationError):
            activation.read_archive(fifo)

    def test_root_protected_exclusive_staging_and_mode(self):
        files = activation.verify_archive(archive_bytes(), SHA, activation.digest(archive_bytes()))
        with patch.object(activation, 'STAGING_ROOT', self.root):
            directory, source = activation.extract_reviewed(files)
        for item in (directory, *directory.rglob('*')):
            self.assertFalse(item.is_symlink())
            self.assertEqual(stat.S_IMODE(item.stat().st_mode), 0o700 if item.is_dir() else 0o600)
        self.assertEqual((source / 'package-lock.json').read_bytes(), b'fixture\n')
        with self.assertRaises(FileExistsError):
            activation.write_file(source / 'package-lock.json', b'overwrite')
        unsafe = self.root / 'unsafe'
        unsafe.mkdir(mode=0o777)
        unsafe.chmod(0o777)
        with self.assertRaises(activation.ActivationError):
            activation.protected_directory(unsafe)
        symlink = self.root / 'linked-directory'
        symlink.symlink_to(source, target_is_directory=True)
        with self.assertRaises(activation.ActivationError):
            activation.protected_directory(symlink)

    def test_child_errors_are_retained_privately(self):
        with self.assertRaisesRegex(activation.ActivationError, 'certificate_stage_failed'):
            activation.run_public_stage(self.root, 'fixture', [sys.executable, '-I', '-B', '-c',
                'import sys; print("PRIVATE_ERROR_MARKER", file=sys.stderr); raise SystemExit(7)'])
        error = self.root / 'fixture.private-errors.txt'
        self.assertEqual(error.read_text().strip(), 'PRIVATE_ERROR_MARKER')
        self.assertEqual(stat.S_IMODE(error.stat().st_mode), 0o600)

    def test_child_output_is_bounded(self):
        with patch.object(activation, 'MAX_OUTPUT', 32), self.assertRaisesRegex(activation.ActivationError, 'certificate_stage_output_limit'):
            activation.run_public_stage(self.root, 'large', [sys.executable, '-I', '-B', '-c', 'print("x"*1000)'])


class ActivationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='reviewed-activation-test.', dir=Path(tempfile.gettempdir()).resolve())
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.root.chmod(0o700)
        self.owner = SimpleNamespace(pw_name='fixture-owner', pw_uid=1001, pw_gid=1001)

    def invoke(self, value=None, reports=None, statuses=(0, 0), artifact=True, receipt_failure=False):
        value = value or public_artifact()
        extra = [(ARTIFACT, json.dumps(value).encode()), ('tools/router-tunnel-host/enrollment.py', b'fixture')] if artifact else []
        raw = archive_bytes(extra)
        path = self.root / 'archive.tar'
        path.write_bytes(raw)
        path.chmod(0o600)
        args = argparse.Namespace(commit=SHA, archive=str(path), archive_sha256=activation.digest(raw), account_id='A' * 32,
                                  control_tls_artifact=ARTIFACT if artifact else None, identity_directory='/etc/fixture-vpn-identity')
        stages, runs = [], []
        expected_reports = iter(reports or enrollment_reports(value))
        expected_statuses = iter(statuses)
        def stage(directory, label, arguments):
            stages.append(label)
            return copy.deepcopy(next(expected_reports))
        def run(arguments, **kwargs):
            runs.append((arguments, kwargs))
            stages.append('installer' if arguments[0] == '/bin/bash' else 'deploy-service')
            return SimpleNamespace(returncode=next(expected_statuses))
        write_file = activation.write_file
        def write(target, content):
            if receipt_failure and target.name == 'activation-summary.json':
                raise OSError('PRIVATE_DISK_ERROR_MARKER')
            return write_file(target, content)
        out, err = io.StringIO(), io.StringIO()
        with patch.object(activation, 'STAGING_ROOT', self.root), patch.object(activation, 'owner_account', return_value=self.owner), \
             patch.object(activation, 'run_public_stage', side_effect=stage), patch.object(activation.subprocess, 'run', side_effect=run), \
             patch.object(activation, 'write_file', side_effect=write), \
             contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            if receipt_failure:
                old_mask = os.umask(0o077)
                try:
                    result = activation.main(['--commit', SHA, '--archive', str(path), '--archive-sha256', args.archive_sha256,
                                              '--account-id', args.account_id, '--control-tls-artifact', ARTIFACT])
                finally:
                    os.umask(old_mask)
            else:
                result = activation.activate(args)
        receipt = json.loads((err.getvalue() or out.getvalue()).splitlines()[-1])
        return result, receipt, stages, runs

    def test_certificate_then_installer_then_canonical_service(self):
        status, receipt, stages, runs = self.invoke()
        self.assertEqual(status, 0)
        self.assertEqual(stages, ['identity', 'control-certificate', 'installer', 'deploy-service'])
        self.assertEqual(runs[0][0][-3:], [SHA, '--account-id', 'a' * 32])
        self.assertEqual(runs[0][1]['env']['SUDO_USER'], 'fixture-owner')
        self.assertEqual(runs[0][1]['env']['SUDO_UID'], '1001')
        self.assertEqual(runs[1][0], ['/usr/bin/systemctl', 'start', 'jupiter-oracle-deploy.service'])
        self.assertTrue(receipt['completed'])
        self.assertFalse(receipt['deploymentVerified'])
        self.assertFalse(receipt['vpnNativeActivationPerformed'])
        self.assertEqual(receipt['releaseReceiptFile'], '/var/lib/jupiter-oracle-publish/deployed')
        directory = Path(receipt['reviewDirectory'])
        for name in ('issued-control.pem', 'issued-control-ca.pem', 'activation-summary.json'):
            self.assertEqual(stat.S_IMODE((directory / name).stat().st_mode), 0o600)

    def test_optional_certificate_is_not_required(self):
        status, _, stages, _ = self.invoke(artifact=False)
        self.assertEqual(status, 0)
        self.assertEqual(stages, ['installer', 'deploy-service'])

    def test_mismatching_existing_identity_prevents_installer(self):
        for field in ('hostId', 'controlOrigin', 'csrSha256'):
            before, after = enrollment_reports(public_artifact())
            target = before['controlTls'] if field == 'csrSha256' else before['spec']
            target[field] = 'mismatch'
            with self.subTest(field=field):
                status, receipt, stages, runs = self.invoke(reports=(before, after))
                self.assertEqual(status, 1)
                self.assertEqual(receipt['code'], 'control_certificate_scope_mismatch')
                self.assertFalse(receipt['installerInvoked'])
                self.assertEqual(stages, ['identity'])
                self.assertEqual(runs, [])

    def test_certificate_fingerprint_mismatch_prevents_installation(self):
        value = public_artifact()
        value['certificateSha256'] = 'a' * 64
        status, receipt, stages, runs = self.invoke(value=value)
        self.assertEqual(status, 1)
        self.assertEqual(receipt['code'], 'control_artifact_fingerprint_mismatch')
        self.assertEqual(stages, ['identity'])
        self.assertEqual(runs, [])

    def test_enrollment_readback_mismatch_prevents_installer(self):
        before, after = enrollment_reports(public_artifact())
        after['keysRotated'] = True
        status, receipt, stages, runs = self.invoke(reports=(before, after))
        self.assertEqual(status, 1)
        self.assertEqual(receipt['code'], 'control_certificate_readback_mismatch')
        self.assertEqual(stages, ['identity', 'control-certificate'])
        self.assertEqual(runs, [])

    def test_installer_failure_preserves_status_and_does_not_request_deploy(self):
        status, receipt, stages, _ = self.invoke(statuses=(23,))
        self.assertEqual(status, 23)
        self.assertEqual(receipt['installerExitCode'], 23)
        self.assertFalse(receipt['deployServiceInvoked'])
        self.assertNotIn('deploy-service', stages)

    def test_deploy_service_failure_is_not_reported_as_deployed(self):
        status, receipt, _, _ = self.invoke(statuses=(0, 19))
        self.assertEqual(status, 19)
        self.assertEqual(receipt['installerExitCode'], 0)
        self.assertEqual(receipt['deployServiceExitCode'], 19)
        self.assertFalse(receipt['completed'])
        self.assertFalse(receipt['deploymentVerified'])

    def test_failed_final_receipt_does_not_claim_installer_never_ran(self):
        status, receipt, stages, _ = self.invoke(receipt_failure=True)
        self.assertEqual(status, 1)
        self.assertEqual(stages, ['identity', 'control-certificate', 'installer', 'deploy-service'])
        self.assertIsNone(receipt['installerInvoked'])
        self.assertFalse(receipt['deploymentVerified'])
        self.assertNotIn('PRIVATE_DISK_ERROR_MARKER', json.dumps(receipt))

    def test_root_and_nonroot_existing_owner_are_required(self):
        with patch.object(activation.os, 'geteuid', return_value=1001), self.assertRaisesRegex(activation.ActivationError, 'root_owner_terminal_required'):
            activation.owner_account()
        for value in ('', 'bad/name', 'root'):
            with patch.object(activation.os, 'geteuid', return_value=0), patch.dict(os.environ, {'SUDO_USER': value}), \
                 patch.object(activation.pwd, 'getpwnam', return_value=SimpleNamespace(pw_uid=0)), \
                 self.subTest(owner=value), self.assertRaisesRegex(activation.ActivationError, 'sudo_owner_required'):
                activation.owner_account()
        with patch.object(activation.os, 'geteuid', return_value=0), patch.dict(os.environ, {'SUDO_USER': 'missing'}), \
             patch.object(activation.pwd, 'getpwnam', side_effect=KeyError), self.assertRaisesRegex(activation.ActivationError, 'sudo_owner_required'):
            activation.owner_account()


if __name__ == '__main__':
    unittest.main()
