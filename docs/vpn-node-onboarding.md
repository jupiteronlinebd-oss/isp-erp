# VPN Nodes: tenant administration and host onboarding

`Network → VPN Nodes` (`/network/vpn-nodes`) manages a tenant's VPN backends, enrollment, ingress diagnostics and default selection for new router tunnels. Endpoint names, public addresses, controller ports, host identities and private subnets come from the saved node configuration. The workflow has no deployment-specific hostname or public IP default.

The node registry, signed controller check, native service readiness, external ingress and an actual router connection are separate states. An **Active** node is authorized for ERP use after its controller has been verified. It does not mean that every public VPN protocol has completed a router handshake. Preparation and installation reports continue to state `productionTunnelsVerified: false`.

## Access and deployment boundary

A current `admin` or `super_admin` with `network.manage` and full installation scope can manage nodes. Branch- or enterprise-scoped staff cannot administer installation-wide backends. Tenant identity is taken from the installation; the browser cannot supply another tenant ID. Enrollment, changes, activation, disable and default selection use revision checks, current role/scope checks and audit records.

Published visibility remains **ON = show; OFF = hide completely**. The existing device workspace visibility editor includes `vpn.*` controls for the workspace, actions, sections, fields and protocols. Hidden actions are denied by their API; hidden configuration fields cannot be changed with a direct POST. Hiding a node UI control does not disable API, API-SSL, HTTPS/REST, Router Agent, SNMP or VPN/Tunnel in the router's independent Modes & Priorities configuration.

The current automatic host dependency workflow supports **Ubuntu 24.04 Noble on ARM64**. A root-capable host operator is required. Dependency preparation checks the actual installed packages, kernel/network inventory and reviewed artifact closure; it does not assume that a different distribution or architecture is compatible.

The enrollment bootstrap already needs system Python 3 with `python3-cryptography`, `/usr/bin/openssl`, an installed system CA trust bundle, `iproute2`, and the command's `curl`/`sudo` prerequisites. Identity creation and TLS verification happen before the VPN dependency apply step. A minimal image missing those bootstrap packages needs a separately reviewed prerequisite installation; this release does not claim unattended setup of an arbitrary bare image.

**This release provisions the first dedicated controller installation on a host.** It does not merge a second node into an existing `/opt/jupiter-router-tunnel` installation or replace its systemd unit/tenant assignments. Use another dedicated host for another automatic installation. The registry supports multiple nodes without an artificial browser node-count limit, but that is distinct from automatic multi-instance installation on one Linux host.

The registry reserves public/local listener identities and private-network scopes. Conflicting ports, namespaces or overlapping ranges within the same host scope are refused. Separate host/namespace scopes can use independent private ranges. Disable retains resource claims; it does not prove that a remote peer or listener has been retired.

## 1. Add the node

Select **Add VPN node** and enter the host's actual configuration.

| Field | Operator decision |
| --- | --- |
| Node name | A human-readable label for this tenant's administrators. |
| VPN hostname | A public DNS hostname resolving to the selected public IPv4 address. |
| Public IPv4 address | The ingress address clients will reach. It may differ from the host-local address behind cloud NAT. |
| Controller HTTPS origin | An HTTPS origin, including its explicit nonstandard port when applicable. No URL path, credentials or query string. |
| Controller port | Must agree with the HTTPS origin and its controller listener entry. |
| Private tunnel subnet and gateway | An unused, aligned private IPv4 subnet from `/16` to `/30`, with a usable gateway inside it. Router addresses are allocated automatically from this saved pool. |
| Host ID | Stable identity for the backend handling signed controller requests. |
| Namespace | A dedicated name beginning with `jrt-`. The installer verifies conflicts before creation. |
| VPN protocols and listener ports | Select the protocols the node will actually serve. WireGuard, SSTP and OpenVPN ports are configurable. L2TP/IPsec uses fixed UDP 500 for IKE and UDP 4500 for NAT-T; its inner UDP 1701 listener remains protected inside the namespace. |

All four VPN protocol choices are initially selected and can be changed. Select at least one VPN protocol in addition to the controller. Enter listener ports explicitly. Saving a node records configuration; it does not install packages, open cloud ports or start services.

An active node must be disabled before its connection configuration is changed. A connection change invalidates its previous enrollment and health. Renaming a node preserves its connection configuration identity. Existing router profiles retain the original node/configuration binding and cannot silently follow a replacement endpoint.

