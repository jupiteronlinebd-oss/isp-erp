import {cascade} from "../lib/cascade.server";
import {choicesSql,configuredProtocols,invalidConfiguration} from "../lib/configuration-options";
import {featureEnabled} from "../lib/enterprise-controls.server";
import {headquarters,networkPolicy,networkInventory} from "../lib/package-network.server";
import {resolvePackageNetwork} from "../lib/package-network";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { createCustomer, getCustomersPaginated } from "../lib/db";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { listActionGranted, listForStaff, readListLayout } from "../lib/list-layout.server";
import { mergeTable, tableSettings } from "../lib/ui-table.server";

/**
 * Permission-checked customer directory and creation endpoint.
 * Apply authenticated Branch/POP scope before reading or creating customer data.
 * Financial fields and portal credentials are deliberately never client-writable.
 */
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({ success: false, message: "Authentication required" }, { status: 401 });
  if (!hasPermission(session, "customers.view")) return Response.json({ success: false, message: "Customer view permission required" }, { status: 403 });
  const url = new URL(request.url);
  if(url.searchParams.get("view")==="profile"){
    const rawId=url.searchParams.get("customer_id")||"",id=Number(rawId);
    if(!/^[1-9]\d*$/.test(rawId)||!Number.isSafeInteger(id))return Response.json({success:false,message:"Valid customer required"},{status:400});
    const admin=session.role==="admin"||session.role==="super_admin";
    const customer=await env.DB.prepare(`SELECT c.id,c.client_code,c.name,c.username,c.phone,c.mobile_number,c.address,c.expire_date,c.billing_status,c.monthly_bill,p.name AS package_name,p.speed_mbps
      FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? AND c.archived_at IS NULL${admin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL}`)
      .bind(id,...(admin?[]:[session.staffId])).first<Record<string,unknown>>();
    if(!customer)return Response.json({success:false,message:"Customer unavailable"},{status:404});
    for(const list of ["clients","billing"] as const){
      const layout=await mergeTable(env.DB,list,await readListLayout(env.DB,list),await tableSettings(env.DB,list));
      if(!listActionGranted(session,layout,"profile"))return Response.json({success:false,message:"Profile action permission required"},{status:403});
      await listForStaff(env.DB,session,list,[customer],layout);
    }
    if(!(await cascade(env,session)).allowed.has("clients.phone"))for(const row of result.data)Object.assign(row,{phone:null,mobile_number:null});
  if(!hasPermission(session,"billing.view")&&!hasPermission(session,"payments.view")){delete customer.monthly_bill;delete customer.billing_status;}
    if(!(await cascade(env,session)).allowed.has("clients.phone"))Object.assign(customer,{phone:null,mobile_number:null});
    return Response.json({success:true,customer_id:id,customer,canViewBilling:hasPermission(session,"billing.view")},{headers:{"Cache-Control":"no-store"}});
  }
  const rawPage = url.searchParams.get("page") ?? "1";
  const rawLimit = url.searchParams.get("limit") ?? "20";
  const page = Number(rawPage);
  const limit = Number(rawLimit);

  if (!/^[0-9]+$/.test(rawPage) || !Number.isSafeInteger(page) || page < 1) {
    return Response.json({ success: false, message: "Invalid page number" }, { status: 400 });
  }
  if (!/^[0-9]+$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    return Response.json({ success: false, message: "Limit must be between 1 and 50" }, { status: 400 });
  }

  const search = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
  const status = (url.searchParams.get("status") ?? "").trim().toLowerCase();
  if (status && !["active", "inactive", "left", "blocked"].includes(status)) {
    return Response.json({ success: false, message: "Invalid customer status" }, { status: 400 });
  }
  const result = await getCustomersPaginated(env.DB, search, page, limit, status, {}, "default", "desc", session);
  if(!(await cascade(env,session)).allowed.has("clients.phone"))for(const row of result.data)Object.assign(row,{phone:null,mobile_number:null});
  if(!hasPermission(session,"billing.view")&&!hasPermission(session,"payments.view")){
    for(const row of result.data)delete (row as Record<string,unknown>).list_payment_status;
  }
  return Response.json(
    { success: true, data: result.data, pagination: result.pagination },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") {
    return Response.json({ success: false, message: "Method not allowed" }, { status: 405 });
  }
  if (!isSameOrigin(request)) return Response.json({ success: false, message: "Invalid request origin" }, { status: 403 });
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({ success: false, message: "Authentication required" }, { status: 401 });
  if(request.headers.get("X-ERP-Migration")==="1"&&!await featureEnabled(env,"migration_wizard"))return Response.json({error:"Feature unavailable"},{status:403});
  if (!hasPermission(session, "customers.create")) return Response.json({ success: false, message: "Customer creation permission required" }, { status: 403 });
  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return Response.json({ success: false, message: "JSON request body required" }, { status: 415 });
  }

  let input: Record<string, unknown>;
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return Response.json({ success: false, message: "Invalid request body" }, { status: 400 });
    }
    input = body as Record<string, unknown>;
  } catch {
    return Response.json({ success: false, message: "Malformed JSON" }, { status: 400 });
  }

  // The existing create helper resolves customer ownership through its package.
  // A scoped staff member cannot create an unmapped or out-of-branch customer.
  if (!await headquarters(env.DB,session)) {
    const packageId = Number(input.package_id);
    if (!Number.isSafeInteger(packageId) || packageId <= 0) return Response.json({success:false,message:"An assigned package is required"},{status:403});
    const allowed = await env.DB.prepare(`SELECT p.id FROM packages p
      JOIN erp_mikrotik_routers r ON r.id=p.mikrotik_router_id AND r.is_active=1
      JOIN enterprise_staff_scopes sc ON sc.staff_id=? AND sc.branch_id IS r.branch_id
        AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id)
      WHERE p.id=? AND p.is_active=1 LIMIT 1`).bind(session.staffId, packageId).first();
    if (!allowed) return Response.json({success:false,message:"An assigned package is required"},{status:403});
  }
  try {
    const keys = env as Env & { PPPOE_ENCRYPTION_KEY?: string; NID_ENCRYPTION_KEY?: string };
    const basePolicy=await networkPolicy(env.DB);
    const policy=basePolicy?configuredProtocols(basePolicy,(await env.DB.prepare(choicesSql).all<{category:string;name:string;code:string;status:string}>()).results):null;
    const binding=policy?resolvePackageNetwork(policy,await networkInventory(env.DB,session),Number(input.package_id),input):undefined;
    if(binding)Object.assign(input,binding);
    const invalid=await invalidConfiguration(env.DB,input);
    if(invalid)return Response.json({success:false,message:"Select an active configured option.",field:invalid},{status:400});
    const result = await createCustomer(env.DB,input,keys.PPPOE_ENCRYPTION_KEY,keys.NID_ENCRYPTION_KEY,undefined,undefined,undefined,[],binding);
    return Response.json(
      { success: true, message: "Customer created", meta: result.meta },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not create customer";
    const status = message.includes("already") || message.includes("UNIQUE") ? 409 : 400;
    return Response.json({ success: false, message }, { status });
  }
}

