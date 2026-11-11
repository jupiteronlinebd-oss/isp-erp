# JupiterBD ERP — traffic graph access and reporting policy

## Purpose

One visual graph engine backed only by measured timestamps and throughput or PPPoE byte deltas, with *separate access paths* for NOC staff, regulatory reporting staff, and authenticated customers. Do not reuse a broad network-admin API in a customer portal.

## Access matrix

| User category | View scope | Data | Export | Mutations |
|---|---|---|---|---|
| Super Admin/Admin | All registered MikroTik/OLT/Switch | Recorded per-interface RX/TX | `network.graphs.export` (admin bypass) | Personal graph folders; no device changes from graph UI |
| Network Engineer | Role-granted device types, assigned Branch/POP | Recorded RX/TX (per interface when available) | Only `network.graphs.export` | Only `network.graphs.folders.manage`; personal folders |
| Branch employee | Role-granted device types, assigned Branch/POP | Read-only scoped graph | Disabled unless explicitly permitted | Disabled unless explicitly permitted |
| BTRC reporting staff | Read-only `btrc.traffic_graph.view` with Branch/POP scope | Observed daily router/interface throughput, sample count, average and peak | `btrc.traffic_graph.export`, audit on every download | None |
| Customer portal user | Only authenticated `customerId`, never request-selected | Own recorded PPPoE upload/download byte deltas | Own CSV only | None |

All graph API access checks must be done on the server; hiding a button is never the security boundary. Staff folders are private per `staff_id`; no cross-user folder viewing or direct sharing. Scoped devices remain hidden if staff branch access is revoked.

## Routes

- `/network/traffic-graphs` — NOC-style MikroTik, OLT, Switch, port graph, personal folders; device category, branch/POP, export and folder permissions
- `/reports/btrc-traffic-graph` — BTRC read-only network throughput evidence; dedicated view/export permissions (NOT accounting log permission) + export audit trail
- `/client/usage` — customer-session-owned PPPoE usage graph; **never** accepts a client ID or PPPoE name from the URL

## Accuracy and compliance

- A MikroTik **aggregate** traffic sample is not a PPPoE customer's usage sample. Do not divide aggregate traffic among subscribers.
- Client usage totals are *sums of received PPPoE delta counters*, not guaranteed complete if accounting is disabled, delayed, or contains gaps. Missing samples are not represented as zero.
- Throughput daily averages are averages of the **recorded sample rates**, not exact daily bytes, and peak is max of observed samples (not necessarily maximum between samples).
- OLT/Switch charts require real authenticated, vendor-verified interface/port samples. An inventory record, manually typed port label, link-state event or ping measurement alone is not enough to generate throughput graphs.
- Use recorded timestamps; display time in **Asia/Dhaka (UTC+06:00)** with source timestamp preserved in exported evidence.
- The BTRC Monthly DIS subscriber report continues as the separate prescribed report; this traffic graph is **supplemental evidence**, not a certified BTRC submission. Confirm current BTRC forms, specific orders and retention requirements with compliance personnel before sharing data externally.
- A graph should identify missing data, last-received time, source, role, branch, export ID and report date range to help avoid false claims. Add signed snapshots and external regulator-only distribution only after review of authentication, expiration, and audit requirements.

## Safe rollout

1. Build and validate routes, permission checks, and two additive migrations (0100 personal folders; 0101 graph-folder/export permissions).
2. Apply D1 migrations through the existing Cloudflare deployment workflow. Never overwrite or delete historic telemetry, payment or customer records.
3. Test server-side 401/403, branch isolation, BTRC view-only and BTRC export role distinction, and client A cannot request client B data.
4. Verify with real network samples, not demo values. For interfaces without a collector, display an explicit missing-data state.
5. Do not alter the working JOS-R5 telemetry script, token or single 30-second scheduler just to add a graph. Collect additional interfaces only through a separately reviewed, compatible telemetry design.
