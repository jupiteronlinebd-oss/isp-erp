import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";

// Read-only, permissioned access to append-only private R2 KYC photographs.
export async function loader({context,params,request}:LoaderFunctionArgs){
  const documentId=Number(params.documentId);
  if(!Number.isSafeInteger(documentId)||documentId<=0)
    throw new Response("Document not found",{status:404});
  const env=context.cloudflare.env as Env & AuthEnv & {CUSTOMER_DOCUMENTS?:R2Bucket};
  const actor=await getStaffSession(env,request);
  if(!actor)throw new Response("Authentication required",{status:401});
  const canDelete=actor.role==="admin"||actor.role==="super_admin"||hasPermission(actor,"customers.kyc.delete");
  const canView=canDelete||hasPermission(actor,"customers.nid.view");
  if(!canView)throw new Response("KYC view permission required",{status:403});
  const doc=await env.DB.prepare(
    "SELECT id,customer_id,object_key,document_type,is_archived FROM customer_kyc_documents WHERE id=?"
  ).bind(documentId).first<{id:number;customer_id:number;object_key:string;document_type:string;is_archived:number}>();
  if(!doc||!doc.object_key.startsWith("customers/kyc/"))
    throw new Response("Document not found",{status:404});
  // Archived records remain recoverable only to privileged KYC archive managers.
  if(doc.is_archived&&!canDelete)throw new Response("Document is archived",{status:403});
  if(!env.CUSTOMER_DOCUMENTS)throw new Response("Private document storage unavailable",{status:503});
  const object=await env.CUSTOMER_DOCUMENTS.get(doc.object_key);
  if(!object)throw new Response("Document was not found in private storage",{status:404});
  await env.DB.prepare(
    "INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)"
  ).bind(actor.staffId,"customer.kyc.document.view","customers","customer",String(doc.customer_id),
    JSON.stringify({document_id:doc.id,document_type:doc.document_type,archived:Boolean(doc.is_archived)})).run();
  return new Response(object.body,{
    headers:{
      "Content-Type":"image/webp",
      "Content-Disposition":"inline; filename=\"customer-kyc-"+doc.id+".webp\"",
      "Cache-Control":"private, no-store",
      "X-Content-Type-Options":"nosniff",
      "Referrer-Policy":"no-referrer"
    }
  });
}
