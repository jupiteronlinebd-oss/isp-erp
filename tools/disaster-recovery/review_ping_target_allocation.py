#!/usr/bin/env python3
"""Reproduce the bounded review against an original schema-only capture.

Only CREATE definitions initialize an empty local SQLite database. EXPLAIN and
SQLite authorizer compilation then inspect the original source; application DML
and trigger actions are never executed. The separate JS extractor reuses the
existing synthetic fixture and persists no parameter values or fixture rows.
"""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import sqlite3

from module_plan import dependency_review

ROOT = Path(__file__).resolve().parents[2]
DIRECTORY = Path(__file__).resolve().parent
GROUPS = DIRECTORY / "ping_target_transaction_groups.json"
CAPTURE = DIRECTORY / "ping_target_transaction_groups_source_receipt.json"
PROPOSAL = DIRECTORY / "module_roles_atomic_review.json"
REPORT = DIRECTORY / "ping_target_allocation_review.json"


def digest(value):
    return hashlib.sha256(value).hexdigest()


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def run(schema_path):
    proposal = json.loads(PROPOSAL.read_text())
    capture = json.loads(CAPTURE.read_text())
    groups = json.loads(GROUPS.read_text())
    assert capture["input_sha256"] == digest(GROUPS.read_bytes())
    assert capture["groups"] == len(groups) == 2
    assert capture["statement_instances"] == sum(len(group["statements"]) for group in groups) == 6
    for name, expected in capture["source_sha256"].items():
        assert digest((ROOT / name).read_bytes()) == expected, "Current capture source drift: " + name
    assert proposal["production_ready"] is False and proposal["relocation_authorized"] is False
    roles = {table: role for role, tables in proposal["proposed_role_tables_for_review_only"].items() for table in tables}
    counts = dict(sorted(collections.Counter(roles.values()).items()))
    assert len(roles) == sum(proposal["proposed_counts"].values()) == 411
    assert counts == proposal["proposed_counts"] and counts["01"] == 244
    assert len(proposal["proposed_moves"]) == 108
    assert roles["network_ping_targets"] == roles["erp_audit_logs"] == roles["staff"] == "01"
    raw_roles = {table: roles[table] for table in ("network_router_ping_samples", "network_custom_ping_samples", "network_traffic_samples")}
    assert raw_roles == {"network_router_ping_samples": "05", "network_custom_ping_samples": "05", "network_traffic_samples": "06"}
    source = json.loads(schema_path.read_text())
    db = sqlite3.connect(":memory:", cached_statements=0)
    try:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA recursive_triggers=ON")
        for kind in ("table", "index", "view", "trigger"):
            for item in source["schema"]:
                if item["type"] == kind:
                    assert item["sql"].lstrip().upper().startswith("CREATE ")
                    db.execute(item["sql"])
        schema = list(db.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type,name"))
        original = [row for row in schema if row[0] != "index"]
        fingerprint = digest(encoded(original))
        assert fingerprint == proposal["source_schema_sha256"]
        inventory = dict(sorted(collections.Counter(row[0] for row in schema).items()))
        assert inventory == {"index": 343, "table": 411, "trigger": 166, "view": 6}
        assert {row[1] for row in schema if row[0] == "table"} == set(roles)
        foreign_keys = []
        for child in sorted(roles):
            for fk in db.execute('PRAGMA foreign_key_list("' + child + '")'):
                foreign_keys.append({"child": child, "parent": fk[2], "from": fk[3], "to": fk[4], "on_update": fk[5], "on_delete": fk[6]})
        assert len(foreign_keys) == 550
        cross = [row for row in foreign_keys if roles[row["child"]] != roles[row["parent"]]]
        actions = [row for row in cross if row["on_update"] not in ("NO ACTION", "RESTRICT") or row["on_delete"] not in ("NO ACTION", "RESTRICT")]
        outgoing = [row for row in cross if roles[row["child"]] == "01"]
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        # Reuse the existing qualified compiler. It runs only EXPLAIN, including
        # trigger/FK expansion, never the underlying 12 blocked trigger actions.
        review = dependency_review(db, schema, roles, groups)
        assert review["unresolved_probes"] == 0
        assert not review["unresolved_view_triggers"] and not review["unreached_triggers"]
        assert review["transaction_groups"]["unresolved_groups"] == 0
        qualified = review["transaction_groups"]["groups"]
        assert all(group["roles"] == group["write_roles"] == ["01"] and not group["cross_role"] for group in qualified)
        multi = [probe for probe in review["probes"] if probe["cross_role_writes"]]
        assert all(probe["operation"] == "delete" for probe in multi)
        required = sorted(probe["object"] for probe in multi)
        details = []
        for group, compiled in zip(groups, qualified):
            statement_details = []
            for statement in group["statements"]:
                opcodes = db.execute("EXPLAIN " + statement["sql"], (None,) * statement["bind_count"]).fetchall()
                statement_details.append({"sql_sha256": digest(statement["sql"].encode()), "bind_count": statement["bind_count"],
                                          "opcode_count": len(opcodes)})
            details.append({**compiled, "statement_details": statement_details,
                            "opcode_count": sum(row["opcode_count"] for row in statement_details)})
        parents = [{"parent": name, "role": roles[name],
                    "cross_role_actions": [row for row in actions if row["parent"] == name],
                    "delete_read_tables": next(probe["read_tables"] for probe in multi if probe["object"] == name),
                    "delete_write_tables": next(probe["write_tables"] for probe in multi if probe["object"] == name),
                    "delete_write_roles": next(probe["write_roles"] for probe in multi if probe["object"] == name)} for name in required]
        current_schema = list(db.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type,name"))
        assert current_schema == schema and db.total_changes == 0
        result = {
            "format": "jupiter-ping-target-allocation-review-v1", "status": "review-only-original-schema-explain",
            "production_ready": False, "relocation_authorized": False, "provider_writes": False,
            "sqlite_version": sqlite3.sqlite_version, "source_schema_sha256": fingerprint,
            "source_index_schema_sha256": digest(encoded([row for row in schema if row[0] == "index"])),
            "source_inventory": inventory, "foreign_key_columns": len(foreign_keys),
            "proposed_counts": counts, "proposed_moves": len(proposal["proposed_moves"]),
            "review_assignment_sha256": digest(encoded(dict(sorted(roles.items())))), "raw_history_roles": raw_roles,
            "current_business_capacity_measured": False,
            "cross_role_fk_columns": len(cross), "cross_role_action_columns": len(actions),
            "business_outgoing_cross_role_fk_columns": len(outgoing), "business_outgoing_cross_role_fks": outgoing,
            "representative_probes": len(review["probes"]), "unresolved_probes": review["unresolved_probes"],
            "representative_delete_probes": sum(probe["operation"] == "delete" for probe in review["probes"]),
            "representative_multi_role_write_probes": len(multi), "representative_multi_role_delete_parents": required,
            "required_retained_parent_closure": parents,
            "target_move_closure": {"table": "network_ping_targets", "outgoing_fk_parents": [row for row in foreign_keys if row["child"] == "network_ping_targets"],
                                    "attached_triggers": [row[1] for row in schema if row[0] == "trigger" and row[2] == "network_ping_targets"],
                                    "incoming_cross_role_fks": [row for row in cross if row["parent"] == "network_ping_targets"],
                                    "additional_business_moves_required": False},
            "groups": details, "group_count": len(groups), "statement_instances": 6,
            "input_file": str(GROUPS.relative_to(ROOT)), "input_sha256": digest(GROUPS.read_bytes()),
            "capture_receipt_file": str(CAPTURE.relative_to(ROOT)), "capture_receipt_sha256": digest(CAPTURE.read_bytes()),
            "reproducer_file": str(Path(__file__).resolve().relative_to(ROOT)), "reproducer_sha256": digest(Path(__file__).read_bytes()),
            "source_application_rows_loaded": 0, "source_application_dml_executed": False,
            "source_trigger_actions_executed": False, "total_changes": db.total_changes,
            "pragmas": {name: db.execute("PRAGMA " + name).fetchone()[0] for name in ("foreign_keys", "recursive_triggers", "trusted_schema", "query_only")},
            "original_schema_definitions_preserved": True,
            "scope": "Two new current fixture-derived target batches only, plus the existing representative schema compiler for updated FK/DELETE dependency counts. Earlier 241/243 and 232-group qualifications are historical; they were not rerun or relabeled here. NULL EXPLAIN bindings contain no application data.",
            "limits": ["This file is not an active migration manifest or authorization to allocate or relocate tables.",
                       "Target configuration and its audit require canonical Business atomicity. Raw ping and traffic remain in their original review roles.",
                       "The added target_key parent relationship requires retained-key/retirement qualification before physical separation; no parent or FK guard was installed by this review.",
                       "All 12 original wallet/invoice trigger automatic/execution blocks remain unchanged; no blocked action was retried.",
                       "Current Business capacity, full runtime routing and lease qualification, complete parity/recovery and cutover remain unaccepted."],
        }
        return result
    finally:
        db.close()


def review_record(result):
    proposal = json.loads(PROPOSAL.read_text())
    historical = ["observed", "schema_only_validation", "current_payment_source_review", "current_source_integration",
                  "source_ci_retirement_review", "retained_parent_runtime_review", "remaining_parent_actions", "prior_measurements"]
    pins = {name: digest(encoded(proposal[name])) for name in historical}
    previous = proposal.get("ping_target_atomic_review")
    if previous is not None:
        assert previous["historical_records_sha256"] == pins, "An earlier historical receipt changed"
    capture = json.loads(CAPTURE.read_text())
    return {
        "status": "review-only-canonical-target-and-audit-allocation",
        "production_ready": False, "relocation_authorized": False, "provider_writes": False,
        "proposed_business_tables": 244, "proposed_moves": 108,
        "additional_canonical_move": {"table": "network_ping_targets", "from": "05", "to": "01"},
        "raw_history_roles_preserved": result["raw_history_roles"],
        "historical_records_preserved": historical, "historical_records_sha256": pins,
        "current_input": {"file": result["input_file"], "sha256": result["input_sha256"], "groups": 2, "statement_instances": 6,
                          "distinct_sql_texts": capture["distinct_sql_texts"], "source_receipt_file": result["capture_receipt_file"],
                          "source_receipt_sha256": result["capture_receipt_sha256"], "source_sha256": capture["source_sha256"]},
        "qualification": {"file": str(REPORT.relative_to(ROOT)), "sha256": digest((json.dumps(result, ensure_ascii=False, indent=2) + "\n").encode()),
                          **{name: result[name] for name in ("sqlite_version", "source_schema_sha256", "source_index_schema_sha256", "source_inventory",
                              "foreign_key_columns", "cross_role_fk_columns", "cross_role_action_columns", "business_outgoing_cross_role_fk_columns",
                              "representative_probes", "unresolved_probes", "representative_delete_probes", "representative_multi_role_write_probes",
                              "representative_multi_role_delete_parents", "total_changes")},
                          "new_groups": 2, "new_statement_instances": 6, "new_group_roles": ["01"], "new_cross_role_groups": 0,
                          "source_application_rows_loaded": 0, "source_application_dml_executed": False, "source_trigger_actions_executed": False},
        "target_move_closure": result["target_move_closure"],
        "current_business_capacity_measured": False,
        "reproduction": ["node tools/disaster-recovery/extract_ping_target_transaction_groups.mjs",
                         "PYTHONDONTWRITEBYTECODE=1 python3 tools/disaster-recovery/review_ping_target_allocation.py --schema-receipt <original-schema-receipt.json>"],
        "scope": result["scope"], "limits": result["limits"],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--schema-receipt", type=Path, required=True, help="Original captured schema-only JSON; no application rows")
    parser.add_argument("--write", action="store_true", help="Write the new review receipt and its proposal reference after qualification")
    args = parser.parse_args()
    result = run(args.schema_receipt)
    text = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    record = review_record(result)
    proposal = json.loads(PROPOSAL.read_text())
    if args.write:
        REPORT.write_text(text)
        proposal["ping_target_atomic_review"] = record
        PROPOSAL.write_text(json.dumps(proposal, ensure_ascii=False, indent=2) + "\n")
    else:
        assert REPORT.read_text() == text, "Review receipt changed; inspect source/schema/allocation before regenerating"
        assert proposal.get("ping_target_atomic_review") == record, "Proposal's current target review receipt changed"
    print(json.dumps({key: result[key] for key in ("sqlite_version", "source_inventory", "foreign_key_columns", "proposed_counts", "proposed_moves", "cross_role_fk_columns", "cross_role_action_columns", "business_outgoing_cross_role_fk_columns", "representative_probes", "representative_multi_role_delete_parents", "group_count", "statement_instances", "total_changes")}, indent=2))


if __name__ == "__main__":
    main()
