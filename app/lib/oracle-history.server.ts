/** Private ERP-to-Oracle history transport. Callers must resolve current
 * installation, permission and router scope before signing, and recheck scope
 * after the remote read. No URL, source identity or secret comes from a request. */
export type OracleHistoryEnv = {
  ORACLE_HISTORY_MODE?: string;
  ORACLE_HISTORY_URL?: string;
  ORACLE_HISTORY_HMAC_KEY?: string;
  ORACLE_HISTORY_SOURCE_ID?: string;
  ORACLE_HISTORY_PUBLISH_MODE?: string;
  ORACLE_HISTORY_PRIMARY_MODE?: string;
  ORACLE_HISTORY_PRIMARY_GENERATION_ID?: string;
  ORACLE_HISTORY_PRIMARY_SEAL?: string;
  ORACLE_NMS_ARCHIVE_SHA256?: string;
  RAW_HISTORY_SOURCE_MODE?: string;
};
export type BtrcHistorySample = {
  period: string; samples: number; average_rx_bps: number; average_tx_bps: number;
  peak_rx_bps: number; peak_tx_bps: number; first_sample: string; last_sample: string;
};
export type HistoryCoverage = {through_id: number; row_count: number; source_sequence: number};
type JsonObject = Record<string, unknown>;
const encoder = new TextEncoder();
const MAX_RESPONSE_BYTES = 1024 * 1024;
const validIdentity = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const integer = (value: unknown, minimum = 0): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
const object = (value: unknown): value is JsonObject => value !== null && typeof value === "object" && !Array.isArray(value);
const date = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const unavailable = (): never => { throw new Error("Oracle history unavailable"); };

export function oracleHistoryEnabled(env: OracleHistoryEnv): boolean {
  // Legacy callers must not interpret an enabled primary mode as permission
  // to fall back to raw D1. Converted callers use the sealed transport directly.
  if ((env.ORACLE_HISTORY_PRIMARY_MODE && env.ORACLE_HISTORY_PRIMARY_MODE !== "disabled") ||
      env.ORACLE_HISTORY_PRIMARY_GENERATION_ID!==undefined || env.ORACLE_HISTORY_PRIMARY_SEAL!==undefined) return unavailable();
  if (!env.ORACLE_HISTORY_MODE || env.ORACLE_HISTORY_MODE === "disabled") return false;
  if (env.ORACLE_HISTORY_MODE !== "pinned-v1") return unavailable();
  return true;
}

function configuration(env: OracleHistoryEnv, publication = false, primary = false) {
  const disabled = (mode: string | undefined) => !mode || mode === "disabled";
  if ((primary ? env.ORACLE_HISTORY_PRIMARY_MODE !== "sealed-v1" ||
        !disabled(env.ORACLE_HISTORY_MODE) || !disabled(env.ORACLE_HISTORY_PUBLISH_MODE)
      : !disabled(env.ORACLE_HISTORY_PRIMARY_MODE) || env.ORACLE_HISTORY_PRIMARY_GENERATION_ID!==undefined ||
        env.ORACLE_HISTORY_PRIMARY_SEAL!==undefined || (publication ? env.ORACLE_HISTORY_PUBLISH_MODE !== "verified-append-only-v1" : !oracleHistoryEnabled(env))) ||
      !validIdentity(env.ORACLE_HISTORY_SOURCE_ID)) return unavailable();
  const key = env.ORACLE_HISTORY_HMAC_KEY;
  if (typeof key !== "string" || encoder.encode(key).length < 32 || encoder.encode(key).length > 256) return unavailable();
  let url: URL;
  try { url = new URL(env.ORACLE_HISTORY_URL || ""); } catch { return unavailable(); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/history/v1") return unavailable();
  return {url: url.href, key, source: env.ORACLE_HISTORY_SOURCE_ID};
}

async function readJson(response: Response): Promise<unknown> {
  const size = response.headers.get("Content-Length");
  if (!response.ok || response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("Content-Type") || "") ||
      (size !== null && (!/^\d+$/.test(size) || Number(size) > MAX_RESPONSE_BYTES)) || !response.body) return unavailable();
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) { await reader.cancel(); return unavailable(); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes));
}

function historyRequestBody(source:string,tenant:string,operation:string,scope:JsonObject):JsonObject {
  if (!validIdentity(tenant) || ["version","operation","tenant_id","source_db_id"].some(name=>name in scope)) return unavailable();
  return {version:1, operation, tenant_id:tenant, source_db_id:source, ...scope};
}
async function requestHistory(env: OracleHistoryEnv, tenant: string, operation: string, scope: JsonObject): Promise<JsonObject> {
  const publication = operation === "publisher_status" || operation === "publish_window";
  const config = configuration(env, publication, operation === "primary_reconcile" || operation === "primary_admit" || operation === "primary_read");
  const body = historyRequestBody(config.source,tenant,operation,scope);
  const raw = JSON.stringify(body), timestamp = String(Math.floor(Date.now()/1000)), nonce = crypto.randomUUID();
  if (encoder.encode(raw).byteLength > MAX_RESPONSE_BYTES) return unavailable();
  const key = await crypto.subtle.importKey("raw", encoder.encode(config.key), {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(timestamp+"\n"+nonce+"\nPOST\n/history/v1\n"+raw)));
  const signature = Array.from(mac, byte=>byte.toString(16).padStart(2,"0")).join("");
  const controller = new AbortController(), timeout = setTimeout(()=>controller.abort(), 10_000);
  try {
    const response = await fetch(config.url, {method:"POST", redirect:"error", signal:controller.signal,
      headers:{"Content-Type":"application/json", "X-Jupiter-History-Timestamp":timestamp,
        "X-Jupiter-History-Nonce":nonce, "X-Jupiter-History-Signature":signature}, body:raw});
    const result = await readJson(response);
    if (!object(result) || result.success !== true) return unavailable();
    for (const [name, value] of Object.entries(body)) {
      if ((operation === "publish_window" || operation === "primary_admit") && name === "rows") continue;
      if (JSON.stringify(result[name]) !== JSON.stringify(value)) return unavailable();
    }
    if (operation === "primary_admit" && (Object.hasOwn(result,"rows") ||
        Object.keys(result).length!==Object.keys(body).length+1 || !object(result.receipt))) return unavailable();
    if (operation === "primary_read")
      return await verifyPrimaryRead(config.key, result, body, raw, timestamp, nonce);
    if (operation === "primary_reconcile")
      return await verifyPrimaryReconciliation(config.key, result, body, raw, timestamp, nonce);
    return result;
  } catch { return unavailable(); }
  finally { clearTimeout(timeout); }
}

/** Internal scheduled publisher only. The caller must qualify its immutable
 * source policy and select a complete canonical D1 window before using this
 * transport. Publication has a separate opt-in so catch-up can precede reads. */
export function requestOracleHistoryPublication(env: OracleHistoryEnv, tenant: string,
  operation: "publisher_status"|"publish_window", scope: JsonObject): Promise<JsonObject> {
  if (operation !== "publisher_status" && operation !== "publish_window") return unavailable();
  return requestHistory(env, tenant, operation, scope);
}

/** Internal recorded traffic adapter. Current tenant and authorized router
 * scope must be resolved by the caller, then rechecked after remote IO. */
export function requestOracleHistoryRead(env: OracleHistoryEnv, tenant: string,
  operation: "traffic_series"|"router_live"|"ipam_probes"|"ingest_status"|"collection_evidence", scope: JsonObject): Promise<JsonObject> {
  if (!["traffic_series","router_live","ipam_probes","ingest_status","collection_evidence"].includes(operation)) return unavailable();
  return requestHistory(env, tenant, operation, scope);
}

/** Only closed date ranges covered by the operator-pinned NMS archive. */
export async function requestOracleNmsArchiveGraph(env: OracleHistoryEnv, tenant:string,
  deviceId:number, metricKey:string, entityKey:string|null, from:string, to:string) {
  const pin=env.ORACLE_NMS_ARCHIVE_SHA256;
  if (!pin || !/^[a-f0-9]{64}$/.test(pin) || !integer(deviceId,1) || !date(from) || !date(to) || from>to)
    return unavailable();
  const result=await requestHistory(env,tenant,"nms_archive_graph",{device_id:deviceId,metric_key:metricKey,
    entity_key:entityKey,from_date:from,to_date:to,archive_sha256:pin});
  if (!Array.isArray(result.rows) || result.rows.length>2000 || !result.rows.every(row=>object(row)&&
      typeof row.source_timestamp==="string" && (row.metric_text===null || typeof row.metric_text==="string") &&
      (row.metric_value===null || typeof row.metric_value==="number" && Number.isFinite(row.metric_value))))
    return unavailable();
  return result.rows.map(row=>({source_timestamp:row.source_timestamp,metric_value:row.metric_value,metric_text:row.metric_text}));
}

