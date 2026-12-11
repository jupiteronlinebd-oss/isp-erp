/** Optional complete retained history source. This does not implement pruning,
 * a new ID allocator, an empty outbox, or authorization from local projections.
 * All policy/identity inputs are trusted deployment configuration.
 */
import type {OracleHistoryEnv} from "./oracle-history.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";

export type RawHistorySourceEnv=OracleHistoryEnv&{
  DB:D1Database;DB_RAW_HISTORY?:D1Database;
  RAW_HISTORY_SOURCE_MODE?:string;RAW_HISTORY_SOURCE_POLICY?:string;
  ORACLE_HISTORY_PUBLISH_POLICY?:string;
  PAYMENT_POLICY_MODE?:string;PAYMENT_POLICY_TENANT_ID?:string;PAYMENT_POLICY_DB?:D1Database;
};
export type RawHistoryParents={routerId:number;targetKeys:readonly string[]};
type Obj=Record<string,unknown>;
type TableReceipt={rows:number;max_id:number;source_sequence:number;row_sha256:string;table_sql_sha256:string;columns_sha256:string};
type Policy={version:1;tenant_id:string;source_db_id:string;target_database_id:string;generation_id:string;
  source_snapshot_sha256:string;oracle_policy_sha256:string;transfer_verification_sha256:string;writer_quiescence_sha256:string;final_delta_sha256:string;
  allocation_approval_sha256:string;capacity_acceptance_sha256:string;capacity_bytes:number;capacity_limit_bytes:number;
  schema_sha256:string;tables:Record<string,TableReceipt>};
const tables=["network_traffic_samples","network_router_ping_samples","network_custom_ping_samples"] as const;
const encoder=new TextEncoder();
const unavailable=():never=>{throw Error("Raw history source unavailable");};
const object=(value:unknown):value is Obj=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const integer=(value:unknown,min=0):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=min;
const pin=(value:unknown):value is string=>typeof value==="string"&&/^[0-9a-f]{64}$/.test(value);
const identity=(value:unknown):value is string=>typeof value==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
const uuid=(value:unknown):value is string=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const keys=(value:Obj,names:readonly string[])=>Object.keys(value).length===names.length&&names.every(name=>Object.hasOwn(value,name));
const disabled=(env:RawHistorySourceEnv)=>!env.RAW_HISTORY_SOURCE_MODE||env.RAW_HISTORY_SOURCE_MODE==="disabled";
function canonical(value:unknown):string{
  if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
  if(object(value))return "{"+Object.keys(value).sort().map(key=>JSON.stringify(key)+":"+canonical(value[key])).join(",")+"}";
  return JSON.stringify(value);
}
async function sha(value:string):Promise<string>{
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(value))),byte=>byte.toString(16).padStart(2,"0")).join("");
}
// Exclude only the independently observed provider tuple, never a prefix or
// arbitrary object called _cf_KV. No provider metadata values are queried.
function schemaExpression(provider:readonly (readonly string[])[]):string{
  const literal=(value:string)=>"'"+value.replaceAll("'","''")+"'";
  const exclusions=provider.map(row=>"NOT ("+["type","name","tbl_name","sql"].map((field,index)=>field+"="+literal(row[index])).join(" AND ")+")");
  return "(SELECT json_group_array(json_array(type,name,tbl_name,sql)) FROM (SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' AND sql IS NOT NULL"+
    exclusions.map(value=>" AND "+value).join("")+" ORDER BY type,name))";
}
const boundsExpression="(SELECT json_group_array(json_array(table_name,max_id,sequence_count,source_sequence,columns_json,sequence_type)) FROM ("+
  tables.map(table=>"SELECT '"+table+"' AS table_name,(SELECT COALESCE(MAX(id),0) FROM "+table+") AS max_id,"+
    "(SELECT COUNT(*) FROM sqlite_sequence WHERE name='"+table+"') AS sequence_count,"+
    "(SELECT seq FROM sqlite_sequence WHERE name='"+table+"' LIMIT 1) AS source_sequence,"+
    "(SELECT json_group_array(json_array(name,type,\"notnull\",pk,hidden)) FROM (SELECT * FROM pragma_table_xinfo('"+table+"') ORDER BY cid)) AS columns_json,"+
    "(SELECT typeof(seq) FROM sqlite_sequence WHERE name='"+table+"' LIMIT 1) AS sequence_type").join(" UNION ALL ")+"))";

