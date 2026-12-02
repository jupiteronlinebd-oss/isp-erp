# On-demand customer router support

This module extends the existing Smart NOC workspace at `/support/noc?tab=routers`.
It preserves the current verified Remote IP link and uses the enrolled Collector
node's existing authenticated control channel and `collector_host_actions` queue.
It never reboots the upstream MikroTik router in place of a customer's CPE.

## User workflow

- Open Router continues to open only the current verified PPPoE address.
- Check connection checks the selected CPE's identity and available management
  parameters through the configured adapter.
- Restart supports one device, selected devices, a permitted Branch/POP, or all
  permitted devices across pages. A server-generated preview fixes the exact
  eligible device set before the staff member confirms the operation.
- Wi-Fi password changes are requested only when needed and only for a verified
  writable parameter mapping. Passwords are never included in page loaders,
  audit entries, status evidence, or durable Collector receipts.
- Staff can cancel pending work. An already dispatched operation cannot be
  undone by cancelling its remaining batch.
- Batch progress counts cover the full permitted selection, including devices
  beyond the current page. The separate command list contains recent detail.

List, settings, preview and command-history reads use ERP records. They do not
probe the router fleet. Only expressly queued jobs contact the management
service; read-only verification is bounded to the device involved in that job.

## First concrete adapter

The initial executor targets the GenieACS 1.2.16 HTTP API for TR-069-capable
TP-Link and Tenda devices. An accessible browser login page alone does not
establish a compatible automated management API. Other devices retain their
existing Open Router workflow until a tested adapter is available.

The ACS must already have authenticated, correctly enrolled devices. Each
inventory mapping identifies a specific ACS device and expected manufacturer,
serial and optional product class. A fresh connection check is required before
write controls become available. The executor checks identity again before each
write. Changing the mapping or connector invalidates previous verification.
The ACS NBI endpoint must require the configured credentials (for example through
an existing authenticated reverse proxy); the presence of a login in ERP does not
add authentication to an otherwise unprotected ACS installation.

For Wi-Fi, configure the actual supported TR-098 or TR-181 SSID/password paths
of the device. Do not guess a universal radio instance or enable controls merely
from a brand name. The executor validates the allowed parameter family and
reported write capability.

References:

- https://docs.genieacs.com/en/stable/api-reference.html
- https://www.tp-link.com/sg/support/faq/2932/
- https://www.tp-link.com/in/solution/tr-069/
- https://www.tendacn.com/
- https://github.com/genieacs/genieacs/blob/v1.2.16/lib/api-functions.ts
- https://github.com/genieacs/genieacs/blob/v1.2.16/lib/default-provisions.ts

## Installation and activation

If no ACS exists, use the dedicated
[`packages/genieacs-server`](../packages/genieacs-server/README.md) first-install
package. It provisions persistent, authenticated MongoDB, direct-TLS CWMP and a
loopback-only authenticated NBI proxy. It is a separate fixed service, not one
of the ephemeral Container Hub profiles. The updated node advertises the
`genieacs` lifecycle target only after that service is actually installed.

1. Apply the additive `2026-12-02-customer-router-support.sql` migration through
   the existing reviewed release process, after the Collector host and customer
   inventory foundation is available. The feature remains OFF by default.
2. Install the updated Collector node through the existing installation process.
   Its local policy must expressly authorize customer-router support and the
   exact ACS base URLs. Unconfigured nodes do not advertise this capability.
3. In Settings → Network & Connectors, choose the enrolled node and save the ACS
   endpoint and credentials. Credentials use the existing encryption key; page
   loaders expose only whether credentials are configured.
4. Enable the feature and configure bounded batch/concurrency and expiry values.
5. Bind a test customer CPE in Router Support. Run its explicit connection check,
   then verify restart and an optional Wi-Fi change on that authorized test device.
6. Expand to verified model/firmware profiles in batches. Ordinary support work
   then runs through the ERP; daily operations do not require SSH.

