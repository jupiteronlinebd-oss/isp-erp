# Unified Login production preflight

PR #320 introduces a shared login endpoint for staff email and customer code. It does **not** yet provide an independently editable username field for every account. Never claim the full username requirement is delivered until that feature is implemented.

## Read-only D1 checks (run against the intended database before applying the identifier-guard migration)

```sql
-- Staff duplicate identifiers, including disabled accounts
SELECT lower(trim(email)) AS identifier, count(*) AS total
FROM staff WHERE email IS NOT NULL AND trim(email)<>''
GROUP BY lower(trim(email)) HAVING count(*)>1;

-- Customer duplicate identifiers, including inactive accounts
SELECT lower(trim(client_code)) AS identifier, count(*) AS total
FROM customers WHERE client_code IS NOT NULL AND trim(client_code)<>''
GROUP BY lower(trim(client_code)) HAVING count(*)>1;

-- Cross-type collisions, including inactive accounts
SELECT s.id AS staff_id, s.email AS staff_identifier,
       c.id AS customer_id, c.client_code AS customer_identifier
FROM staff s JOIN customers c
ON lower(trim(s.email))=lower(trim(c.client_code))
WHERE s.email IS NOT NULL AND c.client_code IS NOT NULL
AND trim(s.email)<>'' AND trim(c.client_code)<>'';
```

All three queries must return **zero rows** before applying `migrations/2026-11-11-unified-login-identifier-guards.sql`. A successful TypeScript build does not prove this migration can apply to production D1. If duplicates exist, stop; resolve them through an audited account-owner review, not automatic reassignment.

## Security validation before merge

1. Existing admin/staff login, wrong password, disabled account, GPS validation and rate limiting.
2. Client code login, wrong password, disabled portal, and correct redirect to `/client`.
3. POP staff with and without `branches.view` and active assigned scope; cross-POP access must return 403.
4. Same identifier across staff/customer must not silently authenticate either account.
5. All login pages, direct URLs, API endpoints and sessions must enforce their own authorization; a redirect alone is not access control.
6. Check fresh D1 migration application and rollback/recovery plan in an isolated database.
7. Verify live Cloudflare deployment separately from draft PR CI.

Do not merge or deploy until these checks are evidenced. Existing financial data and network telemetry must remain untouched.
