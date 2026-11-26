#!/usr/bin/env node
/**
 * JupiterBD SWITCH read-only SNMP v2c / explicitly configured v3 collector.
 *
 * On a trusted machine with access to the switch's management LAN:
 * npm install net-snmp
 * export SWITCH_COLLECTOR_TOKEN=...       (Cloudflare SWITCH_COLLECTOR_TOKEN)
 * export SWITCH_SNMP_COMMUNITY=...        (SNMP community with GET-only ACL)
 * node scripts/switch-snmp-readonly-collector.mjs config.json
 *
 * The collector uses IF-MIB / IF-X-MIB standard GET-BULK subtree only.
 * NO SET calls, NO RouterOS configuration changes, NO secrets in HTTPS body.
 */
import {readFile} from "node:fs/promises";
import {deliverSnmpBatch,collectSnmpPaths,pullOracleSnmpConfig,verifyOracleSnmpConfig,oracleCollectionGuard,walkSnmpColumn,parseSnmpUint32,parseSnmpCounter64,calculateSnmpRateBps,boundedSwitchIndexes,switchSnmpVersion,openSwitchSnmpSession,createOracleSnmpSpool} from "./snmp-collector-delivery.mjs";
const cfgPath=process.argv[2]||process.env.SWITCH_COLLECTOR_CONFIG;
if(!cfgPath)throw Error("Supply a switch collector JSON config path");
const config=JSON.parse(await readFile(cfgPath,"utf8"));
const endpoint=new URL(config.endpoint||"https://erp.jupiterbd.net/api/switch/collector");
if(endpoint.protocol!=="https:"||endpoint.pathname!=="/api/switch/collector"||endpoint.username||endpoint.password||endpoint.search||endpoint.hash)
 throw Error("Endpoint must be HTTPS /api/switch/collector without embedded credentials");
