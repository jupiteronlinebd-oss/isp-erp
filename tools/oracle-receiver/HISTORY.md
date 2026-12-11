# Oracle history integration and activation evidence

This package implements an optional Oracle history transport. It is disabled by
default. Code qualification is separate from deploying the receiver, reconciling
the live source and enabling ERP reads. No completed ten-D1 cutover is asserted.

## Existing archive receipt

The owner reported these completed checks on the Oracle host during the
2026-12-07/08 recovery session. They are historical receipts, not a new inspection
of the host by this change.

| Archive table | Archived rows | Original through-ID |
| --- | ---: | ---: |
| `network_router_ping_samples` | 486,781 | 486,781 |
| `network_custom_ping_samples` | 29,193 | 29,193 |
| `network_traffic_samples` | 14,194 | 14,194 |

The two archive databases are under `/srv/jupiterbd/history/archive`. The existing
loop image is `/mnt/jupiterbd-data/history-volume/history-50g.img`, mounted at
`/srv/jupiterbd/history`. Its logical size was 53,687,091,200 bytes (50 GiB), and
the corrected allocated size was 53,687,099,392 bytes. The owner reported matching
archive checksums and approximately 88 GiB remaining on the backing data disk.
This is reserved space on the existing data disk, not an additional physical disk.
The sparse-file/trim correction must not be undone or repeated as a reformat.

The existing archive is a fixed prefix. Its presence does not establish that
records created after those cutoffs are already on Oracle.

## Private receiver configuration

`HISTORY_CONFIG` selects a private JSON file, readable by the receiver process.
Absent configuration leaves `/history/v1` disabled. Configuration supplies
`version: 1`, `tenant_id`, `source_db_id`, `source_sha256`, `archive_dir`,
`runtime_dir`, `hmac_key_file`, `ping_archive_sha256`, `graph_archive_sha256`, and
an explicit `initialize_empty_tail` boolean. Values must come from the verified
installation and archive receipts; no tenant, source ID, archive hash or key is
inferred from an HTTP request.

The two archive filenames are fixed. Archive and runtime directories must be
different private canonical directories on the same filesystem. Private files
use mode 0600 and private directories use mode 0700. The dedicated signing key is
32–256 bytes. `initialize_empty_tail` permits an empty durable tail only for the
already validated prefix. It does not certify later source coverage.

The container must actually have the required private mounts and configuration.
The [code deployment workflow](DEPLOYMENT.md) installs code only; it does not
modify production mounts, environment files, keys or data. Successful legacy
receiver health is not proof that this optional history service is configured.

For verified NMS archives, an optional `nms_archive` object in the private
receiver configuration contains exactly `sha256`, `covered_from` and
`covered_through` (inclusive complete UTC dates). Set these only after
independently reconciling the source and archive across that entire interval.
The receiver reads `nms-history.sqlite` from its existing private archive
directory. The ERP must pin the same digest with `ORACLE_NMS_ARCHIVE_SHA256`.
This opt-in serves only custom NMS graph date ranges covered by the archive.
Requests outside coverage fail rather than falling back to D1 and reporting a
partial graph. This setting does not switch NMS ingestion, rollups or current
status to Oracle.

## Authenticated transport and durability

All operations use `POST /history/v1` with an HTTPS URL configured on the server.
Requests carry `X-Jupiter-History-Timestamp`, `X-Jupiter-History-Nonce` and
`X-Jupiter-History-Signature`. The lowercase hexadecimal HMAC-SHA256 covers the
exact UTF-8 bytes of:

```text
timestamp + "\n" + nonce + "\nPOST\n/history/v1\n" + raw_json_body
```

The protocol requires a canonical UUID nonce, a timestamp within 60 seconds, and
a private persistent replay ledger. It authenticates a cold request before
loading archive helpers, constructing the history store or creating state files.
Requests and responses are bounded to 1 MiB. ERP requests have a ten-second
deadline and reject redirects. Paths, SQL and archive pins cannot be selected by
an HTTP caller.

History HTTP requests now use a nonblocking single-request admission gate, matching
the store's existing serialized IO. A busy request receives `503 history_busy`
with its unread connection closed; it does not enter a publication queue or
consume a replay nonce. Body reading, initialization admission and store execution
share an eight-second monotonic request budget. Invalid signatures are checked
before waiting on the store lock. SQLite busy/progress limits and checkpoints
after validation and immediately before commit stop expired, uncommitted work;
history rows, sequences and authenticated coverage roll back together.

This is a cooperative admission/publication budget, not a hard wall-clock bound
on a cold archive scan, filesystem IO, SQLite commit/fsync or response delivery.
An already-started commit can succeed even when the caller receives a timeout or
no response. The existing publisher must reconcile `publisher_status` and retry
with a fresh nonce; timeout is never proof of rollback. Actual HTTP regressions
cover blocked admission, busy rejection, precommit rollback and a committed
publication followed by a response timeout.

`publish_window` accepts at most 512 exact-schema rows from one of the three
history families. The publisher supplies the original IDs, sequence and complete
source window. Rows and authenticated coverage state commit together using a
SQLite transaction with `synchronous=FULL` and DELETE journaling. A process/file
lock serializes publication and reads. The authenticated state includes source
and archive pins and each family's cutoff, count, typed digest and sequence.

