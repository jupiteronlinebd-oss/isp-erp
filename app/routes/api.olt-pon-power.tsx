import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import type { AuthEnv } from "../lib/auth.server";
import { requireLegacyOltScope, legacyOltJson, legacyOltId, legacyOltBody, legacyOltNumber, OLT_DEVICE_SCOPE_SQL as deviceScope, OLT_CUSTOMER_SCOPE_SQL as customerScope } from "../lib/olt-live-pon.server";

export async function loader({context,request}:LoaderFunctionArgs){
  const {db,args,customerDetails}=await requireLegacyOltScope(context.cloudflare.env as AuthEnv,request);
  const pid=new URL(request.url).searchParams.get("pon_port_id");
  if(pid!==null){
    const id=legacyOltId(pid);
    const current=await db.prepare(`SELECT p.*,d.name AS device_name FROM olt_pon_ports p JOIN network_devices d ON d.id=p.device_id WHERE p.id=? AND ${deviceScope}`).bind(id,...args).first();
    if(!current)return legacyOltJson({success:false,error:"PON unavailable in your scope"},404);
    const {results:logs}=await db.prepare(`SELECT l.* FROM pon_power_logs l JOIN olt_pon_ports p ON p.id=l.pon_port_id AND p.device_id=l.device_id JOIN network_devices d ON d.id=p.device_id WHERE p.id=? AND ${deviceScope} ORDER BY l.checked_at DESC LIMIT 50`).bind(id,...args).all();
    const name=customerDetails?`CASE WHEN ${customerScope} THEN c.name ELSE NULL END`:"NULL";
    const {results:ontPowers}=await db.prepare(`SELECT pc.ont_name,pc.ont_serial,pc.ont_rx_power_dbm,pc.ont_status,${name} AS customer_name FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id AND p.device_id=pc.device_id JOIN network_devices d ON d.id=p.device_id LEFT JOIN customers c ON c.id=pc.customer_id WHERE p.id=? AND ${deviceScope} ORDER BY pc.ont_rx_power_dbm ASC`).bind(...(customerDetails?args:[]),id,...args).all();
    return legacyOltJson({success:true,data:{current,logs,ontPowers}});
  }
  const {results}=await db.prepare(`SELECT p.*,d.name AS device_name FROM olt_pon_ports p JOIN network_devices d ON d.id=p.device_id WHERE ${deviceScope} ORDER BY d.name,p.pon_number ASC`).bind(...args).all();
  return legacyOltJson({success:true,data:results});
}
export async function action({request,context}:ActionFunctionArgs){
  const {db,args}=await requireLegacyOltScope(context.cloudflare.env as AuthEnv,request,true);
  const input=await legacyOltBody(request),pid=legacyOltId(input.pon_port_id),did=legacyOltId(input.device_id);
  const tx=legacyOltNumber(input.tx_power_dbm),rx=legacyOltNumber(input.rx_power_dbm);
  const counts=[input.online_ont_count,input.offline_ont_count,input.total_ont_count].map(v=>legacyOltNumber(v)??0);
  if(counts.some(v=>!Number.isSafeInteger(v)||v<0))return legacyOltJson({success:false,error:"Invalid count"},400);
  // Both writes recheck the exact PON/device relationship and scope inside
  // the existing D1 atomic batch; no unauthorized log or partial update.
  const match=`p.id=? AND p.device_id=? AND ${deviceScope}`;
  const [logged,updated]=await db.batch([
    db.prepare(`INSERT INTO pon_power_logs (pon_port_id,device_id,tx_power_dbm,rx_power_dbm,avg_ont_rx_power,min_ont_rx_power,max_ont_rx_power,online_ont_count,offline_ont_count,total_ont_count) SELECT p.id,d.id,?,?,?,?,?,?,?,? FROM olt_pon_ports p JOIN network_devices d ON d.id=p.device_id WHERE ${match}`).bind(tx,rx,legacyOltNumber(input.avg_ont_rx_power),legacyOltNumber(input.min_ont_rx_power),legacyOltNumber(input.max_ont_rx_power),...counts,pid,did,...args),
    db.prepare(`UPDATE olt_pon_ports SET tx_power_dbm=?,rx_power_dbm=?,updated_at=datetime('now') WHERE id IN (SELECT p.id FROM olt_pon_ports p JOIN network_devices d ON d.id=p.device_id WHERE ${match})`).bind(tx,rx,pid,did,...args)
  ]);
  if(logged.meta.changes!==1||updated.meta.changes!==1)return legacyOltJson({success:false,error:"PON unavailable in your scope"},404);
  return legacyOltJson({success:true,message:"Power reading logged"});
}
