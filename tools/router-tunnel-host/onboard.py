#!/usr/bin/python3
"""Pinned, tenant-scoped VPN node enrollment and reviewed host installation.

``prepare`` receives a one-time ERP grant on stdin, preserves host private
identity, enrolls only public material, and stages a missing-package plan.
``apply`` requires that exact reviewed plan digest, then calls the existing
dependency and native installers with all of their checks intact. Neither
command edits an existing controller, collector, application or CHR service.
Public reports are signed with the enrolled host response key and uploaded to
the ERP. Host keys, bearer grants and private command output are never uploaded.
"""
from __future__ import annotations

import argparse
import base64
import contextlib
from datetime import datetime, timezone
import fcntl
import hashlib
import http.client
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import selectors
import shlex
import shutil
import socket
import ssl
import stat
import subprocess
import sys
import time
from urllib.parse import quote, urlsplit


ROOT = Path('/var/lib/jupiter-router-tunnel-onboarding')
IDENTITY_ROOT = Path('/etc/jupiter-router-tunnel-nodes')
LEGACY_IDENTITY = Path('/etc/jupiter-router-tunnel-enrollment')
DEPENDENCY_MANIFEST = Path('/opt/jupiter-router-tunnel-deps/dependencies.json')
INSTALL_ROOT = Path('/opt/jupiter-router-tunnel')
CONTROLLER_UNIT = Path('/etc/systemd/system/jupiter-router-tunnel-control.service')
FILES = frozenset(('control.py', 'dependencies.py', 'enrollment.py', 'firewall.py', 'gateway.py', 'ingress.py', 'installer.py', 'native.py', 'onboard.py', 'preflight.py', 'rest.py'))
RUNTIME_FILES = ('control.py', 'native.py', 'installer.py', 'gateway.py', 'rest.py', 'firewall.py')
PROTOCOLS = ('wireguard', 'l2tp_ike', 'l2tp_nat_t', 'sstp', 'openvpn', 'controller')
UUID = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\Z')
HASH = re.compile(r'[a-f0-9]{64}\Z')
IDENTIFIER = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}\Z')
MAX_BUNDLE = 4 * 1024 * 1024
MAX_REPORT = 192 * 1024
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C', 'LC_ALL': 'C', 'PYTHONDONTWRITEBYTECODE': '1'}


class OnboardingError(Exception):
    def __init__(self, code: str, details: dict | None = None):
        self.code, self.details = code, details or {}
        super().__init__(code)


def fail(code: str, details: dict | None = None):
    raise OnboardingError(code, details)


def canonical(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode('utf-8')


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def timestamp() -> str:
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def decode_json(raw: bytes, limit: int = MAX_REPORT):
    if not isinstance(raw, bytes) or not 0 < len(raw) <= limit:
        fail('invalid_public_document')
    def pairs(items):
        value = {}
        for key, item in items:
            if key in value:
                fail('invalid_public_document')
            value[key] = item
        return value
    try:
        return json.loads(raw, object_pairs_hook=pairs, parse_constant=lambda _: fail('invalid_public_document'))
    except (ValueError, UnicodeError):
        fail('invalid_public_document')


def https_origin(value: str) -> tuple[str, int]:
    try:
        parsed = urlsplit(value)
        port = parsed.port or 443
        host = parsed.hostname
        if (type(value) is not str or len(value) > 512 or parsed.scheme != 'https' or not host or parsed.username or parsed.password or
                parsed.path or parsed.query or parsed.fragment or not 1 <= port <= 65535 or
                not re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?', host) or '.' not in host or
                value != 'https://' + host + (':' + str(port) if port != 443 else '')):
            raise ValueError()
        return host, port
    except (TypeError, ValueError):
        fail('invalid_erp_origin')


def protected_path(path: Path, *, file: bool = False, private: bool = True):
    if not path.is_absolute() or '..' in path.parts or str(path) != os.path.normpath(str(path)):
        fail('unsafe_onboarding_path')
    owner = os.geteuid()
    for parent in path.parents:
        info = parent.lstat()
        sticky = parent in (Path('/tmp'), Path('/var/tmp')) and info.st_uid == 0 and bool(info.st_mode & stat.S_ISVTX)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid not in (0, owner) or info.st_mode & 0o022 and not sticky:
            fail('unsafe_onboarding_path')
    info = path.lstat()
    if info.st_uid != owner or info.st_mode & (0o077 if private else 0o022) or (file and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1)) or (not file and not stat.S_ISDIR(info.st_mode)):
        fail('unsafe_onboarding_path')


def mkdir(path: Path):
    if path.exists() or path.is_symlink():
        protected_path(path)
        return
    protected_path(path.parent, private=False)
    path.mkdir(mode=0o700)
    protected_path(path)


