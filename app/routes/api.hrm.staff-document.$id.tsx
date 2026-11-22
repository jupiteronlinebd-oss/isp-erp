import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession} from "../lib/auth.server";
import {asStaffId,scopeDocumentStaff,permittedIdentityDocument,permittedStaffDocumentAction,type StaffDocumentEnv,type StaffDocRow} from "../lib/hrm-staff-document-access.server";
import {cleanDocFileName,isIdentityDoc} from "../lib/hrm-staff-document-utils";
const error=(message:string,status:number)=>Response.json({success:false,error:message},{status,headers:{"Cache-Control":"private, no-store"}});
export async function loader({request,context,params}:LoaderFunctionArgs){
 const env=context.cloudflare.env as StaffDocumentEnv,s=await getStaffSession(env,request);
 if(!s)return error("Authentication required",401);
 const id=asStaffId(params.id);
 if(!id)return error("Document not found",404);
 const doc=await env.DB.prepare("SELECT id,staff_id,document_type,title,notes,original_filename,content_type,byte_size,sha256,r2_key,expires_on,uploaded_by,created_at FROM hrm_staff_documents WHERE id=? LIMIT 1").bind(id).first<StaffDocRow>();
 if(!doc)return error("Private staff document not found",404);
 const query=new URL(request.url).searchParams;
 const download=query.get("download")==="1";
 if(query.get("selfPhoto")==="1" && (download || doc.staff_id!==s.staffId || doc.document_type!=="photo" || !["image/jpeg","image/png","image/webp"].includes(doc.content_type)))
  return error("Profile photo not found",404);
 const capability=download?"download":"view";
 if(!permittedStaffDocumentAction(s,doc.staff_id,capability))return error("Employee document permission required",403);
 if(isIdentityDoc(doc.document_type)&&!permittedIdentityDocument(s,doc.staff_id))
  return error("Identity document requires a separate authorization",403);
 const target=await scopeDocumentStaff(env,s,doc.staff_id);
 if(!target)return error("Employee outside authorized Branch/POP scope",404);
 if(!doc.r2_key.startsWith("hrm/staff-private/"+doc.staff_id+"/")||!env.CUSTOMER_DOCUMENTS)
  return error("Private document storage unavailable",503);
 const object=await env.CUSTOMER_DOCUMENTS.get(doc.r2_key);
 if(!object)return error("Private HR document unavailable",404);
 try{
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(? ,?,'hrm','staff_document',?,?)")
   .bind(s.staffId,download?"hrm.staff.document.download":"hrm.staff.document.view",String(doc.id),JSON.stringify({staff_id:doc.staff_id,document_type:doc.document_type})).run();
 }catch{return error("Document audit record could not be saved",503);}
 const name=cleanDocFileName(doc.original_filename).replace(/"/g,"");
 const inline=!download&&["image/jpeg","image/png","image/webp","application/pdf"].includes(doc.content_type);
 const disposition=(inline?"inline":"attachment")+'; filename="'+name+'"';
 const headers=new Headers({
  "Content-Type":doc.content_type,
  "Content-Disposition":disposition,
  "Cache-Control":"private, no-store, max-age=0",
  "Pragma":"no-cache",
  "X-Content-Type-Options":"nosniff",
  "Content-Security-Policy":"sandbox; default-src 'none'",
  "Referrer-Policy":"no-referrer",
  "X-Frame-Options":"DENY"
 });
 return new Response(object.body,{status:200,headers});
}
