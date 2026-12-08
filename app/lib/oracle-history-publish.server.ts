/** Canonical D1 -> existing Oracle history publisher. No caller-supplied rows,
 * SQL, cursor or binding; no source mutation. Enabling this requires an
 * independently reconciled baseline and retained, immutable history/parents.
 * Counts detect missing retained rows; they cannot prove old values never
 * changed. The policy's evidence hash records that operator prerequisite.
 */
import {installationTenant} from "./installation-identity.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {requestOracleHistoryPublication, type OracleHistoryEnv} from "./oracle-history.server";
import type {RawHistorySourceEnv} from "./raw-history-source.server";

export type OracleHistoryPublishEnv = PaymentPolicyEnv & OracleHistoryEnv & RawHistorySourceEnv & {
  ORACLE_HISTORY_PUBLISH_POLICY?: string;
};
type ObjectValue = Record<string, unknown>;
type Coverage = {through_id:number;row_count:number;source_sequence:number};
type Prefix = Coverage & {row_sha256:string};
type Column = [string,string,number,number,number];
const tables = {
  network_traffic_samples:{family:"traffic",columns:["id","router_id","event_id","interface_name","rx_bps","tx_bps","source_timestamp","received_at"]},
  network_router_ping_samples:{family:"router_ping",columns:["id","router_id","event_id","target_key","target_label","target_address","status","latency_ms","packet_loss","source_timestamp","received_at","raw_payload","source_ip","destination_ip","wan_interface","gateway_ip"]},
  network_custom_ping_samples:{family:"custom_ping",columns:["id","router_id","event_id","target_key","target_label","target_address","status","latency_ms","packet_loss","source_timestamp","received_at","raw_payload","source_ip","destination_ip","wan_interface","gateway_ip"]},
} as const;
type Table = keyof typeof tables;
const names = Object.keys(tables) as Table[];
const encoder = new TextEncoder();
const maximumRows = 512;
const maximumWindowBytes = 1024 * 1024 - 4096;
const object = (v:unknown):v is ObjectValue => v !== null && typeof v === "object" && !Array.isArray(v);
const integer = (v:unknown,min=0):v is number => typeof v === "number" && Number.isSafeInteger(v) && v>=min;
const pin = (v:unknown):v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const identity = (v:unknown):v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const unavailable = ():never => {throw new Error("Oracle history publication unavailable");};
const exactKeys = (v:ObjectValue,keys:readonly string[]) => Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k));
const quote = (v:string) => '"'+v.replaceAll('"','""')+'"';

function coverage(v:unknown):Coverage {
  if(!object(v)||!exactKeys(v,["through_id","row_count","source_sequence"])||!integer(v.through_id)||
    !integer(v.row_count)||v.row_count>v.through_id||v.through_id===0&&v.row_count!==0||
    v.through_id>0&&v.row_count===0||!integer(v.source_sequence,v.through_id))return unavailable();
  return {through_id:v.through_id,row_count:v.row_count,source_sequence:v.source_sequence};
}
function prefix(v:unknown):Prefix {
  if(!object(v)||!exactKeys(v,["through_id","row_count","source_sequence","row_sha256"])||!pin(v.row_sha256))return unavailable();
  return {...coverage({through_id:v.through_id,row_count:v.row_count,source_sequence:v.source_sequence}),row_sha256:v.row_sha256};
}
function columns(v:unknown,table:Table):Column[] {
  if(!Array.isArray(v)||v.length!==tables[table].columns.length)return unavailable();
  return v.map((item,index)=>{
    if(!Array.isArray(item)||item.length!==5||item[0]!==tables[table].columns[index]||
      !["INTEGER","REAL","TEXT"].includes(item[1])||![0,1].includes(item[2])||
      item[3]!==Number(index===0)||item[4]!==0||index===0&&item[1]!=="INTEGER")return unavailable();
    return item as Column;
  });
}
export function validateOracleHistoryPublishPolicy(env:OracleHistoryPublishEnv,tenant:string) {
  const raw=env.ORACLE_HISTORY_PUBLISH_POLICY;
  if(typeof raw!=="string"||encoder.encode(raw).length>16384)return unavailable();
  const p:unknown=JSON.parse(raw);
  if(!object(p)||!exactKeys(p,["version","tenant_id","source_db_id","source_sha256","archive_sha256","baseline_verification_sha256","prefixes"])||
    p.version!==1||p.tenant_id!==tenant||p.source_db_id!==env.ORACLE_HISTORY_SOURCE_ID||
    !identity(p.tenant_id)||!identity(p.source_db_id)||!pin(p.source_sha256)||!pin(p.baseline_verification_sha256)||
    !object(p.archive_sha256)||!exactKeys(p.archive_sha256,["ping","graph"])||
    !pin(p.archive_sha256.ping)||!pin(p.archive_sha256.graph)||!object(p.prefixes)||!exactKeys(p.prefixes,names))return unavailable();
  return {source_sha256:p.source_sha256,archive_sha256:{ping:p.archive_sha256.ping,graph:p.archive_sha256.graph},
    prefixes:Object.fromEntries(names.map(table=>[table,prefix((p.prefixes as ObjectValue)[table])])) as Record<Table,Prefix>};
}

