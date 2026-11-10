import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { calculateDiscountPaisa } from "../lib/billing-discount";

/** Creates a pending customer discount; it cannot affect invoices until approved. */
export async function action({context,request}:ActionFunctionArgs) {
  if (request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  if (!isSameOrigin(request)) return Response.json({success:false,error:"Same-origin request required"},{status:403});
  const env=context.cloudflare.env as Env & AuthEnv;
  const staff=await getStaffSession(env,request);
  if (!staff) return Response.json({success:false,error:"Authentication required"},{status:401});
  if (!hasPermission(staff,"invoices.create")) return Response.json({success:false,error:"Invoice permission required"},{status:403});
  if (!(request.headers.get("content-type")||"").includes("application/json")) return Response.json({success:false,error:"JSON required"},{status:415});
  let data:unknown;
  try {data=await request.json();}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400});}
  if (!data||typeof data!=="object"||Array.isArray(data)) return Response.json({success:false,error:"Invalid request"},{status:400});
  const b=data as Record<string,unknown>;
  if (typeof b.customer_id!=="number"||!Number.isSafeInteger(b.customer_id)||b.customer_id<=0||
      (b.discount_type!=="fixed"&&b.discount_type!=="percent")||
      typeof b.value!=="number"||!Number.isFinite(b.value)||
      typeof b.starts_on!=="string"||
      (b.ends_on!=null&&typeof b.ends_on!=="string")||
      typeof b.reason!=="string"||b.reason.trim().length<3||b.reason.trim().length>500)
    return Response.json({success:false,error:"Invalid discount fields"},{status:400});
  const fixed=b.discount_type==="fixed";
  const paisa=fixed?Math.round(b.value*100):null;
  if (fixed&&(Math.abs(b.value*100-paisa!)>0.000001||paisa!<=0)) return Response.json({success:false,error:"Invalid fixed amount"},{status:400});
  if (!fixed&&(b.value<=0||b.value>100)) return Response.json({success:false,error:"Invalid percent"},{status:400});
  try {
    calculateDiscountPaisa(100000,{type:b.discount_type,value:fixed?paisa!:b.value,startsOn:b.starts_on,endsOn:b.ends_on as string|undefined},b.starts_on);
  }catch{return Response.json({success:false,error:"Invalid discount dates or value"},{status:400});}
  const customer=await env.DB.prepare("SELECT id FROM customers WHERE id=? AND archived_at IS NULL").bind(b.customer_id).first();
  if (!customer) return Response.json({success:false,error:"Customer not found"},{status:404});
  try {
    const inserted=await env.DB.prepare(`INSERT INTO customer_billing_discounts
      (customer_id,discount_type,discount_value_paisa,discount_percent,starts_on,ends_on,reason,status,created_by)
      VALUES (?,?,?,?,?,?,?,'pending',?)`)
      .bind(b.customer_id,b.discount_type,paisa,fixed?null:b.value,b.starts_on,b.ends_on??null,b.reason.trim(),staff.staffId).run();
    return Response.json({success:true,id:inserted.meta.last_row_id,status:"pending"},{status:201,headers:{"Cache-Control":"no-store"}});
  }catch(error){console.error("Discount request failed",error);return Response.json({success:false,error:"Unable to create discount request"},{status:500});}
}
