# Expired access lifecycle

This is the optional profile-lifecycle continuation of the payment and expired
portal work in draft PR #1004. It continues the inspection at `6474a37c` and
integrates the later `b85d843c` reader-load and archived-device corrections.
It preserves the original payment-settlement candidates and uses the existing Router Agent sync engine.
It is a source and regression candidate, not a production activation receipt.

## What the candidate adds

| Component | Responsibility |
| --- | --- |
| `app/lib/expired-profile-lifecycle.server.ts` | Opt-in policy, guarded operational leases, canonical queue composition, profile choice and exact router receipt checks |
| `app/lib/turbo-boost.server.ts` | Existing effective-profile/ACK entry points give billing restriction and restoration priority over a temporary boost |
| `workers/app.ts` | Runs the lifecycle inside the existing five-minute scheduled action |
| `app/routes/settings.expired-access.tsx` | Saved-policy activation, separate network attestation, revision checks and per-router execution counts |
| `migrations/2026-12-08-expired-profile-lifecycle.sql` | Additive policy and nonfinancial lease history; no customer, invoice or payment rewrite |
| `tools/billing-landing/` | Optional bounded HTTP listener that sends one fixed HTTPS billing redirect |
| Existing collector host controls | Advertise an installed `billing-landing` service and authorize start, stop, restart and observed status through the existing workflow |

The candidate also fixes an existing scheduled Auto OFF metadata check. The
real connection-control audit trigger makes a successful single-row write
report more than one D1 metadata change. The queue now follows any positive
guarded write result. SQLite `changes()` predicates and the original manual
override/version guards are unchanged.

## Eligibility and service state

### Select the expired profile separately for each router

In **Settings → Expired PPPoE access**, choose a Router first. The profile
selector then contains only that router's synchronized PPPoE profiles with
named remote-address pools. Choose the exact expired profile and its associated
pool, then use **Save router policy**. Another router can use a different
profile/pool; saving either router preserves the other's selection.

Automatic application is a separate per-router switch. It uses the saved
profile/pool, not an unsaved selector value. Changing the saved selection clears
the network confirmation and requires fresh review before updating the enabled
automation policy. The actual settings regression saves two router policies,
rejects using router 1's profile on router 2, and verifies that disabling
router 2 preserves router 1's enabled control.

No policy row means automation OFF. Merely saving a profile or copying the
disabled NAT guide does not enable it. Activation requires installation-wide
payment settings access, MikroTik management permission, an active supported
Router Agent, the exact synchronized profile and named pool, the saved network
guide and an explicit administrator network attestation. That confirmation
is bound to the exact guide rendered in the form. Saving a different profile,
pool or network guide clears the checkbox; a stale tab cannot confirm an
unseen guide even if the automation revision itself has not changed.

A new restriction is eligible only when the customer is active, uses PPPoE,
has an unambiguous router and username, has actually expired after the configured
grace period and has an overdue invoice with a positive remaining balance.
VIP, valid grace and manual override exclusions remain effective. The current
automatic Internet ON intent must already have been acknowledged by the router;
staff-issued control intent and customers without that verified automatic ON
state are not silently converted. Those customers retain the existing control
and Auto OFF behavior.

This explicit eligibility prevents the profile job and the existing Auto OFF
job from issuing contradictory commands. It does not initialize an ON intent,
reenable a disabled customer or claim that an older imported customer already
has a verified Router Agent state. The ERP settings page states this limitation.

The profile path currently requires the existing Agent transport. Direct
API/API-SSL, Hybrid choices, RouterOS templates and monitoring remain selectable
and unchanged; this option does not promise profile enforcement through those
other transports. Optional RADIUS and Hotspot bindings still require their own
real adapters and acceptance.

## Expire, payment and restoration

1. An eligible expired account receives a nonfinancial operational lease and
   one deduplicated command through the canonical sync queue. Its configured
   customer package and normal profile are not overwritten.
2. The existing poll's effective-profile hook selects the exact restricted
   profile only after rechecking current tenant, identity, policy, network-guide
   revision, billing eligibility, profile/pool availability and Internet intent.
3. A lease becomes router-confirmed restricted only after the normal authenticated
   ACK path has completed the matching command and recorded the exact customer,
   router, username, profile and enabled state. Calling the new helper with an
   invented or stale result is insufficient.
4. A partial payment keeps the remaining balance and restriction. In the
   existing actual PayBill route regression, 400 BDT against 525 BDT leaves
   125 BDT due. A different authenticated 125 BDT receipt completes the bill;
   replaying a transaction adds neither money nor another renewal.
5. Full payment, valid grace, disabling automation or a relevant control/policy
   change requests restoration of the **current** legitimate normal profile.
   An intervening package/profile edit therefore does not restore a stale saved
   package. A current manual OFF stays OFF during any profile restoration.
6. Restoration remains pending until the exact normal-profile ACK is stored.
   Changing the PPPoE identity or router leaves a visible review record instead
   of applying an old lease to another connection.

