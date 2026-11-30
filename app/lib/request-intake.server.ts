import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "./auth.server";
import {readWebsiteRequests} from "./website-request-schema.server";
import {validCalendarDate} from "./customer-grace";
import {redirect,type LoaderFunctionArgs,type ActionFunctionArgs} from "react-router";

export const setupStates=["pending","assigned","completed","cancelled"];
export const connectivityStates=["pending","connected","unavailable"];
export async function requestList({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv,staff=await getStaffSession(env,request);
  if(!staff)throw redirect("/login");
  const canAdd=hasPermission(staff,"customers.create"),canAssign=hasPermission(staff,"customers.requests.assign");
  if(!canAdd&&!canAssign&&!hasPermission(staff,"customers.view"))throw new Response("Forbidden",{status:403});
  const db=env.DB,url=new URL(request.url), get=(k:string)=>url.searchParams.get(k)||"";
  const filters={from:get("from"),to:get("to"),state:get("state"),assigned:get("assigned"),creator:get("creator"),q:get("q").trim().slice(0,150)};
  const clauses:string[]=[],args:string[]=[];
  function filter(sql:string,value:string){if(value){clauses.push(sql);args.push(value);}}
  if(validCalendarDate(filters.from))filter("date(r.created_at,'+6 hours')>=?",filters.from);
  if(validCalendarDate(filters.to))filter("date(r.created_at,'+6 hours')<=?",filters.to);
  if(setupStates.includes(filters.state))filter("r.setup_status=?",filters.state);
  filter("r.assigned_to=?",filters.assigned);filter("r.created_by=?",filters.creator);
  if(filters.q){clauses.push("instr(lower(coalesce(r.request_number,'')||' '||r.applicant_name||' '||r.phone||' '||coalesce(r.address,'')||' '||coalesce(z.name,'')||' '||coalesce(sz.name,'')||' '||coalesce(p.name,'')),lower(?))>0");args.push(filters.q);}
  const source=" FROM customer_requests r LEFT JOIN packages p ON p.id=r.requested_package_id LEFT JOIN config_options z ON z.id=r.zone_id LEFT JOIN config_options sz ON sz.id=r.subzone_id LEFT JOIN staff creator ON creator.id=r.created_by LEFT JOIN staff tech ON tech.id=r.assigned_to"+(clauses.length?" WHERE "+clauses.join(" AND "):"");
  const total=(await db.prepare("SELECT count(*) n"+source).bind(...args).first<{n:number}>())?.n||0;
  const size=["10","25","50","100","all"].includes(get("size"))?get("size"):"10",limit=size==="all"?Math.max(total,1):Number(size);
  const pages=Math.max(1,Math.ceil(total/limit)),page=Math.min(Math.max(1,parseInt(get("page"),10)||1),pages);
  const [requests,packages,zones,people,web]=await Promise.all([
    db.prepare("SELECT r.*,p.name AS package_name,z.name AS zone,sz.name AS subzone,creator.name AS creator,tech.name AS technician"+source+" ORDER BY r.created_at DESC,r.id DESC LIMIT ? OFFSET ?").bind(...args,limit,(page-1)*limit).all<any>(),
    db.prepare("SELECT id,name,price FROM packages WHERE is_active=1 ORDER BY name").all<any>(),
    db.prepare("SELECT id,name,category,parent_id FROM config_options WHERE category IN ('zone','sub-zone','connection-type','client-type') AND status='active' ORDER BY name").all<any>(),
    db.prepare("SELECT id,name,is_active FROM staff WHERE is_active=1 OR id IN (SELECT created_by FROM customer_requests UNION SELECT assigned_to FROM customer_requests) ORDER BY name").all<any>(),
    readWebsiteRequests(db,()=>db.prepare("SELECT request_number,applicant_name,phone,address,package_name,ip_address,latitude,longitude,status,created_at FROM website_connection_requests ORDER BY created_at DESC LIMIT 200").all<any>())]);
  return {requests:requests.results,packages:packages.results,zones:zones.results,people:people.results,webRequests:web.results,filters,canAdd,canAssign,total,page,pages,size,offset:(page-1)*limit};
}

export async function saveRequest({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST"||!isSameOrigin(request))throw new Response("Invalid request",{status:403});
  const env=context.cloudflare.env as AuthEnv,staff=await getStaffSession(env,request);
  if(!staff)throw redirect("/login");
  const db=env.DB,f=await request.formData(),v=(key:string)=>String(f.get(key)||"").trim();
  const fail=(field:string,error:string)=>({field,error});
  if(v("intent")==="setup"){
    if(!hasPermission(staff,"customers.requests.assign"))throw new Response("Forbidden",{status:403});
    const state=v("setup_status"),tech=Number(v("assigned_to"))||null,physical=v("connectivity");
    if(!setupStates.includes(state)||!connectivityStates.includes(physical))return fail("setup_status","Choose a valid setup status.");
    if((["assigned","completed"].includes(state)&&!tech)||(tech&&!await db.prepare("SELECT 1 FROM staff WHERE id=? AND is_active=1").bind(tech).first()))return fail("assigned_to","Choose an active employee.");
    const updated=await db.prepare(`UPDATE customer_requests SET assigned_to=?,connectivity=?,setup_status=?,
      setup_time=CASE WHEN ?='completed' THEN COALESCE(setup_time,CURRENT_TIMESTAMP) ELSE NULL END,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND setup_status=? AND COALESCE(assigned_to,0)=? AND connectivity=?`)
      .bind(tech,physical,state,state,Number(v("id")),v("previous_state"),Number(v("previous_staff")),v("previous_connectivity")).run();
    if(!updated.meta.changes)return fail("setup_status","Record changed or unavailable. Reload and try again.");
    return redirect(new URL(request.url).pathname+new URL(request.url).search);
  }
  if(!hasPermission(staff,"customers.create"))throw new Response("Forbidden",{status:403});
  if(!v("applicant_name")||v("applicant_name").length>150)return fail("applicant_name","Enter the applicant name.");
  if(!/^\+?[0-9][0-9\s-]{5,24}$/.test(v("phone")))return fail("phone","Enter a valid mobile number.");
  const type=v("request_type")||"new_connection";
  if(!["new_connection","change_package","relocation","disconnection","other"].includes(type))return fail("request_type","Select a request type.");
  const pkg=v("requested_package_id")?await db.prepare("SELECT id,price FROM packages WHERE id=? AND is_active=1").bind(v("requested_package_id")).first<{id:number;price:number}>():null;
  if(v("requested_package_id")&&!pkg)return fail("requested_package_id","Select an active package.");
  const zone=v("zone_id"),sub=v("subzone_id");
  if(zone&&!await db.prepare("SELECT 1 FROM config_options WHERE id=? AND category='zone' AND status='active'").bind(zone).first())return fail("zone_id","Select a zone.");
  if(sub&&!await db.prepare("SELECT 1 FROM config_options WHERE id=? AND parent_id=? AND category='sub-zone' AND status='active'").bind(sub,zone).first())return fail("subzone_id","Select a subzone in this zone.");
  for(const k of ["monthly_bill","connection_charge"])if(v(k)&&(!/^\d{1,8}(\.\d{1,2})?$/.test(v(k))))return fail(k,"Enter a valid amount.");
  if(v("billing_day")&&(!/^\d{1,2}$/.test(v("billing_day"))||Number(v("billing_day"))<1||Number(v("billing_day"))>31))return fail("billing_day","Choose a billing day from 1 to 31.");
  const num="JBD-REQ-"+crypto.randomUUID();
  await db.prepare(`INSERT INTO customer_requests(request_number,applicant_name,phone,email,address,requested_package_id,request_type,notes,zone_id,subzone_id,client_type,connection_type,monthly_bill,billing_day,connection_charge,created_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(num,v("applicant_name"),v("phone"),v("email").slice(0,150)||null,v("address").slice(0,500)||null,pkg?.id||null,type,v("notes").slice(0,2000)||null,zone||null,sub||null,v("client_type").slice(0,80)||null,v("connection_type").slice(0,80)||null,v("monthly_bill")?Number(v("monthly_bill")):pkg?.price??null,v("billing_day")||null,v("connection_charge")?Number(v("connection_charge")):null,staff.staffId).run();
  return redirect("/customers/requests");
}
