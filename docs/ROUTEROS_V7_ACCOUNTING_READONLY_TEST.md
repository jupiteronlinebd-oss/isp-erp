# JOS-R5 RouterOS v7 accounting source verification (read-only)

## Safety

Run these commands from the JOS-R5 terminal during a normal operating period. They are read-only inspection commands: they do not add/change scripts, schedulers, firewall rules, NAT rules, PPP sessions, counters, or router services.

Do not paste bearer tokens, passwords, customer names, phone numbers, or full customer lists into chat. Use one test PPPoE username and redact it if needed.

## 1. Confirm RouterOS version and device identity

```routeros
/system resource print
/system package print
```

## 2. Inspect one active PPPoE session and map its dynamic interface

Replace `TEST_PPPOE_USERNAME` with one currently connected PPPoE username:

```routeros
/ppp active print detail where name="TEST_PPPOE_USERNAME"
:put [/ppp active print as-value where name="TEST_PPPOE_USERNAME"]
/interface print stats as-value where name~"TEST_PPPOE_USERNAME"
```

The active PPP output previously observed on JOS-R5 includes `name`, `.id`, `service=pppoe`, `address`, `caller-id`, `uptime` and `session-id`; it did not expose cumulative byte counters in the inspected rows. The dynamic PPPoE interface statistics output exposes `name`, `rx-byte`, `tx-byte` and packet counters. The sender must match the exact dynamic interface name to the PPPoE username and verify RX/TX direction against a controlled single-client download/upload test before assigning upload/download labels.

Do not use the `stats` keyword on `/ppp active print`; RouterOS v7 rejected it in this command context. The separate `/interface print stats` command is the verified place to inspect per-interface byte counters. We still need one current `as-value` output to confirm exact field types and name formatting before generating a RouterOS sender.

## 3. Inspect a small sample of connection-tracking metadata

First copy the single subscriber's current PPP remote/address from step 2. Then replace `TEST_REMOTE_IP` below:

```routeros
/ip firewall connection print detail where src-address~"TEST_REMOTE_IP" and srcnat
```

This reads only connection-tracking metadata for the chosen subscriber. If no row is returned, do not change firewall/NAT rules; report that no matching row was visible.

For any returned row, redact unrelated IPs if necessary, but preserve the field names and the tuple structure for `src-address`, `dst-address`, `reply-src-address`, `reply-dst-address`, `protocol`, `tcp-state`, `orig-packets`, `orig-bytes`, `repl-packets`, `repl-bytes`, and `srcnat`.

## 4. Return only these outputs

- RouterOS version and model.
- One PPPoE active-session detail/stats row (redact username if desired, but keep field names).
- One matching connection-tracking row, if available.

## What happens after verification

The separate accounting sender will (only after these exact fields are verified):
1. Read active PPPoE sessions and cumulative byte counters.
2. Send a bounded HTTPS batch to `/api/network-accounting-ingest/1` using the router's existing per-router credential, without displaying or changing that credential.
3. Use a separate scheduler/script name and interval; never edit `jupiterbd-telemetry-heartbeat` or `jupiterbd-traffic-sampler`.
4. Start with PPPoE session + usage samples only. Flow/NAT export stays disabled until the exact CGNAT tuple semantics and load are verified.

The existing heartbeat, ping/gateway monitoring, traffic sampler, live deployment, and Proxmox VM remain untouched.
