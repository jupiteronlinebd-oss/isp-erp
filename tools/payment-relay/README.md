# Optional fixed-IP payment transport

This component supplies a constrained outbound HTTP transport for a reviewed
merchant adapter. It does not authenticate a payment notification, verify funds,
create a checkout, settle a bill, or change customer data. It is not connected to
the existing PayBill or webhook routes. No new D1 table or binding is required.

The existing direct path remains the default. A merchant operation uses Ubuntu
only after its actual provider contract requires a fixed source IP and its
trusted server policy explicitly sets `fixedIpRequired: true`. Receiving a
PayBill notification or webhook does not by itself require this relay.
Do not infer an IP allowlist requirement from a provider's name.

## Prepared components

| Component | Purpose |
| --- | --- |
| `relay.py` | Python standard-library service with a configured loopback listener |
| `jupiter-payment-relay.service` | Optional restricted systemd unit; no automatic enable/install |
| `policy.example.json` | Deliberately invalid placeholders; contains no production credentials |
| `app/lib/payment-relay-transport.server.ts` | Worker-compatible signed transport for a future reviewed provider adapter |

The relay requires Python 3.11 or newer and the existing host's trusted CA
store. It introduces no pip dependency, shell execution, root HTTP process,
public listener, payment table, or alternate settlement engine.

## Host provisioning boundary

Provision through the installation's trusted host mechanism after reviewing the
exact artifact. The application deploy button does not replace privileged
service files or grant filesystem privileges.

The root-controlled source policy is
`/etc/jupiter-payment-relay/policy.json`. It must be a regular root-owned
mode 0600 file, with its directory protected from unprivileged changes. The
systemd unit supplies a private copy through `LoadCredential`; the service
validates that copy before listening. Place the reviewed program at
`/usr/local/lib/jupiter-payment-relay/relay.py` and the reviewed unit in the
host's systemd unit directory. This repository does not install or start them.

The runtime copy may be private mode 0400/0600 or root-owned mode 0440 with
systemd's read-only ACL for the exact service UID. The 0440 form is accepted
only at `/run/credentials/jupiter-payment-relay.service/policy.json`, with
the matching `CREDENTIALS_DIRECTORY`, no owning-group or other-user access
and no extra ACL entries. Ordinary group-readable files remain rejected.
The reader refuses symlinks and validates and reads the same bounded file
descriptor. Keep the source policy at mode 0600; the runtime ACL exception
does not grant the service access to that source file.

Choose the listening address and port in trusted policy. The address must be
loopback and the port must be an explicitly configured unprivileged port.
An existing authenticated TLS ingress must forward the fixed
`POST /v1/relay` path to that loopback listener without changing signed body
bytes. Never expose the HTTP listener to the public network. Worker requests
add their own HMAC authentication; do not replace the ingress's existing
authentication policy. If that ingress needs additional machine credentials,
its reviewed adapter must supply them before activation.
The ingress must forward one explicit Content-Length; duplicate length headers
and chunked request framing are rejected.

Each merchant has its own tenant ID, merchant ID, unique key ID and independent
32-byte random HMAC key. Keep its matching Worker secret in the existing
trusted secret mechanism. Callback bodies and browser fields must never supply
relay policy, a destination URL, headers, merchant identity or key material.
The root-owned policy must explicitly approve `fixed_ip_required: true`.

Configure named operations from the reviewed provider specification. Every
operation has one exact HTTPS endpoint, POST method, and static trusted
headers. No query string, credentials in a URL, IP-literal endpoint, redirect,
request-selected URL or request-selected header is permitted. DNS is resolved
once; all returned addresses must be public, and the connection uses the
validated address with normal certificate and hostname verification. Failed
DNS, TLS or provider I/O does not trigger a second address attempt or retry.
The transport bounds request and response sizes and enforces a provider
deadline after DNS returns.

This generic component does not implement a provider token lifecycle. For
example, a flow that must place a freshly granted token into a later request
header needs its reviewed server-owned credential adapter first. Do not work
around that requirement by accepting arbitrary headers from callers.

## ERP controls and readiness

The canonical unit is `jupiter-payment-relay.service`. Existing Ubuntu
Collector controls can advertise it only when it is installed and the
separate root-owned node policy permits it:

- `payment_relay.fixed_ip_required` is exactly `true`.
- `payment_relay.control_enabled` is exactly `true`.
- `payment_relay.approved_endpoints` lists the same provider endpoints approved
  in this relay policy.

