CREATE TABLE IF NOT EXISTS collector_profile_revisions (
  issuer TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  published INTEGER NOT NULL CHECK (published IN (0, 1)),
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  actor_staff_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (issuer, profile_id, revision)
);
CREATE INDEX IF NOT EXISTS collector_profiles_published ON collector_profile_revisions(issuer, published, profile_id, revision);
