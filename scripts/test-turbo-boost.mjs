// Execute on the Oracle self-hosted runner. No router, network, billing or Cloudflare calls.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const sqlite=new DatabaseSync(':memory:');
sqlite.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE staff(id INTEGER PRIMARY KEY,name,email,role,is_active);
CREATE TABLE hrm_staff_account_controls(staff_id,login_enabled,revoked_after_ms);
CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id);
CREATE TABLE settings(key PRIMARY KEY,value);
CREATE TABLE customers(id INTEGER PRIMARY KEY,name,username,package_id,monthly_bill,status,billing_status,updated_at,protocol_type,mikrotik_router_id,mikrotik_profile,expire_date,archived_at);
CREATE TABLE packages(id INTEGER PRIMARY KEY,name,price,mikrotik_router_id,mikrotik_profile_name,is_active);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,connection_mode,is_active,branch_id,pop_id);
CREATE TABLE customer_network_devices(customer_id,router_id,status);
CREATE TABLE mikrotik_router_connection_modes(router_id,mode_key,enabled);
CREATE TABLE mikrotik_ppp_profiles(router_id,profile_name,rate_limit);
CREATE TABLE customer_connection_control(customer_id INTEGER PRIMARY KEY,version,desired_state,sync_state,requested_pppoe_username);
CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY,router_id,customer_id,operation,force_password,status,last_error);
CREATE TABLE customer_audit_logs(id INTEGER PRIMARY KEY,customer_id,actor_staff_id,action,changes_json);
INSERT INTO staff VALUES(1,'Owner','owner@example.invalid','admin',1);
INSERT INTO customers VALUES(42,'Customer','pppoe42',1,500,'active','active','2026-11-30 10:00:00','pppoe',1,'base','2027-01-01',NULL);
INSERT INTO packages VALUES(1,'Base',500,1,'base',1),(2,'Fast',900,1,'fast',1);
INSERT INTO erp_mikrotik_routers VALUES(1,'router_agent',1,10,20);
INSERT INTO mikrotik_ppp_profiles VALUES(1,'base','10M/20M'),(1,'fast','20M/50M');
INSERT INTO customer_connection_control VALUES(42,7,'on','synced','pppoe42');`);
sqlite.exec(readFileSync('migrations/2026-12-01-turbo-boost.sql','utf8'));
let beforeWrite=null;
const DB={prepare(sql){const st=sqlite.prepare(sql);const wrap=(...values)=>({
 first:async()=>st.get(...values)||null,all:async()=>({results:st.all(...values)}),run:async()=>{beforeWrite?.(sql);return {meta:st.run(...values)}}
 });return {...wrap(),bind:wrap};},async batch(statements){sqlite.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
const actor={staffId:1,name:'Owner',email:'owner@example.invalid',role:'admin',permissions:['*']};
let feature=true,tenant='tenant-a';
const source=readFileSync('app/lib/turbo-boost.server.ts','utf8');
const scopeSource=stripTypeScriptTypes(readFileSync('app/lib/customer-branch-scope.server.ts','utf8')).replace('export const','const');
const getCustomer=()=>({...sqlite.prepare(`SELECT c.*,c.mikrotik_router_id AS router_id,p.name AS package_name,p.mikrotik_profile_name AS package_profile,
 ctrl.version AS control_version,ctrl.desired_state,ctrl.requested_pppoe_username AS control_username
 FROM customers c JOIN packages p ON p.id=c.package_id JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id WHERE c.id=42`).get(),username_count:1,conflicting_devices:0});
const sandbox={Response,crypto,console,Date,digestHex:async value=>createHash('sha256').update(value).digest('hex'),hasPermission:()=>true,currentStaffPermissions:async()=>['*'],canSchedule:()=>true,
 schedulerCustomer:async()=>getCustomer(),schedulerEligibility:()=>null,schedulerPackages:async()=>sqlite.prepare('SELECT * FROM packages').all(),schedulerSnapshotKey:async()=>'snapshot',schedulerSourceAccess:async()=>({allowed:true}),
 featureEnabled:async()=>feature,installationTenant:async()=>tenant};
// Load the real optional billing facade in its own module scope. This fixture
// has no expired-profile migration, so existing boost behavior must be unchanged.
const lifecycleSandbox={Response,crypto,console,Date,installationTenant:async()=>tenant};
const lifecycleSource=stripTypeScriptTypes(readFileSync('app/lib/expired-profile-lifecycle.server.ts','utf8').replace(/^import .*;\n/gm,'')).replaceAll('export async function','async function');
runInNewContext(lifecycleSource+'\nglobalThis.lifecycle={expiredProfileDelivery,acknowledgeExpiredProfile};',lifecycleSandbox);
Object.assign(sandbox,lifecycleSandbox.lifecycle);
const declarations=stripTypeScriptTypes(source.replace(/^import .*;\n/gm,'')).replaceAll('export async function','async function').replaceAll('export function','function');
runInNewContext(scopeSource+'\n'+declarations+'\nglobalThis.api={createTurboBoost,turboDeliveryProfile,acknowledgeTurboBoost,reconcileTurboBoosts,turboInvalidReason,turboFasterRate,turboRateFingerprint,cancelTurboBoost};',sandbox);
const agent=readFileSync('workers/lib/mikrotik-agent.ts','utf8');
const queueSource=agent.slice(agent.indexOf('export function prepareMikrotikAgentCommand('),agent.indexOf('export async function enqueueMikrotikAgentCommand('));
runInNewContext(stripTypeScriptTypes(queueSource).replace('export function','function')+'\nglobalThis.queue=prepareMikrotikAgentCommand;',sandbox);
const api=sandbox.api,queue=sandbox.queue,env={DB},id='TB-'+crypto.randomUUID();
assert.equal(api.turboFasterRate('10M/20M','20M/50M'),true);
assert.equal(api.turboFasterRate('10M/20M','5M/50M'),false);
assert.equal(api.turboFasterRate('10M/20M','0/0'),false);
assert.equal(api.turboFasterRate('10M','10000k'),false);
assert.equal(api.turboFasterRate('10M','20M 30M/30M 20M/20M 1/1'),true);
const input={id,customerId:42,packageId:2,minutes:10,snapshot:'snapshot'};
await api.createTurboBoost(env,actor,input,queue);
await api.createTurboBoost(env,actor,input,queue);
await assert.rejects(api.createTurboBoost(env,actor,{...input,minutes:15},queue),e=>e.status===409);
assert.equal(sqlite.prepare('SELECT count(*) n FROM customer_turbo_boosts').get().n,1,'request retry is idempotent');
assert.equal(sqlite.prepare('SELECT count(*) n FROM mikrotik_agent_commands').get().n,1,'one canonical queued command');
const billingBefore=sqlite.prepare('SELECT package_id,monthly_bill,expire_date,status,billing_status FROM customers WHERE id=42').get();
const lease=()=>sqlite.prepare('SELECT * FROM customer_turbo_boosts WHERE id=?').get(id);
assert.equal(lease().status,'queued');
assert.equal(await api.turboDeliveryProfile(env,getCustomer(),1,1,'base'),'fast');
await api.acknowledgeTurboBoost(env,1,{commandId:1,customerId:42,username:'pppoe42',profile:'base',profileSynced:true,enabled:true});
assert.equal(lease().status,'queued','wrong profile cannot verify a boost');
await api.acknowledgeTurboBoost(env,1,{commandId:1,customerId:42,username:'pppoe42',profile:'fast',profileSynced:false,enabled:true});
assert.equal(lease().status,'queued','warning cannot verify a boost');
await api.acknowledgeTurboBoost(env,1,{commandId:1,customerId:42,username:'pppoe42',profile:'fast',profileSynced:true,enabled:true});
assert.equal(lease().status,'active');
assert.throws(()=>sqlite.prepare('UPDATE customer_turbo_boosts SET expires_at_ms=expires_at_ms+1 WHERE id=?').run(id),/immutable/);
assert.throws(()=>sqlite.prepare('DELETE FROM customer_turbo_boosts WHERE id=?').run(id),/history/);
await assert.rejects(api.createTurboBoost(env,actor,{...input,id:'TB-'+crypto.randomUUID()},queue),e=>e.status===409);
tenant='tenant-b';assert.equal(await api.turboDeliveryProfile(env,getCustomer(),1,1,'base'),'base','cross-tenant lease ignored');tenant='tenant-a';
assert.match(api.turboInvalidReason(lease(),{...getCustomer(),control_version:8,desired_state:'off'},true),/Internet control/);
assert.match(api.turboInvalidReason(lease(),{...getCustomer(),package_id:2},true),/package/);
assert.match(api.turboInvalidReason(lease(),{...getCustomer(),router_id:2},true),/identity/);
assert.match(api.turboInvalidReason(lease(),getCustomer(),false),/switched off/);
sqlite.prepare("UPDATE mikrotik_agent_commands SET status='completed' WHERE id=1").run();
await api.reconcileTurboBoosts(env,queue,lease().expires_at_ms+1);
assert.equal(lease().status,'restoring');
assert.equal(sqlite.prepare("SELECT count(*) n FROM mikrotik_agent_commands WHERE status='pending'").get().n,1);
await api.reconcileTurboBoosts(env,queue,lease().expires_at_ms+2);
assert.equal(sqlite.prepare("SELECT count(*) n FROM mikrotik_agent_commands WHERE status='pending'").get().n,1,'restoration deduplicates pending command');
assert.equal(await api.turboDeliveryProfile(env,getCustomer(),1,2,'base'),'base');
await api.acknowledgeTurboBoost(env,1,{commandId:1,customerId:42,username:'pppoe42',profile:'base',profileSynced:true,enabled:true});
assert.equal(lease().status,'restoring','stale ACK cannot finish restoration');
await api.acknowledgeTurboBoost(env,1,{commandId:2,customerId:42,username:'pppoe42',profile:'base',profileSynced:true,enabled:true});
assert.equal(lease().status,'restored');
assert.deepEqual(sqlite.prepare('SELECT package_id,monthly_bill,expire_date,status,billing_status FROM customers WHERE id=42').get(),billingBefore,'billing and package fields untouched');
assert.ok(sqlite.prepare("SELECT count(*) n FROM customer_audit_logs WHERE action='turbo-boost-confirmed'").get().n>=2);
// A higher rate under the same profile name is still a different, unreviewed request.
sqlite.exec("UPDATE mikrotik_agent_commands SET status='completed'");
const rateId='TB-'+crypto.randomUUID(),rateLease=()=>sqlite.prepare('SELECT * FROM customer_turbo_boosts WHERE id=?').get(rateId);
await api.createTurboBoost(env,actor,{...input,id:rateId},queue);
const rateCommand=sqlite.prepare('SELECT max(id) id FROM mikrotik_agent_commands').get().id;
assert.equal(await api.turboDeliveryProfile(env,getCustomer(),1,rateCommand,'base'),'fast');
assert.equal(rateLease().rate_fingerprint.length,64);
assert.throws(()=>sqlite.prepare('UPDATE customer_turbo_boosts SET rate_fingerprint=? WHERE id=?').run('a'.repeat(64),rateId),/immutable/);
sqlite.prepare("UPDATE mikrotik_ppp_profiles SET rate_limit='25M/75M 30M/90M' WHERE profile_name='fast'").run();
assert.equal(await api.turboDeliveryProfile(env,getCustomer(),1,null,'base'),'base','rate fingerprint invalidates a renamed-in-place rate policy');
assert.match(rateLease().reason,/rates changed/);
sqlite.prepare("UPDATE mikrotik_agent_commands SET status='completed' WHERE id=?").run(rateCommand);
let retryNow=Date.now();
for(let attempt=1;attempt<=3;attempt++){
 await api.reconcileTurboBoosts(env,queue,retryNow);
 const pending=sqlite.prepare("SELECT id FROM mikrotik_agent_commands WHERE status='pending'").all();assert.equal(pending.length,1);
 assert.equal(await api.turboDeliveryProfile(env,getCustomer(),1,pending[0].id,'base',retryNow),'base');
 assert.equal(rateLease().restore_attempts,attempt);
 sqlite.prepare("UPDATE mikrotik_agent_commands SET status='failed' WHERE id=?").run(pending[0].id);
 await api.reconcileTurboBoosts(env,queue,retryNow+1000);
 assert.equal(sqlite.prepare("SELECT count(*) n FROM mikrotik_agent_commands WHERE status='pending'").get().n,0,'no immediate retry storm');
 retryNow+=300001;
}
await api.reconcileTurboBoosts(env,queue,retryNow);
assert.equal(sqlite.prepare("SELECT count(*) n FROM mikrotik_agent_commands WHERE status='pending'").get().n,0,'automatic restoration retries are bounded');
assert.match(rateLease().reason,/three deliveries/);
assert.equal(rateLease().status,'restoring','failed delivery is not falsely restored');
await api.cancelTurboBoost(env,actor,rateId,queue);
assert.equal(rateLease().restore_attempts,0,'explicit operator retry resets the bounded recovery cycle');
const retryCommand=sqlite.prepare("SELECT id FROM mikrotik_agent_commands WHERE status='pending'").get().id;
await api.turboDeliveryProfile(env,getCustomer(),1,retryCommand,'base');
await api.acknowledgeTurboBoost(env,1,{commandId:retryCommand,customerId:42,username:'pppoe42',profile:'base',profileSynced:true,enabled:true});
assert.equal(rateLease().status,'restored');
assert.deepEqual(sqlite.prepare('SELECT package_id,monthly_bill,expire_date,status,billing_status FROM customers WHERE id=42').get(),billingBefore);
// A final-write race must block the stale command, not just change the displayed state.
for(const race of ['rate','cancel','off']){
 sqlite.exec("UPDATE mikrotik_agent_commands SET status='completed'; UPDATE customer_connection_control SET version=7,desired_state='on'; UPDATE mikrotik_ppp_profiles SET rate_limit='20M/50M' WHERE profile_name='fast'");
 const raceId='TB-'+crypto.randomUUID();await api.createTurboBoost(env,actor,{...input,id:raceId},queue);
 const command=sqlite.prepare("SELECT id FROM mikrotik_agent_commands WHERE status='pending'").get().id;
 beforeWrite=sql=>{if(!sql.startsWith('UPDATE customer_turbo_boosts SET boost_command_id='))return;beforeWrite=null;
  if(race==='rate')sqlite.exec("UPDATE mikrotik_ppp_profiles SET rate_limit='30M/80M' WHERE profile_name='fast'");
  if(race==='cancel')sqlite.prepare("UPDATE customer_turbo_boosts SET status='restoring' WHERE id=?").run(raceId);
  if(race==='off')sqlite.exec("UPDATE customer_connection_control SET version=8,desired_state='off'");
 };
 assert.equal(await api.turboDeliveryProfile(env,getCustomer(),1,command,'base'),null,race+' final-write race blocks the delivery payload');
 assert.equal(sqlite.prepare('SELECT boost_command_id FROM customer_turbo_boosts WHERE id=?').get(raceId).boost_command_id,null);
 beforeWrite=null;await api.cancelTurboBoost(env,actor,raceId,queue);
 assert.equal(await api.turboDeliveryProfile(env,getCustomer(),1,command,'base'),'base');
 await api.acknowledgeTurboBoost(env,1,{commandId:command,customerId:42,username:'pppoe42',profile:'base',profileSynced:true,enabled:race!=='off'});
 assert.equal(sqlite.prepare('SELECT status FROM customer_turbo_boosts WHERE id=?').get(raceId).status,'restored');
}
// Optional migration must not interrupt a canonical command on an older installation.
const oldDB={prepare:sql=>sql.includes('sqlite_master')?{first:async()=>({n:0})}:{bind:()=>({first:async()=>{throw Error('D1_ERROR: no such table: customer_turbo_boosts');}})}};
assert.equal(await api.turboDeliveryProfile({DB:oldDB},getCustomer(),1,3,'base'),'base');
console.log('Turbo Boost: immutable request/rate fingerprints, final-write race fencing, no billing mutation, verified ACK and bounded restoration retries');