An identical retry uses a new nonce and does not duplicate rows. A conflicting
event, stale/forward cursor inconsistency, invalid pin or state mismatch fails
closed. Numeric ID gaps alone cannot prove that no source row was omitted; the
canonical publisher and its qualified source policy must establish that fact.
No publication deletes, truncates or renumbers source records.

A process-memory validation cache can reuse schema, state-MAC, typed-row digest
and FK results only for the exact complete tail-file SHA256 already validated.
Full archive/tail byte hashes remain mandatory; file identity and change-time
continuity are additional snapshot checks, never substitutes for a checksum.
Opening a SQLite snapshot and hashing a pathname must describe the same file;
replacement during validation, query opening or archive attachment is rejected.
Read helpers receive the validated tail SHA rather than pinning a new,
unvalidated file after state validation. Packet-loss tail reads are also bounded
by each family's authenticated cutoff.

The cache returns independently decoded state and is invalidated before every
publication attempt, including duplicate or rolled-back writes, and on observed
validation/read failure or close. Restart starts with full validation; publication
continues to validate state inside its write transaction. Repeated reads of
unchanged bytes avoid repeated Python typed-row scans, but still hash complete
files. Cold archive initialization, growing tails and end-to-end ten-second
reader latency remain actual-host acceptance requirements.

## Canonical source publisher

`app/lib/oracle-history-publish.server.ts` is called from the existing ERP
five-minute schedule after the installation gate. It is separately disabled by
default, so catch-up can run while report reads still use the original source.
Its transport uses the same private URL, source ID and dedicated key as above.
Publication additionally requires
`ORACLE_HISTORY_PUBLISH_MODE=verified-append-only-v1` and a private
`ORACLE_HISTORY_PUBLISH_POLICY` JSON value of at most 16 KiB:

```text
version: 1
tenant_id, source_db_id, source_sha256
archive_sha256: {ping, graph}
baseline_verification_sha256
prefixes:
  network_traffic_samples: {through_id, row_count, source_sequence, row_sha256}
  network_router_ping_samples: {through_id, row_count, source_sequence, row_sha256}
  network_custom_ping_samples: {through_id, row_count, source_sequence, row_sha256}
```

`baseline_verification_sha256` identifies an independently retained reconciliation
report. It is an operator attestation pointer. Supplying a hash is not a technical
proof that an external source freeze or no-delete policy was implemented.

The sender resolves installation identity itself and selects the source through
`resolveRawHistorySource`. Absent or disabled raw-source mode preserves `env.DB`;
the separately qualified mode below selects `DB_RAW_HISTORY`. The sender accepts
no caller-supplied rows, SQL, tenant, source identity or cursor. An
authenticated `publisher_status` response supplies durable receiver coverage and
the original prefix receipts. Per-family source selection checks exact original
table SQL, column shape, intrinsic rowid identity, sequence continuity and
retained counts, and obtains its complete ordered window
in one primary-source SELECT snapshot. It sends at most one bounded window per
family in one invocation and verifies the receiver acknowledgement. Retries use
the receiver's persisted coverage and fresh nonces.

The three raw insert sites, publisher and reader coverage-MAX queries now share
that source selection. The source transition remains disabled until its complete
retained-copy, physical binding, placement and live handoff requirements are
accepted. Changing only the Business binding still does not establish a durable
source handoff; none of these callers may guess a substitute source.

Retained-count reconciliation remains exact. When the bounded candidate contains
every ID after the acknowledged cursor, the sender uses total `COUNT(*)` minus
the candidate count. The condition compares the candidate maximum with the source
maximum in the same primary SELECT. It uses the complete candidate, not the
smaller byte-limited publication window. Larger backlogs keep the original
`id <= cursor` prefix count. ID gaps and deleted retained rows remain detectable.

The complete-count path used SQLite's page-counting implementation in local
fixtures; it still visits btree pages and is not constant-time storage work.
On synthetic 60,000-row prefixes, the actual generated query used 600/700 VM
steps when caught up and 98,000/103,500 with 512 later rows (SQLite 3.53.1/3.46.1).
At 513 later rows it correctly selected the original scan path, using
336,900/342,500 VM steps. These are local execution measurements, not D1
`rows_read`, billing receipts or actual-host timing.

The prior full-scan workload estimate of roughly 152.7 million prefix row visits
per day (530,168 archived rows × 288 five-minute invocations) still applies if
every invocation needs the fallback, before growth or other queries. Current
[Cloudflare D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)
lists 5 million daily read rows on Workers Free and 25 billion monthly included
read rows on Workers Paid. The connected account's current plan and included
allowance have not been verified by this code qualification. Measure actual
D1 `meta.rows_read` and total account usage before activation under the owner's
zero-incremental-spend rule. The 512-row-per-family publication bound also needs
arrival-rate and outage-backlog qualification. Do not suppress completeness
checks or infer permission to enable the mode from an optimization result.

The existing archive producer/reader contract requires a nonempty prefix for
each archived family. The owner's three archives satisfy that requirement;
publishing from an installation with an empty family needs separate producer and
reader qualification.

## Optional complete retained-source binding

