import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { loader as loadMonitoring } from "./network-online-clients";

const headers = { "Cache-Control": "no-store" };
/** Native read-only projection of the existing scoped monitoring loader. */
export async function loader(args: LoaderFunctionArgs) {
  try {
    const env = args.context.cloudflare.env as AuthEnv;
    const user = await getStaffSession(env,args.request);
    if (!user) return Response.json({success:false,error:"Staff sign-in required."},{status:401,headers});
    const data = await loadMonitoring(args);
    const payment = new Map<number,string>();
    if (hasPermission(user,"billing.view") || hasPermission(user,"payments.view")) {
      // Only IDs already authorized by the scoped monitoring loader are used.
      const ids = data.clients.map(c=>c.id);
      try {
        for(let offset=0;offset<ids.length;offset+=90) {
          const part=ids.slice(offset,offset+90);
          const results=await env.DB.prepare(`
            WITH settled AS (SELECT invoice_id,SUM(amount+COALESCE(discount_amount,0)) total
              FROM payments WHERE lower(payment_status)='completed' GROUP BY invoice_id),
            balances AS (SELECT i.customer_id,
              COUNT(CASE WHEN i.status='paid' OR (i.status IN ('unpaid','partial','overdue') AND i.amount>0) THEN 1 END) billable_count,
              SUM(CASE WHEN i.status IN ('unpaid','partial','overdue') THEN MAX(i.amount-COALESCE(s.total,0),0) ELSE 0 END) due,
              MAX(CASE WHEN i.status IN ('unpaid','partial','overdue') AND s.total>0 AND i.amount>s.total THEN 1 ELSE 0 END) partial
              FROM invoices i LEFT JOIN settled s ON s.invoice_id=i.id
              WHERE i.archived_at IS NULL AND i.customer_id IN (${part.map(()=>"?").join(",")}) GROUP BY i.customer_id)
            SELECT customer_id,CASE WHEN partial=1 THEN 'partial' WHEN due>0 THEN 'unpaid'
              WHEN billable_count>0 AND due=0 THEN 'paid' ELSE NULL END status FROM balances
          `).bind(...part).all<{customer_id:number;status:string|null}>();
          if (!results.success) throw Error("Billing summaries not available");
          for(const row of results.results||[]) if(row.status) payment.set(row.customer_id,row.status);
        }
      } catch { payment.clear(); }
    }
    // Never return the web loader's sensitive network objects or management targets.
    const canOpenRouter = hasPermission(user,"customers.view") && hasPermission(user,"network.nms.view");
    const clients = data.clients.map(c => ({
      id:c.id, name:c.name, client_code:c.client_code, server_name:c.server_name,
      protocol_type:c.protocol_type, connection_type:c.connection_type,
      zone_name:c.zone_name, sub_zone_name:c.sub_zone_name, box_name:c.box_name,
      package_name:c.package_name, olt_name:c.olt_name,
      remote_ip:canOpenRouter && c.network?.ip_state==="live" ? c.network.live_pppoe_ip : null,
      remote_ip_state:canOpenRouter ? c.network?.ip_state ?? "unavailable" : "unavailable",
      live_status:c.live_status, last_checked_at:c.last_checked_at, list_payment_status:payment.get(c.id) ?? null,
    }));
    return Response.json({ success:true, data:clients, options:data.options, stats:data.stats,
      pagination:{page:data.currentPage,totalPages:data.totalPages,total:data.matching} }, { headers });
  } catch (error) {
    const upstream = error instanceof Response ? error.status : 500;
    const status = upstream >= 300 && upstream < 400 ? 401 : upstream === 400 || upstream === 403 ? upstream : 503;
    return Response.json({success:false,error: status===401?"Staff sign-in required.":status===403?"Monitoring is not permitted for this account or selection.":status===400?"Invalid monitoring selection.":"Monitoring data temporarily unavailable."}, {status,headers});
  }
}