The management agent must not read the secret policy or publish its headers.
Its separate endpoint list authorizes service management; the relay
independently enforces its own exact merchant operations. Provision both
policies in one reviewed host change. Normal ERP service controls retain their
existing tenant scope, passkey, lease and audit checks.

`GET /health` is a local transport liveness response. It deliberately reports
`ready: false`: a running unit proves neither an approved source-IP allowlist
nor working merchant credentials. The UI must retain that distinction until a
reviewed provider adapter has an actual merchant verification receipt.

## Signed protocol and one-attempt ledger

The Worker helper requires a durable, server-owned `requestId` for each logical
operation. Save that identifier before calling the transport. A lost response
must not cause a new identifier or a direct-path fallback.

The request JSON has exactly these fields:
`schema` (1), `tenant_id`, `merchant_id`, `operation`, `request_id`
(a UUID-shaped lowercase identifier), and `payload` (an object). Maximum raw
request size is 32 KiB.

Headers are `X-Jupiter-Relay-Key`, `X-Jupiter-Relay-Timestamp` (Unix seconds),
and `X-Jupiter-Relay-Signature` (lowercase HMAC-SHA256 hex). The signed request
text joins these values with a newline, without a final newline:

1. `jupiter-payment-relay/request/v1`
2. Timestamp
3. Request ID
4. SHA-256 hex of the exact JSON bytes

The request ID acts as the replay nonce and durable idempotency identity.
Timestamps must be within 90 seconds. Both merchant identity and authentication
key must match the trusted policy. A SQLite transaction reserves the scoped
request ID before any provider call.

A signed reply contains `schema`, `request_id` and `outcome`. For
`responded`, it also contains the provider HTTP status, a constrained content
type, and base64 response bytes, bounded to 128 KiB. The Worker verifies the
signature before returning provider bytes to the adapter. Provider HTTP 200
alone never becomes a successful settlement.

Reply headers include the same key/timestamp/signature names plus
`X-Jupiter-Relay-Request`. The signed reply text joins:

1. `jupiter-payment-relay/response/v1`
2. Reply timestamp
3. Request ID
4. Request-body SHA-256 hex
5. Relay HTTP status
6. Exact reply-body SHA-256 hex

The ledger records only tenant/merchant/request identity, a request fingerprint,
operation, timestamp, transport state and provider HTTP status. It stores no
request body, response body, provider token, credential or raw provider log.
It is kept in the service's private systemd state directory and is bound to the
configured installation. Preserve it during upgrades and restore; deleting or
resetting it removes the duplicate protection.

Use one active relay and ledger for a merchant's logical operations. A second
host with the same credentials and an empty ledger cannot provide shared
duplicate protection. Replacement must fence the old instance and preserve the
ledger before activation; do not balance payment attempts across independent
instances.

The state-directory check supports systemd's private directory symlink for
`DynamicUser`, then verifies the actual directory ownership and permissions.
This follows the [systemd execution environment documentation](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html).

Every repeated ID is rejected with a signed 409, including:

- `already_attempted`: a response was seen previously.
- `outcome_unknown`: the attempt failed, timed out, is still in flight, or the
  process stopped after reserving it.
- `request_conflict`: that ID was already reserved for different bytes.

There is no retry, failover, direct fallback, or replay of provider response
bodies. A callback cannot clear a reservation. Reconcile uncertain outcomes
using the separately reviewed provider inquiry operation and the canonical
ERP settlement process. Give a distinct inquiry operation its own durable ID;
never generate a new payment-attempt ID merely to bypass a conflict.

## Validation and remaining activation requirements

Run the focused synthetic checks with:

```sh
python3 scripts/test-payment-relay.py
node scripts/test-payment-relay-transport.mjs
```

The tests use temporary SQLite databases, synthetic merchant credentials,
mocked public DNS/TLS/provider calls, and one local loopback HTTP fixture.
They cover authentication, tenant isolation, timestamp/replay rejection,
concurrent claims, restart recovery, uncertain outcomes, secret-free storage,
DNS pinning, redirect refusal and Worker response tampering. They do not call
a merchant API or change an installed service.

Live activation still needs the actual provider request/auth/verification
contract, confirmation of its source-IP requirement and allowlist, trusted host
and ingress provisioning, secret enrollment, the reviewed provider adapter,
and a successful merchant-specific end-to-end receipt. These are not supplied
or inferred by the generic transport.
