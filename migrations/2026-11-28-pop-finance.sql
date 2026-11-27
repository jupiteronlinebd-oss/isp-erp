-- Additive POP finance. Existing POPs are unmanaged until an admin opts in.
ALTER TABLE pops ADD COLUMN parent_pop_id INTEGER REFERENCES pops(id);
ALTER TABLE pops ADD COLUMN wallet_mode TEXT NOT NULL DEFAULT 'unmanaged' CHECK(wallet_mode IN ('unmanaged','prepaid','postpaid'));
ALTER TABLE pops ADD COLUMN credit_limit_minor INTEGER NOT NULL DEFAULT 0 CHECK(credit_limit_minor>=0);
ALTER TABLE pops ADD COLUMN reserve_floor_minor INTEGER NOT NULL DEFAULT 0 CHECK(reserve_floor_minor>=0);
ALTER TABLE pop_tariffs ADD COLUMN package_id INTEGER REFERENCES packages(id);
ALTER TABLE pop_tariffs ADD COLUMN admin_buy_minor INTEGER CHECK(admin_buy_minor>=0);
ALTER TABLE pop_tariffs ADD COLUMN pop_rate_minor INTEGER CHECK(pop_rate_minor>=admin_buy_minor);
ALTER TABLE pop_tariffs ADD COLUMN customer_mrp_minor INTEGER CHECK(customer_mrp_minor>=pop_rate_minor);
ALTER TABLE pop_funding ADD COLUMN wallet_approved INTEGER NOT NULL DEFAULT 0 CHECK(wallet_approved IN (0,1));
CREATE INDEX IF NOT EXISTS idx_pop_tariffs_packages ON pop_tariffs(pop_id,package_id,status,effective_from);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pop_funding_wallet_reference ON pop_funding(pop_id,reference) WHERE wallet_approved=1;

CREATE TRIGGER IF NOT EXISTS trg_pop_parent_scope
BEFORE UPDATE OF parent_pop_id,branch_id ON pops
WHEN (NEW.parent_pop_id IS NOT NULL AND
      (NEW.parent_pop_id=NEW.id OR NOT EXISTS(SELECT 1 FROM pops p WHERE p.id=NEW.parent_pop_id
       AND p.branch_id=NEW.branch_id AND p.parent_pop_id IS NULL AND p.status='active')
       OR EXISTS(SELECT 1 FROM pops c WHERE c.parent_pop_id=NEW.id)))
 OR (OLD.branch_id IS NOT NEW.branch_id AND EXISTS(SELECT 1 FROM pops c WHERE c.parent_pop_id=NEW.id))
BEGIN SELECT RAISE(ABORT,'Master POP must be in the same branch and cannot be a Sub-POP'); END;

