# Network configuration backups

This extends **Backup settings**, the existing **Network & Device Management** inventory, the existing registered-device collector endpoint, and `workers/lib/backup-crypto.ts`. It does not replace the frozen RouterOS export endpoint, ERP database backups, or disaster recovery archives.

## Activation and operator flow

1. Apply `2026-12-01-phase2-network-backup.sql` with the normal reviewed migration process. No production migration is performed by this change.
2. Configure the existing private `BACKUPS` binding and `BACKUP_ENCRYPTION_KEY`. Preserve the key separately: changing or losing it prevents old captures from being decrypted.
3. In Enterprise controls, enable **Encrypted network configuration backup**. This feature defaults off and honors central locks.
4. In Backup settings, an unscoped tenant administrator with `backup.manage` and `backup.network.profiles` sets an explicit storage reservation budget and a profile for an existing OLT/switch/router vendor. Profiles reuse the tenant vendor catalog, including custom vendor profiles. They default off. A zero budget blocks captures. This budget is a feature allocation, not an assertion about the provider's quota or bill.
5. A staff member needs `backup.manage`, `backup.network.capture`, the device-family edit right and Branch/POP write scope to reserve a capture. One active capture per device is allowed, with a five-minute minimum interval. Reservations last 15 minutes.
6. For a manual profile, the request's creator uploads a UTF-8 text, JSON or XML configuration exported from the device. Files are bounded by the profile and 4 MiB. No device export command is run by the ERP. This path supports vendor formats without claiming that a vendor/model has passed a hardware restore test.
7. Download requires `backup.view`, `backup.network.download`, current device-family view scope and enabled device export visibility. The response is an encrypted JSON attachment. It contains no key or plaintext configuration.

Captures are encrypted with the existing AES-256-GCM/HKDF object format. Stored ciphertext is read back and hashed before success is recorded. The object path binds the request, tenant, device and vendor. Completion is immutable; an exact retry returns the existing result and different content is rejected. Receipt errors retain the storage reservation and any object for review. No automatic deletion or device restore is enabled. Recurring capture is separately opted in as described below.

## Optional automatic device capture

The additive `2026-12-02-collector-automation.sql` migration adds device schedules, durable run claims and collector-host alert state. It creates no enabled schedules, changes no production settings and does not bypass the separate ERP database backup/restore-certification lock. Apply it only through the reviewed release/migration process. The Collector Backups tab loads these controls from the authenticated `GET /api/collector/automation?view=backups`; mutations use the same-origin staff-authenticated POST endpoint and current installation identity.

An unscoped installation administrator can opt in one schedule per router, OLT or switch. The initial state is OFF. A router must have an enrolled frozen export identity and a previous stored encrypted export. An OLT/switch must use an enabled collector profile with an actual previously verified encrypted capture for its current profile revision and an active assigned collector. Manual-upload profiles and unverified adapters are ineligible. Configuring a profile does not install its adapter or certify a hardware restore.

| Control | Behavior |
| --- | --- |
| Interval | 60–10,080 minutes; changing a schedule starts its next interval from the save time. |
| Due work | The existing five-minute cron checks at most four due schedules per tick after installation/product/license gates. |
| Request identity | The tenant, device family, device, schedule revision and due time produce one deterministic request UUID. A durable claim prevents duplicate ticks from enqueueing it twice. |
| Current authorization | Creation and execution check the current schedule revision, active/login-enabled administrator, revoked sessions, current permissions/scope, feature/profile readiness and collection policy. |
| Pause | Master, device and receiving collector switches block new automatic capture. An already-queued automatic request is also checked before a task/signal or a receiving claim is issued. |
| Completion | A queued request is separate from a stored, verified encrypted receipt. Existing bounded leases, budgets, request expiry and encryption verification still apply. |
| Uncertain outcome | An interrupted claim or unknown queue result stays in review. Its request is never automatically replayed; receiving/storage outcomes retain the existing review protections. |

Atomic SQL fences reject an automatic enqueue if the schedule, current actor or collection policy changes after eligibility was read. The same durable run identity distinguishes automatic requests from explicit manual captures: existing authorized manual capture remains usable while collection is paused. A pause does not undo a storage operation that already owns its receiving claim. Changes to schedule state do not cancel or recreate an uncertain export, erase a stored object, or authorize native device restore.