`app/lib/raw-history-source.server.ts` provides a default-disabled source seam
for all three raw tables. `RAW_HISTORY_SOURCE_MODE=retained-source-v1` requires a
distinct `DB_RAW_HISTORY`, the qualified `RAW_HISTORY_SOURCE_POLICY`,
`ORACLE_HISTORY_MODE=pinned-v1`, and the existing verified publisher mode/policy.
The logical `ORACLE_HISTORY_SOURCE_ID` remains the original source lineage;
physical target database and generation IDs are separate receipt fields.
Absent mode or `disabled` keeps the original binding without loading optional
source dependencies. An enabled mode that fails qualification returns unavailable
without falling back to Business or another raw store.

The participating insert sites are legacy traffic and built-in/custom ping
ingestion in `handleNetworkIngest`, and the one-to-six built-in ping batch in
`handleMikrotikAgentPing`. They preserve original INSERT values, AUTOINCREMENT
identities and `UNIQUE(router_id,event_id)` / `INSERT OR IGNORE` deduplication.
Authentication, current router ownership, collection policy, target names and
addresses, rate limits and mutable liveness/control metadata remain canonical on
`DB`. Only server-validated router IDs and custom target keys are propagated to
the raw store. Those key-only parents cannot authorize a request or supply
credentials, permissions, names or current configuration.

The private offline [`raw_history_source.py`](../disaster-recovery/raw_history_source.py)
prepares a new mode-0600 SQLite file in a private owner directory. It copies the
complete retained rows, original table/index DDL, implicit rowids and original
sequences of all three families, rather than initializing an empty queue. New
read-only connections independently compare typed rows, IDs, sequences, parent
keys, schema and the existing Oracle prefix receipts. It does not import a D1,
change a binding, modify the source or activate a writer.

The new store contains an immutable control receipt, the exact schema contract,
key-only parent anchors and their restrictive guards, and six exact raw guards:
one `BEFORE UPDATE` and one `BEFORE DELETE` abort trigger for each raw table. These
guards belong only to this new retained-source contract. Original source mode
continues to require its original zero raw-table-trigger shape. Runtime
qualification checks the receipt and publication-policy identity, exact schema,
foreign-key enforcement, column/rowid shape and valid ID/sequence floors. Raw
admission rechecks the receipt, schema, FK state and sequence bounds in the same
batch as parent propagation and the fixed raw INSERTs. It does not run a complete
prefix `COUNT(*)` for every incoming sample; exact retained-count reconciliation
remains part of the scheduled publisher.

Only the exact independently observed native `_cf_KV`
`(type,name,tbl_name,sql)` tuple is excluded from the schema comparison. This is
not an exemption for an object name or prefix: altered or unexpected provider
objects remain unqualified. The selector does not query provider metadata values.

The trusted policy, limited to 24 KiB, records:

```text
version: 1
tenant_id, source_db_id, target_database_id, generation_id
source_snapshot_sha256, oracle_policy_sha256, transfer_verification_sha256
writer_quiescence_sha256, final_delta_sha256
allocation_approval_sha256, capacity_acceptance_sha256
capacity_bytes, capacity_limit_bytes, schema_sha256
tables:
  <each raw table>: {rows, max_id, source_sequence, row_sha256,
                    table_sql_sha256, columns_sha256}
```

The quiescence, final-delta, allocation and capacity hashes are evidence pointers,
not proof that those live actions or approvals occurred. Offline verification
explicitly leaves production readiness, physical binding, live writer quiescence,
live final-delta verification and pruning authorization false. It cannot identify
the physical database behind a Worker binding, stop old writers, establish
ongoing growth capacity or accept a role allocation. The supplied capacity bounds
must be positive and at most 400,000,000 bytes; the prepared file must fit the
supplied receipt. These checks do not measure future growth on the provider.

A single `DB_RAW_HISTORY` containing all three families is an unaccepted physical
allocation change from the original role-05 Ping / role-06 Graph plan. That
placement, live transfer and recovery must be separately accepted within the
ten-new-D1 design. The existing source and its duplicate-event authority remain
retained. This mode does not reclaim their space or authorize source pruning.

## ERP report paths

Configure `ORACLE_HISTORY_MODE=pinned-v1`, `ORACLE_HISTORY_URL`,
`ORACLE_HISTORY_SOURCE_ID` and the dedicated `ORACLE_HISTORY_HMAC_KEY` only after
the activation evidence below is complete. The URL must be HTTPS and its path
must be exactly `/history/v1`, without embedded credentials, query or fragment.
Absent mode or `disabled` retains the existing D1 report path. An enabled Oracle
error produces an unavailable response; it never substitutes incomplete D1 data.

