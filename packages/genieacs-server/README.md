# GenieACS server: first installation and ERP integration

This package prepares a dedicated TR-069 ACS for one ERP installation. It uses
the existing Collector action queue for daily service controls and the customer
router adapter for explicit connection checks, restart and supported Wi-Fi writes.
It does not install a TR-069 client into a router that lacks one.

The code and local verification are ready for a host pilot. An actual Oracle
installation, Docker/ARM64 acceptance, router enrollment, and a working ACS-to-CPE
connection-request path are separate acceptance gates. Do not label the server
live because this package or an ERP connector has been saved.

## What is installed

| Component | Exposure and purpose |
| --- | --- |
| MongoDB | Persistent named volumes; private internal network; authenticated root and separate application account; no published port. |
| GenieACS CWMP | Direct TLS on the configured host IPv4 and port. Authentication accepts only explicitly enrolled device IDs and unique passwords. |
| GenieACS NBI | Private container listener; no raw host port. Needed by the existing Collector adapter. |
| nginx NBI gateway | HTTP Basic authentication; numeric host loopback only. The Collector must run on this same host. |
| Seed job | Initializes only empty or already-owned storage, verifies authentication and application credentials before CWMP starts. |
| systemd | Fixed `jupiter-genieacs.service`, managed with the existing named Start/Stop/Restart operations after the updated Collector is installed. |

GenieACS UI and file-server processes are not started in this scope. Router
firmware downloads/upgrades are not enabled. The MongoDB database is dedicated
to this deployment; do not share the API credential across unrelated tenants.

## Runtime provenance

`images.lock.json` records official Docker multi-architecture manifest digests
for Node **22.23.5-bookworm-slim**, MongoDB **7.0.48-jammy**, and nginx
**1.30.8-trixie**, including independently checked Linux AMD64 and ARM64 child
manifests. Installation pulls by digest, not by a moving tag. The built app image
is then selected by its local SHA-256 image ID with pull disabled.

The official **GenieACS 1.2.16** npm tarball is verified against this SHA-256:

```text
9b404aa81b94bff39158ebfde0c3b5c795a8eb307cd8e334f301a151c0056352
```

It contains the prebuilt upstream service executables and its npm shrinkwrap.
The image uses `npm ci --omit=dev --ignore-scripts` against that lock. No globally
installed host Node/Mongo packages are needed. The first setup needs access to
the official image and npm registries; a bundled `genieacs.tgz` is reused after
verification. Later service starts use only the already prepared local images.

GenieACS's bundled Mongo driver is older than the selected Node runtime. Actual
Node 22 + MongoDB 7 + GenieACS authentication and Inform persistence passed in an
isolated native x86_64 smoke test; this is not a vendor certification or proof of
Oracle ARM64/Docker compatibility. The installation's real readiness checks are
mandatory. An ARM64 host must satisfy MongoDB's ARMv8.2-A requirements.

## Host prerequisites and configuration

Use the existing approved Ubuntu host installation. The package requires:

- Linux AMD64 or ARM64, systemd, Python 3, OpenSSL, Docker, and Compose 2.20+.
- A verified ACS DNS name/IP and a matching TLS certificate/private key that
  the test routers actually trust. The host firewall/Oracle ingress and routing
  must allow the intended CPE path. This installer does not change firewall or DNS.
- Available memory/disk matching the configured limits. Default pilot gates are
  2 GiB currently available memory and 8 GiB free disk. These are installation
  floors, not sizing or throughput certification for 10,000 routers.
- An approved, updated ERP/Collector release for subsequent lifecycle control.

Run the reviewed installer once in an authorized host management console. SSH
is not required. Do not run it through the ERP's unrelated Deploy Now operation.

From this package directory:

```sh
sudo python3 -I -B server.py --setup
```

The wizard asks for the existing ERP HTTPS origin, router-facing ACS HTTPS
origin including its port, existing certificate/key paths, host IPv4 bind
address, and a Collector-only loopback API port. It generates deployment identity
and passwords locally; no real host values or credentials are embedded in the
repository. The default bind is loopback, so external reachability requires the
operator to select the appropriate local interface deliberately.

