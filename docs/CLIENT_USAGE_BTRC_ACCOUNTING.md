# JupiterBD Client Usage Accounting & BTRC Network Metadata

## Scope

This module adds a separate, append-oriented accounting data path. It does not replace or modify the existing heartbeat, ping, gateway, router snapshot, or aggregate traffic-sample pipeline. Customer Code remains a distinct ERP identifier; PPPoE Username is the RouterOS session identity. Incoming records are linked to a customer only by an exact normalized PPPoE Username match, with the Customer Code copied as a historical snapshot.

## Data layers

1. **PPPoE session accounting** — router, username, session ID, caller ID, local/remote IP, start/end/last-seen times, duration, upload/download counters and termination cause.
2. **Usage samples** — cumulative RouterOS counters plus calculated deltas, timestamped per session. These are the source for second/minute/hour/day/month/year reports; report resolution is limited by the configured sampling interval.
3. **Flow metadata** — source/destination IP and port, protocol, bytes, packets, first/last seen, session/customer association and translated source tuple when available.
4. **NAT mapping metadata** — private/public IP and port tuples, protocol, destination tuple and mapping start/end timestamps. This is essential for correlating a public IP + source port + protocol + exact time to a subscriber behind CGNAT.

## Important implementation constraints

- The existing `/api/network-ingest/:routerId` endpoint currently accepts 8 KiB JSON payloads and 180 requests per router per minute. New accounting payloads must be bounded batches, validated field-by-field, deduplicated by router + event ID, and rate-limited independently so the established heartbeat cadence is not disrupted.
- RouterOS PPP active-session counters are cumulative for a session. Delta calculation must handle counter reset/reconnect and must never subtract across different session IDs.
- A PPPoE remote IP identifies a session only within its router/time scope. Do not infer a subscriber from an IP address alone when addresses can be reused.
- Traffic Flow/IPFIX and NAT translation visibility varies by RouterOS version and configuration. Do not claim that a plain traffic counter or a post-NAT flow record alone proves the original subscriber. Preserve both original and translated tuples whenever the router can supply them.
- Flow/NAT records can be high-volume. Retention, batching, sampling, partitioning and export limits must be configured and load-tested before enabling full detail for approximately 20,000 clients.
- Do not store payload contents, URLs, DNS query contents, passwords, or other application content. Store only the network metadata needed for accounting and lawful traceability.
- Store timestamps in UTC ISO-8601; display Bangladesh time (Asia/Dhaka) in the ERP.
- Do not automatically delete records. Retention and export policy must follow the applicable current BTRC directions and legal review.
- No Radius server is required for this design. RouterOS PPP session accounting is the primary source.

## Security and rollout

- Reuse each router's existing per-router bearer credential over HTTPS; never expose it in UI, logs, generated scripts or screenshots.
- Staff reads require `network.view`; router/accounting configuration requires `network.manage`.
- Keep `main` and live deployment untouched. Implement and test on the dedicated feature branch first.
- Do not change the existing `jupiterbd-telemetry-heartbeat` script, scheduler, ping targets, gateway detection or aggregate traffic sampler.
- Do not change the Proxmox VM or introduce a collector service in this phase.