CREATE TABLE IF NOT EXISTS tenant_referrals (
 tenant_id TEXT NOT NULL REFERENCES reseller_wallet_installation(tenant_id), referred_id INTEGER NOT NULL REFERENCES customers(id),
 sponsor_id INTEGER NOT NULL REFERENCES customers(id), reward_bps INTEGER NOT NULL CHECK(reward_bps BETWEEN 1 AND 10000),
 ceiling_minor INTEGER NOT NULL CHECK(ceiling_minor BETWEEN 1 AND 100000000),
 created_by INTEGER NOT NULL REFERENCES staff(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,referred_id), CHECK(sponsor_id<>referred_id)
);
CREATE TABLE IF NOT EXISTS referral_credits (
 tenant_id TEXT NOT NULL,referred_id INTEGER NOT NULL,sponsor_id INTEGER NOT NULL REFERENCES customers(id),
 payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id),credit_minor INTEGER NOT NULL CHECK(credit_minor>0),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(tenant_id,referred_id),
 FOREIGN KEY(tenant_id,referred_id) REFERENCES tenant_referrals(tenant_id,referred_id)
);
CREATE TRIGGER IF NOT EXISTS referral_credit_guard BEFORE INSERT ON referral_credits
WHEN NOT EXISTS(SELECT 1 FROM tenant_referrals r JOIN payments p ON p.customer_id=r.referred_id
 JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=r.referred_id JOIN payment_settlements s ON s.payment_id=p.id
 JOIN customers sponsor ON sponsor.id=r.sponsor_id AND sponsor.archived_at IS NULL
 WHERE r.tenant_id=NEW.tenant_id AND r.referred_id=NEW.referred_id AND r.sponsor_id=NEW.sponsor_id AND p.id=NEW.payment_id
 AND p.payment_status='completed' AND s.status='auto_settled' AND s.verified_at IS NOT NULL AND i.status='paid'
 AND r.created_at<=s.verified_at AND NEW.credit_minor=min(r.ceiling_minor,cast(round(p.amount*100) AS INTEGER)*r.reward_bps/10000))
BEGIN SELECT RAISE(ABORT,'invalid cashback evidence'); END;
CREATE TRIGGER IF NOT EXISTS referral_credit_no_update BEFORE UPDATE ON referral_credits BEGIN SELECT RAISE(ABORT,'immutable referral credit'); END;
CREATE TRIGGER IF NOT EXISTS referral_credit_no_delete BEFORE DELETE ON referral_credits BEGIN SELECT RAISE(ABORT,'immutable referral credit'); END;
