import {agentOnline,modesFor,routerFor,withRest,type CascadeEnv,type RouteMode,type Router} from "./mikrotik-cascade.server";

export type Binding={ip:string;kind:"dhcp"|"pppoe";owner:string;mac:string};
type Call=(path:string,method?:string,body?:Record<string,string>)=>Promise<unknown>;
type DeviceRow=Record<string,string|boolean>;
class BindingMismatch extends Error {}
function requireMatch(ok:unknown,message:string):asserts ok{if(!ok)throw new BindingMismatch(message);}
const idOf=(row:DeviceRow)=>{const id=row[".id"];requireMatch(typeof id==="string"&&/^\*[a-f\d]+$/i.test(id),"Invalid RouterOS record ID.");return id;};
const sameMac=(value:unknown,mac:string)=>typeof value==="string"&&value.toUpperCase()===mac;
async function list(call:Call,path:string,fields:string,filter:Record<string,string>){
  const query=new URLSearchParams({".proplist":fields,...filter});
  const rows=await call(path+"?"+query);
  if(!Array.isArray(rows)||rows.some(r=>!r||typeof r!=="object"))throw Error("Unexpected RouterOS response.");
  return rows as DeviceRow[];
}
// Select and re-check a narrow typed target on the router. Never create a secret, kick a session or edit a pool.
export async function applyAddressBinding(call:Call,b:Binding){
  const leasePath="/ip/dhcp-server/lease",secretPath="/ppp/secret";
  const leaseFields=".id,status,disabled,dynamic,address,mac-address,active-address,active-mac-address";
  const active=await list(call,"/ppp/active",".id,name,service,address,caller-id",{"address":b.ip});
  const assigned=await list(call,secretPath,".id,name,remote-address",{"remote-address":b.ip});
  const leases=await list(call,leasePath,leaseFields,{address:b.ip});
  const bound=await list(call,leasePath,leaseFields,{"active-address":b.ip});
  if(b.kind==="dhcp"){
    requireMatch(!active.length&&!assigned.length,"A PPPoE account already uses this address.");
    requireMatch(bound.length===1&&bound[0]["active-address"]===b.ip&&bound[0].status==="bound"&&sameMac(bound[0]["active-mac-address"],b.mac),"The bound DHCP lease or MAC has changed.");
    const id=idOf(bound[0]);
    requireMatch(leases.every(l=>idOf(l)===id)&&String(bound[0].disabled)!=="true","The address has another lease or the lease is disabled.");
    if(String(bound[0].dynamic)==="true")await call(leasePath+"/make-static","POST",{numbers:id});
    const readback=await list(call,leasePath,leaseFields,{address:b.ip});
    requireMatch(readback.length===1&&String(readback[0].dynamic)==="false"&&sameMac(readback[0]["mac-address"],b.mac)&&readback[0].address===b.ip,"Static DHCP readback did not match.");
    return;
  }
  requireMatch(!leases.length&&!bound.length,"A DHCP lease already uses this address.");
  requireMatch(active.length===1&&active[0].service==="pppoe"&&active[0].address===b.ip&&active[0].name===b.owner&&sameMac(active[0]["caller-id"],b.mac),"The active PPPoE session or caller MAC has changed.");
  const fields=".id,name,remote-address,service,disabled";
  const users=await list(call,secretPath,fields,{name:b.owner});
  requireMatch(users.length===1&&users[0].name===b.owner&&["any","pppoe"].includes(String(users[0].service))&&String(users[0].disabled)!=="true","No unique enabled local PPPoE secret matches.");
  const id=idOf(users[0]);
  requireMatch(assigned.every(u=>idOf(u)===id),"Another PPPoE account already reserves this address.");
  requireMatch(!users[0]["remote-address"]||["0.0.0.0",b.ip].includes(String(users[0]["remote-address"])),"This PPPoE account already has another fixed address.");
  if(users[0]["remote-address"]!==b.ip)await call(secretPath+"/"+encodeURIComponent(id),"PATCH",{"remote-address":b.ip});
  const readback=await list(call,secretPath,fields,{name:b.owner});
  requireMatch(readback.length===1&&idOf(readback[0])===id&&readback[0]["remote-address"]===b.ip,"PPPoE address readback did not match.");
}
export async function bindingRoutes(db:D1Database,inventory:number){
  const router=await routerFor(db,inventory);if(!router)return null;
  const modes=await modesFor(db,inventory);
  const legacyAgent=!modes.length&&router.connection_mode==="router_agent";
  if(!legacyAgent&&!modes.some(m=>m.enabled))return null;
  return {router,modes,legacyAgent};
}
async function finish(db:D1Database,key:string,from:string,to:string,note:string){
  const result=await db.batch([db.prepare("UPDATE ipam_managed_addresses SET router_state=?,router_note=?,revision=revision+1 WHERE request_key=? AND router_state=?")
    .bind(to,note,key,from),db.prepare(`INSERT INTO ipam_audit(router_id,ip_address,action,detail,created_at)
    SELECT router_id,ip_address,'binding_result',?,? FROM ipam_managed_addresses WHERE request_key=? AND changes()=1`).bind(JSON.stringify({state:to,note}),Date.now(),key)]);
  return result[0].meta.changes===1;
}
export async function dispatchAddressBinding(env:CascadeEnv,route:{router:Router;modes:RouteMode[];legacyAgent:boolean},sourceId:number,key:string,b:Binding){
  const {router,modes,legacyAgent}=route;
  const linked=await env.DB.prepare("SELECT 1 FROM network_ingest_routers t JOIN erp_mikrotik_routers r ON r.id=t.mikrotik_router_id WHERE t.id=? AND r.id=? AND r.is_active=1 AND t.is_active=1").bind(sourceId,router.id).first();
  if(!linked){await finish(env.DB,key,"dispatch","failed","Router link changed.");return;}
  let uncertain=false;
  for(const mode of legacyAgent?[{mode_key:"outbound_agent",enabled:1} as RouteMode]:modes){
    if(!mode.enabled)continue;
    if(mode.mode_key==="outbound_agent"){
      if(!agentOnline(router.agent_last_seen))continue;
      if(await finish(env.DB,key,"dispatch","queued","Waiting for the command agent to verify the binding."))return;
      break;
    }
    try{
      await withRest(env,router,mode,call=>applyAddressBinding(async(path,method,body)=>{
        if(method&&method!=="GET")uncertain=true;
        return call(path,method,body);
      },b));
    }catch(error){
      if(error instanceof BindingMismatch){
        await finish(env.DB,key,"dispatch",uncertain?"unconfirmed":"failed",error.message);return;
      }
      if(uncertain)break;
      continue;
    }
    await finish(env.DB,key,"dispatch","verified","Verified by RouterOS readback.");return;
  }
  await finish(env.DB,key,"dispatch",uncertain?"unconfirmed":"failed",uncertain?"The router did not confirm readback.":"No enabled command route answered.");
}

