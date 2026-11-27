import assert from "node:assert/strict";
import {collectSystemHealth,readScheduledSystemHealth,runScheduledSystemHealth,systemUpdateMasterLink} from "../app/lib/system-health.server.mjs";
async function runHealthTests(collect,readScheduled,scheduled,assert){
 const now=new Date("2026-11-27T01:00:00Z"),seen=[];
 let logged;
 const db={prepare(sql){seen.push(sql);return {first:async()=>sql==="SELECT 1 AS ok"?{ok:1}:{status:"success",completed_at:"2026-11-27 00:30:00",storage_key:"PRIVATE-BACKUP"},all:async()=>({results:[{level:"ERROR",message:"SECRET-LOG"},{level:"warning"},...Array.from({length:199},()=>({level:"info"}))]})}}};
 const storage=async()=>({d1_bytes:80,d1_quota_bytes:100,d1_usage_percent:80});
 let n=0;const check=(ok,msg)=>{assert(ok,msg);n++};
 const report=await collect(db,storage,now);
 check(report.database.status==="responding","database probe failed");
 check(report.logs.sampled===200&&report.logs.errors===1&&report.logs.warnings===1&&report.logs.truncated,"bounded log sample incorrect");
 check(report.backup.status==="success"&&report.backup.completedAt==="2026-11-27T00:30:00.000Z","backup history incorrect");
 check(report.storage.status==="recorded-warning","storage threshold incorrect");
 check(!JSON.stringify(report).includes("SECRET-LOG")&&!JSON.stringify(report).includes("PRIVATE-BACKUP"),"sensitive field leaked");
 const missing=await collect({prepare(){throw Error("private error")}},storage,now);
 check(missing.database.status==="failed"&&missing.logs.status==="unknown"&&missing.backup.status==="unknown","DB failure incorrectly reports healthy");
 const empty=await collect({prepare(sql){return {first:async()=>sql==="SELECT 1 AS ok"?{ok:1}:null,all:async()=>({results:[]})}}},async()=>({d1_usage_percent:70}),now);
 check(empty.logs.status==="no-records"&&empty.backup.status==="no-records"&&empty.storage.status==="unknown","missing evidence mislabeled");
 const cache={put:async(key,val,options)=>{check(key==="erp:system-health:latest:v1"&&options.expirationTtl===10800,"invalid cache key or TTL");logged=JSON.parse(val)},get:async()=>logged};
 const offHour=await scheduled({DB:db,CACHE:cache},storage,new Date("2026-11-27T01:05:00Z"));
 check(offHour.ran===false&&logged===undefined,"ran outside hourly slot");
 const ran=await scheduled({DB:db,CACHE:cache},storage,now);
 check(ran.ran&&ran.stored&&logged.source==="hourly-cron","scheduled snapshot missing");
 check(Object.keys(logged).length===4&&!JSON.stringify(logged).includes("SECRET-LOG"),"cache has unexpected evidence");
 check((await readScheduled(cache,now))?.databaseStatus==="responding","current scheduled evidence rejected");
 check(await readScheduled(cache,new Date("2026-11-27T03:05:00Z"))===null,"stale evidence accepted");
 check(await readScheduled(cache,new Date("2026-11-27T00:59:00Z"))===null,"future evidence accepted");
 check(await readScheduled({get:async()=>({...logged,source:"manual"})},now)===null,"untrusted source accepted");
 check((await scheduled({DB:db,CACHE:{put:async()=>{throw Error("private")}}},storage,now)).stored===false,"cache failure mislabeled");
 check(seen.every(sql=>/^SELECT /.test(sql)),"unexpected business-data write");
 return n;
}
console.log("System health probe checks passed:",await runHealthTests(collectSystemHealth,readScheduledSystemHealth,runScheduledSystemHealth,assert.ok));

function runMasterLinkTests(link,assert){
 let n=0;const check=(value,msg)=>{assert(value,msg);n++};
 const own="https://erp.example.test",master="https://recovery.example.test";
 check(link(master,own)===master+"/system-update","configured recovery link failed");
 for(const bad of [undefined,"",own,"https://erp.jupiterbd.net","https://bill.jupiterbd.net","https://portal.jupiterbd.net","http://recovery.example.test",master+"/",master+"?token=secret",master+"#x",master+":444","https://user@recovery.example.test","javascript:alert(1)","https://127.0.0.1","https://recovery.workers.dev","https://recovery.pages.dev",master+"\n","https://Recovery.example.test","https://recovery..example.test"]){
   check(link(bad,own)===null,"unsafe or unconfigured origin accepted");
 }
 return n;
}
console.log("System Update navigation checks passed:",runMasterLinkTests(systemUpdateMasterLink,assert.ok));
