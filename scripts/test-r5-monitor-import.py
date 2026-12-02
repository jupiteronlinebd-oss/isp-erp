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
import subprocess
import sys
import threading
import time
from urllib.parse import parse_qs, urlsplit
import uuid

import pexpect


# Fixture-only credentials and the existing isolated guest-forward address.
# The factory image copy and restrict=on NIC below never reach a real router or ERP.
fixture_origin = "https://10.0.2.100"
control_token = "josmt_" + "c" * 64
monitor_token = "d" * 64
fixture_username = "fixture-canonical-client"
checkpoint_phases = frozenset({"legacy-monitor", "canonical-install", "canonical-create-default",
                               "canonical-disable", "canonical-enable", "inventory-601",
                               "sessions-5000", "canonical-overlap", "canonical-monitor-graph"})
active_checkpoint = None


def checkpoint(phase, outcome):
    """Only bounded check IDs may enter the existing Oracle QA release audit."""
    global active_checkpoint
    if phase not in checkpoint_phases or outcome not in {"started", "passed", "failed"}:
        return
    if outcome == "started":
        active_checkpoint = phase
    elif active_checkpoint == phase:
        active_checkpoint = None
    directory = os.environ.get("STATE_DIRECTORY", "")
    revision = os.environ.get("VITE_JUPITERBD_RELEASE_SHA", "")
    if directory != "/var/lib/jupiter-oracle-qa" or not re.fullmatch(r"[a-f0-9]{40}", revision):
        return
    try:
        subprocess.run(["/usr/bin/python3", "-I", "/usr/local/lib/jupiter-oracle-deploy/events.py",
                        directory, revision, "chr-check", outcome, phase],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       timeout=3, check=True)
    except (OSError, subprocess.SubprocessError):
        print("Warning: CHR checkpoint reporting unavailable", file=sys.stderr, flush=True)