function coverage(value: unknown, minimum: number): HistoryCoverage {
  if (!object(value) || !integer(value.through_id) || value.through_id < minimum ||
      !integer(value.row_count) || !integer(value.source_sequence) || value.source_sequence < value.through_id) return unavailable();
  return {through_id:value.through_id, row_count:value.row_count, source_sequence:value.source_sequence};
}

export async function readOracleBtrcDaily(env: OracleHistoryEnv, input: {
  tenant: string; routerId: number; interfaceName: string; from: string; to: string; minimumThroughId: number;
}, primary?:OraclePrimaryReadSession): Promise<{rows:BtrcHistorySample[]; coverage:HistoryCoverage}> {
  if (!integer(input.routerId,1) || !integer(input.minimumThroughId) ||
      typeof input.interfaceName !== "string" || !input.interfaceName.length || input.interfaceName.length > 128 || /[\u0000-\u001f]/.test(input.interfaceName) ||
      !date(input.from) || !date(input.to) || Date.parse(input.to) < Date.parse(input.from) || Date.parse(input.to)-Date.parse(input.from) > 365*86400000) return unavailable();
  const mode=oracleRecordedHistoryMode(env);
  if(mode==="disabled"||(mode==="primary")!==Boolean(primary)||
     (primary&&(primary.tenant!==input.tenant||primary.throughIds.network_traffic_samples!==input.minimumThroughId)))return unavailable();
  const query={router_id:input.routerId,interface:input.interfaceName,from_date:input.from,to_date:input.to,
    minimum_through_id:input.minimumThroughId};
  const result=primary?await primary.read("btrc_daily",query):await requestHistory(env,input.tenant,"btrc_daily",query);
  const receipt = coverage(result.coverage, input.minimumThroughId);
  if (!Array.isArray(result.rows) || result.rows.length > 366) return unavailable();
  const rows: BtrcHistorySample[] = [];
  let previous = "";
  for (const row of result.rows) {
    if (!object(row) || typeof row.period !== "string" || !date(row.period) || row.period < input.from || row.period > input.to || row.period <= previous ||
        !integer(row.samples,1) || !finite(row.average_rx_bps) || !finite(row.average_tx_bps) || !finite(row.peak_rx_bps) || !finite(row.peak_tx_bps) ||
        row.average_rx_bps-row.peak_rx_bps > Math.max(1,row.peak_rx_bps)*1e-12 ||
        row.average_tx_bps-row.peak_tx_bps > Math.max(1,row.peak_tx_bps)*1e-12 ||
        typeof row.first_sample !== "string" || !Number.isFinite(Date.parse(row.first_sample)) ||
        typeof row.last_sample !== "string" || !Number.isFinite(Date.parse(row.last_sample))) return unavailable();
    rows.push({period:row.period,samples:row.samples,average_rx_bps:row.average_rx_bps,average_tx_bps:row.average_tx_bps,
      peak_rx_bps:row.peak_rx_bps,peak_tx_bps:row.peak_tx_bps,first_sample:row.first_sample,last_sample:row.last_sample});
    previous = row.period;
  }
  if (rows.reduce((sum,row)=>sum+row.samples,0) > receipt.row_count) return unavailable();
  return {rows, coverage:receipt};
}

export type OracleGatewaySlaSample = {
  router_id:number; target_label:string|null; samples:number; availability:number|null;
  latency:number|null; loss:number|null; last_seen:string;
};

/** The caller supplies current installation-admin scope and active router IDs,
 * then rechecks them after remote IO. The signed time anchors one 24-hour view. */
export async function readOracleGatewaySla(env: OracleHistoryEnv, input: {
  tenant:string; routerIds:readonly number[]; minimumThroughId:number; asOfMs:number;
}, primary?:OraclePrimaryReadSession): Promise<OracleGatewaySlaSample[]> {
  const ids = new Set(input.routerIds);
  if (!Array.isArray(input.routerIds) || !ids.size || ids.size > 5000 || ids.size !== input.routerIds.length ||
      input.routerIds.some(id=>!integer(id,1)) || !integer(input.minimumThroughId) ||
      !integer(input.asOfMs) || input.asOfMs > 8_000_000_000_000_000) return unavailable();
  const mode=oracleRecordedHistoryMode(env);
  if(mode==="disabled"||(mode==="primary")!==Boolean(primary)||
     (primary&&(primary.tenant!==input.tenant||primary.throughIds.network_router_ping_samples!==input.minimumThroughId)))return unavailable();
  const query={router_ids:input.routerIds,minimum_through_id:input.minimumThroughId,as_of_ms:input.asOfMs};
  const result=primary?await primary.read("gateway_sla",query):await requestHistory(env,input.tenant,"gateway_sla",query);
  const receipt = coverage(result.coverage,input.minimumThroughId);
  if (!Array.isArray(result.rows) || result.rows.length > 4096) return unavailable();
  const groups = new Set<string>();
  const lastSecond = Math.floor(input.asOfMs/1000);
  let previousRouter = 0, sampleCount = 0;
  const rows:OracleGatewaySlaSample[] = [];
  for (const row of result.rows) {
    if (!object(row) || !integer(row.router_id,1) || !ids.has(row.router_id) || row.router_id < previousRouter ||
        !(row.target_label === null || typeof row.target_label === "string" && encoder.encode(row.target_label).length <= 8192) ||
        !integer(row.samples,1) || !(row.availability === null || finite(row.availability) && row.availability <= 100) ||
        !(row.latency === null || finite(row.latency)) || !(row.loss === null || finite(row.loss) && row.loss <= 100) ||
        typeof row.last_seen !== "string" || !Number.isFinite(Date.parse(row.last_seen))) return unavailable();
    const group = JSON.stringify([row.router_id,row.target_label]);
    const lastSeenSecond = Math.floor(Date.parse(row.last_seen)/1000);
    if (groups.has(group) || lastSeenSecond < lastSecond-86400 || lastSeenSecond > lastSecond) return unavailable();
    groups.add(group);
    previousRouter = row.router_id;
    sampleCount += row.samples;
    if (!Number.isSafeInteger(sampleCount) || sampleCount > receipt.row_count) return unavailable();
    rows.push({router_id:row.router_id,target_label:row.target_label,samples:row.samples,
      availability:row.availability,latency:row.latency,loss:row.loss,last_seen:row.last_seen});
  }
  return rows;
}

export type OraclePacketFilters = {routerId:number; target:string; fromMs:number|null; toMs:number|null; limit:number; offset:number};
export type OraclePingTargetVersion = {id:number;target_key:string;address:string;is_enabled:number;updated_at:string};
export type OraclePingTargetObservationVersion = OraclePingTargetVersion & {server_revision:number|null;sample_after_id:number|null};
/** Retained for old internal callers, but the frozen unversioned RouterOS
 * payload cannot establish a configuration ACK. Fail closed on that contract. */
export async function readOraclePingTargetAcks(_env:OracleHistoryEnv,_input:{
  tenant:string;routerIds:readonly number[];targets:readonly OraclePingTargetVersion[];minimumThroughId:number;
}):Promise<{target_id:number;synced:boolean}[]> { return unavailable(); }

/** Complete active-router destination observations above the canonical audit's
 * source fence. These are observations, including potentially delayed reports;
 * they never acknowledge the target's configuration revision. */
