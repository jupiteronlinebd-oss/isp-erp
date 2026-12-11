#!/usr/bin/env python3
"""Local-only integration helper for test-vpn-node-source.cjs.

Real Python bundle/staging logic and the real generated shell run against
temporary curl/sudo command doubles. No sudo, network, enrollment or install.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import pty
import select
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time


directory = Path(sys.argv[1])
fixture = json.loads((directory / 'fixture.json').read_text())
source = Path(fixture['root']) / 'tools/router-tunnel-host/onboard.py'
spec = importlib.util.spec_from_file_location('source_delivery_subject', source)
onboard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(onboard)
raw = (directory / 'bundle.json').read_bytes()


class LocalBundle:
    def request(self, origin, route, payload, *, limit):
        assert origin == fixture['origin'] and payload is None
        assert route == '/downloads/vpn-node-bundle.json?sha256=' + fixture['bundleSha256']
        assert len(raw) < limit
        return raw


staged_paths = []
try:
    review = directory / 'cross-language-review'
    review.mkdir(mode=0o700)
    manifest = onboard.stage_bundle(review, fixture['origin'],
                                   fixture['origin'] + '/downloads/vpn-node-bundle.json?sha256=' + fixture['bundleSha256'],
                                   fixture['bundleSha256'], LocalBundle())
    assert set(manifest['files']) == onboard.FILES
    assert onboard.verify_source(review) == manifest
    assert (review / 'source/ingress.py').read_bytes() == (source.parent / 'ingress.py').read_bytes()

    program = fixture['command'].split("<<'ERP_VPN_SOURCE'\n", 1)[1].split('\nERP_VPN_SOURCE\n', 1)[0]
    def root_copy(path, expected):
        return subprocess.run(['/usr/bin/python3', '-I', '-B', '-', str(path), expected],
                              input=program.encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5)
    copied = root_copy(directory / 'bootstrap.py', fixture['bootstrapSha256'])
    assert copied.returncode == 0, copied.stderr
    protected = Path(copied.stdout.decode().strip())
    staged_paths.append(protected.parent)
    assert protected.read_bytes() == (directory / 'bootstrap.py').read_bytes()
    assert stat.S_IMODE(protected.stat().st_mode) == 0o600
    assert stat.S_IMODE(protected.parent.stat().st_mode) == 0o700
    assert protected.stat().st_uid == os.geteuid() and protected.stat().st_nlink == 1
    assert root_copy(directory / 'bootstrap.py', '0' * 64).returncode != 0
    redirect = directory / 'redirect.py'
    redirect.symlink_to(directory / 'bootstrap.py')
    assert root_copy(redirect, fixture['bootstrapSha256']).returncode != 0
    fifo = directory / 'not-a-regular-file'
    os.mkfifo(fifo, 0o600)
    assert root_copy(fifo, fixture['bootstrapSha256']).returncode != 0
    assert root_copy(directory, fixture['bootstrapSha256']).returncode != 0

    commands = directory / 'commands'
    commands.mkdir(mode=0o700)
    (commands / 'curl').write_text("""#!/usr/bin/python3
import os, pathlib, sys
root=pathlib.Path(os.environ['VPN_SOURCE_FIXTURE'])
assert '--insecure' not in sys.argv and '-k' not in sys.argv
pathlib.Path(sys.argv[sys.argv.index('-o')+1]).write_bytes((root/'bootstrap.py').read_bytes())
""")
    (commands / 'sudo').write_text("""#!/usr/bin/python3
import hashlib, json, os, pathlib, subprocess, sys
root=pathlib.Path(os.environ['VPN_SOURCE_FIXTURE'])
fixture=json.loads((root/'fixture.json').read_text())
args=sys.argv[1:]
if args==['-v']: raise SystemExit(0)
assert args[:3]==['/usr/bin/python3','-I','-B']
if args[3]=='-':
    run=subprocess.run(args,input=sys.stdin.buffer.read(),stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    (root/'shell-stage-path.txt').write_bytes(run.stdout)
    sys.stdout.buffer.write(run.stdout);sys.stderr.buffer.write(run.stderr)
    raise SystemExit(run.returncode)
script=pathlib.Path(args[3])
assert hashlib.sha256(script.read_bytes()).hexdigest()==fixture['bootstrapSha256']
assert args[4]=='prepare' and args[-1]=='--grant-stdin'
token=sys.stdin.buffer.readline(129).rstrip(b'\\n')
(root/'shell-audit.json').write_text(json.dumps({'argv':args,'stdinSha256':hashlib.sha256(token).hexdigest()}))
print('fixture preparation accepted')
""")
    for path in commands.iterdir():
        path.chmod(0o700)
    token = 'N' * 42 + 'A'
    pid, descriptor = pty.fork()
    if pid == 0:
        os.environ['PATH'] = str(commands) + ':/usr/bin:/bin'
        os.environ['VPN_SOURCE_FIXTURE'] = str(directory)
        os.execv('/bin/bash', ['bash', '--noprofile', '--norc', '-x', '-c', fixture['command']])
    output, sent, finished = bytearray(), False, False
    deadline = time.monotonic() + 10
    try:
        while time.monotonic() < deadline:
            if select.select([descriptor], [], [], .1)[0]:
                try:
                    data = os.read(descriptor, 65536)
                except OSError:
                    break
                if not data:
                    break
                output.extend(data)
                if not sent and b'one-time ERP enrollment token:' in output:
                    os.write(descriptor, token.encode() + b'\n')
                    sent = True
        stopped, status = os.waitpid(pid, os.WNOHANG)
        if stopped != pid:
            os.kill(pid, signal.SIGKILL)
            _, status = os.waitpid(pid, 0)
        finished = True
        assert os.waitstatus_to_exitcode(status) == 0, output.decode(errors='replace')
        assert sent and b'fixture preparation accepted' in output
        assert token.encode() not in output, 'Inherited shell xtrace or terminal echo revealed the token'
        audit = json.loads((directory / 'shell-audit.json').read_text())
        assert audit['stdinSha256'] == hashlib.sha256(token.encode()).hexdigest()
        assert all(token not in value for value in audit['argv'])
        assert audit['argv'][audit['argv'].index('--erp-origin') + 1] == fixture['origin']
        assert audit['argv'][audit['argv'].index('--node-id') + 1] == fixture['id']
        assert audit['argv'][audit['argv'].index('--bundle-sha256') + 1] == fixture['bundleSha256']
    finally:
        os.close(descriptor)
        if not finished:
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)
        if (directory / 'shell-stage-path.txt').exists():
            path = Path((directory / 'shell-stage-path.txt').read_text().strip())
            assert path.parent.parent == Path('/var/tmp') and path.parent.name.startswith('erp-vpn-bootstrap.')
            staged_paths.append(path.parent)
    print('cross-language staging and masked shell passed')
finally:
    for path in staged_paths:
        shutil.rmtree(path)
