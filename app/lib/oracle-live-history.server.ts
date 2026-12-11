/** Typed optional measurements for the existing live/IPAM/status readers.
 * ERP callers resolve current scope and source watermarks, then recheck current
 * permissions, inventory, targets and collection policy after the complete IO.
 */
import {oracleRecordedHistoryMode,requestOracleHistoryRead,type OracleHistoryEnv,type HistoryCoverage,type OraclePrimaryReadSession} from "./oracle-history.server";

export type OracleLiveTarget={target_key:string;name:string;address:string;updated_at:string};
export type OracleLiveMinimum={network_router_ping_samples:number;network_custom_ping_samples:number;network_traffic_samples:number};
export type OracleLivePing={target_key:string;target_label:string;latency_ms:number|null;packet_loss:number|null;status:string;observed_at:string|null};
export type OracleLiveTraffic={rx_bps:number;tx_bps:number;observed_at:string};
export type OracleLiveReadings={pings?:OracleLivePing[];traffic?:OracleLiveTraffic|null;history?:OracleLiveTraffic[]};
export type OracleIpamProbe={destination_ip:string|null;latency_ms:number;source_timestamp:string};
export type OracleLiveRouter={id:number;name:string;mikrotik_router_id:number|null};
export type OracleStatusPing={
  id:number;router_id:number;event_id:string;target_key:string;target_label:string;target_address:string|null;
  status:string;latency_ms:number|null;packet_loss:number|null;source_timestamp:string;received_at:string;
  raw_payload:string|null;source_ip:string|null;destination_ip:string|null;wan_interface:string|null;gateway_ip:string|null;
  router_name:string;mikrotik_router_id?:number|null;sample_rank?:number;
};
export type OracleStatusTraffic={
  id:number;router_id:number;router_name:string;interface_name:string;rx_bps:number;tx_bps:number;
  source_timestamp:string;received_at:string;previous_source_timestamp:string|null;
  previous_rx_bps:number|null;previous_tx_bps:number|null;elapsed_seconds:number|null;
};
export type OracleStatusMeasurements={pingSamples:OracleStatusPing[];pingHistory:OracleStatusPing[];trafficSamples:OracleStatusTraffic[]};
type Obj=Record<string,unknown>;
type Table=keyof OracleLiveMinimum;
type Kind=keyof OracleStatusMeasurements;
const PING="network_router_ping_samples",CUSTOM="network_custom_ping_samples",TRAFFIC="network_traffic_samples";
const TABLES:Table[]=[PING,CUSTOM,TRAFFIC];
const KINDS:Kind[]=["pingSamples","pingHistory","trafficSamples"];
const encoder=new TextEncoder();
const unavailable=():never=>{throw new Error("Oracle history unavailable");};
const object=(v:unknown):v is Obj=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const integer=(v:unknown,min=0):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min;
const finite=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>=0;
const text=(v:unknown,max=8192):v is string=>typeof v==="string"&&encoder.encode(v).length<=max&&!v.includes("\0");
const stamp=(v:unknown):v is string=>text(v,64)&&Number.isFinite(Date.parse(v));
const nullable=(v:unknown,max=8192):v is string|null=>v===null||text(v,max);
const nullableNumber=(v:unknown):v is number|null=>v===null||finite(v);
const safeNow=(v:unknown):v is number=>integer(v)&&v<=8_000_000_000_000_000;
// SQLite's default BINARY collation compares UTF-8 bytes, not JavaScript's
// UTF-16 code units. Canonical router names can contain either kind of Unicode.
const binaryCompare=(a:string,b:string):number=>{
  const left=encoder.encode(a),right=encoder.encode(b),length=Math.min(left.length,right.length);
  for(let i=0;i<length;i++)if(left[i]!==right[i])return left[i]-right[i];
  return left.length-right.length;
};

function targets(values:readonly OracleLiveTarget[]):OracleLiveTarget[]{
  if(!Array.isArray(values)||values.length>256)return unavailable();
  const keys=new Set<string>();
  return values.map(row=>{
    if(!object(row)||typeof row.target_key!=="string"||!/^custom_[0-9a-f]{24}$/.test(row.target_key)||keys.has(row.target_key)||
       !text(row.name)||!row.name.length||typeof row.address!=="string"||!row.address.length||row.address.length>253||
       /[\u0000-\u0020\u007f]/.test(row.address)||!stamp(row.updated_at))return unavailable();
    keys.add(row.target_key);
    // Callers can read additional canonical columns, but no extra authority or
    // private data is sent to the history receiver.
    return {target_key:row.target_key,name:row.name,address:row.address,updated_at:row.updated_at};
  });
}