The scheduler interval is five minutes. Actual completion additionally depends
on the next healthy Agent poll and authenticated receipt; it is not an instant
or unconditional service-recovery guarantee. Profile changes can reconnect the
existing PPPoE session through the current Agent behavior.

Work is bounded: up to 50 open leases are reconciled per tick, with paid,
grace, policy and control changes ahead of unchanged restricted accounts.
Those urgent cases share a rotating priority, so an offline paid backlog does
not permanently outrank grace or deactivation. New admissions scan 20 customers
per selected router and at most five routers per tick. The cursor moves past
ineligible accounts. At that initial admission budget, 7,190 expired accounts
on one router take approximately 360 ticks, or 30 hours, for one sweep.
That is a staged-rollout limit, not an acceptable claim of immediate ISP-wide
enforcement. Review real database metering and the required rollout budget
before enabling this option for the migrated population.

Billing restriction/restoration has priority over a temporary Turbo Boost.
An open billing lease prevents a new boost and pauses conflicting boost
restoration queueing. Existing boost authorization, rate, version, expiry and
identity checks remain intact. Billing leases are never stored as fake boosts
or as financial transactions.

## Audit, rollback and visible status

Each settings or lifecycle write rechecks its current database conditions at
the final mutation. Queue, lease and audit receipts are committed atomically.
An audit trigger that aborts **or silently ignores** the required audit cannot
leave a successful-looking control or lease behind. Immutable lease identity,
transition checks and retained history preserve the original target and receipt.

The settings page separates pending commands, router-confirmed restriction,
restoration and records needing review. It lists configured routers even if a
router or profile is no longer in the active selection list. An authorized
administrator can turn automation OFF in that state without falsely asserting
network readiness or waiting for the unavailable router to become healthy.
That switch requests restoration; it is not a physical acknowledgment.
An exact current staff command still uses the canonical control path when the
normal profile is missing, the historical identity needs review, the automatic
retry budget is exhausted or only the billing feature's Agent capability is
unavailable. Disabled transport and stale/mismatched intent remain blocked.
Passing that staff command does not invent a restoration receipt for the old
lease or increase the automatic retry budget.

Known profile absence blocks delivery. The unchanged poll also performs its
own later profile lookup. A deletion or physical router change after the helper's
last database check cannot be made atomic with external RouterOS execution.
Exact router receipts prevent that race from being reported as successful
restriction; pending/review status and real network acceptance remain necessary.

The network checkbox stores the administrator's attestation with
`physical_test_performed: false`. It is never recorded as an automated network
test. No saved checkbox, running systemd unit, compiled Worker or synthetic ACK
proves DNS, NAT or payment reachability from an expired subscriber.

## Optional HTTP landing listener

The listener is separate from the fixed-egress payment relay. Use the payment
relay only for provider operations whose approved merchant contract requires
an allowlisted source IP. Receiving a normal webhook or serving the HTTP landing
does not by itself impose that provider egress requirement.

See [listener installation and configuration](../tools/billing-landing/README.md).
The listener uses only the Python standard library and has no provider
credentials, payment endpoint, database access, upstream proxy or TLS
interception. GET/HEAD returns a fixed HTTPS `/internet-expired` destination.
It discards incoming path, query, Host, cookies, credentials and body; request
contents are not logged. Explicit bind address and source CIDRs, request limits,
absolute timeout and bounded concurrency restrict its local exposure.

The systemd unit starts disabled and uses a private configuration credential.
It is not installed or started by a build, migration or ERP settings save.
Once provisioned, the existing authorized host-control workflow can show its
observed state and start, stop or restart the exact allowlisted unit. Initial
installation and secure host configuration still need the existing deployment
process; this candidate does not advertise automatic host provisioning.

Only the reviewed ISP-owned HTTP probe should be redirected. The listener
does not capture HTTPS browsing. The restricted pool still needs an observed
network policy that permits DNS, the trusted ERP and approved payment
destinations while enforcing the intended restriction.

## Migration and production boundary

The migration creates only two operational tables and their constraints/indexes.
It does not populate production policy, migrate the old customer population,
rewrite historical invoices, invent missing transaction references or alter
the original 411-table source manifest. Both tables stay with the ERP's
operational control data in its existing `DB` binding. No binding switch or
ten-D1 relocation is needed for this additive feature.

The canonical Oracle release planner, preflight and trusted installer now
include only this exact additional migration, pinned to SHA-256
`6b7824f5bff5be6fc634d83da0fa4ddd435bcb968d84f0a4427d1bdf62ada9d5`.
They retain the nine prior entries, their hashes, the existing backup and
rehearsal process, and the rejection of unreviewed SQL. The planner requires
the canonical staff/customer/router/command primary keys and compares all
created object definitions. Post-migration preflight also verifies physical
lifecycle columns; a ledger row alone is insufficient. The source integration
does not install this revised root-owned bundle on a host or apply any SQL.