function sourceQuery(table:Table,fields:Column[]) {
  const name=quote(table),projected=fields.map(c=>'t.'+quote(c[0])).join(",");
  const jsonFields=fields.map(c=>"'"+c[0]+"',t."+quote(c[0])).join(",");
  const typed=fields.map(([column,type,notNull])=>{
    const c='t.'+quote(column);
    const valid=type==="INTEGER"?`typeof(${c})='integer' AND ${c} BETWEEN -9007199254740991 AND 9007199254740991`:
      type==="REAL"?`typeof(${c})='real' AND abs(${c})<=1.7976931348623157e308`:`typeof(${c})='text'`;
    return (!notNull&&column!=="id"&&column!=="router_id"?`(${c} IS NULL OR (${valid}))`:`(${valid})`)+
      (["id","router_id"].includes(column)?` AND ${c}>0`:"");
  }).join(" AND ");
  // All values, counts, schema and sequence are read by one primary SELECT.
  // JSON is used only for a conservative byte estimate/schema; row numbers
  // travel as D1 values, avoiding SQLite JSON decimal rounding of REAL values.
  // If candidate contains every later ID, total rows minus candidate rows is
  // the exact retained count. SQLite can count the complete btree by page in
  // that case. Larger backlogs retain the original bounded-prefix scan. This
  // preserves deletion detection; actual D1 rows_read metering still applies.
  return `WITH candidate AS MATERIALIZED (
    SELECT t.id,256+length(CAST(json_object(${jsonFields}) AS BLOB)) AS bytes FROM ${name} t
    WHERE t.id>?1 ORDER BY t.id LIMIT ${maximumRows}),
  sized AS MATERIALIZED (SELECT id,SUM(bytes) OVER(ORDER BY id) AS bytes FROM candidate),
  picked AS MATERIALIZED (SELECT ${projected},t._rowid_ AS __history_source_rowid FROM ${name} t JOIN sized s ON s.id=t.id
    WHERE s.bytes<=${maximumWindowBytes}),
  bounds AS (SELECT COALESCE(MAX(id),?1) AS through_id,COUNT(*) AS picked_rows FROM picked),
  metadata AS MATERIALIZED (SELECT
    CASE WHEN (SELECT COALESCE(MAX(id),?1) FROM candidate)=(SELECT COALESCE(MAX(id),0) FROM ${name})
      THEN (SELECT COUNT(*) FROM ${name})-(SELECT COUNT(*) FROM candidate)
      ELSE (SELECT COUNT(*) FROM ${name} WHERE id<=?1) END AS __history_retained_count,
    (SELECT COALESCE(MAX(id),0) FROM ${name}) AS __history_source_max,
    (SELECT COUNT(*) FROM sqlite_sequence WHERE name='${table}') AS __history_sequence_count,
    (SELECT seq FROM sqlite_sequence WHERE name='${table}' LIMIT 1) AS __history_source_sequence,
    (SELECT typeof(seq) FROM sqlite_sequence WHERE name='${table}' LIMIT 1) AS __history_sequence_type,
    (SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='${table}') AS __history_triggers,
    (SELECT json_group_array(json_array(name,sql)) FROM (SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND tbl_name='${table}' ORDER BY name)) AS __history_trigger_schema,
    (SELECT sql FROM sqlite_schema WHERE type='table' AND name='${table}') AS __history_table_sql,
    (SELECT COUNT(*) FROM pragma_table_list WHERE schema='main' AND name='${table}' AND type='table' AND wr=0) AS __history_rowid_table,
    (SELECT json_group_array(json_array(name,type,"notnull",pk,hidden)) FROM
      (SELECT name,type,"notnull",pk,hidden FROM pragma_table_xinfo('${table}') ORDER BY cid)) AS __history_columns,
    (SELECT COUNT(*) FROM picked t WHERE NOT (${typed}) OR t.__history_source_rowid IS NOT t.id) AS __history_bad_types,
    (SELECT COUNT(*) FROM ${name} WHERE id>?1 AND id<=bounds.through_id) AS __history_window_count,
    bounds.through_id AS __history_through_id,bounds.picked_rows AS __history_picked_rows FROM bounds)
  SELECT metadata.*,${projected} FROM metadata LEFT JOIN picked t ON 1=1 ORDER BY t.id`;
}