export async function readOraclePingTargetObservations(env:OracleHistoryEnv,input:{
  tenant:string;routerIds:readonly number[];targets:readonly OraclePingTargetObservationVersion[];minimumThroughId:number;
}):Promise<{target_id:number;server_revision:number|null;destination_observed:boolean}[]> {
  if(!Array.isArray(input.routerIds)||!input.routerIds.length||input.routerIds.length>5000||
     input.routerIds.some(id=>!integer(id,1))||new Set(input.routerIds).size!==input.routerIds.length||
     !Array.isArray(input.targets)||!input.targets.length||input.targets.length>256||
     input.targets.length*input.routerIds.length>50000||!integer(input.minimumThroughId))return unavailable();
  const ids=new Set<number>(),keys=new Set<string>();
  for(const target of input.targets){
    if(!object(target)||!integer(target.id,1)||ids.has(target.id)||typeof target.target_key!=="string"||
       !/^custom_[0-9a-f]{24}$/.test(target.target_key)||keys.has(target.target_key)||
       typeof target.address!=="string"||!target.address.length||target.address.length>253||/[\u0000-\u0020\u007f]/.test(target.address)||
       (target.is_enabled!==0&&target.is_enabled!==1)||typeof target.updated_at!=="string"||target.updated_at.length>64||
       !Number.isFinite(Date.parse(target.updated_at))||
       !(target.server_revision===null&&target.sample_after_id===null||integer(target.server_revision,1)&&integer(target.sample_after_id)))return unavailable();
    ids.add(target.id);keys.add(target.target_key);
  }
  const result=await requestHistory(env,input.tenant,"ping_target_observations",{router_ids:input.routerIds,
    targets:input.targets,minimum_through_id:input.minimumThroughId});
  const receipt=coverage(result.coverage,input.minimumThroughId);
  if(result.configuration_acknowledged!==false||!Array.isArray(result.observations)||result.observations.length!==input.targets.length)return unavailable();
  let observed=0;
  const rows=result.observations.map((row,index)=>{
    const target=input.targets[index];
    if(!object(row)||row.target_id!==target.id||row.server_revision!==target.server_revision||typeof row.destination_observed!=="boolean"||
       row.destination_observed&&(target.is_enabled!==1||target.server_revision===null||target.sample_after_id===null||target.sample_after_id>=receipt.through_id))return unavailable();
    if(row.destination_observed)observed++;
    return {target_id:target.id,server_revision:target.server_revision,destination_observed:row.destination_observed};
  });
  if(observed*input.routerIds.length>receipt.row_count)return unavailable();
  return rows;
}

export async function readOraclePacketLoss(env: OracleHistoryEnv, tenant: string,
  authorized: readonly {id:number;name:string}[], filters: OraclePacketFilters,
  minimum: {network_router_ping_samples:number;network_custom_ping_samples:number}, primary?:OraclePrimaryReadSession) {
  const names = new Map<number,string>();
  for (const router of authorized) {
    if (!integer(router.id,1) || typeof router.name !== "string" || names.has(router.id)) return unavailable();
    names.set(router.id,router.name);
  }
  if (!names.size || names.size > 5000 || !integer(filters.routerId) || (filters.routerId !== 0 && !names.has(filters.routerId)) ||
      !integer(filters.limit,1) || filters.limit > 200 || !integer(filters.offset) || filters.offset > 100000 ||
      !integer(minimum.network_router_ping_samples) || !integer(minimum.network_custom_ping_samples) ||
      (filters.target !== "" && !/^(google|facebook|youtube|whatsapp|imo|cloudflare|gateway|custom_[0-9a-f]{24})$/.test(filters.target)) ||
      [filters.fromMs,filters.toMs].some(value=>value !== null && (!Number.isSafeInteger(value) || !Number.isFinite(new Date(value).getTime()))) ||
      (filters.fromMs !== null && filters.toMs !== null && filters.fromMs > filters.toMs)) return unavailable();
  const ids = filters.routerId ? [filters.routerId] : [...names.keys()];
  const mode=oracleRecordedHistoryMode(env);
  if(mode==="disabled"||(mode==="primary")!==Boolean(primary)||
     (primary&&(primary.tenant!==tenant||primary.throughIds.network_router_ping_samples!==minimum.network_router_ping_samples||
       primary.throughIds.network_custom_ping_samples!==minimum.network_custom_ping_samples)))return unavailable();
  const query={router_ids:ids,router_id:filters.routerId,target:filters.target,
    from_ms:filters.fromMs,to_ms:filters.toMs,limit:filters.limit,offset:filters.offset,minimum_through_ids:minimum};
  const result=primary?await primary.read("packet_loss",query):await requestHistory(env,tenant,"packet_loss",query);
  if (!object(result.coverage)) return unavailable();
  const totalCoverage = coverage(result.coverage.network_router_ping_samples,minimum.network_router_ping_samples).row_count +
    coverage(result.coverage.network_custom_ping_samples,minimum.network_custom_ping_samples).row_count;
  const report = result.report;
  if (!object(report) || !Array.isArray(report.rows) || report.rows.length > filters.limit || !Array.isArray(report.summary) ||
      !Array.isArray(report.hourly) || report.hourly.length > 24 || !object(report.metadata) || !integer(report.total) || report.total > totalCoverage ||
      report.limit !== filters.limit || report.offset !== filters.offset || report.hourlyPeriod !== (filters.fromMs !== null || filters.toMs !== null ? "selected_dates" : "last_7_days")) return unavailable();
  const total = report.total;
  if (report.rows.length !== Math.min(filters.limit,Math.max(0,total-filters.offset))) return unavailable();
  const targetKey = (value: unknown): value is string => typeof value === "string" && /^(google|facebook|youtube|whatsapp|imo|cloudflare|gateway|custom_[0-9a-f]{24})$/.test(value);
  const nullableText = (value: unknown): value is string|null => value === null || typeof value === "string";
  const timestamp = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
  const rows = report.rows.map(row=>{
    if (!object(row) || !integer(row.id,1) || !integer(row.router_id,1) || !ids.includes(row.router_id) ||
        !finite(row.packet_loss) || row.packet_loss < 1 || row.packet_loss > 100 || !targetKey(row.target_key) ||
        (filters.target && row.target_key !== filters.target) || !nullableText(row.target_label) || !nullableText(row.target_address) ||
        !nullableText(row.source_ip) || !nullableText(row.destination_ip) || !nullableText(row.wan_interface) || !nullableText(row.gateway_ip) ||
        (row.latency_ms !== null && !finite(row.latency_ms)) || !timestamp(row.source_timestamp) || !timestamp(row.received_at) ||
        typeof row.event_id !== "string" || !row.event_id.length ||
        (filters.fromMs !== null && Date.parse(row.source_timestamp) < filters.fromMs) ||
        (filters.toMs !== null && Date.parse(row.source_timestamp) >= filters.toMs+86400000)) return unavailable();
    return {id:row.id,router_id:row.router_id,router_name:names.get(row.router_id),target_key:row.target_key,
      target_label:row.target_label,target_address:row.target_address,source_ip:row.source_ip,destination_ip:row.destination_ip,
      wan_interface:row.wan_interface,gateway_ip:row.gateway_ip,packet_loss:row.packet_loss,latency_ms:row.latency_ms,
      source_timestamp:row.source_timestamp,received_at:row.received_at,event_id:row.event_id};
  });
  const summary = report.summary.map(row=>{
    if (!object(row) || !targetKey(row.target_key) || (filters.target && row.target_key !== filters.target) ||
        !nullableText(row.target_label) || !integer(row.incidents,1) || row.incidents > total ||
        !finite(row.average_loss) || row.average_loss < 1 || row.average_loss > 100 || !finite(row.maximum_loss) ||
        row.maximum_loss < 1 || row.maximum_loss > 100 || row.average_loss > row.maximum_loss+0.005000001 || !timestamp(row.last_occurrence)) return unavailable();
    return {target_key:row.target_key,target_label:row.target_label,incidents:row.incidents,
      average_loss:row.average_loss,maximum_loss:row.maximum_loss,last_occurrence:row.last_occurrence};
  });
  if (summary.reduce((sum,row)=>sum+row.incidents,0) !== total) return unavailable();
  const hours = new Set<number>();
  const hourly = report.hourly.map(row=>{
    if (!object(row) || !integer(row.hour) || row.hour > 23 || hours.has(row.hour) || !integer(row.samples,1) ||
        !integer(row.loss_events) || row.loss_events > row.samples || !finite(row.average_loss) || row.average_loss > 100 ||
        !finite(row.peak_loss) || row.peak_loss > 100 || row.average_loss > row.peak_loss+0.005000001) return unavailable();
    hours.add(row.hour);
    return {hour:row.hour,samples:row.samples,loss_events:row.loss_events,average_loss:row.average_loss,peak_loss:row.peak_loss};
  });
  const hourlyEvents = hourly.reduce((sum,row)=>sum+row.loss_events,0);
  if (hourly.reduce((sum,row)=>sum+row.samples,0) > totalCoverage || hourlyEvents > total ||
      ((filters.fromMs !== null || filters.toMs !== null) && hourlyEvents !== total)) return unavailable();
  const metadata:Record<string,number> = {};
  for (const key of ["records","source_ips","gateway_ips","destination_ips","wan_interfaces"]) {
    if (!integer(report.metadata[key]) || report.metadata[key] > total) return unavailable();
    metadata[key] = report.metadata[key];
  }
  if (metadata.records !== total) return unavailable();
  return {success:true,rows,summary,total,hourly,
    hourlyPeriod:report.hourlyPeriod,metadata,limit:filters.limit,offset:filters.offset};
}

