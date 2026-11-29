# Personal and Merchant MFS evidence intake — draft acceptance boundary

This increment uses the existing Payment Settings, deployment-owned tenant identity, encrypted vault codec, canonical customer resolver and `payment_reference_registry`. It does not introduce another financial settlement engine. The older unmerged evidence prototype in PR #887 must be consolidated into this contract before integration; never ship two listener endpoints or stores.

## Disabled defaults

- Three additive tables; do not apply migration to production from this draft.
- New receiver records are sandbox and OFF. Device enrollment is explicit, admin-only, and starts inactive. Approval is separate; revocation is permanent for that enrollment.
- `MFS_SMS_INGEST_MODE=review-only` must be explicitly authorized for an isolated test environment. Absent or any other value is disabled. Live evidence is not enabled in this increment.
- `EXPO_PUBLIC_ENABLE_MFS_SMS_LISTENER` defaults to false in both EAS profiles. Android enrollment requires an explicitly configured HTTPS ERP origin, current administrator authorization, named device and consent. Web/iOS/ordinary staff cannot enroll through the app. Device credential stays in Expo SecureStore, cleared locally on logout. This is an enrollment UI, not a native capture implementation.
- No SMS or notification permissions are requested. No forwarding, background listener, notification package allowlist, native service or APK is claimed complete. Native receiver implementation must restrict capture to verified official provider receipt templates and approved app/package identities, exclude OTP/PIN and unrelated messages locally, provide visible ongoing opt-in/OFF controls, stop on logout, revocation or policy loss, and pass signed APK/device and applicable Android permission-policy acceptance before enabling capture.

## Review-only protocol

POST `/api/mfs-personal-webhook` over HTTPS; header `X-MFS-Config-ID` selects an explicitly enabled sandbox receiver, `X-Webhook-Secret` is its one-time random 256-bit secret, `X-Device-UUID` is the server-generated enrollment ID, and `X-Device-Token` is a separate one-time random 256-bit device credential. Both secrets are hashed at rest. JSON contains exactly `captured_at` (UTC ms, five-minute freshness window), `event_id` (UUID), `sender_id`, and `raw_message` (bounded to 2048 characters). Only server-resolved tenant, receiver, device, current owner role and provider grants are trusted. No client-supplied tenant, customer, amount or invoice ID is accepted. Exact retries are idempotent; conflicting event IDs and repeated transaction references are rejected. Raw recognized receipt text is encrypted using the existing AES-GCM codec and a purpose-separated receipt context; list output is masked and never returns raw messages or stored credentials. Rejected spoof evidence does not retain raw text. Unauthenticated requests are denied before body parsing.

Synthetic Bengali and English receipt fixtures test the parser, not verified official provider message templates. The configured sender identifier is a filter, not proof of origin or funds. A present but invalid reference never falls back to phone matching; otherwise require one unique registered phone match. Candidate invoice balance must be exact in integer poisha and exclude archived, paid, cancelled and reserved/pending amounts. Name attribution is not inferred from the candidate customer's name. A matching receipt remains UNMATCHED_REVIEW until independent financial verification or the existing audited manual approval flow. A link to existing collection is not a payment posting.

## Financial safety

The live schema has `payments`, `payment_checkout_attempts` and `payment_reference_registry`, not `payment_transactions`. Check all existing authoritative records plus case-insensitive tenant/TrxID evidence uniqueness. Never reserve the actual financial posting lock from unverified SMS, which could block a legitimate official merchant callback. The existing atomic posting registry remains the final cross-channel duplicate lock. No evidence ingestion changes invoices, payments, finance, router state or PPPoE. The existing SKIPPED_MANUAL_BLOCK guard is untouched. Auto-renew is a stored preference, not activated behavior. Do not mark an invoice paid or renew a line based on a signed device message alone.

## Release gates

Run exact-head TypeScript, canonical regression and the isolated SQLite/WebCrypto test in the existing Cloudflare upload-only pipeline. Real provider templates, native capture/permissions, signed Android APK/device acceptance, two isolated tenant installations and actual independently verified settlement are additional gates. No production release or migration is authorized merely by this draft.
