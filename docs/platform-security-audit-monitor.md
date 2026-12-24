# Platform Security Audit Monitor (branch only)

Owner-only Master Settings. Configure the provider target and least-privilege
read-only token through the UI (no token reveal). A separate runtime Worker
secret, `SECURITY_AUDIT_ROOT_KEY`, must be provisioned by the owner in a
future separately approved deployment. The new additive D1 migration must be
reviewed, backed up and installed separately before enabling the monitor.
No provider is activated by migration or code deployment.

GitHub requires access to repository traffic (Administration: read), repo
metadata/activity, collaborators, hooks and Actions as appropriate. Clone and
view totals are the provider's rolling 14-day aggregates, not individual
cloner identities. The current fork/collaborator snapshots provide the first
30 provider identities in the encrypted owner-only details. Approve a
baseline only after independently reviewing the full provider roster.
Cloudflare v2 Audit Logs Read permission provides a bounded 24h audit view
where available. Legacy fallback on unsupported v2 returns a bounded page
explicitly labeled legacy; a denial or rate limit never triggers fallback.
Login/actor/IP/resource coverage depends on the provider API and plan.

Read-only HTTPS requests use fixed official API origins (never user-controlled
URLs), reject redirects, bound responses at 512 KiB, time out at 8 seconds, cap
pagination at three pages and use explicit unavailable/limited/denied states
instead of fake zero counts. Existing five-minute Worker schedule checks
enabled providers every six hours; manual check requests are queued for the
next existing wake (15-minute minimum interval), not instant external calls.
The owner may configure a daily clone threshold (0 disables that alert).
A changed approved fork/collaborator baseline or exceeded threshold produces
a redacted in-app audit event and owner alert, deduplicated and cooled down.
There is no new scheduled trigger, webhook registration, SMS or paid service.

Only current encrypted metadata snapshots are retained (replaced on the
next successful check; failure clears stale snapshots; OFF clears snapshots).
UI suppresses snapshots older than 24 hours. Baselines retain only keyed
fingerprints, not actor identities. Raw provider responses, tokens, credential
values, identities, IP addresses, and URLs do not enter audit logs. The
owner-visible identity/IP data is bounded and scoped to encrypted snapshots.
No tenant controls, billing, frozen RouterOS or collector code are changed.

Tests use isolated SQLite and generated synthetic credentials with mocked
provider requests; they do not certify real provider permissions or availability.
