# Approved protected regression-loader correction

Status: implemented after scoped owner permission and qualified locally;
exact integrated remote CI and post-live acceptance remain pending.

Base: `6474a37c949041181da71e59031287d007e6876c`.

The continuation was integrated with
`b85d843cfa0e84063fedb0d1eb3425ea85137ef9` before final qualification. That
upstream commit also makes the real readers load only at their asynchronous
read call sites. It fixes the original initial-import failure without changing
the protected tests. This separately approved candidate retains the exact
helper mappings and unchanged assertions. The prior manifest, all 67 original
descriptors, the owner-confirmed baseline and all 13 earlier approval records
are byte-identical on the two bases. Every local check listed below was rerun
after the b85 integration and passed.

The actual self-hosted build and network jobs failed before exercising their
assertions because two isolated test import maps omitted the new real
`mikrotik-traffic-read.server` dependency. The initial reviewed diff is retained
in `protected-test-loader-proposal.patch`; it passed `git apply --check` before
permission and is historical proposal evidence rather than the final diff.

The owner then approved the limited test and integrity-record correction:

> হ্যাঁ, শুধু এই সীমিত test ও integrity-record সংশোধনের অনুমতি দিলাম

Applying the initial correction exposed one more omitted real read helper,
`mikrotik-queue-read.server`, in the same operations test's workspace import
map. Completing this exact dependency map is part of the same approved loader
correction. It uses the actual source module, with no catch-all import handler,
stub, assertion change or new protected product component. The final operations
hash below therefore differs from the initial traffic-only proposal.

## Exact requested source scope

1. `scripts/test-mikrotik-agent-operations.mjs`: load the real traffic-read
   helper in the existing collection-module import map and the real queue-read
   helper in its existing workspace-module import map.
2. `scripts/test-router-agent-schema-compat.mjs`: add the exact helper branch
   before the existing unexpected-import assertion.

No assertion is removed, no unknown import is accepted and no test is skipped.
These changes have no production payment, router, credential or UI effect.
The concrete risk is an incorrect test dependency mapping; loading the real
helper and running the existing full assertions addresses it.

| Protected test | Previous SHA256 | Final candidate SHA256 |
| --- | --- | --- |
| Operations | `5b78e6b1c54cf7084eaeda079487688a7423e57249bea6ac552c01b63182aa7b` | `90840305b82c760d7b7c173eb66216bcb732da074590ef14a2c49f5ba1235728` |
| Schema compatibility | `d6608f6c9db2918413183652d49e38e0d22e4c342afb35043a54495d3af557c2` | `1672fe20e957b4e50e3d9b64662107659f6d4cbf7371c2c9852f157c0abce4ad` |

## Exact integrity-record scope

The original freeze guard had no candidate-exception handling for these 67
protected descriptors. All 67 original descriptors and hashes, the complete
owner-confirmed baseline, and all thirteen preceding approval records remain
unchanged. The manifest appends only
`protected-test-loaders-2026-12-08`, covering the two exact tests and the exact
changed freeze guard. No replacement accepted baseline was written.

The guard pins the complete original descriptor and preceding-record digests,
the exact candidate record template, literal owner permission, paths, original
hashes and new test hashes. It verifies its own source against its candidate
record. To avoid a self-referential hash, the independent Phase 1 check pins
the complete new guard hash and the entire new record including that hash.
The previous payment-candidate validation remains intact. Missing, duplicate,
unknown, extra or altered exception records and arbitrary source drift fail.
There is no generic bypass, hash-refresh mode or coverage reduction.

| Integrity item | SHA256 |
| --- | --- |
| Original protected descriptors, including original hashes | `3ce8ae38b03fe128c5dbdc7b93785901224b3547ea8105f178547806f91d893a` |
| All thirteen preceding approval records | `133945592045e0b6bf9d3ecd81a84b4808151f9626cec7c1829785320216fd2d` |
| Original freeze guard | `d83a7ae152e3bd1816acc062c4e299103b668caec8fcf06cd96d745c12bcfa6b` |
| Approved freeze guard candidate | `1fd5f97591a59d508be400fdc268fe9750bcadddb94630af7534222f5b58c272` |
| Complete appended candidate record | `e16ff2ae2458dcbd79b7a501c66ca1aea0cd5bdf063cb8cc179ccd58f484e082` |

## Completed local validation

- `node scripts/test-mikrotik-agent-operations.mjs`: PASS, including the real
  handler/SQLite checks, 5,201 inventory accounts, 5,100 sessions, typed ACKs,
  atomic receipts, exact-session authority and token/tenant/pause/version races.
- `node scripts/test-router-agent-schema-compat.mjs`: PASS for legacy, modern,
  missing optional metadata, rejected keys and unexpected database errors.
- `python3 -B scripts/test-mikrotik-pppoe-agent-migration.py`: PASS, including its
  actual webhook and complete operations subtests.
- Both integrity guards pass. The freeze guard adds 26 record-mutation checks
  and three candidate-source drift checks. Phase 1 checks 34 manifest mutations
  and 17 source-file drift cases, including the independently pinned guard.
- AST comparison confirms every existing assertion call is byte-identical:
  338 in operations and 30 in schema compatibility. Unknown-import rejection
  is retained. The complete original baseline, all 67 descriptors and all
  thirteen preceding approval objects compare identically to the parent.
- Scoped diff whitespace validation passes. These are local results, with no
  provider call, physical RouterOS execution, production write or deployment.

## Validation and rollback

The complete regression suites, Python wrapper and both negative-fixture
integrity checks above are complete. The root agent retains the integrated
build and exact-head remote CI gates and records them separately. Reverting
this candidate's scoped diff restores the prior files;
the historical baseline and preceding approvals remain unchanged throughout.

This request does not authorize expired-profile protocol changes, deployment,
host activation, production database writes or any live router operation.