/** Source-only primary receipt foundation. Callers must obtain the expected
 * scope, predecessor and vector from canonical state, not the remote reply.
 * Verification is not proof of durable commit or authority to activate. */
export type PrimaryHistoryVector = readonly (readonly [number,number,number])[];
export type PrimaryHistoryExpected = {
  tenant:string;source:string;generation:string;seal:string;predecessor:string;
  operationId:string;requestDigest:string;before:PrimaryHistoryVector;
  families:readonly number[];
};
const primaryDomain = "jupiter-history-primary-receipt-v1\n";
const primaryPin = (value:unknown):value is string => typeof value==="string" && /^[0-9a-f]{64}$/.test(value);
const primaryUuid = (value:unknown):value is string => typeof value==="string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const primaryVector = (value:unknown):value is PrimaryHistoryVector => Array.isArray(value) && value.length===3 && value.every(row=>
  Array.isArray(row)&&row.length===3&&row.every(item=>integer(item))&&row[1]<=row[0]&&row[0]<=row[2]);
const primaryHex = (value:Uint8Array):string => Array.from(value,byte=>byte.toString(16).padStart(2,"0")).join("");
function primaryUnhex(value:string):ArrayBuffer {
  const bytes = new ArrayBuffer(value.length / 2);
  const view = new Uint8Array(bytes);
  for (let i=0;i<view.length;i++) view[i]=parseInt(value.slice(i*2,i*2+2),16);
  return bytes;
}
export async function verifyOraclePrimaryReceipt(keyText:string, receipt:unknown, expected:PrimaryHistoryExpected):Promise<{
  digest:string;after:PrimaryHistoryVector;changes:readonly number[];
}> {
  if(typeof keyText!=="string"||encoder.encode(keyText).length<32||encoder.encode(keyText).length>256||
     !object(receipt)||Object.keys(receipt).length!==3||typeof receipt.receipt_payload!=="string"||
     receipt.receipt_payload.length>16384||!primaryPin(receipt.receipt_mac)||!primaryPin(receipt.receipt_digest)||
     !validIdentity(expected.tenant)||!validIdentity(expected.source)||!validIdentity(expected.generation)||
     !primaryPin(expected.seal)||!primaryPin(expected.predecessor)||!primaryUuid(expected.operationId)||
     !primaryPin(expected.requestDigest)||!primaryVector(expected.before)||!Array.isArray(expected.families)||
     expected.families.length<1||expected.families.length>512||expected.families.some(f=>!integer(f)||f>2)) return unavailable();
  // Snapshot mutable input before awaiting WebCrypto. The caller owns the
  // canonical CAS, but a concurrent edit to its JS object cannot change this verification.
  const prefix=[1,expected.tenant,expected.source,expected.generation,expected.seal,
    expected.predecessor,expected.operationId,expected.requestDigest];
  const before=JSON.stringify(expected.before),families=[...expected.families];
  const payload=receipt.receipt_payload,mac=receipt.receipt_mac,digest=receipt.receipt_digest;
  const signed=encoder.encode(primaryDomain+payload);
  try {
    const key=await crypto.subtle.importKey("raw",encoder.encode(keyText),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
    if(!await crypto.subtle.verify("HMAC",key,primaryUnhex(mac),signed)||
       primaryHex(new Uint8Array(await crypto.subtle.digest("SHA-256",signed)))!==digest) return unavailable();
    const parsed:unknown=JSON.parse(payload);
    if(!Array.isArray(parsed)||parsed.length!==11||JSON.stringify(parsed)!==payload||
       JSON.stringify(parsed.slice(0,8))!==JSON.stringify(prefix)||!primaryVector(parsed[8])||
       JSON.stringify(parsed[8])!==before||!primaryVector(parsed[9])||!Array.isArray(parsed[10])||
       parsed[10].length!==families.length) return unavailable();
    const calculated=parsed[8].map(row=>[...row]),changes:number[]=[];
    for(const [index,result] of parsed[10].entries()){
      if(!Array.isArray(result)||result.length!==2||result[0]!==families[index]||
         (result[1]!==0&&result[1]!==1))return unavailable();
      const row=calculated[families[index]];
      if(row[2]===Number.MAX_SAFE_INTEGER)return unavailable();
      row[2]++;
      if(result[1]===1){row[0]=row[2];row[1]++;}
      changes.push(result[1]);
    }
    if(JSON.stringify(calculated)!==JSON.stringify(parsed[9]))return unavailable();
    return {digest,after:parsed[9],changes};
  }catch{return unavailable();}
}

// Draft contract only. No migration or initialization path invokes this DDL.
// An independently accepted primary binding and handoff are still mandatory.
export const ORACLE_PRIMARY_FRONTIER_SCHEMA = "CREATE TABLE jupiter_history_frontier ("+
  "family TEXT PRIMARY KEY NOT NULL CHECK(family IN ('router_ping','custom_ping','traffic')),"+
  "tenant_id TEXT NOT NULL,source_db_id TEXT NOT NULL,generation_id TEXT NOT NULL,"+
  "through_id INTEGER NOT NULL CHECK(typeof(through_id)='integer' AND through_id BETWEEN 0 AND 9007199254740991),"+
  "row_count INTEGER NOT NULL CHECK(typeof(row_count)='integer' AND row_count BETWEEN 0 AND through_id),"+
  "source_sequence INTEGER NOT NULL CHECK(typeof(source_sequence)='integer' AND source_sequence BETWEEN through_id AND 9007199254740991),"+
  "receipt_sha256 TEXT NOT NULL CHECK(length(receipt_sha256)=64 AND receipt_sha256 NOT GLOB '*[^0-9a-f]*'))";
const primaryFamilies=["router_ping","custom_ping","traffic"] as const;
const frontierFields=["family","tenant_id","source_db_id","generation_id","through_id","row_count","source_sequence","receipt_sha256"] as const;
const frontierCte=(name:string)=>name+" AS (SELECT "+frontierFields.map(field=>"json_extract(value,'$."+field+"') AS "+field).join(",")+" FROM json_each(?))";
const frontierMatch=(name:string)=>"(SELECT COUNT(*) FROM jupiter_history_frontier)=3 AND (SELECT COUNT(*) FROM "+name+")=3 AND "+
  "(SELECT COUNT(DISTINCT family) FROM "+name+")=3 AND (SELECT COUNT(*) FROM jupiter_history_frontier f JOIN "+name+
  " w ON "+frontierFields.map(field=>"f."+field+" IS w."+field).join(" AND ")+")=3";
const frontierAssert=(predicate:string)=>"SELECT CASE WHEN ("+predicate+") THEN 1 ELSE json('invalid-frontier') END AS assertion";
const frontierSchemaMatch="(SELECT sql FROM sqlite_schema WHERE type='table' AND name='jupiter_history_frontier')=? AND "+
  "NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE tbl_name='jupiter_history_frontier' AND type IN ('index','trigger') AND sql IS NOT NULL)";

/** Adopt the exact receipt in a single canonical D1 batch. Only an already
 * qualified primary DB and trusted current request expectation may be passed.
 * Unavailable/exception is uncertain, not proof of rollback; do not admit a
 * fresh operation until authenticated reconciliation succeeds. */
export async function adoptOraclePrimaryReceipt(db:D1Database,keyText:string,receipt:unknown,expected:PrimaryHistoryExpected) {
  if(!db||typeof db.withSession!=="function"||!primaryVector(expected.before)||!Array.isArray(expected.families))return unavailable();
  const snapshot:PrimaryHistoryExpected={...expected,before:expected.before.map(row=>[row[0],row[1],row[2]]),families:[...expected.families]};
  const verified=await verifyOraclePrimaryReceipt(keyText,receipt,snapshot);
  const rows=(vector:PrimaryHistoryVector,digest:string)=>JSON.stringify(primaryFamilies.map((family,index)=>({family,
    tenant_id:snapshot.tenant,source_db_id:snapshot.source,generation_id:snapshot.generation,
    through_id:vector[index][0],row_count:vector[index][1],source_sequence:vector[index][2],receipt_sha256:digest})));
  const old=rows(snapshot.before,snapshot.predecessor),next=rows(verified.after,verified.digest);
  const session=db.withSession("first-primary");
  const ctes="WITH "+frontierCte("old")+", "+frontierCte("wanted")+" ";
  const pre=ctes+frontierAssert("("+frontierSchemaMatch+") AND (("+frontierMatch("old")+") OR ("+frontierMatch("wanted")+"))");
  const update=ctes+"UPDATE jupiter_history_frontier AS f SET "+frontierFields.slice(4).map(field=>
    field+"=(SELECT n."+field+" FROM wanted n WHERE n.family=f.family)").join(",")+
    " WHERE EXISTS(SELECT 1 FROM old o WHERE "+frontierFields.map(field=>"o."+field+" IS f."+field).join(" AND ")+")";
  const post="WITH "+frontierCte("wanted")+" "+frontierAssert("("+frontierSchemaMatch+") AND ("+frontierMatch("wanted")+")");
  try {
    const result=await session.batch([
      session.prepare(pre).bind(old,next,ORACLE_PRIMARY_FRONTIER_SCHEMA),
      session.prepare(update).bind(old,next),
      session.prepare(post).bind(next,ORACLE_PRIMARY_FRONTIER_SCHEMA)
    ]);
    if(result.length!==3||result.some(entry=>entry.success!==true))return unavailable();
    for(const index of [0,2]){
      const evidence=result[index].results;
      if(!Array.isArray(evidence)||evidence.length!==1||!object(evidence[0])||evidence[0].assertion!==1)return unavailable();
    }
    return verified;
  }catch{return unavailable();}
}

/** Read the three canonical rows together from the primary. The supplied
 * scope and seal must come from independently accepted installation/handoff
 * configuration. This does not create a frontier or qualify a DB binding. */
export async function readOraclePrimaryFrontier(db:D1Database, scope:{
  tenant:string;source:string;generation:string;seal:string;
}):Promise<{digest:string;vector:PrimaryHistoryVector}> {
  if(!db||typeof db.withSession!=="function"||!validIdentity(scope.tenant)||
     !validIdentity(scope.source)||!validIdentity(scope.generation)||!primaryPin(scope.seal))return unavailable();
  const expected={...scope};
  try{
    const result=await db.withSession("first-primary").prepare(
      "SELECT "+frontierFields.join(",")+" FROM jupiter_history_frontier WHERE "+frontierSchemaMatch
    ).bind(ORACLE_PRIMARY_FRONTIER_SCHEMA).all();
    if(result.success!==true||!Array.isArray(result.results)||result.results.length!==3)return unavailable();
    const rows=primaryFamilies.map(family=>result.results.filter(row=>object(row)&&row.family===family));
    if(rows.some(group=>group.length!==1))return unavailable();
    const selected=rows.map(group=>group[0]);
    const digest=selected[0].receipt_sha256;
    if(!primaryPin(digest)||selected.some(row=>row.tenant_id!==expected.tenant||
       row.source_db_id!==expected.source||row.generation_id!==expected.generation||row.receipt_sha256!==digest))return unavailable();
    const vector=selected.map(row=>[row.through_id,row.row_count,row.source_sequence]);
    if(!primaryVector(vector))return unavailable();
    return {digest,vector};
  }catch{return unavailable();}
}

/** Authenticate the exact response, not merely its echoed request or HTTPS
 * status. The status MAC binds the request bytes, timestamp and nonce. A
 * pending receipt is independently checked, including its vector transition.
 * A replay identifies a global committed operation; it is NOT evidence that
 * an arbitrary device request was accepted. */
async function verifyPrimaryReconciliation(keyText:string,result:JsonObject,body:JsonObject,
  raw:string,timestamp:string,nonce:string):Promise<JsonObject>{
  if(typeof result.status_payload!=="string"||result.status_payload.length>16384||
     !primaryPin(result.status_mac)||!Object.hasOwn(result,"pending_receipt"))return unavailable();
  const payload=result.status_payload;
  const key=await crypto.subtle.importKey("raw",encoder.encode(keyText),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  if(!await crypto.subtle.verify("HMAC",key,primaryUnhex(result.status_mac),
      encoder.encode("jupiter-history-primary-reconcile-v1\n"+payload)))return unavailable();
  const requestDigest=primaryHex(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(raw))));
  const parsed:unknown=JSON.parse(payload);
  if(!Array.isArray(parsed)||parsed.length!==12||JSON.stringify(parsed)!==payload||
     JSON.stringify(parsed.slice(0,8))!==JSON.stringify([1,body.tenant_id,body.source_db_id,
       body.generation,body.seal,requestDigest,timestamp,nonce])||
     !primaryPin(parsed[9])||!primaryVector(parsed[10]))return unavailable();
  const [action,digest,vector,pendingDigest]=parsed.slice(8);
  const equalAnchor=digest===body.canonical_digest&&JSON.stringify(vector)===JSON.stringify(body.canonical_vector);
  if(action==="ready"){
    if(!equalAnchor||pendingDigest!==null||result.pending_receipt!==null)return unavailable();
    return {action,digest,vector,pendingReceipt:null};
  }
  if(action!=="replay_pending"&&action!=="acknowledge_pending")return unavailable();
  if((action==="acknowledge_pending")!==equalAnchor||
     action==="acknowledge_pending"&&body.acknowledge===true||
     !primaryPin(pendingDigest)||pendingDigest!==digest||!object(result.pending_receipt))return unavailable();
  const receipt=result.pending_receipt;
  if(receipt.receipt_digest!==digest||typeof receipt.receipt_payload!=="string"||
     receipt.receipt_payload.length>16384)return unavailable();
  const pending:unknown=JSON.parse(receipt.receipt_payload);
  if(!Array.isArray(pending)||pending.length!==11||!Array.isArray(pending[10])||
     !pending[10].every(row=>Array.isArray(row)&&row.length===2))return unavailable();
  const expected:PrimaryHistoryExpected={
    tenant:body.tenant_id as string,source:body.source_db_id as string,generation:body.generation as string,
    seal:body.seal as string,predecessor:action==="replay_pending"?body.canonical_digest as string:pending[5],
    operationId:pending[6],requestDigest:pending[7],
    before:action==="replay_pending"?body.canonical_vector as PrimaryHistoryVector:pending[8],
    families:pending[10].map(row=>row[0])
  };
  const verified=await verifyOraclePrimaryReceipt(keyText,receipt,expected);
  if(verified.digest!==digest||JSON.stringify(verified.after)!==JSON.stringify(vector))return unavailable();
  return {action,digest,vector,pendingReceipt:receipt};
}

