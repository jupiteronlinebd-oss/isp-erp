#!/usr/bin/env python3
"""Verify an independently pinned release archive, then call its existing installer.

The optional public control certificate is enrolled against an existing identity.
This wrapper neither provisions a native VPN host nor implements a publisher.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import pwd
import re
import selectors
import ssl
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.parse import urlsplit

MAX_ARCHIVE = 16 * 1024 * 1024
MAX_FILE = 2 * 1024 * 1024
MAX_OUTPUT = 256 * 1024
STAGING_ROOT = Path('/var/tmp')
COMMIT = re.compile(r'[a-f0-9]{40}\Z')
HASH = re.compile(r'[a-f0-9]{64}\Z')
ARTIFACT = re.compile(r'docs/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}\.json\Z')
PREFIXES = ('scripts/oracle-deploy/', 'scripts/mikrotik/', 'tools/router-tunnel-host/')
EXACT = frozenset(('scripts/oracle-auto-deploy.sh', 'scripts/collector-release-plan.py', 'package-lock.json'))
REQUIRED = EXACT | frozenset('scripts/oracle-deploy/' + name for name in (
    'install.sh', 'repository.sh', 'account.sh', 'preflight.py', 'events.py', 'regressions.py',
    'git-askpass.sh', 'migrate.py', '70-jupiter-oracle-deploy.rules', 'jupiter-oracle-qa.service',
    'jupiter-oracle-schema.service', 'jupiter-oracle-deploy.service', 'jupiter-oracle-deploy-now.service', 'jupiter-oracle-deploy.timer')) | frozenset(
        'scripts/mikrotik/' + name for name in ('collector-node.py', 'collector-notification-bridge.mjs', 'jupiter-collector-bridge.service', 'install-collector-vault.sh', 'collector-vault.py'))
ENV = {'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C', 'LC_ALL': 'C', 'PYTHONDONTWRITEBYTECODE': '1'}


class ActivationError(Exception):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def fail(code: str):
    raise ActivationError(code)


def digest(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def public_json(raw: bytes) -> dict:
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                fail('invalid_public_report')
            result[key] = value
        return result
    try:
        value = json.loads(raw.decode('utf-8'), object_pairs_hook=unique)
    except (UnicodeError, ValueError):
        fail('invalid_public_report')
    if type(value) is not dict:
        fail('invalid_public_report')
    return value


def protected_directory(path: Path, private: bool = False):
    for item in (path, *path.parents):
        info = item.lstat()
        sticky = item in (Path('/tmp'), Path('/var/tmp')) and info.st_uid == 0 and info.st_mode & stat.S_ISVTX
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid not in (0, os.geteuid()) or info.st_mode & 0o022 and not sticky or
                private and item == path and info.st_mode & 0o077):
            fail('unprotected_staging_directory')


def read_archive(path: Path) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.geteuid() or info.st_mode & 0o077 or not 1 <= info.st_size <= MAX_ARCHIVE:
            fail('unprotected_or_oversized_archive')
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            raw = stream.read(MAX_ARCHIVE + 1)
        after = os.fstat(fd)
        if len(raw) != info.st_size or (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            fail('archive_changed_during_read')
        return raw
    finally:
        os.close(fd)


def verify_archive(raw: bytes, commit: str, expected: str, artifact: str | None = None) -> dict[str, bytes]:
    if not COMMIT.fullmatch(commit) or not HASH.fullmatch(expected) or not 1 <= len(raw) <= MAX_ARCHIVE or digest(raw) != expected:
        fail('archive_pin_mismatch')
    if artifact is not None and not ARTIFACT.fullmatch(artifact):
        fail('invalid_control_artifact_path')
    files, seen, total = {}, set(), 0
    try:
        with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as archive:
            if archive.pax_headers.get('comment') != commit:
                fail('archive_commit_mismatch')
            for index, member in enumerate(archive):
                if index >= 512:
                    fail('archive_member_limit')
                path = PurePosixPath(member.name)
                name = str(path)
                ancestors = ('scripts', 'tools', 'scripts/oracle-deploy', 'scripts/mikrotik', 'tools/router-tunnel-host') + (('docs',) if artifact else ())
                scoped = name in EXACT or any(name.startswith(prefix) for prefix in PREFIXES) or artifact is not None and name == artifact
                if (path.is_absolute() or name in seen or member.name not in (name, name + '/' if member.isdir() else name) or
                        not all(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}', part) for part in path.parts) or
                        len(name) > 512 or not (member.isdir() or member.isfile()) or member.issparse() or member.mode & 0o7000 or
                        not 0 <= member.size <= MAX_FILE or member.isdir() and member.size != 0 or
                        not (scoped or member.isdir() and name in ancestors) or name == artifact and not member.isfile()):
                    fail('archive_member_rejected')
                seen.add(name)
                total += member.size
                if total > MAX_ARCHIVE:
                    fail('archive_size_limit')
                if member.isfile():
                    stream = archive.extractfile(member)
                    if stream is None:
                        fail('archive_member_rejected')
                    payload = stream.read(MAX_FILE + 1)
                    if len(payload) != member.size:
                        fail('archive_member_rejected')
                    files[name] = payload
    except (tarfile.TarError, OSError, ValueError):
        fail('invalid_source_archive')
    required = REQUIRED | ({artifact, 'tools/router-tunnel-host/enrollment.py'} if artifact else set())
    if not required <= files.keys():
        fail('archive_required_file_missing')
    # A file cannot simultaneously be an ancestor of another file/directory.
    if any(str(parent) in files for name in seen for parent in PurePosixPath(name).parents if str(parent) != '.'):
        fail('archive_parent_is_file')
    return files


def write_file(path: Path, value: bytes):
    protected_directory(path.parent, private=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(value)
        stream.flush()
        os.fsync(stream.fileno())


def extract_reviewed(files: dict[str, bytes]) -> tuple[Path, Path]:
    protected_directory(STAGING_ROOT)
    directory = Path(tempfile.mkdtemp(prefix='jupiter-reviewed-activation.', dir=STAGING_ROOT))
    directory.chmod(0o700)
    source = directory / 'source'
    source.mkdir(mode=0o700)
    for name, payload in sorted(files.items()):
        target = source / name
        parent = source
        for part in PurePosixPath(name).parts[:-1]:
            parent /= part
            parent.mkdir(mode=0o700, exist_ok=True)
        write_file(target, payload)
    write_file(directory / 'source-files.sha256.json', json.dumps({name: digest(value) for name, value in sorted(files.items())}, sort_keys=True).encode() + b'\n')
    return directory, source


def run_public_stage(directory: Path, label: str, arguments: list[str]) -> dict:
    output, errors = directory / (label + '.public.json'), directory / (label + '.private-errors.txt')
    process = subprocess.Popen(arguments, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, close_fds=True, env=ENV)
    code, size, deadline = None, 0, time.monotonic() + 120
    with output.open('xb') as out, errors.open('xb') as err:
        os.chmod(output, 0o600); os.chmod(errors, 0o600)
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ, out)
                selector.register(process.stderr, selectors.EVENT_READ, err)
                while selector.get_map():
                    if time.monotonic() >= deadline:
                        fail('certificate_stage_timeout')
                    for item, _ in selector.select(min(.2, max(.01, deadline - time.monotonic()))):
                        chunk = os.read(item.fd, 65536)
                        if not chunk:
                            selector.unregister(item.fileobj)
                        else:
                            size += len(chunk)
                            if size > MAX_OUTPUT:
                                fail('certificate_stage_output_limit')
                            item.data.write(chunk)
            code = process.wait(timeout=max(.01, deadline - time.monotonic()))
        finally:
            if process.poll() is None:
                process.kill()
            process.wait(timeout=5)
            process.stdout.close(); process.stderr.close()
    if code != 0:
        fail('certificate_stage_failed')
    return public_json(output.read_bytes())


def enroll_control_certificate(directory: Path, source: Path, identity: Path, artifact: str):
    value = public_json((source / artifact).read_bytes())
    if (value.get('schemaVersion') != 1 or value.get('kind') != 'router-tunnel-public-control-tls-artifact' or
            any(type(value.get(key)) is not str or not HASH.fullmatch(value[key]) for key in ('csrSha256', 'certificateSha256', 'caSha256'))):
        fail('control_artifact_invalid')
    program = source / 'tools/router-tunnel-host/enrollment.py'
    before = run_public_stage(directory, 'identity', ['/usr/bin/python3', '-I', '-B', str(program), 'report', '--directory', str(identity)])
    spec, tls = before.get('spec'), before.get('controlTls')
    if (before.get('kind') != 'router-tunnel-public-enrollment' or before.get('activated') is not False or type(spec) is not dict or type(tls) is not dict or
            value.get('hostId') != spec.get('hostId') or value.get('controlOrigin') != spec.get('controlOrigin') or value['csrSha256'] != tls.get('csrSha256')):
        fail('control_certificate_scope_mismatch')
    for key, pin, filename, maximum in (('certificatePem', 'certificateSha256', 'issued-control.pem', 4), ('caPem', 'caSha256', 'issued-control-ca.pem', 1)):
        pem = value.get(key)
        if type(pem) is not str or not 1 <= len(pem) <= 16384 or not pem.isascii() or 'PRIVATE KEY' in pem:
            fail('control_artifact_invalid')
        blocks = re.findall(r'-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----', pem)
        if not 1 <= len(blocks) <= maximum or re.sub(r'-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----', '', pem).strip():
            fail('control_artifact_invalid')
        try:
            if digest(ssl.PEM_cert_to_DER_cert(blocks[0])) != value[pin]:
                fail('control_artifact_fingerprint_mismatch')
        except (ValueError, ssl.SSLError):
            fail('control_artifact_invalid')
        write_file(directory / filename, pem.encode('ascii'))
    result = run_public_stage(directory, 'control-certificate', ['/usr/bin/python3', '-I', '-B', str(program), 'control-certificate', '--directory', str(identity),
        '--certificate-file', str(directory / 'issued-control.pem'), '--ca-file', str(directory / 'issued-control-ca.pem'),
        '--certificate-sha256', value['certificateSha256'], '--ca-sha256', value['caSha256']])
    if (result.get('kind') != 'router-tunnel-public-control-certificate' or result.get('activated') is not False or result.get('keysRotated') is not False or result.get('servicesStarted') is not False or
            result.get('csrSha256') != value['csrSha256'] or result.get('certificate', {}).get('sha256') != value['certificateSha256'] or result.get('authority', {}).get('sha256') != value['caSha256'] or
            result.get('controlTls', {}).get('tlsServerName') != urlsplit(spec['controlOrigin']).hostname):
        fail('control_certificate_readback_mismatch')


def owner_account():
    if os.geteuid() != 0:
        fail('root_owner_terminal_required')
    name = os.environ.get('SUDO_USER', '')
    if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_.-]{0,63}', name):
        fail('sudo_owner_required')
    try:
        owner = pwd.getpwnam(name)
    except KeyError:
        fail('sudo_owner_required')
    if owner.pw_uid == 0:
        fail('sudo_owner_required')
    return owner


def activate(args) -> int:
    owner = owner_account()
    if args.account_id is not None and not re.fullmatch(r'[a-fA-F0-9]{32}', args.account_id):
        fail('invalid_cloudflare_account_id')
    identity = Path(args.identity_directory)
    if not identity.is_absolute() or str(identity) != args.identity_directory or '..' in identity.parts or not all(re.fullmatch(r'[A-Za-z0-9_.-]+', part) for part in identity.parts[1:]):
        fail('invalid_identity_directory')
    files = verify_archive(read_archive(Path(args.archive)), args.commit, args.archive_sha256, args.control_tls_artifact)
    directory, source = extract_reviewed(files)
    receipt = {'schemaVersion': 1, 'kind': 'oracle-reviewed-activation', 'sourceCommit': args.commit, 'sourceArchiveSha256': args.archive_sha256,
               'reviewDirectory': str(directory), 'controlCertificateRequested': bool(args.control_tls_artifact), 'vpnNativeActivationPerformed': False,
               'installerInvoked': False, 'deployServiceInvoked': False, 'deploymentVerified': False,
               'releaseReceiptFile': '/var/lib/jupiter-oracle-publish/deployed',
               'releaseEventsDatabase': '/var/lib/jupiter-oracle-publish/events.db',
               'releaseVerificationRequired': 'Match the deployed receipt and live X-Jupiter-Release-SHA to sourceCommit.'}
    print(json.dumps(receipt, sort_keys=True), flush=True)
    try:
        if args.control_tls_artifact:
            enroll_control_certificate(directory, source, identity, args.control_tls_artifact)
        arguments = ['/bin/bash', str(source / 'scripts/oracle-deploy/install.sh'), args.commit]
        if args.account_id is not None:
            arguments.extend(('--account-id', args.account_id.lower()))
        environment = {**ENV, 'SUDO_USER': owner.pw_name, 'SUDO_UID': str(owner.pw_uid), 'SUDO_GID': str(owner.pw_gid)}
        if os.environ.get('TERM'):
            environment['TERM'] = os.environ['TERM']
        receipt['installerInvoked'] = True
        status = subprocess.run(arguments, env=environment, close_fds=True).returncode
        status = status if status >= 0 else 128 - status
        receipt.update(installerExitCode=status, code='reviewed_installer_failed')
        if status == 0:
            receipt['deployServiceInvoked'] = True
            status = subprocess.run(['/usr/bin/systemctl', 'start', 'jupiter-oracle-deploy.service'],
                                    env=environment, close_fds=True).returncode
            status = status if status >= 0 else 128 - status
            receipt.update(deployServiceExitCode=status, code='canonical_deploy_request_completed' if status == 0 else 'canonical_deploy_service_failed')
        receipt['completed'] = status == 0
    except Exception as error:
        receipt.update(completed=False, code=getattr(error, 'code', 'reviewed_activation_failed'),
                       privateEvidenceDirectory=str(directory))
        write_file(directory / 'activation-summary.json', json.dumps(receipt, sort_keys=True).encode() + b'\n')
        print(json.dumps(receipt, sort_keys=True), file=sys.stderr)
        return 1
    write_file(directory / 'activation-summary.json', json.dumps(receipt, sort_keys=True).encode() + b'\n')
    print(json.dumps(receipt, sort_keys=True), flush=True)
    return status


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--commit', required=True)
    parser.add_argument('--archive', required=True)
    parser.add_argument('--archive-sha256', required=True)
    parser.add_argument('--account-id')
    parser.add_argument('--control-tls-artifact')
    parser.add_argument('--identity-directory', default='/etc/jupiter-router-tunnel-enrollment')
    args = parser.parse_args(argv)
    try:
        os.umask(0o077)
        return activate(args)
    except Exception as error:
        # An outer failure may occur while persisting the final receipt after
        # the installer ran. Never claim that no host action occurred here.
        print(json.dumps({'ok': False, 'code': getattr(error, 'code', 'reviewed_activation_failed'),
                          'installerInvoked': None, 'deploymentVerified': False}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