const metadataNames=["retained_count","source_max","sequence_count","source_sequence","sequence_type","triggers","trigger_schema","table_sql",
  "rowid_table","columns","bad_types","window_count","through_id","picked_rows"].map(n=>"__history_"+n);
async function window(db:D1Database,table:Table,fields:Column[],tableSql:string,cursor:Coverage,triggerSchema:string) {
  if(typeof db.withSession!=="function")return unavailable();
  const result=await db.withSession("first-primary").prepare(sourceQuery(table,fields)).bind(cursor.through_id).all<ObjectValue>();
  if(result.success!==true||!Array.isArray(result.results)||!result.results.length||result.results.length>maximumRows)return unavailable();
  const meta=result.results[0],expectedKeys=[...metadataNames,...tables[table].columns];
  if(!object(meta)||!exactKeys(meta,expectedKeys)||meta.__history_retained_count!==cursor.row_count||
    !integer(meta.__history_source_max,cursor.through_id)||meta.__history_sequence_count!==1||meta.__history_sequence_type!=="integer"||
    !integer(meta.__history_source_sequence,Math.max(cursor.source_sequence,meta.__history_source_max))||
    meta.__history_triggers!==JSON.parse(triggerSchema).length||meta.__history_trigger_schema!==triggerSchema||
    meta.__history_rowid_table!==1||meta.__history_bad_types!==0||meta.__history_table_sql!==tableSql||typeof meta.__history_columns!=="string"||
    JSON.stringify(JSON.parse(meta.__history_columns))!==JSON.stringify(fields)||
    !integer(meta.__history_picked_rows)||meta.__history_picked_rows>maximumRows||
    meta.__history_window_count!==meta.__history_picked_rows||!integer(meta.__history_through_id,cursor.through_id))return unavailable();
  const rows:ObjectValue[]=[];
  let last=cursor.through_id;
  for(const row of result.results){
    if(!object(row)||!exactKeys(row,expectedKeys)||metadataNames.some(key=>row[key]!==meta[key]))return unavailable();
    if(meta.__history_picked_rows===0){
      if(result.results.length!==1||fields.some(([name])=>row[name]!==null))return unavailable();
      break;
    }
    if(!integer(row.id,last+1))return unavailable();
    const values:ObjectValue={};
    for(const [name,type,notNull] of fields){
      const value=row[name];
      if(value===null){if(notNull||name==="id"||name==="router_id")return unavailable();}
      else if(type==="INTEGER"){if(typeof value!=="number"||!Number.isSafeInteger(value))return unavailable();}
      else if(type==="REAL"){if(typeof value!=="number"||!Number.isFinite(value))return unavailable();}
      else if(typeof value!=="string")return unavailable();
      values[name]=value;
    }
    rows.push(values);last=row.id;
  }
  if(rows.length!==meta.__history_picked_rows||last!==meta.__history_through_id||
    !rows.length&&meta.__history_source_max!==cursor.through_id)return unavailable();
  return {rows,through:last,sequence:meta.__history_source_sequence,sourceMax:meta.__history_source_max,
    retainedRows:cursor.row_count,rowsRead:integer(result.meta?.rows_read)?result.meta.rows_read:null};
}

