import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

/** Approve/reject a pending discount; deliberately denies roles without an explicit approval grant. */
export async function action({context,request}:ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  if (!isSameOrigin(request)) return Response.json({success:false,error:"Same-origin request required"},{status:403});
  const env=context.cloudflare.env as Env & AuthEnv;
  const staff=await getStaffSession(env,request);
  if (!staff) return Response.json({success:false,error:"Authentication required"},{status:401});
  if (!hasPermission(staff,"invoices.discount.approve")) return Response.json({success:false,error:"Discount approval permission required"},{status:403});
  if (!(request.headers.get("content-type")||"").toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON required"},{status:415});
  let input:unknown;
  try {input=await request.json();}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400});}
  if (!input||typeof input!=="object"||Array.isArray(input)) return Response.json({success:false,error:"Invalid body"},{status:400});
  const body=input as Record<string,unknown>;
  const id=body.discount_id;
  const decision=body.decision;
  if (typeof id!=="number"||!Number.isSafeInteger(id)||id<=0||(decision!=="approved"&&decision!=="rejected")) return Response.json({success:false,error:"Invalid discount or decision"},{status:400});
  const actor=staff.staffId;
  // SQLite RETURNING provides an auditable decision only if pending -> final transition succeeded.
  // A failed statement prevents the batch audit insert; never approve a discount twice.
  try {
    const results=await env.DB.batch([
      env.DB.prepare(`UPDATE customer_billing_discounts SET status=?,approved_by=CASE WHEN ?='approved' THEN ? ELSE NULL END,
        approved_at=CASE WHEN ?='approved' THEN datetime('now') ELSE NULL END,updated_at=datetime('now')
        WHERE id=? AND status='pending' AND created_by<>?`).bind(decision,decision,actor,decision,id,actor),
      env.DB.prepare(`INSERT INTO billing_discount_audit_logs(discount_id,actor_staff_id,action,details_json)
        SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM customer_billing_discounts WHERE id=? AND status=?)`)
        .bind(id,actor,decision,JSON.stringify({decision}),id,decision)
    ]);
    if (Number(results[0]?.meta?.changes||0)!==1) return Response.json({success:false,error:"Pending discount not found or self-approval prohibited"},{status:409});
    return Response.json({success:true,status:decision},{headers:{"Cache-Control":"no-store"}});
  }catch(error){console.error("Discount approval failed",error);return Response.json({success:false,error:"Discount approval unavailable"},{status:500});}
}
