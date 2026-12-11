#!/usr/bin/env python3
"""Prepare and independently verify a private complete retained-source copy.

This is an offline transfer preflight, not a D1 import, activation, pruning
tool, physical-binding attestation, or replacement for writer quiescence.
"""
import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat

from module_reconcile import digest, open_snapshot, quote, signature
from module_stage import file_hash, rowid_name, sequences

TABLES = ("network_traffic_samples", "network_router_ping_samples", "network_custom_ping_samples")
CONTRACT = Path(__file__).resolve().parents[2] / "app/lib/raw-history-source.schema.json"
PIN = re.compile(r"[0-9a-f]{64}")
UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def sha(value):
    return hashlib.sha256(value.encode()).hexdigest()


def private_output(path):
    output = Path(path).absolute()
    parent = output.parent
    if parent.resolve(strict=True) != parent:
        raise ValueError("Expected a canonical private owner output directory")
    info = parent.stat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise ValueError("Expected a private owner output directory")
    if output.exists() or output.is_symlink():
        raise FileExistsError("Retained-source destination already exists")
    return output


def schema(db):
    provider = {tuple(row) for row in json.loads(CONTRACT.read_text())["provider_metadata"]}
    return [row for row in db.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' AND sql IS NOT NULL ORDER BY type,name") if row not in provider]


def definitions(db, table, *, guarded=False):
    result = list(db.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE tbl_name=? AND sql IS NOT NULL ORDER BY type,name", (table,)))
    if guarded:
        expected = {(item["type"], item["name"], item["table"], item["sql"]) for item in json.loads(CONTRACT.read_text())["objects"]
                    if item["type"] == "trigger" and item["table"] == table}
        if {row for row in result if row[0] == "trigger"} != expected or len(expected) != 2:
            raise ValueError("Exact raw append-only guards missing or altered")
        result = [row for row in result if row[0] != "trigger"]
    if (sum(row[0] == "table" and row[1] == table for row in result) != 1
            or any(row[0] not in ("table", "index") for row in result)):
        raise ValueError("Expected original raw table/index DDL without raw triggers")
    columns = signature(db, table)
    if (rowid_name(db, table, columns) != "_rowid_" or columns[0] != ("id", "INTEGER", 0, 1, 0)
            or any(column[4] for column in columns)
            or db.execute("SELECT 1 FROM " + quote(table) + " WHERE id IS NOT _rowid_ OR id<=0 LIMIT 1").fetchone()):
        raise ValueError("Unsupported raw ID/column contract")
    references = list(db.execute("PRAGMA foreign_key_list(" + quote(table) + ")"))
    wanted = {("network_ingest_routers", "router_id", "id")}
    if table == "network_custom_ping_samples":
        wanted.add(("network_ping_targets", "target_key", "target_key"))
    if (len(references) != len(wanted) or {row[2:5] for row in references} != wanted
            or db.execute("PRAGMA foreign_key_check(" + quote(table) + ")").fetchone()):
        raise ValueError("Unexpected raw parent contract")
    return result, columns


def table_receipt(db, table, *, guarded=False):
    ddl, columns = definitions(db, table, guarded=guarded)
    maximum = db.execute("SELECT MAX(id) FROM " + quote(table)).fetchone()[0]
    sequence = [value for name, value in sequences(db) if name == table]
    if (type(maximum) is not int or not 1 <= maximum <= 2**53-1 or len(sequence) != 1
            or type(sequence[0]) is not int or not maximum <= sequence[0] <= 2**53-1):
        raise ValueError("Incomplete retained source or sequence")
    count, row_hash = digest(db, table, [("_rowid_", "", 0, 0, 0)] + columns)
    return {"rows": count, "max_id": maximum, "source_sequence": sequence[0], "row_sha256": row_hash.hex(),
            "table_sql_sha256": sha(next(row[3] for row in ddl if row[0] == "table")), "columns_sha256": sha(canonical(columns))}


def verify(source, target, *, expected_source_sha256, publication_policy):
    """Independent new readonly connections compare every original typed row."""
    if Path(source).samefile(target) or file_hash(Path(source)) != expected_source_sha256:
        raise ValueError("Source identity changed")
    contract = json.loads(CONTRACT.read_text())
    expected_control = {(row["type"], row["name"], row["table"], row["sql"]) for row in contract["objects"]}
    with closing(open_snapshot(source)) as original, closing(open_snapshot(target)) as copied:
        expected = set(expected_control)
        receipts = {}
        for table in TABLES:
            original_ddl, columns = definitions(original, table)
            if definitions(copied, table, guarded=True) != (original_ddl, columns):
                raise ValueError("Original raw DDL changed")
            expected.update(original_ddl)
            before, after = table_receipt(original, table), table_receipt(copied, table, guarded=True)
            if before != after:
                raise ValueError("Complete retained row/ID/sequence parity failed")
            prefix = publication_policy["prefixes"][table]
            if (prefix["through_id"] > before["max_id"] or prefix["source_sequence"] > before["source_sequence"]
                    or digest(original, table, [("_rowid_", "", 0, 0, 0)] + columns, through_id=prefix["through_id"])
                    != (prefix["row_count"], bytes.fromhex(prefix["row_sha256"]))):
                raise ValueError("Retained source no longer matches the Oracle prefix lineage")
            receipts[table] = after
        if set(schema(copied)) != expected:
            raise ValueError("Unexpected or altered target schema/retention guards")
        if copied.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or copied.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Target integrity or reference check failed")
        routers = {row[0] for table in TABLES for row in original.execute("SELECT DISTINCT router_id FROM " + quote(table))}
        targets = {row[0] for row in original.execute("SELECT DISTINCT target_key FROM network_custom_ping_samples")}
        for parent, key, expected_keys, anchor, anchor_key in (
            ("network_ingest_routers", "id", routers, "_erp_retained_key_network_ingest_routers", "parent_id"),
            ("network_ping_targets", "target_key", targets, "_erp_retained_key_network_ping_targets", "parent_key"),
        ):
            actual = {row[0] for row in copied.execute("SELECT " + key + " FROM " + parent)}
            anchored = {row[0] for row in copied.execute("SELECT " + anchor_key + " FROM " + anchor)}
            if actual != expected_keys or anchored != expected_keys:
                raise ValueError("Incomplete or extraneous projected parent keys")
        result = {"source_snapshot_sha256": expected_source_sha256, "tables": receipts,
                  "schema_sha256": sha(canonical(schema(copied))),
                  "router_keys_sha256": sha(canonical(sorted(routers))), "target_keys_sha256": sha(canonical(sorted(targets))),
                  "complete_retained_row_id_sequence_parity": True, "source_modified": False,
                  "production_ready": False, "pruning_authorized": False, "physical_binding_verified": False,
                  "live_writer_quiescence_verified": False, "live_final_delta_verified": False}
    if file_hash(Path(source)) != expected_source_sha256:
        raise ValueError("Source changed during independent verification")
    return result


def stage(source, output, *, expected_source_sha256, publication_policy, target_database_id, generation_id,
          allocation_approval_sha256, capacity_acceptance_sha256, writer_quiescence_sha256, final_delta_sha256,
          capacity_bytes, capacity_limit_bytes):
    source, output = Path(source).resolve(strict=True), private_output(output)
    if (output.exists() or not PIN.fullmatch(expected_source_sha256) or not UUID.fullmatch(target_database_id)
            or not UUID.fullmatch(generation_id) or not PIN.fullmatch(allocation_approval_sha256)
            or not PIN.fullmatch(capacity_acceptance_sha256) or not PIN.fullmatch(writer_quiescence_sha256) or not PIN.fullmatch(final_delta_sha256)
            or type(capacity_bytes) is not int or type(capacity_limit_bytes) is not int
            or not 0 < capacity_bytes <= capacity_limit_bytes <= 400000000):
        raise ValueError("Expected distinct new output and explicit trusted transfer/capacity/allocation inputs")
    policy = publication_policy
    if (not isinstance(policy, dict) or set(policy) != {"version", "tenant_id", "source_db_id", "source_sha256", "archive_sha256", "baseline_verification_sha256", "prefixes"}
            or type(policy["version"]) is not int or policy["version"] != 1 or any(not isinstance(policy[key], str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", policy[key]) for key in ("tenant_id", "source_db_id"))
            or not isinstance(policy["prefixes"], dict) or set(policy["prefixes"]) != set(TABLES)):
        raise ValueError("Invalid existing publication policy")
    for key in ("source_sha256", "baseline_verification_sha256"):
        if not isinstance(policy[key], str) or not PIN.fullmatch(policy[key]):
            raise ValueError("Invalid existing publication policy pin")
    if (not isinstance(policy["archive_sha256"], dict) or set(policy["archive_sha256"]) != {"ping", "graph"}
            or any(not isinstance(value, str) or not PIN.fullmatch(value) for value in policy["archive_sha256"].values())):
        raise ValueError("Invalid existing publication archive pins")
    for prefix in policy["prefixes"].values():
        if (not isinstance(prefix, dict) or set(prefix) != {"through_id", "row_count", "source_sequence", "row_sha256"}
                or any(type(prefix[key]) is not int for key in ("through_id", "row_count", "source_sequence"))
                or not 1 <= prefix["row_count"] <= prefix["through_id"] <= prefix["source_sequence"] <= 2**53-1
                or not isinstance(prefix["row_sha256"], str) or not PIN.fullmatch(prefix["row_sha256"])):
            raise ValueError("Invalid existing publication prefix receipt")
    if file_hash(source) != expected_source_sha256:
        raise ValueError("Source pin mismatch")
    contract = json.loads(CONTRACT.read_text())
    output.touch(mode=0o600, exist_ok=False)
    with closing(open_snapshot(source)) as original, closing(sqlite3.connect(output)) as target:
        target.execute("PRAGMA foreign_keys=ON")
        target.execute("PRAGMA trusted_schema=OFF")
        target.execute("BEGIN")
        for item in contract["objects"]:
            if item["table"] not in TABLES:
                target.execute(item["sql"])
        for table in TABLES:
            ddl, columns = definitions(original, table)
            for row in original.execute("SELECT DISTINCT router_id FROM " + quote(table)):
                target.execute("INSERT OR IGNORE INTO network_ingest_routers(id) VALUES(?)", row)
            if table == "network_custom_ping_samples":
                for row in original.execute("SELECT DISTINCT target_key FROM " + quote(table)):
                    target.execute("INSERT OR IGNORE INTO network_ping_targets(target_key) VALUES(?)", row)
            target.execute(next(row[3] for row in ddl if row[0] == "table"))
            names = ",".join(quote(column[0]) for column in columns)
            insert = "INSERT INTO " + quote(table) + "(" + names + ") VALUES(" + ",".join("?" for _ in columns) + ")"
            cursor = original.execute("SELECT " + names + " FROM " + quote(table) + " ORDER BY id")
            while batch := cursor.fetchmany(256):
                target.executemany(insert, batch)
            for kind, _name, _owner, sql in ddl:
                if kind == "index":
                    target.execute(sql)
            sequence = table_receipt(original, table)["source_sequence"]
            if target.execute("UPDATE sqlite_sequence SET seq=? WHERE name=?", (sequence, table)).rowcount != 1:
                raise ValueError("Target raw sequence missing")
            for item in contract["objects"]:
                if item["table"] == table:
                    target.execute(item["sql"])
        target.execute("INSERT INTO jupiter_raw_history_gate VALUES(1,1)")
        target.commit()
    verification = verify(source, output, expected_source_sha256=expected_source_sha256, publication_policy=policy)
    receipt = {"version": 1, "tenant_id": policy["tenant_id"], "source_db_id": policy["source_db_id"],
               "target_database_id": target_database_id, "generation_id": generation_id,
               "source_snapshot_sha256": expected_source_sha256, "oracle_policy_sha256": sha(canonical(policy)),
               "transfer_verification_sha256": sha(canonical(verification)),
               "writer_quiescence_sha256": writer_quiescence_sha256, "final_delta_sha256": final_delta_sha256,
               "allocation_approval_sha256": allocation_approval_sha256, "capacity_acceptance_sha256": capacity_acceptance_sha256,
               "capacity_bytes": capacity_bytes, "capacity_limit_bytes": capacity_limit_bytes,
               "schema_sha256": verification["schema_sha256"], "tables": verification["tables"]}
    with closing(sqlite3.connect(output)) as target:
        target.execute("PRAGMA foreign_keys=ON")
        target.execute("INSERT INTO jupiter_raw_history_source VALUES(1,?)", (canonical(receipt),))
        target.commit()
    if output.stat().st_size > capacity_bytes:
        raise ValueError("Prepared target exceeds the supplied capacity receipt")
    if verify(source, output, expected_source_sha256=expected_source_sha256, publication_policy=policy) != verification:
        raise ValueError("Final retained generation changed")
    return {"receipt": receipt, "verification": verification, "output_sha256": file_hash(output),
            "production_ready": False, "provider_changed": False, "pruning_authorized": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--source-sha256", required=True)
    parser.add_argument("--publication-policy", required=True)
    parser.add_argument("--target-database-id", required=True)
    parser.add_argument("--generation-id", required=True)
    parser.add_argument("--allocation-approval-sha256", required=True)
    parser.add_argument("--capacity-acceptance-sha256", required=True)
    parser.add_argument("--writer-quiescence-sha256", required=True)
    parser.add_argument("--final-delta-sha256", required=True)
    parser.add_argument("--capacity-bytes", required=True, type=int)
    parser.add_argument("--capacity-limit-bytes", required=True, type=int)
    parser.add_argument("--receipt-output", required=True)
    args = parser.parse_args()
    receipt_output = private_output(args.receipt_output)
    result = stage(args.source, args.output, expected_source_sha256=args.source_sha256,
                   publication_policy=json.loads(Path(args.publication_policy).read_text()), target_database_id=args.target_database_id,
                   generation_id=args.generation_id, allocation_approval_sha256=args.allocation_approval_sha256,
                   capacity_acceptance_sha256=args.capacity_acceptance_sha256, writer_quiescence_sha256=args.writer_quiescence_sha256,
                   final_delta_sha256=args.final_delta_sha256, capacity_bytes=args.capacity_bytes,
                   capacity_limit_bytes=args.capacity_limit_bytes)
    fd = os.open(receipt_output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2)
    print("Prepared and independently verified offline retained source; activation and pruning remain unauthorized.")


if __name__ == "__main__":
    main()