export async function runOracleHistoryPublisher(env:OracleHistoryPublishEnv) {
  if(!env.ORACLE_HISTORY_PUBLISH_MODE||env.ORACLE_HISTORY_PUBLISH_MODE==="disabled")return {enabled:false as const};
  if(env.ORACLE_HISTORY_PUBLISH_MODE!=="verified-append-only-v1")return unavailable();
  try {
    const tenant=await installationTenant(env),p=validateOracleHistoryPublishPolicy(env,tenant);
    const source=env.RAW_HISTORY_SOURCE_MODE&&env.RAW_HISTORY_SOURCE_MODE!=="disabled"
      ?await (await import("./raw-history-source.server")).resolveRawHistorySource(env):env.DB;
    const triggerSchemas:Record<Table,string>={network_traffic_samples:"[]",network_router_ping_samples:"[]",network_custom_ping_samples:"[]"};
    if(source!==env.DB){
      const contract=(await import("./raw-history-source.schema.json")).default;
      for(const table of names)triggerSchemas[table]=JSON.stringify(contract.objects.filter(row=>row.type==="trigger"&&row.table===table)
        .sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).map(row=>[row.name,row.sql]));
    }
    const status=await requestOracleHistoryPublication(env,tenant,"publisher_status",{});
    if(status.source_sha256!==p.source_sha256||!object(status.archive_sha256)||
      !exactKeys(status.archive_sha256,["ping","graph"])||status.archive_sha256.ping!==p.archive_sha256.ping||
      status.archive_sha256.graph!==p.archive_sha256.graph||!object(status.prefixes)||!exactKeys(status.prefixes,names)||
      !object(status.coverage)||!exactKeys(status.coverage,names))return unavailable();
    const prefixes=status.prefixes,coverages=status.coverage;
    const qualified=names.map(table=>{
      const remote=prefixes[table];
      if(!object(remote)||!exactKeys(remote,["through_id","row_count","source_sequence","row_sha256","columns","table_sql"])||
        typeof remote.table_sql!=="string"||!remote.table_sql.length||remote.table_sql.length>16384||
        Object.entries(p.prefixes[table]).some(([key,value])=>remote[key]!==value))return unavailable();
      const current=coverage(coverages[table]),base=p.prefixes[table];
      if(current.through_id<base.through_id||current.row_count<base.row_count||current.source_sequence<base.source_sequence||
        current.through_id===base.through_id&&current.row_count!==base.row_count)return unavailable();
      return {table,current,fields:columns(remote.columns,table),tableSql:remote.table_sql};
    });
    const reports=[];
    for(const {table,current,fields,tableSql} of qualified){
      const selected=await window(source,table,fields,tableSql,current,triggerSchemas[table]);
      if(await installationTenant(env)!==tenant)return unavailable();
      let duplicate=false;
      if(selected.rows.length||selected.sequence!==current.source_sequence){
        const ack=await requestOracleHistoryPublication(env,tenant,"publish_window",{family:tables[table].family,
          after_id:current.through_id,through_id:selected.through,source_sequence:selected.sequence,rows:selected.rows});
        if(!object(ack.coverage)||!exactKeys(ack.coverage,[table])||ack.accepted_rows!==selected.rows.length||
          typeof ack.duplicate!=="boolean")return unavailable();
        const committed=coverage(ack.coverage[table]);
        if(committed.through_id!==selected.through||committed.source_sequence!==selected.sequence||
          committed.row_count!==current.row_count+selected.rows.length)return unavailable();
        duplicate=ack.duplicate;
      }
      reports.push({table,through_id:selected.through,source_sequence:selected.sequence,
        published_rows:duplicate?0:selected.rows.length,duplicate,up_to_date:selected.through===selected.sourceMax,
        retained_rows_checked:selected.retainedRows,source_rows_read:selected.rowsRead});
    }
    // Every invocation is bounded to one complete window per family. No cursor
    // is persisted in D1; a lost ACK resumes from verified receiver state.
    return {enabled:true as const,maximum_rows_per_family:maximumRows,tables:reports};
  } catch {return unavailable();}
}
