/** Validated generic MikroTik graph DTOs. The route supplies current canonical
 * tenant/router permission and rechecks it after this remote read. */
import {requestOracleHistoryRead, oracleRecordedHistoryMode, type OraclePrimaryReadSession, type OracleHistoryEnv, type HistoryCoverage} from "./oracle-history.server";

export type OracleGraphRange="hour"|"six"|"day"|"week"|"month"|"quarter"|"half"|"lifetime"|"custom";
export type OracleGraphWindow={range:OracleGraphRange;from?:string;to?:string;group:"raw"|"hourly_avg"|"daily_avg"|"lifetime_avg"};
export type OracleMeasuredInterface={name:string;last_source_timestamp:string;sample_count:number};
export type OracleTrafficSample={id:number;rx_bps:number;tx_bps:number;peak_rx_bps:number;peak_tx_bps:number;
  sample_count:number;source_timestamp:string;received_at:string;last_source_timestamp?:string;bucket?:string;bucket_unit?:string};
type JsonObject=Record<string,unknown>;
const object=(v:unknown):v is JsonObject=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const integer=(v:unknown,min=0):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min;
const finite=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>=0;
const name=(v:unknown):v is string=>typeof v==="string"&&v.length<=128&&!/[\u0000-\u001f]/.test(v);
const date=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const stamp=(v:unknown):v is string=>typeof v==="string"&&v.length<=128&&Number.isFinite(Date.parse(v));
const unavailable=():never=>{throw new Error("Oracle traffic history unavailable");};
const lookback={hour:3600000,six:6*3600000,day:86400000,week:7*86400000,month:30*86400000,quarter:90*86400000,half:180*86400000};