For a reviewed noninteractive configuration, copy `config.example.json` to a
private root-owned file, replace every example value, generate a unique UUID,
and set mode `0600`. The example hostname is intentionally invalid. Check first:

```sh
python3 -I -B server.py --plan --config /absolute/private/config.json
sudo python3 -I -B server.py --preflight --config /absolute/private/config.json
sudo python3 -I -B server.py --setup --config /absolute/private/config.json
```

The setup sequence is resource/TLS/ownership validation, verified image and app
preparation, authenticated Mongo readiness, idempotent seed, then CWMP/NBI/proxy
startup. A failed seed never starts the frontends. The final check requires the
NBI gateway to deny anonymous access and accept the private credential on a
read-only query. Only a successful gate reports `ready: true`.

Certificates must be a usable unencrypted PEM pair, valid for the ACS hostname,
and valid for at least the next day. The actual router's CA trust is checked during
device acceptance. Secrets are under root-only `/etc/jupiter-genieacs`; individual
files are mounted read-only into the specific unprivileged container that needs
them. The read-only enrollment directory is traversable inside the container,
while its parent remains private on the host.

## Pair or refresh the existing Collector

An older node agent does not know the new `genieacs` target. Use the existing
Collector installer with its updated source and shared health helper. Preserve
an existing node identity, credential and unrelated policy settings.
Activate the matching ERP release before updating/pairing that agent: an older
ERP can reject its new target or CPE capability names. Preparing the ACS alone
does not authorize an ERP production release.

The existing one-time host preparation path is:

```sh
sudo python3 -I -B scripts/mikrotik/collector-node.py --prepare "$ERP_ORIGIN"
```

Run that from the reviewed repository or delivered bundle root, with
`ERP_ORIGIN` set to the exact approved HTTPS origin. On an already bound host,
the installer preserves its identity. On a new host, it prints the existing
pairing value to complete in **Network → Ubuntu Collector** with the installation
Super Admin/passkey. Treat that pairing output as private. Alternatively use the
existing online enrollment-token flow documented in
`docs/ubuntu-collector-operations.md`.

The ACS installer merges only an absent customer-router policy section. It
preserves every other setting and refuses a conflicting existing ACS policy.
If no node policy exists yet, it writes
`/etc/jupiter-genieacs/collector-policy-fragment.json` for the normal trusted
host setup. Run the same ACS setup after node preparation to perform the bounded
merge. It does not fabricate D1 node rows, rotate a node token, or broaden generic
host command permissions.

After real heartbeat and installed-target advertisement, the existing Collector
page shows **GenieACS · TR-069 server → Start / Stop / Restart**. Those controls
retain passkey, tenant, current-node, expiry and replay checks. A systemd lifecycle
receipt alone is not application or router readiness.
GenieACS server Start/Stop/Restart jobs have a 12.5-minute queue/ACK window to cover
cold startup and restart health gates; this does not change customer-router
command expiry or ordinary host/vault action windows. The independent node keeps
its existing heartbeat active while waiting for these service operations.

## Connect ERP and enroll a test device

1. Apply the existing reviewed customer-router release/migration separately; the
   feature remains OFF by default. This package does not deploy a Worker or migrate D1.
2. On the host, the private API connection details are in
   `/etc/jupiter-genieacs/erp-connector.private.json`. Transfer them through the
   existing protected **Settings → Network & Connectors** form; do not paste them
   into chat, logs, Git, screenshots or a public URL. Choose the Collector on this
   host. Its API URL is `http://127.0.0.1:<configured API port>`.
3. Verify the exact TP-Link/Tenda model, hardware and firmware support TR-069.
   Record the genuine manufacturer OUI, product class and serial. Use the exact
   GenieACS device ID encoding; do not guess a serial or copy another device's ID.
4. Generate a unique initial enrollment record on the trusted host:

```sh
sudo python3 -I -B /usr/local/lib/jupiter-genieacs/server.py --enroll VERIFIED_DEVICE_ID
```

5. The command reports a root-private file path containing that device's ACS URL,
   username and password. It does not print the password or apply router settings.
   Configure those values in the compatible test router using your existing
   authenticated management workflow. Existing records are never overwritten or
   silently rotated. The registry supports up to 10,000 IDs.
