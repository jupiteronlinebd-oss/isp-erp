# MikroTik subscriber device telemetry contract

This endpoint accepts subscriber-device observations from a router already provisioned with a per-router network-ingest bearer token.

## Endpoint

`POST /api/network-ingest/{router_id}`

Headers:
- `Authorization: Bearer <64-character-hex-token>`
- `Content-Type: application/json`

Example JSON body:

```json
{
  "event_id": "router7-pppoe-20261108T120000Z-client123",
  "event_type": "subscriber_device",
  "timestamp": "2026-11-08T12:00:00.000Z",
  "pppoe_username": "client123",
  "mac_address": "AA:BB:CC:DD:EE:FF",
  "ip_address": "100.64.1.25",
  "hostname": "customer-router",
  "vendor": "Vendor name if known",
  "device_type": "router",
  "source_type": "mikrotik_pppoe",
  "status": "online"
}
```

Allowed `device_type`: `onu_ont`, `router`, `wifi_router`, `switch`, `other`.

Allowed `source_type`: `mikrotik_pppoe`, `mikrotik_dhcp`, `mikrotik_arp`.

## Validation and safety

- The router bearer token must match the credential provisioned for that router.
- Event timestamps must be within five minutes of server time; event IDs are idempotent per router.
- The PPPoE username must resolve to exactly one customer record. Unknown or ambiguous usernames are rejected.
- MAC addresses are validated before storage.
- Ownership is always set to `unknown` by ingestion. A network observation cannot decide whether hardware belongs to JupiterBD or the customer.
- Existing ownership and known metadata are not overwritten with unknown/empty values.
- Device change and status history is recorded by database triggers.
- No inbound router API/SNMP exposure is required; routers send outbound HTTPS, which is compatible with CGNAT.

## Important deployment note

The API contract is implemented, but a RouterOS scheduler/script or local collector still needs to poll PPPoE active sessions and/or DHCP/ARP tables and send one event per observed client device. Do not enable bulk telemetry until the script has been tested on the deployed RouterOS version and the router credential is provisioned. OLT/ONU discovery through vendor APIs/SNMP is a separate adapter and is not implemented by this endpoint.
