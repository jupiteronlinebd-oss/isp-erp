/** Private ERP-to-Oracle history transport. Callers must resolve current
 * installation, permission and router scope before signing, and recheck scope
 * after the remote read. No URL, source identity or secret comes from a request. */
export type OracleHistoryEnv = {
  ORACLE_HISTORY_MODE?: string;
  ORACLE_HISTORY_URL?: string;
  ORACLE_HISTORY_HMAC_KEY?: string;
  ORACLE_HISTORY_SOURCE_ID?: string;
  ORACLE_HISTORY_PUBLISH_MODE?: string;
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
  if (!env.ORACLE_HISTORY_MODE || env.ORACLE_HISTORY_MODE === "disabled") return false;
  if (env.ORACLE_HISTORY_MODE !== "pinned-v1") return unavailable();
  return true;
}

function configuration(env: OracleHistoryEnv, publication = false) {
  if ((publication ? env.ORACLE_HISTORY_PUBLISH_MODE !== "verified-append-only-v1" : !oracleHistoryEnabled(env)) ||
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

async function requestHistory(env: OracleHistoryEnv, tenant: string, operation: string, scope: JsonObject): Promise<JsonObject> {
  const publication = operation === "publisher_status" || operation === "publish_window";
  const config = configuration(env, publication);
  if (!validIdentity(tenant) || ["version","operation","tenant_id","source_db_id"].some(name=>name in scope)) return unavailable();
  const body = {version:1, operation, tenant_id:tenant, source_db_id:config.source, ...scope};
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
      if (operation === "publish_window" && name === "rows") continue;
      if (JSON.stringify(result[name]) !== JSON.stringify(value)) return unavailable();
    }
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

function coverage(value: unknown, minimum: number): HistoryCoverage {
  if (!object(value) || !integer(value.through_id) || value.through_id < minimum ||
      !integer(value.row_count) || !integer(value.source_sequence) || value.source_sequence < value.through_id) return unavailable();
  return {through_id:value.through_id, row_count:value.row_count, source_sequence:value.source_sequence};
}

export async function readOracleBtrcDaily(env: OracleHistoryEnv, input: {
  tenant: string; routerId: number; interfaceName: string; from: string; to: string; minimumThroughId: number;
}): Promise<{rows:BtrcHistorySample[]; coverage:HistoryCoverage}> {
  if (!integer(input.routerId,1) || !integer(input.minimumThroughId) ||
      typeof input.interfaceName !== "string" || !input.interfaceName.length || input.interfaceName.length > 128 || /[\u0000-\u001f]/.test(input.interfaceName) ||
      !date(input.from) || !date(input.to) || Date.parse(input.to) < Date.parse(input.from) || Date.parse(input.to)-Date.parse(input.from) > 365*86400000) return unavailable();
  const result = await requestHistory(env, input.tenant, "btrc_daily", {router_id:input.routerId, interface:input.interfaceName,
    from_date:input.from, to_date:input.to, minimum_through_id:input.minimumThroughId});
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
}): Promise<OracleGatewaySlaSample[]> {
  const ids = new Set(input.routerIds);
  if (!Array.isArray(input.routerIds) || !ids.size || ids.size > 5000 || ids.size !== input.routerIds.length ||
      input.routerIds.some(id=>!integer(id,1)) || !integer(input.minimumThroughId) ||
      !integer(input.asOfMs) || input.asOfMs > 8_000_000_000_000_000) return unavailable();
  const result = await requestHistory(env,input.tenant,"gateway_sla",{router_ids:input.routerIds,
    minimum_through_id:input.minimumThroughId,as_of_ms:input.asOfMs});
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
  minimum: {network_router_ping_samples:number;network_custom_ping_samples:number}) {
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
  const result = await requestHistory(env,tenant,"packet_loss",{router_ids:ids,router_id:filters.routerId,target:filters.target,
    from_ms:filters.fromMs,to_ms:filters.toMs,limit:filters.limit,offset:filters.offset,minimum_through_ids:minimum});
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
