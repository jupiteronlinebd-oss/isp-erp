# Phase 2 network/client workspace and API-only command verification

Verification date: 3 December 2026. The mobile Client List correction is live at
`c4a63a33497818f2e33f2f3ac05ba9eaf34177b8`, with the exact Oracle and production
receipts recorded below. The earlier candidate sections retain their historical
scope. The current API-only verification, live preview and Oracle VPN host
follow-up is based on that live commit and is not yet a production release.
No new lifetime freeze is established by this record.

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

## Historical candidate validation before the resume follow-up

This table records the earlier candidate and its fixtures. Later resume changes
are qualified separately below; these native and browser results do not certify
the expanded bootstrap, private gateway or live preview implementation.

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
corresponding direct/private failover integration. The resume branch adds signed
private API/API-SSL/HTTPS relays and scoped one-use tunnel bootstrap for an unseen
NAT-only router. Known hardware pins remain enforced; bootstrap never invents an
observed identity or RouterOS version. These new paths still require installed
host and native acceptance evidence. Authentication does not become source-IP based.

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

## Historical second candidate findings and bounded browser verification

The second published candidate, `3523f9dc6bc9d61380d0a6c003c0b68df6c5d9f4`,
failed the complete Oracle roster qualification on 3 December 2026 at
10:32:29 Asia/Dhaka (`04:32:29 UTC`). It was not activated in production.
That follow-up retained the release gate; the historical results below did not
claim a complete Oracle pass or production activation.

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

The [bounded browser receipt](phase2-browser-final-receipt.json) records
the baseline SHA, per-case results and source SHA-256 hashes captured by the
historical runs. Network and Client List Light/Dark static previews were
regenerated from the actual components at that stage; those inert previews are
separate from the browser interaction evidence. Complete Oracle qualification
and independent live-SHA verification were still outstanding at that point;
the later exact mobile-correction release is recorded separately below.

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

### Exact mobile correction Oracle release receipt

The existing fail-fast Oracle publisher qualified commit
`c4a63a33497818f2e33f2f3ac05ba9eaf34177b8` and activated it on 3 December 2026
at **12:09:44 Asia/Dhaka** (`06:09:44 UTC`). These results apply to that commit,
not to subsequent work on the resume branch.

| Recorded stage | Evidence |
| --- | --- |
| TypeScript | Started `05:36:02 UTC`; the fail-fast lane advanced to regression at `05:37:07 UTC`. |
| Focused Client List browser | 1536px Light passed at `05:52:51` (sequence 1633), 1536px Dark at `05:52:54` (1641), 390px Light at `05:52:56` (1649), 390px Dark at `05:52:58` (1657), all UTC. |
| Production build | Started `06:07:39 UTC` (1708); the lane advanced to smoke at `06:08:40 UTC`, which passed at `06:08:47 UTC` (1710). |
| Migrations and publish | Migrations passed `06:09:16 UTC` (1713); publish started `06:09:21 UTC` (1714); live passed `06:09:44 UTC` (1715). |
| Worker deployment | Version 1335, ID `512b82be-2395-497a-a857-9e91f2a6e337`; deployment `b866764b-d80e-4591-a9d5-dfb93dad764d`, 100% traffic. |
| Independent live check | `/api/dashboard` returned its expected unauthenticated 401 with the exact `c4a63a3…` source SHA at `12:33:20 UTC`. |

The receipt source is the installation's existing Oracle deployment event audit
for tenant `owner_standalone` and node
`d42a48ef-6ffc-4c56-8e74-14e8b1ef46bc`, plus the Cloudflare deployment readback
and unauthenticated production response header. The release and baseline guards
were not modified to obtain the pass. The full placeholder now has a full-width
mobile input; the original fit assertion remains intact.

## Resume follow-up: API-only presence and Client Edit

The Client Edit inventory guard and router-card presence now use the same
current, successful direct-connection evidence. Recent API, API-SSL and
HTTPS/REST tests, monitor polls and completed syncs can establish Online/Active
without an Agent heartbeat. The direct-evidence window is 120 seconds. The
existing 45-second Agent requirement for customer-edit verification and the
card's existing Agent display window are preserved.

Evidence is scoped to the current tenant, router and enabled mode, and must be
newer than the applicable connection settings. Request start time determines
ordering so an older request finishing late cannot override a newer failure.
A failure wins an equal-time tie. Millisecond SQL-formatted timestamps preserve
the frozen inventory reader's timestamp compatibility. Explicit OFF, expired
proof, foreign scope and changed credentials/configuration remain rejected.

The actual customer-edit route tests cover API-only, API-SSL-only and REST-only
success, stale or revoked proof, later failures, conflicting request completion
order and tenant/Branch/POP boundaries. Router-card/D1 cases cover the same
presence decisions, including 95-second REST evidence that the legacy mode
display otherwise labelled stale at 90 seconds. These are local handler tests;
they do not claim a post-release edit of a production JOS-R5 customer.

