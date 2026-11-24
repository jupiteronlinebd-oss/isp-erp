#!/usr/bin/env node
/**
 * JupiterBD SWITCH read-only SNMP v2c collector.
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
import {deliverSnmpBatch,collectSnmpPaths,pullOracleSnmpConfig,verifyOracleSnmpConfig} from "./snmp-collector-delivery.mjs";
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
const num=value=>{const n=Number(text(value));return Number.isFinite(n)&&n>=0&&Number.isSafeInteger(n)?n:null;};
const counter64=value=>{
 if(value===undefined||value===null)return null;
 if(typeof value==="bigint")return value>=0n?value:null;
 if(Buffer.isBuffer(value)){
   // net-snmp represents Counter64 as an eight-byte network-order buffer.
   if(value.length===8)return value.readBigUInt64BE();
   const str=value.toString("ascii").trim();
   return /^\d+$/.test(str)?BigInt(str):null;
 }
 const str=String(value).trim();
 return /^\d+$/.test(str)?BigInt(str):null;
};
const safeCounter=value=>value!==null&&value<=BigInt(Number.MAX_SAFE_INTEGER)?Number(value):null;
function walk(session,oid){
 return new Promise((resolve,reject)=>{
  const records=new Map();let count=0,tooMany=false;
  session.subtree(oid,12,values=>{
   for(const v of values){
    if(snmp.isVarbindError(v)||!v.oid.startsWith(oid+"."))continue;
    const index=Number(v.oid.slice(oid.length+1));
    if(!Number.isSafeInteger(index)||index<1)continue;
    records.set(index,v.value);
    if(++count>1000){tooMany=true;return true;}
   }
   return false;
  },error=>error?reject(error):tooMany?reject(new Error("SNMP table limit exceeded")):resolve(records));
 });
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function poll(switchConfig,credential=null,revision="legacy"){
 const deviceId=Number(switchConfig.device_id);
 const host=String(switchConfig.host||"");
 const port=Number(switchConfig.port||161);
 const communityName=String(switchConfig.community_env||"SWITCH_SNMP_COMMUNITY");
 if(!Number.isSafeInteger(deviceId)||deviceId<1||!/^[a-zA-Z0-9.-]+$/.test(host)||!Number.isSafeInteger(port)||port<1||port>65535)
  throw Error("Invalid configured switch device id, host or SNMP port");
 if(!credential&&(!/^[A-Z][A-Z0-9_]*$/.test(communityName)||!process.env[communityName]))
  throw Error("Set environment secret "+communityName);
 const measured=await collectSnmpPaths({...switchConfig,host,port},"v2c",
  path=>snmp.createSession(path.host,credential?.community??process.env[communityName],{version:snmp.Version2c,port:path.port,timeout:3500,retries:1,transport:"udp4"}),
  async session=>{
    const columns={};
    for(const [name,oid] of Object.entries(OIDS))columns[name]=await walk(session,oid);
    return columns;
  },vb=>snmp.isVarbindError(vb));
 const columns=measured.data;
 const pathKey=revision+":"+measured.mode+":"+measured.index;
 if(previousPath.has(deviceId)&&previousPath.get(deviceId)!==pathKey){
   for(const key of previous.keys())if(key.startsWith(deviceId+":"))previous.delete(key);
 }
 previousPath.set(deviceId,pathKey);
 const now=Date.now(),stamp=new Date(now).toISOString(),ports=[];
  const indexes=new Set([...columns.ifName.keys(),...columns.ifDescr.keys()]);
  for(const idx of [...indexes].sort((a,b)=>a-b)){
   if(ports.length>=450)break;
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
   const speedBps=highMbps!=null?highMbps*1_000_000:null;
   const rx=counter64(columns.ifHCInOctets.get(idx)),tx=counter64(columns.ifHCOutOctets.get(idx));
   const key=deviceId+":"+idx;
   const prev=previous.get(key);
   const elapsed=prev?(now-prev.at)/1000:0;
   const rate=(cur,prior)=>{
     if(cur===null||prior===null||prior===undefined||cur<prior||elapsed<2)return null;
     const bps=Number(cur-prior)*8/elapsed;
     return Number.isSafeInteger(Math.round(bps))&&bps<=1_000_000_000_000?Math.round(bps):null;
   };
   const rxBps=rate(rx,prev?.rx??null),txBps=rate(tx,prev?.tx??null);
   if(rx!=null||tx!=null)previous.set(key,{rx,tx,at:now});
   ports.push({if_index:idx,if_name:name.slice(0,90),if_descr:descr.slice(0,120),
      if_alias:text(columns.ifAlias.get(idx)).slice(0,200),if_type:type,status,
      speed_bps:speedBps,rx_bytes:safeCounter(rx),tx_bytes:safeCounter(tx),rx_bps:rxBps,tx_bps:txBps});
  }
  if(!ports.length){console.warn("No verified physical Ethernet ports from switch "+deviceId);return;}
  // Maximum receiver batch is 512 ports and 160kB; split large sets safely.
  for(let i=0;i<ports.length;i+=80){
    await deliverSnmpBatch(endpoint,token,{device_id:deviceId,snmp_version:"v2c",source_timestamp:stamp,ports:ports.slice(i,i+80)});
  }
  console.log("Switch "+deviceId+": "+ports.length+" physical port readings uploaded; path "+measured.mode+" "+measured.index);
}
let running=true;process.on("SIGINT",()=>{running=false;});process.on("SIGTERM",()=>{running=false;});
do{
 for(const switchConfig of config.switches){
  if(!running)break;
  try{
    if(switchConfig.oracle_sync!==undefined){
      const key=process.env.JUPITER_ORACLE_CONFIG_TOKEN||"";
      const sync=await pullOracleSnmpConfig(switchConfig,"switch",key);
      const ready=await verifyOracleSnmpConfig(sync,path=>snmp.createSession(path.host,sync.credential.community,{version:snmp.Version2c,port:path.port,timeout:3500,retries:1,transport:"udp4"}),vb=>snmp.isVarbindError(vb),key);
      if(ready&&running)await poll(sync.device,sync.credential,sync.revision);
    }else await poll(switchConfig);
  }catch(e){console.error("Switch "+switchConfig.device_id+": "+(switchConfig.oracle_sync!==undefined?"Oracle configuration/test or collection unavailable":(e instanceof Error?e.message:String(e))));}
 }
 if(running)await sleep(interval*1000);
}while(running);
