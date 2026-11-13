import CustomerKycOcr from "../components/CustomerKycOcr";
import { ConnectionDuration } from "../components/connection-duration";
import { CustomerConnectionControl } from "../components/customer-connection-control";
import { CustomerStatusToggle } from "../components/customer-status-toggle";
import { useUiLanguage } from "../lib/use-ui-language";
import React, { useEffect, useRef, useState } from "react";
import { decryptPppoeSecret, encryptPppoeSecret } from "../lib/pppoe-secret.server";
import { encryptNid } from "../lib/nid-encryption.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { Form, Link, redirect, useActionData, useFetcher, useLoaderData } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

const editable = ["name","phone","email","address","client_code","username","package_id","status","billing_status","connection_date","expire_date","box_id","occupation","special_note","registration_form_no","gender","date_of_birth","father_name","mother_name","mobile_number","district","upazila","present_address","permanent_address","road_number","house_number","facebook_url","linkedin_url","twitter_url","server_name","protocol_type","mikrotik_profile","connection_type","cable_requirement_m","fiber_code","core_number","core_color","device_type","device_serial","vendor","purchase_date","client_profile","client_type","reference_by","connected_by","assigned_to","affiliate_id"] as const;

const selectedStaffNames = (value: unknown) => String(value || "").split(/\s*(?:\|\||[;,])\s*/).map((name) => name.trim()).filter(Boolean);

