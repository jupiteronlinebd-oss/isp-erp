#!/usr/bin/env node
// Actual Mode A route -> merchant vault/policy/verifier -> canonical settlement.
// Only the D1 transport is adapted to isolated SQLite. No provider or live DB calls.
import assert from "node:assert/strict";
import {existsSync, readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";
import {buildSync} from "esbuild";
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
// Bundle only the shipping server exports; React components are not rendered or
// replaced. The real session reader, portal projection and due resolver run.
function portalModules() {
  const {outputFiles}=buildSync({stdin:{resolveDir:root,contents:`
    export {loader as clientLoader} from "./app/routes/client-portal";
    export {loader as expiredLoader} from "./app/routes/expiry-information";
    export {createClientSession,clientSessionCookie,destroyClientSession} from "./app/lib/client-auth.server";
    export {dueForPortal} from "./app/lib/billing-portal.server";
  `},bundle:true,write:false,platform:"node",packages:"external",format:"cjs",jsx:"automatic",loader:{".css":"empty"}});
  const module={exports:{}};
  Function("exports","require","module",outputFiles[0].text)(module.exports,createRequire(import.meta.url),module);
  return module.exports;
}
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
    CREATE TABLE payment_reference_registry(normalized_reference TEXT NOT NULL PRIMARY KEY,source_type TEXT NOT NULL CHECK(source_type IN ('payment','unmatched_payment')),source_id TEXT NOT NULL,UNIQUE(source_type,source_id));
    CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id INTEGER NOT NULL UNIQUE,invoice_id INTEGER NOT NULL,customer_id INTEGER NOT NULL,branch_id INTEGER,pop_id INTEGER,gateway TEXT,settlement_mode TEXT,status TEXT,amount REAL,currency TEXT,transaction_id TEXT,verification_source TEXT,verified_at TEXT,approved_at TEXT,sender_number TEXT);
    CREATE TABLE unmatched_payments(id INTEGER PRIMARY KEY,receipt_number TEXT NOT NULL UNIQUE,entered_customer_code TEXT NOT NULL,amount REAL NOT NULL CHECK(amount>0),payment_method TEXT NOT NULL,transaction_reference TEXT,payer_phone TEXT,notes TEXT,status TEXT,created_by INTEGER);
    CREATE UNIQUE INDEX idx_unmatched_payment_reference ON unmatched_payments(transaction_reference) WHERE transaction_reference IS NOT NULL AND trim(transaction_reference)<>'';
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
  let beforeBatch;
  const db = {prepare: statement, batch: async statements => {
    const hook=beforeBatch;beforeBatch=undefined;await hook?.();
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
  async function callback(amount, transactionId, {headers = {}, environment = {}, body = {}, expectedSqlErrors = []} = {}) {
    const errorStart=sqlErrors.length;
    const waits = [];
    const request = new Request(syntheticOrigin + "/api/" + gateway + "-billpayment", {
      method: "POST", headers: {"Content-Type": "application/json", Authorization: secret.authorizationToken, apiKey: secret.apiKey, ...headers},
      body: JSON.stringify({...payload(amount, transactionId), ...body}),
    });
    const response = await action({request, params: {}, context: {cloudflare: {
      env: {...env, ...environment}, ctx: {waitUntil: promise => waits.push(promise)},
    }}});
    await Promise.all(waits);
    const newErrors=sqlErrors.slice(errorStart);
    assert.equal(newErrors.length,expectedSqlErrors.length,"No hidden SQLite errors may masquerade as a provider rejection");
    expectedSqlErrors.forEach((pattern,index)=>assert.match(newErrors[index].message,pattern));
    return {status: response.status, body: await response.json()};
  }
  return {sql, env, records, callback, secret, sqlErrors, beforeBatch:hook=>{beforeBatch=hook;}};
}

async function portalFixture(gateway) {
  const f=await fixture(gateway);
  // Add the actual loaders' supporting columns only to this synthetic DB. All
  // amounts and payment rows remain the original canonical-settlement fixture.
  for(const column of ["name TEXT","email TEXT","address TEXT","status TEXT DEFAULT 'active'","connection_date TEXT","created_at TEXT","monthly_bill REAL","billing_status TEXT DEFAULT 'active'","client_type TEXT","reference_by TEXT","customer_photo_key TEXT","box_id INTEGER","mobile_number TEXT","protocol_type TEXT DEFAULT 'pppoe'"])
    f.sql.exec("ALTER TABLE customers ADD COLUMN "+column);
  f.sql.exec(`
    ALTER TABLE packages ADD COLUMN name TEXT;
    ALTER TABLE packages ADD COLUMN display_on_profile INTEGER;
    ALTER TABLE invoices ADD COLUMN due_date TEXT;
    UPDATE customers SET name='Synthetic expired subscriber',expire_date='2000-01-01',monthly_bill=525;
    UPDATE packages SET name='Synthetic 30-day plan',display_on_profile=1;
    UPDATE invoices SET status='overdue',due_date='2000-01-01';
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT);
    CREATE TABLE customer_portal_auth(customer_id INTEGER PRIMARY KEY,is_enabled INTEGER);
    INSERT INTO customer_portal_auth VALUES(1,1);
    CREATE TABLE customer_audit_logs(id INTEGER PRIMARY KEY,customer_id INTEGER,action TEXT,changes_json TEXT,created_at TEXT);
    CREATE TABLE customer_usage_graph_access(customer_id INTEGER PRIMARY KEY,is_enabled INTEGER);
    CREATE TABLE customer_portal_announcements(id INTEGER PRIMARY KEY,title TEXT,body TEXT,severity TEXT,scope_type TEXT,scope_id INTEGER,created_at TEXT,is_active INTEGER,starts_at TEXT,ends_at TEXT);
    CREATE TABLE config_options(id INTEGER PRIMARY KEY,parent_id INTEGER,category TEXT);
    CREATE TABLE tickets(id INTEGER PRIMARY KEY,customer_id INTEGER,ticket_number TEXT,subject TEXT,status TEXT,created_at TEXT,updated_at TEXT);
    CREATE TABLE customer_ticket_messages(id INTEGER PRIMARY KEY,ticket_id INTEGER,customer_id INTEGER,sender_type TEXT,sender_name TEXT,body TEXT,created_at TEXT);
    CREATE TABLE erp_ui_publication(singleton INTEGER PRIMARY KEY,revision_id INTEGER);
    INSERT INTO settings VALUES('organization_name','Synthetic ISP');
  `);
  f.sql.exec(readFileSync(resolve(root,"migrations/2026-11-30_public_billing_portal.sql"),"utf8"));
  f.sql.exec("INSERT INTO billing_portal_preferences VALUES('owner_standalone',1,0)");
  const link="https://scoped-paybill.example.test/"+gateway;
  f.sql.prepare("INSERT INTO billing_hosted_links VALUES('owner_standalone',1,?,?)").run(link,new URL(link).origin);
  // A verified merchant in a different branch and another tenant's approved
  // link exist, so absence from the returned page proves scope filtering.
  const other=await encryptMerchant({...f.secret,apiKey:"fixture-other-branch-api-key"},syntheticKey,[gateway.toUpperCase()+"_PAYBILL",2,null,"live","Other branch"]);
  f.sql.prepare("INSERT INTO payment_merchant_accounts(id,provider,branch_id,environment,status,activation_at_ms,account_name,encrypted_credentials,encryption_iv) VALUES(2,?,2,'live','verified',0,'Other branch',?,?)").run(gateway.toUpperCase()+"_PAYBILL",other.encrypted_credentials,other.encryption_iv);
  f.sql.prepare("INSERT INTO payment_gateway_scopes VALUES(?,2,'customer',NULL,1)").run(gateway.toUpperCase()+"_PAYBILL");
  f.sql.exec("INSERT INTO billing_hosted_links VALUES('owner_standalone',2,'https://other-branch.example.test/pay','https://other-branch.example.test'),('other-tenant',1,'https://other-tenant.example.test/pay','https://other-tenant.example.test')");
  const cache=new Map(),cacheReads=[];
  f.env.CACHE={
    async get(key,type){cacheReads.push(key);const row=cache.get(key);if(!row||row.expires<=Date.now())return null;return type==="json"?JSON.parse(row.value):row.value;},
    async put(key,value,{expirationTtl}={}){cache.set(key,{value,expires:expirationTtl?Date.now()+expirationTtl*1000:Infinity});},
    async delete(key){cache.delete(key);},
  };
  return {...f,link,cache,cacheReads};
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
  for (const gateway of ["bkash", "nagad"]) {
    const f=await fixture(gateway),transaction="FIXTURE-"+gateway.toUpperCase()+"-ACCOUNTING-REVIEW";
    try {
      f.sql.exec("UPDATE invoices SET paid_amount=120,due_amount=405,status='partial' WHERE id=1");
      const before=f.records();
      for(const headers of [{Authorization:"incorrect-fixture-authorization"},{apiKey:"incorrect-fixture-api-key"}]){
        assert.equal((await f.callback("400.00",transaction,{headers})).status,401);
        assert.deepEqual(f.records(),before,"A corrupt balance cannot make an unauthenticated claim a review receipt");
      }
      assert.equal((await f.callback("400.00",transaction)).status,200);
      const reviewed=f.records();
      assert.deepEqual(reviewed.invoices,before.invoices);assert.deepEqual(reviewed.customers,before.customers);
      for(const table of ["payments","payment_settlements","finance_ledger_entries","mikrotik_agent_commands"])
        assert.deepEqual(reviewed[table],before[table],"Financial review cannot post or renew: "+table);
      assert.equal(reviewed.unmatched_payments.length,1);
      const receipt=reviewed.unmatched_payments[0],order=reviewed.payment_checkout_attempts[0];
      assert.equal(receipt.amount,400);assert.equal(receipt.transaction_reference,transaction);assert.equal(receipt.entered_customer_code,oldCode);
      assert.equal(receipt.payer_phone,sender);assert.equal(receipt.status,"unmatched");assert.equal(order.status,"review");
      assert.equal(order.amount_minor,40000);assert.equal(order.provider_transaction_id,transaction);
      assert.deepEqual(JSON.parse(receipt.notes),{merchant_account_id:1,verification_source:"provider-server-verify:authenticated-callback",match_reason:"accounting_unexplained_opening_balance",internal_order_id:order.internal_order_id});
      assert.deepEqual(reviewed.payment_reference_registry,[{normalized_reference:transaction.toLowerCase(),source_type:"unmatched_payment",source_id:receipt.receipt_number}]);
      assert.equal(reviewed.erp_audit_logs.length,1);assert.equal(reviewed.erp_audit_logs[0].action,"payment.unmatched.provider_verified");
      for(const amount of ["400.00","401.00"]){
        assert.equal((await f.callback(amount,transaction)).status,409);
        assert.deepEqual(f.records(),reviewed,"Review retry or changed-amount retry cannot duplicate the receipt or reserve more cash");
      }
      findings.push({gateway,accountingReview:{receipt:400,unmatched:1,order:"review",postedCash:0}});
    } finally { f.sql.close(); }
  }
  // A pre-existing verified order with another amount is still an order
  // conflict, even when its invoice also has an unexplained opening cache.
  const mismatch=await fixture("bkash");
  try {
    mismatch.sql.exec("UPDATE invoices SET paid_amount=120,due_amount=405,status='partial'");
    mismatch.sql.exec("INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,currency,environment,status,provider_transaction_id,verified_at) VALUES('FIXTURE-MISMATCH-ORDER',1,'bkash',1,1,40100,'BDT','live','verified','FIXTURE-MISMATCH-TX',CURRENT_TIMESTAMP)");
    const before=mismatch.records();
    for(const amount of ["400.00","600.00"]){
      assert.equal((await mismatch.callback(amount,"FIXTURE-MISMATCH-TX")).status,409);
      assert.deepEqual(mismatch.records(),before,"An amount-mismatched provider claim cannot create a review receipt, even when no invoice can hold the claimed amount");
    }
  } finally { mismatch.sql.close(); }
  const manualMode=await fixture("bkash");
  try {
    manualMode.sql.exec("UPDATE invoices SET paid_amount=120,due_amount=405,status='partial'; UPDATE payment_gateway_settlement_modes SET settlement_mode='manual'");
    const result=await manualMode.callback("400.00","FIXTURE-MANUAL-MODE");
    assert.equal(result.status,409);assert.match(result.body.Status_Msg,/requires manual settlement/);
    assert.equal(manualMode.records().unmatched_payments.length,0);assert.equal(manualMode.records().payment_reference_registry.length,0);
  } finally { manualMode.sql.close(); }
  for(const mutation of [
    "UPDATE payment_checkout_attempts SET amount_minor=40100",
    "UPDATE payment_checkout_attempts SET status='settled'",
    "UPDATE payment_merchant_accounts SET status='disabled'",
    "UPDATE payment_gateway_settlement_modes SET settlement_mode='manual'",
    "UPDATE payment_gateway_scopes SET enabled=0",
  ]){
    const f=await fixture("bkash");
    try {
      f.sql.exec("UPDATE invoices SET paid_amount=120,due_amount=405,status='partial'");
      let concurrent;
      f.beforeBatch(()=>{f.sql.exec(mutation);concurrent=f.records();});
      assert.equal((await f.callback("400.00","FIXTURE-REVIEW-RACE",{expectedSqlErrors:[/NOT NULL constraint failed: payment_reference_registry.source_type/]})).status,409);
      assert.deepEqual(f.records(),concurrent,"A changed order/merchant/mode/scope rolls back the complete review batch");
    } finally { f.sql.close(); }
  }
  const duplicateReview=await fixture("bkash");
  try {
    duplicateReview.sql.exec("UPDATE invoices SET paid_amount=120,due_amount=405,status='partial'");
    let saved;
    duplicateReview.beforeBatch(()=>{
      duplicateReview.sql.exec("INSERT INTO payment_reference_registry VALUES('fixture-review-duplicate','unmatched_payment','UNM-FIXTURE-OTHER'); INSERT INTO unmatched_payments(receipt_number,entered_customer_code,amount,payment_method,transaction_reference,payer_phone,status) VALUES('UNM-FIXTURE-OTHER','00007190',400,'bkash','FIXTURE-REVIEW-DUPLICATE','01700000001','unmatched')");
      saved=duplicateReview.records();
    });
    assert.equal((await duplicateReview.callback("400.00","FIXTURE-REVIEW-DUPLICATE",{expectedSqlErrors:[/UNIQUE constraint failed: payment_reference_registry.normalized_reference/]})).status,409);
    assert.deepEqual(duplicateReview.records(),saved,"A concurrent saved receipt wins; the losing review must not alter its order or duplicate records");
  } finally { duplicateReview.sql.close(); }
  const portal=portalModules();
  for(const gateway of ["bkash","nagad"]){
    const f=await portalFixture(gateway);
    try {
      const token=await portal.createClientSession(f.env,1),cookie=portal.clientSessionCookie(token).split(";")[0];
      assert.match(token,/^[a-f0-9]{64}$/);
      assert.deepEqual(JSON.parse(f.cache.get("client-auth:session:"+token).value),{customerId:1});
      assert.ok(f.cache.get("client-auth:session:"+token).expires>Date.now()+7*3600000);
      const request=(path,signedIn=true)=>new Request(syntheticOrigin+path,{headers:signedIn?{Cookie:cookie}:{}});
      const invoke=(loader,path,signedIn=true)=>loader({request:request(path,signedIn),params:{},context:{cloudflare:{env:f.env}}});
      const redirected=(path="/client",destination="/internet-expired",signedIn=true)=>assert.rejects(
        ()=>invoke(portal.clientLoader,path,signedIn),
        error=>error instanceof Response&&error.status===302&&error.headers.get("Location")===destination,
      );
      const current=()=>invoke(portal.clientLoader,"/client");
      const landing=(signedIn=true)=>invoke(portal.expiredLoader,"/internet-expired",signedIn);
      const due=view=>view.portal.blocks.find(block=>block.kind==="info")?.items.find(item=>item.label==="Total due amount")?.value;
      const links=view=>view.portal.blocks.filter(block=>block.kind==="gateway").flatMap(block=>block.links);
      const publicLanding=await landing(false);
      assert.equal(publicLanding.signedIn,false);assert.equal(publicLanding.lookup,false);
      assert.equal(publicLanding.portal.blocks.some(block=>["info","gateway","manual","trx","grace","package","voucher"].includes(block.kind)),false);
      assert.doesNotMatch(JSON.stringify(publicLanding),/CURRENT-1|fixture-client|01700000001|Synthetic expired subscriber|scoped-paybill|other-branch|other-tenant/);
      await redirected("/client","/client/login",false);

      const initial=f.records();
      assert.equal(await portal.dueForPortal(f.env,1),true);
      await redirected();
      const billing=await invoke(portal.clientLoader,"/client?view=billing");
      assert.equal(billing.customer.id,1,"Billing view remains reachable during the expired redirect");
      assert.deepEqual(billing.paymentProviders,[gateway.toUpperCase()+"_PAYBILL"]);
      assert.deepEqual(billing.hosted,{[gateway.toUpperCase()+"_PAYBILL"]:f.link});
      const expired=await landing();
      assert.equal(expired.signedIn,true);assert.equal(due(expired),"525");
      assert.deepEqual(links(expired),[{label:gateway.toUpperCase()+" PAYBILL",url:f.link}]);
      assert.doesNotMatch(JSON.stringify(expired),/other-branch|other-tenant/);
      assert.deepEqual(f.records(),initial,"Reading either portal cannot mutate invoice/payment/customer records");
      assert.ok(f.cacheReads.includes("client-auth:session:"+token));
      assert.ok(f.cacheReads.includes("client-auth:revoked:"+token),"The real session reader checks revocation");

      // Reuse each real exemption independently, while the overdue balance is
      // still 525. These never manufacture a payment or a network ACK.
      f.sql.exec("UPDATE customers SET is_vip=1 WHERE id=1");
      assert.equal((await current()).customer.id,1);assert.equal(await portal.dueForPortal(f.env,1),false);
      f.sql.exec("UPDATE customers SET is_vip=0 WHERE id=1");await redirected();
      f.sql.exec("INSERT INTO settings VALUES('billing.customer_grace_until.1','2099-01-01')");
      assert.equal((await current()).customer.id,1);assert.equal(await portal.dueForPortal(f.env,1),false);
      f.sql.exec("UPDATE settings SET value='2000-01-01' WHERE key='billing.customer_grace_until.1'");await redirected();
      f.sql.exec("INSERT INTO customer_connection_control(customer_id,version,requested_pppoe_username,desired_state,sync_state) VALUES(1,7,'fixture-client','on','pending')");
      f.sql.prepare("INSERT INTO expired_portal_requests(tenant_id,customer_id,invoice_id,kind,reference,scope,state,expires_at,connection_version) VALUES('owner_standalone',1,1,'grace','FIXTURE-GRACE','tenant','active',?,7)").run(Date.now()+3600000);
      assert.equal((await current()).customer.id,1);assert.equal(await portal.dueForPortal(f.env,1),false);
      f.sql.exec("UPDATE customer_connection_control SET version=8 WHERE customer_id=1");await redirected();
      f.sql.exec("UPDATE customer_connection_control SET version=7 WHERE customer_id=1; UPDATE expired_portal_requests SET expires_at=0 WHERE kind='grace'");await redirected();
      f.sql.exec("UPDATE billing_portal_preferences SET redirect_enabled=0");
      assert.equal((await current()).customer.id,1);assert.equal(await portal.dueForPortal(f.env,1),false);
      f.sql.exec("UPDATE billing_portal_preferences SET redirect_enabled=1");await redirected();

      const firstTransaction="FIXTURE-EXPIRED-"+gateway.toUpperCase()+"-400",finalTransaction="FIXTURE-EXPIRED-"+gateway.toUpperCase()+"-125";
      assert.equal((await f.callback("400.00",firstTransaction)).status,200);
      const partial=f.records();
      assert.equal(partial.invoices[0].status,"partial");assert.equal(partial.invoices[0].paid_amount,400);assert.equal(partial.invoices[0].due_amount,125);
      assert.equal(partial.customers[0].expire_date,"2000-01-01","Partial cash does not extend the expired package");
      assert.equal(await portal.dueForPortal(f.env,1),true);await redirected();
      assert.equal(due(await landing()),"125","Expired landing derives its due from actual completed receipts");
      assert.equal((await invoke(portal.clientLoader,"/client?view=billing")).customer.id,1);
      assert.equal((await f.callback("400.00",firstTransaction)).status,409);assert.deepEqual(f.records(),partial);

      const expectedBefore=f.sql.prepare("SELECT date('now','+6 hours','+30 days') AS expiry").get().expiry;
      assert.equal((await f.callback("125.00",finalTransaction)).status,200);
      const expectedAfter=f.sql.prepare("SELECT date('now','+6 hours','+30 days') AS expiry").get().expiry;
      const completed=f.records(),renewedExpiry=completed.customers[0].expire_date;
      assert.equal(completed.invoices[0].status,"paid");assert.equal(completed.invoices[0].paid_amount,525);assert.equal(completed.invoices[0].due_amount,0);
      assert.ok([expectedBefore,expectedAfter].includes(renewedExpiry),"Full payment extends the expired package from the current Dhaka date by its configured 30 days");
      assert.equal(await portal.dueForPortal(f.env,1),false);
      assert.equal((await current()).customer.expire_date,renewedExpiry,"Fully settled customer reaches /client without an expired redirect");
      assert.equal(due(await landing()),"0");
      assert.equal(completed.payments.length,2);assert.equal(completed.payment_reference_registry.length,2);
      assert.equal(completed.finance_ledger_entries.reduce((sum,row)=>sum+row.amount,0),525);
      assert.equal(completed.mikrotik_agent_commands.length,0,"This HTTP/financial fixture does not claim physical RouterOS restoration or ACK");
      assert.equal((await f.callback("125.00",finalTransaction)).status,409);assert.deepEqual(f.records(),completed,"A full-payment replay cannot extend expiry twice");
      assert.equal((await current()).customer.expire_date,renewedExpiry);

      await portal.destroyClientSession(f.env,request("/client"));
      await redirected("/client","/client/login");
      const revoked=await landing();assert.equal(revoked.signedIn,false);assert.equal(due(revoked),undefined);assert.deepEqual(links(revoked),[]);
      assert.deepEqual(f.sqlErrors,[],"All real portal/auth/financial queries must execute without hidden fallback errors");
      findings.push({gateway,expiredPortal:{initialRedirect:302,billingViewAccessible:true,partialDue:125,completedDue:0,expiryExtendedOnce:true,approvedLinkScoped:true,exemptions:["vip","customer_grace","versioned_portal_grace","redirect_disabled"],anonymousAccountHidden:true}});
    } finally { f.sql.close(); }
  }
  assert.equal(providerCalls, 0);
} finally { globalThis.fetch = originalFetch; }

console.log(JSON.stringify({source: "actual api.paybill-payment.action, PaymentSettlementEngine, client-portal.loader and expiry-information.loader", synthetic: true,
  evidence: "authenticated-callback (explicit Mode A), not independent provider inquiry", providerCalls, limits, findings}, null, 2));
console.log("PASS PayBill authentication, partial/full accounting, durable review handoff, replay fences and actual expired-portal/session flow; no physical router/ACK claim.");
