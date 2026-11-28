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
assert 'parseOltOpticalDbm(value, column.scale)' in collector
assert 'reading !== null' in collector
assert 'column.encoding === "hex" ? null' in collector
assert 'Buffer.isBuffer(entry.value) ? entry.value.toString("utf8") : entry.value' in collector
assert 'value >= -80 && value <= 25' in receiver
assert 'validKey(row.key)' in collector
assert 'itemKey(r.key)' in receiver
assert 'rows.slice(i, i + 100)' in collector
assert 'data.readings.length > 150' in receiver
assert 'source_timestamp: timestamp' in collector
assert 'safeSecretEqual(auth[1], expected)' in receiver
assert 'ON CONFLICT(device_id) DO UPDATE' in receiver
assert collector.index("assertUniqueSnmpItemKeys(rows)") < collector.index("await submit(olt, rows, new Date().toISOString(), spool)")
assert "await walkSnmpColumn(session,oid" in collector
switch_collector = Path("scripts/switch-snmp-readonly-collector.mjs").read_text()
assert "return walkSnmpColumn(session,oid" in switch_collector
assert "previousSample?.name===name" in switch_collector
assert "performance.now()" in switch_collector
assert "previous.delete(key)" in switch_collector
assert "calculateSnmpRateBps(rx,prev?.rx,elapsed,maxGap)" in switch_collector
assert "boundedSwitchIndexes(columns.ifName,columns.ifDescr)" in switch_collector
assert "if(ports.length>=450)break" not in switch_collector
assert "ports.slice(i,i+80)" in switch_collector
assert "openSwitchSnmpSession(snmp,device,path,credential)" in switch_collector
assert "openSwitchSnmpSession(snmp,sync.device,path,sync.credential)" in switch_collector
assert "snmp_version:version" in switch_collector
print("OLT collector/receiver compatibility checks passed")