// Proposed source-only continuation for oracle-history.server.ts; not installed.
// The existing transport, authenticated receipt verifier and CAS remain the authority.
type PrimaryRecoveryScope = {tenant:string;source:string;generation:string;seal:string};
type PrimaryRecoveryAnchor = {digest:string;vector:PrimaryHistoryVector};
const samePrimaryRecoveryAnchor = (left:PrimaryRecoveryAnchor,right:PrimaryRecoveryAnchor) =>
  left.digest===right.digest && JSON.stringify(left.vector)===JSON.stringify(right.vector);
function copyPrimaryRecoveryAnchor(value:unknown):PrimaryRecoveryAnchor {
  if(!object(value)||!primaryPin(value.digest)||!primaryVector(value.vector))return unavailable();
  return {digest:value.digest,vector:value.vector.map(row=>[row[0],row[1],row[2]])};
}

/** Source-only recovery caller. No route invokes this helper, and no
 * migration provisions the frontier. Never adopt a remote anchor blindly or
 * acknowledge one derived from MAX. An optional required anchor binds the
 * request to a particular operation, rather than acknowledging whatever
 * newer frontier happens to be read. This does not CAS a pending receipt.
 * On timeout or ambiguous response, re-read canonical state and reconcile. */
export async function reconcileOraclePrimaryFrontier(env:OracleHistoryEnv,db:D1Database,
  scope:PrimaryRecoveryScope,acknowledge=false,required?:PrimaryRecoveryAnchor):Promise<JsonObject> {
  const config=configuration(env,false,true),expected={...scope};
  const anchor=required===undefined?undefined:copyPrimaryRecoveryAnchor(required);
  if(typeof acknowledge!=="boolean"||expected.source!==config.source)return unavailable();
  const before=await readOraclePrimaryFrontier(db,expected);
  if(anchor&&!samePrimaryRecoveryAnchor(before,anchor))return unavailable();
  const result=await requestHistory(env,expected.tenant,"primary_reconcile",{
    generation:expected.generation,seal:expected.seal,canonical_digest:before.digest,
    canonical_vector:before.vector,acknowledge
  });
  if(!samePrimaryRecoveryAnchor(await readOraclePrimaryFrontier(db,expected),before))return unavailable();
  return result;
}