## 2. Enroll the host

Open **Enroll host** and choose **Generate enrollment command**. The UI shows two ephemeral values:

- The command, pinned to the exact bootstrap and complete source-bundle SHA-256 values shipped with the current ERP release.
- A separate one-time token, displayed in a masked field with **Copy token**.

Run the command on the intended Linux host. It downloads the public bootstrap over verified HTTPS, stages the checksum-verified executable in a protected root-owned directory and prompts for the token without echoing it. Paste the token at that prompt. The token is passed through standard input rather than embedded in the command or shell history.

The grant expires after 15 minutes, belongs to one node revision and is consumed atomically during enrollment. Issuing a replacement grant revokes earlier unused grants. A missing or changed release source cannot be substituted by accepting a new download checksum. Generate a new command from the current ERP release when an older pinned artifact is no longer served.

The mounted UI erases the command/token on expiry, navigation, a new operation or loss of permission. They are not saved to browser storage. Retain the **public report and its actual review directory**, not the token, for subsequent diagnosis.

Preparation performs these bounded stages:

1. Verify the shipped source bundle and current node/configuration identity.
2. Create protected host-local identity files, or reuse an existing identity only when its declared scope matches exactly. Existing identity material is not regenerated automatically.
3. Send the public controller CSR and public response/WireGuard keys to ERP. The ERP signs a tenant/node/configuration-scoped identity certificate and returns public enrollment material.
4. Verify that the returned CSR, certificate, public keys and scope match the local identity.
5. Enroll the ERP's public HTTPS trust chain and inspect DNS, the selected local uplink/address and unused namespace-link range.
6. Prepare the exact missing-package plan and pinned source artifacts; report whether a controller transport certificate is available.
7. Upload a signed, allowlisted public host report to this node's enrollment page when ERP is reachable.

Preparation creates protected identity/review files and downloads public artifacts. It does not install packages, start the controller/VPN services or change host filter rules. A failure preserves evidence and reports a specific stage/code.

### Three different certificate purposes

| Certificate or key | Purpose and location |
| --- | --- |
| Scoped ERP node identity certificate | Binds the host CSR to this tenant, node ID and configuration hash. ERP issues it automatically. It is not a publicly trusted HTTPS certificate. |
| Controller HTTPS transport certificate | Makes the configured controller origin reachable over trusted HTTPS. Use a public CA or an approved TLS edge. An origin-only certificate is suitable only behind its corresponding approved edge; direct clients must not silently trust it. |
| VPN server CA/certificate | Host-generated public trust for SSTP/OpenVPN, exported through signed capabilities and imported by the router's scoped installer. Its private keys remain on the host. |

The Ed25519 host response key, controller/VPN TLS private keys, WireGuard private key, storage key and L2TP secret stay in protected host files. The ERP's separate request-signing key is stored encrypted with tenant/node scope. The CSR, certificates, public keys and fingerprints are public enrollment material.

A new host still needs the controller's trusted HTTPS transport configured. The generated report identifies `transport_tls_required` when it is absent. Use the existing public CSR with the selected issuer, or provide a protected matching certificate/key/CA set through the documented `apply` options: `--tls-certificate`, `--tls-private-key` and `--tls-ca`. All three paths are required together. The installer checks the actual hostname, server-auth purpose, dates, key match and chain before package dispatch. Regular protected files are required; stage externally managed symlink targets into the reviewed certificate directory.

The enrollment helper's `control-certificate` action can also install a pre-issued certificate against the unchanged original CSR/key with pinned DER fingerprints. See the [host certificate enrollment contract](../tools/router-tunnel-host/README.md#host-local-identity-and-clean-router-certificate-enrollment).

## 3. Review and apply the host plan

After preparation, refresh **Enroll host → Host preparation & package review**. The signed report shows the actual stages, review directory, dependency-plan SHA-256, package names/versions/architectures, source URLs, archive sizes/checksums, maintainer-script hashes, service files and preserved-directory differences.

Review this concrete plan before privileged installation. The UI's **Copy reviewed command** contains the actual review path and exact `--approve-dependency-plan` hash emitted by this host. Use that command rather than substituting a placeholder or copying a hash from another attempt. If transport TLS needs explicit paths, append the three reviewed TLS options to that same host command.

