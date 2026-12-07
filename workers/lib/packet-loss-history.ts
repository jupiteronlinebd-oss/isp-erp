/** Read-only report boundary. The caller must derive this scope from the current
 * authenticated installation and hardware RBAC, never from request IDs alone.
 * The history database need not contain any router/credential/staff tables.
 * This helper does not select or authorize a physical database binding. */
export type PacketLossRouter = { id: number; name: string };
export type PacketLossFilters = { routerId: number; target: string; fromMs: number | null; toMs: number | null; limit: number; offset: number };
const pingRows = "(SELECT id,router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp,received_at,source_ip,destination_ip,wan_interface,gateway_ip FROM network_router_ping_samples UNION ALL SELECT id,router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp,received_at,source_ip,destination_ip,wan_interface,gateway_ip FROM network_custom_ping_samples)";
const positive = (id: number) => Number.isSafeInteger(id) && id > 0;
const emptyMeta = {records:0,source_ips:0,gateway_ips:0,destination_ips:0,wan_interfaces:0};
export async function readPacketLossHistory(history: D1Database, authorized: readonly PacketLossRouter[], f: PacketLossFilters) {
  const names = new Map<number,string>();
  for (const r of authorized) {
    if (!positive(r.id) || typeof r.name !== "string" || names.has(r.id)) throw new Error("Invalid authorized router scope");
    names.set(r.id,r.name);
  }
  if (f.routerId !== 0 && (!positive(f.routerId) || !names.has(f.routerId))) throw new Error("Router outside authorized scope");
  if (!Number.isSafeInteger(f.limit) || f.limit < 1 || f.limit > 200 || !Number.isSafeInteger(f.offset) || f.offset < 0 || f.offset > 100000) throw new Error("Invalid report pagination");
  const selected = f.fromMs !== null || f.toMs !== null;
  for (const value of [f.fromMs,f.toMs]) if (value !== null && !Number.isFinite(value)) throw new Error("Invalid report date");
  if (f.fromMs !== null && f.toMs !== null && f.fromMs > f.toMs) throw new Error("Invalid report date order");
  if (f.target && !/^(google|facebook|youtube|whatsapp|imo|cloudflare|gateway|custom_[0-9a-f]{24})$/.test(f.target)) throw new Error("Invalid report target");
  const base={success:true,limit:f.limit,offset:f.offset,hourlyPeriod:selected?"selected_dates":"last_7_days"};
  if (!names.size) return {...base,rows:[],summary:[],total:0,hourly:[],metadata:{...emptyMeta}};
  const ids=f.routerId?[f.routerId]:[...names.keys()];
  // One JSON parameter bounds D1 bind usage even for large authorized scopes.
  const where=["p.router_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))","p.packet_loss>=1"];
  const params:(string|number)[]=[JSON.stringify(ids)];
  if(f.target){where.push("p.target_key=?");params.push(f.target);}
  if(f.fromMs!==null){where.push("julianday(p.source_timestamp)>=julianday(?)");params.push(new Date(f.fromMs).toISOString());}
  if(f.toMs!==null){where.push("julianday(p.source_timestamp)<julianday(?)");params.push(new Date(f.toMs+86400000).toISOString());}
  const clause=where.join(" AND ");
  const hourlyWhere=where.filter(x=>x!=="p.packet_loss>=1");
  hourlyWhere.push("p.packet_loss IS NOT NULL");
  if(!selected)hourlyWhere.push("julianday(p.source_timestamp)>=julianday('now','-7 days')");
  const hourlyClause=hourlyWhere.join(" AND ");
  const [records,stats,coverageResult,hourly]=await history.batch<Record<string, unknown>>([
    history.prepare("SELECT p.id,p.router_id,p.target_key,p.target_label,p.target_address,p.source_ip,p.destination_ip,p.wan_interface,p.gateway_ip,p.packet_loss,p.latency_ms,p.source_timestamp,p.received_at,p.event_id FROM "+pingRows+" p WHERE "+clause+" ORDER BY julianday(p.source_timestamp) DESC,p.id DESC LIMIT ? OFFSET ?").bind(...params,f.limit,f.offset),
    history.prepare("SELECT p.target_key,p.target_label,COUNT(*) AS incidents,ROUND(AVG(p.packet_loss),2) AS average_loss,MAX(p.packet_loss) AS maximum_loss,MAX(p.source_timestamp) AS last_occurrence FROM "+pingRows+" p WHERE "+clause+" GROUP BY p.target_key,p.target_label ORDER BY incidents DESC").bind(...params),
    history.prepare("SELECT COUNT(*) AS records,SUM(CASE WHEN NULLIF(TRIM(p.source_ip),'') IS NOT NULL THEN 1 ELSE 0 END) AS source_ips,SUM(CASE WHEN NULLIF(TRIM(p.gateway_ip),'') IS NOT NULL THEN 1 ELSE 0 END) AS gateway_ips,SUM(CASE WHEN NULLIF(TRIM(p.destination_ip),'') IS NOT NULL OR (p.target_address GLOB '[0-9]*.[0-9]*.[0-9]*.[0-9]*' AND p.target_address NOT GLOB '*[^0-9.]*') THEN 1 ELSE 0 END) AS destination_ips,SUM(CASE WHEN NULLIF(TRIM(p.wan_interface),'') IS NOT NULL THEN 1 ELSE 0 END) AS wan_interfaces FROM "+pingRows+" p WHERE "+clause).bind(...params),
    history.prepare("SELECT CAST(strftime('%H',p.source_timestamp,'+6 hours') AS INTEGER) AS hour,COUNT(*) AS samples,SUM(CASE WHEN p.packet_loss>=1 THEN 1 ELSE 0 END) AS loss_events,ROUND(AVG(p.packet_loss),2) AS average_loss,ROUND(MAX(p.packet_loss),2) AS peak_loss FROM "+pingRows+" p WHERE "+hourlyClause+" GROUP BY hour ORDER BY hour").bind(...params)
  ]);
  if (![records,stats,coverageResult,hourly].every(r=>r.success===true&&Array.isArray(r.results))) throw new Error("Incomplete monitoring report");
  const rows=records.results.map(p=>{
    const routerId=Number(p.router_id);
    if(!names.has(routerId)||!ids.includes(routerId))throw new Error("Monitoring report scope mismatch");
    return {...p,router_name:names.get(routerId)};
  });
  const coverage=coverageResult.results[0];
  if(!coverage)throw new Error("Incomplete monitoring coverage");
  const metadata={records:Number(coverage.records||0),source_ips:Number(coverage.source_ips||0),gateway_ips:Number(coverage.gateway_ips||0),destination_ips:Number(coverage.destination_ips||0),wan_interfaces:Number(coverage.wan_interfaces||0)};
  return {...base,rows,summary:stats.results,total:metadata.records,hourly:hourly.results,metadata};
}
