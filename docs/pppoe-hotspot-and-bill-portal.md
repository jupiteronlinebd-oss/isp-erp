# Tenant Hotspot access and bill lookup

This increment extends the existing ERP. It does not migrate customer or
billing records, expose unrestricted account search, or enable any router or
payment provider by default.

## Schema and entry points

- `2026-11-28_hotspot_access.sql` adds per-tenant package/router/customer policies,
  leased reconciliation state and verified-settlement receipts. Existing
  customer and package tables are unchanged. New records are opt-in.
- `2026-11-28_public_bill_lookup.sql` adds portal configuration and short-lived
  request counters. The ERP uses an isolated D1/KV per ISP; legacy customer,
  invoice and payment tables do not have a shared-table tenant_id column. Do
  not apply this design to a DB shared by multiple ISPs.
- Package modal, customer Service tab, Central Network Settings, and existing
  Payment Settings expose the related settings. Configuration saves do not
  write to routers.
- `/pay/{slug}` has the tenant's published ERP branding. The Worker accepts
  same-origin JSON POST to `/api/v1/public/{slug}/lookup-bill`. Username, code
  and mobile are matched only against the signed-in customer's own record.
  Anonymous valid requests return the same verification response whether or
  not that account exists. The server never returns a full phone, an address,
  payment references, or customer passwords. `?auto=1` checks the signed-in
  account, not an IP address. A CGNAT IP is not proof of ownership.
- Checkout links remain absent until a real verified gateway checkout is
  available. The displayed amount is a statement, never payment proof.

## Staged configuration

Apply both migrations only to the verified tenant environment. Use the
installation's existing `nms_connection_tenant` identity. Provision the
`public-bill:tenant-origin:v1` KV value independently in that **same** ISP's
KV namespace as the JSON array of its canonical tenant ID and canonical
HTTPS origin. Supply a separate 32-byte random secret as 64 hexadecimal
characters in Worker secret `PUBLIC_BILL_RATE_HMAC_KEY`. Publish the ISP's
existing branding in its ERP Customizer, then enable the exact slug from its
Payment Settings. Do not turn off the existing isolated staging origin or
Access gates. Test account login and return to the page on mobile.

The existing five-minute schedule only runs Hotspot reconciliation if
`HOTSPOT_RUNTIME_TENANT_ID` equals the installed DB tenant ID. Leave it unset
until a lab RouterOS readback and rollback exercise is complete. For a local
Hotspot, use the ERP's configured approved HTTPS REST or certificate-validated API-SSL path, an exact router identity
and server, and a profile matching the package device limit (one by default). Existing PPPoE credentials
are decrypted only server-side when required. The reconciler verifies device
ownership and result; an unverified outcome is never shown as applied.
The native adapter uses the ERP's existing API-SSL framing with a fixed
Hotspot allowlist and public certificate validation. It does not use public
plaintext API or a RADIUS authority. Private plain API requires an
authenticated collector adapter and remains unsupported here.

The settlement hook runs **after** the canonical payment has committed.
An idempotent receipt requires archived/cancelled states to be excluded,
the same customer/invoice, a paid invoice, and posted settlement with
provider verification. The hook only schedules Hotspot reconsideration.
It cannot grant service from a callback, change PPPoE, bypass manual OFF, or
extend customer expiry. Only the existing service-window policy can do that.

## Not enabled by this increment

- Expired pool/profile values are drafts. No PPP profile switching, NAT,
  filter, DNS, or walled garden writes are performed. Route activation needs
  isolated IPv4/IPv6, DNS, FastTrack, HTTPS, gateway dependency and rollback
  verification. The rollback must touch only ERP-owned rules, and outcomes
  must be read back before restoring service.
- A PPP profile on-up script runs on the router; it cannot force a browser
  window or turn arbitrary HTTPS traffic into a redirect. A true HotSpot
  CAPPORT setup is an OS-dependent feature tied to a verified HTTPS portal;
  do not intercept TLS or promise a pop-up for PPPoE through a CPE.
- Existing payment adapters are draft/verification-gated. No unverified
  gateway callback, provider URL, shared merchant credential or fake payment
  button is introduced. Bind server-to-server proof to the tenant/merchant,
  exact order, invoice/customer, currency and amount before enabling checkout.
- Private plain API and RADIUS deployment adapters, signed expired-session
  handoff, captive firewall application and live end-to-end payment restore
  are not claimed. No live provider, live router or customer data was used.

