// Actual Oracle Router API handlers + WebCrypto + SQL. No live bindings/sockets.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
const require=createRequire(import.meta.url),ts=require('typescript');
require.extensions['.ts']=(m,file)=>m._compile(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {oracleRouterAdmin,oracleRouterMachine,encryptNmsSnmpCredential,mikrotikCollectorReceipt}=require('../app/lib/nms-snmp-secret.server.ts');
const {legacyPolicy}=require('../app/lib/mikrotik-workspace.ts');
class D1 {
 constructor(){this.sqlite=new DatabaseSync(':memory:');this.beforeFirst=null;this.beforeBatch=null;this.errors=[];}
 prepare(sql){const db=this;let args=[];const statement={bind(...a){args=a;return statement;},async first(column){try{if(db.beforeFirst){const hook=db.beforeFirst;if(hook(sql,args)!==false)db.beforeFirst=null;}const r=db.sqlite.prepare(sql).get(...args)??null;return column&&r?r[column]:r;}catch(e){db.errors.push(String(e));throw e;}},async all(){try{return {results:db.sqlite.prepare(sql).all(...args),meta:{changes:0},success:true};}catch(e){db.errors.push(String(e));throw e;}},async run(){try{const q=db.sqlite.prepare(sql),before=db.row('SELECT total_changes() AS n').n;const results=q.columns().length?q.all(...args):(q.run(...args),[]);return {results,success:true,meta:{changes:db.row('SELECT total_changes() AS n').n-before}};}catch(e){db.errors.push(String(e));throw e;}}};return statement;}
 async batch(rows){if(this.beforeBatch){const hook=this.beforeBatch;this.beforeBatch=null;hook();}this.exec('BEGIN');try{const result=[];for(const row of rows)result.push(await row.run());this.exec('COMMIT');return result;}catch(e){this.exec('ROLLBACK');throw e;}}
 exec(sql){this.sqlite.exec(sql);}row(sql,...args){return this.sqlite.prepare(sql).get(...args);}set(key,value){this.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,typeof value==='string'?value:JSON.stringify(value));}get(key){return this.row('SELECT value FROM settings WHERE key=?',key)?.value;}
}
const token='a'.repeat(64),generation='b'.repeat(64),registrationKey='nms.oracle.sync.registration.v1',grantKey=id=>'nms.oracle.sync.router.v1.'+id;
const hash=async(value)=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))).toString('hex');
async function fixture(){
 const db=new D1();db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);INSERT INTO staff VALUES(1,'admin',1);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);INSERT INTO erp_mikrotik_routers VALUES(11,1,1,2),(12,1,1,2),(13,1,1,2);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);INSERT INTO network_ingest_routers VALUES(101,11,1),(102,12,1),(103,13,1);
 CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);INSERT INTO mikrotik_managed_routers VALUES(11,'owner_standalone'),(12,'owner_standalone'),(13,'foreign');
 CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,config_json TEXT,PRIMARY KEY(tenant_id,router_id));
 CREATE TABLE nms_audit_logs(actor_staff_id INTEGER,action TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);`);
 db.set(registrationKey,{token_hash:await hash(token),generation});
 const env={DB:db,CACHE:{},PAYMENT_POLICY_MODE:'owner_standalone',NID_ENCRYPTION_KEY:'ab'.repeat(32)};
 return {db,env};
}
const candidate={host:'fixture-router.example.test',port:8728,transport:'api',username:'fixture-readonly',password:'fixture-only-password',read_only_confirmed:true};
const stage=(env,patch={},id=11)=>oracleRouterAdmin(env,1,{operation:'oracle_router_stage',router_id:id,...candidate,...patch});
const machine=(env,id=11,body,extra={})=>oracleRouterMachine(new Request('https://erp.example.test/api/nms/agent-config?collector=oracle-router&router_id='+id,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...extra},...(body?{body:JSON.stringify(body)}:{})}),env);
const result=async(p,status,db)=>{const r=await p,b=await r.json();assert.equal(r.status,status,JSON.stringify(b)+' '+JSON.stringify(db?.errors));assert.match(r.headers.get('cache-control'),/no-store/);return b;};
{
 const {db,env}=await fixture();await result(stage(env),200,db);
 const grant=JSON.parse(db.get(grantKey(11)));assert.equal(grant.tenant_id,'owner_standalone');assert.match(grant.ciphertext,/^v2\./);assert(!db.get(grantKey(11)).includes(candidate.password));
 const config=await result(machine(env),200,db);assert.deepEqual(config.credential,{username:candidate.username,password:candidate.password});assert.deepEqual(config.ip_binding,{enabled:false,cidrs:[]});
 assert.deepEqual((await result(machine(env,11,undefined,{'CF-Connecting-IP':'203.0.113.88'}),200)).credential,config.credential,'caller IP is not RouterID authentication');
 await result(stage(env,{},13),404);await result(machine(env,13),403);
 for(const [label,patch] of [['router',{binding:JSON.stringify([12,102,1,2])}],['transport',{transport:'api-ssl'}],['tenant',{tenant_id:'foreign'}]]){
  const id=label==='router'?12:11;db.set(grantKey(id),{...grant,...patch});const denied=await result(machine(env,id),label==='tenant'?403:503,db);assert.equal(denied.credential,undefined);
 }
 db.set(grantKey(11),grant);db.exec('UPDATE network_ingest_routers SET id=111 WHERE id=101');db.set(grantKey(11),{...grant,binding:JSON.stringify([11,111,1,2])});await result(machine(env),503);
 db.exec('UPDATE network_ingest_routers SET id=101 WHERE id=111');db.set(grantKey(11),grant);
 db.set(registrationKey,{token_hash:await hash(token),generation:'c'.repeat(64)});db.set(grantKey(11),{...grant,generation:'c'.repeat(64)});await result(machine(env),503);
 db.set(registrationKey,{token_hash:await hash(token),generation});db.set(grantKey(11),grant);
 // Baseline nms1 grants stay readable on the verified original binding.
 const legacy={...grant,ciphertext:await encryptNmsSnmpCredential({username:candidate.username,password:candidate.password},env.NID_ENCRYPTION_KEY)};delete legacy.tenant_id;
 db.set(grantKey(11),legacy);assert.deepEqual((await result(machine(env),200)).credential,config.credential);assert.equal(db.get(grantKey(11)),JSON.stringify(legacy),'legacy grant is not silently rewritten');
 db.set(grantKey(11),grant);const ack={revision:grant.revision,result:'passed',reason:'verified'};await result(machine(env,11,ack),200,db);assert.equal((await result(machine(env),200)).credential,undefined);
 const receipt=await mikrotikCollectorReceipt(db,11);assert.equal(receipt.state,'passed');assert.equal(await mikrotikCollectorReceipt(db,13),null);
 assert.equal(db.errors.length,0,JSON.stringify(db.errors));
}
for(const [label,mutate] of [
 ['grant revoked',db=>db.set(grantKey(11),{revoked:true})],
 ['registration replaced',db=>db.set(registrationKey,{token_hash:'c'.repeat(64),generation:'d'.repeat(64)})],
 ['tenant changed',db=>db.exec("UPDATE reseller_wallet_installation SET tenant_id='foreign'")],
 ['router moved',db=>db.exec('UPDATE erp_mikrotik_routers SET pop_id=3 WHERE id=11')],
 ['foreign owner',db=>db.exec("UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=11")],
 ['ambiguous telemetry',db=>db.exec('INSERT INTO network_ingest_routers VALUES(201,11,1)')],
 ['policy changed',db=>db.exec("INSERT INTO mikrotik_sync_policy VALUES('owner_standalone',11,'{}')")],
 ['collection paused',db=>db.set('network.collector.device.inventory.11','0')],
 ]){
 const {db,env}=await fixture();await result(stage(env),200,db);
 db.beforeFirst=(sql)=>{if(!sql.startsWith('SELECT 1 WHERE'))return false;mutate(db);return true;};
 const denied=await result(machine(env),409,db);assert.equal(denied.credential,undefined,label+' cannot release a credential after decryption');assert.equal(db.errors.length,0,JSON.stringify(db.errors));
}
{
 const {db,env}=await fixture();db.exec('INSERT INTO network_ingest_routers VALUES(201,11,1)');await result(stage(env),404);assert.equal(db.get(grantKey(11)),undefined);
}
{
 const {db,env}=await fixture(),policy=legacyPolicy([],false);policy.ipBinding={enabled:true,cidrs:['10.16.0.0/16']};
 const store=()=>db.sqlite.prepare('INSERT INTO mikrotik_sync_policy VALUES(?,?,?) ON CONFLICT(tenant_id,router_id) DO UPDATE SET config_json=excluded.config_json').run('owner_standalone',11,JSON.stringify(policy));store();
 await result(stage(env),409);await result(stage(env,{host:'192.0.2.1'}),409);
 await result(stage(env,{host:'10.16.0.9'}),200,db);const config=await result(machine(env),200);assert.deepEqual(config.ip_binding,policy.ipBinding);
 policy.ipBinding={enabled:true,cidrs:['10.17.0.0/16']};store();assert.equal((await result(machine(env),409)).credential,undefined);
 policy.ipBinding={enabled:false,cidrs:[]};store();await result(stage(env,{host:'2001:db8::8',transport:'api-ssl'}),200);await result(machine(env),200);
}
{
 const {db,env}=await fixture();db.beforeBatch=()=>db.exec("UPDATE staff SET role='staff' WHERE id=1");await result(stage(env),409,db);assert.equal(db.get(grantKey(11)),undefined,'final actor revocation blocks encrypted grant storage');
}
console.log('PASS actual Oracle Router API scope: new AES-256-GCM v2, unchanged nms1 reads, cross-router/tenant/transport/telemetry/generation rejection, eight post-decrypt races, ambiguous-link denial, final actor guard, optional saved destination binding, no caller-IP lock and redacted terminal receipts.');
