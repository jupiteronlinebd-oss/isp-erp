# Direct Oracle ERP release

The Oracle timer checks the repository origin configured in `/opt/jupiterbd/isp-erp` every minute. The owner checkout and running Collector are independent of the disposable QA checkout. The timer and the Super Admin **Deploy Now** button take the same host lock. The QA account fetches the exact main commit, installs the locked dependencies, runs typecheck, the regression entrypoints and a production web build. Checks that require the compiled Worker or browser assets run after the build. The publisher rechecks main and performs one live Wrangler deployment using the built configuration and existing production variables. The release receipt is the matching SHA from the ERP domain.

## First installation

Pass the public Cloudflare account ID as `install.sh COMMIT --account-id ACCOUNT_ID` to skip entering it at the terminal. The installer displays the chosen account and prompts privately for any missing tokens.

Install the reviewed release on the host using the existing privileged installer. For a private repository, the timer needs a GitHub contents-read credential. If the installer must advance main after QA, the owner checkout also needs push access. Installing a commit already on main only requires read access to GitHub. The publisher needs Worker deployment, Worker settings read and D1 read access. The separate schema service needs permission to export, read and edit the production D1 database. The installer accepts a separate root-owned mode-0600 credential at `/etc/jupiter-oracle-deploy/d1-migration-token` or uses the existing deployment credential with its granted scopes. The QA account receives only the GitHub read credential.

The host needs the project's Node 22 runtime (22.23 or compatible), npm, Python 3.11+, systemd/polkit, Git, curl, flock and the system libraries for Chromium. The Ubuntu installer provisions python3-venv if needed. The QA service installs the pinned schema-test wheels into its own virtual environment and runs the white-label schema check first in the regression phase. The remaining Linux checks use python3-pexpect, qemu-system-x86_64, qemu-img, netcat, OpenSSL and the installation's checksum-verified, read-only x86 RouterOS 7.24.5 test image and manifest at `/usr/local/share/mikrotik-chr/chr-arm64-clean.qcow2` and its adjacent `.json`. The live CHR disk is never a fixture. The QA user needs read and traversal access to the clean image and to the owner checkout's Git configuration. Source files, caches and the browser install consume local disk.

Enter the printed **public pairing ID** in **Network → Ubuntu Collector**, select the correct POP and confirm with the Super Admin passkey. The node keeps its bearer locally. Already-enrolled hosts retain their identity. Other VPS nodes use the existing expiring enrollment-token flow. Logged stage and test names go into the immutable ERP host audit with a per-event identity. If the ERP is temporarily unreachable, the node replays its local release records. Each producer retains the latest 4,096 records. Full process output is available in the VPS journal; the ERP displays release stages and failed test names.

## Production prerequisites and recovery

After exact-commit Oracle QA, the timer checks the live binding, release ancestry and historical migration files. Its `jupiter-oracle-schema.service` verifies that the qualified commit contains exactly the installed, reviewed migration files. The fixed release order is:

1. `2026-11-29-staff-session-d1-authority.sql`
2. `2026-11-29-staff-passkey-recovery.sql`
3. `2026-12-09-collector-host-control.sql`
4. `2026-12-02-collector-automation.sql`
5. `2026-12-02-mikrotik-agent-operations.sql`

The two additions are pinned in the trusted installer, preflight and schema planner. They add the automatic-backup/host-alert storage and typed MikroTik operation/session metadata; they do not enable schedules, alerts or router operations. The installer checks the committed bytes before replacing installed release tools. The schema service also compares every reviewed SQL file in the qualified commit against the root-installed bundle. Unreviewed pending SQL, changed historical migrations, incompatible parent tables, conflicting object definitions and duplicate unresolved host alerts hold the release. See the login and recovery acceptance steps in [Ubuntu Collector operations](../../docs/ubuntu-collector-operations.md).

| Added migration | Reviewed SHA-256 |
| --- | --- |
| `2026-12-02-collector-automation.sql` | `f03b7d3ed99e8f86b9e56be8c62513e7a723a928d2e253626b0e292a0caaefea` |
| `2026-12-02-mikrotik-agent-operations.sql` | `692ca298c050a524828bed775535e6fc5ce91c859fb39a67fee731aaab7943bd` |

When changes are required, the service exports D1, encrypts and decrypts the export, verifies its digest, restores it into an isolated SQLite database and rehearses the plan twice on a second copy. It saves the encrypted snapshot and restore receipt under `/var/lib/jupiter-oracle-schema/`. Preserve the root-only `/etc/jupiter-oracle-deploy/schema-backup-key` in the installation's recovery storage. The service records a fresh Time Travel bookmark and submission intent before sending the reviewed schema changes and ledger inserts together as one D1 batch. It verifies the ledger and object definitions after the write. An already-migrated database skips the export and write.

