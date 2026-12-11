# Optional Bill Due HTTP landing listener

This package supplies the small HTTP listener named in the ERP's existing
**Settings → Expired PPPoE access → RouterOS HTTP redirect guide**. It accepts
an operator-owned HTTP probe and returns one fixed HTTPS destination:

```text
<trusted ERP origin>/internet-expired
```

It is independent of the fixed-IP merchant relay. It has no merchant
credentials, payment verification or settlement behavior, outbound HTTP
client, proxy, router API, shell command or database. Installing it does not
put any customer in an expired pool or enable a router NAT rule.

## Configuration and response contract

Start from [config.example.json](config.example.json). Its IP addresses and
domain are documentation-only examples, not installation defaults. Every
deployment must supply its own reviewed configuration:

| Field | Required value |
| --- | --- |
| `schema` | Integer `1` |
| `listen.host` | An assigned literal IPv4 or IPv6 unicast address; no wildcard, multicast, link-local address or hostname |
| `listen.port` | Explicit unprivileged port, from `1024` through `65535` |
| `erp_origin` | The installation's approved HTTPS ERP origin; optional explicit port, no credentials, path, query or fragment |
| `allowed_client_networks` | One to sixteen distinct canonical CIDRs of the same address family as the listener; no `/0` |
| `request_timeout_seconds` | Absolute header deadline from `0.1` through `5` seconds |
| `max_connections` | One to thirty-two concurrent request handlers |

DNS names in the origin must be ASCII (use the canonical punycode form when
needed). An optional trailing slash is normalized. This trusted configuration
is the only source of the destination; incoming `Host`, `Forwarded`, path,
query, cookies and authorization fields never select it.

Only valid `GET` and `HEAD` requests receive a **302** with an empty body,
`Cache-Control: private, no-store`, `Referrer-Policy: no-referrer` and
`Connection: close`. Other methods return 405. Malformed requests, bodies,
duplicate framing fields, chunked encoding and `Expect` are rejected.
The listener does not echo request fields or forward them to the ERP.
It never processes or forwards a request body and never follows or fetches the target URL.

Requests are limited to 8 KiB of headers, a 2 KiB request/header line and
32 header fields. The absolute deadline prevents continuing input from
keeping a handler alive indefinitely. The socket backlog is 16; excess
concurrent requests receive a generic 503. Each response has zero body bytes.
The listener closes the connection after that single response and maintains
no request history. Normal requests and errors produce no address, path,
header, cookie or exception-trace log.

The source allowlist uses the actual TCP peer address. It does not trust an
`X-Forwarded-For` header. If the reviewed network path performs source NAT,
authorize the precise source address the listener will actually see. Keep
the host firewall restricted to the intended expired network or approved
router/proxy source; do not broaden the listener to all client networks to
hide a routing mismatch.

## Trusted host provisioning

This repository does not install, start or enable a service. Use the existing
trusted host provisioning process and the exact reviewed source commit.
The package needs Python 3 and systemd; it has no Python package dependency.

Before installing, verify these checks from that checkout:

```sh
python3 -B scripts/test-billing-landing.py
python3 -B scripts/test-collector-node.py
python3 -B scripts/test-collector-runner.py
systemd-analyze verify tools/billing-landing/jupiter-billing-landing.service
```

For an initial installation, prepare a local `billing-landing-config.json`
containing the real, reviewed addresses and origin. The following privileged
steps are for the host administrator, not the ERP application or CI runner:

```sh
sudo install -d -o root -g root -m 0700 /etc/jupiter-billing-landing
sudo install -o root -g root -m 0600 billing-landing-config.json /etc/jupiter-billing-landing/config.json
sudo install -d -o root -g root -m 0755 /usr/local/lib/jupiter-billing-landing
sudo install -o root -g root -m 0644 tools/billing-landing/listener.py /usr/local/lib/jupiter-billing-landing/listener.py
sudo install -o root -g root -m 0644 tools/billing-landing/jupiter-billing-landing.service /etc/systemd/system/jupiter-billing-landing.service
sudo systemctl daemon-reload
```

