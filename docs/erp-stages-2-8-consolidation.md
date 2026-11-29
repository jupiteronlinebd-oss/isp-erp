# Stages 2–8 consolidation — PR #911

Status: draft review only. Neither the successful version upload nor this consolidation authorizes a merge, production activation, live message delivery, log forwarding, or router changes.

| Stage | What this draft contains | What remains before release |
|---|---|---|
| 2 — Portability / CI | Cloudflare build `393badf5-a9b2-4ed0-b3f4-f5c68031ae14` succeeded at 13:16:31 UTC for `ce1432645436bb35ff62d5ed960d129089e19849` (version upload only). GitHub Ubuntu deployment is dispatch-only, explicitly confirmed, `main`-only, and separate from additive schema jobs. The source exporter pins the two existing WOFF2 files to reviewed hashes and requires the matching license notices. | A newer commit does not inherit that build. Actual MySQL/cPanel runtime, full clean-export staging and per-host release are not qualified. Cloudflare primary must be inactive and no release running before any emergency dispatch; GitHub concurrency alone does not lock Cloudflare. |
| 3 — RouterOS v7 | Offline, non-installable naming planner for exactly two frozen Agent/Hybrid script names; verified identity/inventory, pinned name and collision guards. v6, existing installers and frozen policy bytes unchanged. | Frozen examples are not executable-approved. Confirm endpoint contracts/authenticated tenant-device binding, compatibility, backups and restore/rollback on an isolated RouterOS v7 device. Obtain explicit approval before altering frozen bytes. No router script download or install is enabled by this change. |
| 4 — SMS | Audited installation-level switch, OFF when unset or unreadable; final check before provider I/O, pause without spending SMS queue retries, retain email behavior, existing preview UI and scoped actions. Disabled routes do not dispatch. | Full vetted BD/global adapters, credential migration, custom template persistence and standalone bulk/schedule authoring are not wired. The switch cannot recall requests already in flight. Turning it back ON can resume previously queued invoice SMS; review queue first. No live send was run. |
| 5 — Portable logs | Admin-only `/downloads/log-agent` ZIP wraps the existing receiver plus Windows, Ubuntu and Docker launch sources. Configurable local HDD path, disk reserve and authenticated readiness. Reviewed source export requires the route's five exact raw dependencies. | Windows/Docker runtime and service startup, production cutover, failover/replication, offline alerts, retention and BTRC compliance acceptance remain unverified or unimplemented. No collector was installed and no real logs were handled. |
| 6 — Staff / RBAC | Existing Staff Permissions matrix shows role grants and individual overrides, with protected built-ins, exact grant presets and atomic audited role edits. No parallel RBAC store. | Full combined typecheck/build and staging multi-role review remain. |
| 7 — Global layout | Responsive gutter, sticky common search header, known icon previews, four payment links, scoped parent breadcrumbs and published-menu visibility for network shortcuts. Existing Appearance pin placements kept. | Full combined visual regression and tenant staging remain; this does not prove that every legacy path is guarded. |
| 8 — Consolidation | This record plus the targeted checks in the native build script. | Record a build for the final exact SHA before treating the integration as release-verified. No extra build was dispatched. |

## Targeted checks

- Syntax and semantics of the manual-only workflow: `workflow_dispatch` only, main/confirmation/no-schema condition on build and deploy, schema job retained, serialization retained.
- Portable source export (reviewed bytes, licenses, receiver dependencies, rejection of alternate binaries/symlinks/secret patterns); frozen naming planner.
- SMS preview and SQLite switch tests; no real provider requests.
- ZIP auth/content/CRC checks, eight localhost receiver tests, Ubuntu launcher readiness. Windows/Docker source present, not runtime qualified.
- Four permission/audit transaction tests and isolated Chromium UI fixture.
- Parent navigation/published visibility, payment logo/security and route-error regression tests; isolated Chromium sticky header/gutter at 360, 800 and 1440 px.
- These targeted results are not a full repository TypeScript check, full combined Cloudflare build, production health test or BTRC certification.

## Release safeguards

Verify the exact current PR head before a build. Let the existing Cloudflare trigger run once if configured; do not manually queue a duplicate. Keep the PR draft. Preserve customer, billing and legacy log records. No router deployment, provider activation, data migration or main-branch update is part of this consolidation.
