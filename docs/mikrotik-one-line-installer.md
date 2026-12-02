# MikroTik one-line installer and PPPoE command qualification

The authenticated download/import installer was first deployed in Worker release
`bab612ad40ebceaa78ce75a2d4a1b72c7c09e590` on 2 December 2026 (Asia/Dhaka).
This revision documents the consolidated installer interface. Oracle CHR acceptance
is in progress, and target-router hardware qualification remains pending.

## User flow

Open the router's **1-Line Installer** in MikroTik Management. It installs
**PPPoE + Monitoring** together, with **Apply saved read-only SNMP settings** selected.
The form shows the saved device profile and the collector source CIDRs. Save
that restriction before copying the generated command.

The one-line command downloads `/api/mikrotik/install/<inventory-router-id>`
to a new temporary `.rsc` file, imports it, and removes the file. It requires
certificate verification, allows no redirects, and places the device credential
in the Authorization header. Tokens are not placed in the URL. If error-path
cleanup fails, the terminal identifies the temporary file for manual removal.

The source is served with private/no-store headers. Downloading it neither
rotates credentials nor proves that the router has executed it. The generated
file exceeds RouterOS's `output=user` response limit, so the wrapper deliberately
uses `output=file`.

Use the single terminal command and **Copy one-line installer** action. The
individual PPPoE/Monitoring download controls and full-source installer panels
have been removed from the setup interface. The existing legacy ON/OFF setup
uses the same one-line component and remains explicitly labelled as compatibility
mode; it does not advertise full create/profile/session capabilities. Its existing
sender-hook guidance remains available for that transport.

## PPPoE behavior

| Operation | Implementation and evidence boundary |
| --- | --- |
| Existing secret ON/OFF | Legacy command IDs and versions remain JSON numbers; desired/observed state remain `on`/`off` strings; `applied` remains a JSON Boolean. The script uses exact secret matching, `disabled=yes/no`, PPPoE session checks, and readback before reporting success. |
| Create/update, password, package/profile | Reuses the canonical versioned sync queue and existing customer/package payload. Package/service changes disconnect the old PPPoE session so the next connection uses the new configuration. |
| Explicit MAC binding | `Sync PPPoE + MAC` queues an explicit caller-id change; choosing removal queues an empty binding. Observed client MAC addresses are never silently converted into binding instructions. Ordinary later sync preserves the binding. |
| Kick | Targets the freshly observed username, session ID and confirmed session incarnation, separately from permanent secret enable/disable. The typed queue records an explicit receipt; an unknown outcome is not automatically replayed. A confirmed new session may receive a new command even if RouterOS reuses an ID. |
| Profiles and IP pools | A capability-gated, bounded complete inventory snapshot reuses the existing discovery store. Partial snapshots do not replace a complete inventory generation. Router inventory reads run initially and at most every five minutes. |
| Overdue and payment state | Existing overdue policy and verified payment-settlement paths remain authoritative. The installer does not create payments or bypass provider verification, invoice/grace/VIP rules, or a deliberate manual OFF state. |
| Usage and graphs | Existing accounting and monitoring transports remain in use. Canonical monitoring timestamps now use the router's actual GMT offset, and router metadata uses typed JSON serialization. |

The canonical extension announces `pppoe_operations_version: 1`. Older agents do
not receive a kick disguised as a normal sync. The additive
`2026-12-02-mikrotik-agent-operations.sql` table attaches typed metadata to the
existing command queue; it does not replace queue constraints or customer and
financial data. Missing schema or an unavailable capability keeps the new
actions unavailable.

The enqueue, dispatch, and receipt paths check the current installation,
customer/router mapping, staff scope, control revision, and claimed credential.
The final typed receipt and corresponding command/observation writes use one
transaction. A changed customer mapping or authorization cannot produce a new
verified receipt from a stale claim.

## HTTP 400 findings

The legacy command handler has no special validation branch that rejects only
`desired_state = "on"`. Invalid route IDs, malformed JSON, or invalid ACK field
types can produce 400. Field-name-only diagnostics now distinguish malformed
JSON from invalid acknowledgement fields without returning submitted secrets.
Authentication, scope, stale-revision, and payload limits retain their existing
failure statuses. HTTP 200 is not substituted for invalid or unauthorized input.

