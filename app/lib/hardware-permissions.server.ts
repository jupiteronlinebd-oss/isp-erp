import {hardwareAllowed,type HardwareAccess,type HardwareRight} from "./hardware-permissions";
export async function hardwareAccess(db:D1Database,actor:{staffId:number;role:string}):Promise<HardwareAccess>{
 const grants=await db.prepare(`SELECT sc.branch_id,sc.pop_id,p.grants_json FROM enterprise_staff_scopes sc
 LEFT JOIN scope_hardware_permissions p ON p.scope=CASE WHEN sc.pop_id IS NULL THEN 'branch:'||sc.branch_id ELSE 'pop:'||sc.pop_id END
 WHERE sc.staff_id=?`).bind(actor.staffId).all<{branch_id:number|null;pop_id:number|null;grants_json:string|null}>();
 return {head:grants.results.length===0&&["admin","super_admin"].includes(actor.role),grants:grants.results};
}
export async function hardwareDeviceAllowed(db:D1Database,access:HardwareAccess,id:number,right:HardwareRight){
 const d=await db.prepare("SELECT branch_id,pop_id,lower(coalesce(device_type,type)) kind FROM network_devices WHERE id=? AND coalesce(status,'')<>'archived'").bind(id).first<{branch_id:number|null;pop_id:number|null;kind:string}>();
 return !!d&&right.split(".")[0]===(d.kind==="router"?"mikrotik":d.kind)&&hardwareAllowed(access,right,d.branch_id,d.pop_id);
}
