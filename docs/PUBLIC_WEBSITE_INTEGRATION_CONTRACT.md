# JupiterBD public website ↔ ERP integration contract (implementation gate)

## Existing backend
- Staff-managed `customer_requests` in migration `0006_customer_requests.sql`.
- Staff route `/customers/requests` creates `JBD-REQ-XXXXXXXX` numbers and records applicant name, phone, email, address, package and notes.
- Current worker authenticates ERP API requests; no anonymous application or status endpoint exists.
- Network ingest/status endpoints are staff-only; do not expose device IPs, router names, tokens, customer sessions, or telemetry publicly.

## Proposed public API (NOT ACTIVE)
1. `POST /api/public/connection-applications`: validate name, BD mobile, area, package, address and consent; rate-limit by IP and normalized phone; require server-verified Turnstile; create request with random unguessable tracking secret; return request number once. Never accept client-supplied status or trust a browser-supplied price.
2. `POST /api/public/connection-status`: require request number **and** verified one-time code delivered to the registered phone (or a securely issued high-entropy capability token); enforce attempt limits and constant generic errors; return only coarse status, never applicant name, phone, address or internal remarks.
3. `GET /api/public/network-summary`: publish only explicitly approved area-level maintenance notices from a separate public notices table. No inference from private router heartbeats; no sensitive device or client data. If no verified notices exist, return `status: unavailable`, not `operational`.

## Release gates
- Add Cloudflare Turnstile secret and site key, SMS/OTP provider or secure capability-token issuance, and abuse controls.
- Add dedicated public API handlers before the worker's staff-auth gate, with strict CORS to `https://jupiterbd.net` and `https://www.jupiterbd.net`, method restrictions, input size limits, security headers, no-store responses and audit logs.
- Migrate D1 safely and test existing staff customer request flows, billing, and MikroTik ingestion unchanged.
- Integrate website only after endpoints pass deployment checks; retain WhatsApp fallback until then.
- Confirm GitHub merge, Cloudflare production deployment and real end-to-end testing separately.

**This document is a contract and checklist only; it does not implement or activate these APIs.**
