import type { LoaderFunctionArgs } from "react-router";
import { getTickets } from "../lib/db";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({success:false,message:"Authentication required"},{status:401});
  if (!hasPermission(session, "customers.view")) return Response.json({success:false,message:"Customer view permission required"},{status:403});
  const raw = new URL(request.url).searchParams.get("customer_id");
  const customerId = raw === null ? undefined : Number(raw);
  if (raw !== null && (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(customerId) || customerId! <= 0)) {
    return Response.json({success:false,message:"Valid customer is required"},{status:400});
  }
  return Response.json({success:true,data:await getTickets(env.DB,session,customerId)}, {headers:{"Cache-Control":"no-store"}});
}
