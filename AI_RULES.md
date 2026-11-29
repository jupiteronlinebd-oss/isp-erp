# JupiterBD ERP - Permanent Architecture & Development Policy (AI_RULES)

**CRITICAL DIRECTIVE:** These rules are permanent and immutable for the entire lifecycle of the JupiterBD ERP project. Any AI assistant, developer, or automated tool working on this codebase MUST strictly adhere to these policies. No rule below may be altered, bypassed, or overridden without explicit written authorization from the Project Owner.

## 1. Infrastructure & Backend Management
- **Universal Backend:** Ubuntu/Oracle must serve as the Universal Backend, completely manageable directly from the ERP interface.
- **Zero-SSH Daily Operations:** Day-to-day operations, configurations, and maintenance must NOT require manual Ubuntu SSH access. Everything must be executable via the ERP UI/API.
- **High Availability & Recovery:** The architecture must include built-in **Automatic Failover, Backup, Restore, Update, and Rollback** mechanisms.

## 2. Dynamic Configuration & Security
- **Zero Hardcoding:** Strictly NO hardcoding of IP addresses, Ports, Domains, or ISP details anywhere in the codebase. All network and environment parameters must be dynamically fetched from the database/configuration service.
- **Centralized Control:** Management of SSL Certificates, Credentials, Collectors, and Background Services must be handled entirely from within the ERP.
- **Selectable Protocols:** Communication protocols including **API, API-SSL, SNMP, VPN, and Agent** must remain dynamically selectable per device/tenant from the ERP.
- **Multi-Tenant Isolation:** Strict **Multi-tenant Data Isolation** is mandatory across all database queries, API endpoints, file storage, and background workers.

## 3. Codebase Integrity & Feature Stability
- **No Breaking Changes or Duplication:** Existing functional features must NOT be altered, broken, or duplicated. Always reuse existing services, helpers, and components before writing new ones.
- **Strict QA Gate:** NO update, patch, or feature may be pushed to Production without passing full end-to-end testing.

## 4. Deployment & Client Applications
- **CI/CD Pipeline:** **Cloudflare** (Pages/Workers/Tunnels) must be used as the primary ERP Build and Deployment Pipeline.
- **Dynamic Mobile Control:** The Android App's navigation **Menu, UI themes, and Branding** must be dynamically controllable from the central ERP without requiring app store updates for basic changes.

## 5. Zero-Touch Portable Deployment & Auto-Discovery
- **Ready-to-Run Portable Packaging:** The backend must be packaged as a completely self-contained, portable bundle (Docker/Standalone binary with pre-packaged dependencies) requiring zero manual dependency installation on Ubuntu or any supported OS.
- **Auto IP Detection & Binding:** Upon OS installation, the system must automatically detect the host machine's assigned IP address, bind all services dynamically without manual configuration, and immediately allow full ERP login and operation via `http(s)://<Detected-OS-IP>`.
- **Auto-Connect & Central Sync:** Upon boot, the node must automatically establish a secure outbound connection to the Central ERP Hub for license/tenant verification, telemetry, and zero-downtime auto-updates with built-in rollback.

## Enforcement Note for AI Assistants
- Before generating any code, cross-check your solution against all 14 rules above.
- If a user prompt conflicts with any of these permanent rules, halt code generation and ask for explicit owner override confirmation.

