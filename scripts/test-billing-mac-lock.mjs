import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import * as logic from '../app/lib/pppoe-mac-lock.ts';
const require=createRequire(import.meta.url),ts=require('typescript');
const source=fs.readFileSync(new URL('../workers/app.ts',import.meta.url),'utf8');
const start=source.indexOf('type MacBinding='),end=source.indexOf('async function handleStaffConnectionControl',start);
assert.ok(start>=0&&end>start);
const src=source.slice(start,end);
const handler=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const fixtures={
 caller:'',active:[],old:[{id:77,caller_id:'02:00:00:12:00:34',last_seen_at:'2026-11-27T10:05:00Z'}],
 writes:[], audits:[], used:new Set(), allow:true, columns:['c17','c18'],branch:true,routerMode:'api_ssl',scope:12,writeUnconfirmed:false, failAudit:false,
};
function statement(sql,args=[]){return {
 bind(...values){return statement(sql,values);},
 async first(){if(sql.includes('SELECT trim'))return {username:'FIX-PPPOE',protocol:'pppoe'};if(sql.includes('SELECT COUNT'))return {n:1};if(sql.includes('password_ciphertext'))return {host:'example.test',port:8729,username:'fixture-operator',password_ciphertext:'fixture',timeout_seconds:5,connection_mode:fixtures.routerMode};throw Error(sql);},
 async all(){if(sql.includes('FROM network_pppoe_sessions')){assert.deepEqual(args,[12,31,'FIX-PPPOE']);return {results:fixtures.old};}throw Error(sql);},
 async run(){if(!sql.includes('erp_audit_logs'))throw Error(sql);if(fixtures.failAudit)return {meta:{changes:0}};
 if(sql.includes('approval_fingerprint')&&args[4]){if(fixtures.used.has(args[4]))return {meta:{changes:0}};fixtures.used.add(args[4]);}
 fixtures.audits.push(args);return {meta:{changes:1}};}
}}
const env={DB:{prepare:statement},NID_ENCRYPTION_KEY:'21'.repeat(32)};
const actor={staffId:5,role:'staff'};
const mapping={router_id:12,branch_id:2,pop_id:9};
const sb={...logic,Response,console,Date,crypto,TextEncoder,routerTextEncoder:new TextEncoder(),STAFF_CUSTOMER_SCOPE_SQL:'TRUE',setTimeout,clearTimeout,
 hasPermission:()=>fixtures.allow,networkBranchPopAllowed:async()=>fixtures.branch,linkedCustomerRouter:async()=>({...mapping,router_id:fixtures.scope}),
 listForStaff:async()=>({items:fixtures.columns.map(id=>({id,place:'column'}))}),mergeTable:async()=>({}),readListLayout:async()=>({}),tableSettings:async()=>({}),
 routerHostIsPublic:()=>true,decryptRouterPassword:async()=>'mock',withCustomerDispatch:async(_db,id,work)=>{assert.equal(id,31);return work();},
 connect:()=>({readable:{getReader:()=>({})},writable:{getWriter:()=>({})},close:async()=>{}}),RouterSentenceReader:class {},
 routerCommand:async(_wr,_reader,words)=>{
  if(words[0]==='/login')return [];
  if(words[0]==='/ppp/secret/print')return [{'.id':'*C1',name:'FIX-PPPOE',service:'pppoe','caller-id':fixtures.caller}];
  if(words[0]==='/ppp/active/print')return fixtures.active;
  if(words[0]==='/ppp/secret/set'){
   assert.equal(words[1],'=.id=*C1');fixtures.writes.push(words);
   fixtures.caller=words[2].slice('=caller-id='.length);
   if(fixtures.writeUnconfirmed)throw Error('unknown after router received it');return [];
  }
  throw Error('Unapproved operation '+words);
 }
};
const fn=vm.runInNewContext(handler+'\nhandleBillingMac',sb);
const run=async(input,user=actor,map=mapping)=>{const r=await fn(env,user,input,31,map);return [r.status,await r.json()];};
let r=await run({action:'mac-read'});assert.deepEqual(r,[200,{success:true,state:'unlocked',live_mac:null}]);assert.equal(fixtures.writes.length,0);
for(const [key,value,code] of [['allow',false,'NO_PERMISSION'],['columns',['c18'],'NO_PERMISSION'],['branch',false,'CUSTOMER_UNVERIFIED'],['routerMode','router_agent','MAC_AGENT_NOT_READY'],['scope',99,'CUSTOMER_UNVERIFIED']]){
 const old=fixtures[key];fixtures[key]=value;assert.equal((await run({action:'mac-read'}))[1].code,code);fixtures[key]=old;
}
const lock={action:'mac-lock',expected_state:'unlocked'};
const unlock={action:'mac-unlock',expected_state:'locked'};
const active={name:'FIX-PPPOE',service:'pppoe','session-id':'AA','caller-id':'02:00:00:99:00:AB'};
const before=await run(lock);assert.equal(before[1].code,'CONFIRM_LAST_SEEN');assert.equal(before[1].mac,'02:00:00:12:00:34');assert.equal(fixtures.writes.length,0);
const approval={action:'mac-confirm-last-seen',expected_state:'unlocked',confirmation:before[1].confirmation,expires:before[1].expires};
for(const [patch,who] of [[{confirmation:'0'.repeat(64)},actor],[{}, {...actor,staffId:8}],[{expires:1},actor]])assert.equal((await run({...approval,...patch},who))[1].code,'CONFIRMATION_EXPIRED');
fixtures.old[0].id++;
assert.equal((await run(approval))[1].code,'CONFIRMATION_EXPIRED');fixtures.old[0].id--;
fixtures.active=[active];
assert.equal((await run(approval))[1].code,'ROUTER_STATE_CHANGED');fixtures.active=[];
assert.equal(fixtures.writes.length,0);
assert.equal((await run(approval))[1].state,'locked');assert.equal(fixtures.caller,'02:00:00:12:00:34');
assert.equal((await run(unlock))[1].state,'unlocked');
const written=fixtures.writes.length;
assert.equal((await run(approval))[1].code,'WRITE_UNCONFIRMED');assert.equal(fixtures.writes.length,written);
fixtures.active=[active,active];assert.equal((await run(lock))[1].code,'SESSION_AMBIGUOUS');
fixtures.active=[active];fixtures.failAudit=true;assert.equal((await run(lock))[1].code,'WRITE_UNCONFIRMED');assert.equal(fixtures.writes.length,written);
fixtures.failAudit=false;assert.equal((await run(lock))[1].state,'locked');assert.equal(fixtures.caller,'02:00:00:99:00:AB');
fixtures.writeUnconfirmed=true;assert.equal((await run(unlock))[1].code,'WRITE_UNCONFIRMED');
console.log('PASS real handler with synthetic socket/DB: auth gates, scoped observation, fallback consent/no-replay, race, verified Lock/Unlock, no kick, no blind retry');