Apply revalidates the source bundle, existing identity, enrollment, transport TLS, network state and dependency plan. It then installs only the approved missing-package closure, builds the pinned private protocol artifacts, runs the isolated firewall semantic probe, plans the native installation and creates its dedicated resources. The scoped firewall rules preserve unrelated SSH, Docker, collector and existing tenant rules; they do not flush the host firewall. Existing controller/install-directory collisions stop the workflow.

The dependency installer rejects upgrades, removals, reinstalls, unexpected file collisions and changed reviewed state. Directory metadata that the package manager preserves is recorded and rechecked; it is not changed to match an archive's directory mode. Details and the exact package review procedure are in [Reviewed host dependency installation](../tools/router-tunnel-host/dependencies.md).

Successful installation creates native resources; it does not establish public cloud ingress or real client acceptance. A failure before mutation, such as missing transport TLS, can be corrected and the same reviewed apply retried while no started marker exists. A started or ambiguous installation is not automatically replayed. Preserve its directory and error report. Fix the concrete prerequisite or reconcile the recorded operation before another apply. Do not delete the evidence/started markers to force a retry.

For an already retained review, the staged `onboard.py report --directory <actual-directory> --upload` command can send a fresh signed public report without repeating enrollment or installation. Run the protected source with `sudo /usr/bin/python3 -I -B`; obtain its path from the previous report. The UI then shows the updated report after refresh.

## 4. Check controller and public ingress

Open **Ingress check** and run the check against the saved configuration. Requests are limited to one per node every 30 seconds. Old configuration results are discarded, and imports must refer to the current challenge/configuration and an observation from the last ten minutes.

The screen presents two different findings:

- **Controller identity & native services:** HTTPS succeeded and a nonce-bound Ed25519 response matched the tenant, node, host and configuration. Per-protocol readiness comes from real native service/listener readback. WireGuard session counts describe recent handshakes; other protocols describe observed connected sessions. Unknown counts remain unknown.
- **Public listener checks:** DNS mapping and the evidence returned by bounded external connection/protocol probes. Local readiness cannot prove traversal of a cloud firewall or public NAT mapping.

| Status | Meaning |
| --- | --- |
| `OPEN` | The reported TCP/protocol check completed from the probing environment. Read its evidence column; this alone is not a customer operation or a complete VPN session. |
| `CLOSED` | The check observed a refusal or an explicit negative result. |
| `FILTERED / BLOCKED` | The probe timed out or encountered an inconclusive filtered/blocked condition. It cannot identify which firewall discarded traffic. |
| `UNVERIFIED` | There is no independently verified result for this listener/configuration. This includes Worker UDP checks, unresolved/mismatched DNS and unsigned imported observations. |

The Worker cannot create raw UDP sockets. WireGuard and L2TP therefore remain **UNVERIFIED** unless separate genuine protocol evidence is obtained. A sent UDP datagram, local socket, OCI rule or TCP success cannot make a UDP result green.

### Firewall suggestions and optional JSON imports

The OCI, UFW and nftables tabs are generated from this node's saved enabled ports. They are reviewable suggestions, not commands the browser executes. Apply OCI entries to the security list or NSG actually attached to the host's VNIC. Preserve existing rules. UFW INPUT examples suit host listeners; namespace VPN traffic also needs the installer's scoped DNAT/FORWARD path. The nftables output contains expressions for the existing appropriate chain, not a replacement base chain.

The suggested source is `0.0.0.0/0` so NAT/dynamic-address clients are not silently blocked. An installation can deliberately restrict sources through its own policy. Opening ingress does not weaken the signed controller or scoped router credentials.

For an optional independent diagnostic, copy the **External diagnostic probe plan** JSON to a separate machine and run the release's reviewed [ingress.py](../tools/router-tunnel-host/ingress.py) with `--plan <plan-file>`. `--vpn-ca` accepts the enrolled public VPN CA for verified SSTP probing. `--wireguard-probe-key` is only for a dedicated, already-enrolled diagnostic peer; using a customer peer could affect that peer's roaming endpoint. Without a recognized peer, WireGuard silence remains inconclusive. Import the resulting public JSON as **Host public diagnostic**.