## Compatibility and enforcement
The owner-approved permanent policy above supersedes the former prohibition on external Ubuntu hosts, not the existing data protection, RBAC, payment security or read-only SNMP requirements below. Central control must be authenticated, authorized, tenant-scoped and audited; it does not authorize arbitrary root execution or exposure of credentials. Emergency recovery access may be retained separately from daily operations. Protocol defaults and synthetic test fixtures must not become fixed production connection parameters. Native Android release requires an actual verified signed APK and device acceptance. Repository protections and full exact integrated build checks remain mandatory. Portable deployment applies after installation of the ERP bundle (or an OS image that already includes it). Auto-discovery must handle multiple interfaces, DHCP/IP changes and safe local access without exposing internal databases or management ports. HTTP may bootstrap or redirect to HTTPS; authenticated login and sensitive operations require trusted TLS. Central auto-connect requires securely provisioned, revocable installation identity and authorized tenant enrollment, with no embedded shared credentials. Automatic updates require signed artifacts, version and compatibility checks, backups, health-gated activation and rollback; zero downtime must be validated on supported deployment topologies, and unsupported topologies must not be advertised as zero-downtime. Existing Cloudflare SaaS remains supported; portable adapters require tested feature and data compatibility.

---

# MANDATORY SYSTEM & AI DEVELOPMENT RULES — JUPITERBD ERP

Any AI agent (ChatGPT, Cline, Lovable, Bolt.new, Copilot, Cursor, Windsurf) modifying this repository MUST strictly read and obey every rule below before writing or editing code:

## 1. Zero Data Loss & Non-Destructive Policy (CRITICAL)
- **NEVER** drop, truncate, reset, or overwrite existing database tables (customers, invoices, routers, olts, switches, branches, pops, tariff_packages, roles, staff_users, payment_settlements, system_settings, etc.).
- All database schema updates MUST strictly use CREATE TABLE IF NOT EXISTS, INSERT OR IGNORE, or safe ALTER TABLE ... ADD COLUMN.
- **NEVER** modify, rotate, or break existing active bKash / Nagad Merchant Webhooks, jos-erp-router-agent tokens, or jos-erp-telemetry-heartbeat credentials.

## 2. Anti-Duplication & Clean Codebase Policy (MANDATORY FOR EVERY TASK)
- **Merge & Update, Never Duplicate:** Whenever adding a feature, fixing a bug, or modifying UI/API, ALWAYS update and merge into existing files in place. **NEVER** create duplicate files (such as *-v2.js, *-new.js, *-copy.js, *-old.js, or duplicate API routes).
- **Single Source of Truth:** Reuse existing database tables, helper functions, and core services rather than writing parallel duplicate logic.
- **Auto-Clean Orphaned Code:** Whenever replacing an old component or script with an updated version, remove the obsolete/unused file in the same commit (after verifying nothing else imports it) so the repository stays lightweight and clean without breaking active features.

## 3. 100% Cloudflare Workers / Pages Compatibility
- The primary ERP application runs on Cloudflare Workers / Pages + Cloudflare D1 (SQLite). The owner-approved Universal Backend (Ubuntu/Oracle or another registered host) supports authorized network collection and management under the permanent policy below.
- **DO NOT** install Node.js native TCP/NET packages (such as node-routeros or net-snmp).
- Direct router TCP/TLS connections originating in Cloudflare Workers MUST use Cloudflare's native cloudflare:sockets API or standard fetch() via Cloudflare Tunnel REST API. Registered Universal Backend hosts may use approved native transport adapters with equivalent authentication, network scope and audit protections. Ports are device-configurable.
- Optimize database writes to stay well within Cloudflare D1 limits (use 30s–60s polling intervals instead of aggressive per-second writes).

## 4. Strict MikroTik & Network Architecture
- Keep all MikroTik router logic modularized into 2 core scripts:
  1. pppoe-manager (Create user, Enable/Disable, Change profile, Auto-kick active session).
  2. network-monitor (System health, Active connections, Live interface traffic, Ping telemetry).
- Preserve existing MikroTik connection modes: cloudflare_rest (Tunnel URL), direct_api (conventional default port 8728), and direct_api_ssl (conventional default port 8729). Defaults are not forced bindings; support the selectable protocols and configured ports in the permanent policy.
- All SNMP polling for Routers, OLTs, and Switches MUST strictly remain Read-Only (SNMP v2c). Never execute SNMP write/set commands.