def generate_canonical_fixture(directory):
    """Use the real generators without requiring npm in the standalone CHR lane."""
    program = r'''
import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {stripTypeScriptTypes} from "node:module";
import {createHash,webcrypto} from "node:crypto";
globalThis.crypto ??= webcrypto;
const config=JSON.parse(process.argv[2]);
const asModule=source=>"data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(source)).toString("base64");
const monitor=asModule(readFileSync("app/lib/mikrotik-telemetry-source.ts","utf8"));
let source=readFileSync("app/lib/mikrotik-router-agent-installer.ts","utf8");
const dependency='"./mikrotik-telemetry-source"';
assert.equal(source.split(dependency).length-1,1,"Canonical generator dependency changed");
source=source.replace(dependency,JSON.stringify(monitor));
const {buildMikrotikRouterAgentInstaller}=await import(asModule(source));
const {buildMikrotikFetchInstaller}=await import(asModule(readFileSync("app/lib/mikrotik-fetch-installer.ts","utf8")));
const installer=buildMikrotikRouterAgentInstaller(config.controlToken,config.origin,7,"both",config.monitorToken);
function decoded(name){
 const marker=":local "+name+" (",end=");\n  :local "+name+"Checked";
 assert.equal(installer.split(marker).length-1,1,"Canonical prepared-source boundary changed");
 const declaration=installer.split(marker)[1].split(end)[0];
 assert.ok(installer.split(marker)[1].includes(end),"Canonical parse boundary changed");
 return declaration.split(" . "+String.fromCharCode(92,10)+"    ")
  .map(line=>JSON.parse(line.replaceAll(String.fromCharCode(92)+"$","$"))).join("");
}
const control=decoded("josPreparedControlSource"),telemetry=decoded("josPreparedMonitorSource");
assert.ok(control.includes('"agent_version"="1.24"'),"Fixture must execute the current canonical agent");
for(const [file,body] of [["canonical-installer.rsc",installer],["canonical-control.txt",control],["canonical-monitor.txt",telemetry]]){
 assert.ok(!body.includes("erp.jupiterbd.net"),"Canonical fixture must use only its isolated HTTPS origin");
 writeFileSync(join(config.directory,file),body);
}
process.stdout.write(JSON.stringify({
 command:buildMikrotikFetchInstaller(7,config.controlToken,config.origin,"both",false),
 controlDigest:createHash("sha512").update(control).digest("hex"),
 monitorDigest:createHash("sha512").update(telemetry).digest("hex")
}));
'''
    config = {"directory": str(directory), "origin": fixture_origin,
              "controlToken": control_token, "monitorToken": monitor_token}
    generated = subprocess.run(
        ["node", "--no-warnings", "--input-type=module", "-", json.dumps(config)],
        input=program, text=True, capture_output=True, timeout=30, check=True,
    )
    result = json.loads(generated.stdout)
    control = (directory / "canonical-control.txt").read_text()
    start = ':local josByteLength do={'
    end = ':local profileRows [:toarray ""]'
    assert control.count(start) == 1 and control.count(end) == 1, "Native helper boundary changed"
    helpers = control[control.index(start):control.index(end)]
    # Execute the exact generated helper definitions, with synthetic rows only.
    # This is not an observation of a real active PPP session or a Kick test.
    unicode_probe = "CHR-é-বাংলা"
    probe = helpers + '\n' + '\n'.join([
        f':if ([$josByteLength "{unicode_probe}"]!={len(unicode_probe.encode("utf-8"))}) do={{ :error "fixture_utf8_count" }}',
        ':local fixtureRows [:toarray ""]',
        ':for fixtureIndex from=1 to=5000 do={',
        ' :local fixtureName ("fixture-session-" . $fixtureIndex)',
        ' :if ($fixtureIndex<=200) do={ :set fixtureName ($fixtureName . "' + 'x' * 220 + '") }',
        ' :set ($fixtureRows->[:len $fixtureRows]) {name=$fixtureName;"session_id"=("fixture-" . $fixtureIndex);"session_uptime"="00:05:00"}',
        '}',
        ':if ([:len $fixtureRows]!=5000) do={ :error "fixture_row_nesting" }',
        ':local fixtureProfiles [/ppp profile print as-value proplist=name,rate-limit,local-address,remote-address]',
        ':local fixtureSummary {version=1;complete=true;total=5000;online=5000;disabled=0}',
        ':local fixtureExpected {sessions=5000}',
        f':local fixtureHeaders "Authorization: Bearer {control_token},Content-Type: application/json"',
        f':local fixtureReceipt [$josUploadBatch "{fixture_origin}/api/mikrotik/agent" $fixtureHeaders $fixtureRows $fixtureExpected "sessions" $josByteLength $fixtureSummary $fixtureProfiles]',
        ':if ((($fixtureReceipt->"success")!=true) || ([:len ($fixtureReceipt->"commands")]!=0)) do={ :error "fixture_session_commit" }',
        ':put "CANONICAL-NATIVE-5000-PASSED"',
    ])
    (directory / "canonical-native-probe.txt").write_text(probe)
    return result


workspace = Path(sys.argv[1]).resolve()
served = workspace / "downloads"
served.mkdir(exist_ok=True)
canonical = generate_canonical_fixture(served)
source = Path("public/downloads/JOS-R5-monitor-update.rsc")
shutil.copyfile(source, served / "update.rsc")
shutil.copyfile(workspace / "ca.crt", served / "ca.crt")
shutil.copyfile(workspace / "previous.rsc", served / "previous.rsc")
shutil.copyfile(workspace / "fixture.txt", served / "fixture.txt")
fixture_digest = hashlib.sha512((served / "fixture.txt").read_bytes()).hexdigest()

events = []
stream_started = threading.Event()


