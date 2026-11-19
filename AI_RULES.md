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
- This project runs entirely on Cloudflare Workers / Pages + Cloudflare D1 (SQLite) with NO external VPS or Ubuntu server.
- **DO NOT** install Node.js native TCP/NET packages (such as node-routeros or net-snmp).
- All direct router TCP/TLS connections (Ports 8728 / 8729) MUST use Cloudflare's native cloudflare:sockets API or standard fetch() via Cloudflare Tunnel REST API.
- Optimize database writes to stay well within Cloudflare D1 limits (use 30s–60s polling intervals instead of aggressive per-second writes).

## 4. Strict MikroTik & Network Architecture
- Keep all MikroTik router logic modularized into 2 core scripts:
  1. pppoe-manager (Create user, Enable/Disable, Change profile, Auto-kick active session).
  2. network-monitor (System health, Active connections, Live interface traffic, Ping telemetry).
- Support all 3 MikroTik connection modes: cloudflare_rest (Tunnel URL), direct_api (Port 8728), and direct_api_ssl (Port 8729).
- All SNMP polling for Routers, OLTs, and Switches MUST strictly remain Read-Only (SNMP v2c). Never execute SNMP write/set commands.

## 5. CCTV-Style FIFO Ring-Buffer Storage Protection
- Preserve the CCTV-style FIFO auto-overwrite triggers (AFTER INSERT) and the 80% (400 MB) storage guard.
- Automatically purge oldest ping_logs, session_logs, bandwidth_graphs, and nat_ipdr_logs as new data arrives so Cloudflare D1 storage never reaches 100%, while keeping all customer, billing, and payment records permanent.

## 6. Multi-Branch, POP, Tariff & RBAC Permissions
- Preserve the Branch -> POP -> Devices (Router / Switch / OLT) hierarchy and Tariff Config (mapping Branch/POP packages to live MikroTik PPPoE Profiles).
- Enforce Role-Based Access Control (RBAC) and Branch/POP data isolation across all UI pages and API endpoints so non-Super-Admin staff can only access their assigned Branch/POP and permitted actions.

### POP is the reseller (business terminology)
- In JupiterBD ERP, **Reseller means POP**. A reseller is NOT a separate business entity, account owner, or wallet identity: use the existing `pops.id` as the single canonical POP/reseller identifier and preserve `pops.branch_id` ownership.
- Existing reseller-facing route names, fields and historical data must remain backward compatible. UI may display “POP (Reseller)” where clarity is needed, but never duplicate POP records in a new reseller table.
- POP credit, commission, sub-POP relationships, branding and notices (if added) must extend the existing POP and Branch/POP finance, scope, audit and notification systems. Do not install the pasted standalone `reseller_wallets`, `wallet_transactions`, `branch_devices` or `branch_inventory` schema without a schema-by-schema reconciliation.
- Never deduct POP balances or renew customers through a separate unauthenticated API. Use authenticated, branch/POP-scoped, idempotent, atomic ledger and existing verified invoice settlement flows; do not alter live merchant webhooks.

## 7. Payments (Auto & Manual Settlement), Notifications & Portals
- Preserve Settings > Payments supporting both Auto Settlement (instant webhook activation) and Manual Settlement (admin/manager approval queue) across bKash, Nagad, Rocket, SSLCommerz, Manual Send Money, and Cash.
- Preserve Settings > SMS & WhatsApp dynamic notifications, Reseller Panel (/reseller), Public Quick-Pay (/pay), Customer Portal (/portal), Staff Field Tracking, and External Inventory Sales (for walk-in customers outside regular ISP clients).

## Safety note for implementation
These requirements do not authorize bypassing provider merchant verification, disabling existing safeguards, or modifying customer/router state without an audited, authenticated and verified settlement. Where a capability is absent, keep it disabled until it can be implemented safely.