/** Resolve at most one global pending operation. This is not a device receipt,
 * an admission, a binding initializer or permission to activate. The caller
 * must supply a trusted canonical scope check, and actual admission must still
 * compare the returned anchor at mutation time. Unknown outcomes fail closed;
 * another invocation must reconcile from a fresh canonical primary read. */
export async function recoverOraclePrimaryFrontier(env:OracleHistoryEnv,db:D1Database,
  scope:PrimaryRecoveryScope,recheck:()=>Promise<void>):Promise<PrimaryRecoveryAnchor> {
  const config=configuration(env,false,true),expected={...scope};
  if(expected.source!==config.source||typeof recheck!=="function")return unavailable();
  // Keep transport mode, identity and secret consistent for this bounded call.
  const pinnedEnv:OracleHistoryEnv={ORACLE_HISTORY_PRIMARY_MODE:env.ORACLE_HISTORY_PRIMARY_MODE,
    ORACLE_HISTORY_MODE:env.ORACLE_HISTORY_MODE,ORACLE_HISTORY_PUBLISH_MODE:env.ORACLE_HISTORY_PUBLISH_MODE,
    ORACLE_HISTORY_SOURCE_ID:env.ORACLE_HISTORY_SOURCE_ID,ORACLE_HISTORY_HMAC_KEY:env.ORACLE_HISTORY_HMAC_KEY,
    ORACLE_HISTORY_URL:env.ORACLE_HISTORY_URL};
  await recheck();
  const before=copyPrimaryRecoveryAnchor(await readOraclePrimaryFrontier(db,expected));
  const status=await reconcileOraclePrimaryFrontier(pinnedEnv,db,expected,false,before);
  const remote=copyPrimaryRecoveryAnchor({digest:status.digest,vector:status.vector});
  let accepted=before;
  if(status.action==="ready"){
    if(status.pendingReceipt!==null||!samePrimaryRecoveryAnchor(remote,before))return unavailable();
  }else{
    if(status.action==="replay_pending"){
      // The transport already verified the status and receipt. The CAS helper
      // independently verifies the exact receipt again against OUR old anchor.
      const receipt=status.pendingReceipt;
      if(!object(receipt)||typeof receipt.receipt_payload!=="string"||receipt.receipt_payload.length>16384)return unavailable();
      const payload:unknown=JSON.parse(receipt.receipt_payload);
      if(!Array.isArray(payload)||payload.length!==11||!Array.isArray(payload[10])||
         !payload[10].every(row=>Array.isArray(row)&&row.length===2))return unavailable();
      const request:PrimaryHistoryExpected={...expected,predecessor:before.digest,before:before.vector,
        operationId:payload[6],requestDigest:payload[7],families:payload[10].map(row=>row[0])};
      await recheck();
      const adopted=await adoptOraclePrimaryReceipt(db,config.key,receipt,request);
      accepted=copyPrimaryRecoveryAnchor({digest:adopted.digest,vector:adopted.after});
      if(!samePrimaryRecoveryAnchor(accepted,remote))return unavailable();
    }else if(status.action==="acknowledge_pending"){
      if(!samePrimaryRecoveryAnchor(remote,before)||!object(status.pendingReceipt))return unavailable();
    }else return unavailable();
    await recheck();
    const ack=await reconcileOraclePrimaryFrontier(pinnedEnv,db,expected,true,accepted);
    if(ack.action!=="ready"||ack.pendingReceipt!==null||
       !samePrimaryRecoveryAnchor(copyPrimaryRecoveryAnchor({digest:ack.digest,vector:ack.vector}),accepted))return unavailable();
  }
  await recheck();
  if(!samePrimaryRecoveryAnchor(await readOraclePrimaryFrontier(db,expected),accepted))return unavailable();
  return accepted;
}

// Proposed continuation of existing oracle-history.server.ts; no activation.
// Callers supply canonical normalized fields and an exact, trusted scope recheck.
type PrimaryAdmissionFamily = typeof primaryFamilies[number];
type PrimaryAdmissionRow = readonly [PrimaryAdmissionFamily,Readonly<JsonObject>];
type PrimaryAdmissionScope = {tenant:string;source:string;generation:string;seal:string};
type PrimaryAdmissionAnchor = {digest:string;vector:PrimaryHistoryVector};
const primaryAdmissionSame = (a:PrimaryAdmissionAnchor,b:PrimaryAdmissionAnchor) =>
  a.digest===b.digest && JSON.stringify(a.vector)===JSON.stringify(b.vector);
const primaryAdmissionString = (v:unknown):v is string => typeof v==="string" &&
  new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(encoder.encode(v))===v;
const primaryAdmissionReal = (v:unknown):v is number => typeof v==="number"&&Number.isFinite(v);
const primaryAdmissionTextFields=["event_id","source_timestamp"] as const;
const primaryAdmissionPingFields=["target_key","target_label","status"] as const;
const primaryAdmissionPingNullable=["target_address","raw_payload","source_ip","destination_ip","wan_interface","gateway_ip"] as const;

/** Snapshot and validate the exact original raw INSERT fields. Neither a device
 * nor a caller can supply a new row ID, received_at, SQL, arbitrary columns or
 * a different router under the same accepted request. */
function primaryAdmissionRows(input:unknown):readonly PrimaryAdmissionRow[]{
  if(!Array.isArray(input)||input.length<1||input.length>512)return unavailable();
  const rows:PrimaryAdmissionRow[]=[];
  let bytes=0;
  for(const item of input){
    if(!Array.isArray(item)||item.length!==2||!primaryFamilies.includes(item[0])||!object(item[1]))return unavailable();
    const family:PrimaryAdmissionFamily=item[0],original=item[1];
    const traffic=family==="traffic";
    const fields=["router_id",...primaryAdmissionTextFields,...(traffic?["interface_name","rx_bps","tx_bps"]:
      [...primaryAdmissionPingFields,...primaryAdmissionPingNullable,"latency_ms","packet_loss"])];
    if(Object.keys(original).length!==fields.length||!fields.every(f=>Object.hasOwn(original,f)))return unavailable();
    const descriptors=Object.getOwnPropertyDescriptors(original);
    if(fields.some(f=>!descriptors[f]||!Object.hasOwn(descriptors[f],"value")))return unavailable();
    const row=Object.freeze(Object.fromEntries(fields.map(f=>[f,descriptors[f].value])));
    if(!integer(row.router_id,1)||!primaryAdmissionString(row.event_id)||!row.event_id.length||
       !primaryAdmissionString(row.source_timestamp))return unavailable();
    if(traffic){
      if(!primaryAdmissionString(row.interface_name)||!primaryAdmissionReal(row.rx_bps)||row.rx_bps<0||
         !primaryAdmissionReal(row.tx_bps)||row.tx_bps<0)return unavailable();
    }else{
      if(!primaryAdmissionString(row.target_key)||!primaryAdmissionString(row.target_label)||
         (row.status!=="online"&&row.status!=="offline")||
         (family==="router_ping"&&!['google','facebook','youtube','whatsapp','imo','cloudflare','gateway'].includes(row.target_key))||
         primaryAdmissionPingNullable.some(f=>row[f]!==null&&!primaryAdmissionString(row[f]))||
         [row.latency_ms,row.packet_loss].some(v=>v!==null&&!primaryAdmissionReal(v)))return unavailable();
    }
    // Fixed field order, primitive values only. Avoid retaining caller-owned
    // objects across async authorization, network IO or the canonical CAS.
    const entry=Object.freeze([family,row] as const);
    bytes+=encoder.encode(JSON.stringify(entry)).byteLength+1;
    if(bytes>MAX_RESPONSE_BYTES)return unavailable();
    rows.push(entry);
  }
  return Object.freeze(rows);
}

