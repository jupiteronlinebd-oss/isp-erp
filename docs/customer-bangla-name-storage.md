# Customer Bangla name storage

Client Add/Edit uses the existing nullable `customer_entry_values.name_bn` text
column, keyed by the existing customer ID. The JupiterBD production binding
was verified to already have this column on 6 December 2026 UTC. This release
must not add the column again, rewrite names, or change the migration ledger.

For a separate installation that does not have this column, confirm the schema
through the installation's normal read-only preflight and arrange a reviewed
additive schema update before enabling Bangla name entry:

```sql
ALTER TABLE customer_entry_values ADD COLUMN name_bn TEXT;
```

The SQL above is an installation prerequisite only where the column is absent,
not an instruction to execute against any live database. Older schemas can
still load or save a form without supplying a new Bangla name. An attempted
write to a missing column fails without partially changing the client.
