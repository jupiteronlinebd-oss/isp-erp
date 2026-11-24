import {attachEntryValues,entryValueTable} from "../lib/customer-entry-storage";
import {readEntryLayout} from "../lib/customer-entry.server";
import {customValueError} from "../lib/customer-entry";
import CustomerKycOcr from "../components/CustomerKycOcr";
import CustomerNidDocuments from "../components/CustomerNidDocuments";
import CustomerMacScanner from "../components/CustomerMacScanner";
import { ConnectionDuration } from "../components/connection-duration";
import { CustomerConnectionControl } from "../components/customer-connection-control";
import { CustomerStatusToggle } from "../components/customer-status-toggle";
import { useUiLanguage } from "../lib/use-ui-language";
import React, { useEffect, useRef, useState } from "react";
import { decryptPppoeSecret, encryptPppoeSecret } from "../lib/pppoe-secret.server";
import { encryptNid } from "../lib/nid-encryption.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { getLatestNidBackDocument, nidBackHistoryStatement, validateCustomerImageUploads } from "../lib/customer-documents.server";
import { Form, Link, redirect, useActionData, useFetcher, useLoaderData } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

const editable = ["name","phone","email","address","client_code","username","package_id","status","billing_status","connection_date","expire_date","billing_start_month","billing_day","box_id","occupation","special_note","registration_form_no","gender","date_of_birth","father_name","mother_name","mobile_number","district","upazila","present_address","permanent_address","road_number","house_number","facebook_url","linkedin_url","twitter_url","server_name","protocol_type","mikrotik_profile","connection_type","cable_requirement_m","fiber_code","core_number","core_color","device_type","device_serial","vendor","purchase_date","client_profile","client_type","reference_by","connected_by","assigned_to","affiliate_id"] as const;

const selectedStaffNames = (value: unknown) => String(value || "").split(/\s*(?:\|\||[;,])\s*/).map((name) => name.trim()).filter(Boolean);

export async function loader({ context, params, request }: LoaderFunctionArgs) {
  const id = Number(params.customerId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Response("Customer not found", { status: 404 });
  const db = (context.cloudflare.env as Env).DB;
  const session = await getStaffSession(context.cloudflare.env as AuthEnv, request);
  if (!session || !hasPermission(session, "customers.update")) throw new Response("Customer edit permission required", { status: 403 });
  if (session.role !== "admin" && session.role !== "super_admin") {
    const scoped = await db.prepare(`SELECT c.id FROM customers c WHERE c.id=? AND ${STAFF_CUSTOMER_SCOPE_SQL}`).bind(id, session.staffId).first();
    if (!scoped) throw new Response("Customer not found", { status: 404 });
  }
  const [customer, packages, boxes, zones, subZones, staff, configRows] = await Promise.all([
    db.prepare("SELECT * FROM customers WHERE id=?").bind(id).first<any>(),
    db.prepare("SELECT id,name,speed_mbps,price FROM packages WHERE is_active=1 ORDER BY price").all(),
    db.prepare("SELECT b.id,b.name,b.parent_id AS sub_zone_id,sz.parent_id AS zone_id FROM config_options b JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' AND sz.status='active' JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' AND z.status='active' WHERE b.category='box' AND b.status='active' ORDER BY b.name").all(),
    db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all(),
    db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='sub-zone' AND status='active' ORDER BY name").all(),
    db.prepare("SELECT id,name FROM staff WHERE is_active=1 ORDER BY name LIMIT 500").all(),
    db.prepare("SELECT category,name,code FROM config_options WHERE category IN ('billing-status','client-type','connection-type','protocol-type') AND status='active' ORDER BY name").all()
  ]);
  if (!customer) throw new Response("Customer not found", { status: 404 });
  await attachEntryValues(db,customer);
  const hasPppoeSecret = Boolean(customer.pppoe_secret_ciphertext);
  const selectedBox = (boxes.results as any[]).find((b:any) => Number(b.id) === Number(customer.box_id));
  const canViewKyc = Boolean(session && hasPermission(session,"customers.nid.view"));
  let nidBackAvailable = false;
  let nidBackUnavailable = false;
  let kycDocuments:{id:number;document_type:string;size_bytes:number;created_at:string;source:"standard"|"extended"}[]=[];
  let onboardingConsents:{id:number;onboarding_type:string;consent_version:string;accepted_at:string;signature_size_bytes:number;otp_status:string}[]=[];
  if(canViewKyc){
    try { nidBackAvailable = Boolean(await getLatestNidBackDocument(db, id)); }
    catch { nidBackUnavailable = true; }
    try{
      const rows=await db.prepare("SELECT id,document_type,size_bytes,created_at FROM customer_kyc_documents WHERE customer_id=? AND is_archived=0 ORDER BY created_at DESC,id DESC LIMIT 200")
        .bind(id).all<{id:number;document_type:string;size_bytes:number;created_at:string}>();
      kycDocuments=(rows.results||[]).map(doc=>({...doc,source:"standard" as const}));
    }catch(error){console.error("Optional KYC history lookup unavailable; customer profile remains available",error);}
    try{
      const rows=await db.prepare("SELECT id,document_type,size_bytes,created_at FROM customer_kyc_extended_documents WHERE customer_id=? AND is_archived=0 ORDER BY created_at DESC,id DESC LIMIT 200")
        .bind(id).all<{id:number;document_type:string;size_bytes:number;created_at:string}>();
      kycDocuments.push(...(rows.results||[]).map(doc=>({...doc,source:"extended" as const})));
    }catch(error){console.error("Optional extended KYC history lookup unavailable; customer profile remains available",error);}
    kycDocuments.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))||b.id-a.id);
    kycDocuments=kycDocuments.slice(0,200);
    try {
      const rows=await db.prepare("SELECT c.id,c.onboarding_type,c.consent_version,c.accepted_at,c.signature_size_bytes,CASE WHEN v.consent_id IS NOT NULL THEN 'verified' ELSE c.otp_status END AS otp_status FROM customer_onboarding_consents c LEFT JOIN customer_onboarding_phone_verifications v ON v.consent_id=c.id WHERE c.customer_id=? ORDER BY c.created_at DESC,c.id DESC LIMIT 100")
        .bind(id).all<{id:number;onboarding_type:string;consent_version:string;accepted_at:string;signature_size_bytes:number;otp_status:string}>();
      onboardingConsents=rows.results||[];
    } catch(error) { console.error("Optional onboarding consent history unavailable; customer profile remains available",error); }
  }
  try { const state=await db.prepare("SELECT connection_status,online_since,offline_since,last_checked_at FROM customer_connection_state WHERE customer_id=?").bind(id).first<any>(); if(state){customer.connection_status=state.last_checked_at && Date.now()-Date.parse(String(state.last_checked_at).replace(" ","T")+"Z")<300000?state.connection_status:"unknown";customer.online_since=state.online_since;customer.offline_since=state.offline_since;} } catch(error){ console.error("Optional connection duration lookup unavailable",error); }
  const canInternet = Boolean(session && hasPermission(session,"customers.update") && hasPermission(session,"network.mikrotik.manage"));
  const isAdmin = session?.role==="admin" || session?.role==="super_admin";
  const routerOptions = canInternet ? await db.prepare(`SELECT r.id,r.name,r.connection_mode FROM erp_mikrotik_routers r
    WHERE r.is_active=1 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id)))
    ORDER BY r.name`).bind(isAdmin?1:0,session!.staffId).all<{id:number;name:string;connection_mode:string}>():{results:[] as {id:number;name:string;connection_mode:string}[]};
  const entryLayout=await readEntryLayout(db);
  return { extraFields:entryLayout.fields.filter(f=>f.kind!=="standard" && !f.hidden),customer, packages: packages.results, boxes: boxes.results, zones: zones.results, subZones: subZones.results, staff: staff.results, configOptions:configRows.results, routerOptions:routerOptions.results||[], selectedZoneId: selectedBox?.zone_id ?? "", selectedSubZoneId: selectedBox?.sub_zone_id ?? "", hasPppoeSecret, kycDocuments, onboardingConsents, canViewKyc, nidBackAvailable, nidBackUnavailable, canViewSensitiveDocuments: Boolean(session && hasPermission(session,"customers.nid.view")), canToggle: Boolean(session && (session.role === "admin" || session.role === "super_admin" || hasPermission(session,"customers.update"))), canInternet };
}

