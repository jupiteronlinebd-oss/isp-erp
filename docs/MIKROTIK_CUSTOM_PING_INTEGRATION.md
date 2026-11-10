# JupiterBD RouterOS v7 Auto-Sync integration status

This branch adds authenticated GET /api/network-ingest/{routerId}/ping-targets and accepts custom ping_sample POST events.

RouterOS implementation contract:
- Use the existing numeric telemetry router ID and the same 64-hex Bearer token.
- GET the target list; parse {success:true,targets:[{target_key,name,address}]}.
- POST to /api/network-ingest/{routerId} with unique event_id, event_type:"ping_sample", target_key, target_address, status:"online"|"offline", packet_loss:0..100, timestamp as ISO 8601 including the router's actual timezone offset.
- Retain the working heartbeat, aggregate traffic and seven legacy target events.
- Use one 30-second scheduler only after testing the unified script on the target RouterOS version.
- Rate limit: 120 requests per router per 60 seconds; limit custom targets and rotate batches, including beyond the first 100 API results (backend pagination is needed).
- Keep HTTPS certificate checks enabled. Never commit router credentials or tokens.

BLOCKERS before production: validate RouterOS v7 script syntax on a router, implement/verify fair rotation of all targets, confirm time-zone and error recovery, and test end-to-end custom sample insertion. Do not merge or deploy based only on this contract. Existing telemetry and billing must remain untouched.
