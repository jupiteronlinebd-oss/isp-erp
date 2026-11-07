# Cloudflare HTTPS MikroTik telemetry (RouterOS v7)

This path is designed for routers behind private IP / CGNAT. The router makes an **outbound HTTPS POST** to the ERP Worker; do not expose RouterOS API, Winbox, SNMP or UDP to the public Internet for this feature.

## Before you start

1. Deploy the ERP version containing the network telemetry setup page and D1 migration.
2. Open **Network → Network Diagram → Cloudflare HTTPS Telemetry Setup**.
3. Add a telemetry router name. This is a telemetry identity and does not require a public router address or RouterOS API credentials.
4. Select the router and generate its token. Copy it immediately; it is displayed once.
5. Synchronize the router clock with NTP. The endpoint rejects timestamps more than five minutes from server time.
6. Use RouterOS v7.10+ so `/system clock get date` returns ISO date format `YYYY-MM-DD`. Confirm this on the device before enabling the script.

## Heartbeat script template

Replace:
- `<WORKER_HTTPS_ORIGIN>` with the actual HTTPS origin hosting this ERP Worker (do not guess the hostname).
- `<ROUTER_ID>` with the numeric telemetry router ID shown in the setup flow.
- `<ONE_TIME_TOKEN>` with the token generated in the ERP.

Create a RouterOS script named `jupiterbd-telemetry-heartbeat`:

```routeros
:local endpoint "<WORKER_HTTPS_ORIGIN>/api/network-ingest/<ROUTER_ID>"
:local token "<ONE_TIME_TOKEN>"
:local d [/system clock get date]
:local t [/system clock get time]
:local stamp ($d . "T" . $t . "+06:00")
:local eventId ($d . "T" . $t)
:local payload ("{\"event_id\":\"" . $eventId . "\",\"event_type\":\"heartbeat\",\"timestamp\":\"" . $stamp . "\"}")
/tool fetch url=$endpoint http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$payload check-certificate=yes keep-result=no
```

Schedule it every 60 seconds after testing it manually:

```routeros
/system scheduler add name=jupiterbd-telemetry-heartbeat interval=1m start-time=startup on-event="/system script run jupiterbd-telemetry-heartbeat" policy=read,write,test
```

If the router date is not ISO `YYYY-MM-DD`, do not enable this template: first update RouterOS / NTP or adapt the date formatting. The timestamp must be correct and include Bangladesh's `+06:00` offset.

## Device status events

The setup page lets an authorized Network Manager assign registered network device IDs to a telemetry router. Only assigned devices can be updated by that router. A device-status POST uses:

```json
{
  "event_id": "unique-event-id-001",
  "event_type": "device_status",
  "device_id": 123,
  "status": "online",
  "latency_ms": 8.4,
  "packet_loss": 0,
  "timestamp": "2026-11-08T12:00:00+06:00"
}
```

Send the same Bearer token in the Authorization header. Use a unique event_id for every event. Keep the device_id and target IP mapping under change control; do not allow untrusted users to choose arbitrary device IDs.

## Security notes

- The token is shown once and only its SHA-256 hash is stored in D1. Rotating it invalidates the previous token.
- Do not paste tokens into tickets, chat, screenshots or public repositories.
- Use HTTPS with certificate validation enabled. Never set `check-certificate=no`.
- Do not place customer passwords, PPPoE secrets or payment information in telemetry payloads.
- Heartbeat confirms router-to-Worker connectivity; it does **not** prove that every OLT/ONU or subscriber is online.
- RouterOS ping/ICMP reporting and RADIUS accounting are separate functions. Accurate per-customer usage still requires an accounting source; this endpoint does not create RADIUS on Cloudflare Workers.
