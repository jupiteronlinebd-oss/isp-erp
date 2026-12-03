# Phase 2 network/client workspace and API-only command verification

Verification date: 3 December 2026. This is the pre-publication candidate record,
based on live Phase 1 commit `a0e8567dbe4a2eb46c84a31a77d9e9d6ddd7ca93`.
Publication, complete Oracle QA and live activation need their own exact-SHA
receipts. This document does not claim those future results or establish a new
lifetime freeze.

## Preserved baseline

The canonical 67-boundary integrity guard and the complementary 14-file baseline
guard pass without manifest/hash changes. Agent 1.24 programs and installer,
collector batching, shared connection controls/timers, payment flows and the
existing Oracle publisher retain their protected sources. No database migration,
production credential rotation or live router mutation is included.

## Implemented behavior

| Area | Candidate behavior |
| --- | --- |
| Connection modes | All six absent preferences start enabled/selectable. Explicit saved OFF choices remain OFF. A fully blank mode can be saved without credentials; partially configured endpoints still validate. Existing encrypted secrets, TLS verification and destination-bound credential checks remain enforced. |
| All Devices / MikroTik | Horizontal responsive router rows, actual metrics/ping evidence and traffic history, a local one-second observation-age clock, and visible Test Connection / Sync feedback. Missing measurements stay unknown. A local ticking display does not create one-second telemetry samples or database writes. |
| Ping | An inventory-router selector scopes live evidence, packet-loss records, summary and hourly history. Telemetry IDs remain separate from inventory IDs. Tenant/Branch/POP scope and collection OFF apply server-side. Indexed latest-target lookups are tested against 40,000 retained samples. |
| Navigation | Top category controls remain; the inner panel contains operational tools. Monitoring and the new FTTH GIS page separate operational health from map/diagram/topology views. Existing bookmark identities, RBAC, charts, CSV and online-client tables remain supported. |
| Client List | Six summary filters, combined directory/network filters, dense grouped rows and existing column/action engines. The secret eye uses the existing audited reveal endpoint only after an explicit click and clears volatile data on focus/visibility/permission changes. The existing live green uptime, red downtime and Never badge code remains unchanged. |
| VPN/Tunnel | Tenant-scoped configurable pool, atomic address reservations, four protocol forms, encrypted credentials, capability-gated server preparation/status and a scoped one-time import generator. Production activation is subject to the concrete missing backend capability below. |

## API-only control investigation and fixes

Read-only production inspection found JOS-R5 inventory ID 2 with a saved policy
selecting only `api`, ERP-to-router writes enabled, and a separately configured
managed API endpoint. Its legacy inventory label was `api_ssl`; the native
adapter correctly selects the managed API endpoint rather than that legacy
label or Agent sentinel host. Test Connection had verified authenticated API
reads. The failed control audit at `2026-12-03 03:26:30 UTC` retained only the
generic unconfirmed-route message. Later successful baseline control receipts
predate this candidate. Consequently, the original incident's specific native
error cannot be recovered or attributed to an Agent prerequisite from that audit.

The candidate closes two verified API-only edge cases: a legacy `router_agent`
inventory label no longer applies Agent-specific customer/package mapping rules
to an actual native API dispatch, and maintenance cannot enqueue a disabled
Agent route. Maintenance still pauses direct writes. Actual Agent delivery still
requires its canonical mapping and authority checks.

Native traps now carry fixed, sanitized operation/reason/category diagnostics;
REST errors retain HTTP status and a sanitized reason. Permission denial reaches
the existing UI error surface with write-permission guidance. Raw router error
text, credentials and responses are not exposed. Unconfirmed outcomes retain
the existing version/mapping fence, audit and prohibition on automatic mutation
replay through another transport.

Disable sets the secret to disabled, verifies the current session identity before
removal, and confirms zero remaining sessions plus secret-state readback before
reporting success. Enable verifies the enabled secret state. Bounded teardown
retries are reads only. No production customer was selected for a disruptive
test; native verification used disposable CHRs and an actual isolated PPPoE peer.

## Local validation

| Lane | Result |
| --- | --- |
| Integrated TypeScript / production build | `npm run typecheck` PASS; `npm run build` PASS. |
| Integrity | All 67 canonical boundaries and 14 additional baseline files PASS. |
| Broad regression sweep | 191 of 198 entrypoints initially passed. The one obsolete navigation assertion was corrected for the requested GIS split and passed on rerun; six environment-dependent cases remain for Oracle. |
| Final focused regression set | 12 entrypoints PASS: actual staff control, native protocol/dispatch, direct operations, actual form-to-D1 router records, tunnel handlers, network queries, route boundaries, staff data scope, secret lifecycle, local clock and both integrity guards. Additional Client List SSR/presence/layout, network SSR and System API checks passed. |
| Post-build | Worker navigation and client registration PASS. Portable runtime is locally blocked by `uv_interface_addresses` EPERM; client-import browser execution is locally blocked by its runtime/browser pipe reset. |
| Native API | Actual RouterOS 7.24.5 API/API-SSL/HTTPS REST with Agent OFF: secret disable, real active-session removal/zero-session readback, enable, signed exact-session Kick, identity/TLS/tenant checks and read-only permission denial PASS. |
| Native tunnel | Exact generated imports and actual private traffic over WireGuard, L2TP/IPsec, SSTP and OpenVPN PASS on two disposable RouterOS 7.24.5 CHRs. Reimport, foreign-hardware denial and existing script/scheduler preservation PASS. |
| Visual review | Actual-component synthetic Light/Dark network and Client List previews, network mobile preview and tunnel Dark preview were rendered and reviewed before publication. These inert renders are not browser interaction tests. |

