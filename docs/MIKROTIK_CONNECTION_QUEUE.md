# CGNAT-safe MikroTik offline queue and reconnect reconciliation
Status: **feature-branch implementation; NOT installed or production verified**.

The ERP stores the **desired** Internet ON/OFF state separately from `customers.status` and billing. Staff writes are permission-scoped and append a versioned audit record. The target connection state remains **Pending Sync** until an authorized router explicitly acknowledges that its current PPPoE secret state matches the latest version.

## API and security
- Staff GET/POST: `/api/customer-connection-control` (staff cookie, same-origin POST, `customers.view/update` plus `network.mikrotik.view/manage`, Branch/POP scope). Changes to desired ON/OFF do not alter invoices or the lifecycle flag.
- Router GET/POST: `/api/network-ingest/:routerId/connection-commands`. Uses the **existing** router-specific SHA-256 hashed telemetry bearer credential; inactive or unlinked telemetry routers cannot read a queue. No router API-SSL port, reverse tunnel or inbound access is required.
- The queue only emits commands for a **single, unambiguous** active MikroTik mapping, resolved from `packages.mikrotik_router_id` or `customer_network_devices.router_id`; contradictory mappings are rejected. PPPoE usernames must be nonempty and unique in customers. No credential or PPPoE password appears in the command response.
- Queued command versions use optimistic concurrency; a delayed ACK for an earlier ON/OFF state cannot mark a newer command synced. An unsuccessful ACK is retryable with a 60-second backoff. Missing ACK (router offline or lost response) leaves the instruction Pending.

## RouterOS installation gate
The file `scripts/mikrotik/jupiterbd-connection-control-routeros7-review.rsc` is a **review-only extension** to the *existing* 30-second sender script/scheduler. After staged tests, append it to the single installed script and use the same router ID / bearer token already in use. **Do not install a second scheduler, rotate tokens, replace the working telemetry sender, or deploy the review script automatically.** RouterOS 7.24+ uses HTTPS fetch and JSON deserialize; a RouterOS 6 adapter needs separate testing.

OFF disables the exact PPPoE secret and removes its active PPP session; ON enables the exact secret. Only exact-one-secret matching, observed disabled state and (for OFF) disappearance of the active session permit a successful acknowledgement. This deliberately changes only RouterOS PPP service state; connectivity verification through the client network is distinct from RouterOS command acknowledgment.

## Release checklist
1. Apply additive `2026-11-13_customer_connection_queue.sql` in an isolated D1 copy and confirm old rows/tables unchanged.
2. Exercise forbidden staff access, wrong router token, wrong Branch/POP, zero/ambiguous router map and duplicate PPPoE usernames.
3. Queue ON→OFF→ON while RouterOS is unreachable; verify final version wins and stale ACK gives 409.
4. On a **test** PPPoE account, reconnect and verify OFF disables and disconnects, ON re-enables, successful ACK = Synced; forced failure = Failed/Retry queued; confirm telemetry remains intact.
5. Validate build, migration, browser/UI, invoicing during OFF, Inactive billing exclusion, then review PR and only then schedule production changes.

This branch contains code only. It cannot automatically control an existing CGNAT router until the outbound RouterOS add-on is installed by a device administrator and actually executes.
