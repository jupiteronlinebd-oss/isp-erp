"""Import the published installer on a disposable, network-isolated RouterOS CHR."""
import functools
import hashlib
import http.server
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import ssl
import sys
import threading
import time

import pexpect


workspace = Path(sys.argv[1]).resolve()
served = workspace / "downloads"
served.mkdir(exist_ok=True)
source = Path("public/downloads/JOS-R5-monitor-update.rsc")
shutil.copyfile(source, served / "update.rsc")
shutil.copyfile(workspace / "ca.crt", served / "ca.crt")
shutil.copyfile(workspace / "previous.rsc", served / "previous.rsc")
shutil.copyfile(workspace / "fixture.txt", served / "fixture.txt")
fixture_digest = hashlib.sha512((served / "fixture.txt").read_bytes()).hexdigest()

events = []
stream_started = threading.Event()


class FixtureServer(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/traffic-stream":
            return super().do_GET()
        chunk = bytes(4096)
        self.send_response(200)
        blocks = 800
        self.send_header("Content-Length", str(blocks * len(chunk)))
        self.end_headers()
        stream_started.set()
        for _ in range(blocks):
            try:
                self.wfile.write(chunk)
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                return
            time.sleep(0.1)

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
tls_server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain(workspace / "server.crt", workspace / "server.key")
tls_server.socket = tls.wrap_socket(tls_server.socket, server_side=True)
threading.Thread(target=tls_server.serve_forever, daemon=True).start()
# Both loopback forwards are fixture-only. No port is forwarded into the guest.
nic = f"user,id=fixture,restrict=on,guestfwd=tcp:10.0.2.100:80-cmd:/usr/bin/nc 127.0.0.1 {server.server_port}"
nic += f",guestfwd=tcp:10.0.2.100:443-cmd:/usr/bin/nc 127.0.0.1 {tls_server.server_port}"
command_line = ["qemu-system-x86_64",
    "-accel", "tcg", "-m", "512", "-cpu", "max",
    "-drive", f"file={workspace / 'chr.img'},format=raw,if=ide,snapshot=on",
    "-netdev", nic, "-device", "e1000,netdev=fixture",
    "-display", "none", "-monitor", "none", "-serial", "stdio", "-no-reboot",
]
if os.environ.get("CHR_QA_ARM64") == "1":
    import runpy
    launcher = runpy.run_path(str(Path(__file__).parent / "mikrotik/chr-arm64.py"))
    command_line = launcher["qa_args"](workspace, nic)
guest = pexpect.spawn(command_line[0], command_line[1:], echo=False, encoding="utf-8", codec_errors="replace", timeout=180 if os.environ.get("CHR_QA_ARM64") == "1" else 90)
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
    for filename in ("ca.crt", "fixture.txt", "previous.rsc", "update.rsc"):
        require_output(f':put ([/tool fetch url=http://10.0.2.100/{filename} dst-path={filename} as-value]->"status")', "finished")
    require_output('/certificate import file-name=ca.crt passphrase=""', "certificates-imported: 1")
    command('/certificate set [find where common-name="Isolated CHR test CA"] trusted=yes')
    script = '[/system script find where name="jos-erp-telemetry-heartbeat"]'
    digest = f':put ([:convert [/system script get {script} source] from=raw transform=sha512 to=hex]="{fixture_digest}")'
    agent_name = "jos-erp-router-agent"
    monitor_name = "jos-erp-telemetry-heartbeat"
    command(f'/system script add name={agent_name} source=":put 1"')
    command('/system script add name=jos-erp-telemetry-heartbeat source=[/file get fixture.txt contents]')
    for name, interval in ((agent_name, "15s"), (monitor_name, "30s")):
        command(f'/system scheduler add name={name} interval={interval} on-event="/system script run {name}" disabled=yes')

    def verify_intervals(agent_interval, monitor_interval):
        for name, interval in ((agent_name, agent_interval), (monitor_name, monitor_interval)):
            require_output(f':put (([/system scheduler get {name} interval]={interval}) && [/system scheduler get {name} disabled])', "true")

    require_output(digest, "true")
    command("/import update.rsc verbose=yes dry-run")
    require_output(digest, "true")
    print("RouterOS 7.24.5 dry-run passed", flush=True)
    require_output("/import update.rsc", "JOS-R5 monitor updated")
    verify_intervals("30s", "1m")
    require_output("/import update.rsc", "already installed")
    command(":global josR5Restore true")
    require_output("/import update.rsc", "Previous JOS-R5 monitor restored")
    require_output(digest, "true")
    verify_intervals("15s", "30s")
    require_output("/import previous.rsc", "JOS-R5 monitor updated")
    require_output("/import update.rsc", "JOS-R5 monitor updated")
    require_output("/import update.rsc", "already installed")
    verify_intervals("30s", "1m")
    print("Existing deployed monitor upgraded in place; PPPoE 30s and monitoring 60s verified", flush=True)
    # Execute the sampler that the installer actually wrote, using guest Ethernet
    # counters and the loopback receiver. No production hostname is contacted.
    prefix = (
        ':local endpoint "https://10.0.2.100/fixture-events"\n'
        ':local token "LOCAL_TEST_ONLY"\n:local r5Graph true\n'
        ':global r5TestPass\n:if ([:typeof $r5TestPass]!="num") do={ :set r5TestPass 0 }\n'
        ':set r5TestPass ($r5TestPass+1)\n:log info ("r5-fixture-pass=" . $r5TestPass)\n'
        ':local eventBase [:tostr [/system resource get uptime]]\n'
        ':local stamp "2026-01-01T00:00:00Z"\n'
    )
    quoted = json.dumps(prefix).replace("$", r"\$")
    command(
        '{ :local src [/system script get [find where name="jos-erp-telemetry-heartbeat"] source]; '
        ':local a [:find $src ":if (\\$r5Graph && "]; '
        ':local z [:find $src "\\n}\\n# END JOS-R5-IPAM-RXTX-" $a]; '
        ':if (([:typeof $a]!="num") || ([:typeof $z]!="num")) do={ :error "Missing graph block" }; '
        f'/system script add name=r5-fixture policy=ftp,read,test source=({quoted} . [:pick $src $a $z]) }}'
    )
    # Wait for guest boot load to settle, then create a measured nonzero flow
    # on its only Ethernet interface. The sender gets the deployed monitor policies.
    for _ in range(30):
        output = command(':put ("load=" . [/system resource get cpu-load])')
        load = re.search(r'load=(\d+)', output)
        if load and int(load[1]) < 45:
            break
        time.sleep(2)
    else:
        raise AssertionError("CHR did not settle below the sampling CPU limit")
    command(':execute { /tool fetch url=http://10.0.2.100/traffic-stream output=none }')
    assert stream_started.wait(8), "No fixture traffic"
    command('/system scheduler add name=r5-test interval=30s on-event="/system script run r5-fixture" policy=ftp,read,test')
    for _ in range(150):
        if len(events) >= 4:
            break
        time.sleep(0.5)
    command('/system scheduler disable [find where name="r5-test"]')
    print("Scheduler state across runs:", command('/log print without-paging where message~"^r5-fixture-pass="'), flush=True)
    print("Guest warnings:", command('/log print without-paging where topics~"warning"'), flush=True)
    print("Observed traffic samples:", events, flush=True)
    assert {event["interface_name"] for event in events} == {"aggregate", "ether1"}, events
    assert len({event["event_id"] for event in events}) >= 4, "Two scheduled runs must each emit both series"
    for event in events:
        assert event["event_type"] == "traffic_sample"
        assert isinstance(event["rx_bps"], int) and event["rx_bps"] > 0
        assert isinstance(event["tx_bps"], int) and event["tx_bps"] > 0
    command(":global josR5Restore true")
    require_output("/import update.rsc", "Previous JOS-R5 monitor restored")
    require_output(digest, "true")
    verify_intervals("15s", "30s")
    print("Install, repeat import, and restoration of source and both original intervals passed")
except pexpect.ExceptionPexpect:
    print("Last guest output:", ansi.sub("", guest.before or "")[-700:], file=sys.stderr)
    raise
finally:
    guest.close(force=True)
    server.shutdown()
    tls_server.shutdown()
