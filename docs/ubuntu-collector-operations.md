# Ubuntu Collector operations

The Ubuntu Collector page is available at `/network/collector/ubuntu`. Its collection setting comes from the router's existing collection policy or the collector registration. Missing policy on an active router defaults to ON. Saved OFF values, archived routers, unlinked inventory and disabled registrations retain their meaning. Last accepted ingest uses the receive time on committed telemetry records. The Oracle heartbeat, host counters, action receipts and router samples have separate timestamps.

## Continuous SNMP reads on the installed host

Open **Ubuntu Collector → Live Inspector & Controls**, select the switch or OLT, and open **Oracle Ubuntu · continuous SNMP read**. A platform Super Admin with device edit access can reuse the saved SNMP v2c read credential. Enter the device's management IPv4 and UDP port reachable through the host's permitted private LAN or CHR/VPN, plus its independently verified sysName and sysObjectID. Choose **Start Oracle polling**. A device with a separately enrolled inspector collector keeps that assignment.

The installed Oracle service fetches the ERP bundle on its existing cycle. It checks device identity and reads uptime. The inspector shows the last verified reading and retries a failed read on a later cycle. **Stop Oracle polling** revokes the assignment. A changed inspector revision or replaced host registration requires review. Previously accepted data has its own timestamp. Host service and CHR operations remain under **VPS nodes**.

## Host enrollment

The existing Oracle read-only connection test still reports its own test-only status. Production ingest flows through the separately authorized telemetry registrations. A successful API connection, a healthy VPS or a default-enabled profile alone does not produce an ingest timestamp.

Apply the release to an isolated ERP first. Configure the existing staff D1 session and passkey support for its HTTPS origin. Sign in with a platform Super Admin account and enroll a passkey in My Profile. Open **Network → Ubuntu Collector**, select an active POP, enter a unique node name and choose **Create enrollment token**. Confirm the passkey. The page displays a checksum-pinned command for this installation and a separate single-use token valid for ten minutes. Run the command once in the Ubuntu provider console. Enter the token at the hidden prompt. The installation can also run from a verified local checkout:

```bash
sudo python3 -I scripts/mikrotik/collector-node.py --install "$ERP_ORIGIN" "$NODE_ID"
```

Ubuntu needs Python 3, systemd and polkit. The node generates its long-lived credential on the VPS. Only its hash is registered in D1. The node's independent systemd service uses outbound HTTPS and a systemd credential. Its narrow polkit grant controls the managed collector, CHR and locally installed operation units. Stopping or restarting CHR leaves the management service running. Revoking the node in ERP invalidates future polls and acknowledgments. A claimed action with no ACK expires with unknown execution outcome. Inspect the host state before issuing a replacement.

The host administrator can provision these optional policies at bootstrap. Directory ownership is root. `policy.json` and `containers.json` must be readable by the node user and writable only by root.

* `/etc/jupiter-collector-node/policy.json` takes `diagnostic_networks` (a list of authorized IPv4/IPv6 CIDRs) and `slots` (any of `radius`, `syslog`, `messaging`). Diagnostics require an active device in the node's POP, a literal inventory address and a matching local network. The default network list is empty.
* `/etc/jupiter-collector-node/containers.json` maps each enabled slot to an `image` pinned with `@sha256:` and a `network` naming an existing, internal Docker bridge. Preload the compatible service image on the host. The image must run unprivileged with a read-only filesystem. Slots are ephemeral, limited to 128 MiB and half a CPU each, without host mounts or published ports. The node can create, start, stop or remove only the named slot. A service with a conflicting name or ownership fails closed. The existing CHR runs under its own unit.
* **Rotate logs** and **Clean cache** operate on the node's own bounded action history. The immutable ERP audit retains requested, claimed and final states. **Restart** is restricted to named services.

## Offline vault

Designate one owner-installation backup VPS for database-wide backups. R2 and the D1 snapshot remain distinct from POP access. Install `age`, `rclone` and Python 3.11+ on the designated host. Provision `/etc/jupiter-collector-vault` as root with mode 0700, and its three files as root with mode 0600. Keep an independent recovery copy of the age identity.

* `vault.json` needs `tenant` set to `owner_standalone`, the Cloudflare `account` ID, installation `database` UUID, `d1_token` limited to the applicable D1 export and read operations, `r2_root` in `remote:bucket` form for the Worker's BACKUPS bucket, `age_recipient`, a positive `max_sql_bytes`, and `daily_utc` in HH:MM form. Choose a low-traffic time. A full D1 export temporarily blocks database queries. Size the private runtime filesystem for the SQL file and restore drill, the host vault for 30 daily copies, and the R2 bucket within the installation's storage budget.
* `age.identity` holds the matching decryption identity. `rclone.conf` specifies the bucket-scoped R2 remote. Use the existing encrypted router-backup profiles and capture jobs to populate verified MikroTik/Huawei receipts. Each daily mirror includes the latest completed export for each device with a receipt. Devices without a completed export have no configuration in that snapshot.
* In the ERP deployment configure `COLLECTOR_VAULT_DATABASE_ID` to match the D1 binding on this installation. This enables passkey-protected download of a completed encrypted archive. A download ticket expires in one minute and belongs to its issuing session. The recipient needs the separately held age identity to decrypt it.