The six broad local environment blocks are the five existing Chromium suites
(`test-billing-run-browser.cjs`, `test-client-roster-browser.cjs`,
`test-collector-workspace-browser.mjs`, `test-olt-switch-browser.cjs`,
`test-settings-navigation-browser.cjs`) and the GPG-agent-dependent encrypted
restore case in `test-oracle-release-migrations.py`. The two new focused browser
suites also require Oracle's actual Chromium binary. None is marked passed or
removed from the release gate because of the local limitation.

The [API receipt](phase2-api-native-receipt.json) and
[tunnel receipt](phase2-tunnel-native-receipt.json) are local fixture summaries,
not signed production attestations. Both record zero production router calls.
The API receipt explicitly does not certify Cloudflare's production socket
runtime. RouterOS v6 was not available for native tunnel verification.

## Production VPN capability gap

The currently registered Oracle backend advertises collector/CHR service jobs,
not a VPN server provisioner or private management gateway. The optional
`ROUTER_TUNNEL_PROVISIONER` binding is absent. Configuration and address
reservation can be saved, while activation and one-line import issuance remain
explicitly unavailable until a real matching server receipt exists.

A tunnel address alone does not route Cloudflare Workers to RFC1918 endpoints.
The installed gateway still needs actual API/API-SSL/HTTPS/SNMP paths and the
corresponding direct/private failover integration. A NAT-only router without a
confirmed hardware identity also needs its approved enrollment path before a
tunnel ticket can be issued. Authentication does not become source-IP based.

The [provisioner contract and activation plan](phase2-router-tunnel-contract.md)
describe the required authenticated, tenant-isolated, narrowly privileged host
component. No unrelated root collector job or arbitrary shell command is used
as a substitute. This part of the owner's full Phase 2 goal remains incomplete
until that infrastructure is installed and verified.

## Release gate

Cloudflare-managed Build triggers remain excluded from main. The existing
approved Oracle lane must run all canonical pre/post tests, both new browser
suites, native RouterOS and collector checks, build, preflight and the existing
migration/recovery gates before its sole production publisher activates this
candidate. The final report must identify the exact live SHA independently of
the candidate commit and must retain the VPN limitation above.


## Oracle first-attempt findings and verified follow-up

Published candidate `c048c6af43b4c268a75cd62c3acc4a13fc696109` passed Oracle
TypeScript and the frozen connection-status browser checks. The full roster
browser suite failed, so qualification stopped at `2026-12-03 04:14:15 UTC`;
that candidate was not activated in production.

The follow-up preserves every frozen assertion. It corrects the obsolete
2-column/default-OFF expectations for the requested full-width/all-open UI,
checks both intentional Client List remote-IP fields separately, and restores
44px touch targets. A real browser reproduced a separate 101px Client List row
height failure. Changing only its new desktop cell padding from 7px to 4px
restored 94-95px rows. The unchanged first-case and frozen control assertions
then passed at 1536px and 1440px in both themes.

The tunnel follow-up also enforces global/role Edit and Installer OFF in both
UI and handlers, binds tickets to their issuer, and rechecks account and router
permissions at redemption. Nine actual browser lifecycle cases passed for
setup, hidden controls, missing capabilities, policy revocation, stale ticket
discard, double clicks and HTTP 403 erasure. See the
[bounded browser receipt](phase2-browser-followup-receipt.json) for its scope and
source hashes. These synthetic browser checks and the passing follow-up local
TypeScript/build checks do not substitute for the next full Oracle run.

## Second candidate findings and final bounded browser verification

The second published candidate, `3523f9dc6bc9d61380d0a6c003c0b68df6c5d9f4`,
failed the complete Oracle roster qualification on 3 December 2026 at
10:32:29 Asia/Dhaka (`04:32:29 UTC`). It was not activated in production.
The current follow-up retains the release gate; the results below do not claim
a complete Oracle pass or production activation.

