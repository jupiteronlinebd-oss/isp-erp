# D1 schema compatibility — candidate only
Base 5478fa32e0f2456696eea292871d5beeff909890. No production mutation or deployment.

- Keep the canonical 2026-12-24-sms-delivery-projection.sql unchanged. Select only a compatible projection schema; if missing, retain authoritative report sources and report incomplete coverage rather than query legacy sms_logs as a projection.
- Preserve enterprise_staff_scopes VIEW exactly.
- Add migrations/2026-12-25-customer-connected-device-history.sql; requires the existing installation authority. Scope profile history reads by verified tenant and existing customer authorization. No backfill or writer is introduced; the new table starts empty. Future verified device event ingestion remains separate.
- pop_wallet_balances: no canonical object/reference found; existing reseller_wallets/reseller_wallet_entries are the authoritative model. No new wallet table, balance change or payment mutation.
- saas_module_grants: canonical apps/control-plane/schema.sql; main Worker DB is not that registry. Keep binding and permission logic intact.
- No PayBill or webhook route changes.
- Full QA pending; do not merge or deploy. Existing root-owned release migration allowlist/recovery checks require review for the new history migration. Do not bypass them or run any migration without final owner approval.
- Synthetic test: python3 scripts/test-d1-schema-compatibility.py. Test added; actual CI and exact candidate build results not yet verified.

Follow-up: registered the synthetic migration regression in the canonical preflight matrix; tests also execute the production selector SQL against legacy, compatible and partial synthetic schemas. Live D1 metadata-only query confirmed the selector executes successfully and returns no compatible projection before migration. That is not a production migration or a full QA pass.

Owner-approved follow-up: 2026-12-25-customer-connected-device-history.sql registered in the explicit planner, installer and preflight digest allowlists (51aba0b9bbb328678cc542cf4a2d913e552c4243fb12b221e36b2f0ae1e80584); added prerequisite checks and adjusted canonical migration tests. Fast-track policy recorded in AI_RULES.md. The source registration is not proof of installation of the root-owned bundle or completed QA. No production writes. Local exact-candidate build and regression tests still required.
