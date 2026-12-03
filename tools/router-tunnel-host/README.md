# Dedicated router tunnel host

This directory supplies the authenticated host controller, native Linux protocol adapters, private management relays, and the separate one-time installation tools. It does not modify the existing Oracle collector, publisher, CHR, RouterOS Agent, or their service definitions.

**Current acceptance:** local controller, transport, adapter, renderer and dependency tests are available. No production installation, public listener reachability, Oracle ARM64 protocol session, RouterOS tunnel handshake, or private customer operation is established by those tests. A service being installed is not evidence that a router connected. The installer reports `productionTunnelsVerified: false` and no management transports.

## Boundaries

| Component | Responsibility |
| --- | --- |
| `control.py` | Signed, tenant-scoped operations; exact profile/generation reservations; encrypted durable state; replay protection; independent readback after mutation. |
| `native.py` | Root-owned tenant namespace policy; WireGuard peer, L2TP/IPsec, SSTP and OpenVPN account lifecycle; actual native service/session readback. |
| `gateway.py` | Bounded signed WebSocket relay to the reserved router's private API/API-SSL endpoint; no RouterOS command construction. |
| `rest.py` | Bounded signed HTTPS/REST relay to that same reserved address; no redirects, automatic retries, or generic HTTP proxy. |
| `dependencies.py` | Separate reviewed Noble ARM64 dependency plan/apply and pinned private accel-ppp build. See [dependencies.md](dependencies.md). |
| `installer.py` | Read-only host inventory and installation plan; explicit one-time creation of dedicated namespaces, firewall tables and services. |
| `firewall.py` | Owned narrow INPUT/FORWARD rules for an observed iptables-nft host; isolated semantic probe, ordered readback and ownership-bound cleanup. |
| `enrollment.py` | Fresh protected host identities, public controller CSR, a separate VPN CA and verified public ERP certificate enrollment. No secret upload or activation. |
| `onboard.py` | Release-pinned tenant/node enrollment, protected identity reuse, exact host review and explicit apply. It never replaces an existing controller installation. |
| `ingress.py` | Bounded public-protocol diagnostics from an independent machine. Owner-imported observations do not become authenticated external acceptance. |

An ERP request cannot choose an executable, shell command, network namespace, host file, arbitrary destination or tenant assignment. API/API-SSL/REST commands, router credentials, identity checks and permitted customer operations remain in the existing ERP transport code. Existing direct modes and Router Agent availability are independent of this optional VPN provider.

## SaaS UI enrollment

For a new tenant-managed backend, start at **Network → VPN Nodes**. Save the node's public hostname/address, controller HTTPS origin and ports, host identity, namespace and private pool. The UI issues a single-use enrollment token and a command pinned to this ERP release's bootstrap and source bundle. The token is pasted at a hidden terminal prompt; host private keys remain protected locally.

`onboard.py prepare` enrolls the public identity, captures ERP trust and network evidence, and prepares the exact missing-package review. Its signed public report appears under **Enroll host** with package provenance, hashes and the actual dependency-plan apply command. `apply` rechecks those artifacts and trusted controller transport TLS before installing the dedicated native services. Run the signed controller/ingress check in the UI afterward, then activate the node and optionally select it for new router tunnels. Defaults never move an existing saved profile.

This automatic path currently supports Ubuntu 24.04 ARM64 and the first dedicated controller installation on a host. It does not overwrite an existing controller to add a second node. Scoped ERP identity certificates do not themselves provide publicly trusted controller HTTPS, and local native readiness does not prove public UDP reachability. See [VPN Nodes: tenant administration and host onboarding](../../docs/vpn-node-onboarding.md) for the complete operational workflow, optional OCI/diagnostic imports and live acceptance still required. The owner-terminal review and manual configuration reference below remain available for an explicitly reviewed deployment.

## First owner-terminal action: review preparation

Use the reviewed commit and its independently supplied host-archive SHA-256 with [`scripts/router-tunnel-owner-review.sh`](../../scripts/router-tunnel-owner-review.sh). The required arguments are the commit, archive hash, selected VPN hostname and current public IPv4 address. An optional fifth argument selects the existing ERP repository; its default is `/opt/jupiterbd/isp-erp`. Endpoint values are investigation labels: inventory does not configure them or mark ingress as verified.