For **OCI security rules JSON**, import a recent export wrapped with these current plan fields: `schemaVersion`, `nodeId`, `configurationRevision`, `configurationSha256`, `publicAddress`, `vpnEndpoint`, plus its actual UTC `observedAt` and `document` containing the OCI result. Supported documents include security-list `ingress-security-rules`/`ingressSecurityRules`, and NSG entries under `data`. The import matches configured transport/ports and unrestricted IPv4 sources; it does not independently verify VNIC attachment or cloud state. Screenshots are unnecessary.

Server-side diagnostic JSON is bounded to 128 KiB. Import only public reports, never private keys, passwords or tokens. Imported protocol and OCI observations remain labeled **unverified import** and cannot activate a node or set `externalIngressVerified: true`. A registered independent observer acceptance path is not implemented in this release.

## 5. Activate and choose routers

After a fresh successful signed controller/native check, select **Verify & activate node**. Activation requires matching current enrollment, valid certificate, TLS verification, signed response and host readiness observed within two minutes. Run ingress again if that evidence has expired. Public UDP completion remains a separate acceptance item.

**Use for new tunnels** sets this tenant's default suggestion. It only affects a router that has no saved tunnel profile. Existing managed profiles keep their saved node ID and configuration hash. Existing legacy profiles keep their original backend, even when the default changes.

In **All Devices → router → VPN / Tunnel**, select an active enrolled node. The node's pool is displayed as managed configuration; each router gets an automatically reserved address. The existing protocol and one-line MikroTik installer workflow then uses that node's signed capabilities and exact profile/generation. API/API-SSL/REST over the private address keep their existing router authentication and customer-operation handlers. Other direct and agent connection modes remain independently selectable.

An existing non-retired profile cannot be moved to another node. Retire its exact peer first, obtain verified retirement, then explicitly select the replacement. A disabled, expired or reconfigured node refuses dispatch; the system does not silently send the saved peer to a new default, an unrelated backend or a direct fallback. Disabling a node stops ERP use through it but does not remove remote router interfaces or establish that existing sessions have ended.

## 6. Renew the enrolled identity

Before the current identity certificate expires, open the node's **Enrollment**
step and choose **Verify controller & renew identity**. The current identity must
still be valid and its signed HTTPS controller must be reachable. The ERP obtains
a fresh challenge-bound response, rechecks current administrator permissions and
visibility, and signs the existing CSR with the existing tenant CA. The new leaf
lasts up to 90 days, capped by that CA's expiry.

Renewal preserves request/response/WireGuard keys, encrypted secrets, configuration,
resource reservations, router assignments, activation state and saved health. A
concurrent change or revoked permission stops the update. The renewed public PEM
can be downloaded from the same step. The response explicitly reports
`hostSnapshotUpdated: false`: it does not synchronize the host's archived
`node-identity.pem`. The installed controller continues using its existing signing
keys and separate HTTPS certificate. This release does not automate renewal or CA
rotation, and does not renew an already expired identity through this operation.

## Operational acceptance still required

The offline suites exercise registry isolation, enrollment, signatures, configuration binding, UI behavior and installer guards. The remaining deployment acceptance is concrete: actual supported host installation; cloud/public reachability; a real router handshake for each selected protocol and RouterOS target; assigned private-address reachability; and authenticated API/API-SSL/HTTPS-REST customer actions through that exact router profile. Verify Disable, Enable, Kick and customer edit/save with Router Agent stopped when validating direct-only operation.

Keep the existing frozen RouterOS Agent, collector batching, customer timers and payment gateway workflows in their established non-regression gates. A green UI build, unit test or signed local listener report does not replace those live checks.

## Implementation references

- [Node registry and encrypted identities](../app/lib/vpn-nodes.server.ts), [API operations and visibility](../app/lib/vpn-node-operations.server.ts).
- [Host onboarding](../tools/router-tunnel-host/onboard.py), [scoped PKI](../app/lib/vpn-node-pki.server.ts), [source pins and command generator](../app/lib/vpn-node-source.server.ts).
- [Signed controller/private relay bridge](../app/lib/router-tunnel-bridge.server.ts), [default and immutable node selection](../app/lib/vpn-node-routing.server.ts), [router tunnel lifecycle](../app/lib/mikrotik-tunnel.server.ts).
- [Ingress checks and import semantics](../app/lib/vpn-node-ingress.server.ts), [actual workspace](../app/components/VpnNodeWorkspace.tsx).