def read_file(path: Path, limit: int = MAX_REPORT, *, private: bool = True) -> bytes:
    protected_path(path, file=True, private=private)
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(descriptor, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.geteuid() or info.st_size > limit:
            fail('unsafe_onboarding_path')
        value = stream.read(limit + 1)
        if len(value) > limit:
            fail('public_document_too_large')
        return value


def write_file(path: Path, value: bytes, *, replace: bool = False):
    protected_path(path.parent)
    if path.exists() or path.is_symlink():
        if not replace:
            if read_file(path, max(MAX_BUNDLE, len(value))) != value:
                fail('onboarding_artifact_changed')
            return
        protected_path(path, file=True)
    pending = path.with_name(path.name + '-' + secrets.token_hex(8) + '.pending') if replace else path
    with os.fdopen(os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb') as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(value)
        stream.flush()
        os.fsync(stream.fileno())
    if replace:
        os.replace(pending, path)
    descriptor = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def save_state(directory: Path, state: dict):
    write_file(directory / 'state.json', canonical(state) + b'\n', replace=True)


@contextlib.contextmanager
def directory_lock(directory: Path):
    protected_path(directory)
    descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            fail('onboarding_operation_busy')
        yield
    finally:
        os.close(descriptor)


class System:
    def request(self, origin: str, route: str, payload: dict | None, *, limit: int = MAX_REPORT) -> bytes:
        host, port = https_origin(origin)
        if not route.startswith('/') or '\r' in route or '\n' in route or route.startswith('//'):
            fail('invalid_erp_route')
        context = ssl.create_default_context()
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        connection = http.client.HTTPSConnection(host, port, context=context, timeout=45)
        try:
            body = canonical(payload) if payload is not None else None
            connection.request('POST' if body is not None else 'GET', route, body=body,
                               headers={'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': 'ERP-VPN-Node-Onboarding/1'})
            response = connection.getresponse()
            raw = response.read(limit + 1)
            if len(raw) > limit:
                fail('erp_response_too_large')
            # Redirects never carry a bearer token to another origin.
            if response.status < 200 or response.status >= 300:
                fail('erp_request_rejected', {'httpStatus': response.status})
            return raw
        except (OSError, ssl.SSLError, http.client.HTTPException):
            fail('erp_tls_or_network_unavailable')
        finally:
            connection.close()

    def command(self, args: list[str], *, timeout: int = 60, limit: int = MAX_BUNDLE) -> tuple[int, bytes, bytes]:
        process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=ENV)
        outputs = {process.stdout: bytearray(), process.stderr: bytearray()}
        deadline = time.monotonic() + timeout
        try:
            with selectors.DefaultSelector() as selector:
                for stream in outputs:
                    selector.register(stream, selectors.EVENT_READ)
                while selector.get_map():
                    if time.monotonic() >= deadline:
                        fail('host_command_timed_out')
                    for item, _ in selector.select(min(.2, max(.01, deadline - time.monotonic()))):
                        chunk = os.read(item.fd, 65536)
                        if not chunk:
                            selector.unregister(item.fileobj)
                        else:
                            outputs[item.fileobj].extend(chunk)
                            if sum(len(value) for value in outputs.values()) > limit:
                                fail('host_command_output_limit')
            status = process.wait(timeout=max(.01, deadline - time.monotonic()))
            return status, bytes(outputs[process.stdout]), bytes(outputs[process.stderr])
        finally:
            if process.poll() is None:
                process.kill()
            process.wait(timeout=5)
            process.stdout.close()
            process.stderr.close()

    def kernel(self, arguments: list[str]):
        program = shutil.which('ip', path=ENV['PATH'])
        if not program:
            fail('network_inventory_unavailable')
        status, output, _ = self.command([program, '-j', '-4', *arguments])
        if status:
            fail('network_inventory_unavailable')
        value = decode_json(output)
        if type(value) is not list:
            fail('network_inventory_unavailable')
        return value

    def dns(self, hostname: str) -> list[str]:
        try:
            return sorted({row[4][0] for row in socket.getaddrinfo(hostname, None, socket.AF_INET, socket.SOCK_STREAM)})
        except OSError:
            fail('vpn_endpoint_dns_unavailable')


def stage_bundle(directory: Path, origin: str, url: str, expected: str, system: System) -> dict:
    if not HASH.fullmatch(expected):
        fail('invalid_source_pin')
    parsed, base = urlsplit(url), urlsplit(origin)
    if parsed.scheme != base.scheme or parsed.netloc != base.netloc or parsed.path != '/downloads/vpn-node-bundle.json' or parsed.query != 'sha256=' + expected or parsed.fragment:
        fail('source_bundle_origin_mismatch')
    raw = system.request(origin, parsed.path + '?' + parsed.query, None, limit=MAX_BUNDLE)
    if digest(raw) != expected:
        fail('source_bundle_checksum_mismatch')
    value = decode_json(raw, MAX_BUNDLE)
    if type(value) is not dict or set(value) != {'schemaVersion', 'files'} or value['schemaVersion'] != 1 or type(value['files']) is not list or len(value['files']) != len(FILES):
        fail('invalid_source_bundle')
    files = {}
    for item in value['files']:
        if type(item) is not dict or set(item) != {'path', 'sha256', 'content'} or item['path'] not in FILES or item['path'] in files or type(item['content']) is not str:
            fail('invalid_source_bundle')
        content = item['content'].encode('utf-8')
        if digest(content) != item['sha256']:
            fail('source_bundle_checksum_mismatch')
        files[item['path']] = (item['sha256'], content)
    if files.keys() != FILES or digest(Path(__file__).read_bytes()) != files['onboard.py'][0]:
        fail('bootstrap_source_pin_mismatch')
    source = directory / 'source'
    mkdir(source)
    for name, (_, content) in files.items():
        write_file(source / name, content)
    manifest = {'bundleSha256': expected, 'files': {name: value[0] for name, value in files.items()}}
    write_file(directory / 'source-manifest.json', canonical(manifest) + b'\n')
    return manifest


def verify_source(directory: Path) -> dict:
    manifest = decode_json(read_file(directory / 'source-manifest.json'))
    if type(manifest) is not dict or type(manifest.get('files')) is not dict or manifest['files'].keys() != FILES or not HASH.fullmatch(manifest.get('bundleSha256', '')):
        fail('source_bundle_checksum_mismatch')
    for name, expected in manifest['files'].items():
        if digest(read_file(directory / 'source' / name, MAX_BUNDLE)) != expected:
            fail('source_bundle_checksum_mismatch')
    if digest(Path(__file__).read_bytes()) != manifest['files']['onboard.py']:
        fail('bootstrap_source_pin_mismatch')
    return manifest


def module(directory: Path, name: str):
    path = directory / 'source' / (name + '.py')
    protected_path(path, file=True)
    if name in sys.modules:
        loaded = sys.modules[name]
        if Path(getattr(loaded, '__file__', '')).absolute() != path.absolute():
            fail('reviewed_module_conflict')
        return loaded
    spec = importlib.util.spec_from_file_location(name, path)
    loaded = importlib.util.module_from_spec(spec)
    sys.modules[name] = loaded
    spec.loader.exec_module(loaded)
    return loaded


def validate_node(node: dict, node_id: str, revision: int | None = None) -> dict:
    if (type(node) is not dict or node.get('id') != node_id or not UUID.fullmatch(node_id) or
            revision is not None and node.get('revision') != revision or
            any(type(node.get(key)) is not str or not IDENTIFIER.fullmatch(node[key]) for key in ('tenantId', 'hostId')) or
            type(node.get('configurationRevision')) is not int or node['configurationRevision'] < 1 or
            type(node.get('configurationSha256')) is not str or not HASH.fullmatch(node['configurationSha256']) or
            type(node.get('allowedPorts')) is not list or not 1 <= len(node['allowedPorts']) <= len(PROTOCOLS)):
        fail('node_configuration_mismatch')
    host, port = https_origin(node.get('controlOrigin'))
    if node.get('controlPort') != port or type(node.get('namespace')) is not str or not re.fullmatch(r'jrt-[a-z0-9-]{1,27}', node['namespace']):
        fail('node_configuration_mismatch')
    try:
        public = ipaddress.IPv4Address(node['publicAddress'])
        pool = ipaddress.IPv4Network(node['subnetCidr'], strict=True)
        gateway = ipaddress.IPv4Address(node['gateway'])
        private = any(pool.subnet_of(ipaddress.IPv4Network(cidr)) for cidr in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'))
        if not public.is_global or str(public) != node['publicAddress'] or not private or not 16 <= pool.prefixlen <= 30 or gateway not in pool or gateway in (pool.network_address, pool.broadcast_address):
            raise ValueError()
    except (KeyError, TypeError, ValueError):
        fail('node_configuration_mismatch')
    if type(node.get('vpnEndpoint')) is not str or not re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?', node['vpnEndpoint']) or '.' not in node['vpnEndpoint']:
        fail('node_configuration_mismatch')
    protocols, listeners = set(), set()
    for item in node['allowedPorts']:
        if type(item) is not dict or set(item) != {'protocol', 'transport', 'port'} or item['protocol'] not in PROTOCOLS or type(item['port']) is not int or not 1 <= item['port'] <= 65535:
            fail('node_configuration_mismatch')
        transport = 'udp' if item['protocol'] in ('wireguard', 'l2tp_ike', 'l2tp_nat_t') else 'tcp'
        if item['transport'] != transport or item['protocol'] in protocols or (transport, item['port']) in listeners or item['protocol'] == 'controller' and item['port'] != port:
            fail('node_configuration_mismatch')
        if item['protocol'] == 'l2tp_ike' and item['port'] != 500 or item['protocol'] == 'l2tp_nat_t' and item['port'] != 4500:
            fail('l2tp_standard_ports_required')
        protocols.add(item['protocol']);listeners.add((transport, item['port']))
    if 'controller' not in protocols or len(protocols) < 2 or ('l2tp_ike' in protocols) != ('l2tp_nat_t' in protocols):
        fail('node_configuration_mismatch')
    # Exactly the registry's stable connection field/port order and JSON encoding.
    connection = {key: node[key] for key in ('vpnEndpoint', 'publicAddress', 'controlOrigin', 'controlPort', 'allowedPorts', 'subnetCidr', 'gateway', 'hostId', 'namespace')}
    connection['allowedPorts'] = [{key: item[key] for key in ('protocol', 'transport', 'port')} for item in sorted(node['allowedPorts'], key=lambda item: PROTOCOLS.index(item['protocol']))]
    if digest(json.dumps(connection, separators=(',', ':'), ensure_ascii=False).encode('utf-8')) != node['configurationSha256']:
        fail('node_configuration_mismatch')
    return node


def choose_identity(directory: Path, node: dict, origin: str, selected: str | None, enrollment) -> tuple[Path, dict]:
    spec = {'schemaVersion': 1, 'hostId': node['hostId'], 'tenantId': node['tenantId'], 'vpnEndpoint': node['vpnEndpoint'], 'controlOrigin': node['controlOrigin'], 'erpOrigin': origin}
    if selected:
        target = Path(selected)
    elif LEGACY_IDENTITY.exists():
        # Preserve the existing Oracle identity only for its exact declared scope.
        previous, _ = enrollment.identity_material(LEGACY_IDENTITY, owner=os.geteuid())
        target = LEGACY_IDENTITY if previous == spec else IDENTITY_ROOT / node['id']
    else:
        target = IDENTITY_ROOT / node['id']
    if target.exists() or target.is_symlink():
        previous, _ = enrollment.identity_material(target, owner=os.geteuid())
        if previous != spec:
            fail('existing_identity_scope_mismatch')
        return target, enrollment.identity_report(target, owner=os.geteuid())
    if not selected:
        mkdir(IDENTITY_ROOT)
    return target, enrollment.initialize(spec, target, owner=os.geteuid())


def verify_public_enrollment(directory: Path, node: dict, identity: dict, identity_path: Path, enrollment):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    value = node.get('enrollment')
    if type(value) is not dict or any(value.get(name) != expected for name, expected in {
            'responseKeyId': identity['responseKey']['keyId'], 'responsePublicKey': identity['responseKey']['publicKey'],
            'wireguardPublicKey': identity['wireguard']['serverPublicKey'], 'csrSha256': identity['controlTls']['csrSha256']}.items()):
        fail('enrollment_identity_mismatch')
    try:
        returned_csr = value['csrPem']
        if type(returned_csr) is not str or len(returned_csr) > 16384 or not re.fullmatch(r'-----BEGIN CERTIFICATE REQUEST-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE REQUEST-----\s*', returned_csr):
            raise ValueError()
        returned_der = x509.load_pem_x509_csr(returned_csr.encode('ascii')).public_bytes(serialization.Encoding.DER)
        original_der = x509.load_pem_x509_csr(identity['controlTls']['csrPem'].encode('ascii')).public_bytes(serialization.Encoding.DER)
        if returned_der != original_der or digest(returned_der) != value['csrSha256']:
            raise ValueError()
    except (KeyError, TypeError, ValueError, UnicodeError):
        fail('enrollment_identity_mismatch')
    for key in ('requestKeyId', 'responseKeyId'):
        if type(value.get(key)) is not str or not IDENTIFIER.fullmatch(value[key]):
            fail('enrollment_identity_mismatch')
    try:
        request_public = base64.urlsafe_b64decode(value['requestPublicKey'] + '=')
        if len(request_public) != 32 or not any(request_public) or value['requestPublicKey'] == value['responsePublicKey']:
            raise ValueError()
    except (KeyError, TypeError, ValueError):
        fail('enrollment_identity_mismatch')
    spec, material = enrollment.identity_material(identity_path, owner=os.geteuid())
    hostname, _, public = enrollment._control_identity(spec, material)
    now = datetime.now(timezone.utc)
    for key, checksum, filename in (('certificatePem', 'certificateSha256', 'node-identity.pem'), ('caPem', 'caSha256', 'node-ca.pem')):
        if type(value.get(key)) is not str or len(value[key]) > 16384 or 'PRIVATE KEY' in value[key]:
            fail('invalid_public_enrollment_certificate')
        certificates = enrollment.parse_certificates(value[key].encode('ascii'), 1)
        certificate = certificates[0]
        if certificate.fingerprint(hashes.SHA256()).hex() != value.get(checksum):
            fail('public_certificate_fingerprint_mismatch')
        if key == 'certificatePem':
            enrollment.validate_leaf(certificate, hostname, now)
            if certificate.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo) != public:
                fail('enrollment_identity_mismatch')
            expected_uri = 'urn:erp:vpn:' + quote(node['tenantId'], safe="-_.!~*'()") + ':' + node['id'] + ':' + node['configurationSha256']
            if certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.UniformResourceIdentifier) != [expected_uri]:
                fail('enrollment_identity_mismatch')
        elif not enrollment.current_ca(certificate, now):
            fail('invalid_public_enrollment_certificate')
        write_file(directory / filename, certificate.public_bytes(serialization.Encoding.PEM))
    enrollment._verify_control_chain(enrollment.OpenSSLSystem(), hostname, directory / 'node-identity.pem', directory / 'node-ca.pem')