## 5. CCTV-Style FIFO Ring-Buffer Storage Protection
- Preserve the CCTV-style FIFO auto-overwrite triggers (AFTER INSERT) and the 80% (400 MB) storage guard.
- Automatically purge oldest ping_logs, session_logs, bandwidth_graphs, and nat_ipdr_logs as new data arrives so Cloudflare D1 storage never reaches 100%, while keeping all customer, billing, and payment records permanent.

## 6. Multi-Branch, POP, Tariff & RBAC Permissions
- Preserve the Branch -> POP -> Devices (Router / Switch / OLT) hierarchy and Tariff Config (mapping Branch/POP packages to live MikroTik PPPoE Profiles).
- Enforce Role-Based Access Control (RBAC) and Branch/POP data isolation across all UI pages and API endpoints so non-Super-Admin staff can only access their assigned Branch/POP and permitted actions.

## 7. Payments (Auto & Manual Settlement), Notifications & Portals
- Preserve Settings > Payments supporting both Auto Settlement (instant webhook activation) and Manual Settlement (admin/manager approval queue) across bKash, Nagad, Rocket, SSLCommerz, Manual Send Money, and Cash.
- Preserve Settings > SMS & WhatsApp dynamic notifications, Reseller Panel (/reseller), Public Quick-Pay (/pay), Customer Portal (/portal), Staff Field Tracking, and External Inventory Sales (for walk-in customers outside regular ISP clients).

## Safety note for implementation
These requirements do not authorize bypassing provider merchant verification, disabling existing safeguards, or modifying customer/router state without an audited, authenticated and verified settlement. Where a capability is absent, keep it disabled until it can be implemented safely.

---

## স্থায়ী কোড সুরক্ষা ও MikroTik RouterOS v7 Policy (অপরিবর্তনীয়)

Owner-approved permanent addition. All previous AI_RULES remain in force.

### ১. অনুমতি ছাড়া কোড পরিবর্তন নিষিদ্ধ (Ask Before Any Code Change)

- ব্যবহারকারীর স্পষ্ট অনুমতি (Explicit Approval) ছাড়া কোনো বিদ্যমান কোড, ফর্ম, বা স্ক্রিপ্ট টেমপ্লেট পরিবর্তন করা যাবে না।
- Obtain explicit owner approval for the specific scope before changing existing source, UI forms, script templates, or their behavior. Approval for one task is not blanket authorization for another task. Read-only inspection, analysis and reporting remain permitted. A bug, automated task, or failed build is not itself permission to modify a frozen template.
- Existing feature, credential, production data, backup/rollback, multi-tenant, authorization and QA safeguards remain mandatory.

### ২. Thin Router, Smart ERP (Set & Forget) এবং Zero-Touch Auto-Discovery

- রাউটারের স্ক্রিপ্ট মাত্র কয়েক সেকেন্ডে ইনস্টল হবে এবং ভবিষ্যতে আর বারবার পরিবর্তন করতে হবে না; সব বিজনেস লজিক, কমান্ড জেনারেশন ও আপডেট ERP ব্যাকএন্ডের ভেতরেই থাকবে।
- রাউটার যোগ করার সময় অ্যাডমিন শুধুমাত্র রাউটারের নাম ও Manual/Default Sync Interval (10s / 15s / 20s / 30s) দেবেন; প্রথম কানেকশনেই রাউটার তার identity, serial-number/software-id, board_name ও routeros_version অটো-সিঙ্ক করবে এবং ERP-তে Serial লক (Auto-Bind) হয়ে যাবে যাতে এক রাউটারের স্ক্রিপ্ট অন্য রাউটারে না চলে।
- ERP must derive endpoints, enrollment tokens and other installation values from trusted tenant configuration. Never embed real IPs, ports, domains, tenant values, tokens or credentials in repository templates.
- The initial authenticated registration must atomically bind a nonempty, verified router serial/software ID to its tenant and router record on the ERP side. Subsequent mismatches must be rejected; an empty expected serial is an enrollment state, not authorization for write operations. Use tenant-scoped, revocable credentials and existing authorized command/acknowledgment mechanisms. No arbitrary remote script execution.
- Router sync intervals do not override the existing D1 storage and write-rate protection rules. Aggregate, deduplicate and rate-limit persistence at the backend; preserve telemetry and existing API/API-SSL, agent, VPN and read-only SNMP modes.

