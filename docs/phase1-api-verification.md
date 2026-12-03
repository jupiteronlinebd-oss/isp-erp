# Phase 1 API verification

**Verification snapshot: 3 December 2026. Status: local candidate verified in the lanes below; full Oracle QA, publication and production acceptance are pending.** This document does not identify a newly deployed commit or accept/freeze a future release.

## Scope and preserved baseline

The owner-confirmed live baseline is `2044cc42f499555cc7bee646e24a92b6d878ce38`. Acceptance-only commit `26ba85fa72055532b1c70a3ddd8dc825e034d89c` records that baseline before the API implementation commit. The acceptance record was prepared locally before implementation began. The existing [freeze manifest](mikrotik-pppoe-installer-freeze.json) retains its 67 protected source boundaries; the complementary baseline check retains 14 additional timer, payment and release files. Neither check was weakened or its accepted hashes refreshed for Phase 1.

Frozen RouterOS Agent 1.24/installer protocols, existing collector batching, the shared live connection timers and Payment Gateway code remain protected. Phase 1 adds API operation/configuration wiring in the existing interface. It does not implement the Phase 2 wide-row layout, Ping Router Selector redesign, menu deduplication or Client List redesign.

| Area | Implemented behavior |
| --- | --- |
| Router transports | Explicit native API, native API-SSL and HTTPS/REST use the selected per-router endpoint, configured port and saved mode priority. API-SSL/HTTPS retain certificate verification. Plain API is used only when explicitly enabled; a TLS failure does not silently change the selected protocol. |
| Operations | Actual authenticated Test Connection; PPPoE enable/disable with readback; signed exact-session Kick; profile/interface/queue discovery; bounded ping and interface traffic reads; API observation/uptime fallback when the preferred Agent is unavailable. Unavailable traffic remains unavailable instead of becoming an invented zero. |
| Secret provisioning | Selected direct sync and customer onboarding use the canonical dispatcher. Missing secrets require encrypted saved credentials and a router-confirmed selected/default profile. Existing secret passwords and profiles are preserved. Scheduled automatic OFF retains its existing billing eligibility safeguards. |
| System API | Tenant-, router- and action-scoped revocable keys, request validation and idempotent event receipts. `set_service` uses the saved API/REST/Agent dispatch order. **`set_profile` and `sync_customer` still require an enabled, enrolled Router Agent** and acknowledge queuing, not verified router completion. |

## Authentication, optional IP binding and dispatch safety

Router credentials remain AES-256-GCM encrypted. New managed endpoint envelopes bind their encryption context to the tenant, router/creation identity and transport; existing encrypted envelopes remain compatible. Ownership is resolved before credential use, with foreign managed-router, Branch/POP, current permission and mapping checks. Credentials are managed through the existing ERP forms and are not returned in operation proofs or audit details.

**Destination IP binding is optional and off/open by default.** An absent or disabled binding adds no source-IP, public/private-address or DDNS restriction; authenticated tenant/router credentials are still required. When explicitly enabled, the saved literal destination must match the operator's IPv4/IPv6 address or CIDR allowlist. An unresolved hostname is rejected with configuration guidance rather than an assumed DNS answer. This setting does not bind authentication to a Cloudflare edge/source IP or make an unreachable private address reachable.

Existing confirmed hardware bindings reject observed mismatches. Unbound routers do not require manual serial enrollment before ordinary authenticated operations; Test Connection reports unavailable optional hardware metadata honestly. Saved priority controls safe failover before any possible mutation. An uncertain write is not sent again on another route. Kick proofs bind the exact actor, customer, router, session and connection version; one DELETE may be followed by bounded read-only teardown confirmation. Customer leases cover the attempted route budgets. Rejected/unconfirmed staff intents are cancelled with a version/username CAS and audit so frozen legacy delivery cannot implicitly replay them; legitimate queued Agent work is retained.

## Verification evidence

| Lane | Local result and limit |
| --- | --- |
| Integrated build | `npm run typecheck` **PASS**; `npm run build` **PASS**. |
| Baseline integrity | Canonical 67-boundary guard and additional 14-file baseline guard **PASS**. |
| Broad regression run | **188/194 entrypoints passed.** Six did not pass in this managed host: five browser-host failures and one GPG-agent/socket-dependent encrypted restore rehearsal. They remain outstanding; they are not converted to passes. |
| Focused API regressions | **PASS** for native protocol/credentials, optional IP binding, direct operations, actual staff handler, API observations/profiles/interfaces/monitoring, workspace discovery/cascade and System API. Coverage includes tenant/configuration races, 5,000+ rows, exact-session replay denial, ambiguous writes, asynchronous teardown and immutable legacy Agent delivery. |
| Optional IP/Oracle host checks | **PASS** for 42 Python/TypeScript binding decisions and 32 Oracle host configuration checks. |
| UI and post-build checks | UI runtime, worker navigation and client registration **PASS**. Portable runtime post-build check is host-blocked by `os.networkInterfaces()` / `uv_interface_addresses` **EPERM**; its source/test remains unchanged. Browser post-build coverage requires the Oracle browser lane. |
| Genuine RouterOS | **PASS** against two disposable RouterOS **7.24.5** QEMU TCG CHRs: API/API-SSL/HTTPS authentication, CRUD/readback, real PPPoE uptime and signed Kick/removal, TLS rejection, identity separation, bounded native ping and finite traffic samples. |

The five browser failures were `test-billing-run-browser.cjs`, `test-client-roster-browser.cjs`, `test-collector-workspace-browser.mjs`, `test-olt-switch-browser.cjs` and `test-settings-navigation-browser.cjs`: missing Chromium/Playwright setup or a browser-process pipe reset. `test-oracle-release-migrations.py` could not complete its encrypted restore case because GPG-agent startup failed. The broad run's runner logs and count are in `/tmp/jos-phase1-regressions/results.json`; those temporary logs are not a release receipt.

The copied [native CHR receipt](phase1-api-native-receipt.json) records completion at `2026-12-03T02:22:49Z`. It is a local test summary, not a signed release attestation: management used loopback endpoints and an isolated PPPoE link, **production router calls were zero**, and `production_cloudflare_socket_runtime` is explicitly `false`. Genuine RouterOS execution does not itself establish deployment or Cloudflare production-runtime acceptance.

## Outstanding release gates

Full Oracle QA must complete, including the blocked browser and encrypted restore lanes and preserved collector checks. The candidate must then be published through the existing release process and verified at the production endpoint with its exact deployed commit SHA and read-only router checks. Neither publication nor production acceptance is claimed by this snapshot. Phase 2 remains outside this batch.