export async function action({ context, params, request }: ActionFunctionArgs) {
  if (request.method !== "POST") throw new Response("Method not allowed", { status: 405 });
  const id = Number(params.customerId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Response("Customer not found", { status: 404 });
  const form = await request.formData();
  const env = context.cloudflare.env as Env & AuthEnv & { PPPOE_ENCRYPTION_KEY?: string; NID_ENCRYPTION_KEY?: string; CUSTOMER_DOCUMENTS?: R2Bucket };
  const db = env.DB;
  if (String(form.get("intent") || "") === "reveal-secret") {
    if (!isSameOrigin(request)) return { error: "Invalid request origin." };
    const session = await getStaffSession(env, request);
    if (!session || !(session.role === "admin" || session.role === "super_admin")) return { error: "Administrator permission required to reveal this PPPoE secret." };
    const row = await db.prepare("SELECT pppoe_secret_ciphertext FROM customers WHERE id=?").bind(id).first<{pppoe_secret_ciphertext:string|null}>();
    if (!row) throw new Response("Customer not found", { status: 404 });
    if (!row.pppoe_secret_ciphertext) return { error: "No PPPoE Secret is saved for this customer." };
    try {
      const key = env.PPPOE_ENCRYPTION_KEY;
      const revealedSecret = await decryptPppoeSecret(row.pppoe_secret_ciphertext, key);
      await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(session.staffId, "customer.secret.reveal", "customers", "customer", String(id), JSON.stringify({ access: "staff_reveal", role: session.role })).run();
      return { revealedSecret };
    } catch {
      return { error: "Could not decrypt PPPoE Secret. Check encryption key configuration." };
    }
  }
  if (!isSameOrigin(request)) return { error: "Invalid request origin." };
  const editorSession = await getStaffSession(env,request);
  if(!editorSession || !hasPermission(editorSession,"customers.update"))return {error:"Customer edit permission required."};
  if (editorSession.role !== "admin" && editorSession.role !== "super_admin") {
    const scoped = await db.prepare(`SELECT c.id FROM customers c WHERE c.id=? AND ${STAFF_CUSTOMER_SCOPE_SQL}`).bind(id, editorSession.staffId).first();
    if (!scoped) throw new Response("Customer not found", { status: 404 });
  }
  const current = await db.prepare("SELECT * FROM customers WHERE id=?").bind(id).first<any>();
  if (!current) throw new Response("Customer not found", { status: 404 });
  if(form.get("intent")==="extra-values") {
    const config=await readEntryLayout(db);
    await attachEntryValues(db,current);
    const previous=String(current.custom_form_data??"{}");
    if(form.get("previous")!==previous) return {error:"Another user edited these fields. Reload before saving."};
    const next:Record<string,string>=JSON.parse(previous);
    for(const [key,value] of form.entries()) {
      if(!key.startsWith("custom_")) continue;
      const f=config.fields.find(f=>f.id===key && !f.hidden && f.kind!=="standard");
      if(!f || typeof value!=="string") return {error:"Field settings changed. Reload before saving."};
      const text=value.trim(),error=customValueError(f,text);
      if(error) return {error:f.label+" · "+error};
      if(text) next[key]=text; else delete next[key];
    }
    const result=await entryValueTable(db)==="customer_entry_values"?await db.prepare("INSERT INTO customer_entry_values(id,custom_form_data) SELECT ?,? WHERE COALESCE((SELECT custom_form_data FROM customer_entry_values WHERE id=?),? )=? AND (SELECT revision FROM customer_entry_layout WHERE id=1)=? ON CONFLICT(id) DO UPDATE SET custom_form_data=excluded.custom_form_data").bind(id,JSON.stringify(next),id,"{}",previous,config.revision).run():await db.prepare("UPDATE customers SET custom_form_data=?,updated_at=datetime('now') WHERE id=? AND custom_form_data=? AND (SELECT revision FROM customer_entry_layout WHERE id=1)=?").bind(JSON.stringify(next),id,previous,config.revision).run();
    return result.meta.changes?{extraSaved:true}:{error:"The customer or form settings changed. Reload before saving."};
  }
  const routerField = form.get("mikrotik_router_id");
  let nextRouterId:number|null=current.mikrotik_router_id==null?null:Number(current.mikrotik_router_id);
  if(routerField!==null){
    if(!hasPermission(editorSession,"network.mikrotik.manage"))return {error:"MikroTik management permission is required to change a client's Router mapping."};
    const raw=String(routerField).trim();
    if(raw){
      const idValue=Number(raw);
      if(!Number.isSafeInteger(idValue)||idValue<=0)return {error:"Invalid MikroTik Router ID."};
      const admin=editorSession.role==="admin"||editorSession.role==="super_admin";
      const valid=await db.prepare(`SELECT id FROM erp_mikrotik_routers r WHERE r.id=? AND r.is_active=1
        AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id)))`)
        .bind(idValue,admin?1:0,editorSession.staffId).first();
      if(!valid)return {error:"Selected MikroTik Router is inactive or outside your Branch/POP scope."};
      nextRouterId=idValue;
    }else nextRouterId=null;
  }

  const input: Record<string,string> = {};
  for (const key of editable) input[key] = String(form.get(key) ?? "").trim();
  if(!form.has("billing_start_month")) input.billing_start_month=String(current.billing_start_month ?? "");
  const connectedNames = [...new Set(form.getAll("connected_by").map((value) => String(value).trim()).filter(Boolean))];
  const assignedNames = [...new Set(form.getAll("assigned_to").map((value) => String(value).trim()).filter(Boolean))];
  if (connectedNames.length > 10 || assignedNames.length > 10) return { error: "Select no more than 10 staff members for each assignment." };
  input.connected_by = connectedNames.join("; ");
  input.assigned_to = assignedNames.join("; ");
  if (!input.billing_day) input.billing_day = String(current.billing_day ?? String(input.expire_date || "").slice(8,10));
  if (input.connected_by.length > 150 || input.assigned_to.length > 150) return { error: "The combined employee assignments are too long. Select fewer staff members." };
  if (form.get("same_as_present") === "1") input.permanent_address = input.present_address;
  const rawLatitude = String(form.get("latitude") ?? "").trim();
  const rawLongitude = String(form.get("longitude") ?? "").trim();
  const latitude = rawLatitude ? Number(rawLatitude) : (current.latitude ?? null);
  const longitude = rawLongitude ? Number(rawLongitude) : (current.longitude ?? null);
  if ((rawLatitude && !rawLongitude) || (!rawLatitude && rawLongitude)) return { error: "Enter both map coordinates, or leave both unchanged." };
  if (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) return { error: "Latitude must be between -90 and 90." };
  if (longitude !== null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) return { error: "Longitude must be between -180 and 180." };
  if (!input.name || !input.phone || !input.client_code || !input.username || !input.package_id || !input.client_profile || !input.client_type || !input.billing_status || !input.connection_date || !input.expire_date || !input.assigned_to) return { error: "সব * চিহ্নিত ঘর পূরণ করুন। Customer Name, Phone, Customer Code, Username/IP, Package, Profile, Client Type, Billing Status, Joining Date, Expire Date এবং Assign To আবশ্যক।" };
  if (input.client_code.length > 60 || input.username.length > 100) return { error: "Customer Code or PPPoE Username is too long." };
  if (!assignedNames.length) return { error: "Select at least one active employee for Assign To." };
  const staffNames = [...new Set([...connectedNames, ...assignedNames])];
  const activeStaff = staffNames.length
    ? await db.prepare(`SELECT name FROM staff WHERE is_active=1 AND name IN (${staffNames.map(() => "?").join(",")})`).bind(...staffNames).all<{name:string}>()
    : { results: [] as {name:string}[] };
  const activeStaffNames = new Set(activeStaff.results.map((x:any)=>x.name));
  if (connectedNames.some((name) => !activeStaffNames.has(name))) return { error: "Select only active employees for Connected By." };
  if (assignedNames.some((name) => !activeStaffNames.has(name))) return { error: "Select only active employees for Assign To." };
  for (const key of ["connection_date","expire_date","date_of_birth","purchase_date"]) if (input[key] && !/^\d{4}-\d{2}-\d{2}$/.test(input[key])) return { error: "Invalid " + key.replaceAll("_"," ") + "." };
  if (input.billing_start_month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.billing_start_month)) return { error: "Invalid billing start month." };
  if (input.billing_day && (!/^\d{1,2}$/.test(input.billing_day) || Number(input.billing_day) < 1 || Number(input.billing_day) > 31)) return { error: "Billing day must be between 1 and 31." };
  if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) return { error: "Invalid email address." };
  if (!["active","inactive","left","blocked"].includes(input.status)) return { error: "Invalid customer status." };
  const legacyBillingStatuses=["pending","active","waived","suspended"];
  const configuredBilling=await db.prepare("SELECT name FROM config_options WHERE category='billing-status' AND status='active'").all<{name:string}>();
  const allowedBilling=new Set([...legacyBillingStatuses,...(configuredBilling.results||[]).map(row=>row.name.toLowerCase()),"left","free","personal","inactive"]);
  if (!allowedBilling.has(input.billing_status.toLowerCase()) && input.billing_status!==String(current.billing_status||"")) return { error: "Invalid billing status." };

  const duplicateCode = await db.prepare("SELECT id FROM customers WHERE lower(client_code)=lower(?) AND id<>? LIMIT 1").bind(input.client_code,id).first();
  if (input.client_code && duplicateCode) return { error: "Customer Code already exists." };
  const duplicatePppoe = input.username ? await db.prepare("SELECT id FROM customers WHERE lower(trim(username))=lower(trim(?)) AND id<>? LIMIT 1").bind(input.username,id).first() : null;
  if (duplicatePppoe) return { error: "PPPoE Username already exists." };
  const codeMatchesPppoe = await db.prepare("SELECT id FROM customers WHERE lower(trim(username))=lower(trim(?)) AND id<>? LIMIT 1").bind(input.client_code,id).first();
  if (codeMatchesPppoe) return { error: "This Customer Code is already used as another customer's PPPoE Username." };
  const pppoeMatchesCode = input.username ? await db.prepare("SELECT id FROM customers WHERE lower(trim(client_code))=lower(trim(?)) AND id<>? LIMIT 1").bind(input.username,id).first() : null;
  if (pppoeMatchesCode) return { error: "This PPPoE Username is already used as another customer's Customer Code." };

  const nidNumber = String(form.get("nid_number") ?? "").trim();
  if (nidNumber.length > 40) return { error: "NID number must be 40 characters or fewer." };
  let encryptedNid: string | null = null;
  if (nidNumber) {
    try { encryptedNid = await encryptNid(nidNumber, env.NID_ENCRYPTION_KEY); }
    catch (error) { return { error: error instanceof Error ? error.message : "Could not encrypt NID." }; }
  }

  const secret = String(form.get("pppoe_secret") ?? "").trim();
  if (secret.length > 256) return { error: "PPPoE Secret must be 256 characters or fewer." };
  let encryptedSecret: string | null = null;
  if (secret) {
    const key = (context.cloudflare.env as Env & { PPPOE_ENCRYPTION_KEY?: string }).PPPOE_ENCRYPTION_KEY;
    try {
      const sameExistingSecret = current.pppoe_secret_ciphertext
        ? (await decryptPppoeSecret(current.pppoe_secret_ciphertext,key))===secret : false;
      if(!sameExistingSecret)encryptedSecret = await encryptPppoeSecret(secret,key);
    }
    catch (error) { return { error: error instanceof Error ? error.message : "Could not validate or encrypt PPPoE Secret." }; }
  }

  const packageId = input.package_id ? Number(input.package_id) : null;
  if (packageId !== null && (!Number.isSafeInteger(packageId) || packageId <= 0)) return { error: "Invalid package." };
  if(routerField!==null){
    const mappedDevices=await db.prepare("SELECT DISTINCT router_id FROM customer_network_devices WHERE customer_id=? AND router_id IS NOT NULL AND status!='retired' LIMIT 2")
      .bind(id).all<{router_id:number}>();
    if((mappedDevices.results||[]).length>1)return {error:"This client has conflicting device router mappings. Resolve them before changing its MikroTik Router."};
    const packageRouter=packageId ? await db.prepare("SELECT mikrotik_router_id FROM packages WHERE id=?").bind(packageId).first<{mikrotik_router_id:number|null}>() : null;
    const effectiveRouter=nextRouterId||packageRouter?.mikrotik_router_id||null;
    const deviceRouter=mappedDevices.results?.[0]?.router_id||null;
    if(deviceRouter&&effectiveRouter&&Number(deviceRouter)!==Number(effectiveRouter))
      return {error:"Selected router conflicts with this client's connected-device router. Fix the device mapping first; no router command was sent."};
  }
  const submittedMonthlyBill = String(form.get("monthly_bill") ?? "").trim();
  const manualMonthlyBill = submittedMonthlyBill !== "" ? Number(submittedMonthlyBill) : Number.NaN;
  if (!Number.isFinite(manualMonthlyBill) || manualMonthlyBill < 0 || manualMonthlyBill > 10000000) return { error: "Monthly Bill must be a valid amount between 0 and 10,000,000." };
  let monthlyBill = Number(current.monthly_bill || 0);
  if (packageId !== null) {
    const pkg = await db.prepare("SELECT price FROM packages WHERE id=? AND is_active=1").bind(packageId).first<any>();
    if (!pkg) return { error: "Selected package is unavailable." };
    const packageChanged = Number(current.package_id || 0) !== packageId;
    monthlyBill = packageChanged && manualMonthlyBill === Number(current.monthly_bill || 0) ? Number(pkg.price || 0) : manualMonthlyBill;
  } else {
    monthlyBill = manualMonthlyBill;
  }

  const boxId = input.box_id ? Number(input.box_id) : null;
  if (boxId !== null && (!Number.isSafeInteger(boxId) || boxId <= 0)) return { error: "Invalid Box." };
  if (boxId !== null) {
    const validBox = await db.prepare("SELECT b.id FROM config_options b JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' AND sz.status='active' JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' AND z.status='active' WHERE b.id=? AND b.category='box' AND b.status='active'").bind(boxId).first();
    if (!validBox) return { error: "Selected Box is unavailable." };
  }

  const bucket = env.CUSTOMER_DOCUMENTS;
  const kycFile=form.get("kyc_document_image");
  const hasKycImage=kycFile instanceof File&&kycFile.size>0;
  const kycKind=String(form.get("kyc_document_type")||"");
  let kycNumberCiphertext:string|null=null;
  let newKycObjectKey:string|null=null;
  const standardKycTypes=new Set(["nid_smart","nid_old","birth_certificate","passport","driving_license"]);
  const extendedKycTypes=new Set(["student_id","trade_license","tin_certificate"]);
  const usesExtendedKycTable=extendedKycTypes.has(kycKind);
  const kycTable=usesExtendedKycTable?"customer_kyc_extended_documents":"customer_kyc_documents";
  const allowedKycTypes=new Set([...standardKycTypes,...extendedKycTypes]);
  if(hasKycImage){
    if(!allowedKycTypes.has(kycKind))return {error:"Select a valid KYC document type."};
    if(!bucket)return {error:"Private KYC document storage is not configured."};
    if(kycFile.type!=="image/webp"||kycFile.size>102400)return {error:"KYC document must be a compressed WebP no larger than 100 KB."};
    try{await db.prepare(`SELECT id FROM ${kycTable} LIMIT 0`).all();}
    catch{return {error:"KYC storage is not installed; existing customer information is unchanged."};}
    const rawKycNumber=kycKind.startsWith("nid_")?nidNumber:String(form.get("kyc_document_number")||"").trim();
    if(rawKycNumber.length>40)return {error:"Document number must be 40 characters or fewer."};
    if(rawKycNumber){
      try{kycNumberCiphertext=await encryptNid(rawKycNumber,env.NID_ENCRYPTION_KEY);}
      catch{return {error:"Could not encrypt the KYC document number; no customer changes were saved."};}
    }
  }
  const documentUploads = [
    { field: "customer_photo", column: "customer_photo_key", kind: "photo" },
    { field: "nid_photo", column: "nid_photo_key", kind: "nid" },
    { field: "registration_form_photo", column: "registration_form_photo_key", kind: "registration" }
  ];
  const nidBackFile = form.get("nid_back_photo");
  const hasNidBackImage = nidBackFile instanceof File && nidBackFile.size > 0;
  let newNidBackObjectKey: string | null = null;
  let previousNidBack: Awaited<ReturnType<typeof getLatestNidBackDocument>> = null;
  // Validate every selected image before uploading the first one. An invalid
  // back must not leave a newly uploaded front or change existing documents.
  try {
    await validateCustomerImageUploads([...documentUploads.map(item => form.get(item.field)), nidBackFile]);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Invalid customer image." };
  }
  const hasGeneralImages = documentUploads.some(item => { const file = form.get(item.field); return file instanceof File && file.size > 0; });
  if ((hasGeneralImages || hasNidBackImage) && !bucket) return { error: "Customer document storage is not configured. Please contact the system administrator." };
  try {
    if (hasNidBackImage) previousNidBack = await getLatestNidBackDocument(db, id);
    else if (documentUploads.some(item => { const file = form.get(item.field); return file instanceof File && file.size > 0 && current[item.column]; })) {
      await db.prepare("SELECT id FROM customer_document_history LIMIT 0").all();
    }
  } catch {
    return { error: "Document history storage is unavailable; no customer changes were saved." };
  }
  const newDocumentKeys: string[] = [];
  const documentChanges: Record<string,string> = {};
  for (const item of documentUploads) {
    const file = form.get(item.field);
    if (!(file instanceof File) || file.size === 0) continue;
    const key = `customers/${id}/${crypto.randomUUID()}-${item.kind}`;
    try {
      await bucket!.put(key, file.stream(), { httpMetadata: { contentType: file.type, cacheControl: "private, no-store" } });
      newDocumentKeys.push(key);
      documentChanges[item.column] = key;
    } catch {
      await Promise.all(newDocumentKeys.map(k => bucket!.delete(k).catch(() => undefined)));
      return { error: "Could not upload customer document. Please try again." };
    }
  }

  if (hasNidBackImage && nidBackFile instanceof File) {
    const key = `customers/${id}/${crypto.randomUUID()}-nid-back`;
    try {
      await bucket!.put(key, nidBackFile.stream(), { httpMetadata: { contentType: nidBackFile.type, cacheControl: "private, no-store" } });
      newNidBackObjectKey = key;
      newDocumentKeys.push(key);
    } catch {
      await Promise.all(newDocumentKeys.map(k => bucket!.delete(k).catch(() => undefined)));
      return { error: "Could not upload NID back. Existing customer documents remain unchanged." };
    }
  }

  if(hasKycImage){
    const key=`customers/kyc/${crypto.randomUUID()}-${kycKind}.webp`;
    try{
      await bucket!.put(key,kycFile.stream(),{httpMetadata:{contentType:"image/webp",cacheControl:"private, no-store"}});
      newKycObjectKey=key;
      newDocumentKeys.push(key);
    }catch{
      await Promise.all(newDocumentKeys.map(k=>bucket!.delete(k).catch(()=>undefined)));
      return {error:"Could not save private KYC image. Existing customer documents remain unchanged."};
    }
  }
  const changes: Record<string,{from:unknown,to:unknown}> = {};
  for (const key of editable) {
    const next = key === "package_id" || key === "box_id" || key === "billing_day" ? (input[key] ? Number(input[key]) : null) : (input[key] || null);
    const old = current[key] ?? null;
    if (String(old ?? "") !== String(next ?? "")) changes[key] = { from: old, to: next };
  }
  if (String(current.monthly_bill ?? 0) !== String(monthlyBill)) changes.monthly_bill = { from: Number(current.monthly_bill || 0), to: monthlyBill };
  if(Number(current.mikrotik_router_id||0)!==Number(nextRouterId||0))
    changes.mikrotik_router_id={from:current.mikrotik_router_id??null,to:nextRouterId};
  if (String(current.latitude ?? "") !== String(latitude ?? "")) changes.latitude = { from: current.latitude ?? null, to: latitude };
  if (String(current.longitude ?? "") !== String(longitude ?? "")) changes.longitude = { from: current.longitude ?? null, to: longitude };
  if (encryptedNid) changes.nid_number = { from: current.nid_number_ciphertext ? "[encrypted value]" : null, to: "[updated encrypted value]" };
  for (const column of Object.keys(documentChanges)) changes[column] = { from: current[column] ? "[existing file]" : null, to: "[new file uploaded]" };
  if (newNidBackObjectKey) changes.nid_back_photo = { from: previousNidBack ? "[previous private image retained]" : null, to: "[new private back image uploaded]" };
  if(hasKycImage)changes.kyc_document={from:null,to:"[new private document added]"};
  const nextVip = form.get("is_vip") === "1" ? 1 : 0;
  if (Number(current.is_vip || 0) !== nextVip) changes.is_vip = { from: Number(current.is_vip || 0), to: nextVip };
  if (Object.keys(changes).length === 0 && !encryptedSecret && !encryptedNid && !hasKycImage) return redirect(`/customers/${id}`);

  const profileColumns = editable.filter((key) => !["package_id","box_id"].includes(key));
  const profileValues = profileColumns.map((key) => key === "billing_day" ? (input[key] ? Number(input[key]) : null) : (input[key] || null));
  const assignments = profileColumns.map((key) => `${key}=?`).join(",");
  try {
    await db.batch([
    db.prepare(`UPDATE customers SET ${assignments},package_id=?,mikrotik_router_id=?,monthly_bill=?,box_id=?,latitude=?,longitude=?,nid_number=CASE WHEN ? IS NOT NULL THEN NULL ELSE nid_number END,nid_number_ciphertext=COALESCE(?,nid_number_ciphertext),pppoe_secret_ciphertext=COALESCE(?,pppoe_secret_ciphertext),customer_photo_key=COALESCE(?,customer_photo_key),nid_photo_key=COALESCE(?,nid_photo_key),registration_form_photo_key=COALESCE(?,registration_form_photo_key),is_vip=?,updated_at=datetime('now') WHERE id=?`)
      .bind(...profileValues,packageId,nextRouterId,monthlyBill,boxId,latitude,longitude,encryptedNid,encryptedNid,encryptedSecret,documentChanges.customer_photo_key ?? null,documentChanges.nid_photo_key ?? null,documentChanges.registration_form_photo_key ?? null,nextVip,id),
    db.prepare("INSERT INTO customer_audit_logs (customer_id,action,changes_json) VALUES (?,'profile_updated',?)")
      .bind(id,JSON.stringify(changes)),
    ...(current.status !== "left" && input.status === "left" ? [db.prepare("INSERT INTO customer_left_history(customer_id,left_at,assigned_staff_id) SELECT ?,datetime('now'),(SELECT id FROM staff WHERE name=? LIMIT 1) WHERE NOT EXISTS(SELECT 1 FROM customer_left_history h WHERE h.customer_id=? AND h.recovery_status='nonrecovered')").bind(id,assignedNames[0] || "",id)] : []),
    ...(current.status === "left" && input.status === "active" ? [db.prepare("UPDATE customer_left_history SET recovery_status='recovered',recovered_at=datetime('now'),recovered_by_staff_id=?,updated_at=datetime('now') WHERE customer_id=? AND recovery_status='nonrecovered'").bind(editorSession?.staffId ?? null,id)] : []),
    ...(encryptedSecret ? [db.prepare("INSERT INTO customer_secret_audit_logs (customer_id,action) VALUES (?,?)").bind(id,current.pppoe_secret_ciphertext ? "secret_changed" : "secret_set")] : []),
    ...(encryptedNid ? [db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind((await getStaffSession(env, request))?.staffId ?? null,"customer.nid.updated","customers","customer",String(id),JSON.stringify({updated:true}))] : []),
    // Preserve previous R2 files and their private references before switching current document.
    ...documentUploads.filter(item=>documentChanges[item.column]&&current[item.column]).map(item=>
      db.prepare("INSERT OR IGNORE INTO customer_document_history(customer_id,document_kind,object_key,replaced_by_staff_id) VALUES(?,?,?,?)")
       .bind(id,item.kind,String(current[item.column]),editorSession?.staffId??null)),
    ...(newNidBackObjectKey ? [
      nidBackHistoryStatement(db, id, newNidBackObjectKey, editorSession.staffId),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(editorSession.staffId, "customer.nid.back.updated", "customers", "customer", String(id), JSON.stringify({ previous_retained: Boolean(previousNidBack), object_retained: true }))
    ] : []),
    ...(hasKycImage&&newKycObjectKey?[ 
      usesExtendedKycTable
        ? db.prepare("INSERT INTO customer_kyc_extended_documents(customer_id,document_type,object_key,content_type,size_bytes,document_number_ciphertext,reviewed_by_staff_id) VALUES(?,?,?,'image/webp',?,?,?)")
            .bind(id,kycKind,newKycObjectKey,kycFile.size,kycNumberCiphertext,editorSession.staffId)
        : db.prepare("INSERT INTO customer_kyc_documents(customer_id,document_type,object_key,content_type,size_bytes,document_number_ciphertext,reviewed_by_staff_id) VALUES(?,?,?,'image/webp',?,?,?)")
            .bind(id,kycKind,newKycObjectKey,kycFile.size,kycNumberCiphertext,editorSession.staffId),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(editorSession.staffId,"customer.kyc.document.added","customers","customer",String(id),JSON.stringify({document_type:kycKind,size_bytes:kycFile.size,document_number_encrypted:Boolean(kycNumberCiphertext),object_retained:true}))
    ]:[])
    ]);
  } catch {
    // A network error may arrive after D1 committed. Keep all new private
    // objects until the result is known; never delete a potentially saved NID.
    return { error: "Customer changes could not be confirmed. Reload the saved profile before retrying; existing documents have been kept." };
  }
  // A saved PPPoE profile/package/username change must reach the actual RouterOS
  // secret. Previously the edit only updated D1 and never queued Router Agent sync.
  if (changes.mikrotik_profile || changes.package_id || changes.username ||
      changes.protocol_type || changes.mikrotik_router_id || encryptedSecret) {
    const mapped = await db.prepare(`SELECT
      COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AS router_id,
      c.protocol_type,r.connection_mode
      FROM customers c LEFT JOIN packages p ON p.id=c.package_id
      LEFT JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
      WHERE c.id=? AND c.archived_at IS NULL AND r.is_active=1`).bind(id).first<{
        router_id:number|null;protocol_type:string|null;connection_mode:string|null
      }>();
    if (mapped?.connection_mode === "router_agent" &&
        String(mapped.protocol_type || "").toLowerCase() === "pppoe" &&
        Number.isSafeInteger(Number(mapped.router_id)) && Number(mapped.router_id)>0) {
      try {
        await db.prepare("INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,force_password,status) VALUES(?,?,'sync',?,'pending')")
          .bind(mapped.router_id,id,encryptedSecret?1:0).run();
        if (encryptedSecret) {
          await db.prepare("UPDATE mikrotik_agent_commands SET force_password=1 WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed')")
            .bind(mapped.router_id,id).run();
        }
      } catch (error) {
        console.error("Client saved but MikroTik profile sync enqueue failed", {
          customerId:id, routerId:mapped.router_id, message:error instanceof Error?error.message:String(error)
        });
        return {error:"Client changes were saved, but PPPoE profile sync could not be queued. Check the Router Agent and retry."};
      }
    }
  }
  // Never delete prior customer / KYC documents. Old objects stay privately in R2,
  // with an append-only record in customer_document_history for auditable recovery.
  return redirect(`/customers/${id}?tab=logs`);
}

