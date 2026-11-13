-- Additive, metadata-only retention guards: no existing record or R2 object is touched.
-- KYC uploads are append-only. Old R2 pointers must remain recoverable indefinitely.
-- Soft-archive flags may be changed by a separate authorized workflow, without file deletion.
CREATE TRIGGER IF NOT EXISTS trg_customer_kyc_documents_no_delete
BEFORE DELETE ON customer_kyc_documents
BEGIN
 SELECT RAISE(ABORT,'KYC document history is permanent; hard delete is disabled');
END;

CREATE TRIGGER IF NOT EXISTS trg_customer_kyc_documents_pointer_immutable
BEFORE UPDATE OF customer_id,object_key ON customer_kyc_documents
BEGIN
 SELECT RAISE(ABORT,'KYC document R2 pointer cannot be changed');
END;

CREATE TRIGGER IF NOT EXISTS trg_customer_document_history_no_delete
BEFORE DELETE ON customer_document_history
BEGIN
 SELECT RAISE(ABORT,'Customer document history is permanent; hard delete is disabled');
END;

CREATE TRIGGER IF NOT EXISTS trg_customer_document_history_pointer_immutable
BEFORE UPDATE OF customer_id,object_key ON customer_document_history
BEGIN
 SELECT RAISE(ABORT,'Customer document R2 pointer cannot be changed');
END;
