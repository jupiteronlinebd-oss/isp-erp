"""Check or apply the selected allow-listed schema against the configured ERP DB."""
import argparse
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import tempfile

root = Path(__file__).resolve().parent.parent
files = [next((root / "migrations").glob(f"{i:04d}_*.sql")) for i in range(145, 154)]
parser = argparse.ArgumentParser()
parser.add_argument("mode", choices=["check", "apply","check-advance","apply-advance","check-mikrotik","apply-mikrotik","check-ipam","apply-ipam","check-scheduler","apply-scheduler","check-legacy","apply-legacy"])
parser.add_argument("--local-fixture", type=Path)
args = parser.parse_args()
legacy = args.mode.endswith("-legacy")
if legacy:
    files=[root / "migrations/0120a_legacy_agent_scope_baseline.sql", root / "migrations/0163_customer_connected_device_history.sql"]
    args.mode=args.mode.removesuffix("-legacy")
scheduler = args.mode.endswith("-scheduler")
if scheduler:
    files=[root / "migrations/0161_customer_schedule_actions.sql"]
    args.mode=args.mode.removesuffix("-scheduler")
if args.mode.endswith("-advance"):
    files=[root / "migrations/0154_payment_advances.sql"]
    args.mode=args.mode.removesuffix("-advance")
ipam = args.mode.endswith("-ipam")
if ipam:
    files=[root / "migrations/0159_ipam_observations.sql",root / "migrations/0160_ipam_managed_addresses.sql"]
    args.mode=args.mode.removesuffix("-ipam")
mikrotik = args.mode.endswith("-mikrotik")
if mikrotik:
    files = [root / "migrations" / name for name in (
        "0155_network_device_pon_port_count.sql",
        "0156_mikrotik_pppoe_bridge_observations.sql",
        "0157_mikrotik_connection_mode_health.sql",
        "0158_nms_onu_router_port_evidence.sql",
    )]
    args.mode = args.mode.removesuffix("-mikrotik")
fixture = sqlite3.connect(args.local_fixture) if args.local_fixture else None
if fixture:
    fixture.row_factory = sqlite3.Row

def remote(*options):
    cmd = ["npx", "--no-install", "wrangler", "d1", "execute", "isp-erp-db", "--remote", "--config", "wrangler.jsonc", "--json", *options]
    result = subprocess.run(cmd, cwd=root, capture_output=True, text=True, check=False)
    if result.returncode:
        raise RuntimeError("Cloudflare D1 command failed: " + (result.stderr or result.stdout)[-1600:])
    if "--file" in options:
        # Wrangler streams progress before its JSON for uploaded SQL. Verify through schema reads below.
        return []
    data = json.loads(result.stdout)
    if not data or any(not item.get("success") for item in data):
        raise RuntimeError("D1 did not confirm success")
    return data

def query(sql):
    if fixture:
        return [dict(row) for row in fixture.execute(sql)]
    return remote("--command", sql)[0]["results"]

def normalize(s):
    return re.sub(r'[\s;"`\[\]]+', '', re.sub(r'\bif\s+not\s+exists\b', '', s.lower()))

def statements(file):
    current = ""
    for line in file.read_text(encoding="utf-8-sig").splitlines(True):
        if line.lstrip().startswith("--"):
            continue
        current += line
        if sqlite3.complete_statement(current):
            yield current.strip()
            current = ""
    if current.strip():
        raise ValueError("Incomplete statement in "+file.name)