/** A source-only admission coordinator. The approved generation and exclusive
 * writer handoff must exist before any route can invoke this helper. There is
 * no provisioning, activation, legacy fallback or arbitrary SQL in this code.
 * A failure is uncertain: the next invocation must reconcile first. */
export async function admitOraclePrimaryHistory(env:OracleHistoryEnv,db:D1Database,
  scope:PrimaryAdmissionScope,input:unknown,
  recheck:(scope:Readonly<PrimaryAdmissionScope>,rows:readonly PrimaryAdmissionRow[])=>Promise<void>):Promise<{
    digest:string;after:PrimaryHistoryVector;changes:readonly number[];
  }>{
  const pinnedEnv:OracleHistoryEnv=Object.freeze({ORACLE_HISTORY_PRIMARY_MODE:env.ORACLE_HISTORY_PRIMARY_MODE,
    ORACLE_HISTORY_MODE:env.ORACLE_HISTORY_MODE,ORACLE_HISTORY_PUBLISH_MODE:env.ORACLE_HISTORY_PUBLISH_MODE,
    ORACLE_HISTORY_SOURCE_ID:env.ORACLE_HISTORY_SOURCE_ID,ORACLE_HISTORY_HMAC_KEY:env.ORACLE_HISTORY_HMAC_KEY,
    ORACLE_HISTORY_URL:env.ORACLE_HISTORY_URL});
  const config=configuration(pinnedEnv,false,true),expected=Object.freeze({...scope});
  if(!validIdentity(expected.tenant)||!validIdentity(expected.generation)||!primaryPin(expected.seal)||
     expected.source!==config.source||typeof recheck!=="function")return unavailable();
  const rows=primaryAdmissionRows(input);
  const check=()=>recheck(expected,rows);
  // Recovery may settle an older unrelated global pending operation. It is
  // not a successful receipt for the current device request.
  const before=await recoverOraclePrimaryFrontier(pinnedEnv,db,expected,check);
  const operationId=crypto.randomUUID();
  const families=rows.map(([family])=>primaryFamilies.indexOf(family));
  const request={generation:expected.generation,seal:expected.seal,predecessor:before.digest,
    before:before.vector,operation_id:operationId,rows};
  await check();
  if(!primaryAdmissionSame(await readOraclePrimaryFrontier(db,expected),before))return unavailable();
  // The receiver must compare this exact predecessor at its mutation boundary.
  // It may only return a receipt for the exact signed request bytes.
  const raw=JSON.stringify(historyRequestBody(config.source,expected.tenant,"primary_admit",request));
  if(encoder.encode(raw).byteLength>MAX_RESPONSE_BYTES)return unavailable();
  const requestDigest=primaryHex(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(raw))));
  const receiptExpectation:PrimaryHistoryExpected={...expected,predecessor:before.digest,before:before.vector,
    operationId,requestDigest,families};
  await check();
  if(!primaryAdmissionSame(await readOraclePrimaryFrontier(db,expected),before))return unavailable();
  let receipt:unknown;
  try{
    receipt=(await requestHistory(pinnedEnv,expected.tenant,"primary_admit",request)).receipt;
    await verifyOraclePrimaryReceipt(config.key,receipt,receiptExpectation);
  }catch{
    // Ambiguous reply is never a rollback. One authenticated reconciliation
    // may recover THIS operation, but never adopt an unrelated pending receipt
    // as evidence for it or send a second primary_admit automatically.
    await check();
    const status=await reconcileOraclePrimaryFrontier(pinnedEnv,db,expected,false,before);
    if(status.action!=="replay_pending")return unavailable();
    receipt=status.pendingReceipt;
  }
  const verified=await verifyOraclePrimaryReceipt(config.key,receipt,receiptExpectation);
  await check();
  const adopted=await adoptOraclePrimaryReceipt(db,config.key,receipt,receiptExpectation);
  const accepted={digest:verified.digest,vector:verified.after};
  if(!primaryAdmissionSame({digest:adopted.digest,vector:adopted.after},accepted)||
     JSON.stringify(adopted.changes)!==JSON.stringify(verified.changes))return unavailable();
  await check();
  const ack=await reconcileOraclePrimaryFrontier(pinnedEnv,db,expected,true,accepted);
  if(ack.action!=="ready"||ack.pendingReceipt!==null||!primaryAdmissionSame({digest:ack.digest as string,vector:ack.vector as PrimaryHistoryVector},accepted))return unavailable();
  await check();
  if(!primaryAdmissionSame(await readOraclePrimaryFrontier(db,expected),accepted))return unavailable();
  return verified;
}

const primaryReadOperations = ["btrc_daily","packet_loss","gateway_sla","ping_target_observations",
  "traffic_series","router_live","ipam_probes","ingest_status","collection_evidence"] as const;
type PrimaryReadOperation = typeof primaryReadOperations[number];

const primaryReadTables = ["network_router_ping_samples","network_custom_ping_samples","network_traffic_samples"] as const;
const primaryReadFamilies:Record<PrimaryReadOperation,readonly number[]> = {
  btrc_daily:[2], packet_loss:[0,1], gateway_sla:[0], ping_target_observations:[1],
  traffic_series:[2], router_live:[0,1,2], ipam_probes:[0,1], ingest_status:[0,1,2], collection_evidence:[0,2]
};
const primaryReadScalar = (operation:PrimaryReadOperation)=>
  operation==="btrc_daily"||operation==="gateway_sla"||operation==="ping_target_observations"||operation==="traffic_series";
const primaryReadHasSnapshot = (operation:PrimaryReadOperation)=>
  operation==="router_live"||operation==="ipam_probes"||operation==="ingest_status"||operation==="collection_evidence";
function primaryReadExactKeys(value:unknown,keys:readonly string[]):value is JsonObject {
  return object(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
}
function primaryReadThrough(vector:PrimaryHistoryVector,indices:readonly number[]):JsonObject {
  return Object.fromEntries(indices.map(i=>[primaryReadTables[i],vector[i][0]]));
}
function primaryReadSameMap(value:unknown,expected:JsonObject):boolean {
  return primaryReadExactKeys(value,Object.keys(expected))&&Object.entries(expected).every(([key,v])=>value[key]===v);
}
/** Primary callers must derive the minimum from the pinned lifetime vector,
 * not MAX(id) or a sequence read from the retired D1 raw source. Reject old
 * minima rather than quietly allowing the caller to change its snapshot. */
function validatePrimaryReadQuery(operation:PrimaryReadOperation,query:JsonObject,vector:PrimaryHistoryVector):void {
  if(!primaryVector(vector)||!Object.hasOwn(primaryReadFamilies,operation))return unavailable();
  const indices=primaryReadFamilies[operation];
  if(primaryReadScalar(operation)){
    if(!Object.hasOwn(query,"minimum_through_id")||query.minimum_through_id!==vector[indices[0]][0]||
       Object.hasOwn(query,"minimum_through_ids"))return unavailable();
  }else if(Object.hasOwn(query,"minimum_through_id")||!primaryReadSameMap(query.minimum_through_ids,primaryReadThrough(vector,indices)))return unavailable();
  if(operation==="ingest_status"){
    if(!integer(query.offset)||!Object.hasOwn(query,"snapshot")||
       (query.snapshot===null?query.offset!==0:!primaryReadSameMap(query.snapshot,primaryReadThrough(vector,[0,1,2]))))return unavailable();
  }
}
/** Validate the actual returned report coverage against the authenticated
 * lifetime vector. A valid response MAC alone does not establish exact
 * report coverage or that a paginated report used the pinned snapshot. */
function validatePrimaryReadCoverage(operation:PrimaryReadOperation,result:JsonObject,vector:PrimaryHistoryVector):void {
  if(!primaryVector(vector)||!Object.hasOwn(primaryReadFamilies,operation))return unavailable();
  const indices=primaryReadFamilies[operation];
  const exact=(value:unknown,index:number)=>primaryReadExactKeys(value,["through_id","row_count","source_sequence"])&&
    value.through_id===vector[index][0]&&value.row_count===vector[index][1]&&value.source_sequence===vector[index][2];
  if(primaryReadScalar(operation)){
    if(!exact(result.coverage,indices[0]))return unavailable();
  }else{
    const evidence=result.coverage;
    if(!primaryReadExactKeys(evidence,indices.map(i=>primaryReadTables[i]))||
       !indices.every(i=>exact(evidence[primaryReadTables[i]],i)))return unavailable();
  }
  if(primaryReadHasSnapshot(operation)&&!primaryReadSameMap(result.snapshot_through_ids,primaryReadThrough(vector,[0,1,2])))return unavailable();
}

async function verifyPrimaryRead(keyText:string,result:JsonObject,body:JsonObject,
  raw:string,timestamp:string,nonce:string):Promise<JsonObject>{
  if(typeof result.read_payload!=="string"||typeof result.read_proof!=="string"||
     result.read_proof.length>16384||encoder.encode(result.read_payload).byteLength>MAX_RESPONSE_BYTES||
     !primaryPin(result.read_mac)||!object(body.read)||
     Object.keys(result).length!==Object.keys(body).length+4)return unavailable();
  const proof=result.read_proof,payload=result.read_payload;
  const key=await crypto.subtle.importKey("raw",encoder.encode(keyText),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  if(!await crypto.subtle.verify("HMAC",key,primaryUnhex(result.read_mac),
      encoder.encode("jupiter-history-primary-read-v1\n"+proof)))return unavailable();
  const hash=async(value:string)=>primaryHex(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(value))));
  const expected=[1,body.tenant_id,body.source_db_id,body.generation,body.seal,await hash(raw),
    timestamp,nonce,body.canonical_digest,body.canonical_vector,await hash(payload)];
  if(proof!==JSON.stringify(expected))return unavailable();
  const read:unknown=JSON.parse(payload);
  const inner={version:1,tenant_id:body.tenant_id,source_db_id:body.source_db_id,...body.read};
  if(!object(read)||read.success!==true||Object.entries(inner).some(([name,value])=>
    JSON.stringify(read[name])!==JSON.stringify(value)))return unavailable();
  return read;
}