The frozen router's existing public request accepts the original `intent`, `router_id` and `confirm` fields only. The scheduler's internal enqueue helper uses a validated deterministic UUID and a real current schedule grant; HTTP clients cannot supply that helper's request identifier. Frozen RouterOS templates, token identity and ACK bytes are unchanged.

Collector-host offline alerts use separate opt-in controls described in [Collector and Network workspace](collector-network-workspace.md). They select existing Telegram/WhatsApp-compatible webhook relays, with no new provider-native messaging integration. A relay acceptance is not proof of provider delivery or recipient receipt. Host delivery has one durable attempt, a ten-second timeout and redirect rejection; a lost response remains **Outcome unknown — review**, without automatic replay.

## Registered collector contract

Use the existing `POST /api/network/devices/collector` endpoint with its existing `Authorization: Bearer <registered-agent-token>` credential. The active agent must be assigned to the device, the device must belong to this installation, collection direction must permit pull, and family/setup/export visibility must permit the action. Supplying a tenant ID is rejected. Only this exact POST route bypasses the staff-session gate; it still performs its own credential and device checks.

The selected profile stores an opaque adapter key, not commands, credentials, management addresses or shell expressions. A configured collector must actually implement and advertise that read-only export adapter. This change does not install a live vendor CLI/NETCONF/RESTCONF adapter or certify hardware support.

Poll, at a bounded interval appropriate for an operator-requested capture:

```json
{"op":"backup_poll","device_id":42,"adapters":["installed_readonly_export_v1"]}
```

`task: null` means no compatible authorized request is waiting. A task supplies `id`, `device_id`, `vendor_key`, `adapter_key`, `file_format`, `max_bytes`, `lease` and `expires_ms`. A lease lasts at most two minutes and cannot be renewed or automatically retried. Read-only capture must use the collector's already configured, permitted device transport. The server returns no new privileged commands or secrets.

Upload the resulting file within the lease:

```json
{"op":"backup_upload","device_id":42,"request_id":"UUID_FROM_TASK","lease":"LEASE_FROM_TASK","content_base64":"BASE64_UTF8_CONFIGURATION"}
```

If the adapter fails, acknowledge without including raw commands, device responses or credentials:

```json
{"op":"backup_fail","device_id":42,"request_id":"UUID_FROM_TASK","lease":"LEASE_FROM_TASK"}
```

Wrong-device, wrong-agent, revoked-token and stale-lease acknowledgements fail. A profile edit, disabled profile, device location transfer or revoked requester access blocks an uncommitted upload. Receiving jobs are never requeued after an uncertain storage write. Operators must inspect the failure and explicitly request another capture when appropriate.

## Offline authentication and decryption

On an authorized workstation, inject the existing encryption key through the established secret-management mechanism into `BACKUP_ENCRYPTION_KEY` (or another named environment variable). Do not paste its value into command history or store it in the repository.

```sh
node tools/disaster-recovery/agent.mjs --decrypt-network-config network-config-UUID.json new-device-config.txt BACKUP_ENCRYPTION_KEY
```

The existing disaster recovery command verifies ownership metadata, ciphertext hash, authenticated encryption and plaintext length before writing a new file with mode `0600`. It refuses to overwrite an existing output file. This is an offline export: applying a configuration to a device and verifying restore/rollback remain separately authorized hardware procedures.

## Verification

`node scripts/test-network-config-backup.mjs` runs isolated SQLite and in-memory object-store scenarios: profile and capture permissions, Branch/direct-POP scope, budget reservations, immutable ciphertext, tenant isolation, collector credential/assignment/lease failures, cancellation, stale profiles, storage corruption and offline decryption. It also checks the Worker exception is restricted to the exact collector POST path. No test contacts a real device, Cloudflare service or paid API.

`node scripts/test-collector-automation.mjs` adds real SQLite schedule claims and final-write races, paused queued automatic requests, current actor/scope checks, encrypted collector capture, deterministic frozen export enqueue, interrupted claims, default-OFF host policy, recovery/re-offline transitions, tenant-isolated nullable-device outbox delivery, lost-response/no-replay behavior, bounded redirect/timeout options, and an unmigrated legacy-dispatcher check. The HTTP relay is a local fixture; no message is sent. `node scripts/test-mikrotik-frozen-ingest.mjs` separately verifies scheduled-only frozen delivery/claim fences and preserves manual and already-receiving upload behavior. These are local synthetic results, not evidence of a live enrolled host, a vendor hardware restore or production notification delivery.