export async function claimAddressBinding(db:D1Database,inventory:number){
  return db.prepare(`UPDATE ipam_managed_addresses SET router_state='claimed',revision=revision+1
    WHERE rowid=(SELECT m.rowid FROM ipam_managed_addresses m JOIN network_ingest_routers t ON t.id=m.router_id
      WHERE m.inventory_id=? AND t.mikrotik_router_id=m.inventory_id AND t.is_active=1 AND m.removed=0 AND EXISTS(SELECT 1 FROM erp_mikrotik_routers r WHERE r.id=m.inventory_id AND r.is_active=1)
      AND m.router_state='queued' AND m.expires_at>? ORDER BY m.expires_at LIMIT 1)
    RETURNING request_key AS token,ip_address AS ip,binding_kind AS kind,('u:'||binding_owner) AS owner_tag,binding_mac AS mac`)
    .bind(inventory,Date.now()+15000).first();
}
export async function acknowledgeAddressBinding(db:D1Database,inventory:number,input:unknown){
  if(!input||typeof input!=="object")return false;
  const r=input as Record<string,unknown>;
  if(typeof r.token!=="string"||r.token.length!==36||typeof r.success!=="boolean")return false;
  const job=await db.prepare(`SELECT m.ip_address,m.binding_kind,m.binding_owner,m.binding_mac FROM ipam_managed_addresses m
    JOIN network_ingest_routers t ON t.id=m.router_id AND t.mikrotik_router_id=m.inventory_id AND t.is_active=1
    WHERE EXISTS(SELECT 1 FROM erp_mikrotik_routers r WHERE r.id=m.inventory_id AND r.is_active=1) AND m.inventory_id=? AND m.request_key=? AND m.router_state='claimed' AND m.expires_at>=?`).bind(inventory,r.token,Date.now()).first<{
      ip_address:string;binding_kind:string;binding_owner:string;binding_mac:string}>();
  if(!job)return false;
  const verified=r.success&&r.ip===job.ip_address&&r.kind===job.binding_kind&&r.owner===job.binding_owner&&sameMac(r.mac,job.binding_mac);
  return finish(db,r.token,"claimed",verified?"verified":"unconfirmed",verified?"Verified by the command agent.":"The command agent did not confirm the requested binding.");
}