const token=process.env.SWITCH_COLLECTOR_TOKEN||"";
if(token.length<32)throw Error("Set SWITCH_COLLECTOR_TOKEN secret (minimum 32 chars)");
if(!Array.isArray(config.switches)||config.switches.length<1)throw Error("No switches in collector config");
const interval=Number(config.interval_seconds||60);
if(!Number.isSafeInteger(interval)||interval<30||interval>3600)throw Error("interval_seconds must be 30–3600");
const lib=await import("net-snmp");const snmp=lib.default||lib;
const OIDS={
 ifDescr:"1.3.6.1.2.1.2.2.1.2",
 ifType:"1.3.6.1.2.1.2.2.1.3",
 ifOperStatus:"1.3.6.1.2.1.2.2.1.8",
 ifName:"1.3.6.1.2.1.31.1.1.1.1",
 ifHCInOctets:"1.3.6.1.2.1.31.1.1.1.6",
 ifHCOutOctets:"1.3.6.1.2.1.31.1.1.1.10",
 ifHighSpeed:"1.3.6.1.2.1.31.1.1.1.15",
 ifAlias:"1.3.6.1.2.1.31.1.1.1.18"
};
const previous=new Map();
const previousPath=new Map();
const text=value=>Buffer.isBuffer(value)?value.toString("utf8").trim():String(value??"").trim();
const num=parseSnmpUint32;
const counter64=parseSnmpCounter64;
const safeCounter=value=>value!==null&&value<=BigInt(Number.MAX_SAFE_INTEGER)?Number(value):null;
function walk(session,oid){
 return walkSnmpColumn(session,oid,{
   repetitions:12,maxRows:1000,
   parseIndex:suffix=>/^[1-9]\d*$/.test(suffix)&&Number.isSafeInteger(Number(suffix))?Number(suffix):null,
   isVarbindError:vb=>snmp.isVarbindError(vb)
 });
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function poll(switchConfig,credential=null,revision="legacy",beforeAttempt,spool,oracleAuth){
 const deviceId=Number(switchConfig.device_id);
 const host=String(switchConfig.host||"");
 const port=Number(switchConfig.port||161);
 if(!Number.isSafeInteger(deviceId)||deviceId<1||!/^[a-zA-Z0-9.-]+$/.test(host)||!Number.isSafeInteger(port)||port<1||port>65535)
  throw Error("Invalid configured switch device id, host or SNMP port");
 const device={...switchConfig,host,port};
 const version=switchSnmpVersion(device);
 const measured=await collectSnmpPaths(device,version,
  path=>openSwitchSnmpSession(snmp,device,path,credential),
  async session=>{
    const columns={};
    for(const [name,oid] of Object.entries(OIDS))columns[name]=await walk(session,oid);
    return columns;
  },vb=>snmp.isVarbindError(vb));
 const columns=measured.data;
 const pathKey=revision+":"+version+":"+measured.mode+":"+measured.index;
 if(previousPath.has(deviceId)&&previousPath.get(deviceId)!==pathKey){
   for(const key of previous.keys())if(key.startsWith(deviceId+":"))previous.delete(key);
 }
 previousPath.set(deviceId,pathKey);
 // Wall time labels the observation; monotonic time measures the rate.
 const now=performance.now(),stamp=new Date().toISOString(),ports=[],observed=new Set();
  const indexes=boundedSwitchIndexes(columns.ifName,columns.ifDescr);
  for(const idx of indexes){
   const name=text(columns.ifName.get(idx)||columns.ifDescr.get(idx));
   const descr=text(columns.ifDescr.get(idx));
   if(!name)continue;
   const type=num(columns.ifType.get(idx));
   // ifType=6 EthernetCsmacd; exclude bridge, VLAN, loopback, LAG and tunnels.
   if(type!==6)continue;
   if(/^(?:vlan|loopback|bridge|br\d|null|tunnel|veth|eth-trunk|port-channel)/i.test(name))continue;
   const statusEnum=num(columns.ifOperStatus.get(idx));
   const status=statusEnum===1?"up":statusEnum===2?"down":"unknown";
   const highMbps=num(columns.ifHighSpeed.get(idx));
   const speedBps=highMbps!=null&&highMbps>0?highMbps*1_000_000:null;
   const rx=counter64(columns.ifHCInOctets.get(idx)),tx=counter64(columns.ifHCOutOctets.get(idx));
   const key=deviceId+":"+idx;
   observed.add(key);
   // Reused ifIndex, changed interface name, missing counters or a long
   // sampling outage cannot establish a comparable bandwidth baseline.
   const previousSample=previous.get(key);
   const prev=previousSample?.name===name?previousSample:null;
   const elapsed=prev?(now-prev.at)/1000:0;
   const maxGap=Math.max(120,interval*3);
   const rxBps=calculateSnmpRateBps(rx,prev?.rx,elapsed,maxGap);
   const txBps=calculateSnmpRateBps(tx,prev?.tx,elapsed,maxGap);
   if(rx!=null||tx!=null)previous.set(key,{rx,tx,at:now,name});
   else previous.delete(key);
   ports.push({if_index:idx,if_name:name.slice(0,90),if_descr:descr.slice(0,120),
      if_alias:text(columns.ifAlias.get(idx)).slice(0,200),if_type:type,status,
      speed_bps:speedBps,rx_bytes:safeCounter(rx),tx_bytes:safeCounter(tx),rx_bps:rxBps,tx_bps:txBps});
  }
  for(const key of previous.keys())
   if(key.startsWith(deviceId+":")&&!observed.has(key))previous.delete(key);
  if(!ports.length){console.warn("No verified physical Ethernet ports from switch "+deviceId);return;}
  // Maximum receiver batch is 512 ports and 160kB; split large sets safely.
  const batches=[];
  for(let i=0;i<ports.length;i+=80){
    batches.push({device_id:deviceId,snmp_version:version,source_timestamp:stamp,ports:ports.slice(i,i+80)});
  }
  if(spool)await spool.submit(batches);
  else for(const batch of batches)await deliverSnmpBatch(endpoint,oracleAuth?oracleAuth.token:token,batch,{beforeAttempt,...(oracleAuth?{oracleRevision:oracleAuth.revision}:{})});
  console.log("Switch "+deviceId+": "+ports.length+" physical port readings uploaded; path "+measured.mode+" "+measured.index);
}
let running=true;process.on("SIGINT",()=>{running=false;});process.on("SIGTERM",()=>{running=false;});
do{
 for(const switchConfig of config.switches){
  if(!running)break;
  try{
    if(switchConfig.oracle_sync!==undefined){
      const key=process.env.JUPITER_ORACLE_CONFIG_TOKEN||"";
      const sync=await pullOracleSnmpConfig(switchConfig,"switch",key,{collectorEndpoint:config.endpoint});
      const ready=await verifyOracleSnmpConfig(sync,path=>openSwitchSnmpSession(snmp,sync.device,path,sync.credential),vb=>snmp.isVarbindError(vb),key);
      if(ready&&running){
        const guard=oracleCollectionGuard(sync,"switch",key);
        const spool=config.oracle_spool_directory===undefined?null:await createOracleSnmpSpool(config.oracle_spool_directory,sync,"switch",sync.ingestToken,{beforeAttempt:guard});
        if(spool)await spool.drain();
        await guard();
        if(running)await poll(sync.device,sync.credential,sync.revision,guard,spool,{token:sync.ingestToken,revision:sync.revision});
      }
    }else await poll(switchConfig);
  }catch(e){console.error("Switch "+switchConfig.device_id+": "+(switchConfig.oracle_sync!==undefined?"Oracle configuration/test or collection unavailable":switchConfig.snmp_version==="v3"?"Switch SNMPv3 configuration or collection unavailable":(e instanceof Error?e.message:String(e))));}
 }
 if(running)await sleep(interval*1000);
}while(running);