The desired-state request and legacy ACK handlers also had a separate false-409
defect: they required `meta.changes === 1`, although D1 includes the audit
trigger's additional write in that count. Both handlers now accept a positive
count for their existing primary-key/version-guarded mutation; a zero or missing
count still rejects a lost compare-and-swap. Their SQL authorization, mapping,
version predicates, and atomic audit triggers are unchanged.
Cloudflare documents the [D1 count as `sqlite3_total_changes()`](https://developers.cloudflare.com/api/resources/d1/),
which [includes trigger writes](https://www.sqlite.org/c3ref/total_changes.html).

The isolated actual-handler SQLite suite verifies OFF → ON → OFF and duplicate
ACKs returning 200 using D1's per-statement, trigger-inclusive metadata, with
configuration and audit state checked after every receipt. It also preserves
stale/zero-write rejection and scheduled-transaction rollback. Failed application
reports are accepted as failure evidence rather than marked synced.

In the earlier read-only production audit, canonical `/api/mikrotik/agent/ack`
requests returned 200, while observed 400s were on `/api/network-ingest/5`. No
legacy command request appeared in the inspected window. The audit did not
capture enough safe response diagnostics to establish the live 400's cause.
The hardcoded `+06:00` monitoring timestamp was a concrete source-level risk for
routers configured in another timezone; fixing it does not establish that it
caused those particular production errors.

## SNMP provisioning

The installer reuses the saved encrypted profile. It does not create a new
credential store or a RouterOS polling script.

| Saved path | Required configuration |
| --- | --- |
| VPN/LAN | Private target and restricted private collector source CIDRs; a dedicated read-only v2c community or an explicitly configured supported v3 profile. |
| Public DST-NAT | SNMPv3 authPriv, SHA authentication, AES encryption, and explicit collector public IPv4 `/32` sources. There is no fallback to v2c. |

An ambiguous device link, stale profile/source revision, wrong installation,
unsupported credential combination, or absent source restriction stops the
download. Runtime preflight checks ownership before either agent is changed.
When SNMP is off, only a narrowly identified untouched factory-default `public`
community can have its read access disabled automatically before activation.
Customized communities are preserved; an unreviewed community that would become
reachable prevents activation.

SNMP configuration is read-only, and readback checks the applied settings.
SNMP failure attempts restoration and verifies that restoration. Selected SHA
variants still require support in the actual RouterOS and host net-snmp builds;
no automatic downgrade is performed. The installer does not create a NAT rule,
change the firewall, establish a VPN, or configure another vendor's OLT/switch.
Each device retains its own saved SNMP profile and reachable collector path.

## Oracle and capability limits

The router adapter reuses the existing authenticated inspector queue, explicit
Oracle grant, registration generation, node/POP selection, and current collection
controls. It reads **sysName, sysObjectID and sysUpTime**. It preserves richer
existing transport measurements when storing the scalar receipt.

That receipt is not proof of router interface traffic, CPU, RAM, temperature,
OLT optics, or full vendor telemetry. Existing collector paths continue to own
those measurements and require their own live acceptance checks. Public SNMPv3
also requires the host's existing approved public-target policy.

The existing BTRC HA configuration is draft metadata. It is not an installed
syslog receiver. PPPoE usage/accounting is not complete raw syslog or CGNAT/IPDR
capture. Receiver installation, source logging rules, destination authorization,
and real receipt/archive checks remain outstanding; the one-line installer does
not silently activate a draft BTRC destination.

## Safe installation and remaining acceptance

The full generator parses both programs and checks both canonical script and
scheduler ownership contracts before the first mutation. It refuses known
legacy writers/hooks so the same customer cannot acquire a second independent
control writer. Existing legacy installations require a reviewed cutover; the
installer does not delete their scripts or credentials.

Import is not a transaction. An unexpected later write or SNMP failure can leave
an earlier script update applied. Each script retains its existing local rollback;
SNMP rollback covers SNMP state. Review the terminal result and ERP receipts
before retrying after an error.

Local generator, actual-handler/SQLite, credential-scope, SNMP/Oracle and existing
Collector regression checks are recorded in the PR validation receipt. These
tests do not emulate a complete RouterOS runtime. The local UI preview renders
the actual components with synthetic private/public profiles; product actions
are disabled. It is not a browser or hardware acceptance test.

Production qualification still requires secure ERP sign-in and the existing
fresh-passkey enrollment flow, approved additive-migration backup/restore gates,
the reviewed Oracle host release process, and a real router test account. Verify
secret create/edit/password/MAC, profile reconnect, OFF/ON receipts, exact-session
kick, complete inventory, traffic/optics, heartbeat, node controls, and backup/R2
restore independently. Valid backend receipts alone do not prove end-to-end
delivery or authorize a claim of 100% live operation.

## Oracle release activation

The two additive migrations belong in the existing reviewed Oracle schema
bundle. The publisher still requires the encrypted export, isolated restore,
twice-replayed rehearsal, pre-DDL bookmark, durable submission intent and
postflight object/ledger checks. A missing optional application table must not
be used to skip those release checks.

An already-installed publisher does not acquire a changed privileged migration
bundle merely because GitHub main advances. Its root-owned tools and SQL are
updated by the existing trusted `scripts/oracle-deploy/install.sh` entry point
from the exact reviewed source revision. The QA account and ordinary Collector
agent cannot replace them. The existing **Deploy Now** command starts the
installed publisher; it is not a privileged installer command.

The installer preserves the owner checkout and existing credentials. It runs
Oracle qualification before advancing a candidate to main, then enables the
existing timer. Branch protection, a moved main revision, a failed backup or
rehearsal, and an unresolved submission continue to stop release. Completion
requires the ERP's `X-Jupiter-Release-Sha` to match the qualified main revision;
starting the timer or receiving a queued command is insufficient.

At the read-only 2026-12-02 07:43 Asia/Dhaka check, the two new ledger entries and
tables were absent. Their canonical prerequisite tables existed, and there were
no duplicate unresolved Collector-host alerts conflicting with the new partial
unique index. The existing Oracle configuration heartbeat was working, while
managed host enrollment remained empty. These are preflight observations, not
a production migration or release receipt.