const field: React.CSSProperties = { display:"grid",gap:6,fontSize:12,color:"#475569" };
const control: React.CSSProperties = { width:"100%",minWidth:0,boxSizing:"border-box",padding:"11px 13px",border:"1px solid #d8dce1",borderRadius:7,background:"#fff",fontSize:12,color:"#17233b",minHeight:38,outlineColor:"#2563eb" };
function CustomerMapPicker({initialLatitude,initialLongitude}:any) {
  const { t } = useUiLanguage();
  const translateRef = useRef(t);
  translateRef.current = t;
  const mapElement = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let cancelled = false;
    const w = window as any;
    const loadMap = async () => {
      if (initialLatitude == null || initialLongitude == null || initialLatitude === "" || initialLongitude === "") return;
      if (!document.getElementById("leaflet-css")) {
        const link = document.createElement("link"); link.id = "leaflet-css"; link.rel = "stylesheet";
        link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; document.head.appendChild(link);
      }
      const ensureScript = () => new Promise<void>((resolve,reject) => {
        if (w.L) return resolve();
        const existing = document.getElementById("leaflet-js") as HTMLScriptElement | null;
        if (existing) { existing.addEventListener("load",()=>resolve(),{once:true}); existing.addEventListener("error",()=>reject(),{once:true}); return; }
        const script=document.createElement("script"); script.id="leaflet-js"; script.src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
        script.onload=()=>resolve(); script.onerror=()=>reject(); document.body.appendChild(script);
      });
      try {
        await ensureScript();
        if (cancelled || !mapElement.current) return;
        const lat=Number(initialLatitude),lng=Number(initialLongitude);
        const map=w.L.map(mapElement.current,{dragging:false,touchZoom:false,doubleClickZoom:false,scrollWheelZoom:false,boxZoom:false,keyboard:false,zoomControl:false,attributionControl:true}).setView([lat,lng],16);
        w.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19,attribution:"&copy; OpenStreetMap contributors"}).addTo(map);
        w.L.marker([lat,lng]).addTo(map);
      } catch { if (mapElement.current) mapElement.current.textContent=translateRef.current("Saved customer location map could not be loaded."); }
    };
    void loadMap();
    return () => { cancelled=true; };
  },[initialLatitude,initialLongitude]);
  return <div className="full" style={{gridColumn:"1/-1",display:"grid",gap:8}}>
    <strong style={{fontSize:12,color:"#334155"}}>{t("Saved Customer Location Map")}</strong>
    <div ref={mapElement} style={{height:280,width:"100%",borderRadius:12,border:"1px solid #cbd5e1",background:"#e2e8f0",display:"grid",placeItems:"center"}}>{initialLatitude == null || initialLongitude == null ? t("No saved customer location.") : t("Saved customer location loading…")}</div>
    <small style={{fontSize:12,color:"#64748b"}}>{t("The map shows the saved location. Edit Latitude and Longitude below and save to store the new location in audit history.")}</small>
  </div>;
}
function PppoeSecretField(){ return <label style={field}>PPPoE Secret / Password<input name="pppoe_secret" type="text" autoComplete="new-password" maxLength={256} placeholder="Enter new password; leave blank to keep current secret" style={control}/><small style={{color:"#64748b"}}>Password is visible while entering. Leave blank to retain the saved password.</small></label>; }
function Input({label,name,value,type="text",required=false,placeholder="",multiline=false,step}:any) {
  return <label className={type==="file"?"client-form-field client-file-field":"client-form-field"}><span className="jos-field-caption">{required?String(label).replace(/\s*\*$/,""):label}{required&&<em className="client-required" aria-hidden="true"> *</em>}</span>{multiline
    ? <textarea name={name} defaultValue={value??""} placeholder={placeholder} rows={name==="special_note"?1:3} style={{...control,resize:"vertical",minHeight:name==="special_note"?36:76}}/>
    : <input style={control} name={name} type={type} step={step} min={name==="billing_day"?1:undefined} max={name==="billing_day"?31:undefined} defaultValue={value??""} required={required} placeholder={placeholder} onClick={e=>{if(type==="date") (e.currentTarget as HTMLInputElement).showPicker?.();}}/>}
    {type==="file" && <small>JPG, PNG, WebP · Max 5 MB</small>}
  </label>;
}
function Section({title,children,tone,id}:any) {
  return <section id={id} className="new-customer-card" data-help-section="" data-tone={tone}>
    <header><h2>{title}</h2></header>
    <div className="registration-grid">{children}</div>
  </section>;
}
function SelectField({label,name,value,children}:any) {
  return <label className="client-form-field"><span className="jos-field-caption">{label}</span><select name={name} defaultValue={value??""} style={control}>{children}</select></label>;
}
function CustomerAgeField({initialValue="",label="Date of Birth"}:{initialValue?:string|null;label?:string}) {
  const [dob,setDob]=useState(String(initialValue??"").slice(0,10));
  const age=(()=>{
    if(!/^\d{4}-\d{2}-\d{2}$/.test(dob))return null;
    const date=new Date(dob+"T00:00:00"),today=new Date();
    if(Number.isNaN(date.getTime())||date>today)return null;
    let years=today.getFullYear()-date.getFullYear();
    if(today.getMonth()<date.getMonth()||(today.getMonth()===date.getMonth()&&today.getDate()<date.getDate()))years--;
    return years>=0&&years<=130?years:null;
  })();
  return <label style={{display:"grid",gap:6,minWidth:0,fontSize:12}}>{label}<input type="date" name="date_of_birth" value={dob} onChange={e=>setDob(e.target.value)} style={{width:"100%",minHeight:44,padding:9,border:"1px solid #cbd5e1",borderRadius:9,boxSizing:"border-box"}}/>{age!==null&&<span aria-live="polite" style={{color:"#15803d",fontWeight:700}}>Age: {age} years</span>}</label>;
}
export default function EditCustomerPage() {
  const { t } = useUiLanguage();
  const {extraFields,customer:c,packages,boxes,zones,subZones,staff,configOptions,routerOptions,selectedZoneId,selectedSubZoneId,hasPppoeSecret,canViewSensitiveDocuments,canViewKyc,kycDocuments,onboardingConsents,nidBackAvailable,nidBackUnavailable,canToggle,canInternet}=useLoaderData<typeof loader>();
  const configChoices=(category:string,fallback:string[],current:unknown)=>[...new Set([...((configOptions||[]).filter((o:any)=>o.category===category).map((o:any)=>String(o.name)).length?(configOptions||[]).filter((o:any)=>o.category===category).map((o:any)=>String(o.name)):fallback),...(current?[String(current)]:[])])];
  const result=useActionData<typeof action>();
  const secretFetcher=useFetcher<typeof action>();
  const [zoneId,setZoneId]=useState(String(selectedZoneId??""));
  const [subZoneId,setSubZoneId]=useState(String(selectedSubZoneId??""));
  const [boxId,setBoxId]=useState(String(c.box_id??""));
  const [monthlyBill,setMonthlyBill]=useState(String(c.monthly_bill??0));
  const [kycBusy,setKycBusy]=useState(false);
  const [activeTab,setActiveTab]=useState("personal");
   const [showAllSections,setShowAllSections]=useState(true);
  const [zoneSearch,setZoneSearch]=useState("");
  const [subZoneSearch,setSubZoneSearch]=useState("");
  const [boxSearch,setBoxSearch]=useState("");
  const [routerSearch,setRouterSearch]=useState("");
  const [packageSearch,setPackageSearch]=useState("");
  const filteredZones=(zones as any[]).filter((x:any)=>(String(x.id)===zoneId||String(x.name).toLowerCase().includes(zoneSearch.toLowerCase())));
  const filteredSubZones=(subZones as any[]).filter((x:any)=>String(x.parent_id)===zoneId&&(String(x.id)===subZoneId||String(x.name).toLowerCase().includes(subZoneSearch.toLowerCase())));
  const filteredBoxes=(boxes as any[]).filter((x:any)=>String(x.sub_zone_id)===subZoneId&&(String(x.id)===String(c.box_id??"")||String(x.name).toLowerCase().includes(boxSearch.toLowerCase())));
  const filteredRouters=(routerOptions as any[]).filter((x:any)=>(String(x.id)===String(c.mikrotik_router_id??"")||String(x.name).toLowerCase().includes(routerSearch.toLowerCase())));
  const filteredPackages=(packages as any[]).filter((x:any)=>(String(x.id)===String(c.package_id??"")||String(x.name).toLowerCase().includes(packageSearch.toLowerCase())));
  const validateBeforeSubmit=(event:React.FormEvent<HTMLFormElement>)=>{
    const form=event.currentTarget;
    const invalid=form.querySelector<HTMLElement>(":invalid");
    if(!invalid)return;
    event.preventDefault();
    const panel=invalid.closest<HTMLElement>("[data-edit-tab-panel]");
    if(panel&&panel.dataset.editTabPanel){
      setShowAllSections(false);
       setActiveTab(panel.dataset.editTabPanel);
      window.setTimeout(()=>{invalid.focus();(invalid as HTMLInputElement).reportValidity?.();},0);
    } else {
      (invalid as HTMLInputElement).reportValidity?.();
    }
  };
  const extraFetcher=useFetcher<{error?:string;extraSaved?:boolean}>();
  const extraValues:Record<string,string>=JSON.parse(c.custom_form_data||"{}");
  const formOpen=<Form className="customer-edit-form" method="post" encType="multipart/form-data" noValidate onSubmit={validateBeforeSubmit} style={{background:"transparent",borderRadius:10,padding:0}}>
      {result?.error&&<div role="alert" style={{background:"#fee2e2",color:"#991b1b",padding:10,borderRadius:7}}>{result.error}</div>}
      <div role="tablist" aria-label={t("Customer edit sections")} className="customer-edit-tabs" style={{position:"sticky",top:0,zIndex:15,display:"flex",gap:8,overflowX:"auto",padding:"10px 0",background:"#f8fafc",borderBottom:"1px solid #e2e8f0"}}>
        <button id="edit-tab-all" type="button" role="tab" aria-selected={showAllSections} aria-controls="edit-customer-form-sections" onClick={()=>setShowAllSections(true)} style={{whiteSpace:"nowrap",padding:"10px 14px",borderRadius:8,border:showAllSections?"1px solid #075af2":"1px solid #cbd5e1",background:showAllSections?"#075af2":"#fff",color:showAllSections?"#fff":"#334155",fontWeight:700,cursor:"pointer"}}>{t("All Sections")}</button>
        {[["personal","Personal Info"],["kyc","e-KYC & Documents"],["contact","Contact & Location"],["network","Network & Product"],["service","Service & Billing"]].map(([id,label])=><button key={id} id={`edit-tab-${id}`} type="button" role="tab" aria-selected={!showAllSections&&activeTab===id} aria-controls={`edit-panel-${id}`} onClick={()=>{setShowAllSections(false);setActiveTab(id);}} style={{whiteSpace:"nowrap",padding:"10px 14px",borderRadius:999,border:!showAllSections&&activeTab===id?"1px solid #21465e":"1px solid #cbd5e1",background:!showAllSections&&activeTab===id?"#21465e":"#fff",color:!showAllSections&&activeTab===id?"#fff":"#334155",fontWeight:700,cursor:"pointer"}}>{t(label)}</button>)}
      </div>
      <div id="edit-customer-form-sections" className="customer-edit-panels" style={{gridColumn:"1/-1",display:"grid",gap:12}}>
      <div id="edit-panel-personal" role="tabpanel" aria-labelledby="edit-tab-personal" data-edit-tab-panel="personal" style={{display:showAllSections||activeTab==="personal"?"block":"none"}}>
<Section tone="identity" title={t("Personal Information")}>

        <Input label={t("Customer Name")} name="name" value={c.name} required/>
        <Input label={t("Occupation")} name="occupation" value={c.occupation}/>
        <Input label={t("Remarks / Special Note")} name="special_note" value={c.special_note} multiline/>
        <div style={field}><Input label={t(c.customer_photo_key ? "Replace Customer Photo (JPG/PNG/WebP, max 5 MB)" : "Customer Photo (JPG/PNG/WebP, max 5 MB)")} name="customer_photo" type="file"/>{c.customer_photo_key&&<a href={`/api/customer-documents/${c.id}/photo`} target="_blank" rel="noreferrer" style={{fontSize:12,color:"#941b81"}}>{t("View current customer photo")}</a>}</div>
      
      </Section>
      </div>
      <div id="edit-panel-kyc" role="tabpanel" aria-labelledby="edit-tab-kyc" data-edit-tab-panel="kyc" style={{display:showAllSections||activeTab==="kyc"?"block":"none"}}>
<Section id="customer-kyc" tone="identity" title={t("Existing Customer e-KYC / OCR · পুরোনো ক্লায়েন্টের e-KYC")}>

                <Input label={t("National ID Number (enter only to replace; encrypted at rest)") } name="nid_number" placeholder={t("Leave blank to keep existing NID")}/>
        <Input label={t("Registration Form No.")} name="registration_form_no" value={c.registration_form_no}/>
        <SelectField label={t("Gender")} name="gender" value={c.gender}><option value="">{t("Select")}</option><option value="male">{t("Male")}</option><option value="female">{t("Female")}</option><option value="other">{t("Other")}</option></SelectField>
        <CustomerAgeField initialValue={c.date_of_birth} label={t("Date of Birth")}/>
        <Input label={t("Father's Name")} name="father_name" value={c.father_name}/>
        <Input label={t("Mother's Name")} name="mother_name" value={c.mother_name}/>
        <CustomerNidDocuments customerId={c.id} hasFront={Boolean(c.nid_photo_key)} hasBack={nidBackAvailable} canView={canViewSensitiveDocuments} backUnavailable={nidBackUnavailable}/>
        <div style={field}><Input label={t(c.registration_form_photo_key ? "Replace Registration Form Picture (JPG/PNG/WebP, max 5 MB)" : "Registration Form Picture (JPG/PNG/WebP, max 5 MB)")} name="registration_form_photo" type="file"/>{c.registration_form_photo_key&&(canViewSensitiveDocuments?<a href={`/api/customer-documents/${c.id}/registration`} target="_blank" rel="noreferrer" style={{fontSize:12,color:"#941b81"}}>{t("View current registration form")}</a>:<small>{t("Saved registration form · NID view permission required")}</small>)}</div>
<CustomerKycOcr onBusyChange={setKycBusy} allowUpdatingExisting/>
        {canViewKyc?<div style={{display:"grid",gap:8,border:"1px solid #dbe3eb",borderRadius:9,padding:12}}>
          <strong>{t("Saved KYC Scan History · আগের স্ক্যান")}</strong>
          {kycDocuments.length===0?<small>{t("No saved KYC scans. New scans are appended; earlier scans are retained.")}</small>:kycDocuments.map(doc=><div key={`${doc.source}-${doc.id}`} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",borderTop:"1px solid #e2e8f0",paddingTop:8}}>
            <span>{doc.document_type.replaceAll("_"," ")} · {doc.created_at} · {Math.max(1,Math.round(doc.size_bytes/1024))} KB</span>
            <a href={doc.source==="extended"?`/api/customer-kyc-extra-documents/${doc.id}`:`/api/customer-kyc-documents/${doc.id}`} target="_blank" rel="noopener noreferrer" style={{color:"#941b81",fontSize:12}}>{t("View protected scan")}</a>
          </div>)}
        </div>:<small>{t("Saved scan history is protected by customers.nid.view permission.")}</small>}
        {canViewKyc&&onboardingConsents.length>0?<div style={{display:"grid",gap:8,border:"1px solid #dbe3eb",borderRadius:9,padding:12}}>
          <strong>{t("Signed Onboarding Consent History")}</strong>
          {onboardingConsents.map(record=><div key={record.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",borderTop:"1px solid #e2e8f0",paddingTop:8}}>
            <span>{record.onboarding_type==="corporate_sme"?t("Corporate / SME"):t("Home")} · {record.accepted_at} · OTP: {record.otp_status} · {record.consent_version}</span>
            <a href={"/api/customer-onboarding-consents/"+record.id+"/signature"} target="_blank" rel="noopener noreferrer" style={{color:"#941b81",fontSize:12}}>{t("View protected signature")}</a>
          </div>)}
        </div>:null}
      
      </Section>
      </div>
      <div id="edit-panel-contact" role="tabpanel" aria-labelledby="edit-tab-contact" data-edit-tab-panel="contact" style={{display:showAllSections||activeTab==="contact"?"block":"none"}}>
<Section tone="contact" title={t("Contact Information")}>

        <CustomerMapPicker initialLatitude={c.latitude} initialLongitude={c.longitude}/>
        <Input label={t("Map Latitude")} name="latitude" value={c.latitude} type="number" step="any" placeholder={t("e.g. 23.8103")}/>
        <Input label={t("Map Longitude")} name="longitude" value={c.longitude} type="number" step="any" placeholder={t("e.g. 90.4125")}/>
        <Input label={t("Mobile Number")} name="mobile_number" value={c.mobile_number}/>
        <Input label={t("Phone Number")} name="phone" value={c.phone} required/>
        <Input label={t("Email Address")} name="email" value={c.email} type="email"/>
        <Input label={t("District")} name="district" value={c.district}/>
        <Input label={t("Upazila / Thana")} name="upazila" value={c.upazila}/>
        <Input label={t("Road Number")} name="road_number" value={c.road_number}/>
        <Input label={t("House Number")} name="house_number" value={c.house_number}/>
        <Input label={t("Facebook URL")} name="facebook_url" value={c.facebook_url}/>
        <Input label={t("LinkedIn URL")} name="linkedin_url" value={c.linkedin_url}/>
        <Input label={t("Twitter URL")} name="twitter_url" value={c.twitter_url}/>
        <Input label={t("Present Address")} name="present_address" value={c.present_address} multiline/>
        <label style={{...field,display:"flex",alignItems:"center",gap:8}}><input type="checkbox" name="same_as_present" value="1"/> {t("Same as Present Address (copy it when saved)")}</label>
        <Input label={t("Permanent Address")} name="permanent_address" value={c.permanent_address} multiline/>
        <Input label={t("Address (legacy)")} name="address" value={c.address} multiline/>
      
      </Section>
      </div>
      <div id="edit-panel-network" role="tabpanel" aria-labelledby="edit-tab-network" data-edit-tab-panel="network" style={{display:showAllSections||activeTab==="network"?"block":"none"}}>
<Section tone="network" title={t("Network & Product Information")}>

        <input type="hidden" name="server_name" value={c.server_name??""}/>
        {canInternet&&<label style={field}>{t("MikroTik Router for PPPoE ON/OFF")}
          <input aria-label={t("Search routers")} type="search" value={routerSearch} onChange={e=>setRouterSearch(e.target.value)} placeholder={t("Search routers")} style={control}/><select name="mikrotik_router_id" defaultValue={c.mikrotik_router_id??""} style={control}>
            <option value="">{t("Use Package Router (if assigned)")}</option>
            {(routerOptions as any[]).map((router:any)=><option key={router.id} value={router.id}>{router.name} · {router.connection_mode==="router_agent"?t("HTTPS Router Agent"):t("Other mode")}</option>)}
          </select>
          <small style={{color:"#64748b"}}>{t("Choose JOS-R5 only for clients actually connected to that router. Other client records are not modified.")}</small>
        </label>}
        <label style={field}>{t("Zone")}<input aria-label={t("Search zones")} type="search" value={zoneSearch} onChange={e=>setZoneSearch(e.target.value)} placeholder={t("Search zones")} style={control}/><select value={zoneId} onChange={e=>{setZoneId(e.target.value);setSubZoneId("");setBoxId("");}} style={control}><option value="">{t("Select Zone")}</option>{filteredZones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label style={field}>{t("Sub Zone")}<input aria-label={t("Search sub-zones")} type="search" value={subZoneSearch} onChange={e=>setSubZoneSearch(e.target.value)} placeholder={t("Search sub-zones")} style={control}/><select value={subZoneId} onChange={e=>{setSubZoneId(e.target.value);setBoxId("");}} style={control}><option value="">{t("Select Sub Zone")}</option>{filteredSubZones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label style={field}>{t("Box")}<input aria-label={t("Search boxes")} type="search" value={boxSearch} onChange={e=>setBoxSearch(e.target.value)} placeholder={t("Search boxes")} style={control}/><select name="box_id" value={boxId} onChange={e=>setBoxId(e.target.value)} style={control}><option value="">{t("Unassigned")}</option>{filteredBoxes.map((b:any)=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <SelectField label={t("Connection Type")} name="connection_type" value={c.connection_type}><option value="">{t("Select")}</option>{configChoices("connection-type",["Optical Fiber","Fiber","UTP","Wireless","Ethernet","Other"],c.connection_type).map((v:string)=><option key={v} value={v}>{v}</option>)}</SelectField>
        <Input label={t("Cable Requirement (Meter)")} name="cable_requirement_m" value={c.cable_requirement_m} type="number"/>
        <Input label={t("MikroTik / RADIUS Profile")} name="mikrotik_profile" value={c.mikrotik_profile} placeholder={t("Router profile name")}/>
        <Input label={t("Fiber Code")} name="fiber_code" value={c.fiber_code}/>
        <Input label={t("Number of Core")} name="core_number" value={c.core_number}/>
        <Input label={t("Core Color")} name="core_color" value={c.core_color}/>
        <Input label={t("Device")} name="device_type" value={c.device_type}/>
        <Input label={t("Device MAC / Serial No.")} name="device_serial" value={c.device_serial}/>
        <CustomerMacScanner targetName="device_serial"/>
        <Input label={t("Vendor")} name="vendor" value={c.vendor}/>
        <Input label={t("Purchase Date")} name="purchase_date" value={c.purchase_date} type="date"/>
        <label style={field}>{t("Package *")}<input aria-label={t("Search packages")} type="search" value={packageSearch} onChange={e=>setPackageSearch(e.target.value)} placeholder={t("Search packages")} style={control}/><select name="package_id" defaultValue={c.package_id??""} required style={control} onChange={(event)=>{const selected=(packages as any[]).find((p:any)=>String(p.id)===event.target.value);if(selected)setMonthlyBill(String(selected.price??0));}}><option value="">{t("No package")}</option>{filteredPackages.map((p:any)=><option key={p.id} value={p.id}>{p.name} · {p.speed_mbps} Mbps · ৳{p.price}</option>)}</select></label>
      
      </Section>
      </div>
      <div id="edit-panel-service" role="tabpanel" aria-labelledby="edit-tab-service" data-edit-tab-panel="service" style={{display:showAllSections||activeTab==="service"?"block":"none"}}>
<Section tone="service" title={t("Service Information")}>

        <Input label={t("Customer Code *")} name="client_code" value={c.client_code} required/>
        <Input label={t("Username / IP *")} name="username" value={c.username} required/>
        <label style={field}>{t("PPPoE Password *")}<input name="pppoe_secret" type="password" required={!hasPppoeSecret} autoComplete="new-password" maxLength={256} defaultValue="" placeholder={t(hasPppoeSecret ? "Leave blank to keep existing PPPoE password" : "PPPoE password")} style={control}/></label>
        <label style={field}>{t("Monthly Bill (৳)")}<input name="monthly_bill" type="number" min="0" max="10000000" step="0.01" value={monthlyBill} onChange={(event)=>setMonthlyBill(event.target.value)} style={control}/></label>
        <input type="hidden" name="client_profile" value={c.client_profile||"Home"}/>
        <SelectField label={t("Protocol Type")} name="protocol_type" value={String(c.protocol_type||"").toLowerCase()}><option value="">{t("Select Protocol")}</option>{configChoices("protocol-type",["pppoe","ipoe","static-ip","hotspot","dhcp"],String(c.protocol_type||"").toLowerCase()).map((v:string)=><option key={v.toLowerCase()} value={v.toLowerCase()}>{v}</option>)}</SelectField>
        <SelectField label={t("Client Type *")} name="client_type" value={c.client_type} required><option value="">{t("Select Type")}</option>{configChoices("client-type",["Regular","Home","Corporate","VIP","Free"],c.client_type).map((v:string)=><option key={v} value={v}>{t(v)}</option>)}</SelectField>
        <SelectField label={t("Customer Status")} name="status" value={c.status}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="left">{t("Left")}</option><option value="blocked">{t("Blocked")}</option></SelectField>
        <SelectField label={t("Billing Status *")} name="billing_status" value={c.billing_status} required>{!["left","free","personal","inactive","active"].includes(String(c.billing_status||"").toLowerCase()) && <option value={String(c.billing_status||"")} hidden>{t("Current legacy status")}</option>}{["left","free","personal","inactive","active"].map((v:string)=><option key={v} value={v}>{t(String((configOptions||[]).find((o:any)=>o.category==="billing-status" && String(o.code||o.name).toLowerCase()===v)?.name||v.charAt(0).toUpperCase()+v.slice(1)))}</option>)}</SelectField>
        <Input label={t("Joining Date *")} name="connection_date" value={c.connection_date} type="date" required/>
        <Input label={t("Billing Start Month")} name="billing_start_month" value={c.billing_start_month} type="month"/>
        <Input label={t("Expire Date *")} name="expire_date" value={c.expire_date} type="date" required/>
        <Input label={t("Monthly Billing Day (1–31; defaults to Expire Date)")} name="billing_day" value={c.billing_day ?? String(c.expire_date || "").slice(8,10)} type="number"/>
        <Input label={t("Reference By")} name="reference_by" value={c.reference_by}/>
        <label style={field}>{t("Connected By (select up to 10)")}<select name="connected_by" multiple defaultValue={selectedStaffNames(c.connected_by)} size={Math.min(5,Math.max(3,(staff as any[]).length))} style={{...control,minHeight:105}}>{selectedStaffNames(c.connected_by).filter((name:string)=>!(staff as any[]).some((s:any)=>s.name===name)).map((name:string)=><option key={`old-connected-${name}`} value={name}>{name} (inactive)</option>)}{(staff as any[]).map((s:any)=><option key={s.id} value={s.name}>{s.name}</option>)}</select><small>{t("Select multiple employees with Ctrl or Cmd.")}</small></label>
        <label style={field}>{t("Assign To * (select up to 10)")}<select name="assigned_to" multiple required defaultValue={selectedStaffNames(c.assigned_to)} size={Math.min(5,Math.max(3,(staff as any[]).length))} style={{...control,minHeight:105}}>{selectedStaffNames(c.assigned_to).filter((name:string)=>!(staff as any[]).some((s:any)=>s.name===name)).map((name:string)=><option key={`old-assigned-${name}`} value={name}>{name} (inactive)</option>)}{(staff as any[]).map((s:any)=><option key={s.id} value={s.name}>{s.name}</option>)}</select><small>{t("Select multiple employees with Ctrl or Cmd.")}</small></label>
        <Input label={t("Affiliate ID")} name="affiliate_id" value={c.affiliate_id}/>
        <label style={{...field,display:"flex",alignItems:"center",gap:8}}><input type="checkbox" name="is_vip" value="1" defaultChecked={!!c.is_vip}/> {t("VIP Client")}</label>
      
      </Section>
      </div>
      </div>
      <div className="new-customer-action-bar" style={{display:"flex",justifyContent:"flex-end",alignItems:"center",gap:12,flexWrap:"wrap",padding:"14px 16px",background:"#fff",border:"1px solid #dce4f0",borderRadius:10,boxShadow:"0 1px 3px rgba(15,35,55,.06)",position:"sticky",bottom:8,zIndex:20}}><div style={{display:"flex",gap:10,alignItems:"center"}}>
        <Link to="/customers" style={{padding:"10px 20px",border:"1px solid #cbd5e1",borderRadius:7,color:"#334155",fontSize:13,fontWeight:700}}>Go to Client List</Link>
        <button type="submit" disabled={kycBusy} style={{padding:"11px 24px",border:0,borderRadius:7,background:"#0759ed",color:"#fff",fontWeight:700,fontSize:13,opacity:kycBusy?.5:1}}>{kycBusy?"Processing KYC…":"Save & Exit"}</button>
      </div></div>
    </Form>;
  return <main className="new-customer-page customer-edit-page">
    <style>{".edit-grid>*{min-width:0}.customer-edit-tabs button:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}@media(max-width:767px){.edit-grid{grid-template-columns:1fr!important;gap:16px!important}.edit-grid>*{grid-column:1/-1!important}.edit-grid input,.edit-grid select,.edit-grid textarea{font-size:16px!important;max-width:100%;min-width:0}.customer-edit-tabs{margin-inline:-4px}}@media(max-width:430px){.edit-grid{grid-template-columns:1fr!important}.customer-edit-action-bar>div{justify-content:stretch}.customer-edit-action-bar a,.customer-edit-action-bar button{flex:1;text-align:center}}"}</style>
    <header className="client-form-intro">
      <div><Link to="/customers">{t("Customers")}</Link><h1>{t("Edit Customer")}</h1></div>
      <div className="client-entry-header-actions"><Link to={"/customers/"+c.id}>{t("Back to Profile")}</Link><span className="client-form-key"><em className="client-required" aria-hidden="true">*</em> {t("Required fields")}</span></div>
    </header><CustomerStatusToggle id={Number(c.id)} status={c.status} allowed={canToggle}/> {canInternet?<><CustomerConnectionControl customerId={Number(c.id)} observedStatus={c.connection_status}/><ConnectionDuration status={c.connection_status} since={c.connection_status==="online"?c.online_since:c.offline_since}/></>:null}
    <p style={{fontSize:12,color:"#64748b",marginBottom:18}}>{t("Edit Customer form only changes personal, contact, network and service information. Balance, payment history and invoice amounts cannot be changed here.")}</p>
    {extraFields.length>0 && <extraFetcher.Form method="post" className="client-extra-editor" key={c.custom_form_data}>
      <strong>{t("Custom fields")}</strong><input type="hidden" name="intent" value="extra-values"/><input type="hidden" name="previous" value={c.custom_form_data||"{}"}/>
      {extraFields.map(f=><label key={f.id}>{f.label}{f.kind==="textarea"?<textarea name={f.id} defaultValue={extraValues[f.id]||""} maxLength={4000}/>:<input type={f.kind} step={f.kind==="number"?"any":undefined} name={f.id} defaultValue={extraValues[f.id]||""} maxLength={400}/>}</label>)}
      <button disabled={extraFetcher.state!=="idle"}>{t("Save custom fields")}</button>
      {extraFetcher.data?.error && <small role="alert">{extraFetcher.data.error}</small>}{extraFetcher.data?.extraSaved && <small role="status">{t("Saved")}</small>}
    </extraFetcher.Form>}
    {formOpen}
  </main>;
}


