# JupiterBD BTRC / NOC: Local + Oracle + Cloudflare R2, loss-resistant plan

**Status: implementation starter staged in GitHub. No host, router, PPPoE, ERP, or Cloudflare configuration has been changed.**

This is a *separate BTRC logging subsystem*, not a migration of JupiterBD ERP away from Cloudflare. Existing JOS-R5 Router Agent, telemetry, payments, NMS, Proxmox VM and production D1/R2 data remain unchanged.

## Architecture

```text
                  JOS-R5 (RouterOS v7)
                     |          |
          dual CEF/TCP over trusted WG paths
                     |          |
           Local Bangladesh    Oracle Cloud Ubuntu
           Receiver A          Receiver B (hot secondary)
           raw durable disk    raw durable disk
                     |          |
                completed daily receipts (Asia/Dhaka)
                     |          |
              zstd -> age encryption
                     |          |
           /btrc-ha/local-a/    /btrc-ha/oracle-b/
                  dedicated PRIVATE Cloudflare R2 bucket
                    verified object metadata SHA-256
```

**Not Oracle-only failover:** JOS-R5 sends records to BOTH independent receivers **at the same time**. If the office receiver fails, Oracle continues receiving directly. If the Oracle VM goes down, local collection continues. Each receiver archives its own completed-day files with a distinct R2 prefix; an R2 outage does not prevent either receiver from collecting. A scheduled uploader retries locally retained spool artifacts. Never make one receiver depend on the other for forwarding.

**Cannot promise zero log loss:** RouterOS remote TCP/TLS logging has a *shared volatile queue of up to ~1,000 events* when receivers are unreachable; reboot, buffer overflow, firewall/NAT log bursts or an upstream failure can still drop records. Implement monitoring, heartbeat/sequence gap detection and drill tests; record the measured recovery point objective. For strict zero-RPO compliance, obtain a durable *origin-side* spool/flow collector and redundant network path, not just a third cloud bucket.

## What belongs in each location

| Site | Role | Ingest | Retention |
| --- | --- | --- | --- |
| **Office local server (A)** | primary archive/search | Live from JOS-R5 LAN/WG | per current applicable BTRC/legal policy |
| **Oracle Cloud Ubuntu (B)** | independent hot backup | Live directly from JOS-R5 through WireGuard | same approved policy; capacity/Always Free eligibility must be monitored |
| **Cloudflare R2** | third, asynchronous disaster-recovery copy | encrypted *completed daily archives* from A AND B via S3 API | bucket lock and retention separately configured after legal review |

Cloudflare's presence in Dhaka does **not** mean R2 objects stay in Bangladesh. APAC location is not a Bangladesh residency guarantee. **A foreign backup copy is still a transfer/storage of protected data**, not exempt merely because called a backup. Confirm current BTRC licence, privacy and data-residency requirements before sending actual customer logs to Oracle or R2. A qualified authorization decision can enable cross-border copies; if it does not, replace them with independently hosted BD offsite receivers.

## Add / Edit your setup in JupiterBD ERP

Once PR #444 passes CI and is merged/deployed, a logged-in administrator can open:
**BTRC > BTRC Accounting Settings** (`/btrc/settings`), scroll to
**BTRC High Availability · Local / Oracle / Cloudflare**, and edit:

- Local receiver WireGuard private IPv4 (for example `10.99.99.1`).
- Oracle receiver WireGuard private IPv4 (a **different** IP, such as `10.99.99.3`) and Oracle region label.
- Syslog receiver TCP port (default `6514`).
- Dedicated private Cloudflare R2 bucket name and exact HTTPS S3 endpoint.
- A failure alert email (notification delivery not activated until alert integration is tested).

**Save BTRC HA Draft** persists **non-secret metadata only** in the existing
`settings` key-value table under `btrc_ha_draft_v1` with an append-only
`erp_audit_logs` entry. No new D1 migration is needed. The new
`GET/POST /api/btrc-ha-config` endpoint is admin/super-admin only,
uses session authentication and same-origin CSRF controls, and rejects
unknown fields (including credentials). The API explicitly reports
`mode:draft_only` and `activated:false`; do **not** interpret saved
values as verified connectivity or a live R2 backup.

