"""Exercise real API, API-SSL and HTTPS REST on two disposable RouterOS CHRs.

This is an explicit native integration lane, not a synthetic unit test. Both
guests use temporary snapshots, restricted QEMU networking and loopback-only
forwarding. The second CHR establishes an actual PPPoE session for exact-session
Kick tests. No Agent script, production endpoint or production data is used.

Oracle regression lane: python3 scripts/test-mikrotik-native-chr.py
Local fixture: python3 scripts/test-mikrotik-native-chr.py --image /path/chr.img \
         --qemu /path/qemu-system-x86_64
Requires pexpect, OpenSSL, QEMU, Node and the repository's TypeScript dependency.
"""
import argparse
import functools
import hashlib
import http.server
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import stat
import subprocess
import tempfile
import threading
import time

import pexpect

FACTORY_IMAGE = Path("/usr/local/share/mikrotik-chr/chr-arm64-clean.qcow2")


def verified_factory_image(image=FACTORY_IMAGE):
    """Use the same installed, immutable factory contract as canonical Oracle QA."""
    manifest = image.with_suffix(".json")
    for path in (image, manifest):
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o222:
            raise AssertionError("A root-owned read-only factory image and manifest are required")
    metadata = json.loads(manifest.read_text())
    if metadata.get("version") != "7.24.5" or metadata.get("guest_arch") != "x86_64":
        raise AssertionError("Unexpected CHR factory image version or architecture")
    with image.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != metadata.get("sha256"):
            raise AssertionError("Factory image checksum mismatch")
    return image


def isolated_image(directory, requested=None, qemu_img="qemu-img"):
    """Never boot the installed disk directly or use the live CHR as a fallback."""
    source = verified_factory_image() if requested is None else requested.resolve()
    assert source.is_file(), "Provide a pristine RouterOS 7.24.5 CHR image"
    target = directory / "chr.img"
    with source.open("rb") as stream:
        qcow = stream.read(4) == b"QFI\xfb"
    if requested is None and not qcow:
        raise AssertionError("The canonical factory image must be QCOW2")
    if qcow:
        subprocess.run([qemu_img, "convert", "-f", "qcow2", "-O", "raw", str(source), str(target)],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=120)
    else:
        shutil.copyfile(source, target)
    os.chmod(target, 0o600)
    return target


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def run(*args):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=30)


