import {collectionKeyPrefix,collectionPreset} from "./mikrotik-collection.server";
export type TelemetryRegistration = {
  id: number;
  name: string;
  is_active: number;
  mikrotik_router_id: number | null;
  last_seen_at: string | null;
  telemetry_online: number;
};

export async function listTelemetryRegistrations(db: D1Database, role: string, standaloneOnly = false): Promise<TelemetryRegistration[]> {
  // A standalone registration has no Branch/POP owner. Only administrators see it.
  if (role !== "admin" && role !== "super_admin") return [];
  const { results } = await db.prepare(`SELECT r.id,r.name,r.is_active,r.mikrotik_router_id,
    COALESCE(c.last_seen_at,r.last_seen_at) AS last_seen_at,
    CASE WHEN COALESCE(c.last_seen_at,r.last_seen_at)>=datetime('now','-120 seconds') THEN 1 ELSE 0 END AS telemetry_online
    FROM network_ingest_routers r LEFT JOIN network_ingest_credentials c ON c.router_id=r.id
    ${standaloneOnly ? "WHERE r.mikrotik_router_id IS NULL" : ""}
    ORDER BY r.is_active DESC,r.name,r.id`).all<TelemetryRegistration>();
  return results;
}

// Create both identities in one D1 transaction. An older unassigned registration
// can only be placed by an administrator who selects that registration explicitly.
export async function registerScopedHttpsRouter(db: D1Database, session: {staffId: number; role: string},
  name: string, branchId: number | null, popId: number | null, registrationId: number | null, collect = false, newOnly = false): Promise<Response> {
  const admin = session.role === "admin" || session.role === "super_admin";
  if (registrationId !== null && !admin) return Response.json({success:false,error:"Administrator permission required."},{status:403});
  // New-only registration never selects an existing router by name.
  if (newOnly && registrationId !== null) return Response.json({success:false,error:"New registration cannot link a saved router."},{status:400});
  if (branchId === null && (!admin || popId !== null || !newOnly))
    return Response.json({success:false,error:"An assigned Branch/POP is required."},{status:403});
  const host = "router-agent-" + crypto.randomUUID() + ".invalid";
  const inputs = [name, branchId, popId, registrationId, session.staffId, admin ? 1 : 0, host];
  const context = `WITH request(name,branch,pop,registration,staff,admin,host) AS (VALUES(?,?,?,?,?,?,?)),
    location AS (SELECT q.* FROM request q LEFT JOIN branches b ON b.id=q.branch AND b.status='active'
      WHERE (q.branch IS NULL AND q.pop IS NULL AND q.admin=1)
      OR (b.id IS NOT NULL AND (q.pop IS NULL OR EXISTS (SELECT 1 FROM pops p WHERE p.id=q.pop AND p.branch_id=b.id AND p.status='active'))
      AND (q.admin=1 OR EXISTS (SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=q.staff AND s.branch_id=b.id
        AND (s.pop_id IS NULL OR s.pop_id=q.pop))))),
    named AS (SELECT r.* FROM erp_mikrotik_routers r JOIN location q ON r.branch_id IS q.branch
      AND r.pop_id IS q.pop AND lower(trim(r.name))=lower(q.name)) `;
  const prepare = (sql: string) => db.prepare(context + sql).bind(...inputs);
  const results = await db.batch([
    prepare("SELECT 1 AS allowed FROM location"),
    prepare(`INSERT INTO erp_mikrotik_routers(name,host,port,username,password_ciphertext,connection_mode,branch_id,pop_id)
      SELECT q.name,q.host,0,'router-agent','','router_agent',q.branch,q.pop FROM location q
      WHERE NOT EXISTS (SELECT 1 FROM named)
      AND (q.registration IS NULL OR EXISTS(SELECT 1 FROM network_ingest_routers t WHERE t.id=q.registration
        AND t.is_active=1 AND t.mikrotik_router_id IS NULL AND lower(trim(t.name))=lower(q.name)))
      AND NOT EXISTS(SELECT 1 FROM network_ingest_routers t WHERE t.is_active=1 AND t.mikrotik_router_id IS NULL
        AND lower(trim(t.name))=lower(q.name) AND t.id IS NOT q.registration)`),
    registrationId === null
      ? prepare(`INSERT INTO network_ingest_routers(name,mikrotik_router_id,created_by)
          SELECT q.name,r.id,q.staff FROM location q JOIN named r ON r.host=q.host`)
      : prepare(`UPDATE network_ingest_routers SET mikrotik_router_id=(SELECT r.id FROM named r JOIN location q ON r.host=q.host)
          WHERE id=(SELECT registration FROM location) AND is_active=1 AND mikrotik_router_id IS NULL
          AND EXISTS(SELECT 1 FROM named r JOIN location q ON r.host=q.host)`),
    db.prepare(context+`INSERT OR IGNORE INTO settings(key,value)
      SELECT ?||r.id,? FROM named r JOIN location q ON r.host=q.host WHERE q.registration IS NULL`)
      .bind(...inputs,collectionKeyPrefix+"inventory.",JSON.stringify(collectionPreset(collect))),
    prepare(`SELECT t.id,t.name,t.is_active,t.last_seen_at,t.mikrotik_router_id FROM named r
      JOIN network_ingest_routers t ON t.mikrotik_router_id=r.id JOIN location q
      WHERE r.is_active=1 AND t.is_active=1 AND (q.registration IS NULL OR q.registration=t.id)
      AND (SELECT count(*) FROM named)=1`)
  ]);
  if (!results[0].results?.length) return Response.json({success:false,error:"Select an active location in your assigned Branch/POP."},{status:403});
  if (newOnly && Number(results[1].meta.changes)!==1) return Response.json({success:false,error:"A router with this name already exists or needs review. Open its saved Edit form; no credentials or links were changed."},{status:409});
  const router = results[4].results?.[0];
  if (!router) return Response.json({success:false,error:"An existing registration needs review. Select the saved router in HTTPS setup to confirm its identity."},{status:409});
  return Response.json({success:true,router,already_registered:results[1].meta.changes===0},{headers:{"Cache-Control":"no-store"}});
}

