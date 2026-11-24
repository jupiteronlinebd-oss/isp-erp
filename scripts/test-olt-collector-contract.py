#!/usr/bin/env python3
"""Static compatibility checks for the optional LAN OLT SNMP collector and Worker receiver.
No network calls, secrets, production database, or device changes.
"""
from pathlib import Path

collector = Path("scripts/olt-snmp-readonly-collector.mjs").read_text()
receiver = Path("app/routes/api.olt-collector.tsx").read_text()
assert 'endpoint.protocol !== "https:"' in collector
assert 'endpoint.pathname !== "/api/olt/collector"' in collector
assert 'OLT_COLLECTOR_TOKEN' in collector and 'OLT_COLLECTOR_TOKEN' in receiver
assert 'snmp.createSession' in collector and 'snmp.createV3Session' in collector
assert 'snmp.set(' not in collector and 'session.set(' not in collector
assert 'process.on("SIGTERM"' in collector and 'process.on("SIGINT"' in collector
assert 'Number.isSafeInteger(port) || port < 1 || port > 65535' in collector
assert 'typeof olt.host !== "string"' in collector
assert '["up", "down", "degraded", "unknown"]' in collector
assert '["up", "down", "degraded", "unknown"]' in receiver
assert '["online", "offline", "los", "unknown"]' in collector
assert '["online", "offline", "los", "unknown"]' in receiver
assert 'reading >= -80 && reading <= 25' in collector
assert 'value >= -80 && value <= 25' in receiver
assert 'validKey(row.key)' in collector
assert 'itemKey(r.key)' in receiver
assert 'rows.slice(i, i + 100)' in collector
assert 'data.readings.length > 150' in receiver
assert 'source_timestamp: timestamp' in collector
assert 'safeSecretEqual(auth[1], expected)' in receiver
assert 'ON CONFLICT(device_id) DO UPDATE' in receiver
print("OLT collector/receiver compatibility checks passed")

# Exercise the shared transport with synthetic HTTP responses only, no network.
import subprocess
subprocess.run(["node", "--input-type=module", "-e", r"""
import assert from 'node:assert/strict';
import {deliverSnmpBatch,resolveSnmpPaths,collectSnmpPaths} from './scripts/snmp-collector-delivery.mjs';
const token='x'.repeat(32), stamp='2026-11-24T00:00:00.000Z';
const batch={device_id:7,snmp_version:'v2c',source_timestamp:stamp,readings:[{key:'fixture'}]};
const url='https://erp.jupiterbd.net/api/olt/collector';
const calls=[], delays=[];
const response=(value,status=200)=>new Response(JSON.stringify(value),{status});
const ack={success:true,device_id:7,accepted:1,timestamp:stamp};
await deliverSnmpBatch(url,token,batch,{
  fetcher:async (u,o)=>{calls.push(o);return calls.length===1?response({},503):response(ack)},
  pause:async ms=>delays.push(ms)
});
assert.equal(calls.length,2);
assert.equal(calls[0].body,calls[1].body);
assert.equal(calls[0].redirect,'error');
assert.deepEqual(delays,[1000]);
for(const bad of [{...ack,accepted:0},{...ack,device_id:8},{...ack,timestamp:'wrong'},{success:false}]){
  let n=0;await assert.rejects(deliverSnmpBatch(url,token,batch,{fetcher:async()=>{n++;return response(bad)},pause:async()=>{}}));assert.equal(n,1);
}
for(const status of [401,403,422]) {
  let n=0;await assert.rejects(deliverSnmpBatch(url,token,batch,{fetcher:async()=>{n++;return response({},status)},pause:async()=>{}}));assert.equal(n,1);
}
let attempts=0;await assert.rejects(deliverSnmpBatch(url,token,batch,{fetcher:async()=>{attempts++;throw Error('offline')},pause:async()=>{}}));assert.equal(attempts,3);
const sw={device_id:7,source_timestamp:stamp,ports:[{}]};
await deliverSnmpBatch('https://erp.jupiterbd.net/api/switch/collector',token,sw,{fetcher:async()=>response({success:true,device_id:7,accepted:1,source_timestamp:stamp})});
await assert.rejects(deliverSnmpBatch('https://user:pass@erp.jupiterbd.net/api/olt/collector',token,batch,{fetcher:async()=>assert.fail('unexpected fetch')}));

const privatePath={mode:'private',host:'10.44.0.2',port:161};
const natPath={mode:'dst_nat',host:'8.8.8.8',port:1161};
const d={host:natPath.host,port:natPath.port,expected_sys_name:'fixture',
 expected_sys_object_id:'1.3.6.1.4.1.99999',access_paths:[natPath,privatePath]};
assert.equal(resolveSnmpPaths({host:'10.1.0.2'},'v2c')[0].mode,'legacy');
assert.equal(resolveSnmpPaths(d,'v3').length,2);
assert.throws(()=>resolveSnmpPaths(d,'v2c'));
assert.throws(()=>resolveSnmpPaths({...d,expected_sys_name:''},'v3'));
assert.throws(()=>resolveSnmpPaths({...d,access_paths:[natPath,natPath]},'v3'));
assert.throws(()=>resolveSnmpPaths({...d,access_paths:[natPath,{...privatePath,host:'1.1.1.1'}]},'v3'));
let opened=[],closed=[],collected=[];
function session(path,kind){
 opened.push(path.mode);
 return {
   get(oids,cb){
     if(kind==='timeout'&&path.mode==='dst_nat'){cb(Object.assign(Error('offline'),{name:'RequestTimedOutError'}));return;}
     if(kind==='auth'){cb(Error('auth denied'));return;}
     cb(null,[{oid:oids[0],value:Buffer.from(kind==='wrong'?'other':'fixture')},
       {oid:oids[1],value:'1.3.6.1.4.1.99999'}]);
   },
   close(){closed.push(path.mode);}
 };
}
const result=await collectSnmpPaths(d,'v3',p=>session(p,'timeout'),async()=>{collected.push('sample');return [1]},()=>false);
assert.equal(result.mode,'private');
assert.deepEqual(opened,['dst_nat','private']);assert.deepEqual(closed,opened);assert.deepEqual(collected,['sample']);
for(const [kind,message] of [['wrong',/identity mismatch/],['auth',/auth denied/]]){
 opened=[];closed=[];
 await assert.rejects(collectSnmpPaths(d,'v3',p=>session(p,kind),async()=>assert.fail('unexpected poll'),()=>false),message);
 assert.deepEqual(opened,['dst_nat']);assert.deepEqual(closed,opened);
}
opened=[];closed=[];
const ok=await collectSnmpPaths(d,'v3',p=>session(p,'ok'),async()=>[2],()=>false);
assert.equal(ok.mode,'dst_nat');assert.deepEqual(opened,['dst_nat']);assert.deepEqual(closed,opened);
"""],check=True)
print("Synthetic SNMP shared delivery retry and ACK checks passed")
