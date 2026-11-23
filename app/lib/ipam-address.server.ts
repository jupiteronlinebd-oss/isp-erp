import type { StaffSession } from "./auth.server";
import { ipv4, ipType, ipamFreshMs, type IpamSource } from "./ipam";
import { ipamJson, scopeArgs, sourceSql } from "./ipam.server";
import { routerCollection } from "./mikrotik-collection.server";
import { bindingRoutes, dispatchAddressBinding, type Binding } from "./ipam-router-binding.server";
import type { CascadeEnv } from "./mikrotik-cascade.server";

type Saved = {
  display_name:string; manual:number; fixed:number; removed:number; revision:number; inventory_id:number|null;
  binding_kind:Binding["kind"]|null; binding_owner:string|null; binding_mac:string|null;
  request_key:string|null; router_state:string; router_note:string|null; expires_at:number;
};
type Observation={macs:string;users:string;sources:string;conflict:number;seen:number};
const pending=["dispatch","queued","claimed"];
const fail=(error:string,status=400)=>ipamJson({success:false,error},status);

export async function manageIpamAddress(env:CascadeEnv,session:StaffSession,input:Record<string,unknown>,canConfigureRouter:boolean){
  const db=env.DB, id=input.router_id, ip=input.ip, n=ipv4(ip), revision=input.revision, cmd=input.command;
  if(typeof id!=="number"||!Number.isSafeInteger(id)||id<=0||typeof ip!=="string"||n===null||n<2**24||n>=224*2**24||n>>>24===127)return fail("Select a valid router and unicast IPv4 address.");
  if(typeof revision!=="number"||!Number.isSafeInteger(revision)||revision<0||!["add","edit","remove","restore"].includes(String(cmd)))return fail("Invalid address action.");
  const scope=scopeArgs(session);
  const source=await db.prepare(sourceSql+" AND t.id=?").bind(...scope,id).first<IpamSource>();
  if(!source)return fail("Router unavailable in your Branch/POP.",404);
  const saved=await db.prepare("SELECT * FROM ipam_managed_addresses WHERE router_id=? AND ip_number=?").bind(id,n).first<Saved>();
  if((saved?.revision??0)!==revision)return fail("This address changed. Refresh and reopen the editor.",409);
  const now=Date.now(), cutoff=now-ipamFreshMs;
  const observed=await db.prepare(`SELECT macs,users,sources,conflict,max(observed_at,coalesce((
    SELECT max(json_extract(e.ipam_hosts,'$[0]')) FROM network_ingest_events e
    WHERE e.router_id=o.router_id AND e.received_at>=datetime(?/1000,'unixepoch') AND e.ipam_hosts IS NOT NULL
      AND EXISTS(SELECT 1 FROM json_each(e.ipam_hosts,'$[1]') h WHERE h.value=o.ip_number)),0)) seen
    FROM ipam_observations o WHERE router_id=? AND ip_number=?`).bind(cutoff,id,n).first<Observation>();
  if(cmd==="add"&&(observed||saved))return fail(saved?.removed?"This IP is in Removed IPs. Restore it first.":"This IP already exists on this router.",409);
  if(cmd!=="add"&&!observed&&!saved)return fail("Address unavailable.",404);
  if((cmd==="restore")!==Boolean(saved?.removed))return fail("This address is already active or removed. Refresh the list.",409);
  if(saved&&pending.includes(saved.router_state)&&saved.expires_at>=now)return fail("A router request is still pending.",409);
  const editing=cmd==="edit"||cmd==="add";
  const mode=editing?input.fixedMode:"keep";
  if(!["keep","none","erp","router"].includes(String(mode)))return fail("Choose a fixed address option.");
  if(editing&&(typeof input.name!=="string"||input.name.trim().length>100||/[\u0000-\u001f]/.test(input.name)))return fail("Enter a name of up to 100 characters.");
  const name=editing?(input.name as string).trim():saved?.display_name??"";
  const next:Saved=saved?{...saved}:{display_name:"",manual:0,fixed:0,removed:0,revision:0,inventory_id:null,
    binding_kind:null,binding_owner:null,binding_mac:null,request_key:null,router_state:"none",router_note:null,expires_at:0};
  if(pending.includes(next.router_state)){next.router_state="unconfirmed";next.router_note="The verification window expired.";}
  if(mode==="none"&&["verified","unconfirmed"].includes(next.router_state))return fail("Review the physical binding on the router before clearing its ERP reservation.",409);
  next.display_name=name;
  if(cmd==="add")next.manual=1;
  next.removed=cmd==="remove"?1:0;
  if(mode!=="keep")next.fixed=mode==="none"?0:1;
  if(mode==="none"&&next.router_state==="failed"){next.router_state="none";next.router_note=null;next.request_key=null;}
  let binding:Binding|null=null;
  let routes:Awaited<ReturnType<typeof bindingRoutes>>=null;
  if(mode==="router"){
    if(!canConfigureRouter)return fail("Router management permission required.",403);
    if(input.confirmRouter!==true)return fail("Confirm the change to the selected router.");
    if(!source.inventory_id)return fail("This reporting source has no paired command router.",409);
    if(!source.enabled||!(await routerCollection(db,"telemetry",id)).discovery)return fail("Enable discovery and IPAM for this router first.",409);
    if(!observed||observed.seen<cutoff||observed.conflict)return fail("A fresh observation with a single owner is required.",409);
    const macs:string[]=JSON.parse(observed.macs),users:string[]=JSON.parse(observed.users),sources:string[]=JSON.parse(observed.sources);
    const kind=sources.includes("PPPoE")&&!sources.includes("DHCP")&&users.length===1?"pppoe":
      sources.includes("DHCP")&&!sources.includes("PPPoE")?"dhcp":null;
    const owner=kind==="pppoe"?users[0]:"";
    if(!kind||macs.length!==1||input.kind!==kind||input.owner!==owner||input.mac!==macs[0])return fail("The observed DHCP or PPPoE owner changed. Refresh and review.",409);
    const reserved=await db.prepare(`SELECT 1 FROM ip_networks n WHERE n.router_id=? AND
      (n.gateway_ip=? OR EXISTS(SELECT 1 FROM ip_address_allocations a LEFT JOIN customers c ON c.id=a.customer_id
      WHERE a.network_id=n.id AND a.ip_address=? AND a.status<>'released' AND NOT (
        a.status='allocated' AND ?='pppoe' AND a.allocation_type IN ('pppoe','static') AND coalesce(c.username,'')=? AND c.archived_at IS NULL))) LIMIT 1`)
      .bind(source.inventory_id,ip,ip,kind,owner).first();
    if(reserved)return fail("This address is reserved in the subnet registry. Review its allocation first.",409);
    binding={ip,kind,owner,mac:macs[0]};
    routes=await bindingRoutes(db,source.inventory_id);
    if(!routes)return fail("Enable a command route for the paired MikroTik first.",409);
    Object.assign(next,{inventory_id:source.inventory_id,binding_kind:kind,binding_owner:owner,binding_mac:binding.mac,
      request_key:crypto.randomUUID(),router_state:"dispatch",router_note:"Waiting for router verification.",expires_at:now+120000});
  }
  const keys=["display_name","manual","fixed","removed","inventory_id","binding_kind","binding_owner","binding_mac","request_key","router_state","router_note","expires_at"] as const;
  const write=db.prepare(`INSERT INTO ipam_managed_addresses(router_id,ip_number,ip_address,ip_type,revision,${keys.join(",")})
    SELECT ?,?,?,?,1,${keys.map(()=>"?").join(",")} WHERE EXISTS(${sourceSql} AND t.id=? AND t.mikrotik_router_id IS ?)
    AND coalesce((SELECT revision FROM ipam_managed_addresses WHERE router_id=? AND ip_number=?),0)=?
    ${cmd==="add"?"AND NOT EXISTS(SELECT 1 FROM ipam_observations WHERE router_id=? AND ip_number=?)":""}
    ON CONFLICT(router_id,ip_number) DO UPDATE SET revision=ipam_managed_addresses.revision+1,${keys.map(k=>k+"=excluded."+k).join(",")}
    WHERE ipam_managed_addresses.revision=?`).bind(id,n,ip,ipType(n),...keys.map(k=>next[k]),...scope,id,source.inventory_id,id,n,revision,...(cmd==="add"?[id,n]:[]),revision);
  const [result]=await db.batch([write,db.prepare(`INSERT INTO ipam_audit(router_id,ip_address,action,detail,staff_id,created_at)
    SELECT ?,?,?,?,?,? WHERE changes()=1`).bind(id,ip,"address_"+cmd,JSON.stringify({name,fixed:next.fixed,mode}),session.staffId,now)]);
  if(result.meta.changes!==1)return fail("Address or router scope changed. Refresh and try again.",409);
  if(binding&&routes&&next.request_key)await dispatchAddressBinding(env,routes,id,next.request_key,binding);
  const current=await db.prepare("SELECT router_state,router_note,revision FROM ipam_managed_addresses WHERE router_id=? AND ip_number=?").bind(id,n).first();
  return ipamJson({success:true,...current},cmd==="add"?201:200);
}
