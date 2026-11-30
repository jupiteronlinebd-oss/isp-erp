import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import type { AuthEnv } from "../lib/auth.server";
import { requireLegacyOltScope, legacyOltJson, legacyOltId, legacyOltBody, legacyOltNumber, OLT_DEVICE_SCOPE_SQL as deviceScope } from "../lib/olt-live-pon.server";

export async function loader({context,request}:LoaderFunctionArgs){
  const {db,args}=await requireLegacyOltScope(context.cloudflare.env as AuthEnv,request);
  const did=new URL(request.url).searchParams.get("device_id");
  const {results}=await db.prepare(`SELECT p.*,d.name AS device_name,d.ip_address,
    (SELECT COUNT(*) FROM pon_port_customers pc WHERE pc.pon_port_id=p.id AND pc.device_id=p.device_id AND pc.ont_status='online') AS online_onts,
    (SELECT COUNT(*) FROM pon_port_customers pc WHERE pc.pon_port_id=p.id AND pc.device_id=p.device_id) AS total_onts
    FROM olt_pon_ports p JOIN network_devices d ON d.id=p.device_id WHERE ${deviceScope}${did!==null?" AND p.device_id=?":""} ORDER BY d.name,p.pon_number ASC`).bind(...args,...(did!==null?[legacyOltId(did)]:[])).all();
  return legacyOltJson({success:true,data:results});
}
export async function action({request,context}:ActionFunctionArgs){
  const {db,args}=await requireLegacyOltScope(context.cloudflare.env as AuthEnv,request,true);
  const input=await legacyOltBody(request);
  if(input.action==="update_power"){
    const id=legacyOltId(input.pon_port_id),did=input.device_id==null?null:legacyOltId(input.device_id);
    const result=await db.prepare(`UPDATE olt_pon_ports SET tx_power_dbm=?,rx_power_dbm=?,updated_at=datetime('now') WHERE id IN (SELECT p.id FROM olt_pon_ports p JOIN network_devices d ON d.id=p.device_id WHERE p.id=? AND (? IS NULL OR p.device_id=?) AND ${deviceScope})`).bind(legacyOltNumber(input.tx_power_dbm),legacyOltNumber(input.rx_power_dbm),id,did,did,...args).run();
    return result.meta.changes===1?legacyOltJson(result):legacyOltJson({success:false,error:"PON unavailable in your scope"},404);
  }
  if(input.action!=null&&input.action!=="create"&&input.action!=="add")return legacyOltJson({success:false,error:"Unknown action"},400);
  const did=legacyOltId(input.device_id),number=legacyOltNumber(input.pon_number),capacity=legacyOltNumber(input.total_ont_ports)??64;
  if(number===null||!Number.isSafeInteger(number)||number<0||!Number.isSafeInteger(capacity)||capacity<1)return legacyOltJson({success:false,error:"Invalid PON number or capacity"},400);
  const result=await db.prepare(`INSERT INTO olt_pon_ports (device_id,pon_number,pon_name,board_type,total_ont_ports,available_ont_ports,status) SELECT d.id,?,?,?,?,?,? FROM network_devices d WHERE d.id=? AND ${deviceScope}`).bind(number,input.pon_name||"PON-"+number,input.board_type||"GPON",capacity,capacity,input.status||"active",did,...args).run();
  return result.meta.changes===1?legacyOltJson(result):legacyOltJson({success:false,error:"OLT unavailable in your scope"},404);
}