| Operation | Integrated caller | Preserved behavior |
| --- | --- | --- |
| `btrc_daily` | `app/routes/btrc-traffic-graph.tsx` | Recorded daily samples, branch/POP and graph-share scope, separate CSV permission and export audit. |
| `packet_loss` | `workers/app.ts`, `handlePacketLossHistory` | Current router/inventory permissions, pagination, target/date filters, summary, hourly buckets and metadata. |
| `traffic_series` | `app/routes/api.traffic-graphs.tsx` | MikroTik interface discovery, measured interfaces, raw/hourly/daily/custom/lifetime series, CSV and recorded-interface discovery before graph configuration. |
| `gateway_sla` | `app/routes/settings.upstream-failover.tsx` | Original 24-hour gateway grouping, availability, online-only latency, mean loss and latest recorded sample; installation-admin and active-router scope revalidated after IO. |
| `ping_target_observations` | `workers/app.ts`, `handleNetworkPingTargets` GET/HEAD | Exact audited target revision, complete active-router set and matching raw destination above the recorded source-ID fence; current session, target/audit, router and control-revision rechecks. Configuration remains unverified. |
| `router_live` | `app/routes/api.mikrotik.workspace.ts`, recorded readings | Original current ping/aggregate traffic and last-hour graph SQL, configured unknown targets, real zero/null values, freshness and ordering; current session, mapping, policy and revision rechecks. |
| `ipam_probes` | `app/routes/api.ip-management.tsx`, map probe callback | Original latest gateway/custom destination latency, lexical lower cutoff and destination matching, without inventing an upper time bound. |
| `ingest_status` | `workers/lib/oracle-network-status.ts` through the original Worker handler | Original ping-only and full status measurements, policy filtering after the full-mode global history limit, and 24-hour traffic with boundary predecessors. |
| `collection_evidence` | `app/lib/collector-operations.server.ts`, collector operator view | Original router-ping/traffic receipt timestamp combination, lexical UTF-8/BINARY and NULL behavior, inactive/retired-router evidence, canonical non-raw evidence and current operator/scope/control-revision rechecks. |

Canonical ERP data supplies tenant identity and current router IDs/names. Minimum
required source through-IDs come from the shared qualified raw-source selector.
The remote archive never supplies current
permissions. Report callers re-read session and scope after remote IO; BTRC shares,
tenant ownership and selected packet inventory active state are checked again.
Returned packet data is projected to the existing report fields, excluding raw
payloads. Equal numeric IDs in the two ping families remain separate records.

### Destination observations are not configuration acknowledgements

The frozen RouterOS payload reports a target key, address and time, but no
configuration generation. A same-second A-to-B-to-A edit could therefore make
an old A sample satisfy the former timestamp/address predicate. Earlier receipts
and tests of `allRouterPingConfigAcked` / `ping_target_acks` remain historical
implementation-parity evidence; their configuration-ACK interpretation is
superseded. Existing archives, raw records and historical source captures are
unchanged.

Target create/edit now records the configuration, exact audit snapshot and a
completion assertion in one canonical D1 batch. Its latest qualifying audit ID
is the server revision. Creation receipts use the target key; edit receipts use
the numeric target ID. The snapshot includes canonical name, address, target key,
enabled state and timestamp, plus the logical source identity and the maximum of
the observed raw ID and AUTOINCREMENT sequence. Missing, malformed or mismatched
latest receipts cannot reuse an earlier qualified revision. PATCH reads the latest
scoped audit ID together with its target before-image and compares that same ID
inside the configuration UPDATE using NULL-safe equality. A same-second
A-to-B-to-A edit that restores every target field still advances the audit and
therefore rejects a suspended older write and its stale observation fence. A
legacy target with no audit uses the explicit NULL case; unrelated audit rows do
not create a conflict. This guards changes between server preflight and commit.
It does not detect an older client draft submitted in a later independent HTTP
request, because the UI does not supply an expected revision. The `legacy-d1`
fallback identity is valid only while both external raw-source and Oracle read
modes are disabled.

`ping_target_observations` reports a matching destination only when every active
router has its own raw sample strictly above that fence and within authenticated
coverage. The caller rechecks the audit revision and complete current scope after
remote work, including same-second edits and collector pause/re-enable revisions.
An ID above a fence captured from another database does not establish causal
post-edit acceptance. A delayed same-address payload can be a destination
observation while still providing no evidence of applying the latest edit.

Both local and Oracle target views now show **Configuration unverified** and
separate **Destination observed** evidence; every response keeps
`configuration_acknowledged=false`. Recorded failure status and save errors stay
visible. Ingestion no longer writes the false target `sync_status='synced'`
promotion. The old `ping_target_acks` operation fails with
`configuration_ack_unavailable`, and its legacy TS helper fails unavailable.
Genuine configuration ACKs remain unavailable from the frozen unversioned payload.

The enabled collector evidence path likewise no longer reads raw ping/traffic
rows from canonical Business. It obtains complete, coverage-checked timestamps
through `collection_evidence`, while its original non-raw, OLT and switch evidence
stays canonical. Inactive and retired routers retain recorded evidence; no new
freshness window is imposed. A fresh collector-operator session, installation,
router/inventory mapping, ownership, Branch/POP and collection/control revisions
are rechecked before returning the merged view. Missing coverage, malformed rows,
changed authority or an unavailable receiver produces no partial fallback.

The new status operation retains the original status fields, including its raw
ping evidence, within the current canonical scope. It pages large replies using
one fixed set of source IDs, an unchanged query time and exact per-array counts.
Later publication can advance receiver coverage without entering this fixed
result. The ERP validates scope, binary UTF-8 ordering, identities, counts,
offset advancement and completion before returning any measurements. Missing,
changed or oversized pages fail the whole read. Original limits remain 500
ping-only rows, 100 recent ping-history rows and 2,881 traffic samples per
router/interface; the last limit still includes the original predecessor logic.
The assembled status read is additionally bounded to 32 MiB and 128 pages.
These bounds and the request deadlines require real-host performance acceptance.