# Exercise the shared transport with synthetic HTTP responses only, no network.
import subprocess
subprocess.run(["node", "--input-type=module", "-e", r"""
import assert from 'node:assert/strict';
import {deliverSnmpBatch,resolveSnmpPaths,collectSnmpPaths,pullOracleSnmpConfig,ackOracleSnmpConfig,verifyOracleSnmpConfig,oracleCollectionGuard,walkSnmpColumn,assertUniqueSnmpItemKeys,parseOltOpticalDbm,parseSnmpUint32,parseSnmpCounter64,calculateSnmpRateBps,boundedSwitchIndexes,switchSnmpVersion,openSwitchSnmpSession} from './scripts/snmp-collector-delivery.mjs';
// Poll more than the former 450-port cutoff without truncating, and reject
// oversized combined columns before the collector starts sending chunks.
const names=new Map(Array.from({length:600},(_,i)=>[600-i,'port']));
const descriptions=new Map([[1,'duplicate'],[601,'extra'],[1000,'extra']]);
const complete=boundedSwitchIndexes(names,descriptions);
assert.equal(complete.length,602);
assert.deepEqual(complete.slice(-3),[600,601,1000]);
assert.equal(boundedSwitchIndexes(new Map(Array.from({length:1000},(_,i)=>[i+1,'p'])),new Map()).length,1000);
assert.throws(()=>boundedSwitchIndexes(new Map(Array.from({length:1000},(_,i)=>[i+1,'p'])),new Map([[1001,'extra']])),/sample limit/);
// Reject coercion of invalid optical readings/scales to a false 0 dBm.
for(const invalid of [null,undefined,false,true,[],{},'', ' ', '0x10','0b10','NaN','Infinity','-Infinity','-20 dBm','1e-2',NaN,Infinity])
 assert.equal(parseOltOpticalDbm(invalid,0.01),null);
for(const invalid of [null,false,true,[],{},'', ' ', '0x10',0,-0,'0','-0','1e-999',NaN,Infinity])
 assert.equal(parseOltOpticalDbm('-2000',invalid),null);
assert.equal(parseOltOpticalDbm('-2000',0.01),-20);
assert.equal(parseOltOpticalDbm(' 2000 ','-1e-2'),-20);
assert.equal(parseOltOpticalDbm('0',0.01),0);
assert.equal(parseOltOpticalDbm(-20.1236),-20.124);
assert.equal(parseOltOpticalDbm('-80'),-80);
assert.equal(parseOltOpticalDbm('25'),25);
assert.equal(parseOltOpticalDbm('-80.01'),null);
assert.equal(parseOltOpticalDbm('25.01'),null);
// Exercise the actual OLT sampling function, not only its numeric parser.
const {readFileSync}=await import('node:fs');
const oltSource=readFileSync('./scripts/olt-snmp-readonly-collector.mjs','utf8');
const rawTextSource=oltSource.slice(oltSource.indexOf('function rawText('),oltSource.indexOf('function validOid('));
const samplingSource=oltSource.slice(oltSource.indexOf('async function sampleTable('),oltSource.indexOf('async function submit('));
const sampleTable=new Function('walk','parseOltOpticalDbm','console',rawTextSource+samplingSource+'\nreturn sampleTable;')(
 async(_session,oid)=>({
  'rx':[
    {suffix:'1',value:-2000},{suffix:'2',value:Buffer.from('-2100')},
    {suffix:'3',value:[0]},{suffix:'4',value:{toString:()=>'-2000'}},
    {suffix:'5',value:0},{suffix:'6',value:Buffer.from([0xff])},
    {suffix:'7',value:null},{suffix:'8',value:'-2200'}
  ],
  'tx':[{suffix:'1',value:Buffer.from('20')}],
  'status':[{suffix:'1',value:1},{suffix:'2',value:2}],
  'key':[{suffix:'1',value:Buffer.from('ABC123')}]
 })[oid]||[],parseOltOpticalDbm,{warn:()=>{}});
const sampled=await sampleTable(null,'onu',[
 {field:'status',oid:'status',value_map:{1:'online',2:'offline'}},
 {field:'key',oid:'key'},
 {field:'rx_power_dbm',oid:'rx',scale:0.01},
 {field:'tx_power_dbm',oid:'tx',encoding:'hex'}
]);
const bySuffix=Object.fromEntries(sampled.map(row=>[row.key,row]));
assert.equal(bySuffix.ABC123.rx_power_dbm,-20);
assert.equal(bySuffix.ABC123.status,'online');
assert.equal(bySuffix.ABC123.tx_power_dbm,undefined);
assert.equal(bySuffix['ONU-2'].rx_power_dbm,-21);
assert.equal(bySuffix['ONU-2'].status,'offline');
assert.equal(bySuffix['ONU-5'].rx_power_dbm,0);
assert.equal(bySuffix['ONU-8'].rx_power_dbm,-22);
for(const suffix of [3,4,6,7])assert.equal(bySuffix['ONU-'+suffix].rx_power_dbm,undefined);
const invalidScale=await sampleTable(null,'onu',[{field:'rx_power_dbm',oid:'rx',scale:0}]);
assert.ok(invalidScale.every(row=>row.rx_power_dbm===undefined));
// Unknown SNMP fields and imprecise counters must not become zero traffic.
for(const bad of [undefined,null,'',' ','-1','1.5','1e3',false,4294967296,NaN])
 assert.equal(parseSnmpUint32(bad),null);
assert.equal(parseSnmpUint32(0),0);
assert.equal(parseSnmpUint32('4294967295'),4294967295);
assert.equal(parseSnmpUint32(Buffer.from('1000')),1000);
for(const bad of [undefined,null,'',' ',false,-1,-1n,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'18446744073709551616',1n<<64n])
 assert.equal(parseSnmpCounter64(bad),null);
assert.equal(parseSnmpCounter64('18446744073709551615'),(1n<<64n)-1n);
assert.equal(parseSnmpCounter64(Buffer.from('0000000000000064','hex')),100n);
assert.equal(parseSnmpCounter64(0),0n);
assert.equal(calculateSnmpRateBps(200n,100n,10,120),80);
assert.equal(calculateSnmpRateBps(100n,100n,10,120),0);
for(const [current,prior,elapsed] of [[100n,200n,10],[100n,null,10],[null,100n,10],[200n,100n,0],[200n,100n,121],[200n,100n,NaN],[(1n<<64n)-1n,0n,10],[1000000000000n,0n,2]])
 assert.equal(calculateSnmpRateBps(current,prior,elapsed,120),null);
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
// Contradictory keys, escaped equivalent keys and non-finite values must
// fail closed even when the last value would otherwise match a valid ACK.
for(const raw of [
 JSON.stringify(ack).replace('"success":true','"success":false,"success":true'),
 JSON.stringify(ack).replace('"device_id":7','"device_id":8,"device_\\u0069d":7'),
 JSON.stringify(ack).replace(/}$/,' ,"extra":{"a":1,"a":2}}'),
 JSON.stringify(ack).replace(/}$/,' ,"extra":1e999}'),
 'null','[]','{'
]){
 let n=0;await assert.rejects(deliverSnmpBatch(url,token,batch,{fetcher:async()=>{n++;return new Response(raw)},pause:async()=>{}}));assert.equal(n,1);
}
// Repeated field names in separate nested objects and escaped quotes in string
// values are legitimate and must not be mistaken for duplicate keys.
const validExtra={...ack,extra:[{a:1},{a:2}],text:'{"a":1,"a":2}'};
await deliverSnmpBatch(url,token,batch,{fetcher:async()=>response(validExtra)});
for(const status of [401,403,422]) {
  let n=0;await assert.rejects(deliverSnmpBatch(url,token,batch,{fetcher:async()=>{n++;return response({},status)},pause:async()=>{}}));assert.equal(n,1);
}
let attempts=0;await assert.rejects(deliverSnmpBatch(url,token,batch,{fetcher:async()=>{attempts++;throw Error('offline')},pause:async()=>{}}));assert.equal(attempts,3);
const sw={device_id:7,source_timestamp:stamp,ports:[{}]};
await deliverSnmpBatch('https://erp.jupiterbd.net/api/switch/collector',token,sw,{fetcher:async()=>response({success:true,device_id:7,accepted:1,source_timestamp:stamp})});
await assert.rejects(deliverSnmpBatch('https://user:pass@erp.jupiterbd.net/api/olt/collector',token,batch,{fetcher:async()=>assert.fail('unexpected fetch')}));
// HTTP headers may arrive after the receiver commits, then the ACK stream
// can fail. Both existing collectors must resend only the original sample.
const switchUrl='https://erp.jupiterbd.net/api/switch/collector';
const switchAck={success:true,device_id:7,accepted:1,source_timestamp:stamp};
function interruptedAck(){
 let sent=false;
 return new Response(new ReadableStream({pull(controller){
   if(!sent){sent=true;controller.enqueue(new TextEncoder().encode('{"success":'));return;}
   controller.error(new Error('fixture connection reset'));
 }}),{status:200});
}
for(const [endpoint,payload,receipt] of [[url,batch,ack],[switchUrl,sw,switchAck]]){
 const bodies=[],waits=[];
 const got=await deliverSnmpBatch(endpoint,token,payload,{
   fetcher:async(_u,o)=>{bodies.push(o.body);return bodies.length===1?interruptedAck():response(receipt)},
   pause:async ms=>waits.push(ms)
 });
 assert.deepEqual(got,receipt);
 assert.deepEqual(bodies,[JSON.stringify(payload),JSON.stringify(payload)]);
 assert.deepEqual(waits,[1000]);
 let n=0;const delays=[];
 await assert.rejects(deliverSnmpBatch(endpoint,token,payload,{
   fetcher:async()=>{n++;return interruptedAck()},pause:async ms=>delays.push(ms)
 }),/ACK transport failed; batch not acknowledged/);
 assert.equal(n,3);assert.deepEqual(delays,[1000,2000]);
 // A clean EOF with malformed JSON or invalid UTF-8 is a protocol failure,
 // not an interrupted transport. Never acknowledge it or keep retrying.
 for(const badBody of ['{"success":',new Uint8Array([255])]){
   let badCalls=0;
   await assert.rejects(deliverSnmpBatch(endpoint,token,payload,{
     fetcher:async()=>{badCalls++;return new Response(badBody)},pause:async()=>assert.fail('malformed ACK retried')
   }),/ACK missing or invalid/);
   assert.equal(badCalls,1);
 }
}

const privatePath={mode:'private',host:'10.44.0.2',port:161};
const natPath={mode:'dst_nat',host:'8.8.8.8',port:1161};
const d={host:natPath.host,port:natPath.port,expected_sys_name:'fixture',
 expected_sys_object_id:'1.3.6.1.4.1.99999',access_paths:[natPath,privatePath]};
assert.equal(resolveSnmpPaths({host:'10.1.0.2'},'v2c')[0].mode,'legacy');
assert.equal(resolveSnmpPaths(d,'v3').length,2);
assert.throws(()=>resolveSnmpPaths(d,'v2c'));
// Verify the actual shared Switch session factory without sockets or secrets.
const swV3={...d,snmp_version:'v3',source_restriction_confirmed:true,user:'fixture-user',auth_key_env:'FIXTURE_AUTH',priv_key_env:'FIXTURE_PRIV'};
const fakeSnmp={Version2c:1,SecurityLevel:{authPriv:3},AuthProtocols:{sha:4},PrivProtocols:{aes:5},
 createSession:(host,community,options)=>({host,community,options}),
 createV3Session:(host,user,options)=>({host,user,options})};
const fixtureEnv={FIXTURE_AUTH:'fixture-auth-password',FIXTURE_PRIV:'fixture-priv-password',SWITCH_SNMP_COMMUNITY:'fixture-private'};
const oldSwitch={host:'10.44.0.2',port:2161};
assert.equal(switchSnmpVersion(oldSwitch),'v2c');
assert.deepEqual(openSwitchSnmpSession(fakeSnmp,oldSwitch,{mode:'legacy',host:oldSwitch.host,port:2161},null,fixtureEnv),
 {host:oldSwitch.host,community:'fixture-private',options:{port:2161,timeout:3500,retries:1,transport:'udp4',version:1}});
const v3Session=openSwitchSnmpSession(fakeSnmp,swV3,natPath,null,fixtureEnv);
assert.equal(v3Session.options.port,1161);
assert.deepEqual(v3Session.user,{name:'fixture-user',level:3,authProtocol:4,authKey:fixtureEnv.FIXTURE_AUTH,privProtocol:5,privKey:fixtureEnv.FIXTURE_PRIV});
const syncSession=openSwitchSnmpSession(fakeSnmp,swV3,natPath,{auth_password:'fixture-remote-auth',privacy_password:'fixture-remote-priv'},{});
assert.equal(syncSession.user.authKey,'fixture-remote-auth');
assert.throws(()=>switchSnmpVersion({...swV3,source_restriction_confirmed:false}),/source restriction/);
assert.throws(()=>switchSnmpVersion({...oldSwitch,snmp_version:'v3'}),/identity-pinned/);
assert.throws(()=>switchSnmpVersion({...oldSwitch,snmp_version:'v1'}));
assert.throws(()=>openSwitchSnmpSession(fakeSnmp,swV3,{...natPath,port:9999},null,fixtureEnv),/path mismatch/);
assert.throws(()=>openSwitchSnmpSession(fakeSnmp,swV3,natPath,null,{}),/protected/);
assert.throws(()=>openSwitchSnmpSession(fakeSnmp,swV3,natPath,{auth_password:'short',privacy_password:'fixture-remote-priv'},{}),/authPriv/);
assert.equal(switchSnmpVersion({...swV3,host:privatePath.host,port:privatePath.port,access_paths:[privatePath],source_restriction_confirmed:false}),'v3');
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

// Duplicate indexes across successive GET-BULK callbacks must not produce a
// last-wins status/counter. A failure is not a reason to poll the alternate.
const columnOid='1.3.6.1.2.1.2.2.1.8';
function fakeWalk(chunks,error=null){
 return {subtree(oid,repetitions,feed,done){
   assert.equal(oid,columnOid);
   for(const chunk of chunks)if(feed(chunk))break;
   done(error);
 }};
}
const vb=(index,value)=>({oid:columnOid+'.'+index,value});
const options={repetitions:12,maxRows:2,parseIndex:s=>/^[1-9]\d*$/.test(s)?Number(s):null,isVarbindError:v=>v.unsupported===true};
assert.deepEqual([...await walkSnmpColumn(fakeWalk([[vb('1',1)],[vb('2',2)]]),columnOid,options)],[[1,1],[2,2]]);
assert.deepEqual([...await walkSnmpColumn(fakeWalk([[{...vb('1',0),unsupported:true},vb('1',2),vb('1.2',9)]]),columnOid,options)],[[1,2]]);
for(const chunks of [[[vb('1',1),vb('1',2)]],[[vb('1',1)],[vb('1',2)]]])
 await assert.rejects(walkSnmpColumn(fakeWalk(chunks),columnOid,options),/Ambiguous SNMP column index/);
await assert.rejects(walkSnmpColumn(fakeWalk([[vb('1',1),vb('2',1),vb('3',1)]]),columnOid,options),/SNMP table limit/);
await assert.rejects(walkSnmpColumn(fakeWalk([[vb('1',1)]],Error('timeout')),columnOid,options),/timeout/);
opened=[];closed=[];
await assert.rejects(collectSnmpPaths(d,'v3',p=>session(p,'ok'),async()=>walkSnmpColumn(fakeWalk([[vb('1',1),vb('1',2)]]),columnOid,options),()=>false),/Ambiguous SNMP column index/);
assert.deepEqual(opened,['dst_nat']);assert.deepEqual(closed,opened);
const onus=Array.from({length:101},(_,i)=>({type:'onu',key:'ONU-'+i}));
assertUniqueSnmpItemKeys([...onus,{type:'pon',key:'ONU-0'}]);
assert.throws(()=>assertUniqueSnmpItemKeys([...onus,{type:'onu',key:'ONU-0'}]),/Ambiguous SNMP item key/);

const syncKey="a".repeat(64),revision="b".repeat(64),deviceIngest="d".repeat(64);
const local={device_id:7,oracle_sync:"test",expected_sys_name:"fixture",expected_sys_object_id:"1.3.6.1.4.1.99999",host:"10.1.0.2",port:161};
const candidate={success:true,device_id:7,kind:"switch",host:"10.44.0.2",port:161,version:"v2c",path_mode:"private",revision,approved:true,ingest_token:deviceIngest,expected_sys_name:local.expected_sys_name,expected_sys_object_id:local.expected_sys_object_id,credential:{community:"fixture-read-only"}};
const syncEndpoint="https://erp.example.net:8443/api/switch/collector";
const pulled=await pullOracleSnmpConfig(local,"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async(u,o)=>{
 assert.equal(u.origin,"https://erp.example.net:8443");assert.equal(u.pathname,"/api/nms/agent-config");assert.equal(u.searchParams.get("device_id"),"7");assert.equal(o.redirect,"error");assert.equal(o.headers.Authorization,"Bearer "+syncKey);return response(candidate);
}});
assert.equal(pulled.collectorEndpoint,syncEndpoint);assert.equal(pulled.allowCollect,false);assert.equal(pulled.device.host,"10.44.0.2");assert.equal(local.host,"10.1.0.2");
for(const bad of [{...candidate,device_id:8},{...candidate,expected_sys_name:"different"},{...candidate,host:"8.8.8.8",path_mode:"dst_nat"},{...candidate,credential:{community:"public"}}]){
 await assert.rejects(pullOracleSnmpConfig(local,"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response(bad)}));
}
await assert.rejects(pullOracleSnmpConfig(local,"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response({},403)}));
for(const raw of [
 JSON.stringify(candidate).replace('"approved":true','"approved":false,"approved":true'),
 JSON.stringify(candidate).replace('"community":"fixture-read-only"','"community":"other","community":"fixture-read-only"'),
 JSON.stringify(candidate).replace(/}$/,' ,"extra":1e999}')
]){
 await assert.rejects(pullOracleSnmpConfig({...local,oracle_sync:"collect"},"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>new Response(raw)}));
}
// Fail before sending credentials for missing, insecure or unrelated paths.
for(const endpoint of [undefined,"http://erp.example.net/api/switch/collector","https://user:pass@erp.example.net/api/switch/collector","https://erp.example.net/api/olt/collector","https://erp.example.net/api/switch/collector?x=1","https://erp.example.net/api/switch/collector#x"]){
 await assert.rejects(pullOracleSnmpConfig(local,"switch",syncKey,{collectorEndpoint:endpoint,fetcher:async()=>assert.fail("unexpected fetch")}));
}
const remoteOverride=await pullOracleSnmpConfig(local,"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response({...candidate,collectorEndpoint:"https://unrelated.example.net/api/switch/collector"})});
assert.equal(remoteOverride.collectorEndpoint,syncEndpoint);
await pullOracleSnmpConfig(local,"switch",syncKey,{collectorEndpoint:"https://erp.jupiterbd.net/api/switch/collector",fetcher:async u=>{assert.equal(u.origin,"https://erp.jupiterbd.net");return response(candidate)}});
const publicLocal={...local,snmp_version:'v3',host:natPath.host,port:natPath.port,source_restriction_confirmed:true};
const publicCandidate={...candidate,version:'v3',host:natPath.host,port:natPath.port,path_mode:'dst_nat',credential:{security_name:'fixture-user',auth_password:'fixture-auth-password',privacy_password:'fixture-priv-password'}};
const publicGrant=await pullOracleSnmpConfig(publicLocal,"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response(publicCandidate)});
assert.equal(publicGrant.device.snmp_version,'v3');assert.equal(publicGrant.allowCollect,false);
assert.equal(openSwitchSnmpSession(fakeSnmp,publicGrant.device,natPath,publicGrant.credential,{}).options.port,1161);
for(const badLocal of [local,{...publicLocal,source_restriction_confirmed:false},{...publicLocal,port:1162},{...publicLocal,host:'1.1.1.1'}])
 await assert.rejects(pullOracleSnmpConfig(badLocal,"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response(publicCandidate)}));
// OLT remote grants must use the same locally verified public path contract.
const oltEndpoint="https://erp.example.net:8443/api/olt/collector";
const oltCandidate={...publicCandidate,kind:"olt"};
const oltGrant=await pullOracleSnmpConfig(publicLocal,"olt",syncKey,{collectorEndpoint:oltEndpoint,fetcher:async()=>response(oltCandidate)});
assert.equal(oltGrant.device.host,natPath.host);assert.equal(oltGrant.device.port,natPath.port);assert.equal(oltGrant.allowCollect,false);
for(const badLocal of [local,{...publicLocal,source_restriction_confirmed:false},{...publicLocal,port:1162},{...publicLocal,host:'1.1.1.1'}])
 await assert.rejects(pullOracleSnmpConfig(badLocal,"olt",syncKey,{collectorEndpoint:oltEndpoint,fetcher:async()=>response({...oltCandidate,source_restriction_confirmed:true})}),/locally verified source restriction/);
const oltPrivate=await pullOracleSnmpConfig(local,"olt",syncKey,{collectorEndpoint:oltEndpoint,fetcher:async()=>response({...candidate,kind:"olt"})});
assert.equal(oltPrivate.device.host,candidate.host);assert.equal(oltPrivate.device.snmp_version,"v2c");
const privateGrant=await pullOracleSnmpConfig({...local,snmp_version:'v3'},"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response({...publicCandidate,host:privatePath.host,port:privatePath.port,path_mode:'private'})});
assert.equal(privateGrant.device.snmp_version,'v3');
const active=await pullOracleSnmpConfig({...local,oracle_sync:"collect"},"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response(candidate)});
assert.equal(active.allowCollect,true);assert.equal(active.ingestToken,deviceIngest);
await assert.rejects(pullOracleSnmpConfig({...local,oracle_sync:"collect"},"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response({...candidate,ingest_token:undefined})}),/Device-bound/);
await assert.rejects(pullOracleSnmpConfig({...local,oracle_sync:"collect"},"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response({...candidate,ingest_token:syncKey})}),/Device-bound/);
await assert.rejects(deliverSnmpBatch(switchUrl,deviceIngest,sw,{oracleRevision:revision,beforeAttempt:async()=>{},fetcher:async(_u,o)=>{
 assert.equal(o.headers["X-Oracle-Grant-Revision"],revision);assert.equal(o.headers.Authorization,"Bearer "+deviceIngest);
 return response({success:true,device_id:sw.device_id,accepted:sw.ports.length,source_timestamp:sw.source_timestamp});
}}),/ACK does not match/);
// An existing configured collector must stop before upload/retry if the ERP
// revokes or changes its grant. The receipt contains no device credentials.
// Same device/count/time/revision is not sufficient to release the durable spool.
for(const digest of [undefined,"0".repeat(64),"exact"]){
 const opts={oracleRevision:revision,beforeAttempt:async()=>{},fetcher:async(_u,o)=>{
   const requested=o.headers["X-Oracle-Payload-SHA256"];
   assert.match(requested,/^[a-f0-9]{64}$/);
   return response({success:true,device_id:sw.device_id,accepted:sw.ports.length,source_timestamp:sw.source_timestamp,oracle_revision:revision,...(digest===undefined?{}:{payload_sha256:digest==="exact"?requested:digest})});
 }};
 if(digest==="exact")await deliverSnmpBatch(switchUrl,deviceIngest,sw,opts);
 else await assert.rejects(deliverSnmpBatch(switchUrl,deviceIngest,sw,opts),e=>/payload digest/.test(e.message)&&e.retryable===(digest===undefined));
}
const collectionReceipt={success:true,device_id:7,kind:"switch",revision,approved:true};
let checks=0;
const guard=oracleCollectionGuard(active,"switch",syncKey,{fetcher:async(u,o)=>{
 assert.equal(u.origin,"https://erp.example.net:8443");assert.equal(u.pathname,"/api/nms/agent-config");
 assert.equal(u.searchParams.get("receipt_only"),"1");assert.equal(u.searchParams.get("revision"),revision);
 assert.equal(u.searchParams.get("device_id"),"7");assert.equal(o.headers.Authorization,"Bearer "+syncKey);
 assert.equal(o.redirect,"error");checks++;return response(collectionReceipt);
}});
await guard();assert.equal(checks,1);
assert.throws(()=>oracleCollectionGuard(pulled,"switch",syncKey),/Approved Oracle/);
assert.throws(()=>oracleCollectionGuard(active,"olt",syncKey),/Invalid collector endpoint/);
for(const denied of [{...collectionReceipt,approved:false},{...collectionReceipt,device_id:8},{...collectionReceipt,revision:"c".repeat(64)},{...collectionReceipt,credential:{community:"private"}}]){
 const deniedGuard=oracleCollectionGuard(active,"switch",syncKey,{fetcher:async()=>response(denied)});
 await assert.rejects(deliverSnmpBatch(switchUrl,token,sw,{beforeAttempt:deniedGuard,fetcher:async()=>assert.fail("upload after denied grant")}));
}
let guardCalls=0,uploads=0;
const revokedOnRetry=oracleCollectionGuard(active,"switch",syncKey,{fetcher:async()=>++guardCalls===1?response(collectionReceipt):response({},403)});
await assert.rejects(deliverSnmpBatch(switchUrl,token,sw,{beforeAttempt:revokedOnRetry,fetcher:async()=>{uploads++;return response({},503)},pause:async()=>{}}));
assert.equal(guardCalls,2);assert.equal(uploads,1);
const ackFetch=async(u,o)=>{assert.equal(u.origin,"https://erp.example.net:8443");assert.equal(u.pathname,"/api/nms/agent-config");const body=JSON.parse(o.body);assert.deepEqual(Object.keys(body).sort(),["result","revision"]);return response({success:true,device_id:7,revision,result:body.result,approved:body.result==="passed"})};
assert.equal(await verifyOracleSnmpConfig(pulled,p=>session(p,"ok"),()=>false,syncKey,{fetcher:ackFetch}),false);
assert.equal(await verifyOracleSnmpConfig(active,p=>session(p,"wrong"),()=>false,syncKey,{fetcher:ackFetch}),false);
assert.equal(await verifyOracleSnmpConfig(active,p=>session(p,"ok"),()=>false,syncKey,{fetcher:ackFetch,collectorEndpoint:"https://unrelated.example.net/api/switch/collector"}),true);
 // Previously approved managed collection must recover after a transient
 // outage without reauthorization. Never send a failed ACK on timeout alone,
 // never collect during the outage, and require fresh identity before resuming.
 for(const kind of ["switch","olt"]){
   const ep=kind==="switch"?syncEndpoint:oltEndpoint;
   const grant=kind==="switch"?candidate:{...candidate,kind:"olt"};
   const managed=await pullOracleSnmpConfig({...local,oracle_sync:"collect"},kind,syncKey,{collectorEndpoint:ep,fetcher:async()=>response(grant)});
   const explicitTest=await pullOracleSnmpConfig(local,kind,syncKey,{collectorEndpoint:ep,fetcher:async()=>response(grant)});
   let receipts=[],closed=0;
   const fetcher=async(_u,o)=>{
     const body=JSON.parse(o.body);receipts.push(body.result);
     return response({success:true,device_id:7,revision,result:body.result,approved:body.result==="passed"});
   };
   const failingSession=error=>()=>({get(_oids,cb){cb(error)},close(){closed++}});
   for(const error of [Object.assign(Error("timeout"),{name:"RequestTimedOutError"}),Object.assign(Error("no route"),{code:"ENETUNREACH"})]){
     await assert.rejects(verifyOracleSnmpConfig(managed,failingSession(error),()=>false,syncKey,{fetcher}),/transport temporarily unavailable/);
     assert.deepEqual(receipts,[]);
   }
   assert.equal(closed,2);
   assert.equal(await verifyOracleSnmpConfig(managed,p=>session(p,"ok"),()=>false,syncKey,{fetcher}),true);
   assert.deepEqual(receipts,["passed"]);
   assert.equal(await verifyOracleSnmpConfig(explicitTest,failingSession(Object.assign(Error("timeout"),{name:"RequestTimedOutError"})),()=>false,syncKey,{fetcher}),false);
   assert.equal(await verifyOracleSnmpConfig(managed,p=>session(p,"wrong"),()=>false,syncKey,{fetcher}),false);
   assert.equal(await verifyOracleSnmpConfig(managed,failingSession(Error("auth denied")),()=>false,syncKey,{fetcher}),false);
   assert.deepEqual(receipts,["passed","failed","failed","failed"]);
 }

await assert.rejects(ackOracleSnmpConfig(7,revision,"passed",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response({success:true,device_id:8,revision,result:"passed",approved:true})}));
"""],check=True)
print("Synthetic SNMP shared delivery retry and ACK checks passed")