/** Internal sealed read transport; callers still resolve original per-report
 * scope, field validation, pagination and permission checks. No write recovery
 * or legacy D1 fallback occurs here. The outer authenticated proof binds
 * the exact response and independently observed canonical frontier. */
export async function requestOraclePrimaryRead(env:OracleHistoryEnv,db:D1Database,
  scope:PrimaryRecoveryScope,operation:PrimaryReadOperation,query:JsonObject,
  required:PrimaryRecoveryAnchor,recheck:()=>Promise<void>):Promise<JsonObject>{
  if(!primaryReadOperations.includes(operation)||!object(query)||typeof recheck!=="function"||
     ["version","operation","tenant_id","source_db_id"].some(name=>name in query))return unavailable();
  const pinnedEnv:OracleHistoryEnv=Object.freeze({ORACLE_HISTORY_PRIMARY_MODE:env.ORACLE_HISTORY_PRIMARY_MODE,
    ORACLE_HISTORY_MODE:env.ORACLE_HISTORY_MODE,ORACLE_HISTORY_PUBLISH_MODE:env.ORACLE_HISTORY_PUBLISH_MODE,
    ORACLE_HISTORY_SOURCE_ID:env.ORACLE_HISTORY_SOURCE_ID,ORACLE_HISTORY_HMAC_KEY:env.ORACLE_HISTORY_HMAC_KEY,
    ORACLE_HISTORY_URL:env.ORACLE_HISTORY_URL});
  const expected=Object.freeze({...scope}),config=configuration(pinnedEnv,false,true);
  if(!validIdentity(expected.tenant)||!validIdentity(expected.generation)||!primaryPin(expected.seal)||
     expected.source!==config.source)return unavailable();
  const read:unknown=JSON.parse(JSON.stringify({operation,...query}));
  if(!object(read)||read.operation!==operation||["version","tenant_id","source_db_id"].some(name=>name in read))return unavailable();
  const pinned=copyPrimaryRecoveryAnchor(required);
  validatePrimaryReadQuery(operation,read,pinned.vector);
  await recheck();
  const before=copyPrimaryRecoveryAnchor(await readOraclePrimaryFrontier(db,expected));
  if(!samePrimaryRecoveryAnchor(pinned,before))return unavailable();
  await recheck();
  if(!samePrimaryRecoveryAnchor(before,await readOraclePrimaryFrontier(db,expected)))return unavailable();
  const result=await requestHistory(pinnedEnv,expected.tenant,"primary_read",{
    generation:expected.generation,seal:expected.seal,canonical_digest:before.digest,
    canonical_vector:before.vector,read});
  validatePrimaryReadCoverage(operation,result,before.vector);
  await recheck();
  if(!samePrimaryRecoveryAnchor(before,await readOraclePrimaryFrontier(db,expected)))return unavailable();
  return result;
}

// Trusted deployment pins only; there is no request-supplied generation/seal,
// provisioning, mode activation or proof of an accepted physical handoff here.
export function oracleRecordedHistoryMode(env:OracleHistoryEnv):"disabled"|"legacy"|"primary" {
  if(!env.ORACLE_HISTORY_PRIMARY_MODE||env.ORACLE_HISTORY_PRIMARY_MODE==="disabled")
    return oracleHistoryEnabled(env)?"legacy":"disabled";
  configuration(env,false,true);
  if(!validIdentity(env.ORACLE_HISTORY_PRIMARY_GENERATION_ID)||!primaryPin(env.ORACLE_HISTORY_PRIMARY_SEAL)||
     (env.RAW_HISTORY_SOURCE_MODE&&env.RAW_HISTORY_SOURCE_MODE!=="disabled"))return unavailable();
  return "primary";
}

export type OraclePrimaryReadSession = Readonly<{
  tenant:string;
  throughIds:Readonly<Record<typeof primaryReadTables[number],number>>;
  read:(operation:PrimaryReadOperation,query:JsonObject)=>Promise<JsonObject>;
}>;

/** Pin one canonical snapshot for the entire caller, including any pages.
 * The scope callback must check current canonical authority, not history rows.
 * The receiver still authenticates the exact sealed generation on every read.
 * Missing pins/state, conflicting modes or drift cannot select a legacy path. */
export async function pinOraclePrimaryReader(env:OracleHistoryEnv,db:D1Database,
  tenant:string,recheck:()=>Promise<void>):Promise<OraclePrimaryReadSession>{
  const pinnedEnv:OracleHistoryEnv=Object.freeze({
    ORACLE_HISTORY_MODE:env.ORACLE_HISTORY_MODE,ORACLE_HISTORY_PUBLISH_MODE:env.ORACLE_HISTORY_PUBLISH_MODE,
    ORACLE_HISTORY_PRIMARY_MODE:env.ORACLE_HISTORY_PRIMARY_MODE,ORACLE_HISTORY_PRIMARY_GENERATION_ID:env.ORACLE_HISTORY_PRIMARY_GENERATION_ID,
    ORACLE_HISTORY_PRIMARY_SEAL:env.ORACLE_HISTORY_PRIMARY_SEAL,RAW_HISTORY_SOURCE_MODE:env.RAW_HISTORY_SOURCE_MODE,
    ORACLE_HISTORY_SOURCE_ID:env.ORACLE_HISTORY_SOURCE_ID,ORACLE_HISTORY_HMAC_KEY:env.ORACLE_HISTORY_HMAC_KEY,
    ORACLE_HISTORY_URL:env.ORACLE_HISTORY_URL
  });
  if(oracleRecordedHistoryMode(pinnedEnv)!=="primary"||!validIdentity(tenant)||typeof recheck!=="function")return unavailable();
  const config=configuration(pinnedEnv,false,true);
  const generation=pinnedEnv.ORACLE_HISTORY_PRIMARY_GENERATION_ID,seal=pinnedEnv.ORACLE_HISTORY_PRIMARY_SEAL;
  if(!validIdentity(generation)||!primaryPin(seal))return unavailable();
  const scope=Object.freeze({tenant,source:config.source,generation,seal});
  await recheck();
  const anchor=copyPrimaryRecoveryAnchor(await readOraclePrimaryFrontier(db,scope));
  await recheck();
  if(!samePrimaryRecoveryAnchor(anchor,await readOraclePrimaryFrontier(db,scope)))return unavailable();
  const throughIds=Object.freeze({
    network_router_ping_samples:anchor.vector[0][0],
    network_custom_ping_samples:anchor.vector[1][0],
    network_traffic_samples:anchor.vector[2][0]
  });
  return Object.freeze({tenant,throughIds,
    read:(operation:PrimaryReadOperation,query:JsonObject)=>requestOraclePrimaryRead(pinnedEnv,db,scope,operation,query,anchor,recheck)});
}