IPAM's original latest-row SQL lacks an ID tie-break. An ambiguous tied latest
observation that could affect a displayed IP is unavailable rather than assigned
an invented winner. Stale, filtered or NULL-destination observations do not create
a false competing IP update. The caller continues to ignore unknown destination
IPs. Existing collection revision keys detect a pause followed by a return to the
same saved value during remote work. Heartbeat and connection-status advances do
not themselves invalidate the status authorization snapshot.

The generic MikroTik series operation computes over the disjoint raw prefix and
tail while holding the same publication lock. It preserves the original limits:
3,000 raw points, 500 ordinary aggregate buckets and 2,000 lifetime buckets. The
ordinary hourly/daily buckets retain their original UTC grouping; lifetime
buckets retain Bangladesh-local grouping. Relative windows use a server-generated
ERP timestamp anchor. Delayed samples, original numeric values and actual gaps
remain intact; averaging separate archive/tail averages would not preserve the
source result and is not used.

Current link-state names, graph configuration, folders, favorites and capability
flags remain canonical. After remote IO the route rebuilds the device list and
user-owned favorite visibility using the current principal. Oracle discovery in
`create_graphs` rechecks configuration permission before the existing canonical
configuration/audit batch. OLT and switch samples use different, unarchived tables
and retain their existing paths. The generic MikroTik adapter does not establish
that those other device families have moved to Oracle.

## Required evidence before production activation

1. Qualify the exact integrated code and satisfy the existing owner design-approval
   gate on Oracle. Receiver code deployment remains manual and `main`-only, with
   the `oracle-receiver-production` environment, approved Oracle runner, pinned
   SSH verification, explicit confirmation and complete rollback controls in
   [`DEPLOYMENT.md`](DEPLOYMENT.md). Code deployment does not enable history modes.
2. Verify the installation identity, source snapshot and archive hashes against
   the already-created archives. Make the existing volume and separate private
   runtime directory available to the receiver without changing those archives.
3. Establish and retain the canonical publisher's source policy: the prefix must
   reconcile, all later windows must be complete, and source rows and their
   parents must not be deleted or rewritten during catch-up. Existing router FK
   cascades mean that append-only behavior cannot be inferred from IDs alone.
   For a retained-source handoff, independently accept its physical allocation,
   binding, capacity, writer-quiescence and final-delta receipts; reconcile the
   complete final copy and establish which writer is authoritative before
   switching it. Offline hashes and a passing fixture do not establish this.
4. Catch up all three families and compare typed records, IDs, sequences, counts
   and coverage against the canonical source. Qualify publication throughput
   against actual new-record arrival, including outage recovery and concurrent
   retries. Keep Oracle reads disabled while coverage is incomplete.
5. Measure real archive and tail performance against the ten-second ERP deadline.
   The receiver validates archive hashes and tail contents on operations; small
   fixtures do not prove that the existing approximately 330 MiB prefix and a
   growing tail meet that deadline.
6. Exercise the actual ERP requests with current scope/revocation cases and CSV
   auditing. Back up and recover the ongoing tail, configuration and authenticated
   coverage state, not just the immutable prefix.

These are acceptance requirements. This patch does not report that the private
production configuration, live catch-up, performance or recovery checks ran.

## Readers still using the original source

The following paths require separate qualification before moving all raw-history
access or removing any source table. This change does not enable source pruning.

| File / function | Remaining source dependency |
| --- | --- |
| `app/routes/api.traffic-graphs.tsx`: OLT/switch branches and disabled-mode MikroTik path | OLT uses its original sample table; switch collection remains explicitly unconnected. The Oracle adapter covers the MikroTik history branch only. |
| `workers/app.ts`: disabled `handleNetworkIngestStatus` path | Original measurements remain while disabled; the enabled path uses the selected raw-source MAX IDs and canonical mutable inventory/telemetry/link state. |
| `app/lib/mikrotik-collection.server.ts`: `readRouterLiveReadings` | Original four-argument helper remains for the disabled workspace path; enabled recorded readings use `router_live`. |
| `app/lib/mikrotik-traffic-read.server.ts`: `trafficQueries`, `prepareLegacyRouterTraffic` | Legacy workspace helper dependency; its historical separate split-D1 candidate remains unactivated. |
| `app/lib/ipam.server.ts`: `readIpam` | Original probe SQL remains for disabled mode; the enabled map injects `ipam_probes`, retaining source MAX coverage and canonical IPAM data. |
| `app/routes/settings.upstream-failover.tsx`: disabled-mode `loader` | Original gateway SLA path remains while Oracle is disabled; enabled reads require the selected raw-source watermark. |
| `workers/app.ts`: local `handleNetworkPingTargets` observations | Local destination evidence uses the selected raw source when Oracle reads are disabled; target configuration/audit stays canonical. The false ingest-side ACK mutation is removed in both modes. |
| `app/lib/collector-operations.server.ts`: disabled collector evidence path | Original raw timestamp subqueries remain only while Oracle reads are disabled; enabled reads use `collection_evidence` and selected-source MAX IDs. |
| `workers/lib/packet-loss-history.ts`: `readPacketLossHistory` | Intentional original path while Oracle reads are disabled. |

