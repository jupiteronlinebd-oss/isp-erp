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

`scripts/test-mikrotik-tunnel-chr.py` reuses the established disposable CHR factory
and bounded serial transport. On RouterOS **7.24.5**, two isolated guests passed:

- Exact generated imports and repeated imports for all four protocols.
- Real WireGuard, L2TP/IPsec, SSTP and OpenVPN private tunnel pings.
- Enabled certificate validation for SSTP and OpenVPN.
- Foreign hardware rejection before interface creation.
- Stable interface counts and unchanged pre-existing script/scheduler sentinels.

The first native pass found that SSTP does not accept `use-peer-dns`. The generator
now applies that parameter only to the L2TP and OpenVPN clients, and the complete
native rerun passed. The test never calls a production router or installs host
software. It does **not** establish that a production VPN service exists.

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

An installer also requires an already confirmed router hardware identity. A
NAT-only router without that confirmed identity needs the approved enrollment or
identity-confirmation path before this import can be issued. This condition does
not impose a client or router source-IP lock. Authentication remains tenant,
router, encrypted credential/token and existing hardware binding.

## Typed internal provisioner contract

Only a deployment-owned service binding can receive provisioning requests. A user
cannot supply an HTTP control URL, override the binding, select a root command or
submit an arbitrary RouterOS program. The Worker resolves tenant/router authority
before calling the service. The provisioner must independently authorize the
trusted caller and verify the registered tenant/router/host assignment; a posted
`tenantId` alone is not authentication.

The binding receives an HTTPS `POST` to the following paths. All responses are
bounded JSON, with redirects rejected. The configured installation origin is used
for the request URL; routing is through the service binding, not public DNS.

| Path | Required request context | Required result |
| --- | --- | --- |
| `/v1/router-tunnels/capabilities` | `schemaVersion: 1`, server-resolved `tenantId`, `routerId` | Same scope, `protocols`, `idempotent: true`, fresh `checkedAt` |
| `/v1/router-tunnels/prepare` | Scope plus `profileId`, immutable request `generation`, configured `pool`, reserved `address`, validated `config`, observed `routerOsVersion` | Matching typed receipt after actual server readback |
| `/v1/router-tunnels/status` | Same scope, profile/generation/configuration and reserved address | Fresh, independently observed typed receipt |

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
receipt and confirmed hardware identity. The ticket is random, stored only as a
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
identity and unchanged confirmed hardware identity. Tickets also record their
issuing staff ID and issue time. Redemption rechecks that account's active/login
status, credential revocation time, current permissions, router/location write
grant and both edit/installer visibility controls. No browser session or source
IP binding is required on the MikroTik. Tickets without issuer metadata require
regeneration. The endpoint atomically consumes the ticket before
returning the source with `private, no-store`. A consumed/expired ticket requires
a fresh operator-issued command; it cannot be replayed for another router.

The one-line command uses `check-certificate=yes`, fetches a small temporary
`.rsc`, imports it, and removes the file. No new RouterOS scheduled script is
created. The import rechecks the hardware identity before any write and changes
only the explicitly selected tunnel interface and its owned peer/address/routes.
An interface name owned by another configuration is rejected. It does not change
the default route, NAT, firewall, management service permissions or an existing
Agent program. Only configured private management CIDRs are routed.

## Protocol compatibility and operational limits

| Protocol | Generated behavior | Verification limit |
| --- | --- | --- |
| WireGuard | v7 guard, generated per-router X25519 keypair, configured server public key/endpoint/UDP port, configurable NAT keepalive | Native 7.24.5 handshake passed; v6 has no WireGuard |
| L2TP/IPsec | IPsec required by server contract, client `use-ipsec=yes`, MSCHAPv2, no default route or peer DNS | Native 7.24.5 handshake passed; RouterOS client uses UDP 1701; some server implementations cannot handle several clients behind one NAT |
| SSTP | TLS 1.2, CA/hostname verification, MSCHAPv2, configurable port, optional installed client certificate | Native 7.24.5 handshake passed; no unsupported `use-peer-dns` parameter |
| OpenVPN | TCP, TLS 1.2 and certificate verification; v7 AES256-CBC/SHA256; v6 AES256/SHA1 HMAC compatibility branch; bounded username/password | Native 7.24.5 handshake passed; no v6 guest was available, so v6 compatibility is not natively certified |

OpenVPN uses the legacy-compatible maximum of 27 username characters and 233
password characters. The configured server must match the actual observed
RouterOS protocol/cipher capabilities. SHA1 here is the v6 OpenVPN data-channel
HMAC requirement, not permission to disable TLS or accept an untrusted server
certificate. Existing trust anchors/client certificates must be present on the
router; this import does not silently replace certificate trust or keys.

Official references consulted:

- [MikroTik WireGuard](https://manual.mikrotik.com/docs/virtual-private-networks/wireguard/)
- [MikroTik L2TP, including IPsec and shared-NAT limits](https://manual.mikrotik.com/docs/virtual-private-networks/l2tp/)
- [MikroTik SSTP properties](https://help.mikrotik.com/docs/spaces/ROS/pages/2031645/SSTP)
- [MikroTik OpenVPN properties and limits](https://help.mikrotik.com/docs/spaces/ROS/pages/2031655/OpenVPN)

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
