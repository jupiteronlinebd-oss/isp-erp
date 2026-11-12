import {hasPermission,type StaffSession} from "./auth.server";
export const hrAdmin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
export const hrCan=(s:StaffSession,key:string)=>hrAdmin(s)||hasPermission(s,key);
export async function staffWithinHrScope(db:D1Database,actor:StaffSession,staffId:number):Promise<boolean>{
 if(!Number.isSafeInteger(staffId)||staffId<=0)return false;
 if(hrAdmin(actor))return Boolean(await db.prepare("SELECT 1 FROM staff WHERE id=?").bind(staffId).first());
 const match=await db.prepare(`SELECT 1 FROM staff s
 WHERE s.id=? AND s.role NOT IN ('admin','super_admin') AND EXISTS(
 SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer
 ON viewer.branch_id=member.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
 WHERE member.staff_id=s.id AND viewer.staff_id=?
 ) LIMIT 1`).bind(staffId,actor.staffId).first();
 return Boolean(match);
}
export async function canAssignHrScope(db:D1Database,actor:StaffSession,branchId:number,popId:number|null):Promise<boolean>{
 if(!Number.isSafeInteger(branchId)||branchId<=0||popId!==null&&(!Number.isSafeInteger(popId)||popId<=0))return false;
 const location=await db.prepare(`SELECT b.id,p.id AS pop_id FROM branches b
 LEFT JOIN pops p ON p.id=? AND p.branch_id=b.id AND p.status='active'
 WHERE b.id=? AND b.status='active'`).bind(popId,branchId).first<{id:number;pop_id:number|null}>();
 if(!location||(popId!==null&&location.pop_id!==popId))return false;
 if(hrAdmin(actor))return true;
 const scope=await db.prepare(`SELECT 1 FROM staff_branch_scopes sc
 WHERE sc.staff_id=? AND sc.branch_id=? AND
 (sc.pop_id IS NULL OR (? IS NOT NULL AND sc.pop_id=?)) AND
 (? IS NOT NULL OR sc.pop_id IS NULL) LIMIT 1`)
 .bind(actor.staffId,branchId,popId,popId,popId).first();
 return Boolean(scope);
}
export async function authorizedHrLocations(db:D1Database,actor:StaffSession){
 const branches=await db.prepare(`SELECT b.id,b.name,b.branch_code FROM branches b WHERE b.status='active'
 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=b.id))
 ORDER BY b.name`).bind(hrAdmin(actor)?1:0,actor.staffId).all<{id:number;name:string;branch_code:string}>();
 const pops=await db.prepare(`SELECT p.id,p.name,p.pop_code,p.branch_id FROM pops p
 JOIN branches b ON b.id=p.branch_id WHERE p.status='active' AND b.status='active'
 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id)))
 ORDER BY b.name,p.name`).bind(hrAdmin(actor)?1:0,actor.staffId).all<{id:number;name:string;pop_code:string;branch_id:number}>();
 return {branches:branches.results||[],pops:pops.results||[]};
}
