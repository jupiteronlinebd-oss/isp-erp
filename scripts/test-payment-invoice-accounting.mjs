// Shared projections and conditional schema setup, using isolated SQLite only.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

const source=readFileSync("app/lib/payment-invoice-accounting.server.ts","utf8"),accounting={};
Function("exports",ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(accounting);
const {ensureInvoiceAccountingSchema,invoiceAccountingSql,readInvoiceAccounting}=accounting;
function fixture({columns=true,applied=true,advance=true,payments=true}={}){
 const sql=new DatabaseSync(":memory:"),executed=[];
 sql.exec(`CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,paid_date TEXT${columns?",paid_amount REAL DEFAULT 0,due_amount REAL DEFAULT 0":""});
 INSERT INTO invoices(id,customer_id,amount,status) VALUES(1,1,525,'unpaid');`);
 if(payments)sql.exec(`CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT${applied?",applied_amount REAL":""}${advance?",advance_amount REAL DEFAULT 0":""});`);
 let beforeRun;
 function statement(query,bindings=[]){
  assert.ok(Buffer.byteLength(query)<=100000,"D1 statement byte limit");assert.ok(bindings.length<=100,"D1 bound-parameter limit");
  return {bind:(...values)=>statement(query,values),
  first:async()=>sql.prepare(query).get(...bindings)??null,all:async()=>({results:sql.prepare(query).all(...bindings)}),
  run:async()=>{executed.push(query);await beforeRun?.(query);return {meta:sql.prepare(query).run(...bindings)};}};}
 const db={prepare:statement};
 const payment=(amount,discount=0,status="completed",customer=1)=>sql.prepare("INSERT INTO payments(invoice_id,customer_id,amount,discount_amount,payment_status) VALUES(1,?,?,?,?)").run(customer,amount,discount,status);
 return {sql,db,executed,payment,hook:fn=>{beforeRun=fn;},read:caps=>readInvoiceAccounting(db,1,1,caps)};
}

// Schema setup adds only missing cache columns; no historical data backfill.
const fresh=fixture({columns:false,applied:false,advance:false});
const before=[...fresh.sql.prepare("SELECT * FROM invoices").all()].map(row=>({...row}));
const first=ensureInvoiceAccountingSchema(fresh.db),again=ensureInvoiceAccountingSchema(fresh.db);
assert.equal(first,again,"One setup promise per binding");
const freshCaps=await first;assert.deepEqual(freshCaps,{appliedAmount:false,advanceAmount:false});
assert.equal(fresh.executed.length,2);assert.ok(fresh.executed.every(query=>query.startsWith("ALTER TABLE invoices ADD COLUMN ")));
assert.deepEqual(fresh.sql.prepare("SELECT id,customer_id,amount,status,paid_date FROM invoices").all().map(row=>({...row})),before);
assert.equal(fresh.sql.prepare("SELECT paid_amount,due_amount FROM invoices").get().due_amount,0,"Schema setup does not rewrite historical balances");
assert.equal((await fresh.read(freshCaps)).dueMinor,52500,"Read projection does not mistake a default cache zero for paid");
fresh.sql.close();

const f=fixture();
f.sql.exec("UPDATE invoices SET due_amount=999 WHERE id=1");
const caps=await ensureInvoiceAccountingSchema(f.db);assert.deepEqual(caps,{appliedAmount:true,advanceAmount:true});assert.equal(f.executed.length,0);
f.payment(100,25);f.payment(50,5,"pending");
f.sql.exec("UPDATE payments SET advance_amount=700,applied_amount=9999 WHERE id=1");
let snapshot=await f.read(caps);
assert.equal(snapshot.cashMinor,10000);assert.equal(snapshot.discountMinor,2500);assert.equal(snapshot.pendingMinor,5500);
assert.equal(snapshot.reservedMinor,18000);assert.equal(snapshot.dueMinor,40000);assert.equal(snapshot.ready,true);
assert.equal(f.sql.prepare("SELECT due_amount FROM invoices").get().due_amount,999,"A read cannot repair a cache");
const projection=invoiceAccountingSql("invoices",caps);
f.sql.exec("UPDATE invoices SET "+projection.assignments+",status="+projection.statusSql+",paid_date="+projection.paidDateSql+" WHERE id=1");
assert.deepEqual({...f.sql.prepare("SELECT paid_amount,due_amount,status FROM invoices").get()},{paid_amount:100,due_amount:400,status:"partial"});
assert.equal(f.sql.prepare("SELECT applied_amount FROM payments WHERE id=1").get().applied_amount,9999,"Projection never treats or rewrites optional applied_amount as money");
assert.equal(await readInvoiceAccounting(f.db,1,2,caps),null,"Exact customer binding");
await assert.rejects(()=>readInvoiceAccounting(f.db,0,1,caps));
assert.throws(()=>invoiceAccountingSql("i; DELETE FROM payments",caps));
assert.throws(()=>invoiceAccountingSql("payment_accounting_row",caps));
for(const value of [-1,1.1,Infinity,NaN,10_000_000_001])assert.throws(()=>invoiceAccountingSql("i",caps,value));
const edited=invoiceAccountingSql("invoices",caps,65000);
f.sql.exec("UPDATE invoices SET amount=650,"+edited.assignments+",status="+edited.statusSql+" WHERE id=1 AND "+edited.guard);
assert.deepEqual({...f.sql.prepare("SELECT amount,paid_amount,due_amount FROM invoices").get()},{amount:650,paid_amount:100,due_amount:525});
f.sql.close();

async function issueCase(change,expected){
 const fixtureCase=fixture(),capabilities=await ensureInvoiceAccountingSchema(fixtureCase.db);
 change(fixtureCase);const state=await fixtureCase.read(capabilities);
 assert.equal(state.issue,expected);assert.equal(state.ready,false);
 const guard=invoiceAccountingSql("i",capabilities).guard;
 assert.equal(fixtureCase.sql.prepare("SELECT COUNT(*) count FROM invoices i WHERE i.id=1 AND "+guard).get().count,0);
 fixtureCase.sql.close();
}
await issueCase(t=>t.sql.exec("UPDATE invoices SET amount=-1"),"invalid_invoice_amount");
await issueCase(t=>t.sql.exec("UPDATE invoices SET paid_amount=-1"),"invalid_paid_cache");
await issueCase(t=>t.sql.exec("UPDATE invoices SET paid_amount=120,due_amount=405"),"unexplained_opening_balance");
await issueCase(t=>t.sql.exec("UPDATE invoices SET status='paid'"),"legacy_paid_without_allocation");
await issueCase(t=>t.payment(-1),"invalid_allocation");
await issueCase(t=>t.payment("not-money"),"invalid_allocation");
await issueCase(t=>t.payment(1.001),"invalid_allocation");
await issueCase(t=>t.payment(100,-5),"invalid_allocation");
await issueCase(t=>t.payment(100,0,"completed",2),"invalid_allocation");
await issueCase(t=>t.payment(100,0,"COMPLETED"),"invalid_allocation");
await issueCase(t=>t.payment(100,0," pending "),"invalid_allocation");
await issueCase(t=>{t.payment(100);t.sql.exec("UPDATE payments SET advance_amount=-1");},"invalid_allocation");
await issueCase(t=>{t.payment(500);t.payment(26,0,"pending");},"over_reserved_invoice");

const documented=fixture({applied:false,advance:false}),documentedCaps=await ensureInvoiceAccountingSchema(documented.db);
documented.payment(120);documented.sql.exec("UPDATE invoices SET paid_amount=120,due_amount=405,status='partial'");
assert.equal((await documented.read(documentedCaps)).ready,true);
documented.payment(380);
const documentedSql=invoiceAccountingSql("invoices",documentedCaps);
documented.sql.exec("UPDATE invoices SET "+documentedSql.assignments+",status="+documentedSql.statusSql+" WHERE id=1");
assert.deepEqual({...documented.sql.prepare("SELECT paid_amount,due_amount,status FROM invoices").get()},{paid_amount:500,due_amount:25,status:"partial"});
documented.payment(0,25);documented.payment(-999,-999,"rejected",2);
documented.sql.exec("UPDATE invoices SET "+documentedSql.assignments+",status="+documentedSql.statusSql+" WHERE id=1");
assert.deepEqual({...documented.sql.prepare("SELECT paid_amount,due_amount,status FROM invoices").get()},{paid_amount:500,due_amount:0,status:"paid"});
assert.equal((await documented.read(documentedCaps)).ready,true,"Rejected records do not become allocations");
documented.sql.close();

const decimals=fixture(),decimalCaps=await ensureInvoiceAccountingSchema(decimals.db);
decimals.sql.exec("UPDATE invoices SET amount=0.30");decimals.payment(0.1);decimals.payment(0.2);
assert.equal((await decimals.read(decimalCaps)).cashMinor,30);assert.equal((await decimals.read(decimalCaps)).dueMinor,0);
decimals.sql.close();

// A preflight cannot authorize a later unexplained cache mutation.
const race=fixture(),raceCaps=await ensureInvoiceAccountingSchema(race.db);
assert.equal((await race.read(raceCaps)).ready,true);
race.sql.exec("UPDATE invoices SET paid_amount=120,due_amount=405");
const admitted=race.sql.prepare("INSERT INTO payments(invoice_id,customer_id,amount,discount_amount,payment_status) SELECT id,customer_id,380,0,'completed' FROM invoices i WHERE id=1 AND "+invoiceAccountingSql("i",raceCaps).guard).run();
assert.equal(admitted.changes,0,"The guard runs before new cash can mask an unexplained opening delta");
race.sql.close();

const schemaRace=fixture({columns:false});let collided=false;
schemaRace.hook(query=>{if(!collided&&query.includes("ADD COLUMN paid_amount")){collided=true;schemaRace.sql.exec(query);throw new Error("duplicate column name: paid_amount");}});
await ensureInvoiceAccountingSchema(schemaRace.db);assert.equal(schemaRace.sql.prepare("PRAGMA table_info(invoices)").all().length,7);schemaRace.sql.close();
const retry=fixture({columns:false});let failing=true;
retry.hook(()=>{if(failing){failing=false;throw new Error("Synthetic schema storage error");}});
await assert.rejects(()=>ensureInvoiceAccountingSchema(retry.db),/Synthetic schema storage error/);
assert.deepEqual(await ensureInvoiceAccountingSchema(retry.db),{appliedAmount:true,advanceAmount:true});retry.sql.close();
const absent=fixture({columns:false,payments:false});
await assert.rejects(()=>ensureInvoiceAccountingSchema(absent.db),/schema is unavailable/);assert.equal(absent.executed.length,0);absent.sql.close();
console.log("PASS invoice cash/discount/pending projections, optional applied compatibility, guarded legacy balances, atomic admission and conditional per-binding schema.");
