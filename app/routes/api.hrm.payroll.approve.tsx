import type { ActionFunctionArgs } from "react-router";
import { getStaffSession,hasPermission,isSameOrigin,type AuthEnv } from "../lib/auth.server";
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return Response.json({success:false,error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(session.role!=="admin"&&session.role!=="super_admin"&&!hasPermission(session,"hrm.payroll.approve"))return Response.json({success:false,error:"Payroll approval permission required"},{status:403});
 let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON"},{status:400});}
 const id=Number(body?.payroll_id);if(!Number.isSafeInteger(id)||id<=0)return Response.json({success:false,error:"Valid payroll ID required"},{status:400});
 const row=await env.DB.prepare("SELECT p.id,p.status,p.generated_by FROM payroll p WHERE p.id=? AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE member.staff_id=p.staff_id AND viewer.staff_id=?)) LIMIT 1").bind(id,session.role==="admin"||session.role==="super_admin"?1:0,session.staffId).first<any>();
 if(!row)return Response.json({success:false,error:"Payroll draft not found"},{status:404});
 if(row.status!=="pending")return Response.json({success:false,error:"Only pending payroll drafts can be approved."},{status:409});
 if(Number(row.generated_by)===session.staffId)return Response.json({success:false,error:"The person who generated payroll cannot approve the same payroll."},{status:403});
 const result=await env.DB.prepare("UPDATE payroll SET status='approved',approved_by=?,approved_at=datetime('now') WHERE id=? AND status='pending'").bind(session.staffId,id).run();
 if(!Number(result.meta?.changes||0))return Response.json({success:false,error:"Payroll status changed. Refresh and try again."},{status:409});
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,?,?,?,?,?,?)").bind(session.staffId,"payroll_approved","hrm","payroll",String(id),JSON.stringify({status:"pending"}),JSON.stringify({status:"approved"})).run();
 return Response.json({success:true,message:"Payroll approved. Payment remains a separate step."});
}