export type RouterReportedMetadata = {
  identity:string|null;board_name:string|null;routeros_version:string|null;uptime:string|null;
  cpu_load:number|null;free_memory:number|null;total_memory:number|null;received_at:string;
};
// Read only already-authorized, active inventory rows through their exact
// telemetry registration IDs. Optional metadata failure must not hide inventory.
// Snapshot names describe the reporting device; they are NOT hardware proof.
export async function withRouterTelemetryMetadata<T extends {telemetry_router_id:number|null;is_active:number}>(
  db:D1Database,rows:T[]):Promise<Array<T&{reported_metadata:RouterReportedMetadata|null}>> {
  const ids=[...new Set(rows.filter(r=>r.is_active===1&&Number.isSafeInteger(r.telemetry_router_id)&&Number(r.telemetry_router_id)>0).map(r=>r.telemetry_router_id!))];
  const reports=new Map<number,RouterReportedMetadata>();
  for(let offset=0;offset<ids.length;offset+=40){
    const chunk=ids.slice(offset,offset+40);
    try{
      const {results}=await db.prepare("SELECT router_id,identity,board_name,routeros_version,uptime,cpu_load,free_memory,total_memory,received_at FROM network_router_telemetry WHERE router_id IN ("+chunk.map(()=>"?").join(",")+")").bind(...chunk).all<RouterReportedMetadata&{router_id:number}>();
      for(const {router_id,...metadata} of results||[])if(chunk.includes(router_id))reports.set(router_id,metadata);
    }catch{ /* Older installs or unavailable snapshots: show no metadata. */ }
  }
  return rows.map(row=>({...row,reported_metadata:row.is_active===1&&row.telemetry_router_id!==null?reports.get(row.telemetry_router_id)||null:null}));
}

