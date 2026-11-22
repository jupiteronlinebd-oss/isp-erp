-- JupiterBD. Additive design for one ERP deployment / one ISP D1 database.
-- Existing dependencies: staff, roles, permissions, role_permissions, erp_audit_logs,
-- customers, packages, invoices and pop_funding. Apply to a migrated test database.
CREATE TABLE IF NOT EXISTS erp_ui_assets (
  asset_id TEXT PRIMARY KEY NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('logo','favicon','banner','signature')),
  object_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp','image/x-icon','image/vnd.microsoft.icon')),
  bytes INTEGER NOT NULL CHECK(bytes>0),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
  uploaded_by INTEGER NOT NULL REFERENCES staff(id),
  uploaded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- A revision is a complete validated UI document, portable across frontends.
CREATE TABLE IF NOT EXISTS erp_ui_revisions (
  id INTEGER PRIMARY KEY,
  parent_id INTEGER REFERENCES erp_ui_revisions(id),
  request_id TEXT NOT NULL UNIQUE,
  operation TEXT NOT NULL CHECK(operation IN ('publish','import','reset','restore')),
  actor_id INTEGER NOT NULL REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  config_json TEXT NOT NULL CHECK(json_valid(config_json) AND length(CAST(config_json AS BLOB))<=800000
    AND json_type(config_json)='object' AND json_extract(config_json,'$.schemaVersion') IS 1)
);
CREATE TABLE IF NOT EXISTS erp_ui_publication (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  revision_id INTEGER REFERENCES erp_ui_revisions(id)
);
INSERT OR IGNORE INTO erp_ui_publication(singleton) VALUES(1);
CREATE TABLE IF NOT EXISTS erp_ui_drafts (
  actor_id INTEGER PRIMARY KEY REFERENCES staff(id),
  base_revision INTEGER REFERENCES erp_ui_revisions(id),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  config_json TEXT NOT NULL CHECK(json_valid(config_json)),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS erp_ui_asset_refs (
  revision_id INTEGER NOT NULL REFERENCES erp_ui_revisions(id),
  asset_id TEXT NOT NULL REFERENCES erp_ui_assets(asset_id) ON DELETE RESTRICT,
  PRIMARY KEY(revision_id,asset_id)
);

-- Existing role_permissions and staff_permission_overrides remain authoritative.
-- Each resource/action has its own registered permission as well as its route's native checks.
CREATE TABLE IF NOT EXISTS erp_ui_capabilities (
  resource_kind TEXT NOT NULL CHECK(resource_kind IN ('menu','widget','action','form','field','table','column','document','settings')),
  resource_key TEXT NOT NULL,
  verb TEXT NOT NULL CHECK(verb IN ('view','add','edit','delete','export','print','manage','publish','import','reset','restore')),
  permission_id INTEGER NOT NULL UNIQUE REFERENCES permissions(id) ON DELETE RESTRICT,
  PRIMARY KEY(resource_kind,resource_key,verb)
);

-- Immutable definition identity. Labels, required flags, positions and visibility live in revisions.
CREATE TABLE IF NOT EXISTS erp_ui_field_keys (
  entity TEXT NOT NULL CHECK(entity IN ('customer','package','billing','expense')),
  field_key TEXT NOT NULL,
  value_type TEXT NOT NULL CHECK(value_type IN ('text','multiline','number','date','boolean','choice','multiChoice')),
  PRIMARY KEY(entity,field_key)
);
CREATE TABLE IF NOT EXISTS erp_ui_field_values (
  id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL, field_key TEXT NOT NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE RESTRICT,
  package_id INTEGER REFERENCES packages(id) ON DELETE RESTRICT,
  invoice_id INTEGER REFERENCES invoices(id) ON DELETE RESTRICT,
  expense_id INTEGER REFERENCES pop_funding(id) ON DELETE RESTRICT,
  value_json TEXT NOT NULL CHECK(json_valid(value_json) AND json_type(value_json)<>'null'),
  edited_by INTEGER NOT NULL REFERENCES staff(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(entity,field_key) REFERENCES erp_ui_field_keys(entity,field_key) ON DELETE RESTRICT,
  CHECK((customer_id IS NOT NULL)+(package_id IS NOT NULL)+(invoice_id IS NOT NULL)+(expense_id IS NOT NULL)=1),
  CHECK((entity='customer' AND customer_id IS NOT NULL) OR (entity='package' AND package_id IS NOT NULL)
     OR (entity='billing' AND invoice_id IS NOT NULL) OR (entity='expense' AND expense_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS erp_ui_customer_value ON erp_ui_field_values(customer_id,field_key) WHERE customer_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS erp_ui_package_value ON erp_ui_field_values(package_id,field_key) WHERE package_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS erp_ui_invoice_value ON erp_ui_field_values(invoice_id,field_key) WHERE invoice_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS erp_ui_expense_value ON erp_ui_field_values(expense_id,field_key) WHERE expense_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS erp_ui_used_fields ON erp_ui_field_values(entity,field_key);
CREATE TRIGGER IF NOT EXISTS erp_ui_field_type_lock BEFORE UPDATE ON erp_ui_field_keys
WHEN EXISTS(SELECT 1 FROM erp_ui_field_values WHERE entity=OLD.entity AND field_key=OLD.field_key)
 AND (NEW.entity<>OLD.entity OR NEW.field_key<>OLD.field_key OR NEW.value_type<>OLD.value_type)
BEGIN SELECT RAISE(ABORT,'field contains data'); END;

-- Only business adapters create or release these relationships. A menu or option
-- that owns data has a durable identity even if an administrator hides it.
CREATE TABLE IF NOT EXISTS erp_ui_record_links (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('menu','option')),
  resource_key TEXT NOT NULL,
  field_key TEXT, entity TEXT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE RESTRICT,
  invoice_id INTEGER REFERENCES invoices(id) ON DELETE RESTRICT,
  payment_id INTEGER REFERENCES payments(id) ON DELETE RESTRICT,
  device_id INTEGER REFERENCES customer_network_devices(id) ON DELETE RESTRICT,
  CHECK((customer_id IS NOT NULL)+(invoice_id IS NOT NULL)+(payment_id IS NOT NULL)+(device_id IS NOT NULL)=1),
  CHECK((kind='menu' AND field_key IS NULL AND entity IS NULL)
     OR (kind='option' AND field_key IS NOT NULL AND entity IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS erp_ui_link_resource ON erp_ui_record_links(kind,resource_key);
CREATE TRIGGER IF NOT EXISTS erp_ui_linked_menu_guard BEFORE INSERT ON erp_ui_revisions
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM erp_ui_record_links l WHERE
    (l.kind='menu' AND NOT EXISTS(SELECT 1 FROM json_tree(NEW.config_json,'$.navigation.items') m
       WHERE m.type='object' AND m.key IS NOT NULL AND json_extract(CASE WHEN m.type='object' THEN m.value ELSE '{}' END,'$.key')=l.resource_key))
    OR (l.kind='option' AND NOT EXISTS(SELECT 1 FROM json_each(NEW.config_json,'$.forms') f,
      json_each(f.value,'$.sections') s, json_each(s.value,'$.fields') d, json_each(d.value,'$.options') o
      WHERE json_extract(f.value,'$.entity')=l.entity AND json_extract(d.value,'$.key')=l.field_key AND json_extract(o.value,'$.key')=l.resource_key)))
    THEN RAISE(ABORT,'hide linked menu or option instead of deleting it') END;
END;

CREATE TRIGGER IF NOT EXISTS erp_ui_revision_guard BEFORE INSERT ON erp_ui_revisions
BEGIN
  SELECT CASE WHEN NEW.parent_id IS NOT (SELECT revision_id FROM erp_ui_publication WHERE singleton=1)
    THEN RAISE(ABORT,'stale UI revision') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM erp_ui_field_keys k WHERE EXISTS(SELECT 1 FROM erp_ui_field_values v WHERE v.entity=k.entity AND v.field_key=k.field_key)
    AND NOT EXISTS(SELECT 1 FROM json_each(NEW.config_json,'$.forms') f, json_each(f.value,'$.sections') s, json_each(s.value,'$.fields') d
      WHERE json_extract(f.value,'$.entity')=k.entity AND json_extract(d.value,'$.key')=k.field_key
      AND json_extract(d.value,'$.source')='custom' AND json_extract(d.value,'$.type')=k.value_type))
    THEN RAISE(ABORT,'retain populated custom fields') END;
END;
CREATE TRIGGER IF NOT EXISTS erp_ui_publish AFTER INSERT ON erp_ui_revisions
BEGIN
  INSERT INTO erp_ui_asset_refs(revision_id,asset_id)
    SELECT DISTINCT NEW.id,j.atom FROM json_tree(NEW.config_json) j
    WHERE j.key IN ('logoAsset','faviconAsset','bannerAsset','signatureAsset') AND j.type='text';
  UPDATE erp_ui_publication SET revision_id=NEW.id WHERE singleton=1;
  INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
    VALUES(NEW.actor_id,NEW.operation,'white_label','ui_revision',CAST(NEW.id AS TEXT),
      json_object('revision',NEW.parent_id),json_object('revision',NEW.id,'request',NEW.request_id));
END;
CREATE TRIGGER IF NOT EXISTS erp_ui_revision_no_update BEFORE UPDATE ON erp_ui_revisions
BEGIN SELECT RAISE(ABORT,'published revisions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS erp_ui_revision_no_delete BEFORE DELETE ON erp_ui_revisions
BEGIN SELECT RAISE(ABORT,'published revisions are immutable'); END;


CREATE TRIGGER IF NOT EXISTS erp_ui_field_value_insert BEFORE INSERT ON erp_ui_field_values
BEGIN
  SELECT CASE WHEN NEW.entity='expense' AND NOT EXISTS(SELECT 1 FROM pop_funding WHERE id=NEW.expense_id AND entry_type='expense')
    THEN RAISE(ABORT,'unknown expense record') END;
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM erp_ui_publication pub JOIN erp_ui_revisions rev ON rev.id=pub.revision_id,
      json_each(rev.config_json,'$.forms') f, json_each(f.value,'$.sections') s, json_each(s.value,'$.fields') d
    JOIN erp_ui_field_keys k ON k.entity=NEW.entity AND k.field_key=NEW.field_key
    WHERE json_extract(f.value,'$.entity')=k.entity AND json_extract(d.value,'$.key')=k.field_key
      AND json_extract(d.value,'$.source')='custom' AND json_extract(d.value,'$.type')=k.value_type
      AND CASE k.value_type WHEN 'number' THEN json_type(NEW.value_json) IN ('real','integer')
        WHEN 'boolean' THEN json_type(NEW.value_json) IN ('true','false')
        WHEN 'multiChoice' THEN json_type(NEW.value_json)='array' ELSE json_type(NEW.value_json)='text' END)
    THEN RAISE(ABORT,'field absent or wrong value type') END;
END;

CREATE TRIGGER IF NOT EXISTS erp_ui_field_value_update BEFORE UPDATE ON erp_ui_field_values
BEGIN
  SELECT CASE WHEN NEW.entity='expense' AND NOT EXISTS(SELECT 1 FROM pop_funding WHERE id=NEW.expense_id AND entry_type='expense')
    THEN RAISE(ABORT,'unknown expense record') END;
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM erp_ui_publication pub JOIN erp_ui_revisions rev ON rev.id=pub.revision_id,
      json_each(rev.config_json,'$.forms') f, json_each(f.value,'$.sections') s, json_each(s.value,'$.fields') d
    JOIN erp_ui_field_keys k ON k.entity=NEW.entity AND k.field_key=NEW.field_key
    WHERE json_extract(f.value,'$.entity')=k.entity AND json_extract(d.value,'$.key')=k.field_key
      AND json_extract(d.value,'$.source')='custom' AND json_extract(d.value,'$.type')=k.value_type
      AND CASE k.value_type WHEN 'number' THEN json_type(NEW.value_json) IN ('real','integer')
        WHEN 'boolean' THEN json_type(NEW.value_json) IN ('true','false')
        WHEN 'multiChoice' THEN json_type(NEW.value_json)='array' ELSE json_type(NEW.value_json)='text' END)
    THEN RAISE(ABORT,'field absent or wrong value type') END;
END;
-- Job metadata only. ERP rows, JSON/XLSX files and manifests go to private R2.
CREATE TABLE IF NOT EXISTS erp_ui_transfer_jobs (
  job_id TEXT PRIMARY KEY NOT NULL, request_id TEXT NOT NULL UNIQUE,
  direction TEXT NOT NULL CHECK(direction IN ('export','import')),
  scope TEXT NOT NULL CHECK(scope IN ('ui','erp','ui_and_erp')),
  format TEXT NOT NULL CHECK(format IN ('json','xlsx')),
  status TEXT NOT NULL CHECK(status IN ('pending','validating','ready','running','completed','failed','cancelled')),
  requested_by INTEGER NOT NULL REFERENCES staff(id),
  manifest_key TEXT, object_key TEXT, sha256 TEXT, base_revision INTEGER REFERENCES erp_ui_revisions(id),
  checkpoint_json TEXT CHECK(checkpoint_json IS NULL OR json_valid(checkpoint_json)),
  result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS erp_ui_jobs_status ON erp_ui_transfer_jobs(status,created_at);

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
('ui.customize','white_label','customize','Edit permitted UI drafts'),
('ui.publish','white_label','publish','Publish validated UI revisions'),
('ui.reset','white_label','reset','Reset UI presentation to built-in defaults'),
('ui.brand.assets','white_label','assets','Upload and manage branding assets'),
('ui.settings.export','white_label','export','Export UI configuration'),
('ui.settings.import','white_label','import','Import UI configuration'),
('erp.data.export','white_label','export_data','Export authorized business records'),
('erp.data.import','white_label','import_data','Import authorized business records');
-- Look up selected options from the actual value rows for every supported entity.
CREATE TRIGGER IF NOT EXISTS erp_ui_keep_selected_options BEFORE INSERT ON erp_ui_revisions
BEGIN
 SELECT CASE WHEN EXISTS(
  SELECT 1 FROM erp_ui_field_values v JOIN erp_ui_field_keys k USING(entity,field_key),
   json_each(CASE k.value_type WHEN 'multiChoice' THEN v.value_json WHEN 'choice' THEN json_array(json_extract(v.value_json,'$')) ELSE '[]' END) selected
  WHERE NOT EXISTS(SELECT 1 FROM json_each(NEW.config_json,'$.forms') f,json_each(f.value,'$.sections') s,
    json_each(s.value,'$.fields') field,json_each(field.value,'$.options') opt
    WHERE json_extract(f.value,'$.entity')=v.entity AND json_extract(field.value,'$.key')=v.field_key
      AND json_extract(opt.value,'$.key')=selected.value))
 THEN RAISE(ABORT,'hide linked menu or option instead of deleting it') END;
END;
CREATE TRIGGER IF NOT EXISTS erp_ui_keep_business_menus BEFORE INSERT ON erp_ui_revisions
BEGIN
 SELECT CASE WHEN EXISTS(
   SELECT 1 FROM erp_ui_publication p JOIN erp_ui_revisions r ON r.id=p.revision_id,
   json_tree(r.config_json,'$.navigation.items') j
   WHERE j.type='object' AND (
    (json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.routeKey') IN ('customers','customers-new') AND EXISTS(SELECT 1 FROM customers))
    OR (json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.routeKey') IN ('billing','billing-list') AND EXISTS(SELECT 1 FROM invoices))
    OR (json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.routeKey')='billing-collections' AND EXISTS(SELECT 1 FROM payments)))
   AND NOT EXISTS(SELECT 1 FROM json_tree(NEW.config_json,'$.navigation.items') n WHERE n.type='object'
    AND json_extract(CASE WHEN n.type='object' THEN n.value ELSE '{}' END,'$.key')=json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.key')
    AND json_extract(CASE WHEN n.type='object' THEN n.value ELSE '{}' END,'$.routeKey')=json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.routeKey')))
 THEN RAISE(ABORT,'hide linked menu or option instead of deleting it') END;
END;
