#!/usr/bin/env node
// Actual Mode A route -> merchant vault/policy/verifier -> canonical settlement.
// Only the D1 transport is adapted to isolated SQLite. No provider or live DB calls.
import assert from "node:assert/strict";
import {existsSync, readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";
import ts from "typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const modules = new Map();
function load(filename) {
  const path = resolve(root, filename);
  if (modules.has(path)) return modules.get(path).exports;
  const module = {exports: {}};
  modules.set(path, module);
  if (path.endsWith(".json")) {
    module.exports = JSON.parse(readFileSync(path, "utf8"));
  } else {
    const code = ts.transpileModule(readFileSync(path, "utf8"), {
      compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true},
    }).outputText;
    Function("exports", "require", "module", code)(module.exports, specifier => {
      assert.ok(specifier.startsWith("."), "Fixture must load actual local application modules: " + specifier);
      const dependency = resolve(dirname(path), specifier);
      const target = [dependency, dependency + ".ts", dependency + ".tsx"].find(candidate => existsSync(candidate));
      assert.ok(target, "Local dependency exists: " + dependency);
      return load(target);
    }, module);
  }
  return module.exports;
}

const {action} = load("app/routes/api.paybill-payment.ts");
const {encryptMerchant} = load("app/lib/payment-merchant-vault.server.ts");
const syntheticOrigin = "https://paybill.example.test";
const syntheticKey = "ab".repeat(32);
const oldCode = "00007190";
const sender = "01700000001";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const limits = {statementBytes: 0, bindings: 0};

