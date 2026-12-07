import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {prepareLegacyRouterTraffic,readSplitRouterTraffic} from '../app/lib/mikrotik-traffic-read.server.ts';
function database(){
  const sql=new DatabaseSync(':memory:');
  const db={sql,prepare(query){let args=[];const p={bind(...v){args=v;return p;},async all(){return {success:true,results:sql.prepare(query).all(...args)};},async first(){return sql.prepare(query).get(...args)??null;}};return p;},async batch(statements){return Promise.all(statements.map(s=>s.all()));}};
  return db;
}
const ownerSql=`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT); INSERT INTO reseller_wallet_installation VALUES(1,'isp-a');`;
const networkSql=`CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
INSERT INTO erp_mikrotik_routers VALUES(1,5,6,1),(2,8,9,1),(3,NULL,NULL,1),(4,5,NULL,0);
INSERT INTO network_ingest_routers VALUES(11,1,1),(12,1,1),(13,1,0),(21,2,1),(41,4,1);
INSERT INTO mikrotik_managed_routers VALUES(1,'isp-a'),(2,'isp-b');`;
const sampleSql=`CREATE TABLE network_traffic_samples(id INTEGER PRIMARY KEY,router_id INTEGER,interface_name TEXT,rx_bps REAL,tx_bps REAL,source_timestamp TEXT,received_at TEXT);
INSERT INTO network_traffic_samples VALUES(1,11,'aggregate',10,20,datetime('now','-80 seconds'),datetime('now','-80 seconds')),
(2,12,'aggregate',30,40,datetime('now','-50 seconds'),datetime('now','-50 seconds')),
(3,13,'aggregate',900,900,datetime('now','-20 seconds'),datetime('now','-20 seconds')),
(4,21,'aggregate',800,800,datetime('now','-15 seconds'),datetime('now','-15 seconds')),
(5,11,'ether1',700,700,datetime('now','-5 seconds'),datetime('now','-5 seconds')),
(6,11,'aggregate',50,60,datetime('now','-25 minutes'),datetime('now','-25 minutes')),
(7,11,'aggregate',70,80,datetime('now','-2 hours'),datetime('now','-2 hours')),
(8,11,'aggregate',-1,90,datetime('now','-10 minutes'),datetime('now','-10 minutes')),
(9,11,'aggregate',100,110,datetime('now','-2 seconds'),datetime('now','-1 hour')),
(10,11,'aggregate',120,130,datetime('now','+1 hour'),datetime('now'));`;
const old=database(),business=database(),network=database(),bandwidth=database();
old.sql.exec(ownerSql+networkSql+sampleSql);business.sql.exec(ownerSql);network.sql.exec(networkSql);bandwidth.sql.exec(sampleSql);
const scope={tenant:'isp-a',staffId:1,routerId:1,branchId:5,popId:6};
const auth=async()=>({...scope});
const run=()=>readSplitRouterTraffic(business,network,bandwidth,auth);
const [latest,history]=prepareLegacyRouterTraffic(old,scope.tenant,scope.routerId);
const legacy={traffic:await latest.first(),history:(await history.all()).results.reverse()};
assert.deepEqual(await run(),legacy);
assert.equal(legacy.traffic.rx_bps,30);
assert.deepEqual(legacy.history.map(r=>r.rx_bps),[50,10,30,100]);
assert.deepEqual(await readSplitRouterTraffic(business,network,bandwidth,async()=>({...scope,routerId:3,branchId:null,popId:null})),{traffic:null,history:[]});
await assert.rejects(readSplitRouterTraffic(business,network,bandwidth,async()=>({...scope,routerId:2,branchId:8,popId:9})),/scope/);
await assert.rejects(readSplitRouterTraffic(business,network,bandwidth,async()=>({...scope,routerId:4,popId:null})),/scope/);
await assert.rejects(readSplitRouterTraffic(business,network,bandwidth,async()=>({...scope,tenant:'isp-b'})),/installation/);
await assert.rejects(readSplitRouterTraffic(business,network,bandwidth,async()=>({...scope,staffId:0})),/Invalid/);
await assert.rejects(readSplitRouterTraffic(business,network,bandwidth,async()=>({...scope,popId:7})),/scope/);
let calls=0;await assert.rejects(readSplitRouterTraffic(business,network,bandwidth,async()=>({...scope,staffId:++calls})),/authorization changed/);
const batch=bandwidth.batch;
bandwidth.batch=async statements=>{const rows=await batch(statements);network.sql.exec('UPDATE network_ingest_routers SET is_active=0 WHERE id=12');return rows;};
await assert.rejects(run(),/authorization changed/);
network.sql.exec('UPDATE network_ingest_routers SET is_active=1 WHERE id=12');
bandwidth.batch=async statements=>{const rows=await batch(statements);network.sql.exec('UPDATE erp_mikrotik_routers SET pop_id=7 WHERE id=1');return rows;};
await assert.rejects(run(),/scope/);
network.sql.exec('UPDATE erp_mikrotik_routers SET pop_id=6 WHERE id=1');
bandwidth.batch=async()=>[{success:true,results:[]}];await assert.rejects(run(),/Incomplete/);bandwidth.batch=batch;
for(let i=100;i<164;i++)network.sql.prepare('INSERT INTO network_ingest_routers VALUES(?,1,1)').run(i);
await assert.rejects(run(),/bound/);
assert.equal(bandwidth.sql.prepare('SELECT COUNT(*) AS n FROM network_traffic_samples').get().n,10);
for(const d of [old,business,network,bandwidth])d.sql.close();
console.log('PASS: legacy/split traffic, active mapping, freshness, no fabricated data, tenant/branch/POP, authorization and mapping races, incomplete batch, sender bounds, read-only parity');
