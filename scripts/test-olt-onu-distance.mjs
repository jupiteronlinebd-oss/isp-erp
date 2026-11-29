import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
const source=readFileSync('app/routes/api.olt-collector.tsx','utf8');
const sandbox={exports:{},require:()=>({safeSecretEqual:(a,b)=>a===b}),Response,Request,Date};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,sandbox);
let batch;
const DB={prepare(sql){return {bind(...params){return {sql,params,first:async()=>({id:1,vendor:'test',host:'olt.test'})}}}},async batch(rows){batch=rows}};
const token='t'.repeat(40);
function ingest(reading){
 const data={source_timestamp:new Date().toISOString(),snmp_version:'v3',device_id:1,readings:[{type:'onu',key:'1',pon_key:'2',status:'online',rx_power_dbm:-21,...reading}]};
 return sandbox.exports.action({request:new Request('https://fixture.invalid/api/olt/collector',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(data)}),context:{cloudflare:{env:{DB,OLT_COLLECTOR_TOKEN:token}}}});
}
for(const n of [0,1725,200000,null]){
 assert.equal((await ingest({distance_m:n})).status,200);
 assert.equal(JSON.parse(batch.at(-1).params[7]).distance_m,n);
}
for(const x of [-5,200001,"12",1.5])assert.equal((await ingest({distance_m:x})).status,422);
assert.equal((await ingest({type:'pon',status:'up',distance_m:100})).status,422);
console.log('ONU measured distances, unknown values and receiver bounds passed');
