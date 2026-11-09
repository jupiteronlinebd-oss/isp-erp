# JupiterBD Client Usage Accounting & BTRC Network Metadata

## Scope

This module adds a separate, append-oriented accounting data path. It does not replace or modify the existing heartbeat, ping, gateway, router snapshot, or aggregate traffic-sample pipeline. Customer Code remains a distinct ERP identifier; PPPoE Username is the RouterOS session identity. Incoming records are linked to a customer only by an exact PPPoE Username match (case-sensitive; surrounding input whitespace is trimmed), with the Customer Code copied as a historical snapshot.

## Data layers

1. **PPPoE session accounting** — router, username, session ID, caller ID, local/remote IP, start/end/last-seen times, duration, upload/download counters and termination cause.
2. **Usage samples** — cumulative RouterOS counters plus calculated deltas, timestamped per session. These are the source for second/minute/hour/day/month/year reports; report resolution is limited by the configured sampling interval. Average and peak upload/download rates are derived from byte deltas divided by the configured sample interval, not from packet-level one-second measurements.
3. **Flow metadata** — source/destination IP and port, protocol, bytes, packets, first/last seen, session/customer association and translated source tuple when available.
4. **NAT mapping metadata** — private/public IP and port tuples, protocol, destination tuple and mapping start/end timestamps. This is essential for correlating a public IP + source port + protocol + exact time to a subscriber behind CGNAT.\n5. **DNS domain activity metadata** — subscriber/client IP, resolver IP, queried domain, DNS query type, response code, resolved IPs, transport and exact query timestamp. This is a separately gated source (`dns_activity_batch`) and is disabled by default.

## Important implementation constraints

- The existing `/api/network-ingest/:routerId` endpoint currently accepts 8 KiB JSON payloads and 180 requests per router per minute. New accounting payloads must be bounded batches, validated field-by-field, deduplicated by router + event ID, and rate-limited independently so the established heartbeat cadence is not disrupted.
- RouterOS PPP active-session counters are cumulative for a session. Delta calculation must handle counter reset/reconnect and must never subtract across different session IDs.
- A PPPoE remote IP identifies a session only within its router/time scope. Do not infer a subscriber from an IP address alone when addresses can be reused.
- Traffic Flow/IPFIX and NAT translation visibility varies by RouterOS version and configuration. Do not claim that a plain traffic counter or a post-NAT flow record alone proves the original subscriber. Preserve both original and translated tuples whenever the router can supply them.
- Flow/NAT records can be high-volume. Retention, batching, sampling, partitioning and export limits must be configured and load-tested before enabling full detail for approximately 20,000 clients.
- Do not store packet payloads, full URLs, page content, passwords, messages or other application content. DNS domain metadata is a separate opt-in activity record; enable it only after confirming the applicable lawful purpose, notice and retention requirements.
- Store timestamps in UTC ISO-8601; display Bangladesh time (Asia/Dhaka) in the ERP.
- Do not automatically delete records. Retention and export policy must follow the applicable current BTRC directions and legal review.
- No Radius server is required for this design. RouterOS PPP session accounting is the primary source.

## Security and rollout

- Reuse each router's existing per-router bearer credential over HTTPS; never expose it in UI, logs, generated scripts or screenshots.
- Staff reads require `btrc.accounting.view`; router/accounting configuration requires `btrc.accounting.manage`. Admin/super_admin bypass follows ERP conventions.
- Non-admin staff are restricted to router inventory rows whose MikroTik record is inside their `staff_branch_scopes` branch/POP assignment. Unlinked telemetry routers are not exposed to scoped staff until linked to an ERP MikroTik inventory record with branch/POP ownership.
- The ingest endpoint enforces the saved per-router master switch and the event-type switches (sessions, usage, flow, NAT); missing settings default to disabled. Turning the master switch off also clears subordinate switches.
- Keep `main` and live deployment untouched. Implement and test on the dedicated feature branch first.
- Do not change the existing `jupiterbd-telemetry-heartbeat` script, scheduler, ping targets, gateway detection or aggregate traffic sampler.
- Do not change the Proxmox VM or introduce a collector service in this phase.
## HTTPS ingest contract

The accounting sender uses a separate endpoint so existing heartbeat and traffic telemetry rate limits remain unchanged:

`POST /api/network-accounting-ingest/{network_ingest_router_id}`

Headers: `Authorization: Bearer <existing per-router token>` and `Content-Type: application/json`. Payloads are limited to 8 KiB; PPPoE session events contain one record, usage batches allow up to 40 records (two D1 writes per sample), and flow/NAT batches allow up to 50 records. The accounting endpoint has its own per-router request limit (1,200/minute) and event deduplication key.

### PPPoE usage sample

```json
{
  "event_id": "jos-r5-usage-20261109T100000Z-0001",
  "event_type": "pppoe_usage_sample",
  "timestamp": "2026-11-09T10:00:00Z",
  "records": [{
    "pppoe_username": "subscriber-001",
    "session_id": "router-session-id",
    "remote_ip": "100.64.1.25",
    "upload_bytes_total": 123456,
    "download_bytes_total": 987654,
    "sampled_at": "2026-11-09T10:00:00Z"
  }]
}
```

### Flow and NAT batches

A `flow_batch` record carries `pppoe_username`, `session_id`, `source_ip`, `source_port`, `destination_ip`, `destination_port`, `protocol`, `bytes`, `packets`, `first_seen_at`, `last_seen_at`, and optional translated source tuple.

A `nat_mapping_batch` record carries `pppoe_username`, `session_id`, `private_ip`, `private_port`, `public_ip`, `public_port`, `protocol`, optional destination tuple, and mapping start/end timestamps.

