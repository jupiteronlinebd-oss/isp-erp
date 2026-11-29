CREATE TABLE IF NOT EXISTS inventory_pos_documents(
 id INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,branch_id INTEGER NOT NULL REFERENCES jos_inventory_branches(id),
 ref TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN('sale','purchase')),counterparty TEXT NOT NULL,actor_id INTEGER NOT NULL REFERENCES staff(id),
 digest TEXT NOT NULL,issued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(tenant_id,ref)
);
CREATE TABLE IF NOT EXISTS inventory_pos_lines(
 document_id INTEGER NOT NULL REFERENCES inventory_pos_documents(id),line_no INTEGER NOT NULL,
 item_id INTEGER NOT NULL REFERENCES inventory_items(id),item_name TEXT NOT NULL,serial TEXT,mac TEXT,
 quantity_milli INTEGER NOT NULL CHECK(quantity_milli BETWEEN 1 AND 1000000000),
 unit_price_minor INTEGER NOT NULL CHECK(unit_price_minor BETWEEN 0 AND 1000000000),
 line_minor INTEGER NOT NULL CHECK(line_minor=(quantity_milli*unit_price_minor+500)/1000),PRIMARY KEY(document_id,line_no)
);
CREATE TRIGGER IF NOT EXISTS inventory_pos_receipt_stock AFTER INSERT ON inventory_pos_lines
WHEN (SELECT kind FROM inventory_pos_documents WHERE id=NEW.document_id)='purchase'
BEGIN
 SELECT CASE WHEN NEW.serial IS NULL AND EXISTS(SELECT 1 FROM jos_inventory_serial_units WHERE inventory_item_id=NEW.item_id) THEN RAISE(ABORT,'serialized item requires serial') END;
 INSERT INTO jos_inventory_serial_units(inventory_item_id,serial_number,mac_address,status,branch_id)
 SELECT NEW.item_id,NEW.serial,NEW.mac,'in_stock',d.branch_id FROM inventory_pos_documents d WHERE id=NEW.document_id AND NEW.serial IS NOT NULL;
 INSERT INTO jos_inventory_branch_stock(branch_id,inventory_item_id,quantity)
 SELECT d.branch_id,NEW.item_id,NEW.quantity_milli/1000.0 FROM inventory_pos_documents d WHERE d.id=NEW.document_id
 ON CONFLICT(branch_id,inventory_item_id) DO UPDATE SET quantity=round(quantity+excluded.quantity,3),updated_at=CURRENT_TIMESTAMP;
END;
CREATE TRIGGER IF NOT EXISTS inventory_pos_sale_stock AFTER INSERT ON inventory_pos_lines
WHEN (SELECT kind FROM inventory_pos_documents WHERE id=NEW.document_id)='sale'
BEGIN
 SELECT CASE WHEN NEW.serial IS NULL AND EXISTS(SELECT 1 FROM jos_inventory_serial_units WHERE inventory_item_id=NEW.item_id) THEN RAISE(ABORT,'serialized item requires serial') END;
 UPDATE jos_inventory_serial_units SET status='sold' WHERE NEW.serial IS NOT NULL AND status='in_stock' AND inventory_item_id=NEW.item_id AND serial_number=NEW.serial AND (NEW.mac IS NULL OR mac_address=NEW.mac) AND branch_id=(SELECT branch_id FROM inventory_pos_documents WHERE id=NEW.document_id);
 SELECT CASE WHEN NEW.serial IS NOT NULL AND changes()<>1 THEN RAISE(ABORT,'serial unavailable') END;
 UPDATE jos_inventory_branch_stock SET quantity=round(quantity-NEW.quantity_milli/1000.0,3),updated_at=CURRENT_TIMESTAMP WHERE inventory_item_id=NEW.item_id AND branch_id=(SELECT branch_id FROM inventory_pos_documents WHERE id=NEW.document_id) AND round(quantity-reserved_quantity,3)>=NEW.quantity_milli/1000.0;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'insufficient available stock') END;
END;
CREATE TRIGGER IF NOT EXISTS inventory_pos_stock_ledger AFTER INSERT ON inventory_pos_lines
BEGIN
 SELECT CASE WHEN NEW.serial IS NOT NULL AND NEW.quantity_milli<>1000 THEN RAISE(ABORT,'one unit per serial') END;
 INSERT INTO jos_inventory_stock_ledger(inventory_item_id,movement_type,quantity_delta,unit_cost_minor,branch_id,reference_type,reference_id,idempotency_key,actor_id)
 SELECT NEW.item_id,d.kind,(CASE d.kind WHEN 'sale' THEN -1 ELSE 1 END)*NEW.quantity_milli/1000.0,
 CASE d.kind WHEN 'purchase' THEN NEW.unit_price_minor ELSE 0 END,d.branch_id,'pos',d.id,'pos:'||d.id||':'||NEW.line_no,d.actor_id FROM inventory_pos_documents d WHERE d.id=NEW.document_id;
END;
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES ('inventory.pos.manage','inventory','pos_manage','Record purchases and issue retail invoices within assigned inventory branches');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed) SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='inventory.pos.manage' WHERE r.role_key IN('admin','super_admin');