export async function loader({ context, params, request }: LoaderFunctionArgs) {
  const id = Number(params.customerId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Response("Customer not found", { status: 404 });
  const db = (context.cloudflare.env as Env).DB;
  const [customer, packages, boxes, zones, subZones, staff] = await Promise.all([
    db.prepare("SELECT * FROM customers WHERE id=?").bind(id).first<any>(),
    db.prepare("SELECT id,name,speed_mbps,price FROM packages WHERE is_active=1 ORDER BY price").all(),
    db.prepare("SELECT b.id,b.name,b.parent_id AS sub_zone_id,sz.parent_id AS zone_id FROM config_options b JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' AND sz.status='active' JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' AND z.status='active' WHERE b.category='box' AND b.status='active' ORDER BY b.name").all(),
    db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all(),
    db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='sub-zone' AND status='active' ORDER BY name").all(),
    db.prepare("SELECT id,name FROM staff WHERE is_active=1 ORDER BY name LIMIT 500").all()
  ]);
  if (!customer) throw new Response("Customer not found", { status: 404 });
  const session = await getStaffSession(context.cloudflare.env as AuthEnv, request);
  let existingPppoeSecret = "";
  if (session && customer.pppoe_secret_ciphertext) {
    try {
      existingPppoeSecret = await decryptPppoeSecret(customer.pppoe_secret_ciphertext, (context.cloudflare.env as Env & { PPPOE_ENCRYPTION_KEY?: string }).PPPOE_ENCRYPTION_KEY);
      await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(session.staffId, "customer.secret.view", "customers", "customer", String(id), JSON.stringify({ access: "edit_form_load", role: session.role })).run();
    } catch { existingPppoeSecret = ""; }
  }
  const selectedBox = (boxes.results as any[]).find((b:any) => Number(b.id) === Number(customer.box_id));
  const canArchiveKyc=Boolean(session && (session.role==="admin"||session.role==="super_admin"||hasPermission(session,"customers.kyc.delete")));
  const canViewKyc=Boolean(session && (canArchiveKyc||hasPermission(session,"customers.nid.view")));
  let kycDocuments:{id:number;document_type:string;size_bytes:number;created_at:string;is_archived:number}[]=[];
  if(canViewKyc){
    try{
      const rows=await db.prepare("SELECT id,document_type,size_bytes,created_at,is_archived FROM customer_kyc_documents WHERE customer_id=? ORDER BY created_at DESC,id DESC LIMIT 200").bind(id).all<{id:number;document_type:string;size_bytes:number;created_at:string;is_archived:number}>();
      kycDocuments=rows.results||[];
    }catch(error){console.error("KYC document history unavailable; original client data unchanged",error);}
  }
  try { const state=await db.prepare("SELECT connection_status,online_since,offline_since,last_checked_at FROM customer_connection_state WHERE customer_id=?").bind(id).first<any>(); if(state){customer.connection_status=state.last_checked_at && Date.now()-Date.parse(String(state.last_checked_at).replace(" ","T")+"Z")<300000?state.connection_status:"unknown";customer.online_since=state.online_since;customer.offline_since=state.offline_since;} } catch(error){ console.error("Optional connection duration lookup unavailable",error); }
  return { kycDocuments, canArchiveKyc, canViewKyc, customer, packages: packages.results, boxes: boxes.results, zones: zones.results, subZones: subZones.results, staff: staff.results, selectedZoneId: selectedBox?.zone_id ?? "", selectedSubZoneId: selectedBox?.sub_zone_id ?? "", existingPppoeSecret, canViewSensitiveDocuments: Boolean(session && hasPermission(session,"customers.nid.view")), canToggle: Boolean(session && (session.role === "admin" || session.role === "super_admin" || hasPermission(session,"customers.update"))), canInternet: Boolean(session && hasPermission(session,"customers.update") && hasPermission(session,"network.mikrotik.manage")) };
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
    if (!session) return { error: "Please sign in to view this customer secret." };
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
  // Editing an existing customer's identity is privileged; validate before any R2 write.
  if (!isSameOrigin(request)) return { error: "Invalid request origin." };
  const editorSession=await getStaffSession(env,request);
  if (!editorSession || !(editorSession.role==="admin"||editorSession.role==="super_admin"||hasPermission(editorSession,"customers.update")))
    return { error: "Permission denied: customers.update is required to edit a customer." };
  if(["archive-kyc-document","restore-kyc-document"].includes(String(form.get("intent")||""))){
    if(!isSameOrigin(request))return {error:"Invalid request origin."};
    const actor=await getStaffSession(env,request);
    if(!actor)return {error:"Authentication required."};
    if(!(actor.role==="admin"||actor.role==="super_admin"||hasPermission(actor,"customers.kyc.delete")))
      return {error:"KYC document delete permission required."};
    const documentId=Number(form.get("kyc_document_id"));
    if(!Number.isSafeInteger(documentId)||documentId<=0)return {error:"Invalid KYC document."};
    const row=await db.prepare("SELECT id,is_archived FROM customer_kyc_documents WHERE id=? AND customer_id=?").bind(documentId,id).first<{id:number;is_archived:number}>();
    if(!row)return {error:"KYC document not found for this customer."};
    const archive=String(form.get("intent"))==="archive-kyc-document";
    const desired=archive?1:0;
    if(row.is_archived===desired)return {error:archive?"KYC document is already archived.":"KYC document is already active."};
    // Soft delete only: never call R2.delete and never remove the D1 history row.
    await db.batch([
      db.prepare("UPDATE customer_kyc_documents SET is_archived=? WHERE id=? AND customer_id=? AND is_archived=?")
        .bind(desired,documentId,id,row.is_archived),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(actor.staffId,archive?"customer.kyc.document.archived":"customer.kyc.document.restored","customers","customer",String(id),JSON.stringify({document_id:documentId,soft_delete:archive,object_retained:true})),
      db.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) VALUES (?,?,?)")
        .bind(id,archive?"kyc_document_archived":"kyc_document_restored",JSON.stringify({document_id:documentId,actor_staff_id:actor.staffId,stored_object_retained:true}))
    ]);
    return {success:true,kycDocumentId:documentId,archived:archive};
  }
  const current = await db.prepare("SELECT * FROM customers WHERE id=?").bind(id).first<any>();
  if (!current) throw new Response("Customer not found", { status: 404 });

  const input: Record<string,string> = {};
  for (const key of editable) input[key] = String(form.get(key) ?? "").trim();
  const connectedNames = [...new Set(form.getAll("connected_by").map((value) => String(value).trim()).filter(Boolean))];
  const assignedNames = [...new Set(form.getAll("assigned_to").map((value) => String(value).trim()).filter(Boolean))];
  if (connectedNames.length > 10 || assignedNames.length > 10) return { error: "Select no more than 10 staff members for each assignment." };
  input.connected_by = connectedNames.join("; ");
  input.assigned_to = assignedNames.join("; ");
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
  if (input.billing_start_month && !/^\d{4}-\d{2}$/.test(input.billing_start_month)) return { error: "Invalid billing start month." };
  if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) return { error: "Invalid email address." };
  if (!["active","inactive","left","blocked"].includes(input.status)) return { error: "Invalid customer status." };
  if (!["pending","active","waived","suspended"].includes(input.billing_status)) return { error: "Invalid billing status." };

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
    try { encryptedSecret = await encryptPppoeSecret(secret, key); }
    catch (error) { return { error: error instanceof Error ? error.message : "Could not encrypt PPPoE Secret." }; }
  }

  const packageId = input.package_id ? Number(input.package_id) : null;
  if (packageId !== null && (!Number.isSafeInteger(packageId) || packageId <= 0)) return { error: "Invalid package." };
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
  if(hasKycImage){
    if(!new Set(["nid_smart","nid_old","birth_certificate","passport","driving_license"]).has(kycKind))
      return {error:"Select a valid KYC document type."};
    if(!bucket)return {error:"Private KYC document storage is not configured."};
    if(!(kycFile instanceof File)||kycFile.type!=="image/webp"||kycFile.size>102400)
      return {error:"KYC document must be a compressed WebP no larger than 100 KB."};
    try{await db.prepare("SELECT id FROM customer_kyc_documents LIMIT 1").all();}
    catch{return {error:"KYC storage migration is not installed; original customer data is unchanged."};}
    // Store the scanned number encrypted and preserve previous KYC versions.
    const rawKycNumber=kycKind.startsWith("nid_")?nidNumber:String(form.get("kyc_document_number")||"").trim();
    if(rawKycNumber.length>40)return {error:"KYC document number must be 40 characters or fewer."};
    if(rawKycNumber){
      try{kycNumberCiphertext=await encryptNid(rawKycNumber,env.NID_ENCRYPTION_KEY);}
      catch{return {error:"Could not encrypt KYC document number. Existing client information is unchanged."};}
    }
  }
  const documentUploads = [
    { field: "customer_photo", column: "customer_photo_key", kind: "photo" },
    { field: "nid_photo", column: "nid_photo_key", kind: "nid" },
    { field: "registration_form_photo", column: "registration_form_photo_key", kind: "registration" }
  ];
  const newDocumentKeys: string[] = [];
  const documentChanges: Record<string,string> = {};
  for (const item of documentUploads) {
    const file = form.get(item.field);
    if (!(file instanceof File) || file.size === 0) continue;
    if (!bucket) return { error: "Customer document storage is not configured. Please contact the system administrator." };
    if (file.size > 5 * 1024 * 1024) return { error: "Each customer image must be 5 MB or smaller." };
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return { error: "Only JPG, PNG or WebP images are allowed." };
    const key = `customers/${id}/${crypto.randomUUID()}-${item.kind}`;
    try {
      await bucket.put(key, file.stream(), { httpMetadata: { contentType: file.type, cacheControl: "private, no-store" } });
      newDocumentKeys.push(key);
      documentChanges[item.column] = key;
    } catch {
      await Promise.all(newDocumentKeys.map(k => bucket.delete(k).catch(() => undefined)));
      return { error: "Could not upload customer document. Please try again." };
    }
  }

  let kycObjectKey:string|null=null;
  if(hasKycImage && kycFile instanceof File && bucket){
    kycObjectKey="customers/kyc/"+crypto.randomUUID()+"-"+kycKind+".webp";
    try{
      await bucket.put(kycObjectKey,kycFile.stream(),{httpMetadata:{contentType:"image/webp",cacheControl:"private, no-store"}});
      newDocumentKeys.push(kycObjectKey);
    }catch{
      return {error:"Could not save the new KYC image. Previous documents remain unchanged."};
    }
  }

  const changes: Record<string,{from:unknown,to:unknown}> = {};
  for (const key of editable) {
    const next = key === "package_id" || key === "box_id" ? (input[key] ? Number(input[key]) : null) : (input[key] || null);
    const old = current[key] ?? null;
    if (String(old ?? "") !== String(next ?? "")) changes[key] = { from: old, to: next };
  }
  if (String(current.monthly_bill ?? 0) !== String(monthlyBill)) changes.monthly_bill = { from: Number(current.monthly_bill || 0), to: monthlyBill };
  if (String(current.latitude ?? "") !== String(latitude ?? "")) changes.latitude = { from: current.latitude ?? null, to: latitude };
  if (String(current.longitude ?? "") !== String(longitude ?? "")) changes.longitude = { from: current.longitude ?? null, to: longitude };
  if (encryptedNid) changes.nid_number = { from: current.nid_number_ciphertext ? "[encrypted value]" : null, to: "[updated encrypted value]" };
  for (const column of Object.keys(documentChanges)) changes[column] = { from: current[column] ? "[existing file]" : null, to: "[new file uploaded]" };
  if(kycObjectKey)changes.kyc_document={from:"[previous KYC documents preserved]",to:"[new private "+kycKind+" document archived]" };
  const nextVip = form.get("is_vip") === "1" ? 1 : 0;
  if (Number(current.is_vip || 0) !== nextVip) changes.is_vip = { from: Number(current.is_vip || 0), to: nextVip };
  if (Object.keys(changes).length === 0 && !encryptedSecret && !encryptedNid) return redirect(`/customers/${id}`);

  const profileColumns = editable.filter((key) => !["package_id","box_id"].includes(key));
  const profileValues = profileColumns.map((key) => input[key] || null);
  const assignments = profileColumns.map((key) => `${key}=?`).join(",");
  await db.batch([
    db.prepare(`UPDATE customers SET ${assignments},package_id=?,monthly_bill=?,box_id=?,latitude=?,longitude=?,nid_number=CASE WHEN ? IS NOT NULL THEN NULL ELSE nid_number END,nid_number_ciphertext=COALESCE(?,nid_number_ciphertext),pppoe_secret_ciphertext=COALESCE(?,pppoe_secret_ciphertext),customer_photo_key=COALESCE(?,customer_photo_key),nid_photo_key=COALESCE(?,nid_photo_key),registration_form_photo_key=COALESCE(?,registration_form_photo_key),is_vip=?,updated_at=datetime('now') WHERE id=?`)
      .bind(...profileValues,packageId,monthlyBill,boxId,latitude,longitude,encryptedNid,encryptedNid,encryptedSecret,documentChanges.customer_photo_key ?? null,documentChanges.nid_photo_key ?? null,documentChanges.registration_form_photo_key ?? null,nextVip,id),
    db.prepare("INSERT INTO customer_audit_logs (customer_id,action,changes_json) VALUES (?,'profile_updated',?)")
      .bind(id,JSON.stringify(changes)),
    ...(current.status !== "left" && input.status === "left" ? [db.prepare("INSERT INTO customer_left_history(customer_id,left_at,assigned_staff_id) SELECT ?,datetime('now'),(SELECT id FROM staff WHERE name=? LIMIT 1) WHERE NOT EXISTS(SELECT 1 FROM customer_left_history h WHERE h.customer_id=? AND h.recovery_status='nonrecovered')").bind(id,assignedNames[0] || "",id)] : []),
    ...(current.status === "left" && input.status === "active" ? [db.prepare("UPDATE customer_left_history SET recovery_status='recovered',recovered_at=datetime('now'),recovered_by_staff_id=?,updated_at=datetime('now') WHERE customer_id=? AND recovery_status='nonrecovered'").bind(editorSession?.staffId ?? null,id)] : []),
    ...(encryptedSecret ? [db.prepare("INSERT INTO customer_secret_audit_logs (customer_id,action) VALUES (?,?)").bind(id,current.pppoe_secret_ciphertext ? "secret_changed" : "secret_set")] : []),
    ...(encryptedNid ? [db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind((await getStaffSession(env, request))?.staffId ?? null,"customer.nid.updated","customers","customer",String(id),JSON.stringify({updated:true}))] : []),
    ...(kycObjectKey&&hasKycImage&&kycFile instanceof File?[
      db.prepare("INSERT INTO customer_kyc_documents(customer_id,document_type,object_key,content_type,size_bytes,document_number_ciphertext,reviewed_by_staff_id) VALUES(?,?,?,?,?,?,?)")
       .bind(id,kycKind,kycObjectKey,"image/webp",kycFile.size,kycNumberCiphertext,editorSession.staffId),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
       .bind(editorSession.staffId,"customer.kyc.document.added","customers","customer",String(id),JSON.stringify({document_type:kycKind,private:true,history_preserved:true}))
    ]:[]),
    // Preserve previous R2 files and their private references before switching current document.
    ...documentUploads.filter(item=>documentChanges[item.column]&&current[item.column]).map(item=>
      db.prepare("INSERT OR IGNORE INTO customer_document_history(customer_id,document_kind,object_key,replaced_by_staff_id) VALUES(?,?,?,?)")
       .bind(id,item.kind,String(current[item.column]),editorSession?.staffId??null))
  ]);
  // Never delete prior customer / KYC documents. Old objects stay privately in R2,
  // with an append-only record in customer_document_history for auditable recovery.
  return redirect(`/customers/${id}?tab=logs`);
}

