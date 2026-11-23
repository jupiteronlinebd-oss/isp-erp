"""Import the published installer on a disposable, network-isolated RouterOS CHR."""
import functools
import hashlib
import http.server
from pathlib import Path
import re
import secrets
import shutil
import sys
import threading

import pexpect


workspace = Path(sys.argv[1]).resolve()
served = workspace / "downloads"
served.mkdir(exist_ok=True)
source = Path("public/downloads/JOS-R5-monitor-update.rsc")
shutil.copyfile(source, served / "update.rsc")
shutil.copyfile(workspace / "fixture.txt", served / "fixture.txt")
fixture_digest = hashlib.sha512((served / "fixture.txt").read_bytes()).hexdigest()

handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(served))
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
# The guest can reach only this fixture server. No port is forwarded into the guest.
nic = f"user,id=fixture,restrict=on,guestfwd=tcp:10.0.2.100:80-tcp:127.0.0.1:{server.server_port}"
guest = pexpect.spawn("qemu-system-x86_64", [
    "-accel", "tcg", "-m", "512", "-cpu", "max",
    "-drive", f"file={workspace / 'chr.img'},format=raw,if=ide,snapshot=on",
    "-netdev", nic, "-device", "e1000,netdev=fixture",
    "-display", "none", "-monitor", "none", "-serial", "stdio", "-no-reboot",
], echo=False, encoding="utf-8", codec_errors="replace", timeout=90)
prompt = r"\[admin@[^\]\r\n]+\]\s*>"
errors = re.compile(r"(?im)^(?:script error:|syntax error|failure:|expected end of command|bad command name|input does not match|error:|.*\berror\(s\) in import file)")
ansi = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")


def command(line):
    marker = secrets.token_hex(6)
    guest.send(line + "\r")
    guest.send(f':put ("R5-DONE-" . "{marker}")\r')
    guest.expect_exact("R5-DONE-" + marker)
    result = ansi.sub("", guest.before).replace("\r", "")
    guest.expect(prompt)
    match = errors.search(result)
    if match:
        start = result.rfind("#line", 0, match.start())
        raise AssertionError(repr(result[max(0, start, match.start() - 650):match.end() + 500]))
    return result


def require_output(line, expected):
    result = command(line)
    if expected not in result:
        raise AssertionError(f"Expected {expected!r}. Guest returned {result[-900:]!r}")


try:
    guest.expect(r"(?i)login:")
    guest.send("admin+ct\r")
    guest.expect(r"(?i)password:")
    guest.send("\r")
    password = secrets.token_urlsafe(16)
    for _ in range(10):
        step = guest.expect([prompt, r"(?i)\[y/n\]", r"(?i)(?:new|repeat)[^\r\n]*password\s*[:>]", r"(?i)press enter"])
        if step == 0:
            break
        guest.send(("n" if step == 1 else password if step == 2 else "") + "\r")
    else:
        raise RuntimeError("CHR console did not finish initial setup")
    # First-boot setup may repaint its last prompt. Discard any pending console echo.
    guest.send(':put ("R5-LAB-" . "READY")\r')
    guest.expect_exact("R5-LAB-READY")
    guest.expect(prompt)
    require_output(":put [/system resource get version]", "7.24.5")
    command("/system identity set name=JOS-R5")
    command("/ip address add address=10.0.2.19/24 interface=ether1")
    for filename in ("fixture.txt", "update.rsc"):
        command(f"/tool fetch url=http://10.0.2.100/{filename} dst-path={filename}")
    script = '[/system script find where name="jos-erp-telemetry-heartbeat"]'
    digest = f":put [:convert [/system script get {script} source] from=raw transform=sha512 to=hex]"
    command('/system script add name=jos-erp-telemetry-heartbeat source=[/file get fixture.txt contents]')
    require_output(digest, fixture_digest)
    command("/import update.rsc verbose=yes dry-run")
    require_output(digest, fixture_digest)
    print("RouterOS 7.24.5 dry-run passed", flush=True)
    require_output("/import update.rsc", "JOS-R5 monitor updated")
    require_output("/import update.rsc", "already installed")
    command(":global josR5Restore true")
    require_output("/import update.rsc", "Previous JOS-R5 monitor restored")
    require_output(digest, fixture_digest)
    print("Install, repeat import, and byte-for-byte restoration passed")
except pexpect.ExceptionPexpect:
    print("Last guest output:", ansi.sub("", guest.before or "")[-700:], file=sys.stderr)
    raise
finally:
    guest.close(force=True)
    server.shutdown()
