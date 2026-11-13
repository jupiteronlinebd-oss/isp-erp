import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession} from "../lib/auth.server";
import {asStaffId,scopeDocumentStaff,permittedIdentityDocument,permittedStaffDocumentAction,type StaffDocumentEnv,type StaffDocRow} from "../lib/hrm-staff-document-access.server";
import {isIdentityDoc} from "../lib/hrm-staff-document-utils";
const json=(error:string,status:number)=>Response.json({success:false,error},{status,headers:{"Cache-Control":"private, no-store"}});
export async function loader({request,context,params}:LoaderFunctionArgs){
 const env=context.cloudflare.env as StaffDocumentEnv,actor=await getStaffSession(env,request);
 if(!actor)return json("Login required",401);
 const id=asStaffId(params.documentId);if(!id)return json("Document not found",404);
 const record=await env.DB.prepare("SELECT id,staff_id,document_type,title,notes,original_filename,content_type,byte_size,sha256,r2_key,expires_on,uploaded_by,created_at FROM hrm_staff_documents WHERE id=? AND archived_at IS NULL AND purge_state='active'")
 .bind(id).first<StaffDocRow>();
 if(!record||!record.r2_key.startsWith("hrm/staff-private/"))return json("Document not found",404);
 const mode=new URL(request.url).searchParams.get("mode")==="download"?"download":"view";
 if(!permittedStaffDocumentAction(actor,record.staff_id,mode))return json("Document access not granted",403);
 if(isIdentityDoc(record.document_type)&&!permittedIdentityDocument(actor,record.staff_id))return json("Special identity document permission required",403);
 if(!await scopeDocumentStaff(env,actor,record.staff_id))return json("Staff document outside authorized Branch/POP scope",403);
 if(!env.CUSTOMER_DOCUMENTS)return json("Private document storage unavailable",503);
 const file=await env.CUSTOMER_DOCUMENTS.get(record.r2_key);
 if(!file)return json("Document not available",404);
 const safeName=record.original_filename.replace(/[^A-Za-z0-9_.-]+/g,"_").slice(0,100)||"employee-document";
 const mime=["image/jpeg","image/png","image/webp","application/pdf","application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(record.content_type)?record.content_type:"application/octet-stream";
 const disposition=mode==="download"||mime.includes("wordprocessingml")?"attachment":"inline";
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?, 'hrm','staff_document',?,?)")
 .bind(actor.staffId,mode==="download"?"hrm.staff.document.download":"hrm.staff.document.view",String(id),JSON.stringify({owner_staff_id:record.staff_id,type:record.document_type})).run();
 const h=new Headers({"Content-Type":mime,"Content-Disposition":disposition+'; filename="'+safeName+'"',
 "Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff",
 "Content-Security-Policy":"default-src 'none'; sandbox","Referrer-Policy":"no-referrer"});
 return new Response(file.body,{headers:h});
}
