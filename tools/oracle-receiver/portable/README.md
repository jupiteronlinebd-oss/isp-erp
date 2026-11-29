# JupiterBD private log receiver — portable source kit

This bundle contains the canonical Oracle receiver, not another log format or
a separate implementation. It collects authenticated HTTPS-proxied HTTP
`POST /ingest` objects and durably commits them to an installation-local SQLite
database in WAL mode. It is not a native syslog listener. Keep the existing
BTRC rsyslog kit or its approved forwarder for native RouterOS streams.

## Private installation

- Windows and Ubuntu launchers require an installed Python 3.12+ interpreter;
  the Docker option uses its Python runtime image. This source kit is **not** a
  bundled standalone executable or OS service. Configure Task Scheduler, a
  service manager or equivalent under a restricted service identity before
  claiming always-on operation. Docker supplies a restart policy.
- For native launch, set `COLLECTOR_DB_PATH` to an **absolute** filename in the
  existing, service-owned local HDD directory and set `COLLECTOR_BIND_PORT`.
  Launch via `bash start-ubuntu.sh` or `start-windows.ps1` from a trusted,
  approved copy. These launchers bind loopback only.
- Docker: set `COLLECTOR_DATA_DIR` to the existing, service-owned **absolute**
  local HDD directory; set `COLLECTOR_BIND_PORT`. Docker will refuse to create a
  nonexistent host directory. Confirm the filesystem is actually mounted
  before starting. `docker compose config -q` validates without printing
  credentials. Start only after verifying the intended mount and trust policy.
- Inject a distinct strong `COLLECTOR_TOKEN` per receiver from a protected
  environment; never embed it in configuration attached to tickets or in
  command-line arguments. Keep each tenant in its own separately credentialed
  instance, storage directory and access policy. Terminate TLS at an approved
  private TLS proxy or authenticated tunnel; do not expose the plain HTTP
  listener to the network or trust arbitrary sources. Run behind proxy request
  and rate limits. Protect the disk and backups with host encryption and access
  controls; the receiver database itself is not encrypted.
- Optionally set `COLLECTOR_MIN_FREE_BYTES` to the site-approved reserve. Under
  reserve, committed identical retries can still be acknowledged; new data is
  rejected with retryable HTTP 503. No automatic retention, truncation or
  deletion is added. Reserve is a best-effort volume check, not a filesystem
  quota or substitute for capacity alarms.
- A deliberate location switch is operator-maintained. Stop traffic or route
  it to the already-qualified secondary; verify an isolated SQLite backup,
  including checkpoint/sidecar correctness, before copying or changing the
  mount. Do not point a second receiver at the same DB or put SQLite on an
  unsafe shared filesystem. Verify readiness and an authorized replay before
  returning the receiver to service. This setting never migrates old records.

## Health, failover and limits

`GET /health` checks process liveness. Authenticated `GET /ready` returns 200
only when the configured database is readable and has the configured storage
reserve; 503 means do not send new traffic to that sink. Use both in your
existing health monitor and treat timeout/non-200 as a signal. Do not use
unauthenticated `/health` alone as proof of storage. The response returns no
file path, token, logs or subscriber data. It does not attempt a write.

Use independent primary/secondary receivers with separate local volumes and
approved replication or dual delivery; preserve immutable event IDs across
sender retries. Acceptance requires checking both receivers independently,
simulating loss of either, replaying duplicates and reconciling continuity
before trusting failover. Existing ERP DNSB/BTRC configuration draft controls
do not provision or activate a sink. This kit does not automate failover,
outage notifications, replication, legally approved retention, or compliance
certification. Do not enable live forwarding or R2 backups based on this
download alone.