export async function readOracleTrafficSeries(env:OracleHistoryEnv,input:{tenant:string;routerId:number;
  interfaceName:string;window:OracleGraphWindow;minimumThroughId:number},primary?:OraclePrimaryReadSession) {
  const {range,from,to,group}=input.window,now=Date.now();
  if(!integer(input.routerId,1)||!integer(input.minimumThroughId)||!name(input.interfaceName)||
    ![...Object.keys(lookback),"lifetime","custom"].includes(range))return unavailable();
  const days=range==="custom"&&date(from)&&date(to)?(Date.parse(to)-Date.parse(from))/86400000:null;
  const expectedGroup=range==="lifetime"?"lifetime_avg":range==="custom"?(days!==null&&days<=7?"hourly_avg":"daily_avg"):
    ["hour","six","day"].includes(range)?"raw":range==="week"?"hourly_avg":"daily_avg";
  if(group!==expectedGroup||range==="custom"&&(days===null||days<0||days>365)||range!=="custom"&&(from!==undefined||to!==undefined))return unavailable();
  const query={router_id:input.routerId,interface:input.interfaceName,range,from_date:from??null,
    to_date:to??null,now_ms:now,minimum_through_id:input.minimumThroughId};
  if(primary&&(oracleRecordedHistoryMode(env)!=="primary"||primary.tenant!==input.tenant||
    input.minimumThroughId!==primary.throughIds.network_traffic_samples))return unavailable();
  const result=primary?await primary.read("traffic_series",query):
    await requestOracleHistoryRead(env,input.tenant,"traffic_series",query);
  const c=result.coverage;
  if(!object(c)||!integer(c.through_id,input.minimumThroughId)||!integer(c.row_count)||!integer(c.source_sequence,c.through_id))return unavailable();
  const coverage:HistoryCoverage={through_id:c.through_id,row_count:c.row_count,source_sequence:c.source_sequence};
  if(!Array.isArray(result.interfaces)||result.interfaces.length>300||!result.interfaces.every(name)||
    new Set(result.interfaces).size!==result.interfaces.length||!Array.isArray(result.measured_interfaces)||result.measured_interfaces.length>300||
    !Array.isArray(result.rows)||result.rows.length>(group==="raw"?3000:group==="lifetime_avg"?2000:500)||
    !input.interfaceName&&result.rows.length)return unavailable();
  const seenNames=new Set<string>();
  const measuredInterfaces:OracleMeasuredInterface[]=result.measured_interfaces.map(row=>{
    if(!object(row)||!name(row.name)||seenNames.has(row.name)||!stamp(row.last_source_timestamp)||
      Date.parse(row.last_source_timestamp)<now-86400000-1||!integer(row.sample_count,1)||row.sample_count>coverage.row_count)return unavailable();
    seenNames.add(row.name);
    return {name:row.name,last_source_timestamp:row.last_source_timestamp,sample_count:row.sample_count};
  });
  if(measuredInterfaces.reduce((sum,row)=>sum+row.sample_count,0)>coverage.row_count)return unavailable();
  const seenIds=new Set<number>();let previousTime=-Infinity,previousBucket="",lifetimeUnit="";
  const rows:OracleTrafficSample[]=result.rows.map(row=>{
    if(!object(row)||!integer(row.id,1)||row.id>coverage.through_id||seenIds.has(row.id)||
      !finite(row.rx_bps)||!finite(row.tx_bps)||!finite(row.peak_rx_bps)||!finite(row.peak_tx_bps)||
      row.rx_bps-row.peak_rx_bps>Math.max(1,row.peak_rx_bps)*1e-12||row.tx_bps-row.peak_tx_bps>Math.max(1,row.peak_tx_bps)*1e-12||
      !integer(row.sample_count,1)||row.sample_count>coverage.row_count||!stamp(row.source_timestamp)||!stamp(row.received_at))return unavailable();
    const current=Date.parse(row.source_timestamp);
    if(range!=="lifetime"){
      const first=range==="custom"?Date.parse(from+"T00:00:00+06:00"):now-lookback[range as keyof typeof lookback];
      const last=range==="custom"?Date.parse(to+"T00:00:00+06:00")+86400000:Infinity;
      if(current<first-1||current>=last)return unavailable();
    }
    const projected:OracleTrafficSample={id:row.id,rx_bps:row.rx_bps,tx_bps:row.tx_bps,peak_rx_bps:row.peak_rx_bps,
      peak_tx_bps:row.peak_tx_bps,sample_count:row.sample_count,source_timestamp:row.source_timestamp,received_at:row.received_at};
    if(group==="raw"){
      if(row.sample_count!==1||row.rx_bps!==row.peak_rx_bps||row.tx_bps!==row.peak_tx_bps||current<previousTime)return unavailable();
      previousTime=current;
    }else{
      const unit=group==="hourly_avg"?"hour":group==="daily_avg"?"day":row.bucket_unit;
      if(typeof unit!=="string"||!Object.hasOwn({minute:1,hour:1,day:1,month:1},unit)||row.bucket_unit!==unit||
        typeof row.bucket!=="string"||row.bucket<=previousBucket)return unavailable();
      const shape=unit==="minute"?/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/:unit==="hour"?/^\d{4}-\d{2}-\d{2}T\d{2}:00:00$/:
        unit==="day"?/^\d{4}-\d{2}-\d{2}$/:/^\d{4}-\d{2}$/;
      if(!shape.test(row.bucket)||!Number.isFinite(Date.parse(row.bucket.length===7?row.bucket+"-01":row.bucket)))return unavailable();
      if(group==="lifetime_avg"){
        if(lifetimeUnit&&unit!==lifetimeUnit||!stamp(row.last_source_timestamp))return unavailable();
        lifetimeUnit=unit;projected.last_source_timestamp=row.last_source_timestamp;
      }
      projected.bucket=row.bucket;projected.bucket_unit=unit;previousBucket=row.bucket;
    }
    seenIds.add(row.id);return projected;
  });
  if(rows.reduce((sum,row)=>sum+row.sample_count,0)>coverage.row_count)return unavailable();
  return {interfaces:result.interfaces as string[],measuredInterfaces,rows,coverage};
}
