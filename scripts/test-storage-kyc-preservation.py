#!/usr/bin/env python3
"""Read-only schema and source regression checks for non-destructive KYC/storage changes."""
from pathlib import Path
import sqlite3
ROOT=Path(__file__).resolve().parents[1]
def read(p): return (ROOT / p).read_text(encoding="utf-8")
migration=read("migrations/0122_customer_kyc_documents.sql")
history=read("migrations/0123_customer_document_history.sql")
retention=read("migrations/0124_kyc_document_retention_guards.sql")
archive_permission=read("migrations/0125_customer_kyc_archive_permission.sql")
assert "customers.kyc.delete" in archive_permission
assert "INSERT OR IGNORE INTO permissions" in archive_permission
assert "DROP " not in (migration+history+retention).upper()
assert "DELETE FROM" not in (migration+history+retention).upper()
db=sqlite3.connect(":memory:")
db.executescript("""PRAGMA foreign_keys=ON;
CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT NOT NULL);
CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT NOT NULL);
INSERT INTO customers(id,name) VALUES(1,'Original client');
INSERT INTO staff(id,name) VALUES(1,'Original staff');""")
before=db.execute("SELECT * FROM customers").fetchall()
db.executescript(migration)
db.executescript(history)
db.executescript(migration)
db.executescript(history)
db.executescript(retention)
db.executescript(retention)
db.execute("INSERT INTO customer_kyc_documents(customer_id,document_type,object_key,content_type,size_bytes,document_number_ciphertext,reviewed_by_staff_id) VALUES(1,'nid_smart','customers/kyc/example.webp','image/webp',99221,'v1.redacted',1)")
db.execute("INSERT INTO customer_document_history(customer_id,document_kind,object_key,replaced_by_staff_id) VALUES(1,'nid','customers/old-photo',1)")
assert db.execute("SELECT * FROM customers").fetchall()==before
assert db.execute("SELECT count(*) FROM customer_kyc_documents").fetchone()[0]==1
assert db.execute("SELECT count(*) FROM customer_document_history").fetchone()[0]==1
# Already saved photos and scanned KYC records are immutable and cannot be hard-deleted.
for statement in (
    "DELETE FROM customer_kyc_documents WHERE customer_id=1",
    "DELETE FROM customer_document_history WHERE customer_id=1",
    "UPDATE customer_kyc_documents SET object_key='customers/kyc/changed.webp' WHERE customer_id=1",
    "UPDATE customer_document_history SET object_key='customers/changed' WHERE customer_id=1"
):
    try:
        db.execute(statement)
        raise AssertionError("Retention guard allowed destructive operation: " + statement)
    except sqlite3.IntegrityError:
        pass
# Archiving must not erase images or history.
db.execute("UPDATE customer_kyc_documents SET is_archived=1 WHERE customer_id=1")
assert db.execute("SELECT count(*) FROM customer_kyc_documents WHERE is_archived=1").fetchone()[0]==1
assert db.execute("SELECT count(*) FROM customer_document_history").fetchone()[0]==1
worker=read("workers/app.ts")
assert "await runStorageGovernanceReadOnly(env.DB)" in worker
assert "runAutoCleanup(" not in worker
assert "runFiveYearRetentionCleanup(" not in worker
edit=read("app/routes/customers.$customerId.edit.tsx")
assert "customer_document_history" in edit
assert "bucket.delete(String(key))" not in edit
assert "bucket.delete(String(current" not in edit
new=read("app/routes/customers.new.tsx")
assert "CustomerKycOcr" in new
assert "102400" in new
assert "encryptNid" in new
component=read("app/components/CustomerKycOcr.tsx")
for type_ in ("nid_smart","nid_old","birth_certificate","passport","driving_license"):
    assert type_ in component
assert 'createWorker("eng+ben"' in component
assert "compressWebP" in component
# Camera capture and gallery/files must have independent click targets.
assert 'ref={cameraRef}' in component and 'capture="environment"' in component
assert 'ref={uploadRef}' in component
assert 'Upload from Gallery / Files' in component and 'Take Photo' in component
assert component.count('name="kyc_document_image"') == 1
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
# Existing-client KYC editing: explicit review before overwriting populated fields.
assert "allowUpdatingExisting" in component
assert "Apply Scanned Details to Existing Profile" in component
assert "applyScannedFields(fields,true)" in component
assert "applyScannedFields(extracted,false)" in component
assert "CustomerKycOcr onBusyChange={setKycBusy} allowUpdatingExisting" in edit
assert "SELECT id FROM customer_kyc_documents LIMIT 1" in edit
assert "INSERT INTO customer_kyc_documents" in edit
assert "newDocumentKeys.push(kycObjectKey)" in edit
assert "customer.kyc.document.added" in edit
assert 'hasPermission(editorSession,"customers.update")' in edit
assert "existing client" not in edit.lower() or "CustomerKycOcr" in edit
# Permission-gated archive/delete is soft-only; privileged users can restore.
assert '"archive-kyc-document"' in edit and '"restore-kyc-document"' in edit
assert 'hasPermission(session,"customers.kyc.delete")' in edit
assert "KYC Document History" in edit and "Archive / Delete" in edit and "Restore" in edit
assert 'action="/api/customer-kyc-documents"' in edit
assert 'DELETE FROM customer_kyc_documents' not in edit
assert 'env.CUSTOMER_DOCUMENTS.delete(' not in edit
archive=read("app/routes/api.customer-kyc-documents.ts")
assert 'hasPermission(actor,"customers.kyc.delete")' in archive
assert "UPDATE customer_kyc_documents SET is_archived=?" in archive
assert '"customer.kyc.document.archived"' in archive
assert '"customer.kyc.document.restored"' in archive
assert "isSameOrigin(request)" in archive
assert "stored_object_retained:true" in archive
assert "CUSTOMER_DOCUMENTS.delete(" not in archive
viewer=read("app/routes/api.customer-kyc-document.$documentId.ts")
assert 'getStaffSession(env,request)' in viewer
assert 'hasPermission(actor,"customers.nid.view")' in viewer
assert 'hasPermission(actor,"customers.kyc.delete")' in viewer
assert '"Cache-Control":"private, no-store"' in viewer
assert '"customer.kyc.document.view"' in viewer
assert "CUSTOMER_DOCUMENTS.get(doc.object_key)" in viewer
assert "CUSTOMER_DOCUMENTS.delete(" not in viewer
route_table=read("app/routes.ts")
assert 'route("api/customer-kyc-documents/:documentId", "routes/api.customer-kyc-document.$documentId.ts")' in route_table
assert 'route("api/customer-kyc-documents", "routes/api.customer-kyc-documents.ts")' in route_table
assert 'import("tesseract.js")' in component
copy=read("scripts/copy-ocr-assets.mjs")
assert "worker.min.js" in copy and "ben" in copy and "eng" in copy
assert "https://" not in copy
assert "DELETE FROM" not in read("app/lib/storage-governance.server.ts")
print("PASS: KYC additive migration, preserved old R2 document history, no automatic old-data deletion, local OCR assets.")