function ids(values:readonly number[]):void{
  if(!Array.isArray(values)||!values.length||values.length>5000||values.some(id=>!integer(id,1))||new Set(values).size!==values.length)return unavailable();
}

function minimum(values:Partial<OracleLiveMinimum>,tables:Table[]):Obj{
  if(!object(values)||tables.some(table=>!integer(values[table])))return unavailable();
  return Object.fromEntries(tables.map(table=>[table,values[table]]));
}

function receipt(result:Obj,min:Partial<OracleLiveMinimum>,tables:Table[]):{coverage:Partial<Record<Table,HistoryCoverage>>;snapshot:OracleLiveMinimum}{
  if(!object(result.coverage)||!object(result.snapshot_through_ids))return unavailable();
  const coverage:Partial<Record<Table,HistoryCoverage>>={};
  for(const table of tables){
    const row=result.coverage[table],floor=min[table];
    if(!integer(floor)||!object(row)||!integer(row.through_id)||row.through_id<floor||!integer(row.row_count)||
       !integer(row.source_sequence)||row.source_sequence<row.through_id)return unavailable();
    coverage[table]={through_id:row.through_id,row_count:row.row_count,source_sequence:row.source_sequence};
  }
  const snapshot={} as OracleLiveMinimum;
  for(const table of TABLES){
    const value=result.snapshot_through_ids[table];
    if(!integer(value)||value<(min[table]??0)||(coverage[table]&&value>coverage[table]!.through_id))return unavailable();
    snapshot[table]=value;
  }
  return {coverage,snapshot};
}

/** Use the existing report DTO validators for both transports. The primary
 * session is obtained only from a canonical pin and is shared by its caller. */
async function readLiveReport(env:OracleHistoryEnv,tenant:string,operation:"router_live"|"ipam_probes",query:Obj,primary?:OraclePrimaryReadSession):Promise<Obj>{
  const mode=oracleRecordedHistoryMode(env);
  if(mode==="primary"){
    if(!primary||primary.tenant!==tenant)return unavailable();
    return primary.read(operation,query);
  }
  if(mode!=="legacy"||primary!==undefined)return unavailable();
  return requestOracleHistoryRead(env,tenant,operation,query);
}

/** Preserves the four-argument legacy reader's result shape and freshness rules. */
export async function readOracleWorkspaceLive(env:OracleHistoryEnv,input:{
  tenant:string;routerIds:readonly number[];targets:readonly OracleLiveTarget[];minimum:OracleLiveMinimum;asOfMs:number;ping:boolean;graph:boolean;
},primary?:OraclePrimaryReadSession):Promise<OracleLiveReadings>{
  ids(input.routerIds);
  const saved=targets(input.targets),byKey=new Map(saved.map(row=>[row.target_key,row]));
  if(!safeNow(input.asOfMs)||typeof input.ping!=="boolean"||typeof input.graph!=="boolean"||!input.ping&&!input.graph)return unavailable();
  const result=await readLiveReport(env,input.tenant,"router_live",{router_ids:input.routerIds,targets:saved,
    minimum_through_ids:minimum(input.minimum,TABLES),now_ms:input.asOfMs,ping:input.ping,graph:input.graph},primary);
  const proof=receipt(result,input.minimum,TABLES),output:OracleLiveReadings={};
  if(input.ping){
    if(!Array.isArray(result.pings)||result.pings.length>100||result.pings.length>proof.coverage[PING]!.row_count+proof.coverage[CUSTOM]!.row_count+saved.length)return unavailable();
    const keys=new Set<string>();
    output.pings=result.pings.map(row=>{
      if(!object(row)||!text(row.target_key,128)||!row.target_key||keys.has(row.target_key)||!text(row.target_label)||
         !nullableNumber(row.latency_ms)||!nullableNumber(row.packet_loss)||row.packet_loss!==null&&row.packet_loss>100||
         !text(row.status,128)||!row.status)return unavailable();
      const target=byKey.get(row.target_key);
      if(row.target_key.startsWith("custom_")&&(!target||row.target_label!==target.name))return unavailable();
      if(row.observed_at===null){
        if(!target||row.latency_ms!==null||row.packet_loss!==null||row.status!=="unknown")return unavailable();
      }else if(!stamp(row.observed_at)||Date.parse(row.observed_at)<input.asOfMs-180000||Date.parse(row.observed_at)>input.asOfMs||
        target&&Date.parse(row.observed_at)<Date.parse(target.updated_at))return unavailable();
      keys.add(row.target_key);
      return {target_key:row.target_key,target_label:row.target_label,latency_ms:row.latency_ms,packet_loss:row.packet_loss,status:row.status,observed_at:row.observed_at};
    });
  }else if("pings" in result)return unavailable();
  if(input.graph){
    const parse=(row:unknown,age:number):OracleLiveTraffic=>{
      if(!object(row)||!finite(row.rx_bps)||!finite(row.tx_bps)||!stamp(row.observed_at)||
         Date.parse(row.observed_at)<input.asOfMs-age||Date.parse(row.observed_at)>input.asOfMs)return unavailable();
      return {rx_bps:row.rx_bps,tx_bps:row.tx_bps,observed_at:row.observed_at};
    };
    output.traffic=result.traffic===null?null:parse(result.traffic,180000);
    if(!Array.isArray(result.history)||result.history.length>60||result.history.length>proof.coverage[TRAFFIC]!.row_count||
       output.traffic!==null&&proof.coverage[TRAFFIC]!.row_count<1)return unavailable();
    output.history=result.history.map(row=>parse(row,3600000));
    for(let i=1;i<output.history.length;i++)if(binaryCompare(output.history[i-1].observed_at,output.history[i].observed_at)>0)return unavailable();
  }else if("traffic" in result||"history" in result)return unavailable();
  return output;
}