## Resume follow-up: explicit live interface preview and full Ping labels

The All Devices and MikroTik cards now share an optional **Live 1s preview**.
Opening it reads the selected router's interface names once; the operator must
choose one running interface and press Start. The viewer then requests the
existing allowlisted RouterOS `monitor-traffic ... once` measurement through an
enabled API, API-SSL or HTTPS/REST route. It samples one interface on one router
per browser page, sequentially, for at most 30 seconds and 30 requests. The target
interval is one second; connection latency can make the observed cadence slower.

Every plotted point is a validated, timestamped measurement. Real zero stays
zero, and missing or invalid responses do not become measurements. This short
history exists only in component memory. The normal persisted graph cadence,
Oracle collector batching and Agent programs remain unchanged; Agent-only and
SNMP-only devices do not acquire a fictitious direct sampling channel.

The existing workspace authorization runs on every request. Tenant/router and
Branch/POP authority, family/tab/mode visibility, monitoring/graph/pull settings,
maintenance and existing destination/hardware checks remain enforced. Each read
has an additional five-second ceiling and passes cancellation into the native
socket or REST fetch without extending a shorter configured transport timeout.
Starting another card, closing the view, hiding the page, changing scope,
permission revocation or unmounting cancels the preview. This is one viewer per
page, not a claim of a global cross-tab/server concurrency limit.

The Ping & packet loss mini-widget now wraps the complete configured target
name, including long hostnames, instead of clipping it to eight rems with an
ellipsis. Latency/loss values retain their compact non-wrapping presentation.
Actual-component Normal/Dark previews include a long synthetic hostname.

Local validation for this follow-up:

- `test-router-live-preview.cjs`: actual loader/reader, effective mode intersection,
  invalid and revoked scopes, real zero, no D1 writes, bounded sampling,
  no overlapping requests, immediate double-click protection, single active
  router, late-response disposal, hidden/OFF/unmount cleanup and fixed errors PASS.
- `test-phase2-network-ui.cjs`: existing assertions plus full Ping target text,
  wrapped label rules and updated actual-component previews PASS.
- `test-mikrotik-api-observations.cjs`: existing observation/failover regressions PASS.
- `test-router-live-preview-browser.cjs`: added to the canonical discovered test
  lane for 1536px/390px Normal/Dark layout and actual React interactions. This
  executor has no usable Chromium binary; that browser entrypoint is pending
  Oracle and is not reported passed from syntax checking or SSR.

This follow-up still needs integrated qualification and exact live evidence.
The separate production VPN provisioner and private management gateway gap above
is not solved by the live traffic preview or by isolated CHR VPN tests.

## Resume checkpoint: dedicated Oracle host and management relays

The resume source now includes the signed host controller, encrypted durable
state, tenant-specific native namespaces and four protocol adapters, bounded
private API/API-SSL and HTTPS/REST relays, explicit profile retirement, and a
separate dependency/installation plan. New NAT-only routers can obtain a scoped
one-use tunnel bootstrap without an invented hardware identity. Existing known
hardware pins remain mandatory when present. An unknown observed RouterOS version
stays unknown; an OpenVPN compatibility selection is an installation target.

The final local `npm run typecheck` and `npm run build` completed successfully on
3 December 2026 after the product changes. The canonical 67-boundary and additional
14-file guards passed again with their original hashes. Host regression results
are 29 controller, 11 WebSocket gateway, 12 REST relay, 35 native/installer and
16 dependency cases: 103 passing cases. The transport suites include actual local
TLS/WebSocket exchanges; native installation uses isolated fixtures. These are
not Oracle kernel, ARM64 daemon, public ingress or RouterOS handshake receipts.

Actual ERP handler/component tests cover API-only Client Edit and card presence,
native and REST error propagation, bridge signatures and scope, original customer
writers over private relays, bootstrap redemption, retirement reconciliation,
and the explicit live traffic preview. The new browser suite and expanded native
CHR onboarding cases have not run in this executor, which lacks usable Chromium
and QEMU binaries. Their release assertions remain intact and pending Oracle.

The owner confirmed `vpn.jupiterbd.net` and `130.210.35.101`. Cloudflare accepted
and read back the DNS-only A record with TTL 300. This establishes the DNS
configuration only; public propagation, OCI ingress, certificates, signing-key
enrollment, service installation and the four actual handshakes remain pending.
No package, existing Oracle service, firewall rule or production router was
changed by these local host tests. The protected publisher still owns release.

