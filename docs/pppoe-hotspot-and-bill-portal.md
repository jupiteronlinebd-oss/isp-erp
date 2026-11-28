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
and server, and a profile with one shared login. Existing PPPoE credentials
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