The following is the customer-router section to merge into the Collector's
existing local policy through its normal host configuration process. Replace
the example origin with the exact approved HTTPS ACS API origin configured in
ERP. Preserve all other host policy fields.

```json
{
  "customer_router_support": {
    "enabled": true,
    "acs_urls": ["https://acs.example.invalid"],
    "allow_loopback_http": false,
    "max_jobs_per_cycle": 8,
    "concurrency": 2,
    "request_timeout_seconds": 8,
    "task_timeout_ms": 4000,
    "reboot_verify_seconds": 20,
    "max_cycle_seconds": 30
  }
}
```

This is an example configuration, not an existing endpoint or a command to
contact that hostname. Saving an ERP connector alone does not change the local
host allowlist. An HTTP exception, if deliberately configured, is restricted to
a literal loopback address on that Collector.

The ERP defaults to two concurrent jobs per node, a dispatch group limit of 25,
a ten-minute execution lease and a one-hour authorization window for a batch.
The node's tighter limits still apply. The batch window is configurable from
five minutes to 24 hours; it starts when the operator confirms. Each execution
lease starts at claim and is bounded by the batch's remaining window. Expired
pending work requires a new preview instead of running later.

An operator's browser reaching a private IP is not proof that the Collector can
reach the same endpoint. Verify the actual execution path. Endpoint access must
use the configured, allowed origin and verified TLS; any local HTTP exception is
restricted to expressly approved loopback access. Redirects are not followed.

No live migration, node installation, device enrolment, router command or
production deployment is performed by the source-code tests in this change.

## Scope and delivery guarantees

- Installation tenant comes from the authenticated installation, never browser
  input. Explicit Branch/POP assignments continue to restrict administrators.
- Global settings require unrestricted administrative access. Operational
  controls require network management permission and the permitted customer scope.
- Preview targets are immutable snapshots, not a browser-supplied list of URLs.
  The server rechecks scope, device mapping, configuration revision, enabled
  state and expiration before authorizing execution.
- The CPE executor uses the existing node authentication and a leased,
  single-delivery Collector action. Lost or ambiguous write responses do not
  cause automatic replay of the mutation.
- Command acknowledgement and observed return after restart are different
  outcomes. A command is not reported as verified merely because it was queued.
- GenieACS HTTP 202 means queued for a later Inform. This adapter uses bounded
  immediate operations and attempts to cancel that pending ACS task; a
  cancellation race or uncertain execution remains visible as unconfirmed.
- Every ACS task also carries an expiry. Identity refresh uses the fixed
  `getParameterValues` task. Wi-Fi permission checks use only GenieACS's built-in
  `refresh` provision for the exact configured parameters' writable metadata;
  they do not fetch the existing password or accept user-supplied scripts.
  ACS expiry blocks later sessions; it cannot retract an RPC already in flight.
- Pending actions expire instead of issuing an unexpected late restart.

Ten thousand inventory records do not require ten thousand concurrent sessions.
The effective concurrency is bounded by both ERP settings and local host policy.
Busy queues can continue draining promptly, while idle nodes do no CPE polling.
The execution window and actual device response times determine how much of a
large batch completes; unexecuted/expired work must remain visible.

TR-069 itself can still send periodic Inform messages. Account for and stagger
that traffic when sizing the ACS; command concurrency does not eliminate it.
CPE-to-ACS enrollment is separate from authenticated ACS-to-CPE connection-request
reachability. Verify that path on the actual model before promising immediate
restart; the executor does not leave a deferred restart queued indefinitely.

## Verification

Run the focused synthetic checks from the repository root:

```sh
npm run test:customer-router-support
npm run test:customer-router-browser
```

The first command exercises SQLite authorization/queue behavior, the actual
Worker and Smart NOC access boundary, native executor protocol fixtures, and
existing Collector/support regressions. The browser suite
renders the actual React component in desktop/mobile and light/dark modes with
synthetic API responses and no external device traffic. Visual evidence is placed
under `artifacts/customer-router-support/`.

These checks do not prove real-device compatibility, live Oracle connectivity,
or a successful production release. Record those acceptance checks separately.
