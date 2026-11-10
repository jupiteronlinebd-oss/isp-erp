# Customer Self-Care registration and activity audit — implementation contract

Status: specification only; **not deployed or enabled**.

## Registration eligibility
- Customer Code must resolve to exactly one ERP customer with customer status Active.
- The supplied mobile number must match a currently authorized mobile number already saved on that ERP customer profile; no arbitrary mobile may be used.
- Rate-limit and CAPTCHA-protect lookup and OTP initiation; do not reveal whether a customer code or phone exists.
- OTP must be delivered to the matching ERP-registered mobile; store only salted/hash-protected OTP challenge, expiry, retry count and attempt metadata. One-time consumption, replay prevention and account uniqueness are mandatory.
- Log success and failures without storing OTP, passwords, tokens or full secrets.

## Audit event schema
Record server timestamp in UTC, render in Asia/Dhaka; customer_id (when known), account_id (when known), event_type, outcome, reason_code, request_id, session_id hash, source_ip, forwarded-chain validation provenance, user_agent, device/browser/platform parsed from user agent, GPS latitude/longitude and accuracy only where consent and permission exist, location_source (gps/ip_estimate/unavailable), location timestamp, coarse IP geolocation (if available), page/feature/action, and actor/target IDs for changes.

Event types: registration_started, registration_otp_requested, registration_otp_verified, registration_completed, registration_failed, login_success, login_failed, logout, session_expired, session_revoked, portal_page_access, invoice_view, payment_history_view, ticket_view, profile_update, password_reset_requested, password_reset_completed, mobile_change_attempt, security_alert.

## Collection and integrity
- Derive trusted source IP on Cloudflare Worker from verified platform request metadata, not arbitrary user-supplied headers. IP geolocation is approximate, not GPS.
- GPS needs browser permission and transparent disclosure; record unavailable if denied, do not silently infer precise coordinates.
- Record login and registration events server-side, including failed attempts. For portal page actions, emit server-authorized events and avoid logging sensitive URL query strings or page contents.
- Keep immutable append-only audit events; restrict read/export to authorized roles, with filters by customer, event, date, IP and result. Record administrator audit-log access.
- Retain Self-Care registration, login, logout, session and portal security/activity audit logs for the lifetime of the ERP service by default (no automatic age-based deletion), subject to applicable legal requirements and lawful erasure obligations. Protect long-term records with access controls, integrity checks and encrypted archival; ordinary staff cannot delete or alter them.
- For active sessions, capture login time, last activity, logout or expiration and calculate session duration from timestamps. Support explicit session revocation.
- Apply least privilege, encryption in transit/at rest, abuse detection and data minimization.
- Never claim an event was logged unless the database write succeeded; define safe failure behavior and monitoring for log pipeline outages.

## Acceptance tests
1. Inactive customer cannot register.
2. Customer Code + unregistered mobile cannot request OTP.
3. Wrong/expired/reused OTP fails.
4. Valid registered mobile and OTP creates exactly one linked account.
5. Registration and login audit capture validated source IP and UTC timestamps.
6. GPS denied -> source=unavailable or ip_estimate; never fabricated coordinates.
7. Failed logins, logout, expiry and portal actions are queryable under RBAC.
8. Sensitive secrets never appear in logs.
9. Session duration and Dhaka timezone render accurately.
10. Existing billing, payments and MikroTik telemetry remain unchanged.

Implementation requires ERP API routes, D1 migration, OTP provider, consent-aware location capture, RBAC UI and integration tests before production enablement.
