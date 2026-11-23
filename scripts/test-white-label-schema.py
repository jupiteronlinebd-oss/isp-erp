"""Exercise the proposed UI schema in an isolated, representative SQLite database."""
from copy import deepcopy
from pathlib import Path
import json
import sqlite3

from jsonschema import Draft202012Validator as Validator
from referencing import Registry, Resource

root = Path(__file__).resolve().parents[1] / "docs" / "white-label"
schemas = [json.loads((root / name).read_text(encoding="utf-8")) for name in ("settings.schema.json", "kv.schema.json")]
registry = Registry().with_resources((s["$id"], Resource.from_contents(s)) for s in schemas)
for schema in schemas:
    Validator.check_schema(schema)
validate = Validator(schemas[0], registry=registry)
doc = json.loads((root / "jupiter-defaults.json").read_text(encoding="utf-8"))
validate.validate(doc)
Validator(schemas[1], registry=registry).validate({"schemaVersion": 1, "revision": 1, "sha256": "a" * 64, "config": doc})
legacy=deepcopy(doc)
legacy["branding"]={k:v for k,v in legacy["branding"].items() if not k.startswith("login")}
validate.validate(legacy)
for field,value in [("loginLogoMode","uploaded"),("loginLogoAsset","another-logo"),("loginTitle",{"en":"  ","bn":"বাংলা"})]:
    altered=deepcopy(doc)
    altered["branding"][field]=value
    assert not validate.is_valid(altered), field
altered=deepcopy(doc)
altered["branding"]["loginDesign"]["submitButton"]["buttonWidth"]=180
assert not validate.is_valid(altered)
bad = deepcopy(doc)
bad["branding"]["logoMode"] = "uploaded"
assert not validate.is_valid(bad)
bad = deepcopy(doc)
bad["theme"]["activePreset"] = "unsafe/id"
assert not validate.is_valid(bad)

db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
for table in ("staff", "customers", "packages", "invoices", "payments", "customer_network_devices"):
    db.execute(f"CREATE TABLE {table}(id INTEGER PRIMARY KEY)")
    db.execute(f"INSERT INTO {table} VALUES(1)")
db.executescript("""
  CREATE TABLE pop_funding(id INTEGER PRIMARY KEY, entry_type TEXT);
  CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
  CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT);
""")
sql = (root / "d1.sql").read_text(encoding="utf-8")
db.executescript(sql)
db.executescript(sql)

def save(parent, req, config):
    return db.execute("INSERT INTO erp_ui_revisions(parent_id,request_id,operation,actor_id,config_json) VALUES(?,?,'publish',1,?)",
                      (parent, req, json.dumps(config))).lastrowid

def rejects(fn):
    try:
        fn()
    except sqlite3.IntegrityError:
        return
    raise AssertionError("invalid write was accepted")

rev = save(None, "first", doc)
rejects(lambda: save(None, "stale", doc))
assert db.execute("SELECT count(*) FROM erp_audit_logs").fetchone() == (1,)
label = {"en": "ONU MAC", "bn": "ONU MAC"}
field = {"key": "onu_mac", "source": "custom", "label": label, "type": "text", "visible": True, "required": False, "width": 6}
config = deepcopy(doc)
config["forms"] = [{"entity": "customer", "sections": [{"key": "devices", "label": label, "visible": True, "fields": [field]}]}]
validate.validate(config)
db.execute("INSERT INTO erp_ui_field_keys VALUES('customer','onu_mac','text')")
rev = save(rev, "custom", config)
db.execute("INSERT INTO erp_ui_field_values(entity,field_key,customer_id,value_json,edited_by) VALUES('customer','onu_mac',1,?,1)", (json.dumps("example"),))
rejects(lambda: save(rev, "drop-field", doc))
rejects(lambda: db.execute("UPDATE erp_ui_field_values SET value_json='12'"))
rejects(lambda: db.execute("DELETE FROM erp_ui_field_keys WHERE field_key='onu_mac'"))
field["visible"] = False
rev = save(rev, "hide-field", config)
bad = deepcopy(config)
bad["branding"].update(logoMode="uploaded", logoAsset="missing")
rejects(lambda: save(rev, "missing-asset", bad))
assert db.execute("SELECT revision_id FROM erp_ui_publication").fetchone() == (rev,)
rejects(lambda: db.execute("UPDATE erp_ui_revisions SET operation='reset' WHERE id=1"))
config["navigation"]["items"] = [{"key": "clients", "label": label, "icon":"clients", "routeKey":"clients", "visible": True, "children":[]}]
rev = save(rev, "menu", config)
db.execute("INSERT INTO erp_ui_record_links(kind,resource_key,customer_id) VALUES('menu','clients',1)")
config["navigation"]["items"][0]["visible"] = False
rev = save(rev, "hide-menu", config)
config["navigation"]["items"] = []
rejects(lambda: save(rev, "drop-linked-menu", config))
print("PASS D1 integrity, atomic publication and audit, protected custom values, JSON Schema 2020-12, KV and Jupiter defaults")

