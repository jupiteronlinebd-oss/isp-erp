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

## Owner-approved retired staging archives (Cloudflare storage)

D1-08 accepts encrypted ISP-A and ISP-B SQL archives, and D1-06 accepts the encrypted Master Control SQL archive in the separately identified `retired_d1_archive_chunks_v1` auxiliary table. This table is not part of the original 411-table inventory or a live control-plane binding. Both target table definitions were installed and read back. The ordinary source/module table ownership and ERP permissions must not change. SQL constraints check format labels, sizes and source identities, not the cryptographic authenticity of arbitrary BLOBs; only the owner-side encrypt/decrypt workflow may insert archive payloads.

On the trusted owner Oracle terminal, with existing Wrangler OAuth and GPG, run `python3 archive_retired_d1.py --self-test`, then `python3 archive_retired_d1.py`. Save the independent 24+ character archive passphrase in the owner's secure recovery store, not in chat, GitHub, ERP environment or Cloudflare D1. The script checks exact database identities and schema, exports the three small databases (not the already backed-up main ERP), verifies an isolated SQLite restore against bounded source queries, encrypts with OpenPGP AES-256, inserts only ciphertext/metadata in the approved destination, reads back, decrypts and restores again, rechecks source parity, and prints aggregate receipts only. Bounded 40,000-byte ciphertext per archive per atomic insert; larger or changed schemas stop. It performs no source writes, deletion, binding changes or deployment. Native provider export/CLI behavior and actual source archive parity must still be verified on the real owner run. Local synthetic tests do not prove live archive migration. A verified archive alone does not establish service retirement or permission to delete still-bound sources. Any later retirement requires separate binding/dependency and independent recovery verification. Preserve all original data until safe retirement.

## Candidate runtime boundary: packet-loss history

The existing packet-loss report handler retains installation/Branch/POP and hardware permission checks. Its data read is now delegated to `workers/lib/packet-loss-history.ts`, which only requires the two monitoring sample tables and server-resolved authorized router IDs/names. It does not join or duplicate the canonical router table. The four SELECTs execute in one same-D1 batch; an incomplete batch is rejected. The legacy route still uses `env.DB`; no D1-05 binding is activated. The isolated SQLite test uses only those two monitoring tables: `node --experimental-strip-types scripts/test-packet-loss-history.mjs` (Node 22+). This is a read-path migration seam, not a general SQL federation or a migration of monitoring writes. Before a split binding can be used, verify exact installation-bound binding identities, authorization/mapping revocation races and read parity on the actual staged dataset; complete all writers, references, triggers/views, retention, transaction/delta and rollback gates. Existing cloud archive decrypt/restore receipt #7484774984 and seven-table staged copy #7484909145 are separate completed steps; do not rerun them. No live cutover or deployment is authorized by this change.

## Bulk snapshot data-only staging (owner Oracle host)

With all 411 original tables and 343 explicit indexes already installed, use the existing verified immutable owner SQLite recovery snapshot; do not repeat the live export. `module_bulk_import.py --self-test` tests typed SQL encoding, implicit rowid, sequence, exact projected FK schema, duplicate refusal and oversized-statement refusal. `--apply --included-quota-confirmed` is owner-side execution only after confirming included D1 read/write/storage allowance, private scratch space, and exclusive migration coordination. Pinned existing target identities and known active Worker versions must remain unchanged. The script exports/restores only unbound target modules for local preflight; generates bounded data-only insert SQL from the old snapshot, verifies exact local row/rowid/sequence/FK parity, imports only empty destination tables with Wrangler 4.171.1, then independently exports and verifies target content and original existing rows/archives. It checks cross-role parent projections against canonical target IDs and imports command references only after canonical command verification. Oversized or mismatched tables are deferred, never truncated/overwritten. Switch FIFO state is deferred until traffic history and sequence parity. No original production export or write, binding change, trigger/view activation, deletion, VACUUM or deployment. No full live delta/cutover acceptance. Local synthetic tests are not a live import receipt. Provider billing headroom and real owner execution remain necessary.

## Remaining preview and recovery archives

D1-10 has the separately allowlisted `retired_d1_archive_chunks_v1` destination for the existing preview and two recovery-probe databases. Keep the older three verified encrypted archives intact in D1-06/D1-08. `archive_remaining_d1.py` reuses the pinned archive and bulk-import helpers, the existing private owner key and unchanged Worker deployment guards. It compares a complete restored SQL dump against a freshly captured provider fingerprint of every original schema object, every table count, typed nonempty rows, implicit rowids and sqlite_sequence. No raw database values leave the provider/owner environment. Run `--self-test` for synthetic fingerprint and chunk checks; supply three exact provider fingerprints in `--expected` (preview, encrypted restore, recovery probe order). Recovery probes are processed before the larger preview. Only encrypted chunks are imported into D1-10. The actual owner execution must decrypt the readback and restore it again; an already existing archive is verified rather than overwritten. Any mismatched schema/rowid/sequence/digest or incomplete archive stops safely. Do not delete any source until a new provider fingerprint confirms no source change, independent key recovery is confirmed, and all active/deployment/repository/external dependencies have been retired. In particular the existing preview binding in wrangler.jsonc remains a dependency, and the production source and three old stage/control Workers remain bound. No live export of the main database, source writes, cutover, deployment or deletion. Synthetic tests are not evidence of an actual encrypted archive upload.
