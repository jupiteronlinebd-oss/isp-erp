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
