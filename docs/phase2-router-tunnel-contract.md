# Phase 2 router tunnel setup and remaining host activation

## Verified scope

The ERP now has an authenticated, router-scoped setup workspace for WireGuard,
L2TP/IPsec, SSTP and OpenVPN. The workspace saves encrypted client configuration,
reserves a private address, verifies a typed server receipt, and can issue a
short-lived one-use RouterOS import command. The existing Agent 1.24 installers,
scheduled scripts, Oracle collection/batching, customer duration controls and
payment files are not part of this change.

The existing `settings` table stores tenant-hashed pool, profile and lease keys.
Atomic D1 batches and expected-value comparisons fence concurrent reservations
and edits. A pool with live reservations cannot be silently replaced. The IPAM
subnet registry is checked before a pool is accepted; existing IPAM rows are
never changed. No DDL or release-time migration is needed.

Client material uses the existing AES-256-GCM/HKDF vault with an additional AAD
purpose, `tunnel:<generation UUID>`. Tenant, immutable router creation identity
and generation must all match on decryption. Existing v1 and v2 API credential
envelopes retain their previous behavior. API responses and audit records contain
configuration metadata and public keys only, never private keys, passwords,
ciphertext or a reusable installer token.

`scripts/test-mikrotik-tunnel.cjs` exercises the actual HTTP handlers, SQLite
transactions and WebCrypto. It covers simultaneous allocation, tenant/router and
generation separation, hidden modes, absent capabilities, foreign/stale receipts,
ambiguous dispatch, token scoping/replay, changed hardware identity and secret-free
audit records. Only the staff session and internal provisioner are synthetic.

The historical `scripts/test-mikrotik-tunnel-chr.py` run completed at
`2026-12-03T03:44:37Z`, as recorded in
[the native tunnel receipt](phase2-tunnel-native-receipt.json). It reused the
established disposable CHR factory and bounded serial transport. On RouterOS
**7.24.5**, two isolated guests passed:

- Exact generated imports and repeated imports for all four protocols.
- Real WireGuard, L2TP/IPsec, SSTP and OpenVPN private tunnel pings.
- Enabled certificate validation for SSTP and OpenVPN.
- Foreign hardware rejection before interface creation.
- Stable interface counts and unchanged pre-existing script/scheduler sentinels.

That native pass found that SSTP does not accept `use-peer-dns`. The corrected
generator applies that parameter only to the L2TP and OpenVPN clients, and the
historical complete native rerun passed. The expanded resume cases for unknown
hardware bootstrap, explicit OpenVPN target rejection and password-TLS onboarding
remain pending Oracle; the historical receipt does not certify those later
changes. The test never calls a production router or installs host software. It
does **not** establish that a production VPN service exists.

## Current production limitation

The registered backend currently advertises fixed collector/CHR service control
and diagnostics, with no VPN provisioning capability. The pinned Oracle host
controller provides read-only API/SNMP observations and fixed approved service
jobs. It is not a privileged VPN/network configuration service.

The optional `ROUTER_TUNNEL_PROVISIONER` binding is therefore **not configured or
claimed active**. The ERP can save a draft and reserve its private address, while
server activation and installer generation accurately remain unavailable. The
application never substitutes an unrelated root job, remote shell, arbitrary
command, inferred success or fabricated connected state.

A Cloudflare Worker does not gain a route to an RFC1918 address merely because a
router has a tunnel. A real registered gateway must supply the approved reachable
API/API-SSL/HTTPS/SNMP path. Existing Modes & Priorities continues to select among
the configured reachable endpoints. The current endpoint model has a single
native endpoint per API/API-SSL mode and a separate `tunnel_rest` HTTPS route;
transparent direct/private alternatives for every adapter remain part of the
gateway integration, not a property of this setup form.

The resumed installer supports a new NAT-only router before hardware identity
has been observed. Its administrator-authorized, short-lived one-use ticket is
scoped to the installation, tenant, router, creation identity and tunnel
generation. A previously confirmed hardware identity remains pinned. Adding,
removing or changing that pin after ticket issuance requires a fresh ticket.
Bootstrap does not create an identity observation or bypass the existing
management credential and customer-operation checks. No source-IP lock is
introduced.

