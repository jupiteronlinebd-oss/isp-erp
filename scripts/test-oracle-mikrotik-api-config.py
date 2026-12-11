#!/usr/bin/env python3
"""Offline preflight for optional Oracle Ubuntu MikroTik API-SSL config.

Does not connect to devices, read credentials, or modify the ERP.
"""
import ipaddress
import importlib.util
import json
import sys
import subprocess
from pathlib import Path

def fail(message):
    raise SystemExit("CONFIG ERROR: " + message)

path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("scripts/mikrotik/oracle-api-ssl.optional.example.json")
try:
    data = json.loads(path.read_text(encoding="utf-8"))
except (OSError, ValueError) as exc:
    fail(str(exc))
if data.get("enabled") is not False:
    fail("template must remain disabled until explicitly activated")
if data.get("mode") != "read-only" or data.get("transport") != "api-ssl":
    fail("only read-only API-SSL is supported by this template")
if data.get("tls_verify") is not True:
    fail("TLS certificate verification must remain enabled")
port = data.get("default_port")
if type(port) is not int or not 1 <= port <= 65535:
    fail("invalid default_port")
interval = data.get("poll_interval_seconds")
if type(interval) is not int or not 30 <= interval <= 3600:
    fail("poll_interval_seconds must be 30–3600")
if data.get("routers") != []:
    fail("no router should be activated in the disabled example")
example = data.get("_router_example")
if not isinstance(example, dict) or example.get("enabled") is not False:
    fail("router example must be disabled")
if example.get("allow_pppoe_changes") is not False:
    fail("PPPoE writes must remain disabled")
if example.get("password_env") != "JUPITER_MIKROTIK_API_PASSWORD":
    fail("password must be referenced by environment variable, not embedded")
if example.get("username_env") != "JUPITER_MIKROTIK_API_USER":
    fail("username must be referenced by environment variable, not embedded")
if example.get("management_host") != "PRIVATE_ROUTER_IP":
    fail("example must not embed a real management IP")
if example.get("alternate_management_hosts", []) != []:
    fail("example must not activate an alternate management path")
print("Oracle MikroTik API-SSL optional config preflight passed (disabled; no network calls)")

# Exercise the host probe protocol and fixed read-only command list without a network.
subprocess.run([sys.executable, str(Path(__file__).parent / 'mikrotik/oracle-api-ssl-probe.py'), '--self-test'], check=True)

# The collector and Worker must make the same optional binding decision. Test
# the actual Python parser against the real TS helper without network access.
probe_path = Path(__file__).parent / "mikrotik/oracle-api-ssl-probe.py"
spec = importlib.util.spec_from_file_location("oracle_probe_binding_fixture", probe_path)
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)
binding_cases = []
def binding_case(cidrs, accepted, rejected=(), *, enabled=True):
    for allowed, hosts in ((True, accepted), (False, rejected)):
        for host in hosts:
            binding_cases.append({"binding": {"enabled": enabled, "cidrs": cidrs},
                                  "host": host, "allowed": allowed})
binding_case(["::ffff:192.0.2.0/120"],
             ["192.0.2.0", "192.0.2.255", "::ffff:c000:212", "[::ffff:192.0.2.18]"],
             ["192.0.1.255", "192.0.3.0", "::192.0.2.18"])
binding_case(["[::ffff:c000:212]/120"], ["192.0.2.18", "::ffff:192.0.2.255"], ["192.0.3.0"])
binding_case(["::ffff:192.0.2.18"], ["192.0.2.18", "[::ffff:c000:212]"], ["192.0.2.17"])
binding_case(["::ffff:0.0.0.0/96"], ["0.0.0.0", "255.255.255.255", "::ffff:0.0.0.0"], ["::1"])
binding_case(["[2001:db8:abcd:1200::]/56"],
             ["2001:db8:abcd:1200::", "[2001:db8:abcd:12ff:ffff:ffff:ffff:ffff]"],
             ["2001:db8:abcd:1300::", "192.0.2.18"])