Run the following from the same owner account that already accesses the private ERP checkout. Replace the four uppercase placeholders with the reviewed release values and the installation's selected endpoint. The exact-object fetch adds Git objects without changing the checkout, branch refs or `FETCH_HEAD`.

```bash
set -euo pipefail
umask 077
jrt_sha='REVIEWED_COMMIT_SHA'
jrt_archive_sha256='REVIEWED_HOST_ARCHIVE_SHA256'
jrt_endpoint='SELECTED_VPN_HOSTNAME'
jrt_public_ipv4='CURRENT_PUBLIC_IPV4'
jrt_repo='/opt/jupiterbd/isp-erp'
GIT_TERMINAL_PROMPT=0 git -c safe.directory="$jrt_repo" -c gc.auto=0 -c maintenance.auto=false -C "$jrt_repo" fetch --no-tags --no-write-fetch-head --no-recurse-submodules origin "$jrt_sha" >/dev/null 2>&1 || { printf 'Pinned fetch failed; verify existing Git access locally.\n' >&2; exit 1; }
jrt_helper=$(mktemp /tmp/jupiter-vpn-owner-review.XXXXXXXX)
git -c safe.directory="$jrt_repo" -C "$jrt_repo" show "$jrt_sha:scripts/router-tunnel-owner-review.sh" > "$jrt_helper"
bash "$jrt_helper" "$jrt_sha" "$jrt_archive_sha256" "$jrt_endpoint" "$jrt_public_ipv4" "$jrt_repo"
```

The release reviewer computes the archive hash from the exact commit using `git -c tar.umask=0000 archive --format=tar REVIEWED_COMMIT_SHA -- tools/router-tunnel-host | sha256sum`. Do not replace a mismatched supplied hash with one calculated from an unreviewed source. The helper is outside the archived host directory, so it does not create an archive-hash dependency on itself.

The helper validates arguments and the exact GitHub repository origin, reuses the fetched commit, and creates new private source/review directories. Existing HTTPS credentials in the origin are supported without printing the URL or passing it as a process argument; allowed schemes, ports and repository path remain fixed, and the origin is never changed. Before extraction into the root-owned review directory, it verifies the independent archive hash, Git commit binding, bounded paths and sizes, and regular-file/directory types; archive links and traversal are refused. The authenticated archive covers every staged host file, so no separate `source.sha256` file is required. The later native installation still requires its distinct `bundleSha256` runtime-file map.

The review runs only `installer.py inventory` and `dependencies.py plan`, with bounded execution and private output files. It prints the actual review directory and structured summary, also saved as `summary.json`, including the dependency plan's actual hash or a fixed failure. Retain that exact directory for later review and any separately executed installation step. If dependency planning refuses, the inventory and error evidence remain available.

This preparation creates review artifacts and downloads public dependency files. It does not install packages, run a source build, create network namespaces, alter DNS, enable services, change firewall rules, or activate ERP traffic.

Inventory records interface addresses, all IPv4 routes, existing namespaces, listeners, IPv4 forwarding, and bounded firewall readback. The normalized nftables and iptables representations retain rule order, chain names, hooks, priorities, policy, matches and jumps, including Docker forwarding chains. Comments, log prefixes and dynamic counters are omitted. A failed command or output beyond its bound is explicitly marked unverified; missing firewall evidence must not be interpreted as an empty or permissive firewall.

Kernel information distinguishes an observed loaded/built-in module, a successful `modprobe --dry-run --ignore-install`, a `modinfo` result and an unverified result. These commands do not load modules. An unverified result is not proof that a kernel feature is absent. Actual interface/device/protocol acceptance remains necessary during installation and native testing.

## Concrete installation configuration

After reviewing the inventory and the dependency plan, prepare a root-owned mode-0600 configuration using the actual selected endpoint, local address/interface, cloud ingress, certificates and tenant enrollment. Do not substitute an earlier reported public address for a current verified address or assume that a proposed hostname already resolves correctly.

The controller requires these top-level fields:

| Field | Required value |
| --- | --- |
| `hostId`, `responseKeyId` | Enrolled host/signing identities. |
| `responsePrivateKeyFile`, `storageKeyFile` | Separate regular root-owned mode-0600 files containing exactly 32 raw bytes. The former is the enrolled Ed25519 signing key; the latter protects durable state. |
| `requestKeys` | Key-ID map of enrolled raw Ed25519 public keys encoded as base64url and their authorized `tenantIds`. |
| `assignments` | Trusted tenant-ID map described below. A request cannot create or widen it. |
| `stateDirectory`, `nativeStateDirectory` | Separate private durable directories, disjoint from each other and installation/runtime directories. Existing tenant directories are not overwritten. |
| `dependencyManifestFile` | The actual manifest from successful reviewed dependency installation. |
| `bundleSha256` | Exact SHA-256 for `control.py`, `native.py`, `installer.py`, `gateway.py`, `rest.py`, and `firewall.py` in the reviewed source bundle. |
| `firewall` | Explicit `{ "autoProbeOnBoot": true }` or `false`. The first installation always requires the real isolated probe. A true value allows only that same bounded isolated prerequisite on a later boot before restoring the already approved scope. |
| `listenAddress`, `listenPort` | The reviewed controller listener. |
| `tlsCertificateFile`, `tlsPrivateKeyFile` | Trusted controller HTTPS certificate/key for any non-loopback listener. Explicit `localHttp: true` is permitted only on loopback behind the independently verified local TLS/tunnel entry point. |
| `tlsServerName`, `tlsCaFile` | Explicit controller certificate SAN identity, even for a wildcard listener, and the verified trust chain file. The current deployment hostname is an input to this field, not a hardcoded listener choice. |
| `managementGateway` | Explicit `{ "enabled": true, "maxStreams": 8, "maxPerRouter": 2 }` or reviewed smaller limits when enabling private relays. Socket creation itself does not prove router identity or successful authentication. |

Each assignment contains `tenantId`, a unique namespace matching `jrt-[a-z0-9-]{1,27}`, the exact reserved `pool: {cidr, gateway}`, and a `protocols` map. Production pool and address values come from the ERP assignment; synthetic test values do not become production defaults.

`assignment.network` requires:

| Field | Meaning |
| --- | --- |
| `endpointMappingVerified: true` | Operator-reviewed association of the public endpoint/cloud mapping to this local listener. Inventory alone never sets this. |
| `listenAddress`, `uplinkInterface` | Actual host-local IPv4 and inbound interface. On a cloud NAT host, the public address may differ from this address. |
| `hostAddress`, `namespaceAddress` | Distinct usable addresses from one dedicated unused `/30` link subnet. It must not overlap the tenant pool or an existing host route. |
| `hostInterface`, `namespaceInterface` | Distinct dedicated interface names with no existing host collision. |

An assignment may also contain `installerTrust: {origin, certificateFile, caFiles}`
and an explicit `receiptFile` from the completed public trust enrollment.
The origin is the exact HTTPS ERP origin used by its one-use import endpoint.
`certificateFile` contains the verified public leaf/chain and `caFiles` contains
one or two separately protected public CA certificates. Native readback verifies
the hostname, server-auth purpose and chain before publishing those CA
certificates as signed capability metadata. With a configured enrollment
receipt, the saved chain is verified at its original successful enrollment time,
and the exported CA is checked against the current time. The protected completed
receipt must bind the exact origin and snapshot bytes; a missing or altered
explicit receipt cannot fall back to the manual path. Existing manual
three-field assignments continue to require a currently valid saved chain.
The actual RouterOS HTTPS fetch always validates the live certificate. Ordinary
leaf renewal under the enrolled CA therefore does not invalidate a completed
trust enrollment; a changed or expired CA still requires a new reviewed trust
snapshot. This does not use or require an ERP private TLS key.

Each protocol policy has an exact `endpoint` and `port`. Additional fields are:

| Protocol | Native prerequisites |
| --- | --- |
| WireGuard | `serverPrivateKeyFile`, matching `serverPublicKey`, and optional dedicated `interface`. A prepared peer receives its exact reserved `/32` route with the pool gateway as preferred source. |
| L2TP/IPsec | Fixed L2TP port 1701; `ipsecSecretFile` and exact `ipsecSecretSha256`; reviewed accel and strongSwan artifacts from the dependency manifest. Only UDP 500/4500 are published on the host; plaintext 1701 is not. Namespace 1701 accepts only the expected IPsec policy. |
| SSTP | `serverCertificateFile`, `serverKeyFile`, `serverCaFile`; reviewed accel artifact. TLS 1.2/1.3 and scoped PPP credentials are required. |
| OpenVPN | Server TLS fields above; explicit `allowPasswordTls: true` permits scoped password authentication over verified server TLS. A selected client certificate additionally requires `caCertificateFile`, its DER SHA-256 `clientCaSha256`, `openvpnTrustVerified: true`, and `clientCertificateCommonNames` mapping the router ID to its actual certificate CN. `auth` is `SHA1` for the RouterOS v6 target or `SHA256` for v7. A mismatch is refused, not silently downgraded. |