/** Keeps IPAM's original lexical cutoff, address matching and null semantics. */
export async function readOracleIpamProbes(env:OracleHistoryEnv,input:{
  tenant:string;routerId:number;targets:readonly OracleLiveTarget[];minimum:Pick<OracleLiveMinimum,typeof PING|typeof CUSTOM>;cutoff:string;
},primary?:OraclePrimaryReadSession):Promise<OracleIpamProbe[]>{
  if(!integer(input.routerId,1)||!stamp(input.cutoff))return unavailable();
  const saved=targets(input.targets),tables:Table[]=[PING,CUSTOM];
  const result=await readLiveReport(env,input.tenant,"ipam_probes",{router_id:input.routerId,targets:saved,
    minimum_through_ids:minimum(input.minimum,tables),cutoff:input.cutoff},primary);
  const proof=receipt(result,input.minimum,tables);
  if(!Array.isArray(result.rows)||result.rows.length>saved.length+1||result.rows.length>proof.coverage[PING]!.row_count+proof.coverage[CUSTOM]!.row_count)return unavailable();
  let previous="";
  return result.rows.map(row=>{
    if(!object(row)||!nullable(row.destination_ip,1024)||!finite(row.latency_ms)||!stamp(row.source_timestamp)||
       binaryCompare(row.source_timestamp,input.cutoff)<0||binaryCompare(row.source_timestamp,previous)<0)return unavailable();
    previous=row.source_timestamp;
    return {destination_ip:row.destination_ip,latency_ms:row.latency_ms,source_timestamp:row.source_timestamp};
  });
}