# Test the actual existing Switch receiver and storage helper with a fake D1.
# No production access; failures must be retryable, malformed inputs must not.
subprocess.run(["node", "--input-type=module", "-e", r"""
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {readNmsIngestBody} from './app/lib/nms-ingest-body.server.mjs';
import {deliverSnmpBatch} from './scripts/snmp-collector-delivery.mjs';
const load = path => stripTypeScriptTypes(readFileSync(path,'utf8')).replace(/^import .*$/gm,'').replace(/^export /gm,'');
const {ingestSwitchSnmpPayload,SwitchSnmpValidationError,SwitchSnmpReplayConflict}=new Function(load('app/lib/switch-snmp.server.ts')+'\nreturn {ingestSwitchSnmpPayload,SwitchSnmpValidationError,SwitchSnmpReplayConflict};')();
const action=new Function('readNmsIngestBody','safeSecretEqual','ingestSwitchSnmpPayload','SwitchSnmpValidationError','SwitchSnmpReplayConflict',load('app/routes/api.switch-collector.tsx')+'\nreturn action;')(readNmsIngestBody,(a,b)=>a===b,ingestSwitchSnmpPayload,SwitchSnmpValidationError,SwitchSnmpReplayConflict);
const token='z'.repeat(32),endpoint='https://erp.example.test/api/switch/collector';
const batch={device_id:7,snmp_version:'v2c',source_timestamp:new Date().toISOString(),ports:[{if_index:1,status:'up'}]};
let failAt=null,batchCalls=0,registered=true;
const db={prepare(sql){
 if(failAt==='prepare')throw Error('private database detail');
 return {bind(...args){return {first:async()=>{if(failAt==='read')throw Error('private database detail');return registered?{id:7}:null;},sql,args};}};
},async batch(writes){batchCalls++;assert.equal(writes.length,3);if(failAt==='batch')throw Error('private database detail');return [{results:[{conflict:failAt==='conflict'?1:0}]},{},{}];}};
const send=(payload,auth=token)=>action({request:new Request(endpoint,{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(payload)}),context:{cloudflare:{env:{DB:db,SWITCH_COLLECTOR_TOKEN:token}}}});
for(const phase of ['prepare','read','batch']){
 failAt=phase;const response=await send(batch);
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{success:false,error:'Could not store switch observations'});
}
failAt=null;const before=batchCalls;
for(const invalid of [{...batch,ports:[]},{...batch,ports:[{if_index:1,status:'bogus'}]},{...batch,source_timestamp:'invalid'}]) assert.equal((await send(invalid)).status,422);
registered=false;assert.equal((await send(batch)).status,422);registered=true;
assert.equal((await send(batch,'wrong')).status,401);
assert.equal(batchCalls,before);
const bodies=[],delays=[];
const ack=await deliverSnmpBatch(endpoint,token,batch,{fetcher:async (_u,o)=>{
 bodies.push(o.body);failAt=bodies.length===1?'batch':null;
 return send(JSON.parse(o.body));
},pause:async ms=>delays.push(ms)});
assert.equal(ack.success,true);assert.equal(ack.accepted,1);assert.equal(ack.source_timestamp,batch.source_timestamp);
assert.equal(bodies.length,2);assert.equal(bodies[0],bodies[1]);assert.deepEqual(delays,[1000]);
let invalidCalls=0;
await assert.rejects(deliverSnmpBatch(endpoint,token,{...batch,ports:[{if_index:1,status:'bogus'}]},{fetcher:async(_u,o)=>{invalidCalls++;return send(JSON.parse(o.body));},pause:async()=>assert.fail('permanent validation error retried')}),/HTTP 422/);
assert.equal(invalidCalls,1);
failAt='conflict';assert.equal((await send(batch)).status,409);
"""],check=True)
print("Switch receiver storage failure/identical retry and validation status regression passed")

