import { latestActivationCoverage,combinedActivationCoverageKnown } from "../lib/activation-invoice-writer.server";
import { activationReviewSettings, checkActivationBill,activateReviewOptions,reviewInactiveCustomer } from "../lib/activation-billing-review.server";
import { billableCustomer } from "../lib/activation-invoice-plan";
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
  if(url.searchParams.get("view")==="activation-review"){
    if(!hasPermission(session,"customers.update")||!hasPermission(session,"billing.view"))return Response.json({success:false},{status:403});
    const id=Number(url.searchParams.get("customer_id"));
    if(!Number.isSafeInteger(id)||id<=0)return Response.json({success:false},{status:400});
    const settings=await activationReviewSettings(env);
    if(!settings)return Response.json({success:false,message:"Automatic billing review is not enabled."},{status:409});
    const admin=session.role==="admin"||session.role==="super_admin";
    const customer=await reviewInactiveCustomer(env.DB,id,admin?null:session.staffId,STAFF_CUSTOMER_SCOPE_SQL);
    if(!customer)return Response.json({success:false,message:"This client is not available for billable activation."},{status:404});
    const tracked=await latestActivationCoverage(env.DB,id);
    if(tracked&&!tracked.stopped)return Response.json({success:false,message:"An existing schedule needs review in ERP."},{status:409});
    try {
      const through=tracked&&tracked.end_date>=settings.today?tracked.end_date:null;
      const allowCombined=!through&&settings.allowCombined&&await combinedActivationCoverageKnown(env.DB,id);
      return Response.json({success:true,today:settings.today,coveredThrough:through,
        options:through?null:activateReviewOptions({...settings,allowCombined},customer.monthly_bill,customer.billing_day,url.searchParams.get("end")||undefined)},
        {headers:{"Cache-Control":"no-store"}});
    }catch{return Response.json({success:false,message:"Choose a valid billing end date."},{status:400});}
  }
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
    if(!hasPermission(session,"billing.view")&&!hasPermission(session,"payments.view")){delete customer.monthly_bill;delete customer.billing_status;}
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
  if(!hasPermission(session,"billing.view")&&!hasPermission(session,"payments.view")){
    for(const row of result.data)delete (row as Record<string,unknown>).list_payment_status;
  }
  return Response.json(
    { success: true, data: result.data, pagination: result.pagination,
      activation_review_enabled:hasPermission(session,"customers.update")&&hasPermission(session,"billing.view")&&Boolean(await activationReviewSettings(env)) },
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
  if (session.role !== "admin" && session.role !== "super_admin") {
    const packageId = Number(input.package_id);
    if (!Number.isSafeInteger(packageId) || packageId <= 0) return Response.json({success:false,message:"An assigned package is required"},{status:403});
    const allowed = await env.DB.prepare(`SELECT p.id FROM packages p
      JOIN erp_mikrotik_routers r ON r.id=p.mikrotik_router_id AND r.is_active=1
      JOIN staff_branch_scopes sc ON sc.staff_id=? AND sc.branch_id=r.branch_id
        AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id)
      WHERE p.id=? AND p.is_active=1 LIMIT 1`).bind(session.staffId, packageId).first();
    if (!allowed) return Response.json({success:false,message:"An assigned package is required"},{status:403});
  }
  try {
    const keys = env as Env & { PPPOE_ENCRYPTION_KEY?: string; NID_ENCRYPTION_KEY?: string };
    let openingBill:Parameters<typeof createCustomer>[8];
    const settings=await activationReviewSettings(env);
    if(settings&&String(input.billing_status??"").trim().toLowerCase()==="active"){
      const pkg=await env.DB.prepare("SELECT price FROM packages WHERE id=? AND is_active=1").bind(Number(input.package_id)||0).first<{price:number}>();
      const bill=Number(pkg?.price??0);
      if(billableCustomer("active",input.billing_status,bill)){
        const form=new FormData();
        for(const key of ["first_bill_choice","first_bill_end","first_bill_review"] as const)if(typeof input[key]==="string")form.set(key,input[key]);
        const day=input.billing_day?Number(input.billing_day):typeof input.expire_date==="string"&&input.expire_date?Number(input.expire_date.slice(8,10)):null;
        try{openingBill={plan:checkActivationBill(form,settings,bill,day),dueDay:settings.dueDay,monthlyBill:bill};}
        catch{return Response.json({success:false,code:"ACTIVATION_REVIEW_REQUIRED",message:"Review the first bill before saving. Use ERP Client Add if this app does not show a first-bill preview."},{status:409});}
      }
    }
    const result = await createCustomer(env.DB,input,keys.PPPOE_ENCRYPTION_KEY,keys.NID_ENCRYPTION_KEY,
      undefined,undefined,undefined,[],openingBill);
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

