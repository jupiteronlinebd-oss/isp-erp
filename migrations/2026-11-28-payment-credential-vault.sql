-- Additive credential step-up limiter; no payment, invoice or webhook writes.
CREATE TABLE IF NOT EXISTS payment_credential_step_up_limits (
 tenant_id TEXT NOT NULL,
 staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
 window_start_ms INTEGER NOT NULL CHECK(window_start_ms>=0),
 attempts INTEGER NOT NULL CHECK(attempts BETWEEN 1 AND 5),
 PRIMARY KEY(tenant_id,staff_id)
);