# Real Switch route + transactional SQLite fixture.
subprocess.run(["node","--input-type=module","-e",r"""
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {readNmsIngestBody} from './app/lib/nms-ingest-body.server.mjs';
import {DatabaseSync} from 'node:sqlite';
const load=path=>stripTypeScriptTypes(readFileSync(path,'utf8')).replace(/^import .*$/gm,'').replace(/^export /gm,'');
const {ingestSwitchSnmpPayload,SwitchSnmpValidationError,SwitchSnmpReplayConflict}=new Function(load('app/lib/switch-snmp.server.ts')+'\nreturn {ingestSwitchSnmpPayload,SwitchSnmpValidationError,SwitchSnmpReplayConflict};')();
const action=new Function('readNmsIngestBody','safeSecretEqual','ingestSwitchSnmpPayload','SwitchSnmpValidationError','SwitchSnmpReplayConflict',load('app/routes/api.switch-collector.tsx')+'\nreturn action;')(readNmsIngestBody,(a,b)=>a===b,ingestSwitchSnmpPayload,SwitchSnmpValidationError,SwitchSnmpReplayConflict);
const sqlite=new DatabaseSync(':memory:');
sqlite.exec("CREATE TABLE network_devices(id INTEGER PRIMARY KEY,device_type TEXT,type TEXT,status TEXT);"+
 "INSERT INTO network_devices VALUES(7,'switch',NULL,'active'),(8,'switch',NULL,'active');"+
 "CREATE TABLE switch_snmp_ports_latest(device_id INTEGER,if_index INTEGER,if_name TEXT,if_alias TEXT,port_type TEXT,status TEXT,speed_bps INTEGER,rx_bytes INTEGER,tx_bytes INTEGER,rx_bps INTEGER,tx_bps INTEGER,source_timestamp TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(device_id,if_index));"+
 "CREATE TABLE switch_snmp_traffic_samples(device_id INTEGER,if_index INTEGER,source_timestamp TEXT,rx_bytes INTEGER,tx_bytes INTEGER,rx_bps INTEGER,tx_bps INTEGER,PRIMARY KEY(device_id,if_index,source_timestamp));");
const db={prepare(sql){return {bind(...args){return {sql,args,first:async()=>sqlite.prepare(sql).get(...args)}}}},async batch(statements){
 sqlite.exec('BEGIN');try{
 const out=statements.map(({sql,args})=>sql.startsWith('SELECT ')?{results:sqlite.prepare(sql).all(...args)}:sqlite.prepare(sql).run(...args));
 sqlite.exec('COMMIT');return out;
 }catch(e){sqlite.exec('ROLLBACK');throw e;}
}};
const stamp=new Date(Date.now()-2000).toISOString(),newer=new Date(Date.parse(stamp)+1000).toISOString(),token='z'.repeat(32);
const row=(idx=1,rx=12,status='up')=>({if_index:idx,if_name:'ether'+idx,status,rx_bytes:rx,tx_bytes:15,speed_bps:1000});
const send=(ports,source_timestamp=stamp,device_id=7)=>action({request:new Request('https://erp.example.test/api/switch/collector',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({device_id,source_timestamp,snmp_version:'v3',ports})}),context:{cloudflare:{env:{DB:db,SWITCH_COLLECTOR_TOKEN:token}}}});
const count=table=>sqlite.prepare('SELECT count(*) AS n FROM '+table).get().n;
assert.equal((await send([row()])).status,200);
assert.equal((await send([row()])).status,200);
assert.equal((await send([row(1,13),row(2)])).status,409);
assert.equal(count('switch_snmp_ports_latest'),1);
assert.equal(count('switch_snmp_traffic_samples'),1);
assert.equal((await send([row(1,12,'down')])).status,409);
assert.equal((await send([row(1,15)],newer)).status,200);
assert.equal((await send([row()])).status,200);
assert.equal((await send([row(1,99)])).status,409);
assert.equal(sqlite.prepare('SELECT rx_bytes FROM switch_snmp_ports_latest WHERE device_id=7').get().rx_bytes,15);
assert.equal((await send([row(1,99)],stamp,8)).status,200);
assert.equal(count('switch_snmp_traffic_samples'),3);
sqlite.close();
"""],check=True)
print("Switch receiver exact replay and atomic conflict regression passed")