CREATE TABLE IF NOT EXISTS pop_settlement_rules (
  id INTEGER PRIMARY KEY CHECK(id=1),
  mode TEXT NOT NULL CHECK(mode IN ('disabled','instant','scheduled','manual')),
  cadence TEXT NOT NULL CHECK(cadence IN ('daily','weekly','monthly')),
  hold_bps INTEGER NOT NULL CHECK(hold_bps BETWEEN 0 AND 10000),
  enabled_at TEXT,
  updated_by INTEGER REFERENCES staff(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO pop_settlement_rules(id,mode,cadence,hold_bps) VALUES(1,'disabled','daily',0);

-- Allocation subledger; not cash movement or a second provider payment.
CREATE TABLE IF NOT EXISTS pop_payment_allocations (
  payment_settlement_id INTEGER PRIMARY KEY REFERENCES payment_settlements(id),
  pop_id INTEGER NOT NULL REFERENCES pops(id),
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  tariff_id INTEGER NOT NULL REFERENCES pop_tariffs(id),
  gross_minor INTEGER NOT NULL CHECK(gross_minor>0),
  admin_buy_minor INTEGER NOT NULL CHECK(admin_buy_minor>=0),
  company_minor INTEGER NOT NULL CHECK(company_minor>=admin_buy_minor),
  commission_minor INTEGER NOT NULL CHECK(commission_minor>=0),
  hold_minor INTEGER NOT NULL CHECK(hold_minor BETWEEN 0 AND commission_minor),
  -- mode, hold and tariff are frozen when first posted
  mode TEXT NOT NULL CHECK(mode IN ('instant','scheduled','manual')),
  cadence TEXT NOT NULL CHECK(cadence IN ('daily','weekly','monthly')),
  status TEXT NOT NULL CHECK(status IN ('pending','settled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  settled_at TEXT,
  settled_by INTEGER REFERENCES staff(id),
  released_at TEXT,
  released_by INTEGER REFERENCES staff(id),
  CHECK(gross_minor=company_minor+commission_minor)
);
CREATE INDEX IF NOT EXISTS idx_pop_allocations_ready ON pop_payment_allocations(status,mode,created_at);
CREATE INDEX IF NOT EXISTS idx_pop_allocations_owner ON pop_payment_allocations(pop_id,created_at);

CREATE TABLE IF NOT EXISTS pop_tariff_adjustments (
  id INTEGER PRIMARY KEY,
  pop_id INTEGER NOT NULL REFERENCES pops(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  from_tariff_id INTEGER NOT NULL REFERENCES pop_tariffs(id),
  to_tariff_id INTEGER NOT NULL REFERENCES pop_tariffs(id),
  effective_date TEXT NOT NULL,
  remaining_days INTEGER NOT NULL CHECK(remaining_days>0),
  period_days INTEGER NOT NULL CHECK(period_days>=remaining_days),
  admin_delta_minor INTEGER NOT NULL,
  company_delta_minor INTEGER NOT NULL,
  customer_delta_minor INTEGER NOT NULL,
  commission_delta_minor INTEGER NOT NULL CHECK(commission_delta_minor=customer_delta_minor-company_delta_minor),
  created_by INTEGER NOT NULL REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pop_tariff_adjustments_owner ON pop_tariff_adjustments(pop_id,id);

-- A service reservation consumes working credit temporarily, not company cash.
-- The immutable record remains after its service period naturally expires.
CREATE TABLE IF NOT EXISTS pop_service_reservations (
  id INTEGER PRIMARY KEY,
  pop_id INTEGER NOT NULL REFERENCES pops(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  tariff_id INTEGER NOT NULL REFERENCES pop_tariffs(id),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  reserved_minor INTEGER NOT NULL CHECK(reserved_minor>=0),
  CHECK(period_end>period_start),
  UNIQUE(pop_id,customer_id,period_start,period_end)
);
CREATE INDEX IF NOT EXISTS idx_pop_service_reservations_active ON pop_service_reservations(pop_id,period_end);

CREATE VIEW IF NOT EXISTS pop_wallet_balances AS
SELECT p.id pop_id,p.branch_id,p.wallet_mode,
  COALESCE(f.available_minor,0)+COALESCE(a.available_minor,0)-COALESCE(t.debit_minor,0)
    -p.reserve_floor_minor-COALESCE(h.service_minor,0)+CASE WHEN p.wallet_mode='postpaid' THEN p.credit_limit_minor ELSE 0 END AS available_minor,
  p.reserve_floor_minor+COALESCE(a.held_minor,0)+COALESCE(h.service_minor,0) AS held_minor,
  COALESCE(h.service_minor,0) AS service_held_minor
FROM pops p
LEFT JOIN (SELECT pop_id,SUM(CASE entry_type WHEN 'funding' THEN 1 ELSE -1 END * CAST(ROUND(amount*100) AS INTEGER)) available_minor
           FROM pop_funding WHERE wallet_approved=1 GROUP BY pop_id) f ON f.pop_id=p.id
LEFT JOIN (SELECT pop_id,SUM(commission_minor-CASE WHEN released_at IS NULL THEN hold_minor ELSE 0 END) available_minor,
           SUM(CASE WHEN released_at IS NULL THEN hold_minor ELSE 0 END) held_minor
           FROM pop_payment_allocations a1 WHERE a1.status='settled'
            AND EXISTS(SELECT 1 FROM payment_settlements s JOIN payments py ON py.id=s.payment_id
             WHERE s.id=a1.payment_settlement_id AND s.status IN ('auto_settled','manual_settled')
              AND py.payment_status='completed' AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries l
               WHERE l.reference_type='payment' AND l.reference_id=CAST(py.id AS TEXT) AND l.direction='out'))
             GROUP BY pop_id) a ON a.pop_id=p.id
LEFT JOIN (SELECT pop_id,SUM(company_delta_minor) debit_minor FROM pop_tariff_adjustments GROUP BY pop_id) t ON t.pop_id=p.id
LEFT JOIN (SELECT pop_id,SUM(reserved_minor) service_minor FROM pop_service_reservations
           WHERE period_end>date('now') GROUP BY pop_id) h ON h.pop_id=p.id;

CREATE TRIGGER IF NOT EXISTS trg_pop_service_reservation_budget
BEFORE INSERT ON pop_service_reservations
WHEN NEW.reserved_minor<0 OR NOT EXISTS(SELECT 1 FROM pop_wallet_balances w
 WHERE w.pop_id=NEW.pop_id AND w.wallet_mode<>'unmanaged' AND w.available_minor>0 AND w.available_minor>=NEW.reserved_minor)
BEGIN SELECT RAISE(ABORT,'POP wallet has insufficient available balance or no effective tariff'); END;

-- Device-only fallback matches the existing unambiguous POP mapping; never
-- select arbitrarily among conflicting network devices.
CREATE VIEW IF NOT EXISTS pop_managed_service_basis AS
SELECT c.id customer_id,c.expire_date,p.id pop_id,pkg.id package_id,
 CASE WHEN pkg.duration_days>0 THEN pkg.duration_days ELSE NULL END package_days
FROM customers c
JOIN packages pkg ON pkg.id=c.package_id
JOIN erp_mikrotik_routers r ON r.id=COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(pkg.mikrotik_router_id,0),
 (SELECT MIN(d.router_id) FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status<>'retired')) AND r.is_active=1
JOIN pops p ON p.id=r.pop_id AND p.branch_id=r.branch_id AND p.wallet_mode<>'unmanaged'
WHERE c.archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM customer_network_devices conflict WHERE conflict.customer_id=c.id
 AND conflict.status<>'retired' AND conflict.router_id IS NOT NULL AND conflict.router_id<>r.id);

-- Managed customer writes and their holds commit together. Missing or
-- ambiguous new tariffs fail closed and roll back the originating write.
CREATE TRIGGER IF NOT EXISTS trg_pop_wallet_customer_create
AFTER INSERT ON customers
BEGIN
 INSERT INTO pop_service_reservations(pop_id,customer_id,tariff_id,period_start,period_end,reserved_minor)
 SELECT b.pop_id,b.customer_id,COALESCE(t.id,0),b.start_day,b.end_day,
  COALESCE((t.pop_rate_minor*CAST(julianday(b.end_day)-julianday(b.start_day) AS INTEGER)+b.package_days-1)/b.package_days,-1)
 FROM (SELECT x.*,date('now') start_day,
   CASE WHEN date(x.expire_date)>date('now') THEN date(x.expire_date)
    ELSE date('now',printf('+%d days',x.package_days)) END end_day
  FROM pop_managed_service_basis x WHERE x.customer_id=NEW.id) b
 LEFT JOIN pop_tariffs t ON t.id=(SELECT CASE WHEN COUNT(*)=1 THEN MIN(f.id) END FROM pop_tariffs f WHERE f.pop_id=b.pop_id
  AND f.package_id=b.package_id AND f.status='active' AND f.admin_buy_minor IS NOT NULL AND f.pop_rate_minor>=f.admin_buy_minor
  AND f.customer_mrp_minor>0 AND COALESCE(f.effective_from,'0000-01-01')<=b.start_day AND COALESCE(f.effective_to,'9999-12-31')>=b.start_day);
END;

CREATE TRIGGER IF NOT EXISTS trg_pop_wallet_customer_renew
AFTER UPDATE OF expire_date,status ON customers
WHEN COALESCE(NEW.expire_date,'')>COALESCE(OLD.expire_date,'') OR (NEW.status='active' AND OLD.status IS NOT 'active')
BEGIN
 INSERT INTO pop_service_reservations(pop_id,customer_id,tariff_id,period_start,period_end,reserved_minor)
 SELECT b.pop_id,b.customer_id,COALESCE(t.id,0),b.start_day,b.end_day,
  COALESCE((t.pop_rate_minor*CAST(julianday(b.end_day)-julianday(b.start_day) AS INTEGER)+b.package_days-1)/b.package_days,-1)
 FROM (SELECT x.*,
   max(date('now'),COALESCE((SELECT max(h.period_end) FROM pop_service_reservations h
    WHERE h.pop_id=x.pop_id AND h.customer_id=NEW.id),date('now')),
    CASE WHEN date(NEW.expire_date)>date(OLD.expire_date) AND date(OLD.expire_date)>date('now')
     THEN date(OLD.expire_date) ELSE date('now') END) start_day,
   CASE WHEN date(NEW.expire_date)>date('now') THEN date(NEW.expire_date)
    ELSE date('now',printf('+%d days',x.package_days)) END end_day
  FROM pop_managed_service_basis x WHERE x.customer_id=NEW.id) b
 LEFT JOIN pop_tariffs t ON t.id=(SELECT CASE WHEN COUNT(*)=1 THEN MIN(f.id) END FROM pop_tariffs f WHERE f.pop_id=b.pop_id
  AND f.package_id=b.package_id AND f.status='active' AND f.admin_buy_minor IS NOT NULL AND f.pop_rate_minor>=f.admin_buy_minor
  AND f.customer_mrp_minor>0 AND COALESCE(f.effective_from,'0000-01-01')<=b.start_day AND COALESCE(f.effective_to,'9999-12-31')>=b.start_day)
 WHERE b.end_day>b.start_day OR b.package_days IS NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_pop_tariff_adjustment_credit
BEFORE INSERT ON pop_tariff_adjustments
WHEN NEW.company_delta_minor>0 AND EXISTS(SELECT 1 FROM pop_wallet_balances w WHERE w.pop_id=NEW.pop_id
  AND w.wallet_mode<>'unmanaged' AND w.available_minor<NEW.company_delta_minor)
BEGIN SELECT RAISE(ABORT,'POP wallet has insufficient available balance'); END;