An actual 390px browser run reproduced the remaining Network failure:
the card grid had a 358px client width and a 364px scroll width. An empty
telemetry panel activated a more specific `:has(...)` selector, which overrode
the 550px container rule and left 190px + 133px columns. The four KPI blocks
then overflowed the narrow metrics column. Adding that same empty-telemetry
selector to the narrow rule restores one column. The overflow assertion stays
unchanged; no clipping or reduced font/control sizes conceal the problem.

The focused Client List browser also reproduced a native focus transition:
clicking the secret eye focused the button, then assigning native `disabled`
during the request caused `blur`/`focusout`. The existing conceal handler
correctly cleared the reveal, so the requested secret could never remain visible.
The button now retains focus with `aria-disabled` and `aria-busy`; the existing
busy/pending guards still prevent repeated activation. A real focus change
continues to conceal the secret, and the existing visibility, permission,
timeout, unmount and late-response cleanup remains in place.

| Actual browser lane | Result |
| --- | --- |
| Native Network reference section | Six PASS: 1536px, 390px and 980px, each in Light and Dark; 33.266 seconds total. |
| Network preserved assertions | Grid fit, 44px mobile/touch actions, six default-open modes, Cancel draft reset, saved custom port, advanced modal bounds/typography, legacy HTTPS bookmark, frozen controls/status badges, RTL/reduced motion, column visibility and scoped diagnostics all PASS. |
| Complete focused Client List | Four PASS: 1536px and 390px in Light and Dark, including retained secret-button focus, explicit reveal, real-blur erasure, no local-storage secret, ticking uptime, responsive filters/search and timer fit. |
| Calls and runtime errors | Zero production ERP requests, zero production router calls, zero executed non-fixture requests, and zero page errors in all ten cases. Repository fonts are supplied locally; non-fixture requests are blocked. |
| Integrated local validation | TypeScript and production build PASS for the follow-up. The 67-boundary and 14-file baseline guards retain their accepted hashes. |

The [final bounded browser receipt](phase2-browser-final-receipt.json) records
the baseline SHA, per-case results and current source SHA-256 hashes. Both
Network and Client List Light/Dark static previews were regenerated from the
current actual components; those inert previews are separate from the browser
interaction evidence. The mandatory complete Oracle release qualification and
independent live-SHA verification remain outstanding for the follow-up.

## Focused Client List Oracle diagnostics

Candidate `0dbac5d37746649faaffe2d06975799e8dadcfea` passed the full roster
browser and collector browser suites in Oracle. Its fail-fast regression lane
then stopped at `scripts/test-phase2-client-workspace-browser.cjs` at
`2026-12-03 04:56:35 UTC`, without production activation. The receipt did not
include the failing assertion. The preceding native API and tunnel entrypoints
had completed successfully before this later test was reached.

All four focused cases also passed a closer isolated browser reproduction that
loads the actual `index.html`, raw `app.js` and separately served font assets.
This uses an intercepted synthetic HTTPS origin; it does not reproduce Oracle's
Node HTTP listener, installed browser/system fonts or screenshot file writes.
No specific Oracle root cause is claimed from that pass.

The test-only follow-up retains all assertions and the existing launch options.
It waits for font readiness and two animation frames before measuring geometry,
and records bounded viewport/theme/checkpoint metadata through the already
installed Oracle event helper. Geometry failures include only validated numeric
dimensions. Arbitrary error text, page contents, credentials and request data
are excluded from these ERP receipts. The local fixture report also records its
current checkpoint. Production application sources, protected guards and the
publisher are unchanged by this diagnostic follow-up; complete Oracle
qualification and independent live verification are still required.

## Confirmed mobile search correction

The diagnostic candidate `bf9e5343109285afa725916c48e2de8eab3b5d09` identified
the exact Oracle failure at `2026-12-03 05:28:15 UTC`: the 390px Light-mode
search field had 214px of usable width, while its placeholder required 229.25px.
Both desktop themes had completed successfully; mobile initial rendering,
secret reveal/erasure and ticking uptime also passed before the search-width
assertion. This was an actual responsive layout issue under Oracle's font
metrics. The unchanged fit assertion correctly prevented activation.

Two narrowly scoped mobile CSS rules now place the search input and its fully
labelled button on separate full-width rows, each 44px high with a 6px gap.
The shared search component, placeholder text, font sizes, desktop layout,
frozen controls and all browser criteria remain unchanged. The updated actual
390px Dark preview was rendered and reviewed before publication.

The complete parser-loaded browser cases pass at 1536px and 390px in both
themes. Mobile usable input width is now 316px, leaving 86.75px against Oracle's
observed requirement. A temporary 14px monospace fallback stress measurement
requires 269.72px and also fits. Desktop usable width remains 492px. Both
mobile controls retain the existing form association. All secret lifecycle,
timer, filter and network assertions pass, with no page errors, failed requests
or non-fixture traffic. The follow-up is recorded in
[the browser receipt](phase2-browser-final-receipt.json).

Local integrated typecheck/build and the 67-boundary/14-file guards pass.
The next exact-SHA Oracle qualification and live activation remain required.