For an upgrade, preserve the previous reviewed program, unit and configuration
before replacing them. No installer in this package overwrites a live
configuration or restarts a service. Use the existing maintenance and
rollback process for that host.

The unit uses `DynamicUser=yes`, an empty capability set, a read-only system
view, resource limits and `NoNewPrivileges=yes`. It refuses root execution
and listens only on the configured unprivileged port. There is deliberately
no `[Install]` section or automatic startup step.

`LoadCredential` supplies the configuration at exactly
`/run/credentials/jupiter-billing-landing.service/config.json`. The reader
opens a bounded regular file without following symlinks, validates its
permissions and reads the same file descriptor. It accepts private
0400/0600 copies owned by root or the service UID. The root-owned 0440 form
is accepted only with systemd's exact read-only ACL for that service UID,
no owning-group/other access, and the matching `CREDENTIALS_DIRECTORY`.
Ordinary group-readable files and extra ACL entries are rejected. Keep the
source configuration root-owned at mode 0600.

These service isolation and credential semantics follow the
[systemd execution environment documentation](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html).

## Existing ERP host controls

The service identity is **`billing-landing`**, mapped only to
**`jupiter-billing-landing.service`**. The existing Ubuntu node manager must
contain the same reviewed service allowlist as the ERP. Use the canonical
collector-node installer with the node's existing verified enrollment to
apply that update and its narrow polkit grant; retain the node ID, credential,
network policy and existing services. The existing [collector provisioning
instructions](../../docs/ubuntu-collector-operations.md) describe that process.
The ordinary application deployment action does not install privileged units
or update the host's polkit grant.

After provisioning, the node advertises the target only if systemd reports
the unit loaded. The existing **Ubuntu Collector** UI renders its label and
offers its normal authorized **Start / Stop / Restart** operations. Existing
Super Admin/passkey, tenant/POP, lease, request and acknowledgment checks are
retained. There is no arbitrary unit name, shell command or new management
endpoint. The node confirms the observed systemd state after the operation.

The status board reports `active`, `inactive`, `failed`, `unknown` or
`not-installed` from systemd. **`active` only proves that the listener process
is running.** It does not prove expired-pool reachability, router NAT/profile
application, a successful merchant payment or customer service restoration.
Every valid GET/HEAD path, including `/health`, uses the same fixed redirect;
there is no separate endpoint that asserts network readiness.

## Network acceptance and rollback

Use the existing ERP HTTP guide to select the ISP-owned probe destination,
the restricted subscriber address list and the configured listener address
and port. RouterOS destination NAT and filter changes require their own
reviewed device operation. Preserve the existing rule ownership/order and
test one authorized expired subscriber before enabling a wider policy.

The listener handles plain HTTP only. It does not intercept TLS, alter a
certificate, redirect arbitrary HTTPS applications, configure OS captive
portal discovery or install Hotspot/RADIUS. The restricted network must
already allow its intended DNS and verified ERP/payment HTTPS destinations.
A public merchant source-IP allowlist is not required by this listener;
outbound merchant operations use the separate optional payment relay only
where the merchant specification requires it.

Acceptance must independently record:

1. The exact reviewed artifact/configuration, enrolled node, service state and
   source CIDR observed at the listener.
2. The authorized expired customer's applied profile/pool and restricted
   reachability, including the ISP-owned HTTP probe's fixed redirect.
3. Customer login, payment verification, partial/full settlement and a real
   router receipt for the intended restore operation.

For a failed acceptance, stop the optional listener through the existing ERP
host control and restore the prior reviewed artifact/configuration through
the host maintenance process. If network rules were separately applied,
revert only that reviewed rule/policy change with its own rollback plan.
Stopping the listener by itself does not restore customer profiles or undo
router NAT/firewall configuration.

The automated tests exercise real loopback sockets and the actual listener,
with synthetic addresses and fake systemd responses for node control. They
validate the redirect/privacy contract, source filtering, resource bounds,
configuration/credential handling and exact service control. They do not
install a unit, contact an ERP/provider, or change a router or customer.
