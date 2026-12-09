import {address,cidrRange,inRange} from "../lib/ipam-prefix";
import {featureEnabled} from "../lib/enterprise-controls.server";
import {installationTenant} from "../lib/installation-identity.server";
import type {PaymentPolicyEnv} from "../lib/payment-tenant-policy.server";
import {manageIpamAddress} from "../lib/ipam-address.server";
import {configureIpam,inventoryScope,listIpamSources,readIpam,scopeArgs,sourceSql,unrestricted} from "../lib/ipam.server";
import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin } from "../lib/auth.server";

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}
function clean(value: unknown, max = 120): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env, request);
  if (!session) return json({ success: false, error: "Unauthorized" }, 401);
  if (!hasPermission(session, "network.view")) return json({ success: false, error: "Forbidden" }, 403);
  const params=new URL(request.url).searchParams;
  const view=params.get("view");
  if(view==="sources")return json({success:true,sources:await listIpamSources(env.DB,session),canConfigureRouter:hasPermission(session,"network.mikrotik.manage"),canManage:hasPermission(session,"network.manage")});
  if(view==="map"||view==="summary"){
    const id=Number(params.get("router_id"));
    if(!Number.isSafeInteger(id)||id<=0)return json({error:"Select a registered router."},400);
    const historyEnv=env as Env & import("../lib/oracle-history.server").OracleHistoryEnv;
    const history = view==="map"?await import("../lib/oracle-history.server"):undefined;
    let historyMode:"disabled"|"legacy"|"primary";
    try{historyMode=history?history.oracleRecordedHistoryMode(historyEnv):"disabled";}
    catch{return json({error:"Recorded history is temporarily unavailable."},503);}
    if(historyMode!=="disabled"&&history){
      try{
        const {readOracleIpamProbes}=await import("../lib/oracle-live-history.server");
        const {routerCollection}=await import("../lib/mikrotik-collection.server");
        const {collectorPolicyRevisionKey,collectorControlKey,collectorDevicePrefix}=await import("../lib/collector-policy.server");
        const scope=async()=>{
          const current=await getStaffSession(env,new Request(request));
          if(!current||current.staffId!==session.staffId||current.role!==session.role||
            JSON.stringify([...current.permissions].sort())!==JSON.stringify([...session.permissions].sort())||!hasPermission(current,"network.view"))
            throw json({error:"IPAM history access changed."},403);
          const tenant=await installationTenant(env);
          const [source,mapping,targets,policy]=await Promise.all([
            env.DB.prepare(sourceSql+" AND t.id=?").bind(...scopeArgs(current),id).first<{id:number;inventory_id:number|null;enabled:number}>(),
            env.DB.prepare(`SELECT t.id,t.mikrotik_router_id,r.branch_id,r.pop_id FROM network_ingest_routers t
              LEFT JOIN erp_mikrotik_routers r ON r.id=t.mikrotik_router_id
              JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
              WHERE t.id=? AND t.is_active=1 AND (t.mikrotik_router_id IS NULL OR r.is_active=1)
              AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)`)
              .bind(tenant,id).first<{id:number;mikrotik_router_id:number|null;branch_id:number|null;pop_id:number|null}>(),
            env.DB.prepare("SELECT id,target_key,name,address,updated_at FROM network_ping_targets WHERE is_enabled=1 ORDER BY id LIMIT 257")
              .all<{id:number;target_key:string;name:string;address:string;updated_at:string}>(),
            routerCollection(env.DB,"telemetry",id)
          ]);
          if(!source||!mapping)throw json({error:"Router unavailable in your Branch/POP."},404);
          if(!Array.isArray(targets.results)||targets.results.length>256)throw json({error:"Recorded history is temporarily unavailable."},503);
          const revisions=await env.DB.prepare("SELECT (SELECT value FROM settings WHERE key=?) AS master,(SELECT value FROM settings WHERE key=?) AS device")
            .bind(collectorPolicyRevisionKey(collectorControlKey),collectorPolicyRevisionKey(collectorDevicePrefix+
              (source.inventory_id===null?"telemetry."+id:"inventory."+source.inventory_id))).first<{master:string|null;device:string|null}>();
          if(!revisions)throw json({error:"Recorded history is temporarily unavailable."},503);
          return {tenant,source:{id:source.id,inventory_id:source.inventory_id,enabled:source.enabled},mapping,targets:targets.results,policy,revisions};
        };
        const before=await scope(),fingerprint=JSON.stringify(before);
        const recheck=async()=>{
          if(JSON.stringify(await scope())!==fingerprint)throw json({error:"IPAM history scope changed; reload."},409);
        };
        // Pin lazily: disabled collection/empty pages must not read history.
        // Reuse the same snapshot if the existing managed-schema retry invokes the reader again.
        let primary:import("../lib/oracle-history.server").OraclePrimaryReadSession|undefined;
        const probes:import("../lib/ipam.server").IpamProbeReader=async cutoff=>{
          if(historyMode==="primary"){
            primary??=await history.pinOraclePrimaryReader(historyEnv,env.DB,before.tenant,recheck);
            if(!primary)throw json({error:"Recorded history is temporarily unavailable."},503);
            return readOracleIpamProbes(historyEnv,{tenant:before.tenant,routerId:id,targets:before.targets,cutoff,
              minimum:{network_router_ping_samples:primary.throughIds.network_router_ping_samples,
                network_custom_ping_samples:primary.throughIds.network_custom_ping_samples}},primary);
          }
          const tables=["network_router_ping_samples","network_custom_ping_samples"] as const;
          const rawEnv=env as typeof env & import("../lib/raw-history-source.server").RawHistorySourceEnv;
          const rawSource=rawEnv.RAW_HISTORY_SOURCE_MODE&&rawEnv.RAW_HISTORY_SOURCE_MODE!=="disabled"
            ?await (await import("../lib/raw-history-source.server")).resolveRawHistorySource(rawEnv):env.DB;
          const latest=await Promise.all(tables.map(table=>rawSource.prepare(`SELECT COALESCE(MAX(id),0) AS through_id FROM ${table}`).first<{through_id:number}>()));
          if(latest.some(row=>!row||!Number.isSafeInteger(row.through_id)||row.through_id<0))throw json({error:"Recorded history is temporarily unavailable."},503);
          return readOracleIpamProbes(historyEnv,{tenant:before.tenant,routerId:id,targets:before.targets,cutoff,
            minimum:{network_router_ping_samples:latest[0]!.through_id,network_custom_ping_samples:latest[1]!.through_id}});
        };
        let result:Response;
        try{result=await readIpam(env.DB,session,id,params,true,probes);}
        catch(error){
          if(/no such table: (?:main\.)?ipam_managed_addresses/i.test(String(error)))result=await readIpam(env.DB,session,id,params,false,probes);
          else throw error;
        }
        await recheck();
        return result;
      }catch(error){
        if(error instanceof Response)return error;
        return json({error:"Recorded history is temporarily unavailable."},503);
      }
    }
    try{return await readIpam(env.DB,session,id,params);}
    catch(error){if(/no such table: (?:main\.)?ipam_managed_addresses/i.test(String(error)))return readIpam(env.DB,session,id,params,false);
      if(/no such (table|column).*ipam/i.test(String(error)))return json({error:"IPAM schema pending."},503);throw error;}
  }
  const { results } = await env.DB.prepare(
    "SELECT n.*, (SELECT COUNT(*) FROM ip_address_allocations a WHERE a.network_id=n.id AND a.status IN ('allocated','reserved')) AS allocated_count FROM ip_networks n WHERE "+inventoryScope("n.router_id")+" ORDER BY n.created_at DESC, n.id DESC LIMIT 500"
  ).bind(...scopeArgs(session)).all();
  const inventory=await env.DB.prepare("SELECT r.id,r.name FROM erp_mikrotik_routers r WHERE r.is_active=1 AND "+inventoryScope("r.id")+" ORDER BY r.name").bind(...scopeArgs(session)).all();
  const visualPools=await featureEnabled(env,"ipam_visual");
  return json({ success: true, data: results.filter(n=>!String((n as {network_cidr:string}).network_cidr).includes(":")||visualPools),visualPools,inventory:inventory.results,canManage:hasPermission(session,"network.manage"),allowUnassigned:unrestricted(session) });
}
export async function action({ context, request }: ActionFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env, request);
  if (!session) return json({ success: false, error: "Unauthorized" }, 401);
  if (!hasPermission(session, "network.manage")) return json({ success: false, error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ success: false, error: "Cross-origin request blocked" }, 403);
  if (request.method === "DELETE") {
    const id = Number(new URL(request.url).searchParams.get("id"));
    if (!Number.isSafeInteger(id) || id <= 0) return json({ success: false, error: "Invalid network ID" }, 400);
    const existing = await env.DB.prepare("SELECT n.* FROM ip_networks n WHERE id=? AND "+inventoryScope("n.router_id"))
      .bind(id,...scopeArgs(session)).first<Record<string,string|number|null>>();
    if(!existing)return json({success:false,error:"IP network not found"},404);
    let tenant:string;
    try{tenant=await installationTenant(env);}catch(error){return error instanceof Response?error:json({success:false,error:"Installation unavailable"},503);}
    if(await env.DB.prepare("SELECT 1 FROM mikrotik_managed_routers WHERE router_id=? AND tenant_id<>? LIMIT 1").bind(existing.router_id,tenant).first()
      ||(existing.ip_version===6&&!await featureEnabled(env,"ipam_visual")))return json({success:false,error:"IP network not found"},404);
    if(await env.DB.prepare("SELECT 1 FROM ip_address_allocations WHERE network_id=? LIMIT 1").bind(id).first())return json({success:false,error:"IP network has address allocation history and cannot be deleted."},409);
    const current=await getStaffSession(env,new Request(request.url,{method:request.method,headers:request.headers}));
    if(!current||current.staffId!==session.staffId)return json({success:false,error:"Authentication changed. Reload the IP network list."},401);
    if(!hasPermission(current,"network.manage"))return json({success:false,error:"Forbidden"},403);
    try{if(await installationTenant(env)!==tenant)return json({success:false,error:"Installation identity changed"},403);}
    catch(error){return error instanceof Response?error:json({success:false,error:"Installation unavailable"},503);}
    const featureKey="enterprise."+tenant+".ipam_visual";
    const featureValue=existing.ip_version===6?(await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(featureKey).first<{value:string|null}>())?.value??null:null;
    if(existing.ip_version===6&&!await featureEnabled(env,"ipam_visual"))return json({success:false,error:"IP network not found"},404);
    // Preserve the original configuration in the audit, and reject a concurrent
    // edit instead of deleting a row described by a stale preflight snapshot.
    const fields=["name","network_cidr","ip_version","network_type","gateway_ip","dns_servers","vlan_id","pool_start","pool_end","router_id","zone_name","sub_zone_name","box_name","description","status","source","created_at","updated_at"];
    const before=JSON.stringify(Object.fromEntries(["id",...fields].map(key=>[key,existing[key]??null])));
    const operationId=crypto.randomUUID(),after=JSON.stringify({deleted:true,operation_id:operationId});
    const eligible=`SELECT 1 FROM ip_networks n JOIN staff actor ON actor.id=? AND actor.is_active=1 AND actor.role=?
      WHERE n.id=? AND ${inventoryScope("n.router_id")} AND ${fields.map(key=>"n."+key+" IS ?").join(" AND ")}
       AND NOT EXISTS(SELECT 1 FROM ip_address_allocations a WHERE a.network_id=n.id)
       AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers owner WHERE owner.router_id=n.router_id AND owner.tenant_id<>?)
       AND (?=0 OR ((SELECT COUNT(*) FROM tenant_installation_state)=1 AND EXISTS(SELECT 1 FROM tenant_installation_state WHERE tenant_id=?)))
       AND (?=0 OR (SELECT value FROM settings WHERE key=?) IS ?)`;
    const args=[current.staffId,current.role,id,...scopeArgs(current),...fields.map(key=>existing[key]??null),tenant,
      Number((env as PaymentPolicyEnv).PAYMENT_POLICY_MODE==="central_managed"),tenant,Number(existing.ip_version===6),featureKey,featureValue];
    const receipt=`SELECT COUNT(*) FROM erp_audit_logs WHERE actor_staff_id=? AND action='network.ip_network.delete'
      AND module='network' AND entity_type='ip_networks' AND entity_id=? AND before_json=? AND after_json=?`;
    const receiptArgs=[current.staffId,String(id),before,after];
    try{
      const result=await env.DB.batch<Record<string,unknown>>([
        // The receipt must be new in this transaction, including when a write
        // is silently ignored and an old operation identifier collides.
        env.DB.prepare(`SELECT json(CASE WHEN EXISTS(${eligible}) AND (${receipt})=0 THEN '{}' ELSE '' END) AS eligible`).bind(...args,...receiptArgs),
        env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'network.ip_network.delete','network','ip_networks',?,?,?)").bind(...receiptArgs),
        env.DB.prepare(`DELETE FROM ip_networks WHERE id=? AND EXISTS(${eligible}) AND (${receipt})=1`).bind(id,...args,...receiptArgs),
        // A silently ignored audit or deletion must abort the whole transaction.
        env.DB.prepare(`SELECT json(CASE WHEN NOT EXISTS(SELECT 1 FROM ip_networks WHERE id=?) AND (${receipt})=1
          THEN json_object('network_id',?,'operation_id',?) ELSE '' END) AS receipt`).bind(id,...receiptArgs,id,operationId)
      ]);
      const raw=result[3]?.results?.[0]?.receipt,complete=typeof raw==="string"?JSON.parse(raw):null;
      if(result.length!==4||result.some(row=>row.success!==true)||complete?.network_id!==id||complete?.operation_id!==operationId)throw Error("IP network completion acknowledgement missing");
    }catch{
      // Lost acknowledgements do not establish rollback and must not be replayed.
      return json({success:false,error:"IP network removal could not be confirmed. Reload the IP network list before trying again."},503);
    }
    return json({ success: true });
  }
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return json({ success: false, error: "JSON body required" }, 415);
  let input: Record<string, unknown>;
  try { const body = await request.json(); if (!body || typeof body !== "object" || Array.isArray(body)) return json({ success: false, error: "Invalid body" }, 400); input = body as Record<string, unknown>; }
  catch { return json({ success: false, error: "Malformed JSON" }, 400); }
  if(input.operation==="ipam_address"){
    try{return await manageIpamAddress(env,session,input,hasPermission(session,"network.mikrotik.manage"));}
    catch(error){
      if(/no such table: (?:main\.)?ipam_managed_addresses/i.test(String(error)))return json({error:"Address management schema pending."},503);
      throw error;
    }
  }
  if(input.operation==="ipam_source"){
    const id=input.router_id;
    if(typeof id!=="number"||!Number.isSafeInteger(id)||id<=0||typeof input.enabled!=="boolean"||typeof input.expected!=="boolean")return json({error:"Invalid source selection."},400);
    return configureIpam(env.DB,session,id,input.enabled,input.expected);
  }
  const routerId=input.router_id==null||input.router_id===""?null:Number(input.router_id);
  if(routerId===null && !unrestricted(session))return json({error:"Select a router in your Branch/POP."},400);
  if(routerId!==null && (!Number.isSafeInteger(routerId)||routerId<=0||!await env.DB.prepare(
    "SELECT id FROM erp_mikrotik_routers r WHERE id=? AND is_active=1 AND "+inventoryScope("r.id")
  ).bind(routerId,...scopeArgs(session)).first()))return json({error:"Router unavailable in your Branch/POP."},403);
  const name = clean(input.name, 120), cidr = clean(input.network_cidr, 43);
  const networkType = clean(input.network_type, 20) || "private";
  const status = clean(input.status, 20) || "planned";
  const allowedTypes = ["private","public","pppoe","static","dhcp","management","transit"];
  if (!name || !cidr || !cidrRange(cidr)) return json({ success: false, error: "Network name and valid CIDR are required" }, 400);
  if (!allowedTypes.includes(networkType) || !["planned","active","inactive"].includes(status)) return json({ success: false, error: "Invalid network type or status" }, 400);
  const gateway = clean(input.gateway_ip, 45), poolStart = clean(input.pool_start, 45), poolEnd = clean(input.pool_end, 45);
  if ([gateway,poolStart,poolEnd].some(x => x !== null && !address(x))) return json({ success: false, error: "Gateway and pool values must be valid IP addresses" }, 400);
  const range = cidrRange(cidr);
  if (!range) return json({ success: false, error: "Invalid subnet" }, 400);
  if(range.bits===128&&!await featureEnabled(env,"ipam_visual"))return json({error:"Feature unavailable"},403);
  if (address(cidr.split("/")[0])!.value !== range.start) return json({ success: false, error: "CIDR must use the subnet network address, e.g. 10.10.0.0/24" }, 400);
  if (gateway && !inRange(gateway, range)) return json({ success: false, error: "Gateway must belong to the selected subnet" }, 400);
  if (poolStart && !inRange(poolStart, range)) return json({ success: false, error: "Pool start IP must belong to the selected subnet" }, 400);
  if (poolEnd && !inRange(poolEnd, range)) return json({ success: false, error: "Pool end IP must belong to the selected subnet" }, 400);
  if (poolStart && poolEnd && address(poolStart)!.value > address(poolEnd)!.value) return json({ success: false, error: "Pool start IP cannot be greater than pool end IP" }, 400);
  if (range.bits===32 && range.prefix <= 30) {
    if (gateway && (address(gateway)!.value === range.start || address(gateway)!.value === range.end)) return json({ success: false, error: "Gateway cannot be the network or broadcast address" }, 400);
    if (poolStart && (address(poolStart)!.value === range.start || address(poolStart)!.value === range.end)) return json({ success: false, error: "Pool start cannot be the network or broadcast address" }, 400);
    if (poolEnd && (address(poolEnd)!.value === range.start || address(poolEnd)!.value === range.end)) return json({ success: false, error: "Pool end cannot be the network or broadcast address" }, 400);
  }
  const vlanRaw = input.vlan_id === "" || input.vlan_id == null ? null : Number(input.vlan_id);
  if (vlanRaw !== null && (!Number.isInteger(vlanRaw) || vlanRaw < 1 || vlanRaw > 4094)) return json({ success: false, error: "VLAN ID must be between 1 and 4094" }, 400);
  try {
    const existingNetworks = await env.DB.prepare("SELECT id,network_cidr FROM ip_networks").all<{id:number;network_cidr:string}>();
    for (const existing of existingNetworks.results || []) {
      const other = cidrRange(existing.network_cidr);
      if (other && other.bits===range.bits && range.start <= other.end && other.start <= range.end) {
        return json({ success: false, error: "This IP range overlaps a registered network." }, 409);
      }
    }
    const result = await env.DB.prepare(
      "INSERT INTO ip_networks (name,network_cidr,ip_version,network_type,gateway_ip,dns_servers,vlan_id,pool_start,pool_end,zone_name,sub_zone_name,box_name,description,status,source,router_id) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,'manual',? WHERE "+inventoryScope("?")
    ).bind(name,range.canonical,range.bits===128?6:4,networkType,gateway?address(gateway)!.canonical:null,clean(input.dns_servers,160),vlanRaw,poolStart?address(poolStart)!.canonical:null,poolEnd?address(poolEnd)!.canonical:null,clean(input.zone_name,100),clean(input.sub_zone_name,100),clean(input.box_name,100),clean(input.description,1000),status,routerId,unrestricted(session)?1:0,routerId,session.staffId).run();
    if(!result.meta.changes)return json({error:"Router scope changed. Reload and try again."},409);
    return json({ success: true, id: result.meta?.last_row_id || null }, 201);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.toLowerCase().includes("unique")) return json({ success: false, error: "This subnet CIDR is already registered" }, 409);
    return json({ success: false, error: "Could not save IP network" }, 500);
  }
}