Executable paths and hashes are populated from the reviewed dependency manifest. They are not accepted from ERP requests. Certificate/key files must be regular protected files; externally managed symlink paths should be staged into the owned certificate directory through the reviewed certificate workflow. The server certificate must be valid for the exact endpoint SAN, include server authentication usage, match its private key and verify against the supplied trust chain. This installer does not invent DNS or silently trust a certificate.

Different tenants may have overlapping private pool ranges because each has a separate namespace. Public listener bindings must still be unique. In particular, L2TP/IPsec on fixed UDP 500/4500 needs a distinct public/local listener mapping for a second tenant. WireGuard, SSTP and OpenVPN can use distinct explicitly configured ports. The installer rejects collisions instead of taking over an existing listener.

### Authentication and first-connection enrollment

For a new host whose explicit policy enables password TLS, a blank OpenVPN client-certificate selection enrolls the unique profile username/password through the authenticated prepare operation. No per-router host configuration edit or client certificate is needed for that mode. Server CA/hostname verification and TLS 1.2 remain mandatory. The daemon uses optional client certificates, while the authentication hook always verifies the password and additionally enforces the certificate when that profile selected one. Empty credentials never authenticate.

The UI's nonblank RouterOS-local certificate name is not itself a certificate, CSR or proof of CN ownership. Such profiles retain the existing stricter certificate enrollment above, even when the listener also permits password TLS. This bundle does not automatically issue or enroll client certificates.

`config.openvpnCompatibility` may explicitly declare `routeros6` or `routeros7`.
It remains distinct from the observed `routerOsVersion`; null stays null. The
`routeros6` choice selects the explicit legacy SHA1 HMAC branch usable by either
RouterOS 6 or 7. The `routeros7` choice selects SHA256 and rejects a known v6
client. Both retain verified server TLS. The selected branch must match the
installed listener's actual auth setting. Legacy profiles without this field
retain observed-version inference; an existing SHA256 profile is not silently
downgraded. One current listener has one configured HMAC branch.

A new NAT-only router uses the separately scoped ERP tunnel-only bootstrap ticket before shared authenticated identity verification. The host accepts an unknown observed RouterOS version without inventing one; OpenVPN still requires an explicit compatible target, and known RouterOS v6 is rejected for WireGuard. The generated script must validate actual RouterOS compatibility locally before changes. A bootstrap ticket, operator declaration or successful tunnel never authorizes customer writes by itself. ERP/bootstrap regressions and real RouterOS acceptance remain separate release gates.

### Host-local identity and clean-router certificate enrollment

`enrollment.py init` takes an explicit public deployment specification containing
`schemaVersion`, `hostId`, `tenantId`, `vpnEndpoint`, `controlOrigin` and
`erpOrigin`. It exclusively creates a fresh mode-0700 directory. Independent
Ed25519 request/response keys, the storage key, WireGuard private key, L2TP PSK,
VPN CA/server private keys and controller private key remain in protected
mode-0600 files. Its public report contains public keys, fingerprints, file paths
and the controller CSR. The private Worker bridge JSON stays on the host for the
separate final release step. Initialization records partial failure durably and
never regenerates an existing identity automatically.

The VPN CA is an explicitly provisioned private CA for that tenant assignment;
the separate controller CSR can be signed by the selected control-endpoint CA.
`erp-trust` performs a hostname-verified TLS handshake against the saved ERP
origin using the protected operating-system trust bundle, verifies the public
chain independently and writes a new public snapshot. It does not request HTTP
content or persist the raw TLS transcript. A failed refresh preserves earlier
identity/trust files and does not activate a partial snapshot.

`control-certificate` installs an issued public controller certificate and its
explicit CA against that existing identity. It validates the protected identity
manifest, CSR signature and public key, exact hostname, server-auth purpose,
certificate validity and local trust chain. The owner batch pins both DER
SHA-256 fingerprints. Only the new public `control.crt.pem`, `control-ca.pem`
and separate completion receipt are created; existing private identity files
are not rewritten. An identical completed replay performs readback only.
Conflicting or partial certificate state is preserved for explicit recovery.