binding_case(["::/0"], ["::1", "[2001:db8::1]"], ["192.0.2.18", "[::ffff:192.0.2.18]"])
binding_case(["192.0.2.18/32"], ["::ffff:192.0.2.18"], ["router.example.net", "fe80::1%eth0"])
binding_case(["192.0.2.18"], ["router.example.net", "[2001:db8::1]"], enabled=False)
for invalid in ("::ffff:192.0.2.0/95", "[::ffff:c000:212]/095", "192.0.2.18/024",
                "192.0.2.18/255.255.255.0", "192.0.2.018", "[192.0.2.18]",
                "::/129", "192.0.2.18/-1", " 192.0.2.18", "192.0.2.18/24 ",
                "fe80::1%eth0", "[2001:db8::1]/64/x"):
    # Invalid ranges remain invalid even when the optional restriction is off.
    binding_case([invalid], [], ["192.0.2.18"], enabled=False)
for case in binding_cases:
    try:
        probe.check_ip_binding(case["binding"], case["host"])
        allowed = True
    except ValueError:
        allowed = False
    assert allowed == case["allowed"], ("Python binding mismatch", case)
node_check = r"""
const fs=require('node:fs'),ts=require('typescript');
require.extensions['.ts']=(module,file)=>module._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {assertRouterIpBinding}=require('./app/lib/mikrotik-workspace.ts');
const cases=JSON.parse(fs.readFileSync(0,'utf8'));
process.stdout.write(JSON.stringify(cases.map(row=>{
  try{assertRouterIpBinding(row.binding,row.host);return true;}catch{return false;}
})));
"""
ts_decisions = json.loads(subprocess.run(["node", "-e", node_check],
    input=json.dumps(binding_cases), capture_output=True, text=True, check=True).stdout)
assert ts_decisions == [case["allowed"] for case in binding_cases], "Python/TypeScript binding parity mismatch"
for target in ("[2001:db8::18]", "[::ffff:192.0.2.18]"):
    normalized = str(ipaddress.ip_address(target[1:-1]))
    assert probe.endpoint_host(target) == normalized
    assert probe.connection_plan({"transport": "api", "access_mode": "configured",
        "ip_binding": {"enabled": True, "cidrs": [target]}}, target, test_only=True)[2] == [normalized]
print(f"PASS Python/TypeScript optional IP binding parity: {len(binding_cases)} mapped/bracketed IPv6, CIDR and rejection cases")