function pingRow(value:unknown,family:string,kind:Kind,mode:"ping"|"full",routers:Map<number,OracleLiveRouter>,saved:Map<string,OracleLiveTarget>,snapshot:OracleLiveMinimum):OracleStatusPing{
  if(!object(value)||!integer(value.id,1)||!integer(value.router_id,1))return unavailable();
  const router=routers.get(value.router_id),table=family==="router_ping"?PING:family==="custom_ping"?CUSTOM:null;
  if(!router||table===null||value.id>snapshot[table]||value.router_name!==router.name||mode==="full"&&family!=="router_ping"||
     !text(value.event_id,8192)||!value.event_id||!text(value.target_key,128)||!value.target_key||!text(value.target_label)||
     !nullable(value.target_address,1024)||!text(value.status,128)||!value.status||!nullableNumber(value.latency_ms)||
     !nullableNumber(value.packet_loss)||value.packet_loss!==null&&value.packet_loss>100||!stamp(value.source_timestamp)||!stamp(value.received_at)||
     !nullable(value.raw_payload,1024*1024)||!nullable(value.source_ip,1024)||!nullable(value.destination_ip,1024)||
     !nullable(value.wan_interface,8192)||!nullable(value.gateway_ip,1024))return unavailable();
  if(mode==="ping"&&value.mikrotik_router_id!==router.mikrotik_router_id||mode==="full"&&kind==="pingSamples"&&value.sample_rank!==1)return unavailable();
  if(family==="custom_ping"){
    const target=saved.get(value.target_key);
    if(!target||value.target_address!==target.address||Date.parse(value.source_timestamp)<Date.parse(target.updated_at))return unavailable();
  }
  return {id:value.id,router_id:value.router_id,event_id:value.event_id,target_key:value.target_key,target_label:value.target_label,
    target_address:value.target_address,status:value.status,latency_ms:value.latency_ms,packet_loss:value.packet_loss,
    source_timestamp:value.source_timestamp,received_at:value.received_at,raw_payload:value.raw_payload,source_ip:value.source_ip,
    destination_ip:value.destination_ip,wan_interface:value.wan_interface,gateway_ip:value.gateway_ip,router_name:router.name,
    ...(mode==="ping"?{mikrotik_router_id:router.mikrotik_router_id}:kind==="pingSamples"?{sample_rank:1}:{})};
}

function trafficRow(value:unknown,routers:Map<number,OracleLiveRouter>,snapshot:OracleLiveMinimum,now:number):OracleStatusTraffic{
  if(!object(value)||!integer(value.id,1)||value.id>snapshot[TRAFFIC]||!integer(value.router_id,1))return unavailable();
  const router=routers.get(value.router_id);
  if(!router||value.router_name!==router.name||!text(value.interface_name,128)||!value.interface_name||!finite(value.rx_bps)||!finite(value.tx_bps)||
     !stamp(value.source_timestamp)||!stamp(value.received_at)||Date.parse(value.source_timestamp)<now-86400000||
     !nullableNumber(value.previous_rx_bps)||!nullableNumber(value.previous_tx_bps)||!nullableNumber(value.elapsed_seconds))return unavailable();
  if(value.previous_source_timestamp===null){
    if(value.previous_rx_bps!==null||value.previous_tx_bps!==null||value.elapsed_seconds!==null)return unavailable();
  }else{
    if(!stamp(value.previous_source_timestamp)||binaryCompare(value.previous_source_timestamp,value.source_timestamp)>0||value.previous_rx_bps===null||value.previous_tx_bps===null)return unavailable();
    const seconds=(Date.parse(value.source_timestamp)-Date.parse(value.previous_source_timestamp))/1000;
    if(seconds<=0?value.elapsed_seconds!==null:value.elapsed_seconds===null||Math.abs(value.elapsed_seconds-seconds)>.002)return unavailable();
  }
  return {id:value.id,router_id:value.router_id,router_name:router.name,interface_name:value.interface_name,rx_bps:value.rx_bps,tx_bps:value.tx_bps,
    source_timestamp:value.source_timestamp,received_at:value.received_at,previous_source_timestamp:value.previous_source_timestamp,
    previous_rx_bps:value.previous_rx_bps,previous_tx_bps:value.previous_tx_bps,elapsed_seconds:value.elapsed_seconds};
}

/** Assemble complete fixed-cutoff pages. Any missing, inconsistent or excessive
 * response fails the whole read; callers never receive a truncated array. */
