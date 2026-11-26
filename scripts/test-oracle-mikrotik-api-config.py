#!/usr/bin/env python3
"""Offline preflight for optional Oracle Ubuntu MikroTik API-SSL config.

Does not connect to devices, read credentials, or modify the ERP.
"""
import ipaddress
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
assert 'if(router.is_active===1)openRouterSettings(router)' in page
assert 'value={dialogRouter?"edit-api-ssl":"save-test"}' in page
assert 'required={!dialogRouter}' in page
assert 'if(dialogEditId!==null&&selected?.id!==dialogEditId)' in page
assert 'defaultValue={dialogRouter&&dialogRouter.port>0?dialogRouter.port:8729}' in page
assert 'setSettingsRouterId(router?String(router.id):"")' in page
assert 't("Automatic Failover")' in page and 't("Manage")' in page
assert 'onSubmit={dialogRouter?saveMetadata:saveRouter}' in page and '<MikrotikPppoeAgentSetup routers={savedRouters}' in page
assert 'className="nm-dialog-footer"' in page and 'form="nm-direct-router-form"' in page and 'form="nm-oracle-router-form"' in page
assert 'data-section-key="mikrotik-primary-connection"' in page
failover = Path("app/components/RouterFailoverSettings.tsx").read_text(encoding="utf-8")
assert 'if(autoProbe && canManage && stale)' in failover, "Opening modal settings must not automatically probe a router"
assert 'onSubmit={prepareOracleConfig}' in page and 'enabled:false,mode:"read-only"' in page
assert 'source_restriction_confirmed:false' in page and 'private_route_confirmed:false' in page
assert 'erp_ingest_verified' not in page  # do not fake an ingest receipt
# The ERP's simple Oracle form must retain entered custom ports (e.g. external
# DST-NAT port 2207) and prefill saved inventory values, not silently reset to
# the protocol default 8728/8729. This is UI-only, not public plain API approval.
assert 'const [oraclePortDraft,setOraclePortDraft]=useState("")' in page
assert 'setOraclePortDraft(selected?.oracle_test?.port?String(selected.oracle_test.port):selected&&selected.port>0?String(selected.port):"")' in page
assert 'value={oraclePortDraft} onChange={e=>{oracleEndpointEdited.current=true;setOraclePortDraft(e.target.value);}}' in page
# A status refresh must restore the staged custom endpoint without overwriting
# an unsaved edit or mixing different router IDs / protocols.
assert 'status.router_id===Number(oracleSelected)' in page
assert '!oracleEndpointEdited.current&&current?.transport===registrationTransport' in page
assert 'setOracleHostDraft(current.host);setOraclePortDraft(String(current.port))' in page
assert 'data-section-key="mikrotik-connection-dialog"' in page and 'dialog.showModal()' in page
assert 'name="mikrotik-row-oracle-connection"' in page and 'openRouterConnection(router)' in page
assert 'name="mikrotik-refresh-list"' in page and 'void reloadRouters().then' in page
assert 'canManage&&!routerLoadError&&<dialog' in page
assert 'if(!connectionDialogOpen&&dialog?.open)' in page and 'dialog.close()' in page
assert 'dialog.querySelectorAll<HTMLInputElement>' in page and 'password.value=""' in page
assert 'connectionDialogOpen&&canManage&&canEditTelemetry' in page
assert 'if(connectionDialogOpen&&(!canManage||routerLoadError))' in page
assert 'Custom API port (1–65535)' in page
assert 'port,transport:oracleTransport' in page
assert 'Public IPv4 / protected private IPv4' in page
assert 'name="connection_safety_confirmed" required' in page
assert 'public_plain_api_confirmed:confirmed&&!oraclePrivate&&oracleTransport==="api"' in page
assert 'source_restriction_confirmed:confirmed&&!oraclePrivate' in page
assert 'private_route_confirmed:confirmed&&oraclePrivate' in page
assert 'read_only_confirmed:confirmed' in page
assert 'one-time local API Bridge policy opt-in' in page
print("Oracle custom API port form preserves explicit user-entered and saved port values")

print("Three transport choices preserve existing registration and keep legacy Oracle exports disabled")