From the reviewed checkout on that VPS:

```bash
sudo bash scripts/mikrotik/install-collector-vault.sh
```

The timer takes one export per UTC day. It decrypts the encrypted SQL into isolated SQLite, checks its integrity, foreign keys, core counts and schema fingerprint, mirrors completed encrypted router config receipts, uploads to R2 and compares the remote bytes. Immutable retries reuse that day's local archive. The ERP enables downloading after the remote verification seal exists. **Vault restore drill** restores an isolated copy from the offline archive. Restoring over a live billing database remains a separate recovery operation. The installer grants neither D1 nor R2 credentials to the ordinary node service.

## Self-hosted notification bridge

The bridge accepts the existing Android SIM and WhatsApp relay request format. It encrypts notification bodies at rest and returns acceptance after the local SQLite commit. Delivery requires a paired Android SMS or WhatsApp service. ERP acceptance means queued. Device acknowledgment records downstream acceptance. A lost acknowledgment marks the message uncertain and prevents an automatic duplicate send.

Provision a root-owned private `/etc/jupiter-collector-bridge/bridge.json` with `tenant`, numeric loopback `port`, `storage_key`, `erp_token`, and `channels`. The keys under `channels` are `android_sim_gateway` and/or `whatsapp_qr_api`. Generate a distinct 32-byte cryptographically random lowercase hex key per purpose. Preserve the storage key across restarts. Use an installed Node version supporting `node:sqlite`. Install on a single host per gateway:

```bash
sudo install -D -m 0644 scripts/mikrotik/collector-notification-bridge.mjs /usr/local/lib/jupiter-collector-node/collector-notification-bridge.mjs
sudo install -m 0644 scripts/mikrotik/jupiter-collector-bridge.service /etc/systemd/system/jupiter-collector-bridge.service
sudo systemctl daemon-reload
sudo systemctl enable --now jupiter-collector-bridge.service
```

Expose the loopback service through the installation's authorized HTTPS reverse proxy. Use a tenant-specific origin and credentials. In the existing SMS Gateway settings choose **Android SIM Gateway** or **WhatsApp QR API**, save the ERP bearer under `apiKey` and the service's sender identifier under `senderId`. The independently approved HTTPS endpoint for that provider ends in `/queue`. The legacy invoice SMS gateway can use `/queue/android_sim_gateway`. The ERP SMS master switch applies. Configure WhatsApp linked-device pairing on the selected WhatsApp connector. A WhatsApp account or an Android SIM is required for real delivery.

The companion polls `POST /device/poll` with its channel bearer and JSON `{"provider":"android_sim_gateway"}` or the WhatsApp provider. On receipt of a job it delivers at most once and posts `id`, `lease`, `provider`, and `status` (`accepted`, `failed`, or `unknown`) to `/device/ack`. Each channel credential is isolated. No paid messaging API is called by the bridge. Carrier charges and host storage depend on the operator's arrangement.

## Production release checks

1. Verify `main`, the candidate SHA, frozen script hashes, local build, typecheck and regression results. Run the six Oracle/CHR tests on the same candidate. Use a disposable VM and isolated node to exercise systemd/polkit controls, Docker, the vault timer/restore and the paired test gateway.
2. Take a fresh full production D1 export, verify SHA-256 and an isolated restore, rehearse the migrations twice on a second copy, record the verified backup and take a D1 Time Travel bookmark immediately before DDL. Compare existing object definitions before applying. The prerequisites are `2026-11-29-staff-session-d1-authority.sql`, `2026-11-29-staff-passkey-recovery.sql`, followed by `2026-12-09-collector-host-control.sql`. The original passkey migration includes a one-time column addition. Use the release planner on a verified copy to handle existing columns and check the postflight.
3. Provision `STAFF_SESSION_D1_MODE=authoritative` and `STAFF_WEBAUTHN_ORIGIN` equal to the exact HTTPS ERP origin in the final deployment. Validate administrator sign-in, passkey enrollment and recovery on staging before changing live session authority. Deploy the tested artifact once, then verify the release header, the anonymous node route, authenticated status, host heartbeat and receipts.
4. After release the owner can set both email secrets together from a private PowerShell window using `scripts/set-recovery-email-secrets.ps1`. The Resend provider must verify the sender domain. Email changes in My Profile require the current password and a verification code sent to the new address.