type RouterLocationCandidate={host:string;port:number;username:string;branch_id:number|null;pop_id:number|null;active_branch_id:number|null;active_pop_id:number|null};
export type DetectedRouterLocation={branch_id:number;pop_id:number|null;source:"endpoint"|"host"|"username"};
// This is an optional inventory-location hint, never authentication, a hardware
// identity check, or a permission grant. Only admins may auto-assign a location.
// Repeated/private IPs and shared API usernames must not guess a Branch/POP.
export async function detectRouterLocation(db:D1Database,session:{role:string},input:{host?:unknown;port?:unknown;username?:unknown}):Promise<DetectedRouterLocation|null>{
  if(session.role!=="admin"&&session.role!=="super_admin")return null;
  const rawHost=typeof input.host==="string"?input.host.trim().toLowerCase():"";
  const host=rawHost.length<=253&&/^[a-z0-9][a-z0-9.:-]*$/.test(rawHost)&&!rawHost.endsWith(".invalid")?rawHost:"";
  const port=Number(input.port);
  const rawUser=typeof input.username==="string"?input.username.trim():"";
  const username=rawUser.length<=128&&!/[\u0000-\u001f\u007f]/.test(rawUser)&&!/^(admin|root|user|router-agent)$/i.test(rawUser)?rawUser:"";
  if(!host&&!username)return null;
  let rows:RouterLocationCandidate[];
  try{
    const result=await db.prepare("SELECT r.host,r.port,r.username,r.branch_id,r.pop_id,b.id AS active_branch_id,p.id AS active_pop_id FROM erp_mikrotik_routers r LEFT JOIN branches b ON b.id=r.branch_id AND b.status='active' LEFT JOIN pops p ON p.id=r.pop_id AND p.branch_id=r.branch_id AND p.status='active' WHERE r.is_active=1 AND r.port BETWEEN 1 AND 65535 AND ((?<>'' AND lower(trim(r.host))=?) OR (?<>'' AND r.username=?)) LIMIT 101").bind(host,host,username,username).all<RouterLocationCandidate>();
    rows=result.results||[];
  }catch{return null;}
  if(rows.length>100)return null; // An incomplete candidate set cannot establish uniqueness.
  const unanimous=(candidates:RouterLocationCandidate[],source:DetectedRouterLocation["source"]):DetectedRouterLocation|null=>{
    const first=candidates[0];
    if(!first||!Number.isSafeInteger(first.branch_id)||Number(first.branch_id)<=0)return null;
    if(candidates.some(r=>r.branch_id!==first.branch_id||r.pop_id!==first.pop_id||r.active_branch_id!==r.branch_id||(r.pop_id!==null&&r.active_pop_id!==r.pop_id)))return null;
    return {branch_id:first.branch_id!,pop_id:first.pop_id,source};
  };
  const hostRows=host?rows.filter(r=>r.host.trim().toLowerCase()===host):[];
  const exact=Number.isInteger(port)&&port>=1&&port<=65535?hostRows.filter(r=>r.port===port):[];
  if(exact.length)return unanimous(exact,"endpoint");
  const userRows=username?rows.filter(r=>r.username===username):[];
  if(hostRows.length){
    const match=unanimous(hostRows,"host");
    // When a forwarded port is new, a conflicting user mapping prevents guessing.
    if(!match||userRows.some(r=>r.branch_id!==match.branch_id||r.pop_id!==match.pop_id))return null;
    return match;
  }
  return userRows.length===1?unanimous(userRows,"username"):null;
}

export type RouterReportedMetadata = {
  identity:string|null;board_name:string|null;routeros_version:string|null;uptime:string|null;
  cpu_load:number|null;free_memory:number|null;total_memory:number|null;received_at:string;
};
// Read only already-authorized, active inventory rows through their exact
// telemetry registration IDs. Optional metadata failure must not hide inventory.
// Snapshot names describe the reporting device; they are NOT hardware proof.
export async function withRouterTelemetryMetadata<T extends {telemetry_router_id:number|null;is_active:number}>(
  db:D1Database,rows:T[]):Promise<Array<T&{reported_metadata:RouterReportedMetadata|null}>> {
  const ids=[...new Set(rows.filter(r=>r.is_active===1&&Number.isSafeInteger(r.telemetry_router_id)&&Number(r.telemetry_router_id)>0).map(r=>r.telemetry_router_id!))];
  const reports=new Map<number,RouterReportedMetadata>();
  for(let offset=0;offset<ids.length;offset+=40){
    const chunk=ids.slice(offset,offset+40);
    try{
      const {results}=await db.prepare("SELECT router_id,identity,board_name,routeros_version,uptime,cpu_load,free_memory,total_memory,received_at FROM network_router_telemetry WHERE router_id IN ("+chunk.map(()=>"?").join(",")+")").bind(...chunk).all<RouterReportedMetadata&{router_id:number}>();
      for(const {router_id,...metadata} of results||[])if(chunk.includes(router_id))reports.set(router_id,metadata);
    }catch{ /* Older installs or unavailable snapshots: show no metadata. */ }
  }
  return rows.map(row=>({...row,reported_metadata:row.is_active===1&&row.telemetry_router_id!==null?reports.get(row.telemetry_router_id)||null:null}));
}
