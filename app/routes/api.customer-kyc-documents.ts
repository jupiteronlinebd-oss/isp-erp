import type {ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";

// Authenticated, permission-scoped reversible KYC soft-delete only.
// Physical R2 deletion is deliberately unsupported by this endpoint.
export async function action({context,request}:ActionFunctionArgs){
  if(request.method!=="POST")return Response.json({error:"Method not allowed"},{status:405});
  if(!isSameOrigin(request))return Response.json({error:"Invalid request origin"},{status:403});
  const env=context.cloudflare.env as AuthEnv;
  const actor=await getStaffSession(env,request);
  if(!actor)return Response.json({error:"Authentication required"},{status:401});
  if(!(actor.role==="admin"||actor.role==="super_admin"||hasPermission(actor,"customers.kyc.delete")))
    return Response.json({error:"KYC document archive permission required"},{status:403});
  const form=await request.formData();
  const intent=String(form.get("intent")||"");
  if(!["archive-kyc-document","restore-kyc-document"].includes(intent))
    return Response.json({error:"Unsupported operation"},{status:400});
  const documentId=Number(form.get("kyc_document_id"));
  const customerId=Number(form.get("customer_id"));
  if(!Number.isSafeInteger(documentId)||documentId<=0||!Number.isSafeInteger(customerId)||customerId<=0)
    return Response.json({error:"Invalid customer or KYC document"},{status:400});
  const record=await env.DB.prepare(
    "SELECT id,is_archived FROM customer_kyc_documents WHERE id=? AND customer_id=?"
  ).bind(documentId,customerId).first<{id:number;is_archived:number}>();
  if(!record)return Response.json({error:"KYC document not found for this customer"},{status:404});
  const archive=intent==="archive-kyc-document",nextArchive=archive?1:0;
  if(record.is_archived===nextArchive)return Response.json({error:archive?"Already archived":"Already active"},{status:409});
  // Keep audit and visibility flag changes together; R2 bytes and D1 history remain untouched.
  const [write]=await env.DB.batch([
    env.DB.prepare("UPDATE customer_kyc_documents SET is_archived=? WHERE id=? AND customer_id=? AND is_archived=?")
      .bind(nextArchive,documentId,customerId,record.is_archived),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
      .bind(actor.staffId,archive?"customer.kyc.document.archived":"customer.kyc.document.restored",
        "customers","customer",String(customerId),
        JSON.stringify({document_id:documentId,soft_delete:archive,object_retained:true})),
    env.DB.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) VALUES(?,?,?)")
      .bind(customerId,archive?"kyc_document_archived":"kyc_document_restored",
        JSON.stringify({document_id:documentId,actor_staff_id:actor.staffId,stored_object_retained:true}))
  ]);
  if(!write.meta?.changes)return Response.json({error:"KYC document changed concurrently; please reload"},{status:409});
  return Response.json({success:true,kyc_document_id:documentId,archived:archive,photo_retained:true});
}
