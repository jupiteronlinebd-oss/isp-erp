-- Secure mobile attendance selfie evidence. Existing device/mobile events remain unchanged.
-- Images are private R2 objects under hrm/selfies/, never public URLs.
ALTER TABLE hrm_attendance_events ADD COLUMN selfie_r2_key TEXT;
ALTER TABLE hrm_attendance_events ADD COLUMN selfie_sha256 TEXT;
ALTER TABLE hrm_attendance_events ADD COLUMN selfie_captured_at TEXT;
CREATE INDEX IF NOT EXISTS idx_hrm_events_selfie ON hrm_attendance_events(staff_id,occurred_at) WHERE selfie_r2_key IS NOT NULL;