def network_plan(node: dict, system: System, *, selected_address: str | None = None, selected_interface: str | None = None) -> tuple[dict, dict]:
    addresses = system.kernel(['address', 'show'])
    routes = system.kernel(['route', 'show', 'table', 'all'])
    defaults = [row for row in routes if row.get('dst') in ('default', '0.0.0.0/0') and row.get('table') in (None, 'main', 254) and row.get('dev')]
    if selected_interface is None:
        if not defaults:
            fail('uplink_selection_required')
        metric = min(row.get('metric', 0) for row in defaults)
        interfaces = {row['dev'] for row in defaults if row.get('metric', 0) == metric}
        if len(interfaces) != 1:
            fail('uplink_selection_required')
        selected_interface = next(iter(interfaces))
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,14}', selected_interface):
        fail('uplink_selection_required')
    local = {entry['local'] for row in addresses if row.get('ifname') == selected_interface for entry in row.get('addr_info', []) if entry.get('family') == 'inet' and entry.get('scope') == 'global' and 'local' in entry}
    if selected_address is None:
        if len(local) != 1:
            fail('listen_address_selection_required')
        selected_address = next(iter(local))
    if selected_address not in local:
        fail('listen_address_not_on_uplink')
    address = ipaddress.IPv4Address(selected_address)
    if address.is_loopback or address.is_unspecified or address.is_multicast:
        fail('listen_address_not_on_uplink')
    answers = system.dns(node['vpnEndpoint'])
    if answers != [node['publicAddress']]:
        fail('vpn_endpoint_dns_mismatch', {'dnsAddresses': answers[:16]})
    occupied = [ipaddress.IPv4Network(node['subnetCidr'])]
    for row in routes:
        destination = row.get('dst')
        if destination not in (None, 'default', '0.0.0.0/0') and ':' not in destination:
            try:
                occupied.append(ipaddress.IPv4Network(destination, strict=False))
            except ValueError:
                fail('network_inventory_unavailable')
    start = int(digest(node['id'].encode())[:8], 16)
    chosen = None
    for reserve in ('10.255.0.0/16', '172.31.0.0/16', '192.168.0.0/16'):
        network = ipaddress.IPv4Network(reserve)
        for offset in range(network.num_addresses // 4):
            candidate = ipaddress.IPv4Network((int(network.network_address) + ((start + offset) % (network.num_addresses // 4)) * 4, 30))
            if not any(candidate.overlaps(existing) for existing in occupied):
                chosen = candidate
                break
        if chosen:
            break
    if chosen is None:
        fail('namespace_link_network_unavailable')
    suffix = digest(node['id'].encode())[:10]
    result = {'hostAddress': str(chosen.network_address + 1) + '/30', 'namespaceAddress': str(chosen.network_address + 2) + '/30',
              'uplinkInterface': selected_interface, 'hostInterface': 'jrh' + suffix, 'namespaceInterface': 'jrn' + suffix,
              'listenAddress': selected_address, 'endpointMappingVerified': True}
    # This flag binds operator-configured DNS and a real local interface. It
    # deliberately does not attest cloud ingress or compare NAT egress IPs.
    evidence = {'method': 'configured-public-dns-and-observed-local-interface', 'checkedAt': timestamp(), 'publicAddress': node['publicAddress'],
                'dnsAddresses': answers, 'listenAddress': selected_address, 'uplinkInterface': selected_interface, 'externalIngressVerified': False}
    return result, evidence


def transport_tls(identity_path: Path, selected: dict | None) -> dict | None:
    value = selected or {'certificate': str(identity_path / 'control.crt.pem'), 'privateKey': str(identity_path / 'control.key.pem'), 'ca': str(identity_path / 'control-ca.pem')}
    if not all(Path(path).exists() for path in value.values()):
        if selected:
            fail('transport_tls_file_missing')
        return None
    for name, path in value.items():
        read_file(Path(path), 32768, private=name == 'privateKey')
    return value


def host_config(directory: Path, state: dict, trust: dict, network: dict, transport: dict) -> dict:
    node, identity, manifest = state['node'], state['identity'], verify_source(directory)
    identity_path = Path(state['identityDirectory'])
    protocols, selected = {}, {item['protocol']: item['port'] for item in node['allowedPorts']}
    for protocol in ('wireguard', 'l2tp', 'sstp', 'openvpn'):
        selected_key = 'l2tp_ike' if protocol == 'l2tp' else protocol
        if selected_key not in selected:
            continue
        settings = {'endpoint': node['vpnEndpoint'], 'port': 1701 if protocol == 'l2tp' else selected[selected_key]}
        if protocol == 'wireguard':
            settings.update(serverPublicKey=identity['wireguard']['serverPublicKey'], serverPrivateKeyFile=str(identity_path / 'wireguard.key'))
        elif protocol == 'l2tp':
            settings.update(ipsecSecretFile=str(identity_path / 'l2tp-ipsec.psk'), ipsecSecretSha256=identity['l2tp']['ipsecSecretSha256'])
        else:
            settings.update(serverCertificateFile=str(identity_path / 'vpn-server.pem'), serverKeyFile=str(identity_path / 'vpn-server.key.pem'), serverCaFile=str(identity_path / 'vpn-ca.pem'))
            if protocol == 'openvpn':
                settings.update(allowPasswordTls=True, openvpnCompatibility='routeros6', auth='SHA1')
        protocols[protocol] = settings
    if not protocols:
        fail('select_a_vpn_protocol')
    assignment = {'tenantId': node['tenantId'], 'namespace': node['namespace'], 'pool': {'cidr': node['subnetCidr'], 'gateway': node['gateway']},
                  'protocols': protocols, 'network': network, 'installerTrust': trust['installerTrust'],
                  'nodeEnrollment': {'nodeId': node['id'], 'configurationSha256': node['configurationSha256']}}
    return {'hostId': node['hostId'], 'responseKeyId': identity['responseKey']['keyId'], 'responsePrivateKeyFile': str(identity_path / 'response.raw32'),
            'storageKeyFile': str(identity_path / 'storage.raw32'),
            'requestKeys': {node['enrollment']['requestKeyId']: {'publicKey': node['enrollment']['requestPublicKey'], 'tenantIds': [node['tenantId']]}},
            'assignments': {node['tenantId']: assignment}, 'listenAddress': network['listenAddress'], 'listenPort': node['controlPort'], 'localHttp': False,
            'tlsServerName': https_origin(node['controlOrigin'])[0], 'tlsCertificateFile': transport['certificate'], 'tlsPrivateKeyFile': transport['privateKey'], 'tlsCaFile': transport['ca'],
            'stateDirectory': '/var/lib/jupiter-router-tunnel-state', 'nativeStateDirectory': '/var/lib/jupiter-router-tunnel-native',
            'dependencyManifestFile': str(DEPENDENCY_MANIFEST), 'bundleSha256': {name: manifest['files'][name] for name in RUNTIME_FILES},
            'firewall': {'autoProbeOnBoot': True}, 'managementGateway': {'enabled': True, 'maxStreams': 8, 'maxPerRouter': 2}}


def program(directory: Path, name: str, arguments: list[str], system: System, *, timeout: int = 60):
    status, stdout, stderr = system.command(['/usr/bin/python3', '-I', '-B', str(directory / 'source' / (name + '.py')), *arguments], timeout=timeout)
    suffix = secrets.token_hex(5)
    write_file(directory / (name + '-' + suffix + '.private-stdout'), stdout)
    write_file(directory / (name + '-' + suffix + '.private-stderr'), stderr)
    if status:
        reason, details = name.replace('_', '-') + '_failed', {}
        for raw in (stdout, stderr):
            try:
                value = decode_json(raw, MAX_BUNDLE)
                if type(value) is dict and type(value.get('code')) is str and re.fullmatch(r'[a-z0-9_]{1,96}', value['code']):
                    reason = value['code']
                    # Only already sanitized public diagnostics cross the host boundary.
                    for key in ('packageChanges', 'directoryConflicts', 'directoryConflictsTruncated', 'destination'):
                        if key in value:
                            details[key] = value[key]
            except OnboardingError:
                pass
        fail(reason, details)
    return decode_json(stdout, MAX_BUNDLE)


def dependency_summary(value: dict) -> dict:
    plan = value['plan']
    packages = []
    for record in plan['newPackages']:
        review = record['review']
        packages.append({**{key: record[key] for key in ('name', 'version', 'architecture', 'sha256', 'bytes', 'url')},
                         'maintainerScripts': review['maintainerScripts'], 'units': review['units'], 'initScripts': review['initScripts'],
                         'preservedDirectoryCount': len(review['existingDirectories']),
                         'preservedDirectoryDifferenceCount': len(review['preservedDirectoryDifferences']),
                         'preservedDirectoryDifferences': review['preservedDirectoryDifferences'][:64],
                         'preservedDirectoryDifferencesTruncated': len(review['preservedDirectoryDifferences']) > 64})
    return {'planSha256': value['planSha256'], 'platform': plan['platform'], 'newPackages': packages, 'serviceMasks': plan['serviceMasks'],
            'packageUpgrades': False, 'packageRemovals': False, 'automaticAptRefresh': False, 'existingServicesChanged': False}


def public_report(directory: Path, state: dict) -> dict:
    node = state.get('node') or {}
    report = {'schemaVersion': 1, 'kind': 'vpn-node-host-preparation', 'checkedAt': timestamp(), 'nodeId': state['nodeId'],
              'tenantId': node.get('tenantId'), 'configurationRevision': node.get('configurationRevision'), 'configurationSha256': node.get('configurationSha256'),
              'sourceBundleSha256': state['bundleSha256'], 'stage': state['stage'], 'completed': state.get('completed', False), 'installed': state.get('installed', False),
              'externalIngressVerified': False, 'productionTunnelsVerified': False, 'managementTransports': [],
              'reportDirectory': str(directory), 'identityDirectory': state.get('identityDirectory'), 'code': state.get('code'),
              'network': state.get('networkEvidence'), 'observedPublicAddress': state.get('observedPublicAddress'),
              'transportTlsAvailable': bool(state.get('transportTls')), 'dependencies': state.get('dependencySummary'),
              'details': state.get('details', {}), 'reportUploaded': state.get('reportUploaded', False)}
    if state.get('planSha256'):
        arguments = ['sudo', '/usr/bin/python3', '-I', '-B', str(directory / 'source' / 'onboard.py'), 'apply', '--directory', str(directory), '--approve-dependency-plan', state['planSha256']]
        report['applyArguments'] = arguments
        report['applyCommand'] = shlex.join(arguments)
    if len(canonical(report)) > MAX_REPORT:
        fail('public_report_too_large')
    return report


def signed_report(directory: Path, state: dict) -> dict:
    """Exact allowlisted ERP report; no local logs, keys, tokens or shell text."""
    dependencies = state.get('dependencySummary') or {}
    packages = []
    for item in dependencies.get('newPackages', []):
        packages.append({**{key: item[key] for key in ('name', 'version', 'architecture', 'sha256', 'url', 'bytes', 'maintainerScripts', 'units')},
                         'preservedDirectoryDifferenceCount': item['preservedDirectoryDifferenceCount']})
    installed = state.get('installed') is True
    installing = installed or state['stage'].startswith('installation_')
    command = public_report(directory, state).get('applyArguments') if state.get('completed') and not installed else None
    checks = [('source', (directory / 'source-manifest.json').exists()), ('identity', bool(state.get('identityDirectory'))),
              ('enrollment', bool(state.get('node', {}).get('enrollment'))), ('network', bool(state.get('networkEvidence'))),
              ('dependencies', bool(state.get('planSha256'))), ('transport_tls', bool(state.get('transportTls')))]
    if installing:
        checks.append(('host_installation', installed))
    return {'kind': 'vpn-node-host-installation' if installing else 'vpn-node-host-preparation',
            'state': 'installed' if installed else 'prepared' if state.get('completed') else 'incomplete',
            'code': state.get('code') or ('installed' if installed else 'prepared' if state.get('completed') else 'preparation_incomplete'),
            'directory': str(directory), 'dependencyPlanSha256': state.get('planSha256'), 'packages': packages, 'applyCommand': command,
            'stages': [{'name': name, 'ok': ok, 'code': 'complete' if ok else 'pending'} for name, ok in checks],
            'activated': False, 'productionTunnelsVerified': False}


def upload_report(directory: Path, state: dict, system: System):
    if not state.get('node', {}).get('enrollment') or not state.get('identityDirectory'):
        return
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    control = module(directory, 'control')
    key = Ed25519PrivateKey.from_private_bytes(read_file(Path(state['identityDirectory']) / 'response.raw32', 32))
    envelope = {'schemaVersion': 1, 'nodeId': state['nodeId'], 'configurationSha256': state['node']['configurationSha256'],
                'timestamp': timestamp(), 'nonce': base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('='), 'report': signed_report(directory, state)}
    envelope['signature'] = base64.urlsafe_b64encode(key.sign(control.canonical(envelope))).decode().rstrip('=')
    try:
        result = decode_json(system.request(state['erpOrigin'], '/api/network/vpn-nodes/host-report', envelope))
        state['reportUploaded'] = result.get('ok') is True
    except OnboardingError:
        state['reportUploaded'] = False


def selected_tls(args) -> dict | None:
    values = (args.tls_certificate, args.tls_private_key, args.tls_ca)
    if any(values) and not all(values):
        fail('all_transport_tls_paths_required')
    return dict(zip(('certificate', 'privateKey', 'ca'), values)) if all(values) else None


def prepare(args, system: System) -> tuple[Path, dict]:
    https_origin(args.erp_origin)
    if not UUID.fullmatch(args.node_id or '') or type(args.revision) is not int or args.revision < 1 or not args.grant_stdin:
        fail('enrollment_scope_and_stdin_grant_required')
    if importlib.util.find_spec('cryptography') is None:
        fail('bootstrap_cryptography_required')
    token = sys.stdin.buffer.readline(129).strip().decode('ascii')
    if not re.fullmatch(r'[A-Za-z0-9_-]{43}', token) or len(base64.urlsafe_b64decode(token + '=')) != 32:
        fail('invalid_enrollment_grant')
    directory = Path(args.directory) if args.directory else ROOT / (args.node_id + '-' + str(args.revision))
    if directory.exists() or directory.is_symlink():
        fail('preparation_already_exists')
    if not args.directory:
        mkdir(ROOT)
    mkdir(directory)
    state = {'schemaVersion': 1, 'nodeId': args.node_id, 'grantRevision': args.revision, 'erpOrigin': args.erp_origin,
             'bundleSha256': args.bundle_sha256, 'stage': 'source', 'completed': False, 'createdAt': timestamp()}
    save_state(directory, state)
    try:
        stage_bundle(directory, args.erp_origin, args.bundle_url, args.bundle_sha256, system)
        enrollment = module(directory, 'enrollment')
        payload = {'nodeId': args.node_id, 'revision': args.revision, 'token': token, 'phase': 'prepare'}
        initial = decode_json(system.request(args.erp_origin, '/api/network/vpn-nodes/enroll', payload))
        if initial.get('ok') is not True or initial.get('schemaVersion') != 1:
            fail('erp_enrollment_rejected')
        state['node'] = validate_node(initial['node'], args.node_id, args.revision)
        state['stage'] = 'identity'
        identity_path, identity = choose_identity(directory, state['node'], args.erp_origin, args.identity_directory, enrollment)
        state.update(identityDirectory=str(identity_path), identity=identity)
        save_state(directory, state)
        payload = {'nodeId': args.node_id, 'revision': args.revision, 'token': token, 'csrPem': identity['controlTls']['csrPem'],
                   'responseKeyId': identity['responseKey']['keyId'], 'responsePublicKey': identity['responseKey']['publicKey'], 'wireguardPublicKey': identity['wireguard']['serverPublicKey']}
        state['stage'] = 'enrollment_submitting'
        save_state(directory, state)  # Never silently replay an uncertain consumed grant.
        response = decode_json(system.request(args.erp_origin, '/api/network/vpn-nodes/enroll', payload))
        token = ''
        if response.get('ok') is not True or response.get('schemaVersion') != 1:
            fail('erp_enrollment_rejected')
        enrolled = validate_node(response['node'], args.node_id, args.revision + 1)
        if enrolled['tenantId'] != state['node']['tenantId'] or enrolled['configurationSha256'] != state['node']['configurationSha256']:
            fail('node_configuration_mismatch')
        verify_public_enrollment(directory, enrolled, identity, identity_path, enrollment)
        state.update(node=enrolled, observedPublicAddress=response.get('observedPublicAddress'), stage='erp_trust')
        write_file(directory / 'public-enrollment.json', canonical(response) + b'\n')
        save_state(directory, state)
        state['installerTrust'] = enrollment.acquire_erp_trust(identity_path, owner=os.geteuid())
        state['network'], state['networkEvidence'] = network_plan(enrolled, system, selected_address=args.listen_address, selected_interface=args.uplink_interface)
        state['transportTls'] = transport_tls(identity_path, selected_tls(args))
        state['stage'] = 'dependencies'
        save_state(directory, state)
        if DEPENDENCY_MANIFEST.exists():
            installed_data = read_file(DEPENDENCY_MANIFEST, MAX_REPORT, private=False)
            installed = decode_json(installed_data)
            if installed.get('kind') != 'router-tunnel-dependencies' or not HASH.fullmatch(installed.get('planSha256', '')):
                fail('existing_dependency_manifest_invalid')
            state.update(planSha256=installed['planSha256'], dependencyManifestSha256=digest(installed_data), dependencySummary={'planSha256': installed['planSha256'], 'alreadyInstalled': True, 'newPackages': []})
        else:
            result = program(directory, 'dependencies', ['plan', '--bundle', str(directory / 'dependencies')], system, timeout=1800)
            state.update(planSha256=result['planSha256'], dependencySummary=dependency_summary(result))
        state.update(stage='prepared', completed=True, code=None if state['transportTls'] else 'transport_tls_required')
    except Exception as error:
        state.update(stage='preparation_incomplete', code=getattr(error, 'code', 'preparation_failed'), details=getattr(error, 'details', {}))
    save_state(directory, state)
    try:
        upload_report(directory, state, system)
    except Exception:
        state['reportUploaded'] = False
    save_state(directory, state)
    write_file(directory / 'public-report.json', canonical(public_report(directory, state)) + b'\n', replace=True)
    return directory, state


def apply_locked(args, system: System) -> tuple[Path, dict]:
    directory = Path(args.directory or '')
    state = decode_json(read_file(directory / 'state.json'))
    verify_source(directory)
    if state.get('installed') is True:
        return directory, state
    if state.get('stage') != 'prepared' or not state.get('completed') or not HASH.fullmatch(args.approve_dependency_plan or '') or args.approve_dependency_plan != state.get('planSha256'):
        fail('exact_reviewed_dependency_plan_required')
    if (directory / 'apply-started.json').exists():
        fail('installation_started_review_required')
    # A new node cannot replace an installed controller or its tenant assignments.
    if INSTALL_ROOT.exists() or INSTALL_ROOT.is_symlink() or CONTROLLER_UNIT.exists() or CONTROLLER_UNIT.is_symlink():
        fail('existing_controller_requires_separate_instance')
    try:
        enrollment = module(directory, 'enrollment')
        node = validate_node(state['node'], state['nodeId'])
        identity_path = Path(state['identityDirectory'])
        identity = enrollment.identity_report(identity_path, owner=os.geteuid())
        if identity != state['identity']:
            fail('identity_changed')
        verify_public_enrollment(directory, node, identity, identity_path, enrollment)
        transport = transport_tls(identity_path, selected_tls(args) or state.get('transportTls'))
        if not transport:
            fail('transport_tls_required')
        if read_file(Path(transport['certificate']), 32768, private=False) == read_file(directory / 'node-identity.pem'):
            fail('public_transport_certificate_required')
        network, state['networkEvidence'] = network_plan(node, system, selected_address=args.listen_address or state['network']['listenAddress'], selected_interface=args.uplink_interface or state['network']['uplinkInterface'])
        trust = enrollment.acquire_erp_trust(identity_path, owner=os.geteuid())
        config = host_config(directory, state, trust, network, transport)
        # Startup parser and native TLS validation are read-only and precede packages.
        control = module(directory, 'control')
        module(directory, 'firewall')
        native = module(directory, 'native')
        control.validate_host_config(config)
        native.tls_material({'endpoint': config['tlsServerName'], 'serverCertificateFile': config['tlsCertificateFile'], 'serverKeyFile': config['tlsPrivateKeyFile'], 'serverCaFile': config['tlsCaFile']})
        # The ERP verifies this signed report against its CURRENT enrollment,
        # configuration and disabled state. A stale captured plan must not
        # install a host after the installation administrator revoked the node.
        state.update(transportTls=transport, code=None)
        upload_report(directory, state, system)
        if not state.get('reportUploaded'):
            fail('erp_enrollment_recheck_required')
        # The private staged configuration may refresh its verified public ERP
        # TLS snapshot until apply-started exists; no installed file is touched.
        write_file(directory / 'installation-config.json', canonical(config) + b'\n', replace=True)
        state.update(stage='installation_started', completed=False, transportTls=transport)
        write_file(directory / 'apply-started.json', canonical({'planSha256': args.approve_dependency_plan, 'configurationSha256': node['configurationSha256'], 'startedAt': timestamp()}) + b'\n')
        save_state(directory, state)
        if state.get('dependencyManifestSha256'):
            if digest(read_file(DEPENDENCY_MANIFEST, MAX_REPORT, private=False)) != state['dependencyManifestSha256']:
                fail('existing_dependency_manifest_changed')
        else:
            program(directory, 'dependencies', ['apply', '--bundle', str(directory / 'dependencies'), '--approve-sha256', args.approve_dependency_plan], system, timeout=2400)
        program(directory, 'firewall', ['probe', '--execute-isolated-probe'], system, timeout=90)
        program(directory, 'installer', ['plan', '--config', str(directory / 'installation-config.json')], system, timeout=120)
        result = program(directory, 'installer', ['apply', '--config', str(directory / 'installation-config.json')], system, timeout=300)
        if result.get('installed') is not True:
            fail('native_installation_unconfirmed')
        state.update(stage='installed', installed=True, completed=True, code=None, details={}, nativeResult=result)
    except Exception as error:
        started = (directory / 'apply-started.json').exists()
        state.update(stage='installation_incomplete' if started else 'prepared', completed=not started,
                     code=getattr(error, 'code', 'installation_failed'), details=getattr(error, 'details', {}))
    save_state(directory, state)
    try:
        upload_report(directory, state, system)
    except Exception:
        state['reportUploaded'] = False
    save_state(directory, state)
    write_file(directory / 'public-report.json', canonical(public_report(directory, state)) + b'\n', replace=True)
    return directory, state


def apply(args, system: System) -> tuple[Path, dict]:
    with directory_lock(Path(args.directory or '')):
        return apply_locked(args, system)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('prepare', 'apply', 'report'), nargs='?', default='prepare')
    parser.add_argument('--erp-origin')
    parser.add_argument('--node-id')
    parser.add_argument('--revision', type=int)
    parser.add_argument('--bundle-url')
    parser.add_argument('--bundle-sha256')
    parser.add_argument('--grant-stdin', action='store_true')
    parser.add_argument('--directory')
    parser.add_argument('--identity-directory')
    parser.add_argument('--approve-dependency-plan')
    parser.add_argument('--tls-certificate')
    parser.add_argument('--tls-private-key')
    parser.add_argument('--tls-ca')
    parser.add_argument('--listen-address')
    parser.add_argument('--uplink-interface')
    parser.add_argument('--upload', action='store_true', help='Retry a fresh signed public report without replaying enrollment or installation')
    args = parser.parse_args(argv)
    try:
        if os.geteuid() != 0:
            fail('host_privileges_required')
        os.umask(0o077)
        if args.operation == 'prepare':
            directory, state = prepare(args, System())
        elif args.operation == 'apply':
            directory, state = apply(args, System())
        else:
            directory = Path(args.directory or '')
            with directory_lock(directory):
                state = decode_json(read_file(directory / 'state.json'))
                if args.upload:
                    verify_source(directory)
                    upload_report(directory, state, System())
                    save_state(directory, state)
        print(json.dumps(public_report(directory, state), sort_keys=True, indent=2))
        return 0 if state.get('completed') and not state.get('code') else 1
    except Exception as error:
        code = getattr(error, 'code', 'onboarding_failed')
        print(json.dumps({'ok': False, 'code': code, 'installed': False, 'externalIngressVerified': False, 'productionTunnelsVerified': False}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
