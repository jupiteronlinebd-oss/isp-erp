# JOS-ERP PPPoE Agent restoration — controlled rollout

## Current scope
- Restores the **Network → MikroTik Server** UI for existing saved routers, with Webhook Name, separate PPPoE Agent Key generation/rotation, one-time RouterOS v7.24+ Terminal Installer Copy, and last agent check-in.
- Reuses the existing offline-first customer Internet ON/OFF desired-state queue and audit. No billing-status changes.
- Agent generation/rotation works directly on a pre-existing CGNAT HTTPS telemetry registration, even when there is no public API-SSL inventory record. For PPPoE **commands**, that telemetry router must be explicitly linked to the right customer/router inventory mapping; unlinked registrations fail closed without touching customers or the router.
- Agent webhook endpoint: `GET/POST /api/mikrotik/pppoe-agents/:routerId/commands` (**telemetry router ID, not API-SSL inventory ID**). This endpoint authenticates with the separate SHA-256-hashed per-router PPPoE agent key; commands run only when the router is linked to an unambiguous inventory/customer mapping.
- Existing ERP router add form and previously saved router data remain intact.

## Security / deployment gates
1. Deploy additive migration `0120_mikrotik_pppoe_agents.sql` before routing the new API. Verify migration in isolated D1 first.
2. Verify Administrator `network.mikrotik.manage` permissions; staff GET requires `network.mikrotik.view`, while key create/rotation requires manage and scoped router ownership.
3. Never display existing plaintext keys, store only SHA-256 hashes, audit create/rotate/rename, and prevent credentials from leaking into logs.
4. **Do not rotate** the working telemetry token. Agent rotation deliberately invalidates only the old PPPoE-agent token; its RouterOS script must then be updated.
5. Generated installer refuses to overwrite an existing `jupiterbd-erp-pppoe-agent` or `JOS-ERP` script and creates no scheduler. Back up an old script before making any replacement. Test the agent on a disposable PPPoE account, then append `/system script run jupiterbd-erp-pppoe-agent` to the **existing** 30-second telemetry sender script only after explicit device-admin validation. No second scheduler, no Proxmox changes.
6. Test wrong key, stale version ACK, absent/mismatched router links, ambiguous PPPoE username, Router disconnected, failed command retry and ON→OFF→ON final desired state.
7. Confirm old telemetry ping/traffic and all billing data remain unaffected.

## Implementation limitations
- The source of the user's previously installed `JOS-ERP` / `jupiterbd-erp-pppoe-agent` installer has **not** been recovered. This is a newly reconstructed, separate and reviewable agent route/UI, not a claim of byte-identical historic restoration.
- The Terminal Installer merely creates a named script; it does **not** activate a router job or automatically modify the existing scheduler. Do not label the integration live until router-side pull/ACK is proven by fresh check-in and a controlled PPPoE test.
- No direct MikroTik, Cloudflare production D1, or authenticated browser access is available from this development session.

## Test checklist
- [ ] `npm run build` successful
- [ ] `python3 scripts/test-customer-connection-queue.py` successful
- [ ] Isolated `0120` migration and foreign key checks
- [ ] No prior Router/Customer/Invoice/Payment rows changed
- [ ] Main Admin sees Router Add and Agent pane; scoped staff permission rejects writes
- [ ] Existing router selection; name update; one-time key create and rotate; clipboard copy
- [ ] An existing CGNAT telemetry-only router can generate its own agent key without public API-SSL
- [ ] Command queue deliberately remains blocked until exact inventory/customer router mapping is provided
- [ ] Existing telemetry link reused; no additional telemetry token/scheduler
- [ ] Test account OFF disables secret and drops active session; ON re-enables; failed ACK remains retryable
- [ ] Existing script backup and explicit router-admin terminal review
- [ ] Cloudflare live deployment and visual verification after gates pass