class CanonicalFixture:
    """Authenticated wire receipts only; actual Worker/D1 tests live separately."""
    def __init__(self):
        self.lock = threading.RLock()
        self.errors = []
        self.pending = []
        self.delivered = {}
        self.acks = []
        self.polls = []
        self.poll_calls = 0
        self.batches = {}
        self.completed = []
        self.monitor_events = []
        self.graph_enabled = False
        self.hold_next_poll = False
        self.poll_entered = threading.Event()
        self.poll_release = threading.Event()

    def queue(self, version, enabled, profile):
        with self.lock:
            assert not self.pending, "Fixture command must finish before the next command"
            self.pending.append({"id": 900000 + version, "customer_id": 900001,
                                 "control_version": version, "operation": "sync",
                                 "username": fixture_username, "password": "FIXTURE-ONLY-NOT-A-CUSTOMER-KEY",
                                 "service": "pppoe", "profile": profile, "profile_warning": "",
                                 "enabled": enabled, "force_password": False})

    @staticmethod
    def poll_response(commands=None):
        return {"success": True, "router_id": 7, "commands": commands or [],
                "ipam_binding": None, "accounting_due": "false", "ping_due": "false",
                "collection": {"monitoring": False, "discovery": False, "ping": False, "graph": False}}

    @staticmethod
    def summary(value):
        assert isinstance(value, dict), "Summary must be an object"
        assert value.get("version") == 1 and value.get("complete") is True, "Summary completion marker"
        assert all(type(value.get(key)) is int and 0 <= value[key] <= 10000000
                   for key in ("total", "online", "disabled")), "Typed summary counts"
        assert value["online"] <= value["total"] and value["disabled"] <= value["total"], "Summary count bounds"

    def poll(self, body, raw_size):
        assert body.get("agent_version") == "1.24", "Canonical agent version"
        assert body.get("ipam_binding_version") == 1 and body.get("pppoe_operations_version") == 1, "Protocol versions"
        if "pppoe_summary" in body:
            self.summary(body["pppoe_summary"])
        if "sync_batch" not in body:
            assert body.get("active_sessions_complete") is True, "The empty real fixture session list must be complete"
            assert body.get("active_sessions") == [], "No real active PPP session exists in this fixture"
            assert isinstance(body.get("pppoe_summary"), dict), "Real secret summary was not captured"
            self.polls.append(body)
            commands, self.pending = self.pending, []
            for item in commands:
                self.delivered[item["id"]] = item
            return self.poll_response(commands)
        request = body["sync_batch"]
        assert isinstance(request, dict) and request.get("version") == 1, "Typed batch envelope"
        stream, phase = request.get("stream"), request.get("phase")
        assert stream in ("inventory", "sessions") and phase in ("begin", "page", "commit"), "Known batch stage"
        assert not any(key in body for key in ("active_sessions", "active_sessions_complete", "inventory")), "No mixed authority"
        if phase == "begin":
            expected = request.get("expected")
            keys = {"sessions"} if stream == "sessions" else {"pppoe", "hotspot", "profile", "pool", "queue"}
            assert isinstance(expected, dict) and set(expected) == keys, "Exact typed expected counts"
            assert all(type(value) is int and value >= 0 for value in expected.values()), "Integer expected counts"
            assert sum(expected.values()) <= 50000, "Bounded batch rows"
            generation = str(uuid.uuid4())
            batch = {"generation": generation, "stream": stream, "expected": expected, "rows": [],
                     "pages": {}, "bytes": 0, "complete": False, "summary": body.get("pppoe_summary")}
            self.batches[generation] = batch
        else:
            generation = request.get("generation")
            assert isinstance(generation, str) and generation in self.batches, "Known fixture generation"
            batch = self.batches[generation]
            assert batch["stream"] == stream and not batch["complete"], "No cross-stream or completed-page reuse"
            if phase == "page":
                rows, offset = request.get("rows"), request.get("offset")
                assert isinstance(rows, list) and 0 < len(rows) <= 200, "Native bounded row array"
                assert type(offset) is int and offset >= 0, "Integer page offset"
                digest = hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()
                if offset in batch["pages"]:
                    assert batch["pages"][offset]["digest"] == digest, "Conflicting page replay"
                else:
                    assert offset == len(batch["rows"]), "Sequential page offsets"
                    assert offset + len(rows) <= sum(batch["expected"].values()), "Expected row count exceeded"
                    for row in rows:
                        assert isinstance(row, dict) and isinstance(row.get("name"), str) and row["name"], "Object row names"
                        if stream == "sessions":
                            assert isinstance(row.get("session_id"), str) and row["session_id"], "String session identity"
                            assert isinstance(row.get("session_uptime"), str), "String captured uptime"
                        else:
                            assert row.get("kind") in batch["expected"], "Inventory family"
                            assert "password" not in row, "Inventory must not contain credentials"
                            if row["kind"] in ("pppoe", "hotspot"):
                                assert type(row.get("disabled")) is bool and isinstance(row.get("profile"), str), "Typed account row"
                    batch["rows"].extend(rows)
                    batch["bytes"] += raw_size
                    batch["pages"][offset] = {"digest": digest, "length": len(rows), "bytes": raw_size}
                    assert batch["bytes"] <= 16777216 and len(batch["pages"]) <= 1024, "Bounded total staging"
            else:
                assert len(batch["rows"]) == sum(batch["expected"].values()), "No partial snapshot commit"
                if stream == "inventory":
                    counts = dict.fromkeys(batch["expected"], 0)
                    identities = set()
                    for row in batch["rows"]:
                        counts[row["kind"]] += 1
                        identities.add((row["kind"], row["name"]))
                    assert counts == batch["expected"] and len(identities) == len(batch["rows"]), "Complete unique inventory"
                else:
                    assert len({row["session_id"] for row in batch["rows"]}) == len(batch["rows"]), "Complete unique session rows"
                    assert isinstance(body.get("profiles"), list) and body["profiles"], "Session commit preserves profile details"
                    batch["profiles"] = body["profiles"]
                batch["complete"] = True
                self.completed.append(batch)
        next_offset = (request["offset"] + len(request["rows"])) if phase == "page" else len(batch["rows"])
        response = {"success": True, "sync_batch": {"version": 1, "stream": stream, "phase": phase,
                    "generation": generation, "next_offset": next_offset, "complete": batch["complete"]}}
        if phase == "commit" and stream == "sessions":
            response.update(self.poll_response())
        return response

    def ack(self, body):
        results = body.get("results")
        assert isinstance(results, list) and len(results) == 1, "ACK must preserve its single nested result"
        result = results[0]
        assert isinstance(result, dict) and type(result.get("id")) is int, "Typed ACK identity"
        expected = self.delivered.get(result["id"])
        assert expected is not None, "ACK matches the issued fixture command"
        assert type(result.get("control_version")) is int and result["control_version"] == expected["control_version"], "Exact ACK version"
        assert result.get("username") == fixture_username and result.get("success") is True, "Successful actual router action"
        assert result.get("enabled") is expected["enabled"] and result.get("online") is False, "Typed observed state"
        assert result.get("service") == "pppoe" and result.get("profile") == "default" and result.get("error") == "", "Actual secret readback"
        if expected["control_version"] == 1:
            assert result.get("profile_synced") is False and result.get("profile_warning") == "pppoe_profile_default_fallback", "Truthful verified-default warning"
        else:
            assert result.get("profile_synced") is True and result.get("profile_warning") == "", "Known default profile readback"
        self.acks.append(result)
        return {"success": True, "accepted": len(results), "failed": 0}