class Files(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


class Guest:
    prompt = r"\[admin@[^\]\r\n]+\]\s*>"
    ansi = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
    errors = re.compile(r"(?im)^(?:script error:|syntax error|failure:|expected end of command|bad command name|input does not match|error:)")

    def __init__(self, qemu, image, nic, link, label):
        self.label = label
        self.process = pexpect.spawn(qemu, [
            "-accel", "tcg", "-m", "256", "-cpu", "max",
            "-drive", f"file={image},format=raw,if=ide,snapshot=on",
            "-netdev", nic, "-device", f"e1000,netdev=management,mac=02:00:00:01:{label}:01",
            "-netdev", link, "-device", f"e1000,netdev=pppoe,mac=02:00:00:01:{label}:02",
            "-display", "none", "-monitor", "none", "-serial", "stdio", "-no-reboot",
        ], echo=False, encoding="utf-8", codec_errors="replace", timeout=90)

    def _login_console(self, password):
        """Synchronize the first-boot console before sending credential commands."""
        guest = self.process
        try:
            guest.expect(r"(?i)login:")
            guest.send("admin+ct\r")
            guest.expect(r"(?i)password:")
            guest.send("\r")
            for _ in range(10):
                step = guest.expect([self.prompt, r"(?i)\[y/n\]", r"(?i)(?:new|repeat)[^\r\n]*password\s*[:>]", r"(?i)press enter"])
                if step == 0:
                    break
                guest.send(("n" if step == 1 else password if step == 2 else "") + "\r")
            else:
                raise AssertionError("Disposable CHR did not finish initial setup")
            # First boot can leave banners or a repeated prompt in the buffer.
            # Only an evaluated reply (not the echoed split literal) establishes
            # the boundary for the next command's response.
            guest.send(':put ("API-FIXTURE-" . "READY")\r')
            guest.expect_exact("API-FIXTURE-READY")
            guest.expect(self.prompt)
        except (pexpect.TIMEOUT, pexpect.EOF):
            raise AssertionError("Disposable CHR login did not reach a synchronized console") from None
        self.command(f'/user set [find where name="admin"] password="{password}"', sensitive=True)
        return self.command(":put [/system resource get version]")

    def login(self, password):
        version = self._login_console(password)
        assert re.search(r"(?m)^7\.24\.5(?:\s|$)", version), "Native verification requires RouterOS 7.24.5"

    def command(self, line, sensitive=False):
        assert len(line.encode()) <= 240 and "\n" not in line and "\r" not in line, "Serial transport must stay below UART paste limits"
        self.process.send(line + "\r")
        try:
            self.process.expect(self.prompt)
        except (pexpect.TIMEOUT, pexpect.EOF) as error:
            message = "Disposable CHR serial command timed out" if isinstance(error, pexpect.TIMEOUT) else "Disposable CHR serial console closed"
            if sensitive:
                raise AssertionError(message) from None
            raise AssertionError(message) from error
        result = self.ansi.sub("", self.process.before).replace("\r", "")
        if self.errors.search(result):
            raise AssertionError("Disposable CHR rejected a fixture credential command" if sensitive else result[-800:])
        return result

    def fetch(self, name):
        result = self.command(f':put ([/tool fetch url=http://10.0.2.100/{name} dst-path={name} as-value]->"status")')
        assert "finished" in result, "Isolated fixture file transfer failed"

    def close(self):
        if self.process.isalive():
            self.process.terminate(force=True)
        self.process.close(force=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", type=Path, help="Explicit pristine local fixture; default is the verified installed Oracle factory image")
    parser.add_argument("--qemu", default="qemu-system-x86_64")
    parser.add_argument("--qemu-img", default="qemu-img")
    parser.add_argument("--output", type=Path, help="Optional JSON verification receipt; contains no fixture credentials")
    args = parser.parse_args()
    repository = Path(__file__).resolve().parents[1]
    guests = []
    with tempfile.TemporaryDirectory(prefix="jos-native-api-chr-") as temporary:
        directory = Path(temporary)
        os.chmod(directory, 0o700)
        image = isolated_image(directory, args.image, args.qemu_img)
        run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-sha256",
            "-keyout", str(directory / "ca.key"), "-out", str(directory / "ca.crt"), "-subj", "/CN=Isolated native API fixture CA")
        run("openssl", "req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", str(directory / "server.key"),
            "-out", str(directory / "server.csr"), "-subj", "/CN=native.fixture.example")
        (directory / "extensions.cnf").write_text("subjectAltName=DNS:native.fixture.example,DNS:changed.fixture.example\n"
            "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n")
        run("openssl", "x509", "-req", "-in", str(directory / "server.csr"), "-CA", str(directory / "ca.crt"),
            "-CAkey", str(directory / "ca.key"), "-CAcreateserial", "-out", str(directory / "server.crt"),
            "-days", "2", "-sha256", "-extfile", str(directory / "extensions.cnf"))
        handler = functools.partial(Files, directory=str(directory))
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        ports = {key: free_port() for key in ("api", "api_ssl", "rest", "link")}
        # These conventional guest ports exist only inside the isolated fixture.
        # Application code receives the dynamically assigned loopback forwards.
        nic = "user,id=management,restrict=on"
        nic += f",guestfwd=tcp:10.0.2.100:80-cmd:/usr/bin/nc 127.0.0.1 {server.server_port}"
        for key, guest_port in (("api", 8728), ("api_ssl", 8729), ("rest", 443)):
            nic += f",hostfwd=tcp:127.0.0.1:{ports[key]}-10.0.2.19:{guest_port}"
        password = secrets.token_urlsafe(18)
        read_only_password = secrets.token_urlsafe(18)
        client_password = secrets.token_urlsafe(18)
        session_password = secrets.token_urlsafe(18)
        try:
            print("START two snapshot-only CHRs; restricted loopback networking", flush=True)
            router = Guest(args.qemu, image, nic, f"socket,id=pppoe,listen=127.0.0.1:{ports['link']}", "01")
            guests.append(router)
            router.login(password)
            client = Guest(args.qemu, image, "user,id=management,restrict=on",
                f"socket,id=pppoe,connect=127.0.0.1:{ports['link']}", "02")
            guests.append(client)
            client.login(client_password)
            router.command("/system identity set name=Phase1-API-Fixture")
            router.command("/ip address add address=10.0.2.19/24 interface=ether1")
            for name in ("ca.crt", "server.crt", "server.key"):
                router.fetch(name)
                router.command(f'/certificate import file-name={name} passphrase=""')
            router.command('/certificate set [find where common-name="native.fixture.example"] name=fixture-api-server trusted=yes')
            router.command('/ip service set api disabled=no address="" port=8728')
            router.command('/ip service set api-ssl disabled=no address="" port=8729 certificate=fixture-api-server')
            router.command('/ip service set www-ssl disabled=no address="" port=443 certificate=fixture-api-server')
            router.command('/user group add name=fixture-api-readonly policy=read,api,rest-api,test,sensitive')
            router.command(f'/user add name=fixture-api-readonly group=fixture-api-readonly password="{read_only_password}"', sensitive=True)
            router.command('/ip pool add name=fixture-pool ranges=198.18.0.2-198.18.0.10')
            router.command('/ppp profile add name=fixture-profile local-address=198.18.0.1 remote-address=fixture-pool rate-limit=1M/1M')
            router.command('/queue simple add name=fixture-queue target=198.18.0.2/32 max-limit=2M/2M')
            router.command('/interface pppoe-server server add interface=ether2 service-name=phase1-fixture default-profile=fixture-profile authentication=pap,chap disabled=no')
            client.command('/system identity set name=Phase1-PPPoE-Fixture')
            client.command('/interface pppoe-client add name=fixture-client interface=ether2 service-name=phase1-fixture '
                f'user=fixture-session password="{session_password}" add-default-route=no use-peer-dns=no disabled=no', sensitive=True)
            config = {"ports": ports, "host": "native.fixture.example", "username": "admin", "password": password,
                "readOnlyUsername": "fixture-api-readonly", "readOnlyPassword": read_only_password,
                "sessionPassword": session_password, "ca": str(directory / "ca.crt"), "expectedVersion": "7.24.5"}
            config_path = directory / "driver.json"
            config_path.write_text(json.dumps(config))
            os.chmod(config_path, 0o600)
            print("READY genuine RouterOS API/API-SSL/HTTPS; PPPoE peer attempting isolated session", flush=True)
            result = subprocess.run(["node", "--no-warnings", str(repository / "scripts/fixtures/mikrotik-native-chr.cjs"), str(config_path)],
                cwd=repository, text=True, timeout=420)
            if result.returncode:
                # Driver assertions use fixed identifiers; never dump RouterOS
                # command transcripts, fixture credentials or response payloads.
                raise AssertionError("Native RouterOS API integration failed")
            receipt = {"result": "passed", "routeros": "7.24.5", "environment": "two disposable QEMU TCG CHRs",
                "network": "restricted, loopback management and isolated PPPoE link",
                "verified": ["API", "API-SSL", "HTTPS REST", "create/readback", "enable/disable", "interfaces/queues",
                    "actual PPPoE uptime", "actual signed exact-session Kick", "TLS rejection", "tenant/credential/identity separation"],
                "production_router_calls": 0, "production_cloudflare_socket_runtime": False,
                "completed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
            if args.output:
                args.output.parent.mkdir(parents=True, exist_ok=True)
                args.output.write_text(json.dumps(receipt, indent=2) + "\n")
            print("PASS native integration receipt: " + json.dumps(receipt), flush=True)
        finally:
            for guest in reversed(guests):
                guest.close()
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main()
