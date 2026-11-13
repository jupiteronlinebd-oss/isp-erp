-- Add an explicit staff permission to archive or restore KYC images.
-- Super-admin and admin are also allowed in application logic. This permission
-- is not granted to staff automatically. All actions are recorded in audit logs.
-- Archived files remain in private R2 and their historical pointers are immutable.
INSERT OR IGNORE INTO permissions (permission_key,module,action,description)
VALUES ('customers.kyc.delete','customers','kyc_archive','Archive or restore KYC document photos (soft delete only); private R2 data is retained');