The [resume verification receipt](phase2-resume-verification.json) identifies
local source hashes and separates these checks from the live mobile correction.
The pinned owner-terminal review helper stages a verified source archive and
collects privileged inventory plus a dependency plan. Its report is required to
construct the actual installation configuration; it performs no installation.
The resume branch must not be presented as a completed production VPN release.

### First owner host review and diagnostic correction

The owner executed the pinned `02f42bb39029903102c25e4f86c21ec1b238de6b`
review. Root inventory succeeded and observed the selected hostname resolving
to `130.210.35.101`, IPv4 forwarding already enabled, and `/dev/net/tun` plus
`/dev/ppp` present. The existing IPv4 INPUT and FORWARD chains contain terminal
REJECT rules; FORWARD first traverses the Docker chains. A new standalone NAT
table cannot make those rejected flows reachable. The host's existing rules and
services were not changed by inventory.

Dependency planning refused with `unsafe_destination` before producing a plan.
That original fixed-code result does not identify the offending ancestor. The
old guard already permits a root-owned private review below sticky `/var/tmp`.
A modeled application-owned `/opt/jupiterbd` reproduces the refusal, but its
ownership on Oracle was not observed in this report. Dependencies now use the
separate `/opt/jupiter-router-tunnel-deps` root, preserve strict ownership checks,
and report bounded destination/ancestor metadata if another path is refused.

The inventory also exposed a portability defect in standard tool resolution:
resolving a multicall alias before execution loses names such as `modprobe` and
`iptables-save`. The correction validates the complete root-controlled alias
chain and retains the invocation name. It does not change the separate protected
file rules. The next owner run must establish the actual kernel and iptables
results; the earlier `unverified` values are not proof of missing support.

Both changes passed independent review and a fresh local rerun of 21 dependency
and 43 native/installer tests. The read-only inventory also records parsed
iptables backend versions, bounded IPv4 filter rule handles, and the state of
five fixed firewall-loader units. Application TypeScript, UI and frozen sources are
unchanged. The corrected dependency plan, explicit host/cloud ingress rules,
installation, certificate/key enrollment and native acceptance remain pending.

### Current preparation checkpoint after the exact package diagnostic

The `1996a1afb1b5e90fd908f4319f43142c7be4851c` owner review confirmed
iptables/ip6tables 1.8.10 with the `nf_tables` backend, active Docker and
netfilter-persistent loaders, the ordered terminal INPUT/FORWARD rejects,
enabled IPv4 forwarding and usable device nodes. Its retained review directory
is `/var/tmp/jupiter-vpn-review.0tnwhnvw`. Dependency planning stopped before
installation because it would change installed packages.

The subsequent owner diagnostic from
`d5e6f085c8819df63430f269f7295d97d7b39c4f` identified both changes:
`libssl3t64` and `openssl`, from installed `3.0.13-0ubuntu3.16` to candidate
`3.0.13-0ubuntu3.18`. The missing `libssl-dev` candidate requires the newer exact
runtime. There were no removals or extra reconfigurations. No packages or
services were changed by either review.

The current dependency planner stages one immutable, checksum-pinned official
ARM64 `libssl-dev 3.0.13-0ubuntu3.16` artifact and simulates that local file
against the unchanged installed runtime. All installed-package mutation guards
remain active. The [dependency record](../tools/router-tunnel-host/dependencies.md)
identifies the measured SHA, size and primary publication metadata and explicitly
distinguishes these from the unavailable historical signed package-index chain.
The real matching-only Oracle plan is still pending.

The same checkpoint adds exact-scope private L2TP credential enrollment, approved
listener/key metadata, explicit public CA enrollment for a clean-router one-line
bootstrap, and the independently owned host filter integration. The filter
requires a real isolated semantic probe; fixture tests do not authorize it to
ignore the host's existing terminal reject rules. The explicit legacy OpenVPN
branch supports either actual v6 or v7 with SHA1 HMAC while retaining strict TLS;
the modern SHA256 branch still requires v7.

`scripts/router-tunnel-owner-enrollment.sh` stages the reviewed host archive once
and gathers four results: a fresh missing-package plan, protected host identity
and public CSR, verified public ERP trust, and the explicit isolated firewall
probe. It never applies packages or starts VPN services. Independent stages
retain their evidence on failure. Complete existing identities may be reported
only when their saved public specification matches exactly; private keys are
never regenerated automatically or returned in the public summary.

Current local qualification has passed TypeScript, the production build, the
67-boundary and 14-file guards, actual API-only Client Edit and network component
tests, and the signed bridge suite. The focused host suites pass 33 controller,
11 WebSocket gateway, 12 REST, 62 native/installer, 34 dependency, 26 firewall
and 27 identity/trust cases. The updated receipt records source and log hashes.
The exact copied one-line fixture now begins with an empty user certificate
store; its actual RouterOS and browser execution still require Oracle. This
checkpoint does not change the live application or certify a native VPN server.