# Actual OLT receiver: transient storage failures must never emit a receipt.
# The shared transport retries the original payload without repolling.
subprocess.run(["node", "--input-type=module", "-e", r"""
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {readNmsIngestBody} from './app/lib/nms-ingest-body.server.mjs';
import {deliverSnmpBatch} from './scripts/snmp-collector-delivery.mjs';
const source=stripTypeScriptTypes(readFileSync('app/routes/api.olt-collector.tsx','utf8')).replace(/^import .*$/gm,'').replace(/^export /gm,'');
const action=new Function('readNmsIngestBody','safeSecretEqual',source+'\nreturn action;')(readNmsIngestBody,(a,b)=>a===b);
const token='x'.repeat(32),endpoint='https://erp.example.test/api/olt/collector';
const batch={device_id:7,snmp_version:'v2c',source_timestamp:new Date().toISOString(),readings:[{type:'onu',key:'ONU-1',status:'online'}]};
let failAt=null,registered=true,batchCalls=0;
const db={prepare(sql){
 if(failAt==='prepare')throw Error('private database detail');
 return {bind(...args){return {sql,args,first:async()=>{
 if(failAt==='read')throw Error('private database detail');
 return registered?{id:7,vendor:'fixture',host:'10.0.0.2'}:null;
 }};}};
},async batch(writes){batchCalls++;assert.equal(writes.length,3);if(failAt==='batch')throw Error('private database detail');return [{results:[{conflict:0}]},{},{}];}};
const send=(payload,auth=token)=>action({request:new Request(endpoint,{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(payload)}),context:{cloudflare:{env:{DB:db,OLT_COLLECTOR_TOKEN:token}}}});
for(const phase of ['prepare','read','batch']){
 failAt=phase;const result=await send(batch);
 assert.equal(result.status,503);
 assert.deepEqual(await result.json(),{success:false,error:'Could not store OLT observations'});
}
failAt=null;const before=batchCalls;
assert.equal((await send({...batch,readings:[]})).status,422);
assert.equal((await send({...batch,source_timestamp:new Date(Date.now()-11*60_000).toISOString()})).status,422);
registered=false;assert.equal((await send(batch)).status,404);registered=true;
assert.equal((await send(batch,'wrong')).status,401);
assert.equal(batchCalls,before);
const bodies=[],delays=[];
const ack=await deliverSnmpBatch(endpoint,token,batch,{fetcher:async(_u,o)=>{
 bodies.push(o.body);failAt=bodies.length===1?'batch':null;
 return send(JSON.parse(o.body));
},pause:async ms=>delays.push(ms)});
assert.deepEqual(ack,{success:true,device_id:7,accepted:1,timestamp:batch.source_timestamp});
assert.deepEqual(bodies,[JSON.stringify(batch),JSON.stringify(batch)]);
assert.deepEqual(delays,[1000]);
"""],check=True)
print("OLT receiver storage failure and identical retry regression passed")

# Exercise the real route against a transaction-backed SQLite fixture.
# Identical replay succeeds; a conflicting mixed batch neither inserts new
# rows nor refreshes connector status. No production bindings or credentials.
subprocess.run(["node", "--input-type=module", "-e", r"""
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {readNmsIngestBody} from './app/lib/nms-ingest-body.server.mjs';
import {DatabaseSync} from 'node:sqlite';
const source=stripTypeScriptTypes(readFileSync('app/routes/api.olt-collector.tsx','utf8')).replace(/^import .*$/gm,'').replace(/^export /gm,'');
const action=new Function('readNmsIngestBody','safeSecretEqual',source+'\nreturn action;')(readNmsIngestBody,(a,b)=>a===b);
const sqlite=new DatabaseSync(':memory:');
sqlite.exec("CREATE TABLE network_devices(id INTEGER PRIMARY KEY,vendor TEXT,brand TEXT,management_host TEXT,ip_address TEXT,device_type TEXT,type TEXT);"+
 "INSERT INTO network_devices VALUES(7,'fixture',NULL,'10.0.0.2',NULL,'olt',NULL),(8,'fixture',NULL,'10.0.0.3',NULL,'olt',NULL);"+
 "CREATE TABLE olt_connector_configs(device_id INTEGER UNIQUE,vendor_key TEXT,management_host TEXT,snmp_version TEXT,polling_enabled INTEGER,connection_status TEXT,last_attempt_at TEXT,last_success_at TEXT,last_error_code TEXT,updated_at TEXT);"+
 "CREATE TABLE olt_connector_samples(device_id INTEGER,sample_type TEXT,item_key TEXT,status TEXT,rx_power_dbm REAL,tx_power_dbm REAL,source_timestamp TEXT,payload_json TEXT);");
const db={prepare(sql){return {bind(...args){return {sql,args,first:async()=>sqlite.prepare(sql).get(...args)}}}},async batch(statements){
 sqlite.exec('BEGIN');
 try{
  const out=statements.map(({sql,args})=>sql.startsWith('SELECT ')?{results:sqlite.prepare(sql).all(...args)}:sqlite.prepare(sql).run(...args));
  sqlite.exec('COMMIT');return out;
 }catch(e){sqlite.exec('ROLLBACK');throw e}
}};
const token='x'.repeat(32),stamp=new Date().toISOString();
const row=(key,rx=-20,pon=null)=>({type:'onu',key,status:'online',rx_power_dbm:rx,pon_key:pon});
const send=(readings,id=7,source_timestamp=stamp)=>action({request:new Request('https://erp.example.test/api/olt/collector',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({device_id:id,snmp_version:'v3',source_timestamp,readings})}),context:{cloudflare:{env:{DB:db,OLT_COLLECTOR_TOKEN:token}}}});
const count=()=>sqlite.prepare('SELECT count(*) AS n FROM olt_connector_samples').get().n;
assert.equal((await send([row('a')])).status,200);
assert.equal((await send([row('a')])).status,200);assert.equal(count(),1);
sqlite.exec("UPDATE olt_connector_configs SET last_error_code='fixture',connection_status='offline' WHERE device_id=7");
const rejected=await send([row('a',-21),row('b')]);
assert.equal(rejected.status,409);assert.equal((await rejected.json()).success,false);
assert.equal(count(),1);
assert.equal(sqlite.prepare('SELECT connection_status FROM olt_connector_configs WHERE device_id=7').get().connection_status,'offline');
assert.equal(sqlite.prepare('SELECT last_error_code FROM olt_connector_configs WHERE device_id=7').get().last_error_code,'fixture');
assert.equal((await send([row('a',-20,'pon2')])).status,409);
assert.equal((await send([row('a'),row('b')])).status,200);assert.equal(count(),2);
assert.equal((await send([row('a',-21)],8)).status,200);assert.equal(count(),3);
assert.equal((await send([row('a',-21)],7,new Date(Date.parse(stamp)-1000).toISOString())).status,200);assert.equal(count(),4);
sqlite.close();
"""],check=True)
print("OLT receiver exact replay and atomic conflict regression passed")