The publisher rechecks the live revision and GitHub main before the single Wrangler upload. A failed prerequisite is checked again after an hour. Following a definite D1 write authorization denial, the same credential has a 24-hour export backoff. QA failures wait for a new commit or a passkey-confirmed manual retry. A lost response is reconciled against the schema or live release header before any repeat submission. For an unresolved D1 submission, use the private receipt, the pre-DDL bookmark and the current migration ledger to establish the result before clearing the hold.

The host executes the root-installed supervisor under `/usr/local/lib/jupiter-oracle-deploy`. On hosts running an older supervisor, updating main delivers application source to QA. Activating a changed supervisor, polkit rule or systemd unit requires the trusted host installer. The publisher and QA accounts cannot replace those files.

## Activate this reviewed bundle on Ubuntu

An existing authorized owner terminal on the Ubuntu host must run the trusted installer. Updating main or pressing **Deploy Now** does not replace the privileged migration bundle. There is no Collector action that runs an arbitrary installer as root. The following command uses the existing `/opt/jupiterbd/isp-erp` checkout and its owner credentials; it fetches over HTTPS and does not check out, reset, stash or discard the owner's work. Replace `REPLACE_WITH_APPROVED_40_HEX_SHA` with the final reviewed commit that includes this release-lane update. The earlier application-only candidate is not sufficient.

```bash
(
  set -Eeuo pipefail
  release_repo=/opt/jupiterbd/isp-erp
  release_sha=REPLACE_WITH_APPROVED_40_HEX_SHA
  release_ref=refs/heads/feat/collector-network-completion-20261202
  release_url=https://github.com/jupiteronlinebd-oss/isp-erp.git
  release_account=4cef4754dcb4078128b3ce8bc10269a8
  [[ $release_sha =~ ^[0-9a-f]{40}$ ]]
  [[ $(git -C "$release_repo" rev-parse --is-inside-work-tree) == true ]]
  git -C "$release_repo" -c protocol.allow=never -c protocol.https.allow=always \
    fetch --no-tags "$release_url" refs/heads/main
  release_main=$(git -C "$release_repo" rev-parse --verify 'FETCH_HEAD^{commit}')
  git -C "$release_repo" -c protocol.allow=never -c protocol.https.allow=always \
    fetch --no-tags "$release_url" "$release_ref"
  [[ $(git -C "$release_repo" rev-parse --verify 'FETCH_HEAD^{commit}') == "$release_sha" ]]
  git -C "$release_repo" merge-base --is-ancestor "$release_main" "$release_sha"
  release_dir=$(mktemp -d /tmp/jupiter-oracle-release.XXXXXXXX)
  trap 'rm -rf -- "$release_dir"' EXIT
  chmod 0700 "$release_dir"
  git -C "$release_repo" archive --format=tar "$release_sha" | tar -xf - -C "$release_dir"
  sudo bash "$release_dir/scripts/oracle-deploy/install.sh" "$release_sha" --account-id "$release_account"
)
```

Review the exact commit before this privileged step. The installer preserves existing credentials, serializes against the release service, installs the fixed root-owned bundle and retains the existing service identities and permissions. When the candidate is ahead of main, it runs exact-commit isolated Oracle QA before attempting a normal fast-forward push through the checkout owner's configured Git origin. GitHub branch protection remains in force; a protected or diverged main must be resolved through the authorized review/merge process. When the candidate is already main, the timer still requires exact-commit QA and the schema gates before publication. The activation command does not establish a remote shell or use the PowerShell bootstrap.

Confirm activation and release from the local journal and receipts: `journalctl -u jupiter-oracle-qa.service -u jupiter-oracle-schema.service -u jupiter-oracle-deploy.service`, the installed `/usr/local/lib/jupiter-oracle-deploy/baseline`, and `/var/lib/jupiter-oracle-{qa,publish}/events.db`. A running timer or successful installer is not a publish receipt. Completion requires a matching `X-Jupiter-Release-Sha` response from `https://erp.jupiterbd.net/api/dashboard` and successful schema verification. The existing manual service, `jupiter-oracle-deploy-now.service`, can request another qualified main release but cannot activate this bundle.

The host installer installs the existing offline vault timer and notification bridge when their private configuration is already provisioned. Diagnostics use the node's approved network ranges, and TCP checks use only the selected registered device's management port. Container actions use pinned local images and internal bridges declared in the node's local policy. Vault credentials, decryption identity, approved diagnostic networks, container images, and a paired SMS/WhatsApp device are installation-specific. Follow the linked Collector guide for provisioning and acceptance.

### Exact-SHA source recovery (optional private R2)