The editable receiver host file is
`tools/btrc-ha/receiver.env.example`. On **each** receiver, copy that
template to root-owned `/etc/jupiterbd-btrc/r2-backup.env`,
edit the variables for the specific server, and keep its permissions
`0600`. The template contains placeholders only; actual R2 S3 API tokens
must never be committed to GitHub, entered in ERP or pasted in chat.
Set `BTRC_RECEIVER_ID=local-a` on Local and `oracle-b` on Oracle
to avoid object prefix collisions. The decryption **private** key lives
ONLY in the isolated recovery environment.

### Read-only preflight before activation

Run on **each fresh log receiver** after WireGuard is configured:

```bash
BTRC_WG_BIND_IP=10.99.99.1 bash tools/btrc-ha/preflight.sh
# Use BTRC_WG_BIND_IP=10.99.99.3 on Oracle, if that is its actual VPN IP.
bash tools/btrc-ha/install-receiver.sh  # default dry-run, no writes
```

If prerequisite commands or the specific receiver VPN IP are missing,
preflight exits nonzero. Installing rsyslog needs an authorized operator
on the **actual** local / Oracle machine; saving metadata inside
Cloudflare ERP does not provision a VM, VPN, host firewall, syslog service,
R2 bucket, recovery credentials, or evidence of two independently received events.

## Host setup (separate dedicated machines only)

1. Provision Receiver A and Receiver B with independent power, storage and uplink. Receiver B can be an Oracle Ubuntu 24.04 VM in an allowed region. For Oracle Always Free, the 200 GB combined boot+block quota is not a guaranteed 200 GB dedicated log volume; alert at 80% disk and 7 days of projected free space.
2. Configure WireGuard to reach JOS-R5 from both receivers. Choose **different** private VPN addresses and only route traffic needed for Log TCP 6514. Oracle may require WireGuard UDP ingress from JOS-R5; Cloudflare Tunnel does **not** carry raw RouterOS syslog into R2 and does not replace this path.
3. Restrict receiver firewall to JOS-R5's verified WireGuard source IP. Do not publish port 6514 on the public internet. NOC web dashboards, if later added, should be protected by Cloudflare Access; the log receiver TCP service stays private.
4. On each **new dedicated receiver host** (not the existing Proxmox VM), enable NTP and set the host timezone to `Asia/Dhaka`; the rsyslog daily file names and R2 completed-day cutoff must use the same local calendar. The installer **refuses** to run if this setting does not match. Install from the reviewed GitHub directory:
   ```bash
   sudo timedatectl set-timezone Asia/Dhaka  # new dedicated receiver only
   bash tools/btrc-ha/install-receiver.sh                     # dry-run, zero modifications
   sudo BTRC_WG_BIND_IP=<LOCAL_RECEIVER_WG_IP> BTRC_PORT=6514 \
     bash tools/btrc-ha/install-receiver.sh --apply
   python3 tools/btrc-ha/check-receiver.py --root /var/log/jupiterbd-btrc
   ```
   Confirm `sudo rsyslogd -N1` passes, `systemctl is-active rsyslog` is active and a test CEF line is written for **both** receivers. Run `check-receiver.py` once a minute from each independent host's monitoring agent. A nonzero exit indicates disk/freshness concern and should trigger real NOC notification.
5. **Only after both receivers pass their independent tests**, review RouterOS v7.24.5 syntax and the existing `/system logging` entries. Add two distinct *remote* actions using `remote-protocol=tcp`, `remote-log-format=cef` and separate WireGuard destinations. Add selected PPP/account/security log-topic rules twice (one action per receiver). Preserve all existing logging actions. Do **not** apply firewall NAT log rules without a performance/CGNAT mapping test: `connection-state=new` alone does not produce complete NAT/IPDR original/translated port correlation and may overwhelm a CCR2116 under heavy traffic.
6. Configure NTP/time synchronization on the router and both Ubuntu receivers. Store trustworthy event time and *receiver arrival timestamp*, including timezone metadata; daily file names are receiver **receipt** day.

### Independent receiver heartbeat/disk health timer

