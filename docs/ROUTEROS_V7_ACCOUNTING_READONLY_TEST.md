# JOS-R5 RouterOS v7 accounting source verification (read-only)

## Safety

Run these commands from the JOS-R5 terminal during a normal operating period. They are read-only inspection commands: they do not add/change scripts, schedulers, firewall rules, NAT rules, PPP sessions, counters, or router services.

Do not paste bearer tokens, passwords, customer names, phone numbers, or full customer lists into chat. Use one test PPPoE username and redact it if needed.

## 1. Confirm RouterOS version and device identity

```routeros
/system resource print
/system package print
```

## 2. Inspect one active PPPoE session and its cumulative counters

Replace `TEST_PPPOE_USERNAME` with one currently connected PPPoE username:

```routeros
/ppp active print detail where name="TEST_PPPOE_USERNAME"
:put [/ppp active print as-value where name="TEST_PPPOE_USERNAME"]
```

Do not use the `stats` keyword here; RouterOS v7 `/ppp active print` does not accept it in this command context. We need the exact field names/types returned by the two read-only commands for `name`, `session-id`, `address`, `caller-id`, `uptime`, and any `bytes`/counter fields that are actually present. The accounting direction is mapped only after confirming the actual target output; if no counters are exposed, we will use a separately verified read-only source rather than guess.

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