async function fixture(gateway, {merchantMode = "callback"} = {}) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE packages(id INTEGER PRIMARY KEY,duration_days INTEGER,mikrotik_router_id INTEGER);
    INSERT INTO packages VALUES(1,30,1);
    CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT,username TEXT,phone TEXT,package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT,is_vip INTEGER,expire_date TEXT,updated_at TEXT);
    INSERT INTO customers VALUES(1,'CURRENT-1','fixture-client','01700000001',1,1,NULL,0,'2099-01-01',NULL);
    CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
    INSERT INTO erp_mikrotik_routers VALUES(1,1,NULL,1);
    CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,package_id INTEGER,amount REAL,status TEXT,paid_date TEXT,archived_at TEXT,paid_amount REAL NOT NULL DEFAULT 0,due_amount REAL NOT NULL DEFAULT 0);
    INSERT INTO invoices VALUES(1,1,1,525,'unpaid',NULL,NULL,0,525);
    CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER NOT NULL,customer_id INTEGER,amount REAL,advance_amount REAL DEFAULT 0,discount_amount REAL,payment_method TEXT,transaction_id TEXT UNIQUE,reference TEXT,payment_status TEXT,approved_at TEXT,payer_phone TEXT,entered_customer_code TEXT,applied_amount REAL);
    CREATE TABLE payment_reference_registry(normalized_reference TEXT PRIMARY KEY,source_type TEXT,source_id TEXT);
    CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id INTEGER NOT NULL UNIQUE,invoice_id INTEGER NOT NULL,customer_id INTEGER NOT NULL,branch_id INTEGER,pop_id INTEGER,gateway TEXT,settlement_mode TEXT,status TEXT,amount REAL,currency TEXT,transaction_id TEXT,verification_source TEXT,verified_at TEXT,approved_at TEXT,sender_number TEXT);
    CREATE TABLE unmatched_payments(id INTEGER PRIMARY KEY,receipt_number TEXT,entered_customer_code TEXT,amount REAL,payment_method TEXT,transaction_reference TEXT,payer_phone TEXT,notes TEXT,status TEXT,created_by INTEGER);
    CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider TEXT,branch_id INTEGER,pop_id INTEGER,environment TEXT,status TEXT,activation_at_ms INTEGER,expiry_at_ms INTEGER,account_name TEXT,encrypted_credentials TEXT,encryption_iv TEXT);
    CREATE TABLE payment_gateway_scopes(provider TEXT,branch_id INTEGER,portal TEXT,pop_id INTEGER,enabled INTEGER);
    CREATE TABLE payment_gateway_extended_scopes(merchant_account_id INTEGER,tenant_id TEXT,portal_type TEXT,pop_id INTEGER,reseller_id INTEGER,is_enabled INTEGER);
    CREATE TABLE payment_gateway_settlement_modes(gateway TEXT,settlement_mode TEXT);
    CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name TEXT,status TEXT);
    CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,account_id INTEGER,direction TEXT,amount REAL,currency TEXT,entry_type TEXT,reference_type TEXT,reference_id TEXT,description TEXT,created_by INTEGER);
    CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT NOT NULL,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
    CREATE TABLE customer_connection_control(customer_id INTEGER,version INTEGER,requested_pppoe_username TEXT,desired_state TEXT,sync_state TEXT,last_synced_state TEXT,requested_by_staff_id INTEGER);
    CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY);
    CREATE TABLE tariff_direct_pop_merchants(merchant_id INTEGER,pop_id INTEGER);
    CREATE TABLE tariff_merchant_owners(merchant_id INTEGER,owner TEXT);
    CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,status TEXT,archived_at TEXT);
    CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY,status TEXT);
    CREATE TABLE invoice_tariff_settlements(payment_id INTEGER,flow TEXT);
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
  `);
  // Reuse the repository's real order uniqueness/FK and legacy alias contracts.
  for (const migration of ["0140_payment_checkout_attempts.sql", "2026-11-28-paybill-legacy-client-codes.sql"])
    sql.exec(readFileSync(resolve(root, "migrations", migration), "utf8"));
  sql.prepare("INSERT INTO legacy_client_codes(client_code,customer_id) VALUES(?,1)").run(oldCode);
  const provider = gateway.toUpperCase() + "_PAYBILL";
  const accountName = "Synthetic " + provider;
  const secret = {
    apiKey: "fixture-api-key-" + gateway,
    authorizationToken: "fixture-exact-authorization-" + gateway,
    creditShortCode: "fixture-shortcode-" + gateway,
    ...(merchantMode ? {verificationMode: merchantMode} : {}),
  };
  const envelope = await encryptMerchant(secret, syntheticKey, [provider, 1, null, "live", accountName]);
  sql.prepare("INSERT INTO payment_merchant_accounts VALUES(1,?,1,NULL,'live','verified',0,NULL,?,?,?)")
    .run(provider, accountName, envelope.encrypted_credentials, envelope.encryption_iv);
  sql.prepare("INSERT INTO payment_gateway_scopes VALUES(?,1,'customer',NULL,1)").run(provider);
  sql.prepare("INSERT INTO payment_gateway_settlement_modes VALUES(?,'auto')").run(gateway);
  sql.prepare("INSERT INTO finance_accounts VALUES(1,?,'active')").run(gateway);

  const sqlErrors = [];
  function statement(query, bindings = []) {
    limits.statementBytes = Math.max(limits.statementBytes, Buffer.byteLength(query));
    limits.bindings = Math.max(limits.bindings, bindings.length);
    assert.ok(Buffer.byteLength(query) <= 100000, "D1 statement byte limit");
    assert.ok(bindings.length <= 100, "D1 parameter limit");
    const execute = method => {
      try { return sql.prepare(query)[method](...bindings); }
      catch (error) { sqlErrors.push({message: error.message, sql: query.slice(0, 240)}); throw error; }
    };
    return {
      bind: (...args) => statement(query, args),
      first: async () => execute("get") ?? null,
      all: async () => ({results: execute("all")}),
      run: async () => ({meta: execute("run")}),
    };
  }
  const db = {prepare: statement, batch: async statements => {
    sql.exec("BEGIN");
    try {
      const results = [];
      for (const prepared of statements) results.push(await prepared.run());
      sql.exec("COMMIT");
      return results;
    } catch (error) { sql.exec("ROLLBACK"); throw error; }
  }};
  const env = {
    DB: db, PAYMENT_POLICY_MODE: "owner_standalone", PAYMENT_CREDENTIAL_ENCRYPTION_KEY: syntheticKey,
    PAYBILL_PAYMENT_ORIGIN: syntheticOrigin, PAYBILL_PAYMENT_ENVIRONMENT: "live",
    PAYBILL_PAYMENT_AUTH_CONTRACT: "exact-header-v1", PAYBILL_PAYMENT_VERIFICATION_MODE: "callback",
  };
  const records = () => Object.fromEntries([
    "invoices", "customers", "payments", "payment_settlements", "payment_reference_registry",
    "finance_ledger_entries", "payment_checkout_attempts", "unmatched_payments", "erp_audit_logs", "mikrotik_agent_commands",
  ].map(table => [table, sql.prepare("SELECT * FROM " + table + " ORDER BY rowid").all().map(row => ({...row}))]));
  function payload(amount, transactionId) {
    return {
      dateTime: "2026-12-08T12:00:00+06:00", channel: "PayBill", debitMSISDN: sender,
      creditOrganizationName: accountName, creditShortCode: secret.creditShortCode,
      transaction_id: transactionId, transaction_status: "Completed", transactionType: "PayBill",
      amount, currency: "BDT", client_code: oldCode,
      ...(gateway === "nagad" ? {transaction_reference: transactionId, remarks: "Synthetic contract fixture"} : {}),
    };
  }
  async function callback(amount, transactionId, {headers = {}, environment = {}, body = {}} = {}) {
    const waits = [];
    const request = new Request(syntheticOrigin + "/api/" + gateway + "-billpayment", {
      method: "POST", headers: {"Content-Type": "application/json", Authorization: secret.authorizationToken, apiKey: secret.apiKey, ...headers},
      body: JSON.stringify({...payload(amount, transactionId), ...body}),
    });
    const response = await action({request, params: {}, context: {cloudflare: {
      env: {...env, ...environment}, ctx: {waitUntil: promise => waits.push(promise)},
    }}});
    await Promise.all(waits);
    assert.deepEqual(sqlErrors, [], "No hidden SQLite errors may masquerade as a provider rejection");
    return {status: response.status, body: await response.json()};
  }
  return {sql, env, records, callback, secret};
}

let providerCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { providerCalls++; throw Error("Provider networking forbidden in this local regression"); };
const findings = [];
try {
  for (const gateway of ["bkash", "nagad"]) {
    const f = await fixture(gateway);
    try {
      const firstTransaction = "FIXTURE-" + gateway.toUpperCase() + "-400";
      const finalTransaction = "FIXTURE-" + gateway.toUpperCase() + "-125";
      const empty = f.records();
      for (const [options, status] of [
        [{headers: {Authorization: "incorrect-fixture-authorization"}}, 401],
        [{headers: {Authorization: "Bearer " + f.secret.authorizationToken}}, 401],
        [{headers: {apiKey: "incorrect-fixture-api-key"}}, 401],
        [{headers: {"X-API-Key": "conflicting-fixture-api-key"}}, 401],
        [{body: {creditShortCode: "incorrect-fixture-shortcode"}}, 401],
        [{body: {amount: 400}}, 400],
        [{environment: {PAYBILL_PAYMENT_AUTH_CONTRACT: undefined}}, 503],
        [{environment: {PAYMENT_POLICY_MODE: undefined}}, 403],
      ]) {
        assert.equal((await f.callback("400.00", firstTransaction, options)).status, status, gateway + " authentication/configuration gate");
        assert.deepEqual(f.records(), empty, gateway + " rejected request must leave financial state untouched");
      }
      assert.deepEqual(await f.callback("400.00", firstTransaction), {
        status: 200, body: {Status: "Success", Status_Code: "200", Status_Msg: "Payment Received Successfully"},
      });
      const partial = f.records();
      assert.deepEqual({...partial.invoices[0], paid_date: null}, {
        id: 1, customer_id: 1, package_id: 1, amount: 525, status: "partial", paid_date: null,
        archived_at: null, paid_amount: 400, due_amount: 125,
      });
      assert.equal(partial.invoices[0].paid_date, null);
      assert.equal(partial.payments.length, 1);
      const payment = partial.payments[0];
      assert.equal(payment.amount, 400); assert.equal(payment.applied_amount, 400);
      assert.equal(payment.customer_id, 1); assert.equal(payment.invoice_id, 1);
      assert.equal(payment.payment_status, "completed"); assert.equal(payment.payment_method, gateway);
      assert.equal(payment.reference, firstTransaction); assert.match(payment.transaction_id, uuid);
      assert.notEqual(payment.transaction_id, firstTransaction);
      assert.equal(payment.payer_phone, sender); assert.equal(payment.entered_customer_code, oldCode);
      assert.deepEqual(partial.payment_reference_registry, [{normalized_reference: firstTransaction.toLowerCase(), source_type: "payment", source_id: payment.transaction_id}]);
      assert.equal(partial.finance_ledger_entries.length, 1);
      assert.equal(partial.finance_ledger_entries[0].amount, 400);
      assert.equal(partial.finance_ledger_entries[0].direction, "in");
      assert.equal(partial.finance_ledger_entries[0].reference_id, String(payment.id));
      assert.equal(partial.payment_settlements.length, 1);
      const settlement = partial.payment_settlements[0];
      assert.equal(settlement.status, "auto_settled"); assert.equal(settlement.payment_id, payment.id);
      assert.equal(settlement.transaction_id, firstTransaction); assert.equal(settlement.sender_number, sender);
      assert.equal(settlement.verification_source, "provider-server-verify:authenticated-callback");
      assert.equal(partial.payment_checkout_attempts.length, 1);
      const order = partial.payment_checkout_attempts[0];
      assert.match(order.internal_order_id.slice("PAYBILL-".length), uuid);
      assert.ok(order.internal_order_id.startsWith("PAYBILL-"));
      assert.equal(order.customer_id, 1); assert.equal(order.invoice_id, 1); assert.equal(order.merchant_account_id, 1);
      assert.equal(order.amount_minor, 40000); assert.equal(order.provider_transaction_id, firstTransaction);
      assert.equal(order.status, "settled"); assert.equal(order.gateway, gateway);
      assert.equal(partial.customers[0].expire_date, "2099-01-01");
      assert.equal(partial.unmatched_payments.length, 0); assert.equal(partial.mikrotik_agent_commands.length, 0);

      for (const amount of ["400.00", "401.00"]) {
        assert.equal((await f.callback(amount, firstTransaction)).status, 409, gateway + " duplicate reference is rejected even when amount differs");
        assert.deepEqual(f.records(), partial, gateway + " duplicate callback must not add cash, orders or renewal");
      }
      // Exercise the accepted alternate API-key header on the second receipt.
      assert.equal((await f.callback("125.00", finalTransaction, {headers: {apiKey: "", "X-API-Key": f.secret.apiKey}})).status, 200);
      const complete = f.records();
      assert.equal(complete.invoices[0].paid_amount, 525); assert.equal(complete.invoices[0].due_amount, 0);
      assert.equal(complete.invoices[0].status, "paid"); assert.ok(complete.invoices[0].paid_date);
      assert.equal(complete.payments.length, 2); assert.equal(complete.payment_reference_registry.length, 2);
      assert.equal(complete.payment_settlements.length, 2); assert.equal(complete.payment_checkout_attempts.length, 2);
      assert.equal(complete.payments.reduce((sum, row) => sum + row.amount, 0), 525);
      assert.equal(complete.finance_ledger_entries.length, 2);
      assert.equal(complete.finance_ledger_entries.reduce((sum, row) => sum + row.amount, 0), 525);
      assert.equal(complete.payments.filter(row => row.payment_status === "pending").length, 0);
      assert.ok(complete.payments.every(row => row.payer_phone === sender && row.entered_customer_code === oldCode));
      assert.ok(complete.payment_settlements.every(row => row.status === "auto_settled"));
      assert.equal(complete.customers[0].expire_date, "2099-01-31", "Only full payment extends the actual package duration once");
      assert.equal(complete.mikrotik_agent_commands.length, 0, "Missing approved automatic network control cannot enqueue router writes");
      assert.equal(complete.unmatched_payments.length, 0);
      assert.equal((await f.callback("125.00", finalTransaction)).status, 409);
      assert.deepEqual(f.records(), complete, "Final receipt retry cannot repeat cash or expiry");
      findings.push({gateway, path: "/api/" + gateway + "-billpayment", partial: {paid: 400, due: 125}, completed: {paid: 525, due: 0}, registry: 2, ledger: 525});
    } finally { f.sql.close(); }
  }
  for (const [merchantMode, expectedStatus] of [[null, 401], ["inquiry", 503]]) {
    const f = await fixture("bkash", {merchantMode});
    try {
      const before = f.records();
      assert.equal((await f.callback("400.00", "FIXTURE-NO-CALLBACK-ACTIVATION")).status, expectedStatus);
      assert.deepEqual(f.records(), before, "Environment default cannot enable merchant Mode A; unimplemented inquiry cannot post funds");
    } finally { f.sql.close(); }
  }
  assert.equal(providerCalls, 0);
} finally { globalThis.fetch = originalFetch; }

console.log(JSON.stringify({source: "actual api.paybill-payment.action and PaymentSettlementEngine", synthetic: true,
  evidence: "authenticated-callback (explicit Mode A), not independent provider inquiry", providerCalls, limits, findings}, null, 2));
console.log("PASS PayBill authenticated route, encrypted credentials, legacy alias, partial/full accounting, metadata, ledger, replay and fail-closed activation.");