assert 'operation:"oracle_router_stage"' in page and 'operation:"oracle_router_status"' in page
# Keep the same explicit submit contract; the operator-facing label is now
# transport-neutral, while the underlying Oracle collector is unchanged.
assert 'Download legacy manual enrollment (disabled)' in page
assert 'form="nm-oracle-router-form" value="queue"' in page
assert 'pending?t("API connection test in progress…"):t(dialogEditId!==null?"Update":"Test & Save")' in page
assert 'Test & Save via Oracle' not in page
assert 'oracle_router_retest' not in page
assert 'data-oracle-save-result={oracleFeedback?.state}' in page
assert 'label:"API connection test in progress…"' in page
assert 'label:"API connection successful"' in page
assert 'label:"API connection failed"' in page
assert 'allow_public_dst_nat:false,private_networks:[]' in page
oracle_form = page.split('data-section-key="mikrotik-oracle-probe-draft"', 1)[1].split("</form>", 1)[0]
serial_input = oracle_form.split('name="serial"', 1)[1].split("/>", 1)[0]
assert " required" not in serial_input and "RouterBOARD serial (optional)" in oracle_form
assert 'oracleStatus.state==="passed"&&oracleStatus.serial_verification==="not_checked"' in oracle_form and "Serial not checked" in oracle_form
setup_source = Path("app/components/OracleSetupCard.tsx").read_text(encoding="utf-8")
# The same module now also exports separate, router-scoped collection and
# management panels. Keep the original global-only check on the actual
# default installer component, not on unrelated exports in the same file.
global_start = setup_source.index("export default function OracleSetupCard()")
collection_start = setup_source.index("type OracleCollectionOptions=", global_start)
setup_panel = setup_source[global_start:collection_start]
assert setup_panel.rstrip().endswith("}")
assert "oracle_router_" not in setup_panel
assert "oracle_sync_replace_key" not in setup_source
collection_panel = setup_source[setup_source.index("export function OracleRouterCollectionPanel"):setup_source.index("type ManagementEnrollmentStatus=")]
management_panel = setup_source[setup_source.index("export function OracleRouterManagementPanel"):]
for scoped_panel in (collection_panel, management_panel):
    assert "router_id:routerId" in scoped_panel and "oracle_sync_installer" not in scoped_panel
    assert "oracle_sync_create_key" not in scoped_panel and "oracle_sync_replace_key" not in scoped_panel
assert "oracle_router_collection_authorize" in collection_panel
assert "oracle_router_management_stage" in management_panel
assert "oracle_router_management_revoke" in management_panel
assert "management_enabled:false" in management_panel
assert "<OracleRouterCollectionPanel" in page and "<OracleRouterManagementPanel" in page
assert 'id="mikrotik-oracle-setup"' in setup_panel and "<OracleSetupCard/>" in page
assert 'operation: "oracle_sync_status"' in setup_panel and 'operation: "oracle_sync_installer"' in setup_panel
assert "oracle_sync_replace_key" not in setup_panel and "device_id" not in setup_panel and "router_id" not in setup_panel
assert "Run once on the collector Ubuntu host" in setup_panel and "Advanced setup" in oracle_form
assert "await buildOracleHostInstaller" in setup_panel and "Network Collector config sync connected" in setup_panel
assert 'tls_server_name:oracleTransport==="api-ssl"?' in page
print("Central Oracle setup, optional serial and advanced enrollment remain separate from direct API and live collection")


# Compact edit keeps advanced features and exact router identity without repeated credentials.
assert 'data-section-key="mikrotik-advanced-router-settings"' in page
assert 'setInlineSettings({failover:true,collection:true})' not in page
assert 'required={!retainOracleCredential}' in oracle_form
assert 'expected_revision:expectedRevision' in page
assert 'dialogEditId!==null?<input type="hidden" name="router_id" value={dialogEditId}/>' in oracle_form
assert 'new_only:true' in page and 'if(creating)selected=await registerNewRouter(form)' in page
assert 'name="name" form={newRouterFormId}' in page and 'form={newRouterFormId}' in page
assert 'Existing linked router' not in oracle_form
assert 'Leave blank to keep current username' in oracle_form and 'Leave blank to keep current password' in oracle_form
