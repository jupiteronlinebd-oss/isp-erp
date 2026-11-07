# Customer location update and history

## Scope
Customers may explicitly share their current connection/service location from their own phone or another device. Each accepted update is appended to `customer_location_history`; the current customer pin remains in `customers.latitude` and `customers.longitude`.

## Security gate — do not bypass
The current customer-facing profile API accepts a customer ID in the query string and does not establish a verified customer identity. It is not suitable for location updates or history access.

Do not expose a customer location write/read endpoint until customer portal authentication is implemented and verified. The authenticated session must contain a server-validated customer ID; never trust a customer ID supplied in request JSON, query parameters, or browser storage. A customer may read or update only the customer row bound to that session.

## Consent and collection
- Location collection is user initiated only (button press); no background tracking or periodic polling.
- Show a clear purpose notice and obtain explicit consent before requesting browser geolocation.
- Store the consent version and timestamp with every history entry.
- Store GPS accuracy when available; label manual map pins distinctly.
- Do not store raw IP addresses or unnecessary device fingerprints.
- Provide a customer-facing way to view the current pin and request a correction.

## Authorization
- Customer: create a location update and view only their own history.
- Staff: view location history only with a dedicated permission such as `customer.location_history.view`.
- Staff changes must be recorded as `actor_type='staff'` with the authenticated staff ID.
- Admin access must also be audited. Do not make history visible to all staff by default.

## Data model
Migration `0019_customer_location_history.sql` adds an append-only history table with coordinate and accuracy constraints, consent metadata, source, actor type, and a customer/time index. The existing `customers.latitude` and `customers.longitude` fields continue to hold the latest approved pin.

## Release sequence
1. Implement verified customer login/session binding and secure profile access.
2. Add same-origin, rate-limited location update and history endpoints using the session-bound customer ID.
3. Add the customer consent/update screen and the permission-gated GPS action.
4. Add staff history view with a dedicated RBAC permission and audit logging.
5. Test cross-customer access denial, revoked sessions, consent, accuracy, manual pins, and history immutability before production release.
