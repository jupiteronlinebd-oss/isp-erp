# JOS-R5 PPPoE accounting sender (RouterOS v7.24.x)

## Previously verified JOS-R5 source

The user already supplied live read-only output from JOS-R5:
- RouterOS target: v7.24.x.
- `/ppp active print count-only`: 781 active PPPoE clients.
- Active PPPoE username: `08jos.rashid`, remote address `10.192.8.254`, caller MAC `F0:09:0D:B1:CC:B5`.
- Dynamic interface `<pppoe-08jos.rashid>` exposes RX-BYTE and TX-BYTE.
- Two sequential samples showed RX +318,412 bytes and TX +576,348 bytes while active. The direction is therefore RX = client upload and TX = client download.
- The sender reads `/ppp active print as-value` for the PPPoE username/session identity and reads the exact matching dynamic PPPoE interface with `/interface print stats as-value` for cumulative counters.

## What this sender does

`scripts/mikrotik/jupiterbd-r5-pppoe-accounting-routeros7.rsc` is a separate read-only accounting sender. It:
- Sends PPPoE session snapshots and cumulative usage samples to `/api/network-accounting-ingest/{router_id}`.
- Uses batches of 20 records to stay comfortably below the 8 KiB request limit.
- Sends one session batch and one usage batch per 20 active subscribers.
- Uses the existing per-router HTTPS Bearer token; never create a second credential or expose the token.
- Uses RX as upload and TX as download.
- Leaves flow, NAT and DNS activity disabled.
- Does not edit the existing heartbeat, scheduler, aggregate sampler, firewall, NAT, PPPoE profiles, or Proxmox VM.

The first observed `started_at` is the time accounting is enabled, not a reconstruction of the session's original start time. `duration_seconds` is currently sent as 0; it is not a measured session duration. Usage totals are cumulative counters at each sample; the receiver calculates deltas per router/session. The first sample establishes a baseline and is not a measured interval. Report resolution is limited to the configured sampling interval.

## Required one-time setup

1. In ERP, open Network > Client Usage / BTRC Logs and ensure the JOS-R5 telemetry router has a valid existing router credential.
2. In BTRC Accounting Settings, enable the master switch plus PPPoE Sessions and Usage for JOS-R5. Keep Flow, NAT and DNS OFF. Choose a 60-second interval.
3. Download the script. Replace the Worker origin, numeric telemetry router ID and token privately. Reuse the exact origin, router ID and token from the working heartbeat script; do not share them.
4. Import it as a new RouterOS script named `jupiterbd-r5-pppoe-accounting`, policy `read,test`. Do not edit `jupiterbd-telemetry-heartbeat` or `jupiterbd-aggregate-traffic`.
5. Run it manually once. Confirm the router log reports the number of sessions and usage samples sent, then check Network > Client Usage / BTRC Logs for JOS-R5 session and usage records.
6. Only after a successful manual run, add a separate scheduler named `jupiterbd-r5-pppoe-accounting` with the selected interval. Never reuse or overwrite an existing scheduler name.

## Safety and limits

- The script uses HTTPS with certificate validation enabled. Never disable certificate checks.
- Keep the RouterOS clock synchronized and configured to Bangladesh local time (UTC+06:00), matching the script timestamp.
- A 781-client run sends about 40 session/usage batch requests in total at 20 records per request (about 20 session + 20 usage requests). The accounting endpoint has a separate 1,200-request/minute limit.
- If any fetch fails, inspect the router log and ERP response state before scheduling; do not lower TLS security.
- The session `started_at` is first-observed time; historical session starts before installation cannot be reconstructed by this sender.
- Flow/NAT exports remain disabled. Public IP alone is not sufficient for CGNAT attribution; public IP + source port + protocol + precise time are required.
- The script cannot be remotely installed from GitHub. A router administrator must import and run it on JOS-R5; the repo change alone does not activate collection.
