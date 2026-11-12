import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

// Records desired state only. Router confirmation must come from an authenticated
// router integration, never from the browser or this endpoint.
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session) return Response.json({success:false,error:"Authentication required"},{status:401});
  if (!hasPermission(session,"customers.update")) return Response.json({success:false,error:"Permission denied"},{status:403});
  const id = Number(new URL(request.url).searchParams.get("customer_id"));
  if (!Number.isSafeInteger(id)||id<=0) return Response.json({success:false,error:"Invalid customer"},{status:400});
  const row = await env.DB.prepare("SELECT desired_enabled,revision,sync_state,last_error,applied_at FROM mikrotik_secret_intents WHERE customer_id=?").bind(id).first();
  return Response.json({success:true,intent:row||null},{headers:{"Cache-Control":"no-store"}});
}
export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  if (!isSameOrigin(request)) return Response.json({success:false,error:"Invalid origin"},{status:403});
  if (!(request.headers.get("content-type")||"").toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON required"},{status:415});
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session) return Response.json({success:false,error:"Authentication required"},{status:401});
  if (!hasPermission(session,"customers.update")) return Response.json({success:false,error:"Permission denied"},{status:403});
  let body:unknown;
  try { body=await request.json(); } catch { return Response.json({success:false,error:"Invalid JSON"},{status:400}); }
  if (!body||typeof body!=="object"||Array.isArray(body)) return Response.json({success:false,error:"Invalid payload"},{status:400});
  const input=body as Record<string,unknown>;
  const id=Number(input.customer_id);
  if (!Number.isSafeInteger(id)||id<=0||typeof input.enabled!=="boolean") return Response.json({success:false,error:"Invalid customer or state"},{status:400});
  const customer=await env.DB.prepare("SELECT id,username FROM customers WHERE id=? AND archived_at IS NULL").bind(id).first<{id:number;username:string|null}>();
  if (!customer) return Response.json({success:false,error:"Customer not found"},{status:404});
  if (!customer.username?.trim()) return Response.json({success:false,error:"Customer has no PPPoE username"},{status:409});
  const enabled=input.enabled?1:0;
  // Upsert atomically advances revision; latest desired state wins.
  const result=await env.DB.prepare(`INSERT INTO mikrotik_secret_intents(customer_id,desired_enabled,revision,sync_state,requested_by)
    VALUES(?,?,1,'pending',?)
    ON CONFLICT(customer_id) DO UPDATE SET desired_enabled=excluded.desired_enabled,
      revision=mikrotik_secret_intents.revision+1,sync_state='pending',last_error=NULL,
      requested_by=excluded.requested_by,requested_at=datetime('now'),updated_at=datetime('now'),applied_at=NULL
    RETURNING revision`).bind(id,enabled,session.staffId).first<{revision:number}>();
  await env.DB.prepare("INSERT INTO mikrotik_secret_intent_audit(customer_id,desired_enabled,revision,staff_id,event) VALUES(?,?,?,?,?)").bind(id,enabled,result?.revision||1,session.staffId,"requested").run();
  return Response.json({success:true,desired_enabled:enabled,revision:result?.revision,sync_state:"pending",message:"Saved in ERP; awaiting router confirmation"},{headers:{"Cache-Control":"no-store"}});
}
