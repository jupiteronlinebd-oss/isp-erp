import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { runMonthEndCustomerInactivity } from "../app/lib/customer-month-end-inactivity.server.mjs";
import { readFileSync } from "node:fs";

class IsolatedD1 {
  constructor() { this.db = new DatabaseSync(":memory:"); }
  prepare(sql) {
    const connection = this.db;
    let values = [];
    return {
      _sql: sql,
      _values: values,
      bind(...params) { values = params; this._values = params; return this; },
      async all() { return { results: connection.prepare(sql).all(...values) }; },
    };
  }
  async batch(statements) {
    const results = [];
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const statement of statements) {
        const values = statement._values || [];
        const result = this.db.prepare(statement._sql).run(...values);
        results.push({ meta: { changes: result.changes } });
      }
      this.db.exec("COMMIT");
      return results;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

const migration=readFileSync(new URL("../migrations/0012_rbac_payment_approvals.sql",import.meta.url),"utf8");
assert.match(migration,/CREATE TABLE IF NOT EXISTS erp_audit_logs/);

function createDb() {
  const db = new IsolatedD1();
  db.db.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY,status TEXT NOT NULL,protocol_type TEXT,archived_at TEXT,is_vip INTEGER DEFAULT 0,updated_at TEXT);
    CREATE TABLE customer_connection_state(customer_id INTEGER PRIMARY KEY,connection_status TEXT,status_source TEXT,offline_since TEXT,last_checked_at TEXT);
    CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT);
    CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT);
    CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,amount REAL,payment_status TEXT);
  `);
  return db;
}

function seedCustomer(db, id, {status="active",protocol="pppoe",archived=null,vip=0,live="offline",source="mikrotik",offline="2026-10-01 00:00:00",checked="2026-11-30 18:04:00"}={}) {
  db.db.prepare("INSERT INTO customers VALUES(?,?,?,?,?,?)").run(id,status,protocol,archived,vip,"2026-10-01 00:00:00");
  db.db.prepare("INSERT INTO customer_connection_state VALUES(?,?,?,?,?)").run(id,live,source,offline,checked);
}

const db=createDb();
seedCustomer(db,1); // continuously offline before November; fresh after the boundary.
seedCustomer(db,2,{offline:"2026-11-01 00:00:00"}); // became offline during November.
seedCustomer(db,3,{checked:"2026-11-30 17:59:00"}); // no verified post-boundary observation.
seedCustomer(db,4,{checked:"2026-11-30 17:50:00"}); // stale at snapshot.
seedCustomer(db,5,{live:"unknown"});
seedCustomer(db,6,{source:"manual"});
seedCustomer(db,7,{vip:1});
seedCustomer(db,8,{archived:"2026-11-01 00:00:00"});
seedCustomer(db,9,{protocol:"ipoe"});
seedCustomer(db,10,{status:"inactive"});
seedCustomer(db,11,{source:"agent"}); // authenticated Agent is also accepted.
seedCustomer(db,12,{source:"radius"}); // trusted RADIUS observations are accepted.
db.db.exec("INSERT INTO invoices VALUES(1,1,550,'unpaid'); INSERT INTO payments VALUES(1,1,50,'completed')");

const result=await runMonthEndCustomerInactivity(db,new Date("2026-11-30T18:05:00.000Z")); // Dec 1 00:05 Dhaka.
assert.equal(result.mode,"verified_snapshot");
assert.equal(result.date_dhaka,"2026-12-01");
assert.equal(result.period,"2026-11");
assert.equal(result.inactivated,3);
assert.equal(db.db.prepare("SELECT status FROM customers WHERE id=1").get().status,"inactive");
assert.equal(db.db.prepare("SELECT status FROM customers WHERE id=2").get().status,"active");
assert.equal(db.db.prepare("SELECT status FROM customers WHERE id=3").get().status,"active");
assert.equal(db.db.prepare("SELECT status FROM customers WHERE id=4").get().status,"active");
assert.equal(db.db.prepare("SELECT status FROM customers WHERE id=11").get().status,"inactive");
assert.equal(db.db.prepare("SELECT status FROM customers WHERE id=12").get().status,"inactive");
assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM erp_audit_logs").get().n,3);
assert.deepEqual({ ...db.db.prepare("SELECT actor_staff_id,action,module,entity_type,entity_id,before_json,after_json FROM erp_audit_logs WHERE entity_id='1'").get() },{
  actor_staff_id:null,
  action:"customer.status.auto_inactive.month_end:2026-11",
  module:"customers",
  entity_type:"customer",
  entity_id:"1",
  before_json:'{"status":"active"}',
  after_json:'{"status":"inactive","reason":"Verified PPPoE offline continuously through the previous month; automatic month-end policy.","period":"2026-11","effective_at":"2026-11-30 18:05:00","connection_status":"offline","status_source":"mikrotik","offline_since":"2026-10-01 00:00:00","last_checked_at":"2026-11-30 18:04:00"}',
});
assert.deepEqual({ ...db.db.prepare("SELECT amount,status FROM invoices WHERE id=1").get() },{amount:550,status:"unpaid"});
assert.deepEqual({ ...db.db.prepare("SELECT amount,payment_status FROM payments WHERE id=1").get() },{amount:50,payment_status:"completed"});

// A repeated cron or a same-day manual reactivation must not reapply this month's policy.
db.db.prepare("UPDATE customers SET status='active' WHERE id=1").run();
const repeated=await runMonthEndCustomerInactivity(db,new Date("2026-11-30T18:05:00.000Z"));
assert.equal(repeated.inactivated,0);
assert.equal(db.db.prepare("SELECT status FROM customers WHERE id=1").get().status,"active");

const retry=await runMonthEndCustomerInactivity(db,new Date("2026-11-30T18:10:00.000Z")); // A later first-day cron retries safely.
assert.equal(retry.mode,"verified_snapshot");
assert.equal(retry.inactivated,0);
const wrongTime=await runMonthEndCustomerInactivity(db,new Date("2026-11-30T18:00:00.000Z"));
assert.equal(wrongTime.mode,"not_month_end");

// Atomic D1 batch: audit failure rolls back the lifecycle status update.
const atomic=createDb();
seedCustomer(atomic,1);
atomic.db.exec("CREATE TRIGGER fail_month_end_audit BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
await assert.rejects(runMonthEndCustomerInactivity(atomic,new Date("2026-11-30T18:05:00.000Z")),/audit unavailable/);
assert.equal(atomic.db.prepare("SELECT status FROM customers WHERE id=1").get().status,"active");

db.db.close();
atomic.db.close();
console.log("PASS: Dhaka month boundary, post-boundary freshness, continuous offline eligibility, VIP/source exclusions, idempotent audit and ledger preservation");