### ৩. সর্বোচ্চ ২টি ফ্রোজেন MikroTik RouterOS v7 স্ক্রিপ্ট টেমপ্লেট (অনুমতি ছাড়া বদলানো যাবে না)

- Only two approved future canonical RouterOS v7 script templates: jos-erp-pppoe-sync (read/write/test) and jos-erp-monitor-readonly (read/test). Do not add a third ERP script or duplicate scheduler. Monitoring remains read-only with no router configuration writes.
- The following owner-supplied source is frozen as a documentation reference, including the supplied escape/syntax sequences. No AI may silently repair, rename, replace, or add behavior to these templates. Any correction requires explicit owner approval.
- This policy addition does not authorize removal or replacement of existing live scripts, schedulers, credentials or working endpoints. Coordinate a separately approved, tested migration and rollback before adopting these templates.
- The supplied templates are not yet syntax-tested or runtime-verified on RouterOS v7. Backend routes, serial auto-binding, typed and authorized commands, backup transport, encrypted private storage and restore/rollback must be independently verified before generating an installable script or activating it. Treat exports as sensitive; never expose backup data or tokens. No claim of complete PPPoE write control or monitoring coverage is made by the reference snippets alone.

### স্ক্রিপ্ট ১: jos-erp-pppoe-sync (Read + Write: PPPoE কন্ট্রোল ও অটো-ব্যাকআপ — policy=read,write,test)

```routeros
{
  :local scriptName "jos-erp-pppoe-sync";
  :local expectedSerial "{{EXPECTED_SERIAL}}";
  :local endpoint "{{ERP_BASE_URL}}/api/network-ingest/{{ROUTER_ID}}/pppoe";
  :local token "{{AGENT_TOKEN}}";
  :local interval "{{SYNC_INTERVAL}}";

  :local currentSerial "";
  :do { :set currentSerial [/system routerboard get serial-number] } on-error={};
  :if (\$currentSerial = "") do={ :set currentSerial [/system license get software-id] };
  :if (\$expectedSerial != "" && currentSerial != expectedSerial) do={
    :error "JupiterBD Security: Router Serial/ID mismatch! Script aborted.";
  };

  :local src (":if ([:len [/system script job find where script=\"\$scriptName\"]] > 1) do={ :return }\n" . \
    ":local ep \"\$endpoint\"\n" . \
    ":local tk \"\$token\"\n" . \
    ":local expSer \"\$expectedSerial\"\n" . \
    ":local curSer \"\"\n" . \
    ":do { :set curSer [/system routerboard get serial-number] } on-error={}\n" . \
    ":if (\$curSer = \"\") do={ :set curSer [/system license get software-id] }\n" . \
    ":if (\$expSer != \"\" && \$curSer != \$expSer) do={ :log error \"JupiterBD: Serial mismatch\"; :return }\n" . \
    ":local id [:pick [/system identity get name] 0 64]\n" . \
    ":local activeCnt [:len [/ppp active find]]\n" . \
    ":local secretCnt [:len [/ppp secret find]]\n" . \
    ":local d [/system clock get date]; :local t [/system clock get time]\n" . \
    ":local payload (\"{\\\"event_type\\\":\\\"pppoe_sync\\\",\\\"identity\\\":\\\"\" . \$id . \"\\\",\\\"serial\\\":\\\"\" . \$curSer . \"\\\",\\\"timestamp\\\":\\\"\" . \$d . \"T\" . \$t . \"\\\",\\\"active\\\":\" . \$activeCnt . \",\\\"total\\\":\" . \$secretCnt . \"}\")\n" . \
    ":do {\n" . \
    "  :local res [/tool fetch url=\$ep mode=https http-method=post http-header-field=(\"Authorization: Bearer \" . \$tk . \",Content-Type: application/json\") http-data=\$payload check-certificate=yes output=user as-value]\n" . \
    "  :local parsed [:deserialize from=json value=(\$res->\"data\") options=json.no-string-conversion]\n" . \
    "  :if ((\$parsed->\"backup_now\") = true) do={\n" . \
    "    :local bkpFile \"jos-auto-bkp.rsc\"\n" . \
    "    :do { /file remove \$bkpFile } on-error={}\n" . \
    "    /export compact file=\$bkpFile\n" . \
    "    :delay 2s\n" . \
    "    /tool fetch url=(\$ep . \"/backup\") mode=https http-method=post upload=yes src-path=\$bkpFile http-header-field=(\"Authorization: Bearer \" . \$tk . \",X-Router-Serial: \" . \$curSer) check-certificate=yes output=none\n" . \
    "    :do { /file remove \$bkpFile } on-error={}\n" . \
    "  }\n" . \
    "} on-error={ :log warning \"JupiterBD PPPoE sync retry pending\" }\n");

  :if ([:len [/system script find where name=\$scriptName]] > 0) do={
    /system script set [find where name=\(scriptName] source=\)src policy=read,write,test
  } else={
    /system script add name=scriptName source=src policy=read,write,test
  };
  :if ([:len [/system scheduler find where name=\$scriptName]] > 0) do={
    /system scheduler set [find where name=\(scriptName] interval=\)interval on-event="/system script run \$scriptName" disabled=no
  } else={
    /system scheduler add name=scriptName interval=interval on-event="/system script run \$scriptName" start-time=startup
  };
}
```

