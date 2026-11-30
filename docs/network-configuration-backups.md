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

Captures are encrypted with the existing AES-256-GCM/HKDF object format. Stored ciphertext is read back and hashed before success is recorded. The object path binds the request, tenant, device and vendor. Completion is immutable; an exact retry returns the existing result and different content is rejected. Receipt errors retain the storage reservation and any object for review. No automatic deletion, recurring capture or device restore is enabled.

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

`node scripts/test-network-config-backup.mjs` runs isolated SQLite and in-memory object-store scenarios on the self-hosted runner: profile and capture permissions, Branch/direct-POP scope, budget reservations, immutable ciphertext, tenant isolation, collector credential/assignment/lease failures, cancellation, stale profiles, storage corruption and offline decryption. It also checks the Worker exception is restricted to the exact collector POST path. No test contacts a real device, Cloudflare service or paid API.
