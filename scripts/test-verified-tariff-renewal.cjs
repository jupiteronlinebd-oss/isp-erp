const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");
const {DatabaseSync}=require("node:sqlite");

function load(name){
 const source=fs.readFileSync("app/lib/"+name+".ts","utf8");
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const exports={};
 Function("exports","require",code)(exports,path=>path==="./auth.server"?{}:load(path.replace(/^\.\//,"")));
 return exports;
}
const {processIncomingPayment}=load("payment-settlement.server");
const sql=new DatabaseSync(":memory:");
const renewalWrites=[];
let beforeRenewal=null;
function statement(query,bindings=[]){
 assert.ok(Buffer.byteLength(query)<=100000,"D1 statement byte limit");
 assert.ok(bindings.length<=100,"D1 bound-parameter limit");
 const prepared=()=>sql.prepare(query);
 return {query,bind:(...args)=>statement(query,args),first:async()=>prepared().get(...bindings)??null,
  all:async()=>({results:prepared().all(...bindings)}),
  run:async()=>{
   // D1 statement metadata includes audit-trigger writes. Keep SQLite's
   // changes() inside SQL intact, and exclude separate concurrent writes.
   const before=sql.prepare("SELECT total_changes() n").get().n,direct=prepared().run(...bindings);
   const changes=sql.prepare("SELECT total_changes() n").get().n-before;
   if(query.startsWith("UPDATE customer_connection_control SET desired_state='on'"))
    renewalWrites.push({directChanges:Number(direct.changes),changes:Number(changes)});
   return {meta:{...direct,changes:Number(changes)}};
  }};
}
const db={prepare:statement,batch:async statements=>{
 if(beforeRenewal&&statements[0]?.query.startsWith("UPDATE customer_connection_control SET desired_state='on'")){
  const hook=beforeRenewal;beforeRenewal=null;hook();
 }
 sql.exec("BEGIN");try{const results=[];for(const item of statements)results.push(await item.run());sql.exec("COMMIT");return results;}
 catch(error){sql.exec("ROLLBACK");console.error("Fixture transaction rolled back",error.message);throw error;}
}};
sql.exec(`
CREATE TABLE staff(id INTEGER PRIMARY KEY);
CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id,status,archived_at); INSERT INTO pops VALUES(2,1,'active',NULL),(7,NULL,'active',NULL);
CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY,status);
CREATE TABLE packages(id INTEGER PRIMARY KEY,duration_days,mikrotik_router_id);INSERT INTO packages VALUES(1,30,1);
CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id,mikrotik_router_id,archived_at,is_vip,expire_date,updated_at); INSERT INTO customers VALUES(1,1,1,NULL,0,date('now','+6 hours'),NULL);
CREATE TABLE customer_network_devices(customer_id,router_id,status);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active);INSERT INTO erp_mikrotik_routers VALUES(1,1,2,1);
CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,package_id,amount,status,paid_date,archived_at);INSERT INTO invoices VALUES(1,1,1,100,'unpaid',NULL,NULL),(2,1,1,100,'unpaid',NULL,NULL),(3,1,1,100,'unpaid',NULL,NULL);
CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id,customer_id,amount,discount_amount,payment_method,transaction_id UNIQUE,reference,payment_status,approved_at,payer_phone,entered_customer_code,applied_amount);
CREATE TABLE payment_reference_registry(normalized_reference PRIMARY KEY,source_type,source_id);
CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id INTEGER NOT NULL UNIQUE,invoice_id INTEGER NOT NULL,customer_id INTEGER NOT NULL,branch_id INTEGER,pop_id INTEGER,gateway,settlement_mode,status,amount,currency,transaction_id,verification_source,verified_at,approved_at,sender_number);
CREATE TABLE payment_checkout_attempts(id INTEGER PRIMARY KEY,internal_order_id,merchant_account_id,gateway,invoice_id,customer_id,amount_minor INTEGER,currency,environment,provider_transaction_id,status,verified_at,updated_at);
CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider,branch_id,pop_id,environment,status,activation_at_ms,expiry_at_ms);
INSERT INTO payment_merchant_accounts VALUES(1,'BKASH_PAYBILL',1,NULL,'live','verified',0,NULL),(2,'NAGAD_PAYBILL',1,2,'live','verified',0,NULL);
CREATE TABLE payment_gateway_scopes(provider,branch_id,portal,pop_id,enabled);INSERT INTO payment_gateway_scopes VALUES('BKASH_PAYBILL',1,'customer',NULL,1),('NAGAD_PAYBILL',1,'customer',2,1);
CREATE TABLE payment_gateway_extended_scopes(merchant_account_id,tenant_id,portal_type,pop_id,reseller_id,is_enabled);
CREATE TABLE payment_gateway_settlement_modes(gateway,settlement_mode);INSERT INTO payment_gateway_settlement_modes VALUES('bkash','auto'),('nagad','auto');
CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name,status);INSERT INTO finance_accounts VALUES(1,'bkash','active'),(2,'nagad','active');
CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
CREATE TABLE expired_portal_reseller_customers(tenant_id,customer_id,reseller_id);
`);
for(const name of ["2026-11-13_customer_connection_queue","0143_mikrotik_service_state","2026-11-30-reseller-wallets","2026-12-02-package-network-tariffs"])sql.exec(fs.readFileSync("migrations/"+name+".sql","utf8"));
sql.exec(`INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 INSERT INTO reseller_wallets(id,tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) VALUES(1,'owner_standalone','pop:2','prepaid',1000,0,1),(2,'owner_standalone','pop:7','prepaid',1000,0,1);
 INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(1,'deposit','funding',10000);
 INSERT INTO package_tariff_rates(package_id,scope,monthly_minor,buy_minor,sell_minor) VALUES(1,'global',10000,6000,10000);
 INSERT INTO tariff_merchant_owners VALUES(1,'main'),(2,'local');`);
async function pay(invoice,amount,gateway,merchant,tx,customer=1){
 const order="order-"+tx;
 sql.prepare("INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,invoice_id,customer_id,amount_minor,currency,environment,provider_transaction_id,status,verified_at) VALUES(?,?,?,?,?,?,'BDT','live',?,'verified',CURRENT_TIMESTAMP)").run(order,merchant,gateway,invoice,customer,Math.round(amount*100),tx);
 const input={gateway,invoiceId:invoice,customerId:customer,amount,transactionId:tx,senderNumber:"01700000001",enteredCustomerCode:"FIXTURE-001",verificationSource:"provider-server-verify:fixture",verifiedByServer:true,currency:"BDT",internalOrderId:order};
 const send=()=>processIncomingPayment({DB:db,PAYMENT_POLICY_MODE:"owner_standalone"},input);
 return {send};
}
(async()=>{
 const expiry=()=>sql.prepare("SELECT expire_date FROM customers WHERE id=1").get().expire_date;
 const expected=n=>sql.prepare("SELECT date('now','+6 hours',?) AS day").get("+"+n+" days").day;
 const a=await pay(1,19.99,"bkash",1,"TX-A1");assert.equal((await a.send()).invoice_status,"partial");assert.equal(expiry(),expected(0));
 assert.deepEqual({...sql.prepare("SELECT paid_amount,due_amount FROM invoices WHERE id=1").get()},{paid_amount:19.99,due_amount:80.01});
 const b=await pay(1,80.01,"bkash",1,"TX-A2");assert.equal((await b.send()).invoice_status,"paid");assert.equal(expiry(),expected(30));await assert.rejects(b.send);
 const c=await pay(2,100,"nagad",2,"TX-B1");assert.equal((await c.send()).invoice_status,"paid");assert.equal(expiry(),expected(60));assert.equal(sql.prepare("SELECT sum(amount) n FROM finance_ledger_entries").get().n,100);
 assert.equal(sql.prepare("SELECT sum(delta_minor) n FROM reseller_wallet_entries WHERE wallet_id=1").get().n,8000);
 sql.exec("UPDATE erp_mikrotik_routers SET branch_id=NULL,pop_id=7 WHERE id=1");
 const direct=await pay(3,100,"bkash",1,"TX-D1");await assert.rejects(direct.send);
 sql.exec("INSERT INTO tariff_direct_pop_merchants VALUES(1,7)");
 assert.equal((await direct.send()).invoice_status,"paid");assert.equal(expiry(),expected(90));
 assert.equal(sql.prepare("SELECT sum(delta_minor) n FROM reseller_wallet_entries WHERE wallet_id=2").get().n,4000);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM invoices WHERE paid_amount=100 AND due_amount=0 AND status='paid'").get().n,3);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM payments WHERE applied_amount=amount AND payer_phone='01700000001' AND entered_customer_code='FIXTURE-001'").get().n,4);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM payment_settlements WHERE sender_number='01700000001'").get().n,4);
 console.log("PASS verified bKash/Nagad order settlement, cash ledger, partial/full renewal, replay and direct-POP merchant authorization");

 // Seed prior automatic-OFF evidence, not a new physical RouterOS ACK.
 // The actual queue migration supplies request/ACK audit triggers, and the
 // actual payment engine must queue ON without claiming the router applied it.
 sql.exec(`
  ALTER TABLE customers ADD COLUMN status TEXT DEFAULT 'active';
  ALTER TABLE customers ADD COLUMN billing_status TEXT DEFAULT 'active';
  ALTER TABLE customers ADD COLUMN protocol_type TEXT DEFAULT 'pppoe';
  ALTER TABLE customers ADD COLUMN username TEXT;
  ALTER TABLE invoices ADD COLUMN due_date TEXT;
  ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode TEXT DEFAULT 'router_agent';
  UPDATE erp_mikrotik_routers SET branch_id=1,pop_id=2 WHERE id=1;
  CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,is_active INTEGER);
  INSERT INTO mikrotik_router_agent_tokens VALUES(1,1);
  CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY,router_id INTEGER,customer_id INTEGER,operation TEXT,force_password INTEGER,status TEXT);
 `);
 const snapshot=()=>Object.fromEntries(["customers","invoices","payments","payment_settlements","payment_reference_registry","payment_checkout_attempts","customer_connection_control","customer_connection_control_audit","customer_mikrotik_service_state","mikrotik_agent_commands","erp_audit_logs","reseller_wallet_entries","finance_ledger_entries"]
  .map(table=>[table,sql.prepare("SELECT * FROM "+table+" ORDER BY rowid").all().map(row=>({...row}))]));
 const findings=[];
 for(const [index,kind] of ["eligible","manual_override","stale_version"].entries()){
  const customer=index+2,invoice=index+4,username="fixture-renewal-"+customer;
  sql.prepare("INSERT INTO customers(id,package_id,mikrotik_router_id,is_vip,expire_date,username) VALUES(?,1,1,0,'2000-01-01',?)").run(customer,username);
  sql.prepare("INSERT INTO invoices(id,customer_id,package_id,amount,status,due_date) VALUES(?,?,1,100,'overdue','2000-01-01')").run(invoice,customer);
  sql.prepare("INSERT INTO customer_mikrotik_service_desired(customer_id,desired_enabled,target_router_id,manual_override) VALUES(?,1,1,?)").run(customer,kind==="manual_override"?1:0);
  sql.prepare("INSERT INTO customer_mikrotik_service_state(customer_id,router_id,pppoe_username,service_enabled) VALUES(?,1,?,0)").run(customer,username);
  sql.prepare("INSERT INTO customer_connection_control(customer_id,desired_state,version,requested_pppoe_username,requested_by_staff_id) VALUES(?,'off',7,?,NULL)").run(customer,username);
  sql.prepare("UPDATE customer_connection_control SET sync_state='synced',last_synced_state='off',last_synced_at=datetime('now') WHERE customer_id=?").run(customer);
  assert.deepEqual(sql.prepare("SELECT action,desired_state,actor_staff_id FROM customer_connection_control_audit WHERE customer_id=? ORDER BY id").all(customer).map(row=>({...row})),[
   {action:"requested",desired_state:"off",actor_staff_id:null},{action:"synced",desired_state:"off",actor_staff_id:null},
  ]);
  let concurrentControl;
  if(kind==="stale_version")beforeRenewal=()=>{
   sql.prepare("UPDATE customer_connection_control SET version=version+1 WHERE customer_id=?").run(customer);
   concurrentControl={...sql.prepare("SELECT * FROM customer_connection_control WHERE customer_id=?").get(customer)};
  };
  const receipt=await pay(invoice,100,"bkash",1,"TX-AUTO-ON-"+customer,customer),result=await receipt.send();
  assert.equal(result.status,"auto_settled");assert.equal(result.invoice_status,"paid");
  const control=sql.prepare("SELECT * FROM customer_connection_control WHERE customer_id=?").get(customer);
  const commands=sql.prepare("SELECT router_id,operation,force_password,status FROM mikrotik_agent_commands WHERE customer_id=?").all(customer).map(row=>({...row}));
  const audits=sql.prepare("SELECT action,desired_state,version FROM customer_connection_control_audit WHERE customer_id=? ORDER BY id").all(customer).map(row=>({...row}));
  if(kind==="eligible"){
   assert.deepEqual([control.desired_state,control.sync_state,control.version,control.last_synced_state],["on","pending",8,"off"]);
   assert.deepEqual(commands,[{router_id:1,operation:"sync",force_password:0,status:"pending"}]);
   assert.deepEqual(audits.at(-1),{action:"requested",desired_state:"on",version:8});
   assert.equal(sql.prepare("SELECT COUNT(*) n FROM erp_audit_logs WHERE entity_id=? AND action='payment.renewal.queued'").get(result.payment_reference).n,1);
  }else{
   assert.equal(result.renewal.state,"SKIPPED_MANUAL_BLOCK");assert.deepEqual(commands,[]);
   assert.equal(control.desired_state,"off");assert.equal(control.sync_state,"synced");
   if(kind==="stale_version")assert.deepEqual({...control},concurrentControl);
   else assert.equal(control.version,7);
  }
  assert.equal(beforeRenewal,null);
  assert.equal(sql.prepare("SELECT service_enabled FROM customer_mikrotik_service_state WHERE customer_id=?").get(customer).service_enabled,0,"A financial callback cannot manufacture observed ON");
  assert.equal(audits.filter(row=>row.action==="synced"&&row.desired_state==="on").length,0);
  const committed=snapshot();await assert.rejects(receipt.send);assert.deepEqual(snapshot(),committed,"Payment replay cannot enqueue another ON or duplicate financial/expiry changes");
  findings.push({kind,renewal:result.renewal,commandCount:commands.length,write:renewalWrites.at(-1)});
 }
 console.log(JSON.stringify({syntheticPriorOffAck:true,routerExecuted:false,findings},null,2));
 assert.deepEqual(findings[0].renewal,{state:"PENDING_ACK",version:8},"Successful automatic-OFF restoration queues ON and must report pending ACK with trigger-inclusive D1 metadata");
 console.log("PASS seeded automatic-OFF evidence -> real verified payment -> one ON/PENDING_ACK; replay, manual override and stale-version guards; no physical router ACK");
})().catch(e=>{console.error(e);process.exitCode=1;});
