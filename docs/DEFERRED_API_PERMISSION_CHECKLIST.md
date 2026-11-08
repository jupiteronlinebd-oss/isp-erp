# JupiterBD ISP ERP — Deferred API & Permission Work

This checklist is intentionally separated from the UI/report work requested on 2026-11-08. Do not enable production integrations or broaden access until the owner schedules one coordinated API/permission session.

## A. External API credentials and provider onboarding
- [ ] MikroTik RouterOS API access: per-router endpoints, restricted service accounts, allowlists, TLS/VPN reachability, credential rotation.
- [ ] RADIUS accounting collector: server/secret, NAS clients, interim update interval, packet authentication, retry/replay handling.
- [ ] bKash merchant sandbox/live credentials and callback registration.
- [ ] Nagad official merchant integration guide, sandbox/live credentials, signing/encryption configuration and callback registration.
- [ ] SSLCOMMERZ sandbox/live credentials, Store ID/Password and IPN/callback registration.
- [ ] SMS gateway credentials, sender ID approval, delivery report endpoint.
- [ ] Email SMTP/provider credentials, verified sender/domain and bounce handling.
- [ ] WhatsApp Business/Cloud API account, phone number, token, templates and webhook.
- [ ] Cloudflare API token/account/D1 permissions and production secret verification.
- [ ] ZKTeco/Hikvision device-specific protocol, connector credentials and LAN deployment.
- [ ] Any map/geocoding, voice/AI telephony or other optional provider keys.

## B. Application permissions and authorization review
- [ ] Final role matrix for Owner, Super Admin, Admin, Finance, Billing, NOC, Support, HR, Field Staff, Branch/Reseller and Customer.
- [ ] Route-by-route RBAC audit for every page and API, including export, bulk actions and destructive actions.
- [ ] Menu visibility must not be treated as authorization; enforce server-side authorization.
- [ ] Customer self-care ownership checks for invoice, payment, profile, usage and support data.
- [ ] Branch/POP/zone row-level data scope.
- [ ] Approval rules for payment reassignment, refunds/reversals, payroll, customer suspension and sensitive edits.
- [ ] Device/location, HR attendance, NID and customer network data privacy scopes.
- [ ] Audit log coverage, retention and read/export permissions.
- [ ] Session timeout, login location consent/denial behavior, MFA/password reset and staff/customer login policy review.
- [ ] Verify least-privilege secrets and service accounts; never share credentials in chat or source code.

## C. Go-live verification requiring owner/provider access
- [ ] Verify all credentials in provider sandboxes before live.
- [ ] End-to-end test payment create → callback → server verification → exactly-once ledger settlement.
- [ ] Test router and RADIUS telemetry through the actual ISP CGNAT/Proxmox environment.
- [ ] Test SMS/email/WhatsApp delivery and opt-out/failed-contact cases.
- [ ] Test biometric connector against the exact device models and firmware.
- [ ] Review backup, restore, monitoring, incident response and production rollback.
- [ ] Owner approval before any real charge, refund, customer disconnect, payroll payment or production credential activation.

## Work boundary
Until the owner schedules the coordinated API/permission session, UI and demo/report work may proceed with clearly labelled demo data. Do not claim external providers, live router accounting, or protected workflows are production-ready merely because a UI or schema exists.
