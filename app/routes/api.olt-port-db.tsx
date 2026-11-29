import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import type { AuthEnv } from "../lib/auth.server";
import { requireLegacyOltScope, legacyOltJson, legacyOltId, legacyOltBody, legacyOltNumber, OLT_DEVICE_SCOPE_SQL as deviceScope, OLT_CUSTOMER_SCOPE_SQL as customerScope } from "../lib/olt-live-pon.server";

export async function loader({context,request}:LoaderFunctionArgs){
  const {db,args,customerDetails}=await requireLegacyOltScope(context.cloudflare.env as AuthEnv,request);
  const url=new URL(request.url),pid=url.searchParams.get("pon_port_id"),cid=url.searchParams.get("customer_id");
  const joins="FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id AND p.device_id=pc.device_id JOIN network_devices d ON d.id=p.device_id JOIN customers c ON c.id=pc.customer_id";
  if(cid!==null){
    if(!customerDetails)return legacyOltJson({success:false,error:"Customer view permission required"},403);
    const m=await db.prepare(`SELECT pc.*,p.pon_name,p.pon_number,d.name AS device_name,c.name AS customer_name ${joins} WHERE pc.customer_id=? AND ${deviceScope} AND ${customerScope}`).bind(legacyOltId(cid),...args,...args).first();
    return legacyOltJson({success:true,data:m??null});
  }
  if(pid!==null){
    const id=legacyOltId(pid);
    const pon=await db.prepare(`SELECT p.*,d.name AS device_name FROM olt_pon_ports p JOIN network_devices d ON d.id=p.device_id WHERE p.id=? AND ${deviceScope}`).bind(id,...args).first();
    if(!pon)return legacyOltJson({success:false,error:"PON unavailable in your scope"},404);
    const customers=customerDetails?(await db.prepare(`SELECT pc.*,c.name AS customer_name,c.phone ${joins} WHERE pc.pon_port_id=? AND ${deviceScope} AND ${customerScope} ORDER BY pc.ont_rx_power_dbm ASC`).bind(id,...args,...args).all()).results:[];
    return legacyOltJson({success:true,data:{pon,customers}});
  }
  const {results}=await db.prepare(`SELECT p.id AS pon_id,p.pon_number,p.pon_name,p.total_ont_ports,p.used_ont_ports,p.tx_power_dbm,p.rx_power_dbm,p.status,d.name AS device_name,
    (SELECT COUNT(*) FROM pon_port_customers pc WHERE pc.pon_port_id=p.id AND pc.device_id=p.device_id AND pc.ont_status='online') AS online_count,
    (SELECT COUNT(*) FROM pon_port_customers pc WHERE pc.pon_port_id=p.id AND pc.device_id=p.device_id) AS total_customers
    FROM olt_pon_ports p JOIN network_devices d ON d.id=p.device_id WHERE ${deviceScope} ORDER BY d.name,p.pon_number ASC`).bind(...args).all();
  return legacyOltJson({success:true,data:results});
}
export async function action({request,context}:ActionFunctionArgs){
  const {db,args,customerDetails}=await requireLegacyOltScope(context.cloudflare.env as AuthEnv,request,true);
  if(!customerDetails)return legacyOltJson({success:false,error:"Customer view permission required"},403);
  const input=await legacyOltBody(request);
  if(input.action==="assign"){
    const pid=legacyOltId(input.pon_port_id),did=legacyOltId(input.device_id),cid=legacyOltId(input.customer_id);
    // Never REPLACE a pre-existing mapping. Recheck both scopes in the actual
    // insert and decline duplicates rather than overwrite existing records.
    const result=await db.prepare(`INSERT INTO pon_port_customers (pon_port_id,device_id,customer_id,ont_name,ont_serial,ont_status,ont_rx_power_dbm,vlan_id,ip_address)
      SELECT p.id,d.id,c.id,?,?,?,?,?,? FROM olt_pon_ports p JOIN network_devices d ON d.id=p.device_id JOIN customers c ON c.id=?
      WHERE p.id=? AND d.id=? AND ${deviceScope} AND ${customerScope}
      AND NOT EXISTS(SELECT 1 FROM pon_port_customers existing WHERE existing.pon_port_id=p.id AND existing.customer_id=c.id)`).bind(input.ont_name||null,input.ont_serial||null,input.ont_status||"unknown",legacyOltNumber(input.ont_rx_power_dbm),legacyOltNumber(input.vlan_id),input.ip_address||null,cid,pid,did,...args,...args).run();
    return result.meta.changes===1?legacyOltJson({success:true,message:"Customer assigned"}):legacyOltJson({success:false,error:"Mapping unavailable in your scope or already exists"},409);
  }
  if(input.action==="unassign"){
    const id=legacyOltId(input.mapping_id);
    const result=await db.prepare(`DELETE FROM pon_port_customers WHERE id IN (SELECT pc.id FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id AND p.device_id=pc.device_id JOIN network_devices d ON d.id=p.device_id JOIN customers c ON c.id=pc.customer_id WHERE pc.id=? AND ${deviceScope} AND ${customerScope})`).bind(id,...args,...args).run();
    return result.meta.changes===1?legacyOltJson({success:true,message:"Unassigned"}):legacyOltJson({success:false,error:"Mapping unavailable in your scope"},404);
  }
  return legacyOltJson({success:false,error:"Unknown action"},400);
}