# Transport selection must preserve the working API-SSL and HTTPS flows; an
# Oracle draft is never submitted to the existing direct Test & Save endpoint.
page = Path("app/routes/module-placeholder.tsx").read_text(encoding="utf-8")
assert 'data-section-key="mikrotik-registration-transport"' in page
assert all(x in page for x in ('value:"api",name:"RouterOS API"', "RouterOS API-SSL · TLS", "HTTPS Agent · CGNAT"))
assert 'data-section-key="mikrotik-saved-router-settings"' in page
assert 'data-section-key="mikrotik-discovery-settings"' in page
assert 'if(!settingsRouter||!canManage||routerLoadError||pending)return;' in page
assert 'openSavedSettings("failover")' in page and 'openSavedSettings("collection")' in page
assert 'setInlineSettings(current=>({...current,[kind]:!current[kind]}))' in page
assert 'key={"modal-mode-"+settingsRouter.id}' in page and 'autoProbe={false}' in page
assert 'key={"modal-collection-"+settingsRouter.id}' in page
assert 'setDialogEditId(router?.id??null)' in page
assert 'if(r?.can_edit&&r.is_active===1)openRouterSettings(r)' in page
assert 'value={dialogRouter?"edit-api-ssl":"save-test"}' in page
assert 'required={!dialogRouter}' in page
assert 'if(dialogEditId!==null&&selected?.id!==dialogEditId)' in page
assert 'defaultValue={dialogRouter&&dialogRouter.port>0?dialogRouter.port:""}' in page
assert 'setSettingsRouterId(router?String(router.id):"")' in page
assert 'onSubmit={dialogRouter?saveMetadata:saveRouter}' in page and '<MikrotikPppoeAgentSetup routers={savedRouters}' in page
assert 'className="nm-dialog-footer"' in page and 'form="nm-direct-router-form"' in page and 'form="nm-oracle-router-form"' in page
assert 'data-section-key="mikrotik-primary-connection"' in page
failover = Path("app/components/RouterFailoverSettings.tsx").read_text(encoding="utf-8")
probe_guard = "if(autoProbe && canManage && stale && !j.maintenance?.paused){"
assert probe_guard in failover, "Auto-probe requires an enabled, authorized, stale connection outside maintenance"
probe_block = failover.split(probe_guard, 1)[1].split("if(!controller.signal.aborted)", 1)[0]
assert 'op:"test_all"' in probe_block, "The automatic network probe must remain inside its guard"
assert 'onSubmit={prepareOracleConfig}' in page and 'enabled:false,mode:"read-only"' in page
assert 'name="source_restriction_confirmed"' not in page and 'name="private_route_confirmed"' not in page
assert 'erp_ingest_verified' not in page  # do not fake an ingest receipt
# The ERP's simple Oracle form must retain entered custom ports (e.g. external
# DST-NAT port 2207) and prefill saved inventory values, not silently reset to
# the protocol default 8728/8729. Transport selection is explicit; no IP-class lock.
assert 'const [oraclePortDraft,setOraclePortDraft]=useState("")' in page
assert 'setOraclePortDraft(selected&&selected.port>0?String(selected.port):"")' in page
assert 'value={oraclePortDraft} onChange={e=>{oracleEndpointEdited.current=true;setOraclePortDraft(e.target.value);}}' in page
# A status refresh must restore the staged custom endpoint without overwriting
# an unsaved edit or mixing different router IDs / protocols.
assert 'status.router_id===Number(oracleSelected)' in page
assert '!oracleEndpointEdited.current&&current?.transport===registrationTransport' in page
assert 'setOracleHostDraft(current.host);setOraclePortDraft(String(current.port))' in page
assert 'data-section-key="mikrotik-connection-dialog"' in page and 'dialog.showModal()' in page
assert 'openRouterSettings(r)' in page and 'openRouterConnection(router)' in page
assert 'onRefresh={reloadRouters}' in page and 'await props.onRefresh()' in Path("app/components/MikrotikWorkspace.tsx").read_text(encoding="utf-8")
assert 'canManage&&!routerLoadError&&<dialog' in page
assert 'if(!connectionDialogOpen&&dialog?.open)' in page and 'dialog.close()' in page
assert 'dialog.querySelectorAll<HTMLInputElement>' in page and 'password.value=""' in page
assert 'connectionDialogOpen&&canManage&&canEditTelemetry' in page
assert 'if(connectionDialogOpen&&(!canManage||routerLoadError))' in page
assert 'Custom API port (1–65535)' in page
assert 'port,transport:oracleTransport' in page
assert 'Router IP or DNS name' in page
print("Oracle custom API port form preserves explicit user-entered and saved port values")

print("Three transport choices preserve existing registration and keep legacy Oracle exports disabled")

assert 'operation:"oracle_router_stage"' in page and 'operation:"oracle_router_status"' in page
assert 'Download legacy manual enrollment (disabled)' in page and 'Test & Save via Oracle' in page
assert 'allowed_transport:oracleTransport,allow_pppoe_changes:false' in page
oracle_form = page.split('data-section-key="mikrotik-oracle-probe-draft"', 1)[1].split("</form>", 1)[0]
serial_input = oracle_form.split('name="serial"', 1)[1].split("/>", 1)[0]
assert " required" not in serial_input and "RouterBOARD serial (optional)" in oracle_form
assert 'oracleStatus.state==="passed"&&oracleStatus.serial_verification==="not_checked"' in oracle_form and "Serial not checked" in oracle_form
setup_panel = Path("app/components/OracleSetupCard.tsx").read_text(encoding="utf-8")
assert 'id="mikrotik-oracle-setup"' in setup_panel and "<OracleSetupCard managed/>" in Path("app/routes/network-ubuntu-collector.tsx").read_text(encoding="utf-8") and "await requireCollectorOperator(" in Path("app/routes/network-ubuntu-collector.tsx").read_text(encoding="utf-8") and "<OracleSetupCard/>" not in page
assert 'operation: "oracle_sync_status"' in setup_panel and 'operation: "oracle_sync_installer"' in setup_panel
assert "oracle_sync_replace_key" not in setup_panel and "device_id" not in setup_panel and "router_id" not in setup_panel
assert "Run once on Oracle Ubuntu" in setup_panel and "Advanced setup" in oracle_form
assert "await buildOracleHostInstaller" in setup_panel and "Oracle config sync connected" in setup_panel
assert 'tls_server_name:oracleTransport==="api-ssl"?' in page
print("Central Oracle setup, optional serial and advanced enrollment remain separate from direct API and live collection")

