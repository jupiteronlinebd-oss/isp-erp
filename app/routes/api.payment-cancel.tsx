import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { canCancelReceipt, cancelReceipt } from "../lib/receive-cancel.server";

export async function action({ context, request }: ActionFunctionArgs) {
  const headers = { "Cache-Control": "private, no-store" };
  const fail = (status:number, error:string) => Response.json({success:false,error}, {status,headers});
  if (request.method !== "POST") return fail(405,"Method not allowed");
  if (!isSameOrigin(request)) return fail(403,"Same-origin request required");
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return fail(415,"JSON required");
  const env = context.cloudflare.env as AuthEnv, started = Date.now();
  const actor = await getStaffSession(env, request);
  if (!actor || !canCancelReceipt(actor)) return fail(403,"Receipt cancellation permission required");
  const body = await request.json().catch(() => null) as Record<string,unknown> | null;
  const id = (value:unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  if (!body || !id(body.payment_id) || !id(body.invoice_id) || !id(body.customer_id) || body.confirm !== true ||
      typeof body.expected_snapshot !== "string" || !/^[a-f0-9]{64}$/.test(body.expected_snapshot) ||
      typeof body.reason !== "string" || !body.reason.trim() || body.reason.length > 500)
    return fail(400,"Select a receipt, give a reason and confirm the cancellation.");
  try {
    const success = await cancelReceipt(env, actor, started, {
      customer_id:body.customer_id, invoice_id:body.invoice_id, payment_id:body.payment_id,
      expected_snapshot:body.expected_snapshot, reason:body.reason.trim()
    });
    if (!success) return fail(409,"Receipt changed or unavailable for cancellation. Refresh and review the payment.");
    return Response.json({success:true, payment_id:body.payment_id}, {headers});
  } catch {
    return fail(503,"Cancellation could not be confirmed. Review payment history and the cash ledger before retrying.");
  }
}