The ten-D1 business relocation remains governed by
[`MODULE_PLAN.md`](../disaster-recovery/MODULE_PLAN.md). Its proposal is still
review-only. The recorded 12-trigger approval/execution blocker and cross-store
dependency problems are not resolved by deploying a history reader.

## Durable producer handoff remains required

The current source tables are also the durable ingress queue and duplicate-ID
authority. `handleNetworkIngest` inserts traffic or ping rows; the separate
`handleMikrotikAgentPing` inserts its one-to-six built-in pings in a D1 batch.
They retain AUTOINCREMENT IDs and `UNIQUE(router_id,event_id)` with the original
`INSERT OR IGNORE` semantics. In qualified retained-source mode those same raw
writes use `DB_RAW_HISTORY`; canonical metadata/liveness follows successful raw
admission as a separate transaction. A duplicate keeps the original record and
does not refresh liveness. Failed admission returns unavailable without raw
fallback or liveness advancement. Custom target ACK promotion has been removed.
The generic telemetry sender and Agent ping sender do not
have a durable exact-payload retry spool; their timestamp admission windows are
five and three minutes respectively. Sending directly to Oracle and returning
an outage response therefore cannot replace the existing durable admission.

The publisher validates the selected source's exact schema contract, sequence,
retained prefix count and source MAX IDs; it sends at most 512 rows per family per
five-minute tick. Its current receiver coverage is not a producer watermark. Keep the source
tables until a stable ID/dedup handoff, durable accepted-event receipt, retained
history, retry and recovery behavior are qualified. The dormant five-year traffic
cleanup has no current caller. The original raw parent CASCADE constraints are
preserved; key-only retention guards protect the new source's projected parents
under its qualified schema and FK contract. Removing retained source rows would
also remove the durable duplicate-event authority, so Oracle coverage alone
cannot authorize pruning. The optional shared selector is implemented, but its
physical handoff and production activation remain unaccepted. The original
12-trigger wallet/invoice approval/execution block is unchanged.

A bounded read-only source observation on 8 December 2026, 18:22:14–18:23:47
Asia/Dhaka, found 15 new router-ping, two custom-ping and two traffic rows in about
93 seconds. The two provider reads consumed 22 rows and wrote zero rows. This is
one short arrival observation, not peak throughput, catch-up or host acceptance.

## 9 December 2026: all accumulating monitoring history — scope expansion