The endpoint validates each record, resolves the customer only by exact case-sensitive PPPoE Username after trimming surrounding whitespace, snapshots Customer Code, and leaves unknown usernames unmatched rather than guessing from an IP address.\n\n### DNS domain activity batch\n\nA `dns_activity_batch` record carries `client_ip`, `queried_domain`, `queried_at`, optional `pppoe_username` / `session_id`, `resolver_ip`, `query_type`, `response_code`, `response_ips` and `transport`. The receiver links the record by exact PPPoE Username when supplied, otherwise by a unique active session matching router + client IP + query time. Ambiguous or unmatched IPs are not guessed. Domain metadata is not a full URL or page-content record.

## Current implementation boundary

The schema, authenticated receiver, paginated query API, and Network > Client Usage / BTRC Logs screen are implemented on the feature branch. RouterOS sender configuration is intentionally not installed or deployed yet. Before generating the production sender, test the exact RouterOS v7 command output and byte direction on JOS-R5, and measure batch size/runtime with representative session counts. Flow and NAT event production must be separately load-tested; do not enable high-volume connection tracking exports blindly.

## RouterOS v7 source-field mapping

MikroTik's RouterOS 7 PPP AAA manual documents `/ppp/active/print stats` as the source of per-session sent/received byte counters, and exposes `address`, `caller-id`, `name`, `session-id`, and `uptime`. The `bytes` pair is from the router's point of view: first = transmitted by router (subscriber download), second = received by router (subscriber upload). Therefore map the first counter to `download_bytes_total` and the second to `upload_bytes_total`. Verify the exact API sentence/property representation on the target JOS-R5 RouterOS v7 build before enabling the sender. Reference: https://manual.mikrotik.com/docs/authentication-authorization-accounting/ppp-aaa/

RouterOS connection tracking exposes original `src-address` / `dst-address`, reply `reply-dst-address` / `reply-dst-port`, `srcnat`, protocol, ports and byte counters. For an outbound source-NAT connection, preserve the original private source tuple and the translated reply-destination tuple as the public IP/port mapping. Reference: https://manual.mikrotik.com/docs/firewall-and-quality-of-service/connection-tracking/

CGNAT deliberately shares public addresses across subscribers, so public IP alone is not a subscriber identifier. A trace lookup must use public IP + public source port + protocol + precise time, then correlate the private tuple to the PPPoE remote IP/session for that same time. MikroTik documents this extra logging need for CGNAT and also describes deterministic port-block mapping as an alternative design; do not assume JupiterBD uses deterministic mapping unless its NAT rules are confirmed. Reference: https://help.mikrotik.com/docs/spaces/ROS/pages/3211299/NAT

## Accounting ordering and scoped monitoring hardening

- Completed accounting event IDs are acknowledged as duplicates before record-level processing, preserving retry idempotency. A reused event ID with a different event type is rejected. Usage batches allow at most one sample per PPPoE session.
- Usage samples are accepted in strictly increasing sample-time order per router/session. Out-of-order samples are rejected rather than silently inflating interval deltas; senders should submit one sample per session in each batch.
- Inactive telemetry routers cannot submit accounting events, even if a credential remains stored.
- Network status, router-originated monitoring, PPP profile synchronization, MikroTik inventory, and OLT/Switch inventory enforce category permissions and Branch/POP scope server-side. BTRC accounting router filter options are returned by the accounting API under its own BTRC view permission, rather than depending on broad network-status access.

## Ingest reliability and access control

- Accounting query API and page require an authenticated staff session plus `btrc.accounting.view` permission. Non-admin queries are filtered by the staff member's branch/POP scope; admin/super_admin bypass follows existing ERP conventions.
- Event ingestion uses a two-minute processing lease. Accounting row writes and the final `processed` marker are submitted in the same D1 batch. An interrupted claim becomes retryable after its lease expires. Replayed completed events are acknowledged as duplicates; event-ID/type conflicts are rejected.
- Usage period labels (second/minute/hour/day/month/year) are grouping choices, not a promise of per-second source accuracy. Actual granularity cannot exceed the RouterOS sampling interval and clock accuracy.
- Flow/NAT and DNS domain capture remain separately gated until a low-volume test, privacy/legal review and router resource review are completed. No packet payloads, full URLs, page content or message contents are stored.


## Per-router collection controls and branch scope

The BTRC Settings page stores a separate configuration for each registered telemetry router. Collection defaults to OFF for every router. The ingest receiver checks the saved master flag and then the matching event-type flag before accepting session, usage, flow or NAT data. The UI/API cannot silently change RouterOS configuration; a future sender must read or be provisioned from these settings. Flow and NAT remain OFF by default. Sampling interval and retention are policy values; they do not yet schedule a router poll or automatically delete/archive records.

For non-admin staff, router settings and accounting logs are limited to the linked ERP MikroTik inventory record's branch/POP assignment using `staff_branch_scopes`. A telemetry router must be linked through `network_ingest_routers.mikrotik_router_id` and the MikroTik inventory row must have branch/POP ownership. Routers without that mapping remain hidden from scoped staff rather than being shown globally.


## MikroTik / OLT / Switch category permissions

Migration 0053 adds independent permission keys:
- `network.mikrotik.view` / `network.mikrotik.manage`
- `network.olt.view` / `network.olt.manage`
- `network.switch.view` / `network.switch.manage`

The inventory page/API also uses the generic `network.devices.view` / `network.devices.manage` gate; the Worker then enforces the relevant OLT or Switch category permission for each record/action. Non-admin device records and MikroTik router/interface access are filtered and validated against `staff_branch_scopes`. Unassigned branch/POP records are admin-only. The built-in `network_engineer` role receives view-only category permissions; administrators can grant category-specific manage permissions to selected roles. This does not configure OLT/Switch vendor polling; inventory and access control are separate from live vendor connectors.