### স্ক্রিপ্ট ২: jos-erp-monitor-readonly (Read-only monitoring — policy=read,test)

```routeros
{
  :local scriptName "jos-erp-monitor-readonly";
  :local expectedSerial "{{EXPECTED_SERIAL}}";
  :local endpoint "{{ERP_BASE_URL}}/api/network-ingest/{{ROUTER_ID}}";
  :local token "{{AGENT_TOKEN}}";
  :local interval "{{MONITOR_INTERVAL}}";

  :local currentSerial "";
  :do { :set currentSerial [/system routerboard get serial-number] } on-error={};
  :if (\$currentSerial = "") do={ :set currentSerial [/system license get software-id] };
  :if (\$expectedSerial != "" && currentSerial != expectedSerial) do={
    :error "JupiterBD Security: Router Serial/ID mismatch! Script aborted.";
  };

  :local src (":if ([:len [/system script job find where script=\"\$scriptName\"]] > 1) do={ :return }\n" . \
    ":local ep \"\$endpoint\"\n" . \
    ":local tk \"\$token\"\n" . \
    ":local expSer \"\$expectedSerial\"\n" . \
    ":local curSer \"\"\n" . \
    ":do { :set curSer [/system routerboard get serial-number] } on-error={}\n" . \
    ":if (\$curSer = \"\") do={ :set curSer [/system license get software-id] }\n" . \
    ":if (\$expSer != \"\" && \$curSer != \$expSer) do={ :return }\n" . \
    ":local d [/system clock get date]; :local t [/system clock get time]\n" . \
    ":local id [:pick [/system identity get name] 0 64]\n" . \
    ":local board \"unknown\"\n" . \
    ":do { :set board [/system routerboard get model] } on-error={}\n" . \
    ":local ver [/system resource get version]\n" . \
    ":local up [/system resource get uptime]\n" . \
    ":local cpu [/system resource get cpu-load]\n" . \
    ":local free [/system resource get free-memory]\n" . \
    ":local tot [/system resource get total-memory]\n" . \
    ":local hb (\"{\\\"event_type\\\":\\\"heartbeat\\\",\\\"serial\\\":\\\"\" . \$curSer . \"\\\",\\\"timestamp\\\":\\\"\" . \$d . \"T\" . \$t . \"\\\",\\\"identity\\\":\\\"\" . \$id . \"\\\",\\\"board_name\\\":\\\"\" . \$board . \"\\\",\\\"version\\\":\\\"\" . \$ver . \"\\\",\\\"uptime\\\":\\\"\" . \$up . \"\\\",\\\"cpu_load\\\":\" . \$cpu . \",\\\"free_memory\\\":\" . \$free . \",\\\"total_memory\\\":\" . \$tot . \"}\")\n" . \
    ":do {\n" . \
    "  /tool fetch url=\$ep mode=https http-method=post http-header-field=(\"Authorization: Bearer \" . \$tk . \",Content-Type: application/json\") http-data=\$hb check-certificate=yes output=none\n" . \
    "} on-error={ :log warning \"JupiterBD monitor heartbeat retry pending\" }\n");

  :if ([:len [/system script find where name=\$scriptName]] > 0) do={
    /system script set [find where name=\(scriptName] source=\)src policy=read,test
  } else={
    /system script add name=scriptName source=src policy=read,test
  };
  :if ([:len [/system scheduler find where name=\$scriptName]] > 0) do={
    /system scheduler set [find where name=\(scriptName] interval=\)interval on-event="/system script run \$scriptName" disabled=no
  } else={
    /system scheduler add name=scriptName interval=interval on-event="/system script run \$scriptName" start-time=startup
  };
}
```