Each receiver includes an **optional** one-minute systemd health timer. It does
not become active merely by merging the GitHub PR; install on each new host
only after a verified log test. This checks latest receipt time and disk
pressure independently and exits with failure if either is unsafe:

```bash
sudo install -m 0750 tools/btrc-ha/check-receiver.py /opt/jupiterbd-btrc-ha/check-receiver.py
sudo install -m 0644 tools/btrc-ha/receiver-health.service /etc/systemd/system/receiver-health.service
sudo install -m 0644 tools/btrc-ha/receiver-health.timer /etc/systemd/system/receiver-health.timer
sudo systemctl daemon-reload
sudo systemctl enable --now receiver-health.timer
sudo journalctl -u receiver-health.service --no-pager -n 25
```

The timer only writes a health result to the host journal; configure a
separate, approved **out-of-band alert delivery** system to notify operators
if either unit fails, if no sequential test events arrive, or if disk reaches
80%. This is **not proof of zero packet loss**. Configure each site to alert
independently, so loss of Local A does not suppress Oracle B alarms.

## Cloudflare R2 encrypted daily backup (not live syslog sink)

Create a **dedicated private** R2 BTRC bucket after the residency check, not the existing `jupiterbd-erp-backups` bucket. Enable an appropriately reviewed **R2 Bucket Lock** for BTRC retention and prevent arbitrary overwrite/delete. R2 charges beyond its included usage (typically 10 GB-month Standard).

- Install **age**, **zstd**, **AWS CLI v2** on **each receiver**, separately. Generate and store the **age private decryption key offline** under dual control; configure only its public `age1...` recipient on each log host. If the private key is lost, encrypted backups cannot be restored.
- Generate R2 API credentials scoped exclusively to the dedicated BTRC bucket; store in OS service manager/credential store, not in code or GitHub.
- Trigger backup after local midnight (e.g. 00:30 BD), independently on A/B, and retry at least hourly if previous upload fails:
  ```bash
  bash tools/btrc-ha/backup-to-r2.sh                 # dry-run
  # On A: BTRC_RECEIVER_ID=local-a; on B: BTRC_RECEIVER_ID=oracle-b
  BTRC_RECEIVER_ID=local-a BTRC_R2_BUCKET=<PRIVATE_BTRC_BUCKET> \
    BTRC_R2_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com \
    BTRC_AGE_RECIPIENT=age1... \
    AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... \
    bash tools/btrc-ha/backup-to-r2.sh --apply
  ```
- The uploader compresses completed-day files with **zstd**, encrypts **locally** using age, uploads under distinct per-receiver prefixes, compares SHA-256 stored in R2 object metadata and retains the original log and encrypted local spool. If R2 is down, files remain on disk for the next retry; nothing is automatically deleted.
- SHA-256 object metadata readback is an *upload consistency check*, not a full remote restore test. At least weekly, restore a randomly selected encrypted R2 object to an isolated host, hash-check, decrypt and compare event counts/hashes to the original, recording the evidence. **Never delete the only good copy on automated disk-full handling.**

### Isolated disaster recovery restore verification

After the dedicated R2 bucket, receiver uploads and bucket locks are approved,
run a real restore test on a **separate recovery workstation** with controlled
access to the private `age` decryption identity; never copy the private key
into GitHub, the ERP Worker, or the production receivers.

```bash
bash tools/btrc-ha/verify-r2-restore.sh  # safe dry-run
# Fill the following environment variables privately on the recovery workstation:
# BTRC_R2_BUCKET, BTRC_R2_ENDPOINT, BTRC_R2_KEY
# AGE_IDENTITY_FILE, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
bash tools/btrc-ha/verify-r2-restore.sh --apply
```

This downloads one named R2 encrypted archive into isolated temporary storage,
verifies the R2 SHA-256 of the encrypted bytes, decrypts and decompresses it
**in memory/stream**, and compares the resulting original-file SHA-256 with
the upload-time metadata. If any check fails, return nonzero and retain the
original Local/Oracle copies. It does not place decrypted customer logs on
the ERP machine, overwrite active directories, or remove archive objects.
Perform a real restore drill at least weekly, and retain separate signed
results; SHA-256 metadata comparison alone is not an independent proof of
upload completeness.

