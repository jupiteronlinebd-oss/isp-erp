import {getStaffSession,hasPermission,type StaffSession,type AuthEnv} from "./auth.server";
export type StaffDocumentEnv=AuthEnv&{CUSTOMER_DOCUMENTS?:R2Bucket};
export type StaffDocRow={
 id:number;staff_id:number;document_type:string;title:string;notes:string|null;
 original_filename:string;content_type:string;byte_size:number;sha256:string;r2_key:string;
 expires_on:string|null;uploaded_by:number;created_at:string
};
export const isAdmin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
export const may=(s:StaffSession,p:string)=>isAdmin(s)||hasPermission(s,p);
export const asStaffId=(value:unknown):number|null=>{
 const x=Number(value);return Number.isSafeInteger(x)&&x>0?x:null;
};
export async function scopeDocumentStaff(env:StaffDocumentEnv,viewer:StaffSession,targetStaffId:number){
 const row=await env.DB.prepare("SELECT id,name,role,is_active FROM staff WHERE id=? LIMIT 1").bind(targetStaffId)
  .first<{id:number;name:string;role:string;is_active:number}>();
 if(!row)return null;
 if(isAdmin(viewer))return row;
 if(viewer.staffId===targetStaffId)return row;
 if(row.role==="admin"||row.role==="super_admin")return null;
 const valid=await env.DB.prepare("SELECT 1 AS allowed FROM staff_branch_scopes viewer JOIN staff_branch_scopes member ON viewer.branch_id=member.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE viewer.staff_id=? AND member.staff_id=? LIMIT 1")
  .bind(viewer.staffId,targetStaffId).first();
 return valid?row:null;
}
export function permittedStaffDocumentAction(s:StaffSession,staffId:number,action:"view"|"download"|"upload"){
 if(action==="upload")return may(s,"hrm.staff.documents.upload");
 if(may(s,"hrm.staff.documents."+action))return true;
 if(staffId!==s.staffId)return false;
 return may(s,action==="view"?"hrm.staff.documents.self.view":"hrm.staff.documents.self.download");
}
export function permittedIdentityDocument(s:StaffSession,staffId:number){
 if(isAdmin(s))return true;
 if(staffId===s.staffId)return may(s,"hrm.staff.documents.identity.self.view");
 return may(s,"hrm.staff.documents.identity.view");
}