6. Bind the resulting ACS device to the expected customer inventory record and
   manufacturer/serial in Router Support. Run its explicit connection check.
7. Separately verify the authenticated **ACS → CPE connection request** path and
   an authorized restart. CPE → ACS Inform success does not prove this reverse
   path. Without it, GenieACS may return HTTP 202 for a later Inform; the current
   ERP executor cancels deferred tasks and reports the uncertain outcome.
8. Test Wi-Fi changes only after the device reports the exact configured parameter
   writable. A brand name alone does not establish a universal radio path.

Per-device authentication uses
`AUTH(DeviceID.ID, EXT("device-auth", "getPassword", DeviceID.ID))`.
The extension reads the root-managed registry on each new authentication lookup;
unknown, invalid or revoked records fail closed. An already authenticated session
has its own state and is not retroactively cancelled by changing the registry.
The unique username length must also be accepted by that model's firmware.

Initial enrollment is a trusted host/bootstrap operation in this package; a new
ERP credential-enrollment editor has not been implemented. Daily checks,
restart and supported Wi-Fi operations use the existing ERP adapter after pairing.

## Operation, capacity and data preservation

```sh
sudo python3 -I -B /usr/local/lib/jupiter-genieacs/server.py --status
```

This reports bounded container/health state and verifies loopback API access.
It sends no router command. Use ERP lifecycle controls for ordinary operations.
If the management connection is unavailable, an authorized host console can use
`systemctl start|stop|restart jupiter-genieacs.service`.

Stopping the service stops containers without deleting them or either database
volume. The independent Collector agent stays running. Logs are size bounded;
raw debug dumps and NBI access logging are disabled. API writes are not retried
by the nginx proxy.

The existing ERP defaults to two concurrent customer-router jobs per node and
bounded batch/lease windows. These limit commands, not TR-069 background Inform
traffic. Configure and stagger each supported model's Inform interval and measure
the actual host's memory, session rate, response latency and storage before fleet
expansion. Inform age must also fit the Collector's freshness policy. A 10,000-row
inventory or enrollment limit is not a simultaneous-session performance claim.

This first-install package deliberately refuses a different installer revision
or deployment identity over existing storage. It does not automatically update
MongoDB, replace another ACS, restore a database, or claim automatic HA/rollback.
Use the existing reviewed maintenance/recovery process for upgrades. Before an
upgrade, preserve the ACS volumes **and** `/etc/jupiter-genieacs` secrets/identity
together in an encrypted host backup and verify an isolated restoration. The
existing D1-only backup does not by itself back up this MongoDB database. TLS
renewal must preserve the hostname, update the protected mounted material, and
restart CWMP through reviewed maintenance; it is not silently automated here.

## Verification commands

From the repository root:

```sh
npm run test:genieacs-server
npm run test:customer-router-support
npm run typecheck
```

The installer tests use temporary fixtures and mocked host mutations. Runtime
tests exercise ownership, least privilege, credential preservation, TLS, per-device
authentication, revocation, bounds and failure redaction. A separate real local
Node22/Mongo7/GenieACS smoke test covers authentication and an actual synthetic
CWMP Inform. The UI was rendered at desktop/mobile sizes in Light/Dark modes.
Those results do not mean this server has been installed on Oracle.

## Primary references and distribution

- [GenieACS installation](https://docs.genieacs.com/en/stable/installation-guide.html)
- [CPE authentication](https://docs.genieacs.com/en/stable/cpe-authentication.html)
- [Extensions](https://docs.genieacs.com/en/stable/extensions.html)
- [API response and task semantics](https://docs.genieacs.com/en/stable/api-reference.html)
- [Exact upstream source](https://github.com/genieacs/genieacs/tree/38e9dfd0e6dcac51087d11040784fda76ad2460a)
- [MongoDB compatibility](https://www.mongodb.com/docs/drivers/compatibility/)
- [Official Docker image metadata](https://github.com/docker-library/official-images/tree/master/library)
- [TP-Link supported model/version list](https://www.tp-link.com/sg/support/faq/2932/)

GenieACS is distributed unmodified from its official package, which includes
its AGPL-3.0 license; its corresponding source is linked above. Dependency
licenses remain with their upstream packages. This repository's launcher,
configuration and integration do not change the upstream product's licensing.
