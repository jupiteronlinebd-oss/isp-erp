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

The sender resolves installation identity itself and reads the canonical `env.DB`.
It accepts no caller-supplied rows, SQL, tenant, source identity or cursor. An
authenticated `publisher_status` response supplies durable receiver coverage and
the original prefix receipts. Per-family source selection checks exact original
table SQL, column shape, intrinsic rowid identity, sequence continuity and
retained counts, and obtains its complete ordered window
in one primary-source SELECT snapshot. It sends at most one bounded window per
family in one invocation and verifies the receiver acknowledgement. Retries use
the receiver's persisted coverage and fresh nonces.

The current ingest writers still append to that same original `env.DB`. Changing
the binding to a Business database without those raw tables would stop this
publisher. Qualify the source/writer transition separately before any binding
cutover; the sender must not guess a substitute source.

Current count reconciliation reads the retained prefix. With the owner's 530,168
archived rows, a five-minute schedule means roughly 152.7 million prefix row
visits per day before later growth or additional checks. This is a workload
estimate, not a provider billing receipt. Activation requires measurement and
confirmed included read allowance under the owner's zero-incremental-spend rule.
The 512-row-per-family window also bounds catch-up throughput; prove that the
source arrival rate and outage backlog can be handled. Neither requirement may be
waived by changing the mode flag or by suppressing the completeness checks.

The existing archive producer/reader contract requires a nonempty prefix for
each archived family. The owner's three archives satisfy that requirement;
publishing from an installation with an empty family needs separate producer and
reader qualification.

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

Canonical ERP data supplies tenant identity, current router IDs/names and the
minimum required source through-IDs. The remote archive never supplies current
permissions. Report callers re-read session and scope after remote IO; BTRC shares,
tenant ownership and selected packet inventory active state are checked again.
Returned packet data is projected to the existing report fields, excluding raw
payloads. Equal numeric IDs in the two ping families remain separate records.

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

1. Qualify the exact integrated code and deploy its complete receiver bundle with
   the existing environment, pinned SSH verification and rollback controls.
2. Verify the installation identity, source snapshot and archive hashes against
   the already-created archives. Make the existing volume and separate private
   runtime directory available to the receiver without changing those archives.
3. Establish and retain the canonical publisher's source policy: the prefix must
   reconcile, all later windows must be complete, and source rows and their
   parents must not be deleted or rewritten during catch-up. Existing router FK
   cascades mean that append-only behavior cannot be inferred from IDs alone.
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
| `workers/app.ts`: `handleNetworkIngestStatus` | Latest pings, recent ping history and 24-hour traffic including boundary predecessors. |
| `app/lib/mikrotik-collection.server.ts`: `readRouterLiveReadings` | Current workspace ping and traffic readings. |
| `app/lib/mikrotik-traffic-read.server.ts`: `trafficQueries`, `prepareLegacyRouterTraffic` | Fresh readings and one-hour graph history. The separate split-D1 candidate is not an Oracle reader. |
| `app/lib/ipam.server.ts`: `readIpam` | Latest gateway/custom ping latency. |
| `app/routes/settings.upstream-failover.tsx`: `loader` | Gateway SLA over the preceding day. |
| `workers/app.ts`: `allRouterPingConfigAcked`, `handleNetworkPingTargets` | Stored custom-ping configuration evidence for target acknowledgments. |
| `workers/lib/packet-loss-history.ts`: `readPacketLossHistory` | Intentional original path while Oracle reads are disabled. |

The ten-D1 business relocation remains governed by
[`MODULE_PLAN.md`](../disaster-recovery/MODULE_PLAN.md). Its proposal is still
review-only. The recorded 12-trigger approval/execution blocker and cross-store
dependency problems are not resolved by deploying a history reader.
