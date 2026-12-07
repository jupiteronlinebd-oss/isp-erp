# Module allocation preflight (Issue #524)

Owner direction: https://github.com/jupiteronlinebd-oss/isp-erp/issues/524#issuecomment-7481431215

This is a draft inventory assigning 411 actual source table names to ten logical roles. Initial assignments are heuristic and require review, especially customer/financial records, regulatory evidence, audit, staff, transaction-coupled operations, and protected router/control state. Do not move or delete records based on this file. The 8 existing D1 resources must not be deleted or repurposed. If the 10-database Free limit applies, only 2 additional resources fit.

Run on an isolated restored SQLite copy, never a live application database. Do not upload a snapshot, report, signed export link, passphrase or customer data to GitHub. The tool reads aggregate counts/bytes, schema names and FK definitions only. It always marks production_ready false. It requires dbstat support in local SQLite.

From tools/disaster-recovery:

    python3 test_module_plan.py
    umask 077
    python3 module_plan.py /path/to/verified-restored.sqlite > /private/path/module-report.json

Nonzero exit for missing/unassigned tables, integrity failure or FK violations. Cross-role FK column lists and views/triggers are review inputs, not authorization to remove constraints. Separate SQL statement, route/trigger, transaction, permissions, tenant scope, archive and reconciliation review is still required. Allocations from the restored copy do not prove production capacity or exact split size. Keep original encrypted snapshot and independent recovery media; verify row/key/hash/financial equality on each isolated migration and final write quiescence/delta reconciliation before any approved production switch. No new database, live migration, build, or deployment is created by this tool.

## Reuse the existing owner export without another provider export

The offline-only `snapshot.py restore-offline` command (Python 3.11+) accepts a private JSON config containing `sql_source` (path to the previously verified plaintext SQL in the private Oracle recovery directory), `sql_sha256` (the already recorded SHA-256 of that SQL, not of the encrypted file), and `tenant` (verified installation identity). Keep this config private. The source file and destination directory must be owner-only. Use a new destination in that directory; no overwrite. The command checks the input hash before/after import, defers indexes/views/triggers until the rows are loaded, rejects WAL changes, external attachment, integrity/FK or tenant mismatch, and publishes the isolated file only after checks. It is intended for the original trusted export, not untrusted SQL. This does not check full business row/financial parity against the source or certify an off-host encrypted backup.

    python3 -m unittest -v test_restore_offline
    umask 077
    python3 snapshot.py restore-offline /private/path/restore-config.json /private/path/restored.sqlite
    python3 module_plan.py /private/path/restored.sqlite > /private/path/module-report.json

Do not repeat the live export, and never publish any SQL, hash receipts with private paths, key, config, or unredacted report. Actual owner snapshot evidence and cross-role business transaction review are mandatory before any physical partition.

## Offline staged row parity

After constructing a reviewed isolated module copy (never the live binding), use:

    python3 -m unittest -v test_module_reconcile
    umask 077
    python3 module_reconcile.py /private/source.sqlite /private/staged-monitor.sqlite 05

The helper checks the complete source manifest, exact staged table inventory, column signatures (name, declared type, not-null, PK ordinal, generated-column kind), and a type-tagged deterministic multiset digest of all application-column values, including duplicates, NULLs and BLOBs. Only row counts and equality are reported; row digests and values are not printed. Both files must be private, distinct and quiescent. Run on private recovery media with sufficient local scratch disk: full-table sorting can be expensive, particularly on the actual ping history. It is a read-only offline comparison, not a replication or cutover tool. It does not prove implicit rowid identity, sqlite_sequence high watermarks, defaults, constraints/indexes/triggers/views, foreign-key semantics across roles, current source deltas, authorization or transaction equivalence. Reconcile all of those separately, including financial totals and BTRC retention. A passing result never authorizes physical split or production changes. No live export is needed for this step.


## Materialize the ten offline rehearsal databases

After a verified isolated restore, `module_stage.py` can construct ten new private local files with the exact draft table inventory, original table/index definitions, stored and generated values, implicit rowid and AUTOINCREMENT sequence continuity. It compares typed row digests and DDL, verifies each file's SQLite integrity, checks local FKs for tables without cross-role parents and verifies the original source hash is unchanged. A pre-existing output directory is refused. Source and destination must be private and the source must be quiescent. Python 3.11+ and sufficient free disk are required. Use only the trusted existing owner restore, never a live application database.

    umask 077
    python3 -m unittest -v test_module_stage
    python3 module_stage.py /private/path/restored.sqlite /private/path/new-rehearsal-directory

The output is deliberately **not runnable or importable into live D1**. Foreign keys to other roles remain in their original table DDL. They are counted, not silently removed or treated as validated. The full original view and trigger definitions are retained in a private schema-review.json instead of executed; their runtime semantics are not yet adapted. Only a fully verified rehearsal receives REHEARSAL_ONLY.json. Never reuse partial output. No provider API calls, live binding changes, production deletion, credentials, or service operations occur. Report only the aggregate rehearsal result, not local database files or schema metadata. This is a physical offline row-copy and parity exercise, not a production cutover or proof of cross-module transaction, financial, regulatory, tenant or delta parity.