### ৪. অতিরিক্ত অপরিবর্তনীয় সুরক্ষা শর্ত (RouterOS v6, API & Hybrid Mode Protection)

- বিদ্যমান **RouterOS v6 স্ক্রিপ্ট ও এন্ডপয়েন্ট**, **Direct API / API-SSL Mode**, **SNMP**, এবং **Hybrid Mode**-এর কোনো কোড, টেবিল বা অপশন পরিবর্তন বা ডিলিট করা যাবে না—এগুলো সম্পূর্ণ আগের মতোই সচল ও Selectable থাকবে।
- নতুন দুটি ফ্রোজেন স্ক্রিপ্ট (`jos-erp-pppoe-sync` ও `jos-erp-monitor-readonly`) শুধুমাত্র **RouterOS v7 Agent / Hybrid Mode**-এর জন্য যুক্ত হবে। সব মোডে Zero-Touch Auto Identity & Serial Lock সমর্থন বাধ্যতামূলক।
- Preserve all existing v6 scripts, endpoints, database schemas, credentials, transport choices and Hybrid fallback behavior. Do not force existing devices to use a new agent, replace a working API/API-SSL or SNMP path, or silently migrate an installation.
- Apply verified identity and serial/software-ID binding through a shared, tenant-scoped ERP enrollment and authorization layer, using the identity evidence actually available from each selected transport. Never invent a serial, accept an unverified identity or weaken existing authorization. If identity evidence is unavailable or conflicts, flag it as unverified and deny new write authorization rather than silently rebinding the router. Existing SNMP remains strictly read-only.
- The two frozen templates are limited to RouterOS v7 Agent/Hybrid enrollment and must not be installed on RouterOS v6 or forced into Direct API/API-SSL/SNMP-only modes. Preserve existing working scripts and credentials until an explicitly approved, tested and reversible adoption is authorized. No change to protected source, tables, options or frozen templates without explicit owner approval; no third canonical v7 ERP script.
- This is a permanent compatibility and implementation requirement, not a statement that every transport already provides verified automatic identity/serial binding. Validate each mode separately, including backward compatibility, mismatch rejection, tenant isolation, fallback and rollback, before production activation.