The owner preparation helper accepts an optional repository-relative public TLS
JSON artifact after the repository path. That file is included in the same
commit-pinned archive and independent archive checksum as the preparation
programs. It must match the requested host/control origin and the existing CSR.
The helper runs certificate staging independently of the missing-package plan,
retains all stage receipts, and starts no controller or VPN service. Its dependency
summary includes exact public artifact hashes/URLs, maintainer-script hashes,
new service names and bounded preserved-directory differences for review.

Signed capabilities bind the approved listener endpoint, port, WireGuard public
key and public CA fingerprints to the tenant/router. The actual copied one-line
command imports the enrolled ERP CA before its verified HTTPS download. Its
scoped import imports the approved VPN CA before creating SSTP/OpenVPN clients.
Matching certificate names are retained; a conflicting existing certificate is
refused. Certificate checks remain enabled. Ticket redemption rechecks current
role, policy, profile generation, endpoints and CA metadata.

A blank L2TP IPsec field uses the signed, exact-scope `enrollment` operation to
obtain the installed assignment's PSK. The ERP rechecks authorization and current
profile state before encrypting it with the existing credential scope. The
private PSK is not returned by ordinary workspace GETs or written to audit text.
Enrollment alone does not allocate an address, prepare a peer or change a native
account. Explicit manual PSKs remain supported and must match the installed
assignment before preparation.

## Review and apply

First apply the already reviewed dependency plan with its actual emitted hash using the command documented in [dependencies.md](dependencies.md). This is a separate explicit privileged step. Its manifest is written only after real package/build/readback succeeds.

Then obtain the native installation plan:

```sh
sudo /usr/bin/python3 -I -B /var/tmp/router-tunnel-reviewed-source/installer.py plan --config /etc/jupiter-router-tunnel/control.json
```

The later native activation command is:

```sh
sudo /usr/bin/python3 -I -B /var/tmp/router-tunnel-reviewed-source/installer.py apply --config /etc/jupiter-router-tunnel/control.json
```

`apply` performs live prerequisites again, takes a single installation lock, refuses existing installation/tenant/unit collisions and creates only owned resources. Controller identity, scoped request keys, private keys, listener, HTTPS certificate/SAN/key/expiry and trust chain are validated before any host resources are created. `controller_configuration_invalid` is a sanitized refusal at that boundary; key/parser input is never printed. Controller and VPN TCP bindings must not overlap, including wildcard listeners. Unit collision checks include vendor, runtime, generated, transient and drop-in locations. The host nft transaction uses exclusive table creation; rollback verifies the observed table handle and rule snapshot before deletion by handle. It does not change global IP forwarding; the reviewed host must already support forwarding. No global firewall flush, Docker-chain rewrite or existing service stop occurs.

The host filter adapter handles the observed iptables-nft terminal INPUT and
FORWARD rejects separately from the dedicated NAT tables. It records ordered
baseline rules, backend, anchors and exact owned rules. Its allow rules bind the
controller/local destination and each protocol's reviewed uplink, namespace
link, translated address and port. Existing Docker, SSH and Oracle metadata
rules retain their contents and order. A real isolated network-namespace probe
must first demonstrate the required insertion/readback/cleanup semantics; an
offline test pass is insufficient. Run the reviewed probe explicitly:

```sh
sudo /usr/bin/python3 -I -B /var/tmp/router-tunnel-reviewed-source/firewall.py probe --execute-isolated-probe
```

The dedicated firewall oneshot starts before namespace/protocol/controller
units and is ordered after the observed firewall loaders without starting or
restarting them. Reboot recovery first reconciles its durable ownership receipt.
Unknown ownership or changed baseline rules stop restoration. Rollback removes
only independently matched owned rules after owned services stop and no active
or uncertain native profile remains. Actual cloud ingress and end-to-end public
reachability remain separate acceptance requirements.

For each tenant, an owned oneshot creates the namespace, dedicated veth, isolation table and optional WireGuard interface. Dedicated foreground accel/OpenVPN/strongSwan services use that namespace. They cannot forward traffic between clients or tenants. Dynamic accounts and exact peers are bound to the same tenant/router/profile/generation/address digest as the signed controller reservation.

