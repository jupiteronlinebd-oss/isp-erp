"""Optional raw measurements for existing ERP readers.

The caller owns current inventory, policy and authorization. This module accepts
only that signed scope and reads the same queries over the verified prefix/tail
union. It runs inside HistoryStore's lock, integrity checks and shared deadline.
"""
from contextlib import closing
import datetime
import json
import re

PING = "network_router_ping_samples"
CUSTOM = "network_custom_ping_samples"
TRAFFIC = "network_traffic_samples"
TABLES = (PING, CUSTOM, TRAFFIC)
PING_COLUMNS = ("id,router_id,event_id,target_key,target_label,target_address,status,latency_ms,"
                "packet_loss,source_timestamp,received_at,raw_payload,source_ip,destination_ip,wan_interface,gateway_ip")
TRAFFIC_COLUMNS = "id,router_id,event_id,interface_name,rx_bps,tx_bps,source_timestamp,received_at"
KINDS = ("pingSamples", "pingHistory", "trafficSamples")
MAX_REPLY = 1024 * 1024


def integer(value, minimum=0):
    return type(value) is int and minimum <= value <= 2**53 - 1


def timestamp(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 64:
        return False
    try:
        datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def valid_targets(targets, fail):
    if not isinstance(targets, list) or len(targets) > 256:
        fail(400, "invalid_history_scope")
    keys = set()
    for target in targets:
        if (not isinstance(target, dict) or set(target) != {"target_key", "name", "address", "updated_at"}
                or not isinstance(target["target_key"], str) or not re.fullmatch(r"custom_[0-9a-f]{24}", target["target_key"])
                or target["target_key"] in keys or not isinstance(target["name"], str)
                or not 1 <= len(target["name"].encode()) <= 8192 or "\x00" in target["name"]
                or not isinstance(target["address"], str) or not 1 <= len(target["address"]) <= 253
                or any(ord(char) <= 32 or ord(char) == 127 for char in target["address"])
                or not timestamp(target["updated_at"])):
            fail(400, "invalid_history_scope")
        keys.add(target["target_key"])


def valid_ids(ids, fail):
    if (not isinstance(ids, list) or not 1 <= len(ids) <= 5000
            or any(not integer(value, 1) for value in ids) or len(set(ids)) != len(ids)):
        fail(400, "invalid_history_scope")


class Queries:
    def __init__(self, db, store, snapshot, routers, targets):
        self.db, self.store = db, store
        parts = []
        for table in TABLES:
            archive = "graph" if table == TRAFFIC else "ping"
            columns = TRAFFIC_COLUMNS if table == TRAFFIC else PING_COLUMNS
            cutoff, through = store.info[table]["cutoff"], snapshot[table]
            parts.append(table + " AS (SELECT " + columns + " FROM " + archive + "." + table
                         + " WHERE id<=" + str(min(cutoff, through)) + " UNION ALL SELECT " + columns
                         + " FROM main." + table + " WHERE id>" + str(cutoff) + " AND id<=" + str(through) + ")")
        parts += ["visible AS (SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.name') AS name,"
                  "json_extract(value,'$.mikrotik_router_id') AS mikrotik_router_id FROM json_each(:routers))",
                  "saved_targets AS (SELECT json_extract(value,'$.target_key') AS target_key,json_extract(value,'$.name') AS name,"
                  "json_extract(value,'$.address') AS address,json_extract(value,'$.updated_at') AS updated_at FROM json_each(:targets))"]
        self.prefix = "WITH RECURSIVE " + ",".join(parts)
        self.params = {"routers": json.dumps(routers), "targets": json.dumps(targets)}

    def sql(self, query):
        # A query beginning with a comma adds its own CTEs after the common union.
        return self.prefix + query

    def rows(self, query, **params):
        cursor = self.db.execute(self.sql(query), self.params | params)
        names = [column[0] for column in cursor.description]
        for row in cursor:
            self.store._remaining()
            yield dict(zip(names, row))

    def all(self, query, **params):
        return list(self.rows(query, **params))


def workspace(queries, request):
    result = {}
    now = request["now_ms"] / 1000
    if request["ping"]:
        fresh = ("julianday(source_timestamp) BETWEEN julianday(:now,'unixepoch','-3 minutes') AND julianday(:now,'unixepoch')"
                 " AND julianday(received_at) BETWEEN julianday(:now,'unixepoch','-3 minutes') AND julianday(:now,'unixepoch')")
        custom_fresh = re.sub(r"\b(source_timestamp|received_at)\b", r"p.\1", fresh)
        result["pings"] = queries.all(
            ",samples AS (SELECT id,target_key,target_label,latency_ms,packet_loss,status,source_timestamp,received_at FROM " + PING +
            " WHERE router_id IN (SELECT id FROM visible) AND " + fresh +
            " UNION ALL SELECT p.id,p.target_key,t.name,p.latency_ms,p.packet_loss,p.status,p.source_timestamp,p.received_at FROM " + CUSTOM +
            " p JOIN saved_targets t ON t.target_key=p.target_key WHERE p.router_id IN (SELECT id FROM visible) AND " + custom_fresh +
            " AND p.target_address=t.address AND julianday(p.source_timestamp)>=julianday(t.updated_at)),"
            "ranked AS (SELECT *,row_number() OVER(PARTITION BY target_key ORDER BY julianday(source_timestamp) DESC,id DESC) AS pos FROM samples),"
            "targets AS (SELECT target_key,name AS target_label FROM saved_targets WHERE EXISTS(SELECT 1 FROM visible)"
            " UNION SELECT target_key,target_label FROM ranked WHERE pos=1 AND target_key NOT LIKE 'custom_%')"
            " SELECT t.target_key,t.target_label,s.latency_ms,s.packet_loss,coalesce(s.status,'unknown') AS status,s.source_timestamp AS observed_at"
            " FROM targets t LEFT JOIN ranked s ON s.target_key=t.target_key AND s.pos=1 ORDER BY t.target_label LIMIT 100", now=now)
    if request["graph"]:
        current = queries.all(
            " SELECT rx_bps,tx_bps,source_timestamp AS observed_at FROM " + TRAFFIC +
            " WHERE router_id IN (SELECT id FROM visible) AND interface_name='aggregate'"
            " AND julianday(source_timestamp) BETWEEN julianday(:now,'unixepoch','-3 minutes') AND julianday(:now,'unixepoch')"
            " AND julianday(received_at) BETWEEN julianday(:now,'unixepoch','-3 minutes') AND julianday(:now,'unixepoch')"
            " ORDER BY julianday(source_timestamp) DESC,id DESC LIMIT 1", now=now)
        result["traffic"] = current[0] if current else None
        result["history"] = queries.all(
            " SELECT rx_bps,tx_bps,source_timestamp AS observed_at FROM " + TRAFFIC +
            " WHERE router_id IN (SELECT id FROM visible) AND interface_name='aggregate'"
            " AND julianday(source_timestamp) BETWEEN julianday(:now,'unixepoch','-1 hour') AND julianday(:now,'unixepoch')"
            " AND rx_bps>=0 AND tx_bps>=0 ORDER BY source_timestamp DESC,id DESC LIMIT 60", now=now)[::-1]
    return result


def ipam(queries, request, fail):
    # The existing IPAM query has no ID tie-break. A tied latest observation
    # cannot be resolved by changing archive scan order; reject that ambiguity
    # only if a candidate could affect an IP. readIpam ignores NULL destinations.
    ties = queries.all(
        ",candidates AS (SELECT 'router' AS family,target_key,source_timestamp,"
        "(source_timestamp>=:cutoff AND latency_ms IS NOT NULL AND destination_ip IS NOT NULL) AS eligible FROM " + PING +
        " WHERE router_id=:router AND target_key='gateway' UNION ALL SELECT 'custom',p.target_key,p.source_timestamp,"
        "(p.source_timestamp>=:cutoff AND p.latency_ms IS NOT NULL AND p.destination_ip IS NOT NULL AND (lower(t.address)=lower(p.target_address) OR lower(t.address)=lower(p.destination_ip)))"
        " FROM " + CUSTOM + " p JOIN saved_targets t ON t.target_key=p.target_key WHERE p.router_id=:router),"
        "ranked AS (SELECT *,dense_rank() OVER(PARTITION BY family,target_key ORDER BY source_timestamp DESC) AS pos FROM candidates)"
        " SELECT 1 AS tied FROM ranked WHERE pos=1 GROUP BY family,target_key HAVING count(*)>1 AND max(eligible)=1 LIMIT 1",
        router=request["router_id"], cutoff=request["cutoff"])
    if ties:
        fail(409, "history_ambiguous_observation")
    rows = queries.all(
        ",latest AS (SELECT destination_ip,latency_ms,source_timestamp FROM " + PING +
        " WHERE id=(SELECT id FROM " + PING + " WHERE router_id=:router AND target_key='gateway' ORDER BY source_timestamp DESC LIMIT 1)"
        " UNION ALL SELECT p.destination_ip,p.latency_ms,p.source_timestamp FROM saved_targets t JOIN " + CUSTOM +
        " p ON p.id=(SELECT id FROM " + CUSTOM + " WHERE router_id=:router AND target_key=t.target_key ORDER BY source_timestamp DESC LIMIT 1)"
        " WHERE lower(t.address)=lower(p.target_address) OR lower(t.address)=lower(p.destination_ip))"
        " SELECT * FROM latest WHERE source_timestamp>=:cutoff AND latency_ms IS NOT NULL ORDER BY source_timestamp",
        router=request["router_id"], cutoff=request["cutoff"])
    # Equal-time writes to one IP with conflicting values also lack a defined
    # legacy winner. Preserve the original order where it determines a winner.
    seen = {}
    for row in rows:
        if row["destination_ip"] is None:
            continue
        key = (row["destination_ip"], row["source_timestamp"])
        if key in seen and seen[key] != row["latency_ms"]:
            fail(409, "history_ambiguous_observation")
        seen[key] = row["latency_ms"]
    return {"rows": rows}


LATEST = (",targets(router_id,target_key) AS ("
          "SELECT r.id,(SELECT MIN(p.target_key) FROM " + PING + " p WHERE p.router_id=r.id) FROM visible r UNION ALL "
          "SELECT t.router_id,(SELECT MIN(p.target_key) FROM " + PING + " p WHERE p.router_id=t.router_id AND p.target_key>t.target_key) "
          "FROM targets t WHERE t.target_key IS NOT NULL)")


def status_queries(mode):
    if mode == "ping":
        return {
            "pingSamples": LATEST + ",source AS (SELECT 'router_ping' AS _family,p.* FROM targets t JOIN " + PING +
            " p ON p.id=(SELECT s.id FROM " + PING + " s WHERE s.router_id=t.router_id AND s.target_key=t.target_key"
            " ORDER BY s.source_timestamp DESC,s.id DESC LIMIT 1) UNION ALL SELECT 'custom_ping' AS _family,p.*"
            " FROM visible r CROSS JOIN saved_targets t JOIN " + CUSTOM + " p ON p.id=(SELECT s.id FROM " + CUSTOM +
            " s WHERE s.router_id=r.id AND s.target_key=t.target_key ORDER BY s.source_timestamp DESC,s.id DESC LIMIT 1)"
            " WHERE p.target_address=t.address AND julianday(p.source_timestamp)>=julianday(t.updated_at))"
            " SELECT p.*,r.name AS router_name,r.mikrotik_router_id FROM source p JOIN visible r ON r.id=p.router_id"
            " ORDER BY r.name,p.target_key LIMIT 500"}
    return {
        "pingSamples": LATEST + " SELECT 'router_ping' AS _family,p.*,1 AS sample_rank,r.name AS router_name FROM targets t"
        " JOIN visible r ON r.id=t.router_id JOIN " + PING + " p ON p.id=(SELECT s.id FROM " + PING +
        " s WHERE s.router_id=t.router_id AND s.target_key=t.target_key ORDER BY s.source_timestamp DESC,s.id DESC LIMIT 1)"
        " ORDER BY p.router_id,p.target_key",
        "pingHistory": " SELECT 'router_ping' AS _family,p.*,r.name AS router_name FROM visible r CROSS JOIN " + PING +
        " p WHERE p.id IN (SELECT s.id FROM " + PING + " s WHERE s.router_id=r.id ORDER BY s.received_at DESC,s.id DESC LIMIT 100)"
        " ORDER BY p.received_at DESC,p.id DESC LIMIT 100",
        "trafficSamples": ",recent AS (SELECT t.* FROM " + TRAFFIC +
        " t WHERE t.router_id IN (SELECT id FROM visible) AND julianday(t.source_timestamp)>=julianday(:now,'unixepoch','-24 hours')"
        " UNION ALL SELECT p.* FROM " + TRAFFIC + " p WHERE p.router_id IN (SELECT id FROM visible) AND p.id IN (SELECT (SELECT p2.id FROM " + TRAFFIC +
        " p2 WHERE p2.router_id=t.router_id AND p2.interface_name=t.interface_name AND julianday(p2.source_timestamp)<julianday(:now,'unixepoch','-24 hours')"
        " ORDER BY p2.source_timestamp DESC,p2.id DESC LIMIT 1) FROM " + TRAFFIC +
        " t WHERE t.router_id IN (SELECT id FROM visible) AND julianday(t.source_timestamp)>=julianday(:now,'unixepoch','-24 hours') GROUP BY t.router_id,t.interface_name)),"
        "traffic_with_previous AS (SELECT recent.*,LAG(source_timestamp) OVER (PARTITION BY router_id,interface_name ORDER BY source_timestamp,id) AS previous_source_timestamp,"
        "LAG(rx_bps) OVER (PARTITION BY router_id,interface_name ORDER BY source_timestamp,id) AS previous_rx_bps,"
        "LAG(tx_bps) OVER (PARTITION BY router_id,interface_name ORDER BY source_timestamp,id) AS previous_tx_bps,"
        "ROW_NUMBER() OVER (PARTITION BY router_id,interface_name ORDER BY source_timestamp DESC,id DESC) AS sample_rank FROM recent)"
        " SELECT 'traffic' AS _family,t.id,t.router_id,r.name AS router_name,t.interface_name,t.rx_bps,t.tx_bps,t.source_timestamp,t.received_at,"
        "t.previous_source_timestamp,t.previous_rx_bps,t.previous_tx_bps,CASE WHEN t.previous_source_timestamp IS NOT NULL AND julianday(t.source_timestamp)>julianday(t.previous_source_timestamp)"
        " THEN ROUND((julianday(t.source_timestamp)-julianday(t.previous_source_timestamp))*86400,3) ELSE NULL END AS elapsed_seconds"
        " FROM traffic_with_previous t JOIN visible r ON r.id=t.router_id WHERE t.router_id IN (SELECT id FROM visible)"
        " AND julianday(t.source_timestamp)>=julianday(:now,'unixepoch','-24 hours') AND t.sample_rank<=2881 ORDER BY t.source_timestamp DESC,t.id DESC"}


def status_page(queries, request, response, fail):
    definitions = status_queries(request["mode"])
    params = queries.params | {"now": request["now_ms"] / 1000}
    counts = {kind: 0 for kind in KINDS}
    for kind, query in definitions.items():
        counts[kind] = queries.db.execute("SELECT count(*) FROM (" + queries.sql(query) + ")", params).fetchone()[0]
        if not integer(counts[kind]):
            fail(413, "history_response_too_large")
    total, offset = sum(counts.values()), request["offset"]
    if offset > total:
        fail(400, "invalid_history_page")
    response |= {"counts": counts, "records": [], "next_offset": None}
    # Reserve enough space for every possible next offset and JSON separators.
    size = len(json.dumps(response, allow_nan=False).encode()) + 32
    skipped = 0
    stop = False
    for kind in KINDS:
        if kind not in definitions:
            continue
        local = max(0, offset - skipped)
        skipped += counts[kind]
        if local >= counts[kind]:
            continue
        query = "SELECT * FROM (" + queries.sql(definitions[kind]) + ") LIMIT :page_limit OFFSET :page_offset"
        cursor = queries.db.execute(query, params | {"page_limit": request["limit"] - len(response["records"]), "page_offset": local})
        names = [column[0] for column in cursor.description]
        for values in cursor:
            queries.store._remaining()
            row = dict(zip(names, values))
            record = {"kind": kind, "family": row.pop("_family"), "row": row}
            record_size = len(json.dumps(record, allow_nan=False).encode()) + 2
            if size + record_size > MAX_REPLY:
                stop = True
                break
            response["records"].append(record)
            size += record_size
        if stop or len(response["records"]) >= request["limit"]:
            break
    following = offset + len(response["records"])
    if following < total:
        if not response["records"]:
            fail(413, "history_record_too_large")
        response["next_offset"] = following
    return response



def collection_evidence(queries):
    # Match each original correlated ORDER BY received_at DESC LIMIT 1 and the
    # outer scalar BINARY max. Empty/NULL receipts remain NULL; no date parsing
    # or freshness restriction changes older or non-ISO evidence.
    return {"rows": queries.all(
        " SELECT json_extract(r.value,'$.id') AS router_id,NULLIF(max("
        "coalesce((SELECT received_at FROM " + PING + " WHERE router_id=json_extract(r.value,'$.id') ORDER BY received_at DESC LIMIT 1),''),"
        "coalesce((SELECT received_at FROM " + TRAFFIC + " WHERE router_id=json_extract(r.value,'$.id') ORDER BY received_at DESC LIMIT 1),'')), '') AS received_at"
        " FROM json_each(:routers) r ORDER BY CAST(r.key AS INTEGER)")}


def read_live(store, request, state, common, fail, *, tail_sha256):
    operation = request["operation"]
    fields = {"collection_evidence": {"router_ids", "minimum_through_ids"},
              "router_live": {"router_ids", "targets", "minimum_through_ids", "now_ms", "ping", "graph"},
              "ipam_probes": {"router_id", "targets", "minimum_through_ids", "cutoff"},
              "ingest_status": {"routers", "targets", "minimum_through_ids", "now_ms", "mode", "snapshot", "offset", "limit"}}
    if operation not in fields or set(request) != common | fields[operation]:
        fail(400, "invalid_history_request")
    if operation != "collection_evidence":
        valid_targets(request["targets"], fail)
    tables = (PING, TRAFFIC) if operation == "collection_evidence" else (PING, CUSTOM) if operation == "ipam_probes" else TABLES
    minimum = request["minimum_through_ids"]
    if not isinstance(minimum, dict) or set(minimum) != set(tables) or any(not integer(value) for value in minimum.values()):
        fail(400, "invalid_history_query")
    if any(state["tables"][table]["through_id"] < minimum[table] for table in tables):
        fail(409, "history_not_caught_up")
    snapshot = {table: state["tables"][table]["through_id"] for table in TABLES}
    if operation in ("router_live", "collection_evidence"):
        valid_ids(request["router_ids"], fail)
        if operation == "router_live" and (type(request["ping"]) is not bool or type(request["graph"]) is not bool or not (request["ping"] or request["graph"])):
            fail(400, "invalid_history_query")
        routers = [{"id": ident} for ident in request["router_ids"]]
    elif operation == "ipam_probes":
        if not integer(request["router_id"], 1) or not timestamp(request["cutoff"]):
            fail(400, "invalid_history_query")
        routers = [{"id": request["router_id"]}]
    else:
        routers = request["routers"]
        if not isinstance(routers, list) or any(not isinstance(row, dict) for row in routers):
            fail(400, "invalid_history_scope")
        valid_ids([row.get("id") for row in routers], fail)
        for row in routers:
            if (set(row) != {"id", "name", "mikrotik_router_id"} or not isinstance(row["name"], str)
                    or not 1 <= len(row["name"].encode()) <= 8192 or "\x00" in row["name"]
                    or not (row["mikrotik_router_id"] is None or integer(row["mikrotik_router_id"], 1))):
                fail(400, "invalid_history_scope")
        if (request["mode"] not in ("ping", "full") or not integer(request["offset"])
                or not integer(request["limit"], 1) or request["limit"] > 1000
                or request["snapshot"] is None and request["offset"] != 0):
            fail(400, "invalid_history_page")
        supplied = request["snapshot"]
        if supplied is not None:
            if (not isinstance(supplied, dict) or set(supplied) != set(TABLES)
                    or any(not integer(supplied[table]) or supplied[table] < max(minimum[table], store.info[table]["cutoff"])
                           or supplied[table] > snapshot[table] for table in TABLES)):
                fail(409, "history_snapshot_unavailable")
            snapshot = supplied
    if operation in ("router_live", "ingest_status"):
        now = request["now_ms"]
        if not integer(now) or abs(now - int(store.clock() * 1000)) > 60000:
            fail(400, "invalid_history_query")
    if store.stage.file_hash(store.tail) != tail_sha256:
        fail(503, "history_tail_mismatch")
    response = request | {"success": True, "coverage": store._coverage(state, tables), "snapshot_through_ids": snapshot}
    with closing(store.reconcile.open_snapshot(store.tail)) as db:
        db.execute("ATTACH DATABASE ? AS ping", (store.archives["ping"].as_uri() + "?mode=ro",))
        db.execute("ATTACH DATABASE ? AS graph", (store.archives["graph"].as_uri() + "?mode=ro",))
        store._limit_sqlite(db)
        queries = Queries(db, store, snapshot, routers, request.get("targets", []))
        if operation == "collection_evidence":
            response |= collection_evidence(queries)
        elif operation == "router_live":
            response |= workspace(queries, request)
        elif operation == "ipam_probes":
            response |= ipam(queries, request, fail)
        else:
            response = status_page(queries, request, response, fail)
    if store.stage.file_hash(store.tail) != tail_sha256:
        fail(503, "history_tail_mismatch")
    store._archive_pins()
    return response
