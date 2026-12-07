import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readWorkspaceQueue,readSplitWorkspaceQueue} from '../app/lib/mikrotik-queue-read.server.ts';
const a=new DatabaseSync(':memory:'),b=new DatabaseSync(':memory:'),whole=new DatabaseSync(':memory:');
const business=`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT); INSERT INTO reseller_wallet_installation VALUES(1,'a'); CREATE TABLE customers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER); INSERT INTO customers VALUES(1,2,3),(2,2,4),(3,9,3),(4,NULL,NULL);`;
const network=`CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER); INSERT INTO erp_mikrotik_routers VALUES(1,2,3,1),(2,2,NULL,1),(3,NULL,NULL,1); CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT); CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY,router_id INTEGER,customer_id INTEGER,operation TEXT,status TEXT,attempt_count INTEGER,requested_at TEXT,last_error TEXT); CREATE TABLE mikrotik_sync_cancellations(tenant_id TEXT,router_id INTEGER,command_id INTEGER,PRIMARY KEY(tenant_id,router_id,command_id)); INSERT INTO mikrotik_agent_commands VALUES(1,1,1,'sync','pending',1,'a',NULL),(2,1,2,'sync','pending',1,'a',NULL),(3,1,3,'sync','failed',2,'a','error'),(4,1,99,'sync','pending',0,'a',NULL),(5,2,2,'sync','pending',0,'a',NULL),(6,3,4,'sync','pending',0,'a',NULL),(7,1,1,'sync','claimed',2,'a',NULL); INSERT INTO mikrotik_sync_cancellations VALUES('a',1,1),('b',1,7);`;
const view=`CREATE VIEW mikrotik_task_queue AS SELECT i.tenant_id,q.router_id,q.id,q.customer_id,q.operation,q.requested_at,q.attempt_count,q.last_error,CASE WHEN x.command_id IS NOT NULL THEN 'cancelled' ELSE q.status END AS status FROM mikrotik_agent_commands q JOIN reseller_wallet_installation i ON i.singleton=1 LEFT JOIN mikrotik_sync_cancellations x ON x.tenant_id=i.tenant_id AND x.router_id=q.router_id AND x.command_id=q.id;`;
a.exec(business);b.exec(network);whole.exec(business+network+view);
function wrap(db){return {prepare(sql){return {bind(...args){return {async all(){return {success:true,results:db.prepare(sql).all(...args).map(x=>({...x}))}},async first(){const r=db.prepare(sql).get(...args);return r?{...r}:null}}},async first(){const r=db.prepare(sql).get();return r?{...r}:null}}}}}
const ba=wrap(a),ne=wrap(b),legacy=wrap(whole);
const scope={tenant:'a',routerId:1,branchId:2,popId:3,head:false};
const verify=async(s,page=0)=>assert.deepEqual(await readSplitWorkspaceQueue(ba,ne,async()=>s,page),await readWorkspaceQueue(legacy,s.tenant,s.routerId,s.head,page));
await verify(scope);await verify({...scope,head:true});await verify({...scope,routerId:2,popId:null});await verify({...scope,routerId:3,branchId:null,popId:null});
const rows=await readSplitWorkspaceQueue(ba,ne,async()=>scope,0);assert.equal(rows[0].status,'claimed');assert.equal(rows[1].status,'cancelled');assert(!('customer_id' in rows[0]));
for(let i=100;i<610;i++){b.prepare('INSERT INTO mikrotik_agent_commands VALUES(?,1,1,\'sync\',\'pending\',0,\'a\',NULL)').run(i);whole.prepare('INSERT INTO mikrotik_agent_commands VALUES(?,1,1,\'sync\',\'pending\',0,\'a\',NULL)').run(i)}
await verify(scope,0);await verify(scope,1);await verify(scope,2);
await assert.rejects(readSplitWorkspaceQueue(ba,ne,async()=>({...scope,tenant:'b'}),0),/installation/);
await assert.rejects(readSplitWorkspaceQueue(ba,ne,async()=>({...scope,popId:4}),0),/router scope/);
b.exec("INSERT INTO mikrotik_managed_routers VALUES(1,'b')");await assert.rejects(readSplitWorkspaceQueue(ba,ne,async()=>scope,0),/router scope/);b.exec('DELETE FROM mikrotik_managed_routers');
let calls=0;await assert.rejects(readSplitWorkspaceQueue(ba,ne,async()=>({...scope,head:++calls===1}),0),/authorization changed/);
const changing={prepare(sql){const p=ne.prepare(sql);if(!sql.includes('FROM mikrotik_agent_commands'))return p;return {bind(...args){return {async all(){const r=await p.bind(...args).all();a.exec('UPDATE customers SET pop_id=4 WHERE id=1');return r}}}}}};
await assert.rejects(readSplitWorkspaceQueue(ba,changing,async()=>scope,0),/authorization changed/);
await assert.rejects(readSplitWorkspaceQueue(ba,ne,async()=>scope,-1),/Invalid queue page/);
console.log('PASS isolated split queue parity, cancellation, missing customer, head/branch/POP/null scope, pagination, tenant/router rejection, revocation and changed customer scope');
