# Huawei switch ICMP reachability — implementation and safety contract (Issue #339)

## Ground truth
- JOS-R5 (CCR2116 RouterOS 7.24.5) can reach Huawei CE6855 at **192.168.140.6**: 5/5 received, 0% loss, average 0.862 ms (manual test).
- Public 103.137.40.65 UDP/667 is NAT for SNMP UDP/161, **not** the ICMP polling destination.
- ICMP success proves reachability only, **not** Huawei SNMP uptime, port state, interface RX/TX, or continued availability.
- The current Switch Management UI shows **Not configured**; do not substitute a static ONLINE badge.

## Existing source review
- `workers/app.ts`: authenticated `/api/network-ingest/{routerId}` accepts `ping_sample`; custom targets use `network_custom_ping_samples` and have unique event IDs.
- `docs/MIKROTIK_CUSTOM_PING_INTEGRATION.md`: RouterOS custom target auto-sync is explicitly blocked pending RouterOS syntax, timezone, rotation, and real end-to-end tests.
- `scripts/mikrotik/jupiterbd-unified-telemetry-routeros7-review.rsc`: **REVIEW ONLY**, not installed; do not replace working router script.
- `app/routes/module-placeholder.tsx`: inventory has RBAC/branch-scoped device listing, but no telemetry mapping.
- `migrations/0038_branch_network_device_inventory.sql`: `network_devices` has branch/POP and management host; inventory management host currently points to the public SNMP endpoint and should not be overwritten silently.

## Minimum safe implementation
1. Add an explicit **per-device ICMP target address** (`192.168.140.6`) and **source telemetry router ID** mapping; retain public SNMP management host/port independently. Use additive D1 migration, no old-data rewrites.
2. On authenticated, branch-scoped Switch Management view, show `Not configured` until the mapping and real samples exist. Select only samples from mapped router/target; never infer device status from unrelated ping records.
3. Persist latest samples and history with unique event IDs, timestamps, packet loss and latency. Use a freshness window: fresh success = Reachable, fresh confirmed failed ping = Unreachable, missing/old = Stale or Awaiting data. Distinguish received-at from source timestamp.
4. Use existing HTTPS ingest authentication and permission/branch/POP checks; reject target spoofing, duplicates and invalid timestamps; enforce bounded request rate.
5. Validate RouterOS 7.24.5 sender on the real router **before** altering the single 30-second scheduler. Preserve all existing fixed ping, heartbeat, aggregate traffic, gateway and token behavior. No new VPS/VM/collector.
6. Run migration/permission/unit/build tests, then verify real live ping and stale/offline transitions in ERP before declaring deployed.

## Non-goals
- SNMP v2c polling, Huawei interface counters, and uptime (not available from ICMP).
- Running an untested router script or introducing a second scheduler.
- Altering customer, billing, or historical network data.

## Release gate
**Do not merge/deploy solely because a manual ICMP ping succeeded.** Require passing CI, D1 migration safety, successful real signed HTTPS ping sample, and Switch Management visual confirmation.