def plan():
    metadata = {r["name"]: r for r in query("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL")}
    required = {"customers","invoices","payments","staff","permissions","roles","config_options","customer_network_devices","pop_funding","customer_requests","packages","erp_audit_logs"}
    if legacy:
        required={"customers","staff","pops","branches","staff_branch_scopes","erp_mikrotik_routers","network_devices","customer_network_devices"}
    if mikrotik:
        required = {"network_devices", "erp_mikrotik_routers", "customers", "packages", "nms_olt_onus",
                    "nms_onu_pppoe_mappings", "network_device_router_links", "network_ingest_routers",
                    "network_ingest_device_map", "network_pppoe_sessions", "mikrotik_router_agent_tokens",
                    "mikrotik_agent_commands", "staff_branch_scopes", "customer_connection_control"}
    if ipam:
        required={"network_ingest_routers","network_ingest_events","ip_networks","ip_address_allocations","settings"}
    if scheduler:
        required={"customer_schedules","customers","packages","package_changes","customer_audit_logs","settings",
                  "staff","hrm_staff_account_controls","roles","permissions","role_permissions",
                  "staff_role_assignments","hrm_staff_permission_overrides","staff_branch_scopes",
                  "customer_network_devices","erp_mikrotik_routers","mikrotik_router_agent_tokens",
                  "mikrotik_router_connection_modes","mikrotik_ppp_profiles","mikrotik_agent_commands",
                  "customer_connection_control","customer_mikrotik_agent_state"}
    if not required.issubset(metadata):
        raise RuntimeError("ERP prerequisite tables missing: "+str(sorted(required-set(metadata))))
    commands, creates, cols = [], {}, {}
    for file in files:
        source=file
        if file.name.startswith("0145_") and "custom_form_data" in {r["name"] for r in query("PRAGMA table_info(customers)")}:
            source=root / "docs/white-label/legacy-entry-fields.sql"
        for sql in statements(source):
            obj = re.match(r"CREATE (TABLE|INDEX|TRIGGER|UNIQUE INDEX) (?:IF NOT EXISTS )?(\w+)", sql, re.I)
            alter = re.match(r"ALTER TABLE (\w+) ADD COLUMN (\w+) (.+)", sql, re.I|re.S)
            if obj:
                kind,name = obj.groups()
                if name in metadata:
                    current = normalize(metadata[name]["sql"])
                    expected = normalize(sql)
                    # 0146 appends a section column to the original 0145 layout.
                    has_later_columns = name in {"customer_entry_layout","mikrotik_router_agent_tokens"} and current.startswith(expected[:-1]+",")
                    if current!=expected and not has_later_columns:
                        raise RuntimeError("Existing definition differs: "+name)
                else:
                    commands.append(sql)
                creates[name] = kind
            elif alter:
                table,column,spec = alter.groups()
                if table not in cols:
                    cols[table] = {r["name"]:r for r in query("PRAGMA table_info("+table+")")} if table in metadata else {}
                if column not in cols[table]:
                    commands.append(sql)
                else:
                    expected=normalize(column+" "+spec)
                    actual=normalize(metadata[table]["sql"])
                    compatible=expected in actual
                    if legacy and column=="access_level":
                        # Preserve the default and all existing grants on older installations.
                        compatible=compatible or expected.replace("default'read'","default'full'") in actual
                    if cols[table][column]["type"].upper()!=spec.split()[0].rstrip(";").upper() or not compatible:
                        raise RuntimeError("Existing column differs: "+table+"."+column)
            elif sql.startswith("INSERT OR IGNORE INTO ") or sql.startswith("INSERT INTO customer_entry_layout("):
                commands.append(sql.replace("INSERT INTO customer_entry_layout(", "INSERT OR IGNORE INTO customer_entry_layout("))
            else:
                raise RuntimeError("Unexpected release operation in "+file.name)
    if (mikrotik or ipam or scheduler or legacy) and "d1_migrations" in metadata:
        applied = {row["name"] for row in query("SELECT name FROM d1_migrations")}
        commands.extend("INSERT OR IGNORE INTO d1_migrations(name) VALUES ('" + file.name + "');"
                        for file in files if file.name not in applied)
    return commands

commands = plan()
print(f"Validated the ERP schema. {len(commands)} additive or idempotent statements.")
if mikrotik or ipam or scheduler or legacy:
    print("Migration files:", ", ".join(file.name for file in files))
if args.mode=="apply" and commands:
    script="\n".join(commands)
    if fixture:
        fixture.executescript("BEGIN;\n"+script+"\nCOMMIT;")
    else:
        with tempfile.NamedTemporaryFile("w",suffix=".sql",delete=False,encoding="utf-8") as f:
            f.write(script)
        try:
            remote("--file",f.name)
        finally:
            os.unlink(f.name)
    remaining=plan()
    if ((mikrotik or ipam or scheduler or legacy) and remaining) or any(not s.startswith("INSERT OR IGNORE") for s in remaining):
        raise RuntimeError("Release schema verification failed")
    print("All release tables, columns, indices and triggers verified.")