The existing supervisor qualifies a pinned SHA even if GitHub's fetch fails: first the disposable Oracle QA Git object cache, then the owner checkout, and then an optional private R2 Git bundle. A successful upstream response for a different SHA is a hard conflict. An outage during discovery allows at most one automatic offline QA attempt for the previously pinned request (manual retry remains available); it never discovers a new release from a cache or starts schema/publish operations. Normal GitHub main rechecks, all QA, migration, health and production activation gates remain mandatory.

R2 is optional and disabled until the reviewed host installer and an authorized host operator provision the QA service's root-owned systemd drop-in:

- `Environment=JUPITER_RELEASE_R2_ENDPOINT=https://<private-account-S3-endpoint>` (actual configured HTTPS endpoint, no path).
- `Environment=JUPITER_RELEASE_R2_BUCKET=<dedicated-private-source-bucket>`.
- `Environment=JUPITER_RELEASE_R2_MAX_BYTES=<approved-size-limit-in-bytes>` (positive, no greater than 1 GiB).
- `LoadCredential=release-r2-read:/etc/jupiter-oracle-deploy/release-r2-read` (two lines, bucket-scoped read-only S3 key and secret, stored privately; do not grant QA the production deployment token).
- A trusted source-only mirror producer, separate from the QA and deployment identities, must upload the exact Git bundle with the candidate at `HEAD`, including all prerequisite history, at `releases/<40-hex-commit>.bundle`. The producer must verify the approved upstream SHA first, enforce storage/retention limits, avoid duplicate uploads, and use separate bucket-scoped write credentials. For a verified local checkout at the exact requested HEAD, use `git bundle create <temporary-private-file> HEAD` and verify the bundle head before transferring it. Never upload working-tree files, database snapshots, credential directories or customer documents into the source bucket. Do not enable public access. The optional source-only mirror service and timer below implement the producer. Host credential provisioning and actual service acceptance are still required.

An R2 bundle is accepted only if its advertised HEAD matches the pinned SHA, bundle verification and Git fetch fsck pass, the installed baseline is its ancestor, and the imported Git objects pass fsck. If R2 is not provisioned, missing, oversized, inconsistent or unavailable, recovery fails closed. Cloudflare-managed Builds still require their provider-managed checkout before invoking the build command; this is an Oracle recovery path, not a change to that service.

Run `bash scripts/test-oracle-source-failover.sh` to exercise real synthetic Git repositories and a mocked R2 transport, with no production access. Verify the actual host service and private R2 download separately before acceptance. An offline qualification is not permission to deploy.

### Optional source mirror service

The reviewed installer copies the isolated `jupiter-oracle-source-mirror.service` and timer and the root-installed mirror script. It does not automatically enable the timer or create credentials. This prevents an unreviewed paid-storage or credential change. A trusted operator must verify account-wide R2 capacity, ensure there is exactly one mirror writer, review committed source/history for secrets, and privately provision the root-owned mode-0600 `/etc/jupiter-oracle-deploy/source-mirror.conf` with these settings:

```
JUPITER_RELEASE_ORIGIN=https://github.com/<owner>/<repo>.git
JUPITER_RELEASE_R2_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
JUPITER_RELEASE_R2_BUCKET=<dedicated-private-source-bucket>
JUPITER_RELEASE_R2_MAX_BYTES=<positive approved byte limit at most 268435456>
```

Place the two-line bucket-scoped R2 read/write S3 credentials (access key then secret key) at `/etc/jupiter-oracle-deploy/release-r2-write` (root:root 0600). The existing QA read-only credential and drop-in remain separate. Never use the production deployment credential or share credentials in chat. Review the dedicated bucket rotation policy: retain the current verified object and two newest older bundles, with at most four objects during recovery; each object is at most 256 MiB, so this dedicated writer uses at most 1 GiB of bundle storage. Only exact-SHA source bundle keys in the dedicated bucket are rotated after successful readback verification; a failed readback cannot delete older backups. Other prefixes and all application/customer backups are untouched. Unknown, oversized or incomplete listings hold the mirror. A previous ambiguous PUT is reconciled by exact-SHA readback; creation is conditional and never overwrites an existing key. If full, hold rather than exceeding the cap.

After installing the reviewed tools and provisioning the private configuration, run `systemctl daemon-reload`, `systemctl start jupiter-oracle-source-mirror.service`, inspect its journal and verify the exact R2 bundle using the independent QA identity. Only then enable `jupiter-oracle-source-mirror.timer` for 30-minute source checks. This service cannot deploy or modify production data and does not run candidate source. A source mirror is not a qualified application release. Normal release discovery and activation still require fresh GitHub main verification; no DNS outage bypass of the production gates. Run `bash scripts/test-oracle-source-mirror.sh` for local synthetic Git and mocked S3 tests, and separately verify real S3 read/write/rotation on the authorized host.