const field: React.CSSProperties = { display:"grid",gap:6,fontSize:12,color:"#475569" };
const control: React.CSSProperties = { width:"100%",boxSizing:"border-box",padding:10,border:"1px solid #cbd5e1",borderRadius:7,fontSize:14,background:"#fff" };
function CustomerMapPicker({initialLatitude,initialLongitude}:any) {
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
      } catch { if (mapElement.current) mapElement.current.textContent="Saved customer location map could not be loaded."; }
    };
    void loadMap();
    return () => { cancelled=true; };
  },[initialLatitude,initialLongitude]);
  return <div className="full" style={{gridColumn:"1/-1",display:"grid",gap:8}}>
    <strong style={{fontSize:12,color:"#334155"}}>Saved Customer Location Map</strong>
    <div ref={mapElement} style={{height:280,width:"100%",borderRadius:12,border:"1px solid #cbd5e1",background:"#e2e8f0",display:"grid",placeItems:"center"}}>{initialLatitude == null || initialLongitude == null ? "এখনও কোনো সংরক্ষিত Customer Location নেই।" : "Saved customer location loading…"}</div>
    <small style={{fontSize:12,color:"#64748b"}}>Map-এ বর্তমান সংরক্ষিত Location দেখা যায়। নিচের Latitude ও Longitude ঘর সম্পাদনা করে Save করলে নতুন স্থানটি audit history-সহ সংরক্ষিত হবে।</small>
  </div>;
}
function PppoeSecretField(){ return <label style={field}>PPPoE Secret / Password<input name="pppoe_secret" type="text" autoComplete="new-password" maxLength={256} placeholder="Enter new password; leave blank to keep current secret" style={control}/><small style={{color:"#64748b"}}>Password is visible while entering. Leave blank to retain the saved password.</small></label>; }
function Input({label,name,value,type="text",required=false,placeholder="",multiline=false,step}:any) {
  return <label style={field}>{label}{multiline
    ? <textarea name={name} defaultValue={value??""} placeholder={placeholder} rows={3} style={{...control,borderRadius:10,resize:"vertical"}}/>
    : <input style={control} name={name} type={type} step={step} defaultValue={value??""} required={required} placeholder={placeholder}/>}
  </label>;
}
function Section({title,children,columns=3}:any) {
  return <section style={{gridColumn:"1/-1",border:"1px solid #e2e8f0",borderRadius:10,overflow:"hidden",marginBottom:4}}>
    <h2 style={{margin:0,padding:"11px 14px",background:"#21465e",color:"#fff",fontSize:14}}>{title}</h2>
    <div className="edit-grid" style={{padding:14,display:"grid",gridTemplateColumns:`repeat(${columns},minmax(0,1fr))`,gap:12}}>{children}</div>
  </section>;
}
function SelectField({label,name,value,children}:any) {
  return <label style={field}>{label}<select name={name} defaultValue={value??""} style={control}>{children}</select></label>;
}
export default function EditCustomerPage() {
  const { t } = useUiLanguage();
  const {customer:c,packages,boxes,zones,subZones,staff,selectedZoneId,selectedSubZoneId,existingPppoeSecret,canViewSensitiveDocuments,canToggle,canInternet,kycDocuments,canArchiveKyc}=useLoaderData<typeof loader>();
  const result=useActionData<typeof action>();
  const secretFetcher=useFetcher<typeof action>();
  const kycArchiveFetcher=useFetcher<typeof action>();
  const [zoneId,setZoneId]=useState(String(selectedZoneId??""));
  const [subZoneId,setSubZoneId]=useState(String(selectedSubZoneId??""));
  const [monthlyBill,setMonthlyBill]=useState(String(c.monthly_bill??0));
  const [kycBusy,setKycBusy]=useState(false);
  const filteredSubZones=(subZones as any[]).filter((x:any)=>String(x.parent_id)===zoneId);
  const filteredBoxes=(boxes as any[]).filter((x:any)=>String(x.sub_zone_id)===subZoneId);
  return <main style={{maxWidth:1180,margin:"0 auto",padding:"8px 10px 30px",color:"#243448"}}>
    <style>{".edit-grid>*{min-width:0}@media(max-width:700px){.edit-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important}}@media(max-width:430px){.edit-grid{grid-template-columns:1fr!important}}"}</style>
    <Link to={"/customers/"+c.id} style={{color:"#941b81",fontSize:13}}>← Back to Profile</Link>
    <h1 style={{fontSize:23,margin:"12px 0 4px"}}>{t("Edit Customer")}</h1><CustomerStatusToggle id={Number(c.id)} status={c.status} allowed={canToggle}/> {canInternet?<><CustomerConnectionControl customerId={Number(c.id)} observedStatus={c.connection_status}/><ConnectionDuration status={c.connection_status} since={c.connection_status==="online"?c.online_since:c.offline_since}/></>:null}
    <p style={{fontSize:12,color:"#64748b",marginBottom:18}}>New Customer-এর মতো Personal, Contact, Network ও Service Information এখানে সম্পাদনা করা যাবে। Balance, payment history ও invoice amount এই ফর্মে পরিবর্তন করা যাবে না।</p>
    <Form method="post" encType="multipart/form-data" onSubmit={e=>{if(kycBusy)e.preventDefault();}} style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:14,display:"grid",gap:12}}>
      {result?.error&&<div role="alert" style={{background:"#fee2e2",color:"#991b1b",padding:10,borderRadius:7}}>{result.error}</div>}
      <Section title="Personal Information">
        <Input label="Customer Name" name="name" value={c.name} required/>
        <Input label="Occupation" name="occupation" value={c.occupation}/>
        <Input label="Remarks / Special Note" name="special_note" value={c.special_note} multiline/>
        <Input label="National ID Number (enter only to replace; encrypted at rest)" name="nid_number" placeholder="Leave blank to keep existing NID"/>
        <Input label="Registration Form No." name="registration_form_no" value={c.registration_form_no}/>
        <SelectField label="Gender" name="gender" value={c.gender}><option value="">Select</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option></SelectField>
        <Input label="Date of Birth" name="date_of_birth" value={c.date_of_birth} type="date"/>
        <Input label="Father's Name" name="father_name" value={c.father_name}/>
        <Input label="Mother's Name" name="mother_name" value={c.mother_name}/>
        <div style={field}><Input label={c.customer_photo_key ? "Replace Customer Photo (JPG/PNG/WebP, max 5 MB)" : "Customer Photo (JPG/PNG/WebP, max 5 MB)"} name="customer_photo" type="file"/>{c.customer_photo_key&&<a href={`/api/customer-documents/${c.id}/photo`} target="_blank" rel="noreferrer" style={{fontSize:12,color:"#941b81"}}>View current customer photo</a>}</div>
        <div style={field}><Input label={c.nid_photo_key ? "Replace NID Photo (JPG/PNG/WebP, max 5 MB)" : "NID Photo (JPG/PNG/WebP, max 5 MB)"} name="nid_photo" type="file"/>{c.nid_photo_key&&(canViewSensitiveDocuments?<a href={`/api/customer-documents/${c.id}/nid`} target="_blank" rel="noreferrer" style={{fontSize:12,color:"#941b81"}}>View current NID document</a>:<small>Saved NID document · NID view permission required</small>)}</div>
        <div style={field}><Input label={c.registration_form_photo_key ? "Replace Registration Form Picture (JPG/PNG/WebP, max 5 MB)" : "Registration Form Picture (JPG/PNG/WebP, max 5 MB)"} name="registration_form_photo" type="file"/>{c.registration_form_photo_key&&(canViewSensitiveDocuments?<a href={`/api/customer-documents/${c.id}/registration`} target="_blank" rel="noreferrer" style={{fontSize:12,color:"#941b81"}}>View current registration form</a>:<small>Saved registration form · NID view permission required</small>)}</div>
        <div style={{gridColumn:"1/-1"}}><CustomerKycOcr onBusyChange={setKycBusy} allowUpdatingExisting/></div>
      </Section>
      <Section title="Contact Information">
        <CustomerMapPicker initialLatitude={c.latitude} initialLongitude={c.longitude}/>
        <Input label="Map Latitude" name="latitude" value={c.latitude} type="number" step="any" placeholder="e.g. 23.8103"/>
        <Input label="Map Longitude" name="longitude" value={c.longitude} type="number" step="any" placeholder="e.g. 90.4125"/>
        <Input label="Mobile Number" name="mobile_number" value={c.mobile_number}/>
        <Input label="Phone Number" name="phone" value={c.phone} required/>
        <Input label="Email Address" name="email" value={c.email} type="email"/>
        <Input label="District" name="district" value={c.district}/>
        <Input label="Upazila / Thana" name="upazila" value={c.upazila}/>
        <Input label="Road Number" name="road_number" value={c.road_number}/>
        <Input label="House Number" name="house_number" value={c.house_number}/>
        <Input label="Facebook URL" name="facebook_url" value={c.facebook_url}/>
        <Input label="LinkedIn URL" name="linkedin_url" value={c.linkedin_url}/>
        <Input label="Twitter URL" name="twitter_url" value={c.twitter_url}/>
        <Input label="Present Address" name="present_address" value={c.present_address} multiline/>
        <label style={{...field,display:"flex",alignItems:"center",gap:8}}><input type="checkbox" name="same_as_present" value="1"/> Same as Present Address (copy it when saved)</label>
        <Input label="Permanent Address" name="permanent_address" value={c.permanent_address} multiline/>
        <Input label="Address (legacy)" name="address" value={c.address} multiline/>
      </Section>
      <Section title="Network & Product Information">
        <Input label="Server" name="server_name" value={c.server_name}/>
        <SelectField label="Protocol Type" name="protocol_type" value={String(c.protocol_type||"").toLowerCase()}><option value="">Select Protocol</option>{c.protocol_type && !["pppoe","ipoe","static-ip","hotspot","dhcp"].includes(String(c.protocol_type).toLowerCase()) && <option value={String(c.protocol_type).toLowerCase()}>{c.protocol_type} (current)</option>}<option value="pppoe">PPPoE</option><option value="ipoe">IPoE</option><option value="static-ip">Static IP</option><option value="hotspot">Hotspot</option><option value="dhcp">DHCP</option></SelectField>
        <label style={field}>{t("Zone")}<select value={zoneId} onChange={e=>{setZoneId(e.target.value);setSubZoneId("");}} style={control}><option value="">Select Zone</option>{(zones as any[]).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label style={field}>{t("Sub Zone")}<select value={subZoneId} onChange={e=>setSubZoneId(e.target.value)} style={control}><option value="">Select Sub Zone</option>{filteredSubZones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label style={field}>Box<select name="box_id" defaultValue={c.box_id??""} style={control}><option value="">{t("Unassigned")}</option>{filteredBoxes.map((b:any)=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <SelectField label="Connection Type" name="connection_type" value={c.connection_type}><option value="">Select</option>{c.connection_type && !["Optical Fiber","Fiber","UTP","Wireless","Ethernet","Other"].includes(String(c.connection_type)) && <option value={c.connection_type}>{c.connection_type} (current)</option>}<option>Optical Fiber</option><option>Fiber</option><option>UTP</option><option>Wireless</option><option>Ethernet</option><option>Other</option></SelectField>
        <Input label="Cable Requirement (Meter)" name="cable_requirement_m" value={c.cable_requirement_m} type="number"/>
        <Input label="MikroTik / RADIUS Profile" name="mikrotik_profile" value={c.mikrotik_profile} placeholder="Router profile name"/>
        <Input label="Fiber Code" name="fiber_code" value={c.fiber_code}/>
        <Input label="Number of Core" name="core_number" value={c.core_number}/>
        <Input label="Core Color" name="core_color" value={c.core_color}/>
        <Input label="Device" name="device_type" value={c.device_type}/>
        <Input label="Device MAC / Serial No." name="device_serial" value={c.device_serial}/>
        <Input label="Vendor" name="vendor" value={c.vendor}/>
        <Input label="Purchase Date" name="purchase_date" value={c.purchase_date} type="date"/>
      </Section>
      <Section title="Service Information" columns={5}>
        <Input label="Customer Code *" name="client_code" value={c.client_code} required/>
        <Input label="Username / IP *" name="username" value={c.username} required/>
        <label style={field}>PPPoE Password *<input name="pppoe_secret" type="text" required={!existingPppoeSecret} autoComplete="off" maxLength={256} defaultValue={existingPppoeSecret} placeholder="PPPoE password" style={control}/></label>
        <label style={field}>Package *<select name="package_id" defaultValue={c.package_id??""} required style={control} onChange={(event)=>{const selected=(packages as any[]).find((p:any)=>String(p.id)===event.target.value);if(selected)setMonthlyBill(String(selected.price??0));}}><option value="">No package</option>{(packages as any[]).map((p:any)=><option key={p.id} value={p.id}>{p.name} · {p.speed_mbps} Mbps · ৳{p.price}</option>)}</select></label>
        <label style={field}>Monthly Bill (৳)<input name="monthly_bill" type="number" min="0" max="10000000" step="0.01" value={monthlyBill} onChange={(event)=>setMonthlyBill(event.target.value)} style={control}/></label>
        <SelectField label="Profile *" name="client_profile" value={c.client_profile} required><option value="">Select Profile</option><option>Home</option><option>Corporate</option><option>SME</option><option>Reseller</option></SelectField>
        <SelectField label="Client Type *" name="client_type" value={c.client_type} required><option value="">Select Type</option>{c.client_type && !["Regular","Home","Corporate","VIP","Free"].includes(String(c.client_type)) && <option value={c.client_type}>{c.client_type} (current)</option>}<option>Regular</option><option>Home</option><option>Corporate</option><option>VIP</option><option>Free</option></SelectField>
        <SelectField label="Customer Status" name="status" value={c.status}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="left">{t("Left")}</option><option value="blocked">{t("Blocked")}</option></SelectField>
        <SelectField label="Billing Status *" name="billing_status" value={c.billing_status} required><option value="pending">{t("Pending")}</option><option value="active">{t("Active")}</option><option value="waived">Waived</option><option value="suspended">Suspended</option></SelectField>
        <Input label="Joining Date *" name="connection_date" value={c.connection_date} type="date" required/>
        <Input label="Expire Date *" name="expire_date" value={c.expire_date} type="date" required/>
        <Input label="Reference By" name="reference_by" value={c.reference_by}/>
        <label style={field}>Connected By (select up to 10)<select name="connected_by" multiple defaultValue={selectedStaffNames(c.connected_by)} size={Math.min(5,Math.max(3,(staff as any[]).length))} style={{...control,minHeight:105}}>{selectedStaffNames(c.connected_by).filter((name:string)=>!(staff as any[]).some((s:any)=>s.name===name)).map((name:string)=><option key={`old-connected-${name}`} value={name}>{name} (inactive)</option>)}{(staff as any[]).map((s:any)=><option key={s.id} value={s.name}>{s.name}</option>)}</select><small>Select multiple employees with Ctrl or Cmd.</small></label>
        <label style={field}>Assign To * (select up to 10)<select name="assigned_to" multiple required defaultValue={selectedStaffNames(c.assigned_to)} size={Math.min(5,Math.max(3,(staff as any[]).length))} style={{...control,minHeight:105}}>{selectedStaffNames(c.assigned_to).filter((name:string)=>!(staff as any[]).some((s:any)=>s.name===name)).map((name:string)=><option key={`old-assigned-${name}`} value={name}>{name} (inactive)</option>)}{(staff as any[]).map((s:any)=><option key={s.id} value={s.name}>{s.name}</option>)}</select><small>Select multiple employees with Ctrl or Cmd.</small></label>
        <Input label="Affiliate ID" name="affiliate_id" value={c.affiliate_id}/>
        <label style={{...field,display:"flex",alignItems:"center",gap:8}}><input type="checkbox" name="is_vip" value="1" defaultChecked={!!c.is_vip}/> VIP Client</label>
      </Section>
      <div style={{display:"flex",justifyContent:"flex-end",gap:9,marginTop:8}}><Link to={"/customers/"+c.id} style={{padding:"10px 16px",border:"1px solid #cbd5e1",borderRadius:7}}>Cancel</Link><button type="submit" disabled={kycBusy} style={{padding:"10px 18px",background:"#21465e",color:"#fff",border:0,borderRadius:7,fontWeight:700,opacity:kycBusy?.6:1}}>{kycBusy?"Processing KYC…":"Save Changes"}</button></div>
    </Form>
    {(kycDocuments.length>0||canArchiveKyc)&&<section style={{border:"1px solid #cbd5e1",borderRadius:12,padding:16,marginTop:16,display:"grid",gap:12,background:"#fff"}}>
      <h2 style={{margin:0,fontSize:18}}>KYC Document History</h2>
      <p style={{margin:0,fontSize:13,color:"#475569"}}>Each saved scan stays in private storage. Admin or staff with customers.kyc.delete may Archive (soft-delete) or Restore a document; the original file and audit history are never erased by this action.</p>
      {kycArchiveFetcher.data?.error&&<p role="alert" style={{color:"#b91c1c"}}>{kycArchiveFetcher.data.error}</p>}
      {kycArchiveFetcher.data?.success&&<p role="status" style={{color:"#166534"}}>KYC document status updated. The original photo remains stored.</p>}
      {kycDocuments.length===0?<p>No scanned KYC documents on record.</p>:kycDocuments.map(doc=>
        <div key={doc.id} style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"center",justifyContent:"space-between",padding:"11px 0",borderBottom:"1px solid #e2e8f0"}}>
          <div style={{display:"grid",gap:3,fontSize:13}}>
            <strong>{doc.document_type.replaceAll("_"," ")} · {doc.is_archived?"Archived":"Active"}</strong>
            <small>{doc.created_at} · {Math.round(doc.size_bytes/1024)} KB · Document #{doc.id}</small>
          </div>
          <div style={{display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}>
            <a href={`/api/customer-kyc-documents/${doc.id}`} target="_blank" rel="noreferrer" style={{color:"#21465e"}}>View Photo</a>
            {canArchiveKyc&&<kycArchiveFetcher.Form method="post">
              <input type="hidden" name="intent" value={doc.is_archived?"restore-kyc-document":"archive-kyc-document"}/>
              <input type="hidden" name="kyc_document_id" value={doc.id}/>
              <button type="submit" disabled={kycArchiveFetcher.state!=="idle"} style={{padding:"8px 12px",borderRadius:8,border:"1px solid #cbd5e1",background:"#fff",color:doc.is_archived?"#166534":"#92400e",fontWeight:650,cursor:"pointer"}}>{doc.is_archived?"Restore":"Archive / Delete"}</button>
            </kycArchiveFetcher.Form>}
          </div>
        </div>
      )}
    </section>}
  </main>;
}