Reference: [MikroTik HotSpot and captive portal](https://help.mikrotik.com/docs/spaces/ROS/pages/56459266/HotSpot%2B-%2BCaptive%2Bportal).

## Package device limits and collector observations

Apply `2026-11-28_hotspot_observations.sql` after the initial Hotspot
migration. Existing packages retain a limit of 1. In Package Edit, set the
number of **simultaneous** devices and select an existing RouterOS Hotspot
profile whose observed `shared-users` equals that number. ERP never edits
another package's shared profile or adopts a same-name unmanaged account.

The same bill endpoint also accepts `{"query":"..."}` for compatibility
with the sample form. It still requires a verified customer session and
compares with **that customer's** identifier only. There is no browser
payment initiation by customer ID.

Session observation is off by default. The server-to-server endpoint
`POST /api/v1/hotspot/log-session/{registrationId}` accepts an existing
ingest bearer token for the exact active router registration and explicitly
enabled `hotspot_observation_routers` row. Provision its separate
`HOTSPOT_OBSERVATION_HMAC_KEY` (32 random bytes encoded as hex) in the verified
tenant worker. Do not put either secret in captive portal HTML. Provide
`event_id`, `hotspot_username`, `client_mac` and `nas_port_or_interface`
only. The server derives tenant/customer/router IDs. It stores a per-account
keyed MAC digest and a matching AP zone or Unknown, never raw client MAC or
precise GPS. No browser collector, automatic location prompt, pre-ticked
consent or legal statement is introduced. No staff location/alert screen
or approval workflow is enabled in this increment.

One open alert per customer can be recorded when distinct MAC digests
in a rolling 24 hours exceed the selected limit plus two. This is a
review signal, not proof of sharing: randomized MACs can inflate counts.
It does not disconnect anybody. An hourly bounded retention job removes
only this tenant's new session observations older than 90 days when the
Hotspot runtime is configured. It does not remove alerts, accounting logs,
or customer records. Monitor retention processing capacity before live use.

## Guest hotspot catalogue and settlement boundary

Apply `2026-11-28_hotspot_guest_offers.sql` after the observation migration.
It adds disabled-by-default tenant/router-scoped guest offers (duration,
optional byte limit and minor-unit price) and quote snapshots that reference
existing customers, invoices and payments. It does not duplicate the
payment ledger or create new identity, credential, phone or GPS stores.

The read-only `/hotspot/{slug}` page and corresponding
`GET /api/v1/public/{slug}/hotspot-packages` share the verified tenant
origin, slug and branding of the existing bill portal. They list enabled
offers only on eligible routers, never RouterOS profiles or credentials.
There is no anonymous enrollment, buy button or OTP send on this page.

After the canonical verified settlement commits, a guest order may move
to `payment_verified` only if the tenant, customer, invoice, payment and
settlement agree and the posted invoice and payment match the quoted BDT
amount exactly. Replay cannot post twice. The service does not accept a
browser TrxID or callback “Success” as proof, does not extend PPPoE, and
does not create a Hotspot user. Starts and expiry remain unset until a
future verified device provisioning path. Exact quote checks do not
support split tenders, discounts, or overpayments for guest activation.

Before accepting guest orders: review the applicable [BTRC ISP directives](https://btrc.gov.bd/pages/static-pages/6922dbac933eb65569e0bc0b),
reuse the canonical OTP and KYC workflow with verified provider contracts,
bind the device using authenticated router observations rather than browser
parameters, implement merchant verification and rehearse wall-clock expiry
and RouterOS readback. Aggregate bandwidth requires an explicit tested
RouterOS shaping policy; `shared-users` limits simultaneous logins only.
This feature's observation digest is not the existing CGNAT accounting
ledger and cannot replace any applicable IP-log preservation requirement.


### Guest release acceptance: elapsed validity, aggregate cap, accounting

- **Elapsed offer**: With a synthetic one-hour order, record its start only
  after verified device provisioning at 12:00 UTC. Disconnect at 12:05,
  attempt to reconnect at 13:01, and verify both that the router denies it
  and that the independent ERP expiry job revokes a session still connected
  at 13:00. Repeat after a collector restart and duplicate payment receipt;
  neither may rebase the original expiry. RouterOS
  [`limit-uptime`](https://manual.mikrotik.com/docs/cli-reference/ip/hotspot/user/)
  counts connected time; it is not the wall-clock expiry.
- **Household cap**: Check the number of simultaneous accepted logins and
  aggregate throughput separately with two concurrent synthetic devices.
  [`shared-users`](https://manual.mikrotik.com/docs/authentication-authorization-accounting/hotspot-captive-portal/)
  is not proof that their combined traffic is shaped. Verify other customers'
  profiles and queues are unchanged and the rollback restores only owned rules.
- **Accounting preservation**: Never run the short Hotspot observation/KV
  cache expiry against the sole CGNAT or accounting archive. Before enabling
  accounting deletion, establish the currently applicable retention schedule,
  scoped preservation holds and restore/export tests. A fixed 90-day TTL is
  not three calendar months (Nov 28 to Feb 28 is 92 days).
- **License verification**: The
  [published 2020 ISP guideline](https://lims.btrc.gov.bd/uploads/service_guideline/Regulatory%20and%20Licensing%20Guideline%20for%20Internet%20Service%20Provider%20%28ISP%29%20in%20Bangladesh.pdf)
  discusses Wi-Fi permission in §19, specified record retention and
  preservation on request in §25.4, and cybercafé registers in §38. The
  cybercafé clause is not by itself evidence of a general Hotspot GPS,
  fingerprint or NID requirement. Confirm the current license, applicable
  subsequent rules and the current [IP-log directive](https://btrc.gov.bd/pages/static-pages/6922dbac933eb65569e0bc0b)
  before making compliance claims. These are production acceptance cases,
  not lab results or legal sign-off.