canonical_fixture = CanonicalFixture()


class FixtureServer(http.server.SimpleHTTPRequestHandler):
    def fixture_response(self, value, status=200):
        data = json.dumps(value, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def fixture_auth(self, token):
        assert self.headers.get("Authorization") == "Bearer " + token, "Fixture bearer authentication"

    def fixture_failure(self, error):
        # Test assertion messages contain fixed field names only, never bodies/keys.
        with canonical_fixture.lock:
            canonical_fixture.errors.append(str(error)[:200])
        self.fixture_response({"success": False, "error": "fixture_protocol_rejected"}, 400)

    def do_GET(self):
        parsed = urlsplit(self.path)
        if parsed.path == "/api/mikrotik/install/7":
            try:
                self.fixture_auth(control_token)
                assert parse_qs(parsed.query) == {"part": ["both"], "snmp": ["0"]}, "Canonical installer selection"
                data = (served / "canonical-installer.rsc").read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/plain")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except (AssertionError, ValueError) as error:
                self.fixture_failure(error)
            return
        if parsed.path == "/api/network-ingest/7/ping-targets":
            try:
                self.fixture_auth(monitor_token)
                self.fixture_response({"success": True, "targets": [], "ipam": False,
                    "collection": {"monitoring": False, "ping": False, "graph": canonical_fixture.graph_enabled, "discovery": False}})
            except AssertionError as error:
                self.fixture_failure(error)
            return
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
        if self.path.startswith("/api/"):
            try:
                size = int(self.headers.get("Content-Length", "0"))
                assert 0 < size < 48000, "Full native request byte budget"
                self.fixture_auth(monitor_token if self.path == "/api/network-ingest/7" else control_token)
                body = json.loads(self.rfile.read(size))
                assert isinstance(body, dict), "Native envelope must be a JSON object"
                if self.path == "/api/mikrotik/agent/poll":
                    with canonical_fixture.lock:
                        canonical_fixture.poll_calls += 1
                        held = canonical_fixture.hold_next_poll
                        canonical_fixture.hold_next_poll = False
                    if held:
                        canonical_fixture.poll_entered.set()
                        assert canonical_fixture.poll_release.wait(20), "Overlap fixture wait timed out"
                    with canonical_fixture.lock:
                        response = canonical_fixture.poll(body, size)
                elif self.path == "/api/mikrotik/agent/ack":
                    with canonical_fixture.lock:
                        response = canonical_fixture.ack(body)
                elif self.path == "/api/network-ingest/7":
                    assert isinstance(body.get("event_type"), str), "Typed telemetry envelope"
                    if body["event_type"] == "traffic_sample":
                        assert body.get("interface_name") == "aggregate", "Canonical aggregate series identity"
                        assert isinstance(body.get("event_id"), str) and body["event_id"].startswith("traffic-"), "Typed traffic event ID"
                        assert isinstance(body.get("timestamp"), str) and len(body["timestamp"]) > 15, "Typed traffic timestamp"
                        assert all(type(body.get(key)) is int and 0 <= body[key] <= 1000000000000
                                   for key in ("rx_bps", "tx_bps")), "Traffic requires real bounded numbers, never missing/quoted/null rates"
                    canonical_fixture.monitor_events.append(body)
                    response = {"success": True}
                else:
                    raise AssertionError("Unexpected canonical fixture endpoint")
                self.fixture_response(response)
            except (AssertionError, ValueError, KeyError, TypeError) as error:
                self.fixture_failure(error)
            return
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
guest = pexpect.spawn("qemu-system-x86_64", [
    "-accel", "tcg", "-m", "512", "-cpu", "max",
    "-drive", f"file={workspace / 'chr.img'},format=raw,if=ide,snapshot=on",
    "-netdev", nic, "-device", "e1000,netdev=fixture",
    "-display", "none", "-monitor", "none", "-serial", "stdio", "-no-reboot",
], echo=False, encoding="utf-8", codec_errors="replace", timeout=90)
prompt = r"\[admin@[^\]\r\n]+\]\s*>"
errors = re.compile(r"(?im)^(?:script error:|syntax error|failure:|expected end of command|bad command name|input does not match|error:|.*\berror\(s\) in import file)")
ansi = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")


def command(line, timeout=90):
    guest.send(line + "\r")
    guest.expect(prompt, timeout=timeout)
    result = ansi.sub("", guest.before).replace("\r", "")
    match = errors.search(result)
    if match:
        start = result.rfind("#line", 0, match.start())
        raise AssertionError(repr(result[max(0, start, match.start() - 650):match.end() + 500]))
    return result


def require_output(line, expected, timeout=90):
    result = command(line, timeout=timeout)
    if expected not in result:
        raise AssertionError(f"Expected {expected!r}. Guest returned {result[-900:]!r}")


try:
    checkpoint("legacy-monitor", "started")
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
    checkpoint("legacy-monitor", "passed")

    # The names below were created above in this disposable guest. Its original
    # fake agent (:put 1) intentionally is not an upgradeable canonical writer.
    # Remove only these owned fixtures after their restoration assertions pass.
    checkpoint("canonical-install", "started")
    for name in (agent_name, monitor_name, "r5-test"):
        command(f'/system scheduler remove [find where name="{name}"]')
    for name in (agent_name, monitor_name, "r5-fixture"):
        command(f'/system script remove [find where name="{name}"]')
    require_output(':put ("fixture-secret-count=" . [/ppp secret print count-only])', "fixture-secret-count=0")
    require_output(':put ("fixture-default-count=" . [:len [/ppp profile find where name="default"]])', "fixture-default-count=1")
    command(':for fixtureIndex from=1 to=600 do={ /ppp secret add name=("fixture-bulk-" . $fixtureIndex) password="FIXTURE-ONLY-DISABLED" service=pppoe profile=default disabled=yes }', timeout=120)
    require_output(':put ("fixture-secret-count=" . [/ppp secret print count-only])', "fixture-secret-count=600")

    disable_schedulers = "; ".join(
        f'/system scheduler disable [find where name="{name}"]' for name in (agent_name, monitor_name))
    # Execute the real one-line fetch/import/delete command. The receiver checks
    # its bearer and part/snmp query, and TLS uses the already trusted fixture CA.
    require_output(canonical["command"] + "; " + disable_schedulers,
                   "ERP installer applied; check device receipts in ERP", timeout=150)
    for name, digest_key in ((agent_name, "controlDigest"), (monitor_name, "monitorDigest")):
        require_output(f':put ("fixture-script-count=" . [:len [/system script find where name="{name}"]])', "fixture-script-count=1")
        require_output(f':put ([:convert [/system script get [find where name="{name}"] source] from=raw transform=sha512 to=hex]="{canonical[digest_key]}")', "true")
    verify_intervals("15s", "30s")
    require_output(canonical["command"] + "; " + disable_schedulers,
                   "ERP installer applied; check device receipts in ERP", timeout=150)
    verify_intervals("15s", "30s")
    require_output(':put ("fixture-setup-files=" . [:len [/file find where name~"^jupiter-setup-7-"]])', "fixture-setup-files=0")
    print("Canonical1.24 real one-line TLS fetch/import/reinstall, source hashes and scheduler preservation passed", flush=True)
    checkpoint("canonical-install", "passed")

    # Native /ppp secret mutations are restricted to the synthetic name. There
    # is no active PPP session in this guest, so these checks make no Kick claim.
    command(':global josPppoeInventoryUptime; :set josPppoeInventoryUptime "fixture-recapture"; :global josPppoeInventoryAttempt; :set josPppoeInventoryAttempt "fixture-recapture"')
    for version, enabled, profile in ((1, True, "fixture-missing-profile"), (2, False, "default"), (3, True, "default")):
        phase = {1: "canonical-create-default", 2: "canonical-disable", 3: "canonical-enable"}[version]
        checkpoint(phase, "started")
        canonical_fixture.queue(version, enabled, profile)
        command(f"/system script run {agent_name}", timeout=150)
        with canonical_fixture.lock:
            assert not canonical_fixture.errors, canonical_fixture.errors
            assert len(canonical_fixture.acks) == version, "Every router action needs its typed HTTP ACK"
            assert canonical_fixture.acks[-1]["control_version"] == version, "Ordered fixture ACK versions"
        require_output(f':put [/ppp secret get [find where name="{fixture_username}"] disabled]', "false" if enabled else "true")
        require_output(f':put [/ppp secret get [find where name="{fixture_username}"] profile]', "default")
        checkpoint(phase, "passed")
    checkpoint("inventory-601", "started")
    with canonical_fixture.lock:
        inventory = [batch for batch in canonical_fixture.completed if batch["stream"] == "inventory"]
        assert inventory, "Real >500-secret inventory must commit through bounded native pages"
        complete_inventory = inventory[-1]
        assert complete_inventory["expected"]["pppoe"] == 601, "All seeded and created secrets were captured"
        assert len(complete_inventory["pages"]) >= 4, "No legacy 500-row truncation"
        secrets_by_name = {row["name"]: row for row in complete_inventory["rows"] if row["kind"] == "pppoe"}
        assert all(secrets_by_name[f"fixture-bulk-{number}"]["disabled"] is True for number in range(1, 601)), "Every seeded secret retained its disabled state"
        assert secrets_by_name[fixture_username]["disabled"] is False, "Inventory runs after successful Create ACK"
        assert any(poll["pppoe_summary"] == {"version": 1, "complete": True, "total": 601, "online": 0, "disabled": 601}
                   for poll in canonical_fixture.polls), "Real summary preserves Total/Active/Disabled semantics after Disable"
    verified_logs = command('/log print without-paging where message="JOS ERP pppoe_ack_verified"')
    assert verified_logs.count("JOS ERP pppoe_ack_verified") >= 3, "Router must verify all three ACK receipts"
    print("Canonical new-secret verified default, Disable, Enable, typed ACKs and complete 601-secret inventory passed", flush=True)
    checkpoint("inventory-601", "passed")

    # Reuse the exact helper prefix from the installed generator for a bounded
    # 5,000-row native session upload. These are synthetic protocol rows only;
    # the fixture returns no operations and cannot certify real session/Kick state.
    checkpoint("sessions-5000", "started")
    require_output(':put ([/tool fetch url=http://10.0.2.100/canonical-native-probe.txt dst-path=canonical-native-probe.txt as-value]->"status")', "finished")
    command('/system script add name=r5-canonical-native-fixture policy=ftp,read,test source=[/file get canonical-native-probe.txt contents]')
    require_output('/system script run r5-canonical-native-fixture', "CANONICAL-NATIVE-5000-PASSED", timeout=240)
    with canonical_fixture.lock:
        assert not canonical_fixture.errors, canonical_fixture.errors
        sessions = [batch for batch in canonical_fixture.completed if batch["stream"] == "sessions"]
        assert len(sessions) == 1 and len(sessions[0]["rows"]) == 5000, "Native session helper completed every row"
        assert len(sessions[0]["pages"]) >= 25 and sessions[0]["pages"][0]["length"] < 200, "Native byte guard halves the dense first page and completes the remaining pages"
        assert all(page["bytes"] < 48000 and page["length"] <= 200 for page in sessions[0]["pages"].values()), "Every native page fits its full-envelope byte/row budgets"
        assert sessions[0]["summary"] == {"version": 1, "complete": True, "total": 5000, "online": 5000, "disabled": 0}, "Session begin preserves typed synthetic summary"
        assert any(row.get("name") == "default" for row in sessions[0]["profiles"]), "Session commit preserves real profile details"
    print("Native byte/function/array parsing and 5,000 synthetic session rows with adaptive verified pages passed; no live session/Kick claim", flush=True)
    checkpoint("sessions-5000", "passed")

    checkpoint("canonical-overlap", "started")
    with canonical_fixture.lock:
        prior_polls = canonical_fixture.poll_calls
        canonical_fixture.hold_next_poll = True
    try:
        command(f':execute {{ /system script run {agent_name} }}')
        assert canonical_fixture.poll_entered.wait(10), "First canonical invocation reached the held fixture poll"
        command(f"/system script run {agent_name}", timeout=10)
        with canonical_fixture.lock:
            assert canonical_fixture.poll_calls == prior_polls + 1, "Overlapping invocation must return without a second HTTP request"
    finally:
        canonical_fixture.poll_release.set()
    for _ in range(40):
        state = command(f':put ("fixture-agent-jobs=" . [:len [/system script job find where script="{agent_name}"]])')
        if "fixture-agent-jobs=0" in state:
            break
        time.sleep(0.25)
    else:
        raise AssertionError("Owned canonical fixture job did not finish")
    checkpoint("canonical-overlap", "passed")
    checkpoint("canonical-monitor-graph", "started")
    with canonical_fixture.lock:
        canonical_fixture.graph_enabled = True
        earlier_traffic = sum(event["event_type"] == "traffic_sample" for event in canonical_fixture.monitor_events)
    stream_started.clear()
    command(':execute { /tool fetch url=http://10.0.2.100/traffic-stream output=none }')
    assert stream_started.wait(8), "Canonical graph fixture traffic did not start"
    command(f"/system script run {monitor_name}", timeout=60)
    with canonical_fixture.lock:
        assert not canonical_fixture.errors, canonical_fixture.errors
        assert canonical_fixture.monitor_events, "The installed monitoring script must reach its authenticated fixture"
        traffic = [event for event in canonical_fixture.monitor_events if event["event_type"] == "traffic_sample"]
        assert len(traffic) > earlier_traffic, "The actual canonical graph:true callback must emit a typed traffic sample"
        assert traffic[-1]["rx_bps"] > 0 or traffic[-1]["tx_bps"] > 0, "Known fixture traffic must not be replaced by fabricated all-zero rates"
    print("Canonical overlap return and independently authenticated graph:true monitoring with real typed Ethernet rates passed", flush=True)
    checkpoint("canonical-monitor-graph", "passed")
except pexpect.ExceptionPexpect:
    checkpoint(active_checkpoint, "failed")
    print("Last guest output:", ansi.sub("", guest.before or "")[-700:], file=sys.stderr)
    raise
except BaseException:
    checkpoint(active_checkpoint, "failed")
    raise
finally:
    canonical_fixture.poll_release.set()
    guest.close(force=True)
    server.shutdown()
    tls_server.shutdown()