## Typed internal provisioner contract

Provisioning uses either the existing deployment-owned service binding or the
new signed Oracle HTTP bridge configured by the installation secret
`ROUTER_TUNNEL_BRIDGE_CONFIG`. The service binding remains preferred when both are
present. A browser user cannot supply a control URL, replace signing keys, select
a root command or submit a RouterOS program. The Worker resolves tenant/router
authority before calling the service. The provisioner independently authorizes
the trusted caller and the registered tenant/host assignment; a posted
`tenantId` alone is not authentication.

The provider receives an HTTPS `POST` to the following paths. All responses are
bounded JSON, with redirects rejected. The service-binding form uses the
installation origin. The signed bridge uses only its deployment-assigned HTTPS
origin and verifies the host signature before returning a provider response.

| Path | Required request context | Required result |
| --- | --- | --- |
| `/v1/router-tunnels/capabilities` | `schemaVersion: 1`, server-resolved `tenantId`, `routerId` | Same scope, `protocols`, `idempotent: true`, fresh `checkedAt`; approved listener and public CA metadata when independently verified |
| `/v1/router-tunnels/enrollment` | Exact schema/tenant/router/profile/generation, L2TP protocol, endpoint/1701 and assigned pool | Same exact scope, installed `ipsecSecret` and fresh `checkedAt`, over the signed private channel only; no peer/address allocation |
| `/v1/router-tunnels/prepare` | Scope plus `profileId`, immutable request `generation`, configured `pool`, reserved `address`, validated `config`, immutable observed `routerOsVersion: string \| null`; unknown OpenVPN requires a separate explicit compatibility target | Matching typed receipt after actual server readback |
| `/v1/router-tunnels/status` | Same scope, profile/generation/configuration and reserved address | Fresh, independently observed typed receipt |
| `/v1/router-tunnels/retire` | Same exact profile/generation/address/configuration, after explicit operator disconnect confirmation | Matching native absence proof; only then may that generation's address lease be released |

A WireGuard prepare request carries only `clientPublicKey`; the client's private
key is never sent to the server provisioner. PPP-based protocols carry their
specific encrypted-at-rest account material over the trusted service channel.
It must never appear in provider logs, errors, generic job output or diagnostics.

A receipt has these fields:

```ts
type TunnelReceipt = {
  tenantId: string;
  routerId: number;
  generation: string;
  address: string;
  protocol: "wireguard" | "l2tp" | "sstp" | "openvpn";
  state: "server_ready" | "connected" | "failed";
  checkedAt: string;
  code: string; // Bounded non-secret reason code.
  transports: ("api" | "api_ssl" | "direct_rest" | "snmp")[];
};
```

Every scope field and the reserved address must match exactly. A receipt older
than 90 seconds is not current connection evidence. `server_ready` means the
server-side peer/account is verified; it does not mean the router connected.
`connected` requires actual authenticated tunnel/session evidence. A save, job
claim, script download or public IP observation must never become `connected`.
The service may advertise a management transport only after verifying its real
gateway route and adapter, with SNMP remaining read-only.

Prepare operations must be idempotent by tenant/router/generation. The ERP records
the dispatch before calling the service. An ambiguous result becomes
`unconfirmed`; it is reconciled by status, never replayed as another mutation.
An existing dispatched peer requires the backend's reviewed retirement workflow
before configuration replacement. Address reservations remain protected until
that retirement is independently verified.

## One-line import boundary

The authenticated operator requests a ticket only after a fresh matching server
receipt. Any known hardware identity is pinned; an unseen router uses the scoped
bootstrap path. The ticket is random, stored only as a
SHA-256 hash, scoped to the exact profile/router/generation and expires after ten
minutes. It appears in the download's `Authorization` header, never in the URL.

