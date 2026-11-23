"""Import the published installer on a disposable, network-isolated RouterOS CHR."""
import functools
import hashlib
import http.server
import json
from pathlib import Path
import re
import secrets
import shutil
import sys
import threading
import time

import pexpect


workspace = Path(sys.argv[1]).resolve()
served = workspace / "downloads"
served.mkdir(exist_ok=True)
source = Path("public/downloads/JOS-R5-monitor-update.rsc")
shutil.copyfile(source, served / "update.rsc")
shutil.copyfile(workspace / "fixture.txt", served / "fixture.txt")
fixture_digest = hashlib.sha512((served / "fixture.txt").read_bytes()).hexdigest()

events = []


class FixtureServer(http.server.SimpleHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/fixture-events":
            self.send_error(404)
            return
        events.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"OK")


handler = functools.partial(FixtureServer, directory=str(served))
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
# The guest can reach only this fixture server. No port is forwarded into the guest.
nic = f"user,id=fixture,restrict=on,guestfwd=tcp:10.0.2.100:80-cmd:/usr/bin/nc 127.0.0.1 {server.server_port}"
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
    guest.send(line + "\r")
    guest.expect(prompt)
    result = ansi.sub("", guest.before).replace("\r", "")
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
        require_output(f':put ([/tool fetch url=http://10.0.2.100/{filename} dst-path={filename} as-value]->"status")', "finished")
    script = '[/system script find where name="jos-erp-telemetry-heartbeat"]'
    digest = f':put ([:convert [/system script get {script} source] from=raw transform=sha512 to=hex]="{fixture_digest}")'
    command('/system script add name=jos-erp-telemetry-heartbeat source=[/file get fixture.txt contents]')
    require_output(digest, "true")
    command("/import update.rsc verbose=yes dry-run")
    require_output(digest, "true")
    print("RouterOS 7.24.5 dry-run passed", flush=True)
    require_output("/import update.rsc", "JOS-R5 monitor updated")
    require_output("/import update.rsc", "already installed")
    # Execute the sampler that the installer actually wrote, using guest Ethernet
    # counters and the loopback receiver. No production hostname is contacted.
    prefix = (
        ':local endpoint "http://10.0.2.100/fixture-events"\n'
        ':local token "LOCAL_TEST_ONLY"\n:local r5Graph true\n'
        ':local eventBase [:tostr [/system resource get uptime]]\n'
        ':local stamp "2026-01-01T00:00:00Z"\n'
    )
    quoted = json.dumps(prefix)
    command(
        '{ :local src [/system script get [find where name="jos-erp-telemetry-heartbeat"] source]; '
        ':local a [:find $src ":if (\\$r5Graph && "]; '
        ':local z [:find $src "\\n}\\n# END JOS-R5-IPAM-RXTX-" $a]; '
        ':if (([:typeof $a]!="num") || ([:typeof $z]!="num")) do={ :error "Missing graph block" }; '
        f'/system script add name=r5-fixture source=({quoted} . [:pick $src $a $z]) }}'
    )
    def wait_for_cpu():
        # A booting CHR may still be indexing packages while the first import finishes.
        # Keep the actual sampler's <70% guard active.
        for attempt in range(30):
            output = command(':put ("load=" . [/system resource get cpu-load])')
            load = re.search(r'load=(\d+)', output)
            if load and int(load[1]) < 45:
                return
            time.sleep(2)
        raise AssertionError("CHR did not settle below the sampling CPU limit")


    def sample():
        wait_for_cpu()
        print("Guest CPU and condition:", command('{ :local cpu [/system resource get cpu-load]; :put ([:typeof $cpu] . "/" . $cpu . "/" . ($cpu < 70)) }'), flush=True)
        print("Sampler result:", command("/system script run r5-fixture"), flush=True)
    sample()
    assert not events, "A single counter reading cannot measure throughput"
    print("Interface counters:", command(':put [/interface print stats as-value proplist=name,rx-byte,tx-byte where type="ether"]'), flush=True)
    print("First snapshot:", command('{ :global josR5PortBase; :global josR5PortTime; :put ([:typeof [/system resource get uptime]] . "/" . [:typeof $josR5PortTime] . "/" . [:len $josR5PortBase]) }'), flush=True)
    time.sleep(31)
    require_output(':put ([/tool fetch url=http://10.0.2.100/fixture.txt as-value output=user]->"status")', "finished")
    sample()
    print("Guest warnings:", command('/log print without-paging where topics~"warning"'), flush=True)
    print("Observed traffic samples:", events, flush=True)
    assert {event["interface_name"] for event in events} == {"aggregate", "ether1"}, events
    for event in events:
        assert event["event_type"] == "traffic_sample"
        assert isinstance(event["rx_bps"], int) and event["rx_bps"] > 0
        assert isinstance(event["tx_bps"], int) and event["tx_bps"] > 0
    command(":global josR5Restore true")
    require_output("/import update.rsc", "Previous JOS-R5 monitor restored")
    require_output(digest, "true")
    print("Install, repeat import, and byte-for-byte restoration passed")
except pexpect.ExceptionPexpect:
    print("Last guest output:", ansi.sub("", guest.before or "")[-700:], file=sys.stderr)
    raise
finally:
    guest.close(force=True)
    server.shutdown()