function parsePolicy(raw:unknown):Policy{
  if(typeof raw!=="string"||encoder.encode(raw).length>24576)return unavailable();
  const p:unknown=JSON.parse(raw);
  const fields=["version","tenant_id","source_db_id","target_database_id","generation_id","source_snapshot_sha256","oracle_policy_sha256",
    "transfer_verification_sha256","writer_quiescence_sha256","final_delta_sha256","allocation_approval_sha256","capacity_acceptance_sha256","capacity_bytes","capacity_limit_bytes","schema_sha256","tables"];
  if(!object(p)||!keys(p,fields)||p.version!==1||!identity(p.tenant_id)||!identity(p.source_db_id)||!uuid(p.target_database_id)||
     !uuid(p.generation_id)||!pin(p.source_snapshot_sha256)||!pin(p.oracle_policy_sha256)||!pin(p.transfer_verification_sha256)||!pin(p.writer_quiescence_sha256)||!pin(p.final_delta_sha256)||
     !pin(p.allocation_approval_sha256)||!pin(p.capacity_acceptance_sha256)||!pin(p.schema_sha256)||
     !integer(p.capacity_bytes,1)||!integer(p.capacity_limit_bytes,1)||p.capacity_limit_bytes>400000000||p.capacity_bytes>p.capacity_limit_bytes||
     !object(p.tables)||!keys(p.tables,tables))return unavailable();
  for(const table of tables){
    const row=p.tables[table];
    if(!object(row)||!keys(row,["rows","max_id","source_sequence","row_sha256","table_sql_sha256","columns_sha256"])||
       !integer(row.rows,1)||!integer(row.max_id,row.rows)||!integer(row.source_sequence,row.max_id)||
       !pin(row.row_sha256)||!pin(row.table_sql_sha256)||!pin(row.columns_sha256))return unavailable();
  }
  return p as Policy;
}

async function qualified(env:RawHistorySourceEnv){
  if(env.RAW_HISTORY_SOURCE_MODE!=="retained-source-v1"||env.ORACLE_HISTORY_MODE!=="pinned-v1"||
     env.ORACLE_HISTORY_PUBLISH_MODE!=="verified-append-only-v1"||!env.DB_RAW_HISTORY||env.DB_RAW_HISTORY===env.DB||
     typeof env.DB_RAW_HISTORY.withSession!=="function"||typeof env.DB.withSession!=="function")return unavailable();
  const p=parsePolicy(env.RAW_HISTORY_SOURCE_POLICY);
  const {installationTenant}=await import("./installation-identity.server");
  const tenant=await installationTenant(env as PaymentPolicyEnv);
  if(tenant!==p.tenant_id||env.ORACLE_HISTORY_SOURCE_ID!==p.source_db_id)return unavailable();
  const {validateOracleHistoryPublishPolicy}=await import("./oracle-history-publish.server");
  validateOracleHistoryPublishPolicy(env as import("./oracle-history-publish.server").OracleHistoryPublishEnv,tenant);
  if(typeof env.ORACLE_HISTORY_PUBLISH_POLICY!=="string"||encoder.encode(env.ORACLE_HISTORY_PUBLISH_POLICY).length>16384)return unavailable();
  const publication:unknown=JSON.parse(env.ORACLE_HISTORY_PUBLISH_POLICY);
  if(!object(publication)||publication.version!==1||publication.tenant_id!==tenant||publication.source_db_id!==p.source_db_id||
     await sha(canonical(publication))!==p.oracle_policy_sha256)return unavailable();
  const contract=(await import("./raw-history-source.schema.json")).default;
  const inventory=schemaExpression(contract.provider_metadata);
  const db=env.DB_RAW_HISTORY,primary=db.withSession("first-primary");
  const result=await primary.prepare("SELECT (SELECT foreign_keys FROM pragma_foreign_keys) AS foreign_keys,(SELECT COUNT(*) FROM jupiter_raw_history_source) AS controls,"+
    "(SELECT receipt_json FROM jupiter_raw_history_source WHERE singleton=1) AS receipt_json,"+
    inventory+" AS schema_json,"+boundsExpression+" AS bounds_json").all<Obj>();
  if(result.success!==true||!Array.isArray(result.results)||result.results.length!==1)return unavailable();
  const row=result.results[0],receipt=canonical(p);
  if(row.foreign_keys!==1||row.controls!==1||row.receipt_json!==receipt||typeof row.schema_json!=="string"||encoder.encode(row.schema_json).length>131072||
     typeof row.bounds_json!=="string"||encoder.encode(row.bounds_json).length>32768)return unavailable();
  const schema:unknown=JSON.parse(row.schema_json),bounds:unknown=JSON.parse(row.bounds_json);
  if(!Array.isArray(schema)||schema.length>128||!Array.isArray(bounds)||bounds.length!==tables.length||await sha(canonical(schema))!==p.schema_sha256)return unavailable();
  const expected=new Map(contract.objects.map(entry=>[entry.name,[entry.type,entry.name,entry.table,entry.sql]]));
  const found=new Set<string>();
  for(const item of schema){
    if(!Array.isArray(item)||item.length!==4||item.some(value=>typeof value!=="string")||found.has(item[1]))return unavailable();
    found.add(item[1]);
    const fixed=expected.get(item[1]);
    if(fixed){if(canonical(item)!==canonical(fixed))return unavailable();}
    else if(item[0]==="table"&&tables.includes(item[1])&&item[2]===item[1]){
      if(await sha(item[3])!==p.tables[item[1]].table_sql_sha256)return unavailable();
    }else if(!(item[0]==="index"&&tables.includes(item[2])))return unavailable();
  }
  if([...expected.keys(),...tables].some(name=>!found.has(name)))return unavailable();
  const checked=new Set<string>();
  for(const item of bounds){
    if(!Array.isArray(item)||item.length!==6||!tables.includes(item[0])||checked.has(item[0]))return unavailable();
    const baseline=p.tables[item[0]];
    if(!integer(item[1],baseline.max_id)||item[2]!==1||!integer(item[3],Math.max(baseline.source_sequence,item[1]))||
       typeof item[4]!=="string"||await sha(canonical(JSON.parse(item[4])))!==baseline.columns_sha256||item[5]!=="integer")return unavailable();
    checked.add(item[0]);
  }
  return {db,tenant,policy:p,receipt,schema:row.schema_json,inventory};
}