The setup view returns explicit `mayEdit` and `mayInstall` capabilities from the
current staff, router/location grants and global/role visibility overrides.
`action.edit` OFF rejects every mutation, including provisioning/status writes;
`action.installer` OFF rejects ticket creation. The UI removes those controls
entirely and clears any displayed ticket when the capabilities are withdrawn.
Missing capabilities fail closed during a staggered deployment.

The machine endpoint checks the installation, active router, workspace feature,
global/role visibility, per-router tunnel mode, ticket, current router creation
identity and unchanged hardware-pin state. Tickets also record their
issuing staff ID and issue time. Redemption rechecks that account's active/login
status, credential revocation time, current permissions, router/location write
grant and both edit/installer visibility controls. No browser session or source
IP binding is required on the MikroTik. Tickets without issuer metadata require
regeneration. The endpoint atomically consumes the ticket before
returning the source with `private, no-store`. A consumed/expired ticket requires
a fresh operator-issued command; it cannot be replayed for another router.

The one-line command uses `check-certificate=yes`, fetches a small temporary
`.rsc`, imports it, and removes the file. No new RouterOS scheduled script is
created. The import rechecks a known hardware identity before any write, validates
the actual local RouterOS version, and changes only the explicitly selected
tunnel interface and its owned peer/address/routes.
An interface name owned by another configuration is rejected. It does not change
the default route, NAT, firewall, management service permissions or an existing
Agent program. Only configured private management CIDRs are routed.

## Protocol compatibility and operational limits

| Protocol | Generated behavior | Verification limit |
| --- | --- | --- |
| WireGuard | v7 guard, generated per-router X25519 keypair, configured server public key/endpoint/UDP port, configurable NAT keepalive | Native 7.24.5 handshake passed; v6 has no WireGuard |
| L2TP/IPsec | IPsec required by server contract, client `use-ipsec=yes`, MSCHAPv2, no default route or peer DNS | Native 7.24.5 handshake passed; RouterOS client uses UDP 1701; some server implementations cannot handle several clients behind one NAT |
| SSTP | TLS 1.2, CA/hostname verification, MSCHAPv2, configurable port, optional installed client certificate | Native 7.24.5 handshake passed; no unsupported `use-peer-dns` parameter |
| OpenVPN | TCP, TLS 1.2 and server certificate verification; v7 AES256-CBC/SHA256; v6 AES256/SHA1 HMAC compatibility branch; unique username/password, optional explicitly selected client certificate | The earlier certificate path passed a native 7.24.5 handshake. The new password-TLS/bootstrap cases await Oracle; no v6 guest has been natively certified. |

OpenVPN uses the legacy-compatible maximum of 27 username characters and 233
password characters. The selected compatibility branch must match the installed
listener's actual HMAC setting. The explicit legacy `routeros6` branch uses SHA1
and accepts an actual v6 or v7 client; the modern `routeros7` branch uses SHA256
and rejects an actual v6 client. Existing modern profiles are not silently
changed. That selection is never recorded as an observed version. Server TLS,
hostname and CA verification remain enabled. The copied one-line command imports
the explicitly enrolled ERP CA before fetching its scoped script; that script
imports the approved VPN CA before creating an SSTP/OpenVPN client. Matching
certificate names are retained and conflicting existing certificates are
refused. A client certificate is required only when selected.

The new Oracle OpenVPN assignment may explicitly enable `allowPasswordTls`.
Only then does a blank client certificate permit unique per-router password
authentication over strictly verified server TLS. A selected certificate retains
the trusted-CA and exact client-CN requirement, even when password TLS is enabled.
Existing certificate profiles never silently fall back. This permits routine
password-TLS router onboarding through the ERP without a per-router root mapping.

Official references consulted:

- [MikroTik WireGuard](https://manual.mikrotik.com/docs/virtual-private-networks/wireguard/)
- [MikroTik L2TP, including IPsec and shared-NAT limits](https://manual.mikrotik.com/docs/virtual-private-networks/l2tp/)
- [MikroTik SSTP properties](https://help.mikrotik.com/docs/spaces/ROS/pages/2031645/SSTP)
- [MikroTik OpenVPN properties and limits](https://help.mikrotik.com/docs/spaces/ROS/pages/2031655/OpenVPN)
- [OpenVPN 2.6 client certificate and password authentication modes](https://openvpn.net/community-docs/community-articles/openvpn-2-6-manual/)

The current official manual describes current RouterOS. Legacy version-specific
behavior still needs an approved v6 image/device acceptance run before being
reported as verified.

## Reviewable host activation plan

1. Select the tenant-approved existing or new backend and its normal signed
   installation/bootstrap path. Record supported OS/architecture, verified
   package manifests, existing VPN services and rollback state. Do not alter the
   pinned publisher, approved collector action set or Oracle batching.
2. Install a reviewed narrowly scoped VPN helper with a fixed typed interface,
   not a shell-command endpoint. WireGuard, L2TP/IPsec, SSTP and OpenVPN backends
   need their real supported packages/services, system privileges and certificate
   lifecycle. Ports, listen addresses, server keys, pools and gateway settings
   must come from that installation's approved configuration, not repository
   constants.
3. Enforce independent service authentication and tenant/host/router ownership.
   Use separate routing tables/namespaces or another verified equivalent where
   tenants choose overlapping private pools. Ensure one tenant's peer cannot
   reach another tenant's management network. Preserve optional IP binding off
   by default; public/NAT source addresses are not identity.
4. Implement durable generation-idempotent prepare/status/retirement operations,
   atomic configuration validation/readback, least privilege, secrets redaction,
   health-gated activation and rollback. Advertise only installed, verified
   protocol capabilities. Confirm an existing peer cannot be overwritten by a
   foreign tenant or a stale request.
5. Implement the real authenticated management gateway paths for API, API-SSL,
   HTTPS REST and read-only SNMP. Preserve TLS and destination identity, saved
   priority rules, and the existing rule against mutation replay after an
   ambiguous write. Test direct-to-private failover and recovery on each supported
   adapter before advertising automatic failover.
6. Connect the approved service binding only after those checks. Use a disposable
   tenant/router first, prove fresh matching receipts and tunnel traffic, verify
   revocation/retirement and restore, then allow the operator to activate selected
   production router profiles from the UI. Daily operations use the ERP; no
   recurring SSH workflow is introduced.

This plan identifies the remaining privileged installation and integration work.
It is not an installation receipt, a fabricated service capability or permission
to execute unreviewed host/root commands.

## Selected Oracle add-on and read-only prerequisite collection

The owner has now selected the existing `jupiterbd-oracle` host for a **new,
separate VPN server**, authorizing its implementation and installation. The
current tools cannot execute the required privileged bootstrap, and the fixed
collector jobs do not provide that capability. This is an access and host-facts
limitation, not a request for renewed general installation approval. The accepted
publisher, collector batching, Agent 1.24 and existing router programs remain
unchanged.

The selected native Linux design is kernel WireGuard, standard OpenVPN, and
accel-ppp for L2TP/SSTP with strongSwan providing L2TP transport IPsec. Each
tenant requires an isolated network namespace and authenticated management
gateway. The current owner installation gets its own namespace. Additional
tenants need explicit listener/public-endpoint mappings and isolated routing;
overlapping private pools must never be attached to one shared routing table.
The host component will accept typed, scope-bound prepare/status/retirement and
management requests, not shell commands or user-provided daemon configurations.
Signatures, timestamps, nonce replay rejection and durable request generations
must be verified independently at the host.

This selection follows upstream capabilities: accel-ppp documents per-user
address assignment through `chap-secrets` and PEM certificate/key inputs for
SSTP. Its upstream Ubuntu installation instructions describe building a package;
they do not establish an available reviewed Ubuntu 24.04 ARM64 binary. An exact
source revision and checksum-verified ARM64 package must therefore be reviewed
before installation. The add-on must not build unpinned `master`, install host
packages during normal QA, disable TLS verification, or treat a package name as
proof of protocol readiness.

`tools/router-tunnel-host/preflight.py` is a complete **read-only prerequisite
collector**, not the server installer. Run the reviewed exact revision from an
authorized terminal on the selected Oracle host. It needs no sudo. By default
it prints JSON and writes no file. It reports only OS/architecture/kernel
indicators, relevant package versions and local package-cache candidates,
bounded interface/routes/listeners, namespace names, and fixed service states.
It does not read daemon configurations, keys, process command lines, cloud
metadata credentials or customer data, and does not make external requests.
Unavailable observations stay unknown.

Optional arguments let the owner check the intended private pool and listener
ports (`--pool CIDR`, repeatable `--port tcp:PORT` / `--port udp:PORT`). They do
not configure or probe those values. `--certificate /absolute/public.pem`
returns public identity, fingerprint and validity only; it does not certify the
chain or hostname. A reviewed local accel-ppp `.deb` can be inspected with paired
`--accel-package /absolute/package.deb` and `--accel-sha256 EXPECTED_SHA256`.
No package is installed. `--output /absolute/new-report.json` is optional and
creates only a new mode-0600 file, refusing existing files and symlinks.

The host report is needed to finalize the real one-time bootstrap: actual
Ubuntu/kernel and package compatibility, available resources, unoccupied
listeners, an unused private pool, current host firewall ownership, Oracle cloud
ingress/NAT mapping, and a trusted server certificate for the chosen endpoint.
Host listener absence does not establish public reachability, and this report
cannot inspect Oracle security lists or network security groups. A separate
signed host identity must be enrolled for the ERP bridge. New fixed services,
namespace/firewall rules and package/certificate installation then require the
trusted one-time host bootstrap; there is presently no connected tool capable
of installing them. Routine operation after that bootstrap belongs in the ERP.

The focused offline test is `python3 scripts/test-router-tunnel-host-preflight.py`.
It checks secret/MAC omission, unknown versus absent observations, actual pool
overlaps, safe inputs, public-certificate output, package integrity/architecture,
bounded execution and no-clobber report output. A local workspace smoke run is
not an Oracle-host receipt. Neither this preflight nor the existing isolated CHR
receipts certify a production VPN server. Four real protocol handshakes,
per-tenant management reachability, revocation and rollback must pass before
activation can be called complete.

Primary implementation references:

- [accel-ppp fixed per-user addresses](https://docs.accel-ppp.org/configuration/chap_secrets.html)
- [accel-ppp SSTP configuration](https://docs.accel-ppp.org/configuration/sstp.html)
- [accel-ppp Ubuntu package build requirements](https://docs.accel-ppp.org/installation/ubuntu.html)
- [strongSwan transport-mode connections behind shared NAT](https://docs.strongswan.org/docs/latest/plugins/connmark.html)
- [Ubuntu 24.04 ARM64 network packages](https://packages.ubuntu.com/noble/arm64/net/)

## Resume implementation: signed control and private management

The separate host implementation is in `tools/router-tunnel-host/`. The files are
reviewable source on the resume branch; their presence is not an installation or
production handshake receipt.

| Component | Implemented responsibility |
| --- | --- |
| `control.py` | Exact Ed25519 request/response envelopes, timestamp/nonce checks, deployment-owned tenant assignments, encrypted SQLite state, generation/address/account reservations, one-dispatch mutation state and read-only reconciliation. |
| `native.py` | Fixed-argument native WireGuard, accel-ppp L2TP/SSTP and OpenVPN adapters, exact peer/session/configuration readback, owned generation manifests and verified retirement. |
| `gateway.py` | wsproto-based binary WebSocket to the exact reserved router's TCP/TLS endpoint inside its assigned namespace. The ERP's existing native RouterOS adapter retains login, identity, resource allowlists and customer mutations. |
| `rest.py` | A narrow, authenticated private HTTPS/REST relay, retaining certificate/hostname verification and the existing resource/mutation contract. Raw response bytes, status, length and content type are authenticated by the signed response hash. |
| `dependencies.py` | Read-only package/artifact planning followed by one explicit apply of that exact reviewed plan. Missing Noble ARM64 packages and the immutable accel source are isolated from existing package/service state. |
| `installer.py` | One-time host inventory, prerequisite review and dedicated namespace/service setup. It is not a controller action or a collector job. |

Request signatures cover the exact schema version, host/key ID, timestamp,
nonce, operation, path and canonical body. Responses additionally bind the
request hash and actual HTTP status. Unknown keys, stale signatures, mismatched
tenant/router/generation, oversized input and replayed stream requests fail
closed. Caller credentials are never copied into generic host logs. The
storage key and host signing key remain root-owned files; the ERP private signing
key belongs in the deployment secret, not a repository file or browser response.

Private management is selected only when the saved management endpoint is the
exact reserved private IPv4 address of that router's current ready/connected
tunnel. Public and other saved direct endpoints retain their existing adapters.
This is a destination-routing decision; it does not impose source-IP binding.
The original tenant, saved mode, credential, hardware-conflict, resource and
write-policy checks still run. Retirement or generation changes prevent a later
mutation. Uncertain mutations are not replayed on another path.

The native bridge limits the handshake to the configured router timeout, supports
caller cancellation and closes the private stream when the operation ends. The
host bounds concurrency, time and bytes and rechecks retirement while relaying.
The REST bridge has a total timeout and a 16 MiB response limit, does not follow
redirects, and does not forward cookies or unrelated upstream headers. Fixed
private transport diagnostics and sanitized MikroTik rejection reasons reach the
existing operator error surface. TLS validation is never disabled.

The host deliberately reports no management transport capability from fixture
tests or configuration flags. Real assigned-namespace protocol handshakes and
management acceptance are still needed. Read-only private SNMP and automatic
direct/private failover are not claimed by this bridge implementation.

### Retirement and replacement

The workspace asks the operator to confirm that retiring a server peer disconnects
it. The ERP atomically marks the profile/lease as retiring and invalidates its
installer before dispatch. A timeout or unknown outcome keeps the address
reserved. Status can reconcile an already-dispatched retirement without sending
another mutation. Only a matching signed native absence receipt clears the exact
generation's lease and secrets. Re-saving a retired profile selects an available
address and creates fresh client credentials/keys; it does not revive old tickets.

### Received Oracle prerequisite evidence

The owner ran the pinned `7736508f383813ab35e1a2deb0b734b5ba5cdc13` preflight.
The report observes Ubuntu 24.04 Noble on ARM64/aarch64 with kernel
`7.0.0-1017-oracle`, two logical CPUs, about 10.9 GB available memory and 33.3 GB
free under `/var/lib`. The VNIC is `enp0s6`, private address `10.0.1.157/24`.
No observed local route overlaps `10.10.1.0/24`. These are deployment observations,
not application constants.

WireGuard tools, nftables, iproute2, Python cryptography and build-essential are
installed. OpenVPN, strongSwan/charon and accel are not installed. Existing
loopback listeners on UDP 500, 1701, 4500 and 13231 must be preserved. The
collector and current Oracle host controller were active, with the existing
deployment timer waiting normally. The unprivileged report could not verify the
host firewall, and unobserved module metadata is not proof of missing kernel
support. It supplied no certificate path or public NAT/OCI ingress verification.

The owner subsequently confirmed `130.210.35.101` as the current public IP and
selected `vpn.jupiterbd.net`. Its DNS-only A record was created and read back
through Cloudflare at `2026-12-03 14:18:10 UTC` (20:18:10 Asia/Dhaka), with TTL
300 seconds and record ID `0359ea87c57d171f767a59b0839f38ab`. The executor's
independent DNS lookup was unavailable; public propagation and service ingress
are not claimed from the control-plane readback. The next read-only review includes privileged firewall/module facts
and the exact missing-package artifact plan. Installation cannot be marked
complete from this preflight. Trusted server TLS, optional OpenVPN client
certificate enrollment, ERP/host signing enrollment, native handshakes,
management reachability and rollback checks remain explicit host activation work.
