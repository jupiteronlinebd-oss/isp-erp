"""Generic MikroTik graph reads from the verified raw archive/tail union.

Called only by HistoryStore.execute while its publication lock is held, after
authentication, archive pin checks and authenticated tail-state validation.
Current device/tenant/staff authority always remains in the ERP caller.
"""
from contextlib import closing
import datetime
import re

LOOKBACK = {"hour": "-1 hours", "six": "-6 hours", "day": "-24 hours",
            "week": "-7 days", "month": "-30 days", "quarter": "-90 days", "half": "-180 days"}
TABLE = "network_traffic_samples"
FIELDS = {"router_id", "interface", "range", "from_date", "to_date", "now_ms", "minimum_through_id"}


def read_nms_snapshot_graph(db, device_id, metric_key, entity_key, period, first=None, last=None, *, as_of):
    """Query the ERP graph shape on an already verified read-only NMS snapshot.

    The caller must establish archive coverage and authorize the device before
    calling this function. This helper is used by offline archive verification.
    """
    match = "device_id=? AND metric_key=? AND (? IS NULL OR entity_key=?)"
    values = (device_id, metric_key, entity_key, entity_key)
    raw = "SELECT source_timestamp,metric_value,metric_text FROM nms_metric_samples WHERE " + match
    hourly = ("SELECT bucket_at AS source_timestamp,avg_value AS metric_value,NULL AS metric_text "
              "FROM nms_metric_hourly WHERE " + match)
    daily = ("SELECT bucket_date AS source_timestamp,avg_value AS metric_value,NULL AS metric_text "
             "FROM nms_metric_daily WHERE " + match)
    raw_window = " AND source_timestamp>=datetime('now','-30 days')"
    hour_window = " AND bucket_at>=datetime('now','-365 days') AND bucket_at<datetime('now','-30 days')"
    day_window = " AND bucket_date<date('now','-365 days')"
    if period == "custom":
        if not all(isinstance(d, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", d) for d in (first, last)):
            raise ValueError("Invalid NMS graph dates")
        if datetime.date.fromisoformat(first) > datetime.date.fromisoformat(last):
            raise ValueError("Invalid NMS graph range")
        parts = [raw + raw_window + " AND source_timestamp>=? AND source_timestamp<datetime(?,'+1 day')",
                 hourly + hour_window + " AND bucket_at>=? AND bucket_at<datetime(?,'+1 day')",
                 daily + day_window + " AND bucket_date>=? AND bucket_date<=?"]
        parameters = (*values, first, last) * 3
    elif period in ("1y", "lifetime"):
        parts = [raw + raw_window, hourly + hour_window]
        if period == "lifetime":
            parts.append(daily + day_window)
        parameters = values * len(parts)
    else:
        durations = {"1h": "-1 hour", "24h": "-1 day", "7d": "-7 days", "30d": "-30 days"}
        parts = [raw + " AND source_timestamp>=datetime('now',?)"]
        parameters = (*values, durations.get(period, "-1 day"))
    # Both snapshots must use the same time boundary even when validation
    # straddles a bucket or date boundary.
    sql = " UNION ALL ".join(parts).replace("'now'", "(SELECT at FROM graph_clock)")
    cursor = db.execute("WITH graph_clock AS (SELECT ? AS at) " + sql + " ORDER BY source_timestamp LIMIT 2000",
                        (as_of, *parameters))
    return [dict(zip((column[0] for column in cursor.description), row)) for row in cursor]


def read_series(store, request, state, common, fail, *, tail_sha256):
    def integer(value, minimum=0):
        return type(value) is int and minimum <= value <= 2**53 - 1

    if set(request) != common | FIELDS:
        fail(400, "invalid_history_request")
    router, port, period = (request[key] for key in ("router_id", "interface", "range"))
    minimum, now = request["minimum_through_id"], request["now_ms"]
    if (not integer(router, 1) or not isinstance(port, str) or len(port) > 128
            or any(ord(char) < 32 for char in port) or period not in (*LOOKBACK, "lifetime", "custom")
            or not integer(minimum) or not integer(now) or abs(now - int(store.clock() * 1000)) > 60000):
        fail(400, "invalid_history_query")
    first, last = request["from_date"], request["to_date"]
    if period == "custom":
        try:
            if (not all(isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value) for value in (first, last))
                    or not 0 <= (datetime.date.fromisoformat(last) - datetime.date.fromisoformat(first)).days <= 365):
                fail(400, "invalid_history_query")
        except (ValueError, TypeError):
            fail(400, "invalid_history_query")
    elif first is not None or last is not None:
        fail(400, "invalid_history_query")
    current = state["tables"][TABLE]
    if current["through_id"] < minimum:
        fail(409, "history_not_caught_up")
    cutoff = store.info[TABLE]["cutoff"]
    columns = "id,router_id,interface_name,rx_bps,tx_bps,source_timestamp,received_at"
    union = ("(SELECT " + columns + " FROM archive." + TABLE + " WHERE id<=" + str(cutoff)
             + " UNION ALL SELECT " + columns + " FROM main." + TABLE + " WHERE id>" + str(cutoff)
             + " AND id<=" + str(current["through_id"]) + ")")
    if store.stage.file_hash(store.tail) != tail_sha256:
        fail(503, "history_tail_mismatch")
    with closing(store.reconcile.open_snapshot(store.tail)) as db:
        db.execute("ATTACH DATABASE ? AS archive", (store.archives["graph"].as_uri() + "?mode=ro",))
        store._limit_sqlite(db)

        def query(sql, values):
            cursor = db.execute(sql, values)
            return [dict(zip((column[0] for column in cursor.description), row)) for row in cursor]

        # Preserve the route's source-only discovery, ordering and cardinality.
        # The ERP separately unions these names with current link state in D1.
        interfaces = [row["name"] for row in query(
            "SELECT DISTINCT interface_name AS name FROM " + union +
            " WHERE router_id=? ORDER BY name LIMIT 300", (router,))]
        measured = query(
            "SELECT interface_name AS name,MAX(source_timestamp) AS last_source_timestamp,COUNT(*) AS sample_count FROM " + union +
            " WHERE router_id=? AND julianday(source_timestamp)>=julianday(?,'unixepoch','-24 hours')"
            " GROUP BY interface_name ORDER BY CASE WHEN lower(interface_name)='aggregate' THEN 0 ELSE 1 END,"
            "MAX(source_timestamp) DESC LIMIT 300", (router, now / 1000))
        rows = []
        if port:
            where, params = "router_id=? AND interface_name=?", [router, port]
            if period == "lifetime":
                bounds = query("SELECT MIN(julianday(source_timestamp)) AS first_day,MAX(julianday(source_timestamp)) AS last_day FROM "
                               + union + " WHERE " + where, params)[0]
                if bounds["first_day"] is not None and bounds["last_day"] is not None:
                    span = max(0, bounds["last_day"] - bounds["first_day"])
                    bucket = "%Y-%m-%dT%H:%M:00" if span <= 1 else "%Y-%m-%dT%H:00:00" if span <= 45 else "%Y-%m-%d" if span <= 730 else "%Y-%m"
                    unit = "minute" if span <= 1 else "hour" if span <= 45 else "day" if span <= 730 else "month"
                    rows = query(
                        "SELECT MIN(id) AS id,AVG(rx_bps) AS rx_bps,AVG(tx_bps) AS tx_bps,MAX(rx_bps) AS peak_rx_bps,"
                        "MAX(tx_bps) AS peak_tx_bps,COUNT(*) AS sample_count,MIN(source_timestamp) AS source_timestamp,"
                        "MAX(source_timestamp) AS last_source_timestamp,MAX(received_at) AS received_at,"
                        "strftime(?,source_timestamp,'+6 hours') AS bucket,'" + unit + "' AS bucket_unit FROM " + union +
                        " WHERE " + where + " GROUP BY bucket ORDER BY bucket ASC LIMIT 2000", [bucket, *params])
            else:
                if period == "custom":
                    where += " AND julianday(source_timestamp)>=julianday(?,'-6 hours') AND julianday(source_timestamp)<julianday(?,'+1 day','-6 hours')"
                    params += [first, last]
                    hourly = (datetime.date.fromisoformat(last) - datetime.date.fromisoformat(first)).days <= 7
                else:
                    where += " AND julianday(source_timestamp)>=julianday(?,'unixepoch',?)"
                    params += [now / 1000, LOOKBACK[period]]
                    hourly = period == "week"
                if period in ("hour", "six", "day"):
                    rows = query("SELECT id,rx_bps,tx_bps,source_timestamp,received_at,1 AS sample_count,rx_bps AS peak_rx_bps,"
                                 "tx_bps AS peak_tx_bps FROM " + union + " WHERE " + where +
                                 " ORDER BY julianday(source_timestamp) DESC,id DESC LIMIT 3000", params)
                    rows.reverse()
                else:
                    bucket, unit = ("%Y-%m-%dT%H:00:00", "hour") if hourly else ("%Y-%m-%d", "day")
                    rows = query(
                        "SELECT MIN(id) AS id,AVG(rx_bps) AS rx_bps,AVG(tx_bps) AS tx_bps,MAX(rx_bps) AS peak_rx_bps,"
                        "MAX(tx_bps) AS peak_tx_bps,COUNT(*) AS sample_count,MIN(source_timestamp) AS source_timestamp,"
                        "MAX(received_at) AS received_at,strftime('" + bucket + "',source_timestamp) AS bucket,'" + unit +
                        "' AS bucket_unit FROM " + union + " WHERE " + where + " GROUP BY bucket ORDER BY bucket ASC LIMIT 500", params)
    if store.stage.file_hash(store.tail) != tail_sha256:
        fail(503, "history_tail_mismatch")
    store._archive_pins()
    return request | {"success": True, "coverage": store._coverage(state, [TABLE])[TABLE],
                      "interfaces": interfaces, "measured_interfaces": measured, "rows": rows}