export async function readOracleIngestStatus(env:OracleHistoryEnv,input:{
  tenant:string;routers:readonly OracleLiveRouter[];targets:readonly OracleLiveTarget[];minimum:OracleLiveMinimum;asOfMs:number;mode:"ping"|"full";
}):Promise<OracleStatusMeasurements>{
  if(!Array.isArray(input.routers))return unavailable();
  ids(input.routers.map(row=>row.id));
  const routers=new Map<number,OracleLiveRouter>();
  for(const row of input.routers){
    if(!text(row.name)||!row.name||!(row.mikrotik_router_id===null||integer(row.mikrotik_router_id,1)))return unavailable();
    routers.set(row.id,{id:row.id,name:row.name,mikrotik_router_id:row.mikrotik_router_id});
  }
  if(!safeNow(input.asOfMs)||!(input.mode==="ping"||input.mode==="full"))return unavailable();
  const saved=targets(input.targets),byKey=new Map(saved.map(row=>[row.target_key,row]));
  const scope={routers:[...routers.values()],targets:saved,minimum_through_ids:minimum(input.minimum,TABLES),now_ms:input.asOfMs,mode:input.mode};
  const output:OracleStatusMeasurements={pingSamples:[],pingHistory:[],trafficSamples:[]};
  const seen=new Set<string>(),groups=new Map<string,number>();
  let offset=0,snapshot:OracleLiveMinimum|null=null,expected:Record<Kind,number>|null=null,bytes=0;
  const started=Date.now();
  for(let page=0;page<128;page++){
    if(Date.now()-started>55000)return unavailable();
    const result=await requestOracleHistoryRead(env,input.tenant,"ingest_status",{...scope,snapshot,offset,limit:1000});
    const proof=receipt(result,input.minimum,TABLES);
    if(snapshot&&TABLES.some(table=>snapshot![table]!==proof.snapshot[table]))return unavailable();
    snapshot=proof.snapshot;
    if(!object(result.counts)||KINDS.some(kind=>!integer(result.counts && (result.counts as Obj)[kind])))return unavailable();
    const counts=Object.fromEntries(KINDS.map(kind=>[kind,(result.counts as Obj)[kind]])) as Record<Kind,number>;
    const total=KINDS.reduce((sum,kind)=>sum+counts[kind],0);
    if(!Number.isSafeInteger(total)||input.mode==="ping"&&(counts.pingSamples>500||counts.pingHistory!==0||counts.trafficSamples!==0)||
       input.mode==="full"&&counts.pingHistory>100||counts.pingSamples>proof.coverage[PING]!.row_count+(input.mode==="ping"?proof.coverage[CUSTOM]!.row_count:0)||
       counts.pingHistory>proof.coverage[PING]!.row_count||counts.trafficSamples>proof.coverage[TRAFFIC]!.row_count||
       expected&&KINDS.some(kind=>expected![kind]!==counts[kind]))return unavailable();
    expected=counts;
    if(!Array.isArray(result.records)||result.records.length>1000||offset+result.records.length>total)return unavailable();
    bytes+=encoder.encode(JSON.stringify(result.records)).length;
    if(bytes>32*1024*1024)return unavailable();
    for(const record of result.records){
      const kind:Kind=offset<counts.pingSamples?"pingSamples":offset<counts.pingSamples+counts.pingHistory?"pingHistory":"trafficSamples";
      if(!object(record)||record.kind!==kind||typeof record.family!=="string")return unavailable();
      if(kind==="trafficSamples"){
        if(record.family!=="traffic"||input.mode!=="full")return unavailable();
        const row=trafficRow(record.row,routers,snapshot,input.asOfMs),previous=output.trafficSamples.at(-1);
        if(previous&&(binaryCompare(previous.source_timestamp,row.source_timestamp)<0||previous.source_timestamp===row.source_timestamp&&previous.id<=row.id))return unavailable();
        const key=JSON.stringify([row.router_id,row.interface_name]),count=(groups.get(key)??0)+1;
        if(count>2881)return unavailable();
        groups.set(key,count);output.trafficSamples.push(row);
      }else{
        const row=pingRow(record.row,record.family,kind,input.mode,routers,byKey,snapshot),previous=output[kind].at(-1);
        if(previous){
          if(kind==="pingHistory"){
            if(binaryCompare(previous.received_at,row.received_at)<0||previous.received_at===row.received_at&&previous.id<=row.id)return unavailable();
          }else if(input.mode==="full"){
            if(previous.router_id>row.router_id||previous.router_id===row.router_id&&binaryCompare(previous.target_key,row.target_key)>=0)return unavailable();
          }else if(binaryCompare(previous.router_name,row.router_name)>0||previous.router_name===row.router_name&&binaryCompare(previous.target_key,row.target_key)>0)return unavailable();
        }
        const group=JSON.stringify([kind,record.family,row.router_id,row.target_key]);
        if(kind==="pingSamples"&&groups.has(group))return unavailable();
        groups.set(group,1);output[kind].push(row);
      }
      const row=record.row as Obj,key=JSON.stringify([kind,record.family,row.id]);
      if(seen.has(key))return unavailable();
      seen.add(key);offset++;
    }
    if(offset===total){
      if(result.next_offset!==null||KINDS.some(kind=>output[kind].length!==counts[kind]))return unavailable();
      return output;
    }
    if(!result.records.length||result.next_offset!==offset)return unavailable();
  }
  return unavailable();
}