The uploader uses conditional `PutObject --if-none-match "*"`, so an existing
object cannot be silently overwritten during retry or concurrent upload.
Any HEAD failure other than confirmed 404 is treated as an error, not a
permission to write. A per-receiver lock serializes concurrent backup runs.

### Automatic hourly R2 retry (on each independent receiver only)

The timer is shipped **disabled and uninstalled**. On each new receiver, first review scripts and configure local credentials securely. Then install the standalone backup service/timer; this never affects GitHub Actions, Wrangler Cron, JOS-R5 or the ERP Worker.

```bash
sudo install -d -m 0700 /opt/jupiterbd-btrc-ha /etc/jupiterbd-btrc /var/lib/jupiterbd-btrc-r2-spool
sudo install -m 0750 tools/btrc-ha/backup-to-r2.sh /opt/jupiterbd-btrc-ha/backup-to-r2.sh
sudo install -m 0644 tools/btrc-ha/r2-backup.service /etc/systemd/system/r2-backup.service
sudo install -m 0644 tools/btrc-ha/r2-backup.timer /etc/systemd/system/r2-backup.timer
sudoedit /etc/jupiterbd-btrc/r2-backup.env  # root-owned, chmod 0600 afterwards
sudo chmod 0600 /etc/jupiterbd-btrc/r2-backup.env
sudo systemctl daemon-reload
sudo systemctl enable --now r2-backup.timer
sudo systemctl list-timers r2-backup.timer
```

Configure the private environment file with `BTRC_RECEIVER_ID` (distinct `local-a` / `oracle-b`), `BTRC_R2_BUCKET`, `BTRC_R2_ENDPOINT`, `BTRC_AGE_RECIPIENT`, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. All values stay on each receiver, not in GitHub. The timer runs **every hour at minute 30**, so the completed previous Dhaka day gets backed up around **00:30**, and failed uploads are retried in subsequent hours. `Persistent=true` catches missed timer activations after host downtime, but object verification and full restore drills are still necessary. Monitor `systemctl status r2-backup.service` on both hosts.

No scheduled job deletes original local files, encrypted spool files, Oracle log files or R2 objects.

## Required failover and integrity acceptance tests

1. Send a synthetic router syslog event with a unique test ID (after verifying the two action rules). Confirm it appears independently in Local A and Oracle B.
2. Stop Receiver A **only in an approved maintenance window**; confirm B still records new numbered synthetic events, health alerts fire for A, and A's return does not alter B's history.
3. Stop Receiver B and verify A. Restore B without touching customer traffic.
4. Block outbound R2 temporarily, confirm local original + compressed encrypted spool persists, reconnect and verify automatic retry; check Object Lock (wrong overwrite must fail).
5. Confirm both receivers have NTP, disk alerts at 80%, archive verification and restore, alert delivery even when one site is down.
6. Compare sample event IDs/time windows for gaps, duplicates and drift; do not claim 100% coverage from a healthy heartbeat alone.
7. Capture CGNAT translation tuples (private IP+port, public IP+port, protocol, UTC start/end) only with a **tested** correct exporter. PPPoE session counters and ordinary firewall 'new' messages are not sufficient BTRC-grade NAT/IPDR evidence.
8. Perform 2,000-subscriber load tests to size IOPS, bandwidth, R2 cost, event throughput and retention volume, before any live high-volume NAT log rule.

## Explicitly out of scope for this kit

- No modifications to the running JOS-R5 firewall, NAT, PPPoE profiles, ON/OFF scripts, cron scheduler, VPN, secrets or live router log actions.
- No existing ERP schema migrations, public logging endpoints, new inbound services in Cloudflare Workers, payment/webhook, R2 backup-bucket or Proxmox VM changes.
- No automatic 30-day cleanup, FIFO deletes, silent data purge, production log forwarding or real R2 uploads until separate receivers, storage and legal approval are in place.
- Files are a **starter implementation**, not a deployed, BTRC-certified complete HA service. The two independent receivers, source logging rules, immutable archive policy and monitoring alert delivery must be verified on real infrastructure.