# Existing collectors: opt-in bounded durable queue, synthetic outage/restart.
subprocess.run(["node", "--input-type=module", "-e", r"""
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,stat,rename,link,writeFile,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createOracleSnmpSpool,legacySnmpTokenRequired,submitSnmpPoll,runOracleSnmpCycle} from './scripts/snmp-collector-delivery.mjs';
// Managed-only processes need no legacy bearer. Mixed processes still do.
assert.equal(legacySnmpTokenRequired([{oracle_sync:'test'},{oracle_sync:'collect'}]),false);
assert.equal(legacySnmpTokenRequired([{oracle_sync:'collect'},{}]),true);
assert.equal(legacySnmpTokenRequired([{}]),true);
// Both collectors must use this same path; no direct upload or legacy bearer
// when the spool is absent, invalid, or the device is test-only.
for(const kind of ['olt','switch']){
 const endpoint='https://erp.example.test/api/'+kind+'/collector';
 const ts=new Date().toISOString();
 const rows=kind==='olt'?{readings:[{type:'onu',key:'onu1'}]}:{ports:[{if_index:1}]};
 const sample={device_id:7,snmp_version:'v3',source_timestamp:ts,...rows};
 const never={fetcher:async()=>assert.fail('managed direct delivery')};
 for(const mode of ['test','collect','unknown']){
   await assert.rejects(submitSnmpPoll(endpoint,'legacy'.repeat(8),{oracle_sync:mode},[sample],undefined,never),/durable spool/);
 }
 await assert.rejects(submitSnmpPoll(endpoint,'',{oracle_sync:'test'},[sample],{submit:async()=>assert.fail('test mode persisted data')},never),/durable spool/);
 let staged=0;
 await submitSnmpPoll(endpoint,'',{oracle_sync:'collect'},[sample],{submit:async b=>{staged++;assert.deepEqual(b,[sample])}},never);
 assert.equal(staged,1);
 let sent=0;const legacy='l'.repeat(32);
 await submitSnmpPoll(endpoint,legacy,{},[sample],undefined,{fetcher:async(_url,req)=>{
   sent++;assert.equal(req.headers.Authorization,'Bearer '+legacy);
   assert.equal(req.headers['X-Oracle-Grant-Revision'],undefined);
   assert.equal(req.body,JSON.stringify(sample));
   return Response.json({success:true,device_id:7,accepted:1,[kind==='olt'?'timestamp':'source_timestamp']:ts});
 }});
 assert.equal(sent,1);
}
// Actual managed cycle: a valid pending observation must drain even when
// the device is offline. An ERP denial must retain it without opening a
// session. After exact ACK, the next cycle may obtain a new observation.
for(const kind of ['olt','switch']){
 const cycleDir=await mkdtemp(join(tmpdir(),'oracle-cycle-test-'));
 const revision='a'.repeat(64),token='d'.repeat(64),key='e'.repeat(64),start=Date.now();
 const stamp=new Date(start).toISOString();
 const sync={allowCollect:true,approved:true,revision,ingestToken:token,
  device:{device_id:7,snmp_version:'v3'},collectorEndpoint:'https://erp.example.test/api/'+kind+'/collector'};
 const batch={device_id:7,snmp_version:'v3',source_timestamp:stamp,
  ...(kind==='olt'?{readings:[{type:'onu',key:'onu1'}]}:{ports:[{if_index:1}]})};
 let allowed=false,posts=[],checks=0,verified=0,polled=0,deviceReady=false,stopped=false;
 const fetcher=async(u,req)=>{
  if(u.pathname==='/api/nms/agent-config'){
   checks++;assert.equal(req.headers.Authorization,'Bearer '+key);
   assert.equal(u.searchParams.get('revision'),revision);
   assert.equal(u.searchParams.get('receipt_only'),'1');
   return allowed?Response.json({success:true,device_id:7,kind,revision,approved:true}):Response.json({}, {status:403});
  }
  assert.equal(req.headers.Authorization,'Bearer '+token);
  assert.equal(req.headers['X-Oracle-Grant-Revision'],revision);
  posts.push(req.body);
  return Response.json({success:true,device_id:7,accepted:1,
   [kind==='olt'?'timestamp':'source_timestamp']:stamp,oracle_revision:revision,payload_sha256:req.headers['X-Oracle-Payload-SHA256']});
 };
 const args={fetcher,pause:async()=>{},now:()=>start,isRunning:()=>!stopped,
  verify:async()=>{verified++;return deviceReady},
  poll:async spool=>{polled++;await spool.submit([batch])}};
 try{
  const spool=await createOracleSnmpSpool(cycleDir,sync,kind,token,{now:()=>start,
   beforeAttempt:async()=>{throw Error('offline')},fetcher});
  await assert.rejects(spool.submit([batch]),/offline/);
  const [name]=await readdir(cycleDir),saved=await readFile(join(cycleDir,name),'utf8');
  await assert.rejects(runOracleSnmpCycle(sync,kind,key,cycleDir,args),/403/);
  assert.equal(verified,0);assert.equal(polled,0);assert.equal(posts.length,0);
  assert.equal(await readFile(join(cycleDir,name),'utf8'),saved);
  allowed=true;
  assert.equal(await runOracleSnmpCycle(sync,kind,key,cycleDir,args),'replayed');
  assert.deepEqual(posts,[JSON.stringify(batch)]);assert.equal(verified,0);assert.equal(polled,0);
  assert.deepEqual(await readdir(cycleDir),[]);
  assert.equal(await runOracleSnmpCycle(sync,kind,key,cycleDir,args),'not_ready');
  assert.equal(verified,1);assert.equal(polled,0);
  deviceReady=true;
  assert.equal(await runOracleSnmpCycle(sync,kind,key,cycleDir,args),'collected');
  assert.equal(verified,2);assert.equal(polled,1);assert.equal(posts.length,2);
  assert.equal(await runOracleSnmpCycle({...sync,allowCollect:false},kind,key,'invalid-unused-directory',args),'tested');
  assert.equal(verified,3);assert.equal(polled,1);
  stopped=true;
  assert.equal(await runOracleSnmpCycle(sync,kind,key,cycleDir,args),'stopped');
  assert.equal(verified,3);assert.equal(polled,1);
  assert.ok(checks>=4);
 }finally{await rm(cycleDir,{recursive:true,force:true})}
}
const dir=await mkdtemp(join(tmpdir(),'snmp-spool-test-'));
const revision='a'.repeat(64),token='d'.repeat(64),start=Date.now();
let clock=start,allowed=true,offline=true,calls=[],guardChecks=0;
const guard=async()=>{guardChecks++;if(!allowed)throw Error('grant denied')};
const fetcher=async(u,o)=>{
 assert.equal(o.headers.Authorization,"Bearer "+token);assert.equal(o.headers["X-Oracle-Grant-Revision"],revision);
 calls.push(o.body);
 if(offline)throw Error('offline');
 const b=JSON.parse(o.body);
 return Response.json({success:true,device_id:b.device_id,accepted:b.ports.length,source_timestamp:b.source_timestamp,oracle_revision:revision,payload_sha256:o.headers['X-Oracle-Payload-SHA256']});
};
const sync={allowCollect:true,approved:true,revision,ingestToken:token,device:{device_id:7,snmp_version:'v3'},collectorEndpoint:'https://erp.example.test/api/switch/collector'};
const opt={fetcher,pause:async()=>{},now:()=>clock,beforeAttempt:guard};
const batches=[1,2].map(if_index=>({device_id:7,snmp_version:'v3',source_timestamp:new Date(start).toISOString(),ports:[{if_index,status:'up'}]}));
try{
 const initial=await createOracleSnmpSpool(dir,sync,'switch',token,opt);
 assert.equal(await initial.drain(),false);
 await assert.rejects(initial.submit(batches),/transport failed/);
 assert.equal(calls.length,3);assert.ok(calls.every(b=>b===JSON.stringify(batches[0])));
 const names=await readdir(dir);assert.equal(names.length,1);
 const path=join(dir,names[0]),saved=await readFile(path,'utf8');
 assert.equal((await stat(path)).mode&0o777,0o600);
 assert.deepEqual(JSON.parse(saved).batches,batches);
 assert.ok(!saved.includes(token));
 // No replacement by a newer poll before the pending one is acknowledged.
 await assert.rejects(initial.submit(batches),e=>e.code==='EEXIST');
 assert.equal(await readFile(path,'utf8'),saved);
 const changed=await createOracleSnmpSpool(dir,{...sync,revision:'b'.repeat(64)},'switch',token,opt);
 await assert.rejects(changed.drain(),/revision mismatch/);
 const restarted=await createOracleSnmpSpool(dir,sync,'switch',token,opt);
 allowed=false;calls=[];offline=false;
 await assert.rejects(restarted.drain(),/grant denied/);assert.equal(calls.length,0);
 allowed=true;clock=start+10*60_000;
 await assert.rejects(restarted.drain(),/outside replay window/);assert.equal(calls.length,0);
 assert.equal(await readFile(path,'utf8'),saved);
 clock=start+60_000;
 assert.equal(await restarted.drain(),true);
 assert.deepEqual(calls,batches.map(b=>JSON.stringify(b)));
 assert.deepEqual(await readdir(dir),[]);

 assert.ok(guardChecks>=6);
 // Reboot between file fsync and publication recovers the exact stage, and
 // reboot after linking but before stage cleanup preserves exactly one poll.
 for(const linked of [false,true]){
   offline=true;calls=[];
   await assert.rejects(restarted.submit(batches),/transport failed/);
   const [pendingName]=await readdir(dir);
   const pending=join(dir,pendingName),stage=pending+".staging";
   const original=await readFile(pending,"utf8");
   if(linked)await link(pending,stage);else await rename(pending,stage);
   offline=false;calls=[];
   const rebooted=await createOracleSnmpSpool(dir,sync,'switch',token,opt);
   assert.equal(await rebooted.drain(),true);
   assert.deepEqual(calls,JSON.parse(original).batches.map(x=>JSON.stringify(x)));
   assert.deepEqual(await readdir(dir),[]);
 }
 // An incomplete or conflicting stage must block collection, preserve bytes
 // and perform zero uploads, including after a collector process restart.
 offline=true;await assert.rejects(restarted.submit(batches),/transport failed/);
 const [pendingName]=await readdir(dir);
 const pending=join(dir,pendingName),stage=pending+".staging";
 const original=await readFile(pending,"utf8");
 await rename(pending,stage);await writeFile(stage,"{");
 offline=false;calls=[];
 await assert.rejects(restarted.drain());
 await assert.rejects(restarted.submit(batches),e=>e.code==="EEXIST");
 assert.equal(await readFile(stage,"utf8"),"{");assert.deepEqual(calls,[]);
 await writeFile(stage,original);
 await writeFile(pending,original,{mode:0o600});
 await assert.rejects(restarted.drain(),/Conflicting Oracle staged and pending/);
 assert.equal(await readFile(stage,"utf8"),original);
 assert.equal(await readFile(pending,"utf8"),original);assert.deepEqual(calls,[]);
 await unlink(stage);await restarted.drain();
 // Loss of the grant/config transport after measurement still preserves bytes.
 allowed=false;calls=[];
 await assert.rejects(restarted.submit(batches),/grant denied/);
 assert.equal(calls.length,0);assert.equal((await readdir(dir)).length,1);
 allowed=true;await restarted.drain();
 const terminal=await createOracleSnmpSpool(dir,sync,'switch',token,{...opt,fetcher:async()=>Response.json({success:false},{status:422})});
 await assert.rejects(terminal.submit(batches),/HTTP 422/);
 assert.equal((await readdir(dir)).length,2);
 await assert.rejects(restarted.drain(),/terminal rejection/);
}finally{await rm(dir,{recursive:true,force:true})}
// OLT uses a different receipt timestamp field. If a later chunk loses its
// ACK, restart must resend the exact original observation, not a new poll.
const oltDir=await mkdtemp(join(tmpdir(),'olt-spool-test-'));
const oltSync={...sync,collectorEndpoint:'https://erp.example.test/api/olt/collector'};
const oltStamp=new Date().toISOString();
const observations=[1,2].map(i=>({device_id:7,snmp_version:'v3',source_timestamp:oltStamp,readings:[{type:'onu',key:'onu'+i,status:'online',rx_power_dbm:-20}]}));
let sent=[],failSecond=true;
const oltOpts={pause:async()=>{},beforeAttempt:async()=>{},fetcher:async(_url,req)=>{
 const b=JSON.parse(req.body);sent.push(req.body);
 if(failSecond&&b.readings[0].key==='onu2')throw Error('offline');
 return Response.json({success:true,device_id:7,accepted:b.readings.length,timestamp:b.source_timestamp,oracle_revision:revision,payload_sha256:req.headers['X-Oracle-Payload-SHA256']});
}};
try{
 const initial=await createOracleSnmpSpool(oltDir,oltSync,'olt',token,oltOpts);
 await assert.rejects(initial.submit(observations),/transport failed/);
 assert.equal(sent.length,4);assert.equal((await readdir(oltDir)).length,1);
 failSecond=false;sent=[];
 const restart=await createOracleSnmpSpool(oltDir,oltSync,'olt',token,oltOpts);
 assert.equal(await restart.drain(),true);
 assert.deepEqual(sent,observations.map(x=>JSON.stringify(x)));
 const wrong=await createOracleSnmpSpool(oltDir,oltSync,'olt',token,{...oltOpts,fetcher:async()=>Response.json({success:true,device_id:8,accepted:1,timestamp:oltStamp})});
 await assert.rejects(wrong.submit(observations),/ACK does not match/);
 assert.equal((await readdir(oltDir)).length,2);
 await assert.rejects(restart.drain(),/terminal rejection/);
}finally{await rm(oltDir,{recursive:true,force:true})}
"""],check=True)
shared_delivery = Path("scripts/snmp-collector-delivery.mjs").read_text()
assert "if(await spool.drain())return \"replayed\"" in shared_delivery
for source in (collector,switch_collector):
    assert "await submitSnmpPoll(" in source and "legacySnmpTokenRequired(" in source
    assert "await runOracleSnmpCycle(" in source
    assert "oracle_spool_directory===undefined?null" not in source
    assert "oracleAuth" not in source
    assert "deliverSnmpBatch(" not in source
