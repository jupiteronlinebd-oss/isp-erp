#!/usr/bin/env python3
"""Read-only schema and source regression checks for non-destructive KYC/storage changes."""
import re
from pathlib import Path
import sqlite3
ROOT=Path(__file__).resolve().parents[1]
def read(p): return (ROOT / p).read_text(encoding="utf-8")
migration=read("migrations/0122_customer_kyc_documents.sql")
history=read("migrations/0123_customer_document_history.sql")
kyc_edit_migration=read("migrations/0138_customer_kyc_edit_support.sql")
kyc_extended_migration=read("migrations/0139_customer_kyc_extended_documents.sql")
assert "DROP " not in (migration+history).upper()
assert "DELETE FROM" not in (migration+history+kyc_edit_migration).upper()
assert "DROP " not in kyc_edit_migration.upper()
assert "CREATE TABLE IF NOT EXISTS customer_kyc_documents" in kyc_edit_migration
assert "CREATE TABLE IF NOT EXISTS customer_document_history" in kyc_edit_migration
assert "DROP " not in kyc_extended_migration.upper()
assert "DELETE FROM" not in kyc_extended_migration.upper()
assert "CREATE TABLE IF NOT EXISTS customer_kyc_extended_documents" in kyc_extended_migration
db=sqlite3.connect(":memory:")
db.executescript("""PRAGMA foreign_keys=ON;
CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT NOT NULL);
CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT NOT NULL);
INSERT INTO customers(id,name) VALUES(1,'Original client');
INSERT INTO staff(id,name) VALUES(1,'Original staff');""")
before=db.execute("SELECT * FROM customers").fetchall()
db.executescript(migration)
db.executescript(history)
db.executescript(kyc_edit_migration)
db.executescript(kyc_extended_migration)
db.executescript(migration)
db.executescript(history)
db.executescript(kyc_edit_migration)
db.executescript(kyc_extended_migration)
for index,kind in enumerate(("student_id","trade_license","tin_certificate"),start=1):
    db.execute("INSERT INTO customer_kyc_extended_documents(customer_id,document_type,object_key,content_type,size_bytes,document_number_ciphertext,reviewed_by_staff_id) VALUES(1,?,?, 'image/webp',88000,'v1.encrypted',1)",(kind,"customers/kyc/extended-%s.webp" % index))
db.executescript(kyc_extended_migration)
db.execute("INSERT INTO customer_kyc_documents(customer_id,document_type,object_key,content_type,size_bytes,document_number_ciphertext,reviewed_by_staff_id) VALUES(1,'nid_smart','customers/kyc/example.webp','image/webp',99221,'v1.redacted',1)")
db.execute("INSERT INTO customer_document_history(customer_id,document_kind,object_key,replaced_by_staff_id) VALUES(1,'nid','customers/old-photo',1)")
assert db.execute("SELECT * FROM customers").fetchall()==before
assert db.execute("SELECT count(*) FROM customer_kyc_documents").fetchone()[0]==1
assert db.execute("SELECT count(*) FROM customer_kyc_extended_documents").fetchone()[0]==3
assert db.execute("SELECT count(*) FROM customer_document_history").fetchone()[0]==1
worker=read("workers/app.ts")
assert "await runStorageGovernanceReadOnly(env.DB)" in worker
assert "runAutoCleanup(" not in worker
assert "runFiveYearRetentionCleanup(" not in worker
edit=read("app/routes/customers.$customerId.edit.tsx")
assert "customer_document_history" in edit
assert "CustomerKycOcr" in edit
assert "if (!isSameOrigin(request))" in edit
assert "INSERT INTO customer_kyc_documents" in edit
assert "newKycObjectKey" in edit
assert "customer_kyc_extended_documents" in edit
assert "bucket.delete(String(key))" not in edit
viewer=read("app/routes/api.customer-kyc-document.$documentId.ts")
extra_viewer=read("app/routes/api.customer-kyc-extra-document.$documentId.ts")
assert 'servePrivateKycScan(env,request,params.documentId,"standard")' in viewer
assert 'servePrivateKycScan(env,request,params.documentId,"extended")' in extra_viewer
documents=read("app/lib/customer-documents.server.ts")
scan_viewer=documents.split("export async function servePrivateKycScan",1)[1].split("export async function getLatestNidBackDocument",1)[0]
assert "customers.view" in scan_viewer and "customers.nid.view" in scan_viewer
assert "STAFF_CUSTOMER_SCOPE_SQL" in scan_viewer and "d.is_archived=0" in scan_viewer
assert "customer_kyc_extended_documents" in documents
assert "Cache-Control" in scan_viewer and "private, no-store" in scan_viewer
assert scan_viewer.index("customer.kyc.document.view") < scan_viewer.index("CUSTOMER_DOCUMENTS.get")
assert "if(!audit.success)" in scan_viewer
assert ".delete(" not in viewer + extra_viewer + scan_viewer
routes=read("app/routes.ts")
assert "api/customer-kyc-extra-documents/:documentId" in routes
workflow=read(".github/workflows/deploy.yml")
# The legacy Windows deploy now requires an explicit manual D1 approval and an
# exact migration scope. Old commit-message tags must never authorize D1 writes.
assert "migration_scope:" in workflow and "default: none" in workflow
for step_name, scope, sql_file in (
    ("Apply isolated customer KYC schema", "customer-kyc", "0138_customer_kyc_edit_support.sql"),
    ("Apply isolated extended KYC documents", "customer-kyc-extra", "0139_customer_kyc_extended_documents.sql"),
):
    expected = (
        f"      - name: {step_name}\\n"
        "        if: github.event_name == 'workflow_dispatch' "
        f"&& inputs.apply_db_migrations == true && inputs.migration_scope == '{scope}'\\n"
        f"        run: npx wrangler d1 execute isp-erp-db --remote --file=./migrations/{sql_file}"
    )
    assert expected.replace("\\n", "\n") in workflow, f"Missing manual-only D1 guard: {step_name}"
