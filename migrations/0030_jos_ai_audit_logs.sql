-- Additive, append-only audit trail for Jos AI.
-- Stores user prompts, AI responses, proposed/approved actions and execution outcomes.
-- Access to records is restricted at the API layer to the Super Admin role.
CREATE TABLE IF NOT EXISTS jos_ai_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  interaction_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'prompt_received','response_generated','task_proposed','task_approved',
    'task_rejected','tool_started','tool_completed','tool_failed','conversation_closed'
  )),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('super_admin','staff','client','system')),
  actor_id TEXT,
  actor_role TEXT,
  actor_label TEXT,
  session_id TEXT,
  prompt_text TEXT,
  response_text TEXT,
  task_name TEXT,
  tool_name TEXT,
  permission_scope_json TEXT,
  input_json TEXT,
  output_json TEXT,
  status TEXT NOT NULL DEFAULT 'recorded',
  error_text TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_jos_ai_audit_created
  ON jos_ai_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jos_ai_audit_interaction
  ON jos_ai_audit_logs(interaction_id, created_at);
CREATE INDEX IF NOT EXISTS idx_jos_ai_audit_actor
  ON jos_ai_audit_logs(actor_type, actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jos_ai_audit_event
  ON jos_ai_audit_logs(event_type, created_at DESC);
