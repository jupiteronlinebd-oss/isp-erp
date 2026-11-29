-- Additive custom role lifecycle status; existing role grants and assignments are preserved.
ALTER TABLE roles ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1));
