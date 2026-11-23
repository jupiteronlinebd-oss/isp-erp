CREATE TABLE customer_entry_layout (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL DEFAULT 0,
  fields TEXT NOT NULL CHECK(json_valid(fields) AND json_type(fields)='array')
);
INSERT INTO customer_entry_layout(id,fields) VALUES(1,'[]');
CREATE TABLE customer_entry_values (
 id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE RESTRICT,
 custom_form_data TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(custom_form_data) AND json_type(custom_form_data)='object')
);

-- Both directions are guarded in the database so concurrent saves cannot orphan a value.
CREATE TRIGGER customer_entry_keep_used_fields BEFORE UPDATE OF fields ON customer_entry_layout
WHEN EXISTS (
  SELECT 1 FROM customer_entry_values c, json_each(c.custom_form_data) v
  WHERE c.custom_form_data <> '{}' AND NOT EXISTS (
    SELECT 1 FROM json_each(NEW.fields) f JOIN json_each(OLD.fields) oldf ON oldf.value->>'$.id'=f.value->>'$.id'
    WHERE f.value->>'$.id'=v.key AND f.value->>'$.hidden'=0 AND f.value->>'$.kind'=oldf.value->>'$.kind'
  )
) BEGIN SELECT RAISE(ABORT,'field_has_data'); END;
CREATE TRIGGER customer_entry_keep_layout BEFORE DELETE ON customer_entry_layout
BEGIN SELECT RAISE(ABORT,'keep_layout'); END;

CREATE TRIGGER customer_entry_values_insert BEFORE INSERT ON customer_entry_values
WHEN NEW.custom_form_data <> '{}' AND EXISTS (
  SELECT 1 FROM json_each(NEW.custom_form_data) v WHERE v.type <> 'text' OR NOT EXISTS (
    SELECT 1 FROM customer_entry_layout l, json_each(l.fields) f
    WHERE l.id=1 AND f.value->>'$.id'=v.key AND substr(v.key,1,7)='custom_' AND f.value->>'$.hidden'=0
  )
) BEGIN SELECT RAISE(ABORT,'field_unavailable'); END;

CREATE TRIGGER customer_entry_values_update BEFORE UPDATE OF custom_form_data ON customer_entry_values
WHEN NEW.custom_form_data <> '{}' AND EXISTS (
  SELECT 1 FROM json_each(NEW.custom_form_data) v WHERE v.type <> 'text' OR NOT EXISTS (
    SELECT 1 FROM customer_entry_layout l, json_each(l.fields) f
    WHERE l.id=1 AND f.value->>'$.id'=v.key AND substr(v.key,1,7)='custom_' AND f.value->>'$.hidden'=0
  )
) BEGIN SELECT RAISE(ABORT,'field_unavailable'); END;

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES('customers.form.manage','customers','manage_form','Arrange customer entry fields and set validation rules');
