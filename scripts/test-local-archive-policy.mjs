import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {runInNewContext} from "node:vm";
import ts from "typescript";
const agent=readFileSync("packages/portable-log-agent/agent.mjs","utf8");
const reserve=Function("fs","path","dir","cfg","extra",agent.slice(agent.indexOf("async function segments()"),agent.indexOf("let flushWork=null;"))+"return reserve(extra)");
const MiB=1024*1024,now=Date.now();
function archive(age,id){const t=now-age*86400000;return "log-"+new Date(t).toISOString().slice(0,10)+"-"+t+"-00000000-0000-4000-8000-"+String(id).padStart(12,"0")+".jsonl.gz"}
function volume(free,options={}){
  const oldest=archive(1200,1),second=archive(600,2),recent=archive(1,3),active=recent+".tmp",backup="backup.tar.gz",sym=archive(1300,4);
  const files=new Map([oldest,second,recent,active,backup,sym].map(n=>[n,16*MiB])),deleted=[];
  const fs={async readdir(){return [...files.keys()].reverse()},async lstat(f){const name=path.basename(f);return {size:files.get(name),isFile:()=>true,isSymbolicLink:()=>name===sym}},async statfs(){return {blocks:BigInt(1000*MiB),bsize:1n,bavail:BigInt(free)}},async unlink(f){const n=path.basename(f);assert.ok([oldest,second,recent].includes(n));if(!options.noReclaim)free+=files.get(n);files.delete(n);deleted.push(n)}};
  return {go:(policy,extra=0)=>reserve(fs,path,"/fixture",policy,extra),oldest,second,recent,deleted};
}
const standard={threshold:90,cap:1000*MiB,days:1095,purge:true};
let d=volume(500*MiB);assert.ok(await d.go(standard));assert.deepEqual(d.deleted,[d.oldest]);
d=volume(500*MiB);assert.ok(await d.go({...standard,days:null}));assert.deepEqual(d.deleted,[]);
d=volume(100*MiB);assert.ok(await d.go({...standard,days:null,purge:false}));assert.deepEqual(d.deleted,[d.oldest,d.second]);
d=volume(500*MiB);assert.ok(await d.go({...standard,days:null,cap:40*MiB,purge:false}));assert.deepEqual(d.deleted,[d.oldest]);
d=volume(150*MiB);assert.ok(await d.go({...standard,days:null,threshold:85},MiB));assert.deepEqual(d.deleted,[d.oldest,d.second]);
d=volume(80*MiB,{noReclaim:true});assert.equal(await d.go({...standard,days:null}),false);assert.deepEqual(d.deleted,[d.oldest,d.second,d.recent]);
d=volume(500*MiB);assert.ok(await d.go({...standard,days:548}));assert.deepEqual(d.deleted,[d.oldest,d.second]);
d=volume(500*MiB);assert.ok(await d.go({...standard,days:730}));assert.deepEqual(d.deleted,[d.oldest]);
function moduleFrom(file,deps={}){
 const code=ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,exports={};
 runInNewContext(code,{exports,require:k=>deps[k],crypto,Request,Response,URL,TextEncoder,TextDecoder});return exports;
}
const policies=moduleFrom("app/lib/local-archive-policy.ts");
const {logControlAction,logControlLoader}=moduleFrom("app/lib/tenant-log-control.server.ts",{"./local-archive-policy":policies,"./auth.server":{getStaffSession:async()=>({staffId:1,role:"admin"}),isSameOrigin:()=>true}});
const sql=new DatabaseSync(":memory:");sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);");
for(const p of ["2026-11-29-tenant-log-control.sql","2026-11-30_btrc_local_archive_policy.sql"])sql.exec(readFileSync("migrations/"+p,"utf8"));
const db={prepare(q){const stmt=sql.prepare(q);let args=[];return{bind(...v){args=v;return this},async first(){return stmt.get(...args)},async all(){return {results:stmt.all(...args)}},async run(){return {meta:stmt.run(...args)}}}},async batch(items){sql.exec("BEGIN");try{const results=[];for(const s of items)results.push(await s.run());sql.exec("COMMIT");return results}catch(e){sql.exec("ROLLBACK");throw e}}};
const context={cloudflare:{env:{DB:db,PAYMENT_POLICY_MODE:"owner_standalone"}}};
const get=async()=>await(await logControlLoader({context,request:new Request("https://erp.invalid/api/dnsb-collectors?suite=logs")})).json();
const change=(op,data,token)=>logControlAction({context,request:new Request("https://erp.invalid/api/dnsb-collectors?op="+op,{method:"POST",headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(data)})});
const initial=await get();assert.equal(initial.settings.retention_days,1095);assert.equal(initial.settings.disk_threshold_percent,90);
const newSettings={...initial.settings,retention_mode:"lifetime",local_btrc_disk_log_enabled:1,disk_threshold_percent:85};
assert.equal((await change("settings",newSettings)).status,200);assert.equal((await get()).settings.retention_mode,"lifetime");
assert.equal((await change("settings",{...newSettings,disk_threshold_percent:101})).status,400);
const token="a".repeat(64),hash=Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))).toString("hex");
sql.prepare("INSERT INTO tenant_log_servers(id,tenant_id,server_name,os_type,connection_mode,listen_bind_ip,syslog_port,query_api_port,pairing_tag_token_encrypted,pairing_token_digest,priority_role,max_storage_gb,retention_days) VALUES('s','owner_standalone','Collector','ubuntu_linux','local_lan','127.0.0.1',5514,8000,'fixture',?,'primary',10,90)").run(hash);
const beat={id:"s",applied_config_version:1,status:"online",archive_policy_version:2};
const reply=await(await change("heartbeat",beat,token)).json();assert.equal(reply.archive_policy.retention_mode,"lifetime");assert.equal(reply.archive_policy.disk_threshold_percent,85);
const legacy=await(await change("heartbeat",{...beat,archive_policy_version:1},token)).json();assert.ok(legacy.agent_upgrade_required);assert.equal(legacy.settings.local_btrc_disk_log_enabled,0);
const current=(await get()).servers[0],custom={...current,retention_days:30,retention_mode:"custom",disk_threshold_percent:88};
assert.equal((await change("configure",custom)).status,200);assert.equal((await change("configure",{...custom,retention_days:1})).status,409);
assert.equal((await(await change("heartbeat",beat,token)).json()).archive_policy.retention_days,30);
console.log("PASS retention presets, lifetime, thresholds, physical free-space checks, unchanged backup and active files, isolated configuration, stale revision and old-agent safeguards.");

await import("./test-collector-dual-mode.mjs");