/** Disabled mode returns synchronously selected legacy state without imports,
 * identity/schema queries, or contact with a second database. */
export async function resolveRawHistorySource(env:RawHistorySourceEnv):Promise<D1Database>{
  if(disabled(env))return env.DB;
  try{return (await qualified(env)).db;}catch{return unavailable();}
}

/** Private writer seam. Call only after the existing canonical authentication,
 * router mapping, collection policy and payload validation. prepare contains
 * the original fixed raw INSERT statement(s), never request-provided SQL.
 */
export async function runRawHistoryBatch<T=Record<string,unknown>>(env:RawHistorySourceEnv,parents:RawHistoryParents,
  prepare:(db:D1Database)=>readonly D1PreparedStatement[]):Promise<D1Result<T>[]>{
  if(disabled(env))return env.DB.batch<T>([...prepare(env.DB)]);
  try{
    if(!integer(parents.routerId,1)||!Array.isArray(parents.targetKeys)||parents.targetKeys.length>256||
       parents.targetKeys.some(key=>typeof key!=="string"||!/^custom_[0-9a-f]{24}$/.test(key))||
       new Set(parents.targetKeys).size!==parents.targetKeys.length)return unavailable();
    const source=await qualified(env),canonicalDb=env.DB.withSession("first-primary");
    const owner=await canonicalDb.prepare("SELECT r.id FROM network_ingest_routers r WHERE r.id=? AND r.is_active=1 AND NOT EXISTS("+
      "SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.mikrotik_router_id AND m.tenant_id<>?)").bind(parents.routerId,source.tenant).all<{id:number}>();
    if(owner.success!==true||owner.results.length!==1||owner.results[0].id!==parents.routerId)return unavailable();
    if(parents.targetKeys.length){
      const targets=await canonicalDb.prepare("SELECT target_key FROM network_ping_targets WHERE is_enabled=1 AND target_key IN (SELECT value FROM json_each(?)) ORDER BY target_key")
        .bind(JSON.stringify(parents.targetKeys)).all<{target_key:string}>();
      if(targets.success!==true||targets.results.length!==parents.targetKeys.length||targets.results.some(row=>!parents.targetKeys.includes(row.target_key)))return unavailable();
    }
    const {installationTenant}=await import("./installation-identity.server");
    if(await installationTenant(env as PaymentPolicyEnv)!==source.tenant)return unavailable();
    const raw=[...prepare(source.db)];
    if(!raw.length||raw.length>6)return unavailable();
    const floors=tables.map(table=>"(SELECT COALESCE(MAX(id),0) FROM "+table+")>="+source.policy.tables[table].max_id+
      " AND (SELECT COUNT(*) FROM sqlite_sequence WHERE name='"+table+"')=1 AND (SELECT typeof(seq) FROM sqlite_sequence WHERE name='"+table+"')='integer'"+
      " AND (SELECT seq FROM sqlite_sequence WHERE name='"+table+"') BETWEEN "+source.policy.tables[table].source_sequence+" AND "+(Number.MAX_SAFE_INTEGER-raw.length)).join(" AND ");
    const fence=source.db.prepare("INSERT INTO jupiter_raw_history_gate(singleton,assertion) VALUES(1,CASE WHEN "+
      "(SELECT foreign_keys FROM pragma_foreign_keys)=1 AND (SELECT COUNT(*) FROM jupiter_raw_history_source WHERE singleton=1 AND receipt_json=?)=1 AND "+source.inventory+"=? AND "+floors+
      " THEN 1 ELSE 0 END) ON CONFLICT(singleton) DO UPDATE SET assertion=excluded.assertion").bind(source.receipt,source.schema);
    const propagation=[source.db.prepare("INSERT OR IGNORE INTO network_ingest_routers(id) VALUES(?)").bind(parents.routerId),
      ...parents.targetKeys.map(key=>source.db.prepare("INSERT OR IGNORE INTO network_ping_targets(target_key) VALUES(?)").bind(key))];
    const result=await source.db.batch<T>([fence,...propagation,...raw]);
    if(result.length!==1+propagation.length+raw.length||result.some(row=>row.success!==true))return unavailable();
    return result.slice(1+propagation.length);
  }catch{return unavailable();}
}
