# JupiterBD ERP audit

## Navigation

[Menu, submenu and route inventory](erp-menu-inventory.md) lists the sidebar, header, eight Master Settings sections, vertical Network menu, platform Collector controls, declared page links, state-based tabs and route manifest. Published menus and installation entitlements can change the display for an individual staff account.

| Surface | Consolidation on this PR |
|---|---|
| Settings overview | Removed the second row of links to Payment Gateways, MFS SMS, My ISP & Roles and Payment Settlements. Each has one card in Master Settings. The Client List and Billing List layout links open their respective editors. |
| Header | Combined the two Support links into one ticket inbox with its count. The ticket and unpaid invoice links follow the available destination and staff access. |
| Network | The sidebar holds the vertical Network menu. The client list and its network mode share a Clients & ONU entry. OLT and switch inventory have one section. Router Topology has a dedicated view separate from discovery. |
| Clients and Billing | Group landing links have the names Client List and Billing List. Both use the existing lists. |
| Collector | The platform Super Admin group has Ubuntu Collector and Vendor MIB & device profiles. Tenant admins add devices using the profiles available to them. |

## Bugs, changes and checks

| Source | Observed problem | Change and verification |
|---|---|---|
| `app/routes/settings.master.tsx` | The overview repeated four destinations, and some links could lead staff to a denial. | Kept the eight section cards. Applied destination permissions to settings cards and both layout editors. |
| `app/root.tsx`, `app/components/PublishedUi.tsx` | Support was linked twice in the header. Generic group landing labels obscured the client and billing lists. | Kept one permission-aware support inbox and labeled each list landing link. Sidebar open/close and responsive checks passed. |
| `app/routes/api.global-search.ts`, `scripts/test-global-search.mjs` | Search could ignore central menu overrides, skip invoice results for a published Billing List, or return hardware outside a device-specific grant. | Reused the published staff navigation and applied hardware rights and Branch/POP scope before limiting matches. Tested separate installations, hidden fields and denied device access in SQLite fixtures. |
| `app/lib/customer-branch-scope.server.ts`, `scripts/test-daily-collection-branch-scope.py` | Staff assigned directly to a POP could miss its customers because the two branch fields are both null. | Match the exact POP on branchless routers. Exercised a different POP, an unassigned router and an empty grant, along with existing collection, dashboard and zone totals. |
| `migrations/0120a_legacy_agent_scope_baseline.sql`, `scripts/white-label-release-schema.py` | Clean installations lacked legacy agent enrollment, queue and scope definitions used by application queries. An unconditional schema replay would conflict with previously provisioned objects. | Added the missing baseline and schema comparison for existing installations. Tested a repeated apply, preservation of an existing full grant, and a read default on newly added access fields. |
| `migrations/0163_customer_connected_device_history.sql`, `scripts/test-legacy-erp-schema.py` | Customer device history was queried without a matching SQL migration or consistent change records. | Added the table and database triggers for additions, MAC changes, reassignments and removals. Tested old and new customer ownership and cascading deletion. |
| `scripts/migrate-customer-profile.mjs`, `scripts/migrate-customer-identifiers.mjs`, `scripts/migrate-customer-nid-encryption.mjs` | The migration scripts selected a fixed D1 database. | Require a valid database ID from the environment before contacting Cloudflare. |
| `scripts/tenant-installation-preflight.mjs` | The URL parser could leave an invalid internationalized hostname encoded and the preflight would accept it. | Validate decoding of the domain label. Installation preflight regressions passed. |
| `scripts/test-customer-nid-form-actions.mjs`, `scripts/test-client-roster-browser.cjs` | CRLF input broke a test import. The browser runner could not select the installed Chrome executable. | Corrected the fixture loader and added an optional browser executable setting. NID form tests and browser assertions passed. |
| `tools/oracle-receiver/app/backup.py`, `tools/oracle-receiver/test_receiver.py` | Committing the SQLite transaction left its connection open. The backup receiver integration fixture could leave files locked on Windows. | Close the connection after use. All six receiver integration cases passed. |
| `.github/workflows/fast-erp-checks.yml` | The legacy schema regression had no self-hosted CI step. | Added it to the existing Oracle fast-check workflow. |

## Verification

| Check | Observed result |
|---|---|
| Web ERP TypeScript and local release build | `npm run typecheck` and `npm run build` succeeded. |
| Navigation and imports | Inspected 277 manifest routes and 580 literal link, navigation and API references. The unmatched manifest paths were checked against Worker handling and static or mobile asset declarations. No unresolved relative source import was found in the scanned app, apps, workers and packages trees. |
| D1 SQL compatibility | Compiled 2,149 literal prepared statements using SQLite EXPLAIN against a combined 378-table schema fixture. The fixture includes 198 SQL migrations, the base schema, profile migration fields and control-plane definitions. All statements compiled. This checks identifiers and syntax. Dynamic SQL, binding values, installation drift and production availability require separate evidence. |
| Repository regression scripts | 150 of 157 passed. The seven host or dependency limitations are below. |
| Additional suites | All 19 root TypeScript assertions and all six Oracle receiver integration cases passed. Control-plane Worker, entitlement and registry tests also passed. |
| Browser and display | CRM, billing, monitoring and scheduler browser checks passed, including 85 client-roster assertions across English/Bangla and light/dark themes. Sidebar checks covered desktop, the 1100/1101-pixel breakpoint and a 390-pixel mobile viewport. The OLT/switch UI and client import samples were also exercised. |
| Billing, payments and devices | Used local tests for registration, settlement, renewal, wallet accounting, ONU mapping, router receipt/queue handling and backup. Live money movement, router commands and provider callbacks were outside the executed checks. |

### Regression scripts without a passing result on the audit host

| Script | What blocked verification |
|---|---|
| `test-cloud-ip-log-forwarder.py` | Requires POSIX ownership and private directory mode. |
| `test-oracle-log-readonly-adapter.py` | Requires Unix ownership and permissions on the private spool. |
| `test-oracle-host.py` | Requires Linux trust-store handling and the Python fcntl module. |
| `test-portable-runtime.mjs` | Requires a supported Linux x64 or ARM64 runtime. |
| `test-export-clean-source.mjs` | The Windows sandbox denied file symlink creation. |
| `test-r5-monitor-import.py` | Requires pexpect and an isolated RouterOS CHR/QEMU fixture. |
| `test-white-label-schema.py` | Python jsonschema and referencing were unavailable on this host. |

The audit used local builds and synthetic data. Production Worker #1316 and its D1 database received no changes in this audit. Cloudflare build and deployment actions were excluded. Runtime-configured portal destinations, role combinations, third-party availability and production 404/503 responses were not exhaustively exercised.