Each service's static configuration, executable and relevant certificate/authentication files are sealed before startup and confirmed against its actual PID, command line and namespace after startup. Runtime readback rechecks the actual listener, expected configuration and loaded-file receipt. A changed file, wrong service, stale PID, malformed session listing or missing listener cannot produce `server_ready`. Only a real recent WireGuard handshake or matching authenticated PPP/OpenVPN session produces `connected`.

The controller activates only after all requested server readbacks pass. Request work shares one ten-second native deadline across mutation and independent readback; subprocesses, file scans, locks and management sockets consume that same budget. A timeout produces an uncertain/rejected result as appropriate, never a fabricated success or automatic mutation replay.

## Failure, reboot and retirement

Failed prerequisites never enter rollback. Installation cleanup tracks only newly created directories, units and namespace receipts. It does not remove existing namespaces, configuration or services. If a native profile or uncertain state exists, cleanup preserves durable evidence for explicit recovery instead of freeing a reservation or deleting the account blindly.

The owned namespace unit reconstructs approved WireGuard peers after reboot. PPP/OpenVPN accounts persist in private storage; service configuration is sealed and observed again on startup. This is startup recovery, not a claim of zero downtime or an implemented automatic host upgrade/rollback service. The one-time installer refuses upgrades over an existing installation.

Retirement is generation-specific. WireGuard peer and `/32` route, or PPP/OpenVPN account and matching session, must be independently absent before the controller releases the reservation. Partial output or a still-finishing session remains unconfirmed. A crash after actual native removal but before manifest cleanup can be reconciled for a new generation only after a fresh observation proves the old resources absent. Operator recovery must use those records and the existing ERP retirement workflow; never delete the private state directory to clear a stuck reservation.

## Native acceptance still required

After the one-time host installation, use authorized disposable routers and the exact new ERP candidate to verify each selected protocol on supported RouterOS versions. Confirm public connection, reserved private address, real session/handshake, strict server TLS, per-router identity, tenant isolation, enable/disable/kick over the private API/API-SSL/REST path, cancellation, reconnect and retirement. Preserve the existing Agent and collector. A successful private TCP connect alone is insufficient.

The isolated adapter suite is:

```sh
python3 scripts/test-router-tunnel-host-native.py
```

It injects native/root I/O, exercises real state/account/renderer logic, verifies observation distinctions, artifact/configuration integrity, route source, bounded subprocess cancellation, exact retirement, safe preflight failure, read-only inventory and firewall ordering. It creates no host namespace or service. Run the sibling controller, gateway, REST and dependency suites separately; the final ERP typecheck/build/browser/release gates remain owned by the existing release workflow.

## Final Worker signing enrollment and canonical publication

The protected `bridge-config.json` is not uploaded by host preparation. After
the real host/native acceptance gates, the existing root-installed Wrangler can
stage `ROUTER_TUNNEL_BRIDGE_CONFIG` with **`versions secret put`**, using private
stdin. The pinned 4.166.0 implementation creates an undeployed latest version;
ordinary `secret put` activates a version and is not this staging operation.
The unchanged canonical publisher sets `keepSecrets: true` and preserves secret
bindings from the latest upload when it later publishes its qualified code.
See [Cloudflare's secret lifecycle](https://developers.cloudflare.com/workers/configuration/secrets/)
and [upload inheritance contract](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/).

Serialize the short staging step with the existing Oracle release lock. Before
the single write, verify the actual root-installed Wrangler version, exact
protected bridge configuration, current latest version, current deployment and
its full traffic map. Initial enrollment requires the known current version to
be the latest and sole 100% deployment, and must not overwrite an unrelated
existing bridge binding. Add a unique public attempt annotation. Afterward,
read back the new latest version, the bridge binding's name/type, unchanged
other binding names/types and application-content ETag, and the unchanged
deployment ID/traffic map. An unchanged release SHA alone cannot prove that a
secret-only deployment did not occur.

The publisher does not pin inheritance to a specific earlier version. Keep other
upload paths quiescent and recheck that the reviewed staged version is still
latest immediately before canonical publication. After publication, verify the
expected live source SHA, bridge binding presence and a signed read-only host
capability response. Metadata APIs do not return secret values. An uncertain
write is reconciled by its unique attempt annotation and version/deployment
readbacks; it is never automatically repeated or replaced with ordinary secret
publication. No publisher, collector or frozen release file is changed by this
procedure.