assert "[customer-kyc-only]" not in workflow
assert "[customer-kyc-extra-only]" not in workflow
assert "bucket.delete(String(key))" not in edit
new=read("app/routes/customers.new.tsx")
assert "CustomerKycOcr" in new
assert "customer_kyc_extended_documents" in new
assert all(type_ in new for type_ in ("student_id","trade_license","tin_certificate"))
assert "102400" in new
assert "encryptNid" in new
parser_source=read("app/lib/kyc-ocr.client.ts")
assert "student id(?: no" in parser_source and "trade licen" in parser_source and "taxpayer identification" in parser_source and "ই[- ]?টিআইএন" in parser_source
component=read("app/components/CustomerKycOcr.tsx")
for type_ in ("nid_smart","nid_old","birth_certificate","passport","driving_license","student_id","trade_license","tin_certificate"):
    assert type_ in component
assert 'createWorker("eng+ben"' in component
assert "compressWebP" in component
# Camera capture and gallery/files must have independent click targets.
assert 'ref={cameraRef}' in component and 'capture="environment"' in component
assert 'ref={uploadRef}' in component
assert 'Upload from Gallery / Files' in component and 'Take Photo' in component
assert len(re.findall(r'<input\b[^>]*\bname="kyc_document_image"', component)) == 1
# Both pickers feed the same OCR/compression pipeline and one named form upload.
assert 'onChange={e=>void changeFile(e)}' in component
assert 'ref.current.files=transfer.files' in component
# Document NID/Passport/Birth Certificate/License generic address belongs in permanent_address.
parser=read("app/lib/kyc-ocr.client.ts")
assert "permanent_address?:string" in parser
assert "if(permanentAddress)out.permanent_address=permanentAddress;" in parser
assert "if(presentAddress)out.present_address=presentAddress;" in parser
assert '(?:address|ঠিকানা)' in parser
assert 'name="permanent_address"' in new
assert 'name="present_address"' in new
assert 'import("tesseract.js")' in component
copy=read("scripts/copy-ocr-assets.mjs")
assert "worker.min.js" in copy and "ben" in copy and "eng" in copy
assert "https://" not in copy
assert "DELETE FROM" not in read("app/lib/storage-governance.server.ts")
print("PASS: KYC additive migration, preserved old R2 document history, no automatic old-data deletion, local OCR assets.")

# Contact cards need a separate additive table because existing identity types
# have fixed CHECK lists. A card cannot be accepted as NID or profile photo.
contact_schema=read("migrations/2026-11-27_customer_contact_cards.sql")
contact_db=sqlite3.connect(":memory:")
contact_db.executescript("""
PRAGMA foreign_keys=ON;
CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE staff(id INTEGER PRIMARY KEY);
CREATE TABLE extra(id INTEGER PRIMARY KEY, flag TEXT);
INSERT INTO staff VALUES(1);
""")
contact_db.executescript(contact_schema)
contact_db.executescript(contact_schema)
contact_db.execute("INSERT INTO customers VALUES(17,'Example')")
contact_db.execute("""INSERT INTO customer_contact_cards
 (customer_id,card_id,card_type,object_key,company_name,job_title,uploaded_by_staff_id)
 SELECT COALESCE(?,last_insert_rowid()),?,?,?,?,?,? WHERE changes()=1""",
 (None,"synthetic-card","visiting","customers/contact-cards/synthetic.webp","Sample Ltd","Engineer",1))
assert contact_db.execute("SELECT last_insert_rowid()").fetchone()==(17,)
assert contact_db.execute("SELECT customer_id,company_name,job_title FROM customer_contact_cards").fetchone()==(17,"Sample Ltd","Engineer")
try:
    contact_db.execute("UPDATE customer_contact_cards SET card_type='nid_old'")
    assert False,"ID type must not be accepted in contact-card storage"
except sqlite3.IntegrityError:
    pass
contact_route=read("app/routes/api.customer-documents.$customerId.$kind.ts")
assert "CONTACT_CARD_ID.test(cardId)" in contact_route
assert ".get(objectKey)" in contact_route and "customer.contact_card.view" in contact_route
assert contact_route.index("STAFF_CUSTOMER_SCOPE_SQL));") < contact_route.index("getSavedContactCard(env.DB,customerId,cardId)")
assert contact_route.index("customer.contact_card.view") < contact_route.index(".get(objectKey)")
assert "readContactCardUpload" in new and "readContactCardUpload" in edit
assert "CustomerContactCard" in new and "CustomerContactCard" in edit
assert "Use reviewed details in empty fields" in component
