-- Apply atomically before deploying the Worker using this view. Older Workers
-- continue to be subject to the existing receiver rule without an exception.
CREATE TABLE daily_collection_review_context (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  reviewer_id INTEGER NOT NULL CHECK(typeof(reviewer_id) = 'integer' AND reviewer_id > 0),
  payment_ids TEXT NOT NULL
);

CREATE VIEW daily_collection_approve_pending AS
  SELECT CAST(NULL AS INTEGER) AS reviewer_id, CAST(NULL AS TEXT) AS payment_ids WHERE 0;

-- This performs the guarded transition as one statement inside the Worker D1
-- batch. The context cannot survive normal completion or a statement rollback.
CREATE TRIGGER daily_collection_approve_pending_insert
INSTEAD OF INSERT ON daily_collection_approve_pending
BEGIN
  SELECT CASE WHEN json_type(NEW.payment_ids) IS NOT 'array'
    OR json_array_length(NEW.payment_ids) NOT BETWEEN 1 AND 100
    OR EXISTS(SELECT 1 FROM json_each(NEW.payment_ids) WHERE type <> 'integer' OR value <= 0)
    OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.payment_ids)) <> json_array_length(NEW.payment_ids)
    THEN RAISE(ABORT, 'Invalid Daily Collection payment selection') END;

  INSERT INTO daily_collection_review_context(singleton,reviewer_id,payment_ids)
    VALUES(1,NEW.reviewer_id,NEW.payment_ids);
  UPDATE payments
    SET payment_status='completed', approved_by=NEW.reviewer_id, approved_at=datetime('now')
    WHERE id IN (SELECT value FROM json_each(NEW.payment_ids))
      AND payment_status='pending' AND approved_by IS NULL AND approved_at IS NULL;
  SELECT CASE WHEN changes() <> json_array_length(NEW.payment_ids)
    THEN RAISE(ABORT, 'Daily Collection payment selection is no longer pending') END;
  DELETE FROM daily_collection_review_context WHERE singleton=1;
END;

DROP TRIGGER trg_payment_no_self_approval;

CREATE TRIGGER trg_payment_no_self_approval
BEFORE UPDATE OF payment_status, approved_by ON payments
WHEN NEW.payment_status IN ('completed','rejected')
 AND NEW.approved_by IS NOT NULL
 AND NEW.approved_by = NEW.received_by
 AND NOT EXISTS (
   SELECT 1 FROM daily_collection_review_context ctx, json_each(ctx.payment_ids) selected
   WHERE ctx.singleton=1 AND ctx.reviewer_id=NEW.approved_by AND selected.value=OLD.id
     AND OLD.payment_status='pending' AND NEW.payment_status='completed'
     AND OLD.approved_by IS NULL AND OLD.approved_at IS NULL
     AND OLD.entry_by=NEW.approved_by AND OLD.received_by=NEW.approved_by
     AND NEW.entry_by=OLD.entry_by AND NEW.received_by=OLD.received_by AND NEW.id=OLD.id
 )
BEGIN
 SELECT RAISE(ABORT, 'Payment receiver cannot approve or reject their own payment');
END;
