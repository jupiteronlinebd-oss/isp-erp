import {retailPriceJoins,retailPriceSql} from "./customer-package-price.server";
import type {PackageBinding} from "./package-network";
import type { StaffSession } from "./auth.server";

export async function customerConnectors(db:D1Database,actor:StaffSession) {
  const admin=["admin","super_admin"].includes(actor.role);
  const scope=admin?"1=1":`(s.id=? OR (s.role NOT IN ('admin','super_admin') AND EXISTS (
    SELECT 1 FROM enterprise_staff_scopes member JOIN enterprise_staff_scopes viewer ON viewer.branch_id IS member.branch_id
    AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?)))`;
  const rows=await db.prepare(`SELECT DISTINCT trim(s.name) AS name FROM staff s WHERE s.is_active=1 AND trim(s.name)<>'' AND ${scope} ORDER BY name COLLATE NOCASE`)
    .bind(...(admin?[]:[actor.staffId,actor.staffId])).all<{name:string}>();
  return rows.results.map(row=>row.name);
}
export async function customerPackages(db:D1Database,actor:StaffSession) {
  const admin=["admin","super_admin"].includes(actor.role)&&!await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
  const scope=admin?"1=1":`EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))`;
  const read=(modeColumn:string)=>db.prepare(`SELECT p.id,p.name,p.speed_mbps,${retailPriceSql} AS price,p.mikrotik_router_id AS router_id,${modeColumn},p.network_protocol,p.pppoe_server,p.ip_pool,p.mikrotik_profile_name AS profile_name,r.name AS server_name FROM packages p
    LEFT JOIN erp_mikrotik_routers r ON r.id=p.mikrotik_router_id AND r.is_active=1 ${retailPriceJoins} WHERE p.is_active=1 AND ${scope} ORDER BY p.price,p.name`)
    .bind(...(admin?[]:[actor.staffId])).all<PackageBinding & {name:string;speed_mbps:number;price:number}>();
  try{return await read("p.client_form_mode");}
  catch(error){
    if(!/no such column: p\.client_form_mode\b/i.test(String(error)))throw error;
    return read("NULL AS client_form_mode");
  }
}
