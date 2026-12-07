# Module allocation preflight (Issue #524)

Owner direction: https://github.com/jupiteronlinebd-oss/isp-erp/issues/524#issuecomment-7481431215

This is a draft inventory assigning 411 actual source table names to ten logical roles. Initial assignments are heuristic and require review, especially customer/financial records, regulatory evidence, audit, staff, transaction-coupled operations, and protected router/control state. Do not move or delete records based on this file. The 8 existing D1 resources must not be deleted or repurposed. If the 10-database Free limit applies, only 2 additional resources fit.

Run on an isolated restored SQLite copy, never a live application database. Do not upload a snapshot, report, signed export link, passphrase or customer data to GitHub. The tool reads aggregate counts/bytes, schema names and FK definitions only. It always marks production_ready false. It requires dbstat support in local SQLite.

From tools/disaster-recovery:

    python3 test_module_plan.py
    umask 077
    python3 module_plan.py /path/to/verified-restored.sqlite > /private/path/module-report.json

Nonzero exit for missing/unassigned tables, integrity failure or FK violations. Cross-role FK column lists and views/triggers are review inputs, not authorization to remove constraints. Separate SQL statement, route/trigger, transaction, permissions, tenant scope, archive and reconciliation review is still required. Allocations from the restored copy do not prove production capacity or exact split size. Keep original encrypted snapshot and independent recovery media; verify row/key/hash/financial equality on each isolated migration and final write quiescence/delta reconciliation before any approved production switch. No new database, live migration, build, or deployment is created by this tool.