PR #1004's separate data-relocation hold remains effective, including the
recorded execution block on the original wallet/invoice triggers. This feature
neither retries those operations nor depends on applying them to create its
two nonfinancial tables through the properly reviewed existing release lane.
No Cloudflare build, Worker activation, remote D1 write, router installation,
merchant payment or service start is performed by the source/regression work.

### Read-only activation snapshot — 8 December 2026, 17:34 Asia/Dhaka

The live Worker was version 1352 with source `81b6fc7`, using the unchanged
ERP database binding. There were no saved router expired-profile policies,
no saved network guide and neither of the two lifecycle tables. The collector
reported a heartbeat at 17:34:05 and advertised its existing deployment and
service-control capabilities. That heartbeat establishes recent contact; it
is not a listener installation, migration or router-profile acceptance receipt.

Merchant inventory contained three draft bKash sandbox records, no verified
live merchant and no Nagad merchant. These observed conditions leave provider
activation dependent on the actual merchant setup. They do not require
inventing a router/profile choice or enabling automation merely to publish the
settings feature. The owner selects each router's exact profile/pool after
release; every new control remains OFF until explicitly configured and
accepted. This snapshot is dated evidence, not a permanent assertion about
the production installation.

Before application publication, complete the existing exact-commit QA,
trusted bundle installation, backup, schema and recovery gates. Publication
with automation OFF does not itself activate a merchant or restrict customers.
For feature activation, verify a selected Agent/profile/pool, provision
the optional listener if used, apply the approved network policy and observe a
single test subscriber through restriction, reachable billing/payment, partial
payment, full payment and router-confirmed restoration. Keep manual OFF and
cross-tenant rejection checks in that acceptance. Disabling the option must
also produce an observed restoration before any software rollback that removes
the lifecycle helper. Retain lease and audit history.

## Verification

Local combined-source qualification after integrating `b85d843c`:

| Check | Observed result |
| --- | --- |
| Lifecycle and existing boost suites | PASS; 33 lifecycle cases, maximum 6,082 SQL bytes and 66 bindings |
| Actual settings action/loader | PASS; session/scope, exact network snapshot, stale revision, audit ABORT/IGNORE rollback and recovery deactivation |
| Actual PayBill, partial accounting and verified renewal | PASS for bKash/Nagad, 400 + 125 BDT, other partial amounts, replay and manual/stale-version exclusions |
| Auto OFF with real audit trigger and canonical queue | PASS; direct change 1 / metadata changes 2 still produces exactly one command |
| Landing, collector node and runner | PASS; 13 + 13 + 18 Python tests, plus actual ERP host-control regression |
| Both integrity guards and protected Agent suites | PASS; unchanged original 67 descriptors and prior 13 approval records, unchanged 338 + 30 assertions |
| Current payment SQL/source capture | PASS; original 131 groups / 1,406 statement instances retained |
| Whole-ERP typecheck and build | PASS |
| Built Worker navigation and PayBill ingress | PASS; source maps match all eight inspected current modules |
| Actual-route browser preview | Bundle/syntax PASS locally; browser execution requires the provisioned Oracle CI runtime |

Local Chromium's executable was absent. One isolated official browser download
attempt returned HTTP 403; no browser PASS or screenshot is claimed locally.
The existing CI lane runs the exact browser script and records its separate
published-commit status. New-head CI and live acceptance are not inferred from
these local results.

Focused regressions execute the actual settings action/loader, the canonical
queue and operational SQL in isolated SQLite; the payment suites execute the
actual settlement and PayBill routes. They use synthetic accounts and receipts,
not production credentials or a real payment. The host suite uses local sockets
and mocked systemd controls. None of these is a live router acceptance receipt.

```sh
node scripts/test-expired-profile-lifecycle.mjs
node scripts/test-turbo-boost.mjs
node scripts/test-expired-portal.cjs
node --experimental-vm-modules scripts/test-customer-billing-settings.mjs
node scripts/test-paybill-payment-accounting.mjs
python3 -B scripts/test-billing-landing.py
python3 -B scripts/test-collector-node.py
python3 -B scripts/test-collector-runner.py
node scripts/test-collector-host-control.cjs
node scripts/test-mikrotik-pppoe-freeze.mjs
node scripts/test-phase1-api-baseline.mjs
npm run typecheck
npm run build
node scripts/test-worker-navigation.mjs
node scripts/test-paybill-worker-ingress.mjs
BROWSER_BIN=/path/to/chromium node scripts/test-expired-access-browser.mjs
```

The actual-route browser script uses the existing ERP shell and tests desktop
and phone widths in both themes, ON/OFF/missing-schema/permission states,
saved-policy identity, revision resets and recovery controls. It captures form
submissions locally and forbids external or mutating HTTP requests. The normal
Oracle browser lane stores its screenshots and verification JSON under the
existing `artifacts/client-roster` evidence tree. A local missing Chromium
binary is a blocked browser check, never a PASS.

The owner's separate limited approval covers the two frozen test dependency
loaders and their exact candidate/guard record. The original manifest, earlier
payment approvals and test assertions remain unchanged. See
[the scoped loader review](protected-test-loader-review.md) for that evidence.