print("Oracle SNMP bounded durable spool and exact replay regression passed")

# Managed receiver authorization is inside the SAME transaction as every
# observation; real route handlers, grant cryptography and isolated SQLite.
subprocess.run(["node","--input-type=commonjs","-e",r"""
const assert=require("node:assert/strict"),fs=require("node:fs"),ts=require("typescript"),{DatabaseSync}=require("node:sqlite"),crypto=require("node:crypto");
const auth={digestHex:async s=>crypto.createHash("sha256").update(s).digest("hex"),safeSecretEqual:(a,b)=>a===b};
function load(path,resolve){const m={exports:{}};new Function("require","module","exports",ts.transpileModule(fs.readFileSync(path,"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(resolve,m,m.exports);return m.exports}
const secret=load("app/lib/nms-snmp-secret.server.ts",n=>n==="./auth.server"?auth:n==="./oracle-host-bundle.server"?{getOracleHostBundle:async()=>assert.fail("unexpected bundle")}:assert.fail(n));
const switchLib=load("app/lib/switch-snmp.server.ts",()=>assert.fail("unexpected runtime import"));
const resolve=n=>n==="../lib/auth.server"?auth:n==="../lib/nms-snmp-secret.server"?secret:n==="../lib/switch-snmp.server"?switchLib:n==="../lib/nms-ingest-body.server.mjs"?require("./app/lib/nms-ingest-body.server.mjs"):assert.fail(n);
const oltAction=load("app/routes/api.olt-collector.tsx",resolve).action,switchAction=load("app/routes/api.switch-collector.tsx",resolve).action;
const sqlite=new DatabaseSync(":memory:");
sqlite.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);"+
 "CREATE TABLE network_devices(id INTEGER PRIMARY KEY,device_type TEXT,type TEXT,status TEXT,management_host TEXT,ip_address TEXT,branch_id INTEGER,pop_id INTEGER,vendor TEXT,brand TEXT);"+
 "CREATE TABLE nms_device_settings(device_id INTEGER PRIMARY KEY,snmp_port INTEGER,snmp_version TEXT,connection_mode TEXT,snmp_credential_ciphertext TEXT,polling_enabled INTEGER);"+
 "CREATE TABLE switch_snmp_ports_latest(device_id INTEGER,if_index INTEGER,if_name TEXT,if_alias TEXT,port_type TEXT,status TEXT,speed_bps INTEGER,rx_bytes INTEGER,tx_bytes INTEGER,rx_bps INTEGER,tx_bps INTEGER,source_timestamp TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(device_id,if_index));"+
 "CREATE TABLE switch_snmp_traffic_samples(device_id INTEGER,if_index INTEGER,source_timestamp TEXT,rx_bytes INTEGER,tx_bytes INTEGER,rx_bps INTEGER,tx_bps INTEGER,PRIMARY KEY(device_id,if_index,source_timestamp));"+
 "CREATE TABLE olt_connector_configs(device_id INTEGER UNIQUE,vendor_key TEXT,management_host TEXT,snmp_version TEXT,polling_enabled INTEGER,connection_status TEXT,last_attempt_at TEXT,last_success_at TEXT,last_error_code TEXT,updated_at TEXT);"+
 "CREATE TABLE olt_connector_samples(device_id INTEGER,sample_type TEXT,item_key TEXT,status TEXT,rx_power_dbm REAL,tx_power_dbm REAL,source_timestamp TEXT,payload_json TEXT);");
let race=null;
const db={prepare(sql){return {bind(...args){return {sql,args,first:async()=>sqlite.prepare(sql).get(...args)}}}},async batch(statements){if(race){const f=race;race=null;f()}sqlite.exec("BEGIN");try{const out=statements.map(({sql,args})=>sql.startsWith("SELECT ")?{results:sqlite.prepare(sql).all(...args)}:sqlite.prepare(sql).run(...args));sqlite.exec("COMMIT");return out}catch(e){sqlite.exec("ROLLBACK");throw e}}};
const key="a".repeat(64),generation="b".repeat(64),nonce="c".repeat(64),wrap="ab".repeat(32),legacy="z".repeat(32);
const env={DB:db,NID_ENCRYPTION_KEY:wrap,SWITCH_COLLECTOR_TOKEN:legacy,OLT_COLLECTOR_TOKEN:legacy};
const regKey="nms.oracle.sync.registration.v1",put=(k,v)=>sqlite.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)").run(k,JSON.stringify(v));
const count=t=>sqlite.prepare("SELECT count(*) n FROM "+t).get().n;
(async()=>{
 const reg={token_hash:await auth.digestHex(key),generation};put(regKey,reg);
 const cipher=await secret.encryptNmsSnmpCredential({community:"fixture-read-only"},wrap);
 const stamp=new Date().toISOString(),name="fixture",oid="1.3.6.1.4.1.99999";
 for(const [id,kind,action,tables] of [[7,"switch",switchAction,["switch_snmp_ports_latest","switch_snmp_traffic_samples"]],[8,"olt",oltAction,["olt_connector_configs","olt_connector_samples"]]]){
  const host="10.44.0."+id,grantKey="nms.oracle.sync.device.v1."+id;
  sqlite.prepare("INSERT INTO network_devices VALUES(?,?,NULL,'active',?,NULL,1,2,'fixture',NULL)").run(id,kind,host);
  sqlite.prepare("INSERT INTO nms_device_settings VALUES(?,161,'v2c','wireguard_snmp',?,0)").run(id,cipher);
  const revision=await auth.digestHex(JSON.stringify([id,kind,host,161,"v2c","wireguard_snmp",1,2,cipher,name,oid,nonce]));
  const grant={generation,authorization_nonce:nonce,revision,expected_sys_name:name,expected_sys_object_id:oid,last_result:"passed",verified_at:stamp,approved:true};
  put(grantKey,grant);
  const config=await secret.oracleSyncMachine(new Request("https://erp.example.test/api/nms/agent-config?collector=oracle&device_id="+id+"&collection=1",{headers:{Authorization:"Bearer "+key}}),env);
  assert.equal(config.status,200);const token=(await config.json()).ingest_token;assert.match(token,/^[a-f0-9]{64}$/);assert.notEqual(token,key);
  const payload={device_id:id,snmp_version:"v2c",source_timestamp:stamp,...(kind==="olt"?{readings:[{type:"onu",key:"onu1",status:"online"}]}:{ports:[{if_index:1,status:"up"}]})};
  const send=(bearer=token,rev=revision,body=payload,digest)=>action({request:new Request("https://erp.example.test/api/"+kind+"/collector",{method:"POST",headers:{Authorization:"Bearer "+bearer,"Content-Type":"application/json",...(rev===null?{}:{"X-Oracle-Grant-Revision":rev}),...(digest===undefined?{}:{"X-Oracle-Payload-SHA256":digest})},body:JSON.stringify(body)}),context:{cloudflare:{env}}});
  const baseline=tables.map(count);
  // Untrusted managed headers do not bypass bounded UTF-8 reads, including
  // missing/understated length. No grant lookup or database write is needed.
  const rawRequest=(bearer,rev,body,length)=>action({request:new Request("https://erp.example.test/api/"+kind+"/collector",{method:"POST",headers:{Authorization:"Bearer "+bearer,"Content-Type":"application/json",...(rev===null?{}:{"X-Oracle-Grant-Revision":rev}),...(length===undefined?{}:{"Content-Length":length})},body,duplex:"half"}),context:{cloudflare:{env:{...env,DB:{prepare(){assert.fail("invalid request reached database")}}}}}});
  const limit=kind==="olt"?65536:160000;
  for(const [bearer,rev] of [[token,revision],[legacy,null]]){
   let cancelled=false;
   const stream=new ReadableStream({start(c){c.enqueue(new Uint8Array(limit));c.enqueue(new Uint8Array([0]));},cancel(){cancelled=true}});
   assert.equal((await rawRequest(bearer,rev,stream,"1")).status,413);
   assert.equal(cancelled,true);
   assert.equal((await rawRequest(bearer,rev,new Uint8Array([0x22,0xff,0x22]))).status,400);
   assert.equal((await rawRequest(bearer,rev,'"'+ "অ".repeat(Math.ceil(limit/3)) +'"')).status,413);
  }
  assert.equal((await rawRequest("bad",revision,"{}")).status,401);
  assert.equal((await rawRequest(token,"bad","{}")).status,409);
  assert.deepEqual(tables.map(count),baseline);
  assert.equal((await send(key)).status,401);
  assert.equal((await send(legacy)).status,401);
  assert.equal((await send(token,null)).status,401);
  assert.equal((await send(token,"d".repeat(64))).status,409);
  assert.equal((await send(token,revision,{...payload,snmp_version:"v3"})).status,409);
  assert.deepEqual(tables.map(count),baseline);
  for(const [mutate,restore] of [
   [()=>put(grantKey,{revoked:true}),()=>put(grantKey,grant)],
   [()=>put(regKey,{...reg,generation:"e".repeat(64)}),()=>put(regKey,reg)],
   [()=>sqlite.prepare("UPDATE network_devices SET pop_id=3 WHERE id=?").run(id),()=>sqlite.prepare("UPDATE network_devices SET pop_id=2 WHERE id=?").run(id)],
   [()=>sqlite.prepare("UPDATE nms_device_settings SET snmp_port=1161 WHERE device_id=?").run(id),()=>sqlite.prepare("UPDATE nms_device_settings SET snmp_port=161 WHERE device_id=?").run(id)]
  ]){race=mutate;assert.equal((await send()).status,409);assert.deepEqual(tables.map(count),baseline);restore()}
  const digest=crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  assert.equal((await send(token,revision,payload,"0".repeat(64))).status,409);
  assert.equal((await send(token,revision,payload,"bad")).status,422);
  assert.equal((await send(legacy,null,payload,digest)).status,422);
  assert.deepEqual(tables.map(count),baseline);
  const ok=await send(token,revision,payload,digest);assert.equal(ok.status,200);
  const exact=await ok.json();assert.equal(exact.oracle_revision,revision);assert.equal(exact.payload_sha256,digest);
  const digestRetry=await send(token,revision,payload,digest);assert.equal(digestRetry.status,200);
  assert.equal((await digestRetry.json()).payload_sha256,digest);
  assert.deepEqual(tables.map(count),baseline.map(n=>n+1));
  const legacyManaged=await send();assert.equal(legacyManaged.status,200);assert.equal((await legacyManaged.json()).payload_sha256,undefined);assert.deepEqual(tables.map(count),baseline.map(n=>n+1));
  put(grantKey,{...grant,approved:false});assert.equal((await send()).status,409);
  // The legacy collector protocol remains independent of managed grants.
  assert.equal((await send(legacy,null)).status,200);
 }
 sqlite.close();console.log("Oracle managed OLT/Switch device bearer and atomic revocation races passed");
})().catch(e=>{console.error(e);process.exitCode=1});
"""],check=True)