Owner scope: [#524 comment 7553250211](https://github.com/jupiteronlinebd-oss/isp-erp/issues/524#issuecomment-7553250211).
This expands the three-family history protocol; it is not an accepted migration
manifest, host configuration, or permission to execute blocked trigger writes.
Retain the existing 530,168-row archives and 50 GiB reservation. No duplicate
collector, new D1 resources, source pruning, or production activation.

### Initial exact-source coverage matrix (NOT complete)

Inspected 34 selected runtime files on cumulative detached
`3a4ddd9551cc799fc42c9b80a7c8fbb50a1e2444`. These are literal source references and selected actual SQL
examinations, not a complete runtime call graph or proof that every dynamic SQL
path is covered. All 60 named review tables exist in the unchanged 411-table
module manifest (blob b6a344736bd966545d7981222dafd4402f679faf).
Explicitly distinguish historical, mixed, bounded-current, regulatory and
protected audit/financial families. The other 351 manifest tables remain
outside this named review, not automatically declared safe telemetry targets.

| Family / storage boundary | Confirmed exact-source paths and unresolved contracts |
| --- | --- |
| network_router_ping_samples, network_custom_ping_samples, network_traffic_samples | workers/app.ts (924, 976), workers/lib/mikrotik-agent.ts (1019), app/lib/oracle-history-publish.server.ts (20–22), workers/lib/packet-loss-history.ts (7), app/routes/api.traffic-graphs.tsx (33–145), app/lib/mikrotik-traffic-read.server.ts (9–11), app/lib/collector-operations.server.ts (520–560). Existing primary-reader source work is not ingress migration, exclusive seal or physical acceptance. |
| network_router_link_events, network_ingest_events, network_monitoring | workers/app.ts (404, 992–1010), app/lib/db.ts (525–536), app/lib/retention-cleanup.ts (19–24, 61–98), app/lib/ipam.server.ts (178–205), collector operations (555–558). Preserve first-event receipts and all original fields; separate current link state from event history and account for heartbeat IPAM compression. |
| network_logs, network_stats, bandwidth_snapshots | Named by owner/live-schema inventory. Selected exact-source scans did not establish current writer/reader completeness. Do not infer unused or disposable; require full tracked-source and actual SQL capture coverage before cutover. |
| nms_ingest_events, nms_metric_samples, nms_metric_hourly, nms_metric_daily | app/routes/api.nms.ingest.tsx (28–65), app/routes/api.nms.tsx (86,369), workers/lib/nms-rollup.ts (3–9), collector operations (603–615). Ingest receipt/payload hash and raw admission are coupled. Hourly/daily buckets use composite keys and INSERT OR IGNORE of aggregates over raw values older than 30 days. Preserve existing semantics, including late-event handling, until any revised behavior is specifically reviewed. Both raw and rollup history must leave D1; a receiver with three integer-ID families cannot implement this unchanged. |
| olt_connector_samples, pon_power_logs | app/routes/api.olt-collector.tsx (98–100), app/routes/api.olt-pon-power.tsx (12–13), app/routes/api.traffic-graphs.tsx (37–77). Preserve source-specific identity, scope, exact optical/graph DTOs and idempotency. |
| nms_alert_events | workers/lib/nms-alerts.ts (8–57), app/routes/api.nms.tsx (78,320,337). Alert insert/update/resolve/delivery and historical child references are mutable; move history without losing current workflow or audit. No numeric MAX-only authority. |
| switch_snmp_traffic_samples | app/lib/switch-snmp.server.ts (78), migrations 0127/0128. PK (device_id,if_index,source_timestamp); both FIFO triggers and counter behavior must be preserved until authorized handoff. switch_snmp_ports_latest is current keyed state. Graph/report/retention callers still need complete capture. |
| network_pppoe_usage_samples, network_pppoe_sessions | workers/app.ts (1026–1106), workers/lib/mikrotik-agent.ts (1141–1193), app/routes/api.network-accounting.tsx (56–72), app/routes/customers.$customerId.tsx (145–220), app/routes/client-usage-graph.tsx (34), app/routes/api.mobile.client.tsx (31), app/lib/retention-cleanup.ts (31–32). Distinguish active session mutation, completed technical sessions, counters, deduplication, billing and BTRC dependencies. |
| ipam_daily_presence, ipam_observations | app/lib/retention-cleanup.ts (61–102) compresses older receipt hosts into mutable daily rows, clears raw host payload and reconciles latest observations. app/lib/db.ts (525–536), app/lib/ipam.server.ts (178–220), app/lib/ipam-address.server.ts (28–31), migration 0159. Daily PK (router_id,block,day), observation PK (router_id,ip_number), original identity-change audit trigger. Preserve audit separately; do not assume latest-state or rollup parity from ping-only IPAM loader integration. |
| bandwidth_usage, bandwidth_sessions, hourly_usage, daily_usage, monthly_usage | app/lib/cleanup.ts (42–56), app/lib/db.ts (407), app/routes/customers.$customerId.tsx (138–139), app/routes/api.mobile.client.tsx (30). Existing usage cleanup aggregates before deleting old records; preserve required financial summaries and verify active/closed distinctions. Other writers/readers and summary provenance remain unresolved. |
| network_accounting_events, network_dns_activity_records, network_flow_records, network_nat_mappings | workers/app.ts (1052–1106), workers/lib/mikrotik-agent.ts (1152,1193), app/routes/api.network-accounting.tsx (81–99), app/lib/retention-cleanup.ts (33–35). Separate protected regulatory archive with exact admission/lease/processed and export semantics; no mixing with monitoring, no removal of financial ledger, no bypass of existing regulatory retention. |
| Bounded latest / protected / further review | Keep canonical definitions, RBAC, latest router telemetry/link, switch ports, PPPoE card samples, ONU previous snapshots and required security/business audit. Additional observation, sync, VPN, collector and support tables are marked review-required (not authorized for transfer or purge). Explicitly qualify their true cardinality and state/audit roles. |

### Offline implementation and local qualification

Added `tools/disaster-recovery/telemetry_history_review.py` for the expanded
scope. It reuses existing private snapshot, typed digest, implicit rowid and
sequence helpers, rather than applying the three-integer-family retained-source
contract to composite/mutable families. Inventory reports the exact full schema
pin, missing/unknown tables, PK columns, rowid shape, attached triggers and FK
parents; exact provider exemption only. Review groups require a pinned schema
and explicit canonical read/write allowlists; EXPLAIN and SQLite authorizer
capture FK/trigger/view expansion with query_only, FK and recursive triggers ON.
Unexpected relations/actions or compilation failures deny the review. No SQL
mutations are executed. The family comparator verifies complete named offline
copies with exact original DDL, typed row values/rowids, sequences, integrity and
FK checks; mixed/financial families cannot be selected, and regulatory/monitoring
are distinct. Extra archive tables still require independent review; this is
neither a delta merger nor an archive scope/authorization attestation.

Local Python 3.13.5 / SQLite 3.46.1: 16 synthetic unit tests passed using the
existing source helper excerpts; test and review code read back byte-identically
from GitHub (review blob 6b5cf24b1d508a17f6152ec582f7810fcf69d6d5,
test blob 5f305e12f001cf2e006c9bb02fac9a4d1749f274). The additional exact-source
SQL fixture (blob 5f58a11ef10477577f90fe22ee8cba16ffd3aca3) compiled the actual
switch INSERT, both actual NMS rollup statements and selected original migration
DDL. All three statements were correctly flagged as prohibited for post-handoff
D1 use; all compiled without error, total_changes=0. Both original FIFO triggers
were expanded and FIFO counter writes identified. NMS rollups read raw and
write separate hourly/daily history. Actual PKs verified: switch three columns,
NMS hourly/daily five columns each, IPAM daily three columns. The fixture was
independently reconstructed from exact repository source/migration bytes and
matched the locally executed Git hash. Only synthetic schemas/values were used;
this is not full repository tests, actual restored snapshot parity, sustained
live D1-write measurement or production runtime enforcement.

Next consolidate the actual remaining read/write paths, typed composite and
mutable history contracts, retention/replay semantics, independent recovery and
exclusive handoff on the existing receiver. Capture every actual app/cron/agent
SQL path (including dynamic table selectors and migration/retention effects).
After cutover require observed sustained zero accumulating D1 telemetry history
writes, bounded latest-state rows and fail-closed Oracle outage/recovery, not
merely a passing schema-only review. Existing root design/release gates and
unresolved wallet/invoice trigger execution block remain unchanged. All review
flags remain false. No source/target D1 changes, pruning, binding switch or
deployment is authorized by this receipt.


### Offline source/staged/archive union evidence (no activation)

The expanded review now includes `compare_history_union`: streaming comparison
of three independently pinned private SQLite snapshots, retaining typed values,
implicit rowids, BINARY composite PKs and the highest original/staged
AUTOINCREMENT sequence. Exact overlaps count once; source-only and staged-only
rows are distinguished. A staged-only row requires separate provenance: it
might be a retired/expired row rather than a newly accepted observation.
Conflicting overlapping mutable values, rowid/type drift, missing/extra
archive rows, ambiguous keys and sequence regression cannot pass. The
comparison rejects unrelated named history/state/business families in an
archive, reports unknown auxiliary tables for independent review and checks
snapshot file identity, SHA-256, integrity and FK consistency. Original
archive table/index DDL must match. Different projected DDL requires explicit
qualification, not automatic normalization. It does not merge, copy, prune or
change any database, certify staged-only rows, qualify extra archive tables,
prove final writer quiescence or change the active role allocation.

Local Python 3.13.5 / SQLite 3.46.1: 20 isolated synthetic file tests PASS on
the exact new comparison fragment (Git `076f18d327149821def06c96df02999e7cfa9f48`)
and exact new test class fragment (Git `9471786a37aa6c98069a9e368ae92325bb87e03d`),
using excerpts of existing snapshot/schema/rowid/sequence helpers. Covers
overlap deduplication, staged-only provenance, source-only rows, mutable alerts,
switch composite keys, WITHOUT ROWID rollup keys, TEXT/BLOB/NUL and rowid
drift, missing/extra/archive mismatch, sequence advancement/regression, NULL
keys, mixed/regulatory exclusion, pin/alias/sidecar/private-file rejection and
ordered numeric/Unicode keys. The complete repository suite and actual owner
snapshots have not run. No new production-ready or pruning flags, no provider
mutation or history cutover. This adds a final reconciliation component, not
multi-family admission or runtime writer/read/retention closure.

### Offline archive construction for the next five reviewed families (not activated)

`telemetry_history_review.stage_reviewed_history` now materializes a new private
offline SQLite archive for an explicitly selected subset of
`switch_snmp_traffic_samples`, `nms_metric_samples`, `nms_metric_hourly`,
`nms_metric_daily` and `ipam_daily_presence`. Use one exact source/staged
snapshot pair per physical staged destination; do not combine unrelated
staged resources or claim this covers the remaining history families.
The final quiescent source is authoritative: a conflicting overlap,
staged-only row (unresolved historical provenance), or staged sequence ahead
of the original fails closed before the archive pathname is published.
The original and staged inputs are read-only, private, independently pinned
files without sidecars; original schema, typed columns, exact composite keys,
rowids, table/index DDL, sequences, and FK integrity are checked. Original
switch FIFO triggers remain untouched on the source; their names and SQL
digest are reported, but they are not executed or installed on the offline
archive. Key-only parents are restricted to reviewed network device and NMS
agent registration integer IDs, with no device/agent metadata or secrets.
Independent three-file typed union verification and exact projected key
readback precede fsync and non-overwriting hardlink publication. Existing
three-family archive receipts are reused, not recreated. Mixed, regulatory
and other unreviewed families are rejected.

Local isolated Python/SQLite 3.46.1: 14/14 new physical-file tests passed,
including the five original selected table DDLs and switch FIFO trigger DDL
from the existing SQL contract fixture, a 64-bit counter beyond JS's safe
integer range, NULL/zero/empty/Unicode, rowid and original sequence gaps,
source-only and zero-row copies, staged-only/mutable/rowid conflicts,
advanced staged sequence, wrong pins, existing output, source FK failure,
sidecars and protected/mixed/regulatory rejection. The unchanged union
helper's exact tested fragment is 076f18d327149821def06c96df02999e7cfa9f48;
new archive function fragment e644ea7e94f16902f9b58e8bfff28f3de4ae2f0c
and standalone synthetic test fragment 076bfe84eb20f09e03f44340fef55929f4ce9897.
Existing read-only helper excerpts were used locally; full repository/actual
host suite, actual source/staged snapshots, real capacity and recovery have
not been run. Parent-key collection and repeated full hashes still need
real size and throughput qualification. This is an offline archive builder,
not a receiver writer/reader, regulatory archive, durable producer spool,
exclusive seal, active role routing, or deletion authorization. Do not
publish an intermediate PR head or dispatch another build for this component.
