import { useUiLanguage } from "../lib/use-ui-language";
import { Form, Link, redirect, useLoaderData, useActionData, useFetcher } from "react-router";
import { useEffect, useRef, useState } from "react";
import CustomerKycOcr from "../components/CustomerKycOcr";
import CustomerNidDocuments from "../components/CustomerNidDocuments";
import CustomerOnboardingExtras from "../components/CustomerOnboardingExtras";
import CustomerMacScanner from "../components/CustomerMacScanner";
import { encryptNid } from "../lib/nid-encryption.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { createCustomer } from "../lib/db";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { nidBackHistoryStatement, validateCustomerImageUploads } from "../lib/customer-documents.server";
import { getCustomerOtpSecret, normalizeBangladeshMobile, releaseReservedCustomerOtp, reserveVerifiedCustomerOtp } from "../lib/customer-onboarding-otp.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const [pkg, zoneRows, subZoneRows, boxRows, configRows] = await Promise.all([
    env.DB.prepare("SELECT id,name,speed_mbps,price FROM packages WHERE is_active=1 ORDER BY price ASC").all(),
    env.DB.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all(),
    env.DB.prepare("SELECT id,name,parent_id FROM config_options WHERE category='sub-zone' AND status='active' ORDER BY name").all(),
    env.DB.prepare("SELECT id,name,parent_id FROM config_options WHERE category='box' AND status='active' ORDER BY name").all(),
    env.DB.prepare("SELECT category,name,code FROM config_options WHERE category IN ('billing-status','client-type','connection-type') AND status='active' ORDER BY name").all()
  ]);
  const session = await getStaffSession(env as AuthEnv, request);
  const canManageLocations = !!session && (session.role === "admin" || session.role === "super_admin");
  return { packages:pkg.results, zones:zoneRows.results, subZones:subZoneRows.results, boxes:boxRows.results, configOptions:configRows.results, canManageLocations };
}

export async function action({ context, request }: ActionFunctionArgs) {
  const form = await request.formData();
  const intent = String(form.get("intent") || "create");
  const locationEnv = context.cloudflare.env as Env;
  if (intent === "quick-add-location") {
    if (!isSameOrigin(request)) return Response.json({error:"Invalid request origin."},{status:403});
    const session = await getStaffSession(locationEnv as AuthEnv, request);
    if (!session || (session.role !== "admin" && session.role !== "super_admin")) {
      return Response.json({error:"Only Admin or Super Admin can create locations."},{status:403});
    }
    const category = String(form.get("category") || "");
    const name = String(form.get("location_name") || "").trim().slice(0,120);
    const rawParent = String(form.get("parent_id") || "");
    const parentId = rawParent ? Number(rawParent) : null;
    if (!["zone","sub-zone","box"].includes(category) || !name) {
      return Response.json({error:"Choose a valid location type and enter its name."},{status:400});
    }
    if (category === "zone" && parentId !== null) return Response.json({error:"Zone cannot have a parent."},{status:400});
    if (category !== "zone") {
      const parentCategory = category === "sub-zone" ? "zone" : "sub-zone";
      if (!parentId || !Number.isSafeInteger(parentId) || parentId < 1) return Response.json({error:"Select the parent location first."},{status:400});
      const parent = await locationEnv.DB.prepare("SELECT id FROM config_options WHERE id=? AND category=? AND status='active'").bind(parentId,parentCategory).first();
      if (!parent) return Response.json({error:"Selected parent is invalid or inactive."},{status:400});
    }
    const duplicate = await locationEnv.DB.prepare(
      "SELECT id FROM config_options WHERE category=? AND lower(trim(name))=lower(trim(?)) AND COALESCE(parent_id,0)=COALESCE(?,0) LIMIT 1"
    ).bind(category,name,parentId).first();
    if (duplicate) return Response.json({error:"This location already exists under the selected parent."},{status:409});
    let createdZoneId = 0;
    try {
      if (category === "zone") {
        const duplicateZone = await locationEnv.DB.prepare("SELECT id FROM zones WHERE lower(trim(name))=lower(trim(?)) LIMIT 1").bind(name).first();
        if (duplicateZone) return Response.json({error:"This Zone already exists."},{status:409});
        const zone = await locationEnv.DB.prepare("INSERT INTO zones(name,status) VALUES(?,'active')").bind(name).run();
        createdZoneId = Number(zone.meta?.last_row_id || 0);
        if (!Number.isSafeInteger(createdZoneId) || createdZoneId < 1) throw new Error("Zone ID was not returned.");
        await locationEnv.DB.batch([
          locationEnv.DB.prepare("INSERT INTO config_options(category,name,status,parent_id,operational_id) VALUES('zone',?,'active',NULL,?)").bind(name,createdZoneId),
          locationEnv.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,after_json) VALUES(?,'location_created','configuration','zone',?)").bind(session.staffId,JSON.stringify({name}))
        ]);
      } else {
        await locationEnv.DB.batch([
          locationEnv.DB.prepare("INSERT INTO config_options(category,name,status,parent_id) VALUES(?,?,'active',?)").bind(category,name,parentId),
          locationEnv.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,after_json) VALUES(?,'location_created','configuration',?,?)").bind(session.staffId,category,JSON.stringify({name,parentId}))
        ]);
      }
      return redirect(new URL("/customers/new",request.url).toString());
    } catch {
      if (createdZoneId) {
        try { await locationEnv.DB.prepare("DELETE FROM zones WHERE id=? AND NOT EXISTS (SELECT 1 FROM config_options WHERE operational_id=?)").bind(createdZoneId,createdZoneId).run(); } catch {}
      }
      return Response.json({error:"Could not add location. Check whether the name already exists."},{status:409});
    }
  }
  const input = Object.fromEntries(form.entries()) as Record<string, unknown>;
  // Only this action may assign private object references after a validated
  // upload. A submitted text field must not point a client at somebody else's image.
  for (const key of ["customer_photo_key", "nid_photo_key", "registration_form_photo_key"]) delete input[key];
  const env = context.cloudflare.env as Env & { PPPOE_ENCRYPTION_KEY?: string; NID_ENCRYPTION_KEY?: string; CUSTOMER_OTP_SECRET?: string; CUSTOMER_DOCUMENTS?: R2Bucket };
  if (!isSameOrigin(request)) return { error: "Invalid request origin." };
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session || !hasPermission(session, "customers.create")) return { error: "Customer create permission required." };
  const bucket = env.CUSTOMER_DOCUMENTS;
  const uploaded: string[] = [];
  let customerCreated = false;
  let customerCreateAttempted = false;
  const paperlessEkyc = String(form.get("onboarding_ekyc") || "") === "1";
  const onboardingType = String(form.get("onboarding_type") || "");
  let consentText = "";
  let termsVersion = "";
  let otpReservation: { challengeId: string; phoneHash: string } | null = null;
  let signatureBytes: Uint8Array | null = null;
  const nidBackFile = form.get("nid_back_photo");
  const hasNidBackImage = nidBackFile instanceof File && nidBackFile.size > 0;
  let nidBackObjectKey: string | null = null;
  const files = [{ file: form.get("customer_photo"), kind: "photo", field: "customer_photo_key" }, { file: form.get("nid_photo"), kind: "nid", field: "nid_photo_key" }, { file: form.get("registration_form_photo"), kind: "registration", field: "registration_form_photo_key" }];
  try {
    // Validate the complete selection before creating a client or uploading either side.
    await validateCustomerImageUploads([...files.map(item => item.file), nidBackFile]);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Invalid customer image." };
  }
  if ((hasNidBackImage || files.some(item => item.file instanceof File && item.file.size > 0)) && !bucket) {
    return { error: "Customer document storage is not configured. Please contact the system administrator." };
  }
  if (hasNidBackImage) {
    try { await env.DB.prepare("SELECT id FROM customer_document_history LIMIT 0").all(); }
    catch { return { error: "NID back history storage is unavailable; the customer was not created." }; }
  }
  if (paperlessEkyc) {
    if (onboardingType !== "home" && onboardingType !== "corporate_sme") return { error: "Choose Home User or Corporate / SME." };
    if (String(form.get("onboarding_consent") || "") !== "1") return { error: "Customer consent is required for paperless e-KYC." };
    try {
      const terms = await env.DB.prepare("SELECT version,body FROM customer_service_terms WHERE active=1 LIMIT 1")
        .first<{version:string;body:string}>();
      if (!terms) return { error: "Publish approved JupiterBD service terms before saving signed e-KYC." };
      termsVersion = terms.version;
      if (String(form.get("onboarding_terms_version") || "") !== termsVersion) return { error: "Service terms changed or were not loaded. Review the current version and try again." };
      consentText = "The customer confirms that the supplied information is accurate, has reviewed and agrees to JupiterBD service terms version " +
        termsVersion + ":\n\n" + terms.body + "\n\nThe customer consents to processing the details for ISP onboarding.";
    } catch {
      return { error: "The add-only service terms migration is not installed; the customer was not created." };
    }
    const signatureData = String(form.get("onboarding_signature") || "");
    if (signatureData.length > 140000) return { error: "Signature image must be no larger than 100 KB." };
    const encodedSignature = signatureData.match(/^data:image\/webp;base64,([A-Za-z0-9+/=]+)$/);
    if (!encodedSignature) return { error: "Capture the customer's signature before saving paperless e-KYC." };
    try {
      const binary = atob(encodedSignature[1]);
      if (!binary.length || binary.length > 102400) return { error: "Signature must be a WebP image no larger than 100 KB." };
      signatureBytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    } catch {
      return { error: "The signature image could not be read. Please sign again." };
    }
    if (!bucket) return { error: "Private signature storage is unavailable; the customer was not created." };
    try { await env.DB.prepare("SELECT id FROM customer_onboarding_consents LIMIT 0").all(); }
    catch { return { error: "The e-KYC consent migration is not installed; the customer was not created." }; }
  }
  const docTypes = new Set(["nid_smart","nid_old","birth_certificate","passport","driving_license"]);
  const extendedDocTypes = new Set(["student_id","trade_license","tin_certificate"]);
  const kycFile=form.get("kyc_document_image");
  const kycKind=String(form.get("kyc_document_type")||"");
  const hasKycImage=kycFile instanceof File&&kycFile.size>0;
  const usesExtendedKycTable=extendedDocTypes.has(kycKind);
  const kycTable=usesExtendedKycTable?"customer_kyc_extended_documents":"customer_kyc_documents";
  // Verify the right additive table before creating a customer or uploading files.
  if(hasKycImage){
    if(!docTypes.has(kycKind)&&!usesExtendedKycTable)return {error:"Please select a valid KYC document type."};
    if(!bucket)return {error:"Private KYC document storage is unavailable."};
    if(kycFile.size>102400||kycFile.type!=="image/webp")return {error:"KYC document must be a WebP image no larger than 100 KB."};
    try{await env.DB.prepare(`SELECT id FROM ${kycTable} LIMIT 0`).all();}
    catch{return {error:"KYC storage migration is not installed yet; existing client data remains unchanged."};}
  }
  try {
    // The authenticated create permission and complete file selection were checked above.
    if (paperlessEkyc) {
      const secret = getCustomerOtpSecret(env);
      const phone = normalizeBangladeshMobile(String(form.get("phone") || ""));
      if (!secret || !phone) throw new Error("A configured OTP signing secret and valid customer phone are required.");
      otpReservation = await reserveVerifiedCustomerOtp(
        env.DB,
        String(form.get("onboarding_otp_challenge_id") || ""),
        phone,
        session.staffId,
        secret
      );
      if (!otpReservation) throw new Error("Verify a fresh SMS OTP for this exact phone number before saving signed e-KYC.");
    }
    for (const item of files) {
      if (!(item.file instanceof File) || item.file.size === 0) continue;
      const key = "customers/pending/" + crypto.randomUUID() + "-" + item.kind;
      await bucket!.put(key, item.file.stream(), { httpMetadata: { contentType: item.file.type, cacheControl: "private, no-store" } });
      uploaded.push(key); input[item.field] = key;
    }
    if (hasNidBackImage && nidBackFile instanceof File) {
      nidBackObjectKey = "customers/pending/" + crypto.randomUUID() + "-nid-back";
      await bucket!.put(nidBackObjectKey, nidBackFile.stream(), { httpMetadata: { contentType: nidBackFile.type, cacheControl: "private, no-store" } });
      uploaded.push(nidBackObjectKey);
    }
    let kycObjectKey:string|null=null;
    let kycNumberCiphertext:string|null=null;
    if(hasKycImage&&kycFile instanceof File){
      const rawNumber=kycKind.startsWith("nid_")?String(form.get("nid_number")||""):String(form.get("kyc_document_number")||"");
      if(rawNumber.trim()){
        if(rawNumber.trim().length>40)throw new Error("Document number must be 40 characters or fewer.");
        kycNumberCiphertext=await encryptNid(rawNumber,env.NID_ENCRYPTION_KEY);
      }
      kycObjectKey="customers/kyc/"+crypto.randomUUID()+"-"+kycKind+".webp";
      await bucket!.put(kycObjectKey,kycFile.stream(),{
       httpMetadata:{contentType:"image/webp",cacheControl:"private, no-store"}
      });
      uploaded.push(kycObjectKey);
    }
    let onboardingSignatureKey: string | null = null;
    if (paperlessEkyc && signatureBytes) {
      onboardingSignatureKey = "customers/consent/pending/" + crypto.randomUUID() + ".webp";
      await bucket!.put(onboardingSignatureKey, signatureBytes, {
        httpMetadata: { contentType: "image/webp", cacheControl: "private, no-store" }
      });
      uploaded.push(onboardingSignatureKey);
    }
    customerCreateAttempted = true;
    const created = await createCustomer(env.DB, input, env.PPPOE_ENCRYPTION_KEY, env.NID_ENCRYPTION_KEY);
    const customerId = Number(created.meta?.last_row_id || 0);
    if (!Number.isSafeInteger(customerId) || customerId < 1) throw new Error("The customer save did not return a valid customer ID.");
    customerCreated = true;
    if (customerId > 0 && nidBackObjectKey) {
      // Append a private back version; the existing front pointer and OCR records stay independent.
      await nidBackHistoryStatement(env.DB, customerId, nidBackObjectKey, session.staffId).run();
    }
    if(customerId>0&&kycObjectKey&&hasKycImage&&kycFile instanceof File){
      // Append-only KYC image record; no previous document or object is changed.
      if(usesExtendedKycTable){
        await env.DB.prepare("INSERT INTO customer_kyc_extended_documents(customer_id,document_type,object_key,content_type,size_bytes,document_number_ciphertext,reviewed_by_staff_id) VALUES(?,?,?,?,?,?,?)")
         .bind(customerId,kycKind,kycObjectKey,"image/webp",kycFile.size,kycNumberCiphertext,session.staffId).run();
      }else{
        await env.DB.prepare("INSERT INTO customer_kyc_documents(customer_id,document_type,object_key,content_type,size_bytes,document_number_ciphertext,reviewed_by_staff_id) VALUES(?,?,?,?,?,?,?)")
         .bind(customerId,kycKind,kycObjectKey,"image/webp",kycFile.size,kycNumberCiphertext,session.staffId).run();
      }
    }
    if (customerId > 0 && paperlessEkyc && onboardingSignatureKey && signatureBytes && otpReservation) {
      const consent = await env.DB.prepare("INSERT INTO customer_onboarding_consents(customer_id,onboarding_type,consent_version,consent_text,signature_object_key,signature_content_type,signature_size_bytes,otp_status,created_by_staff_id) VALUES(?,?,?,?,?,?,?,?,?)")
        .bind(customerId, onboardingType, termsVersion, consentText, onboardingSignatureKey, "image/webp", signatureBytes.length, "not_configured", session.staffId).run();
      const consentId = Number(consent.meta?.last_row_id || 0);
      if (!consentId) throw new Error("The customer was created, but the signed consent record could not be saved.");
      const verification = await env.DB.batch([
        env.DB.prepare("UPDATE customer_onboarding_otp_challenges SET status='consumed',consumed_at=datetime('now') WHERE challenge_id=? AND phone_hash=? AND status='reserved'")
          .bind(otpReservation.challengeId, otpReservation.phoneHash),
        env.DB.prepare("INSERT INTO customer_onboarding_phone_verifications(consent_id,customer_id,challenge_id,phone_hash,verified_at) " +
          "SELECT ?,?,challenge_id,phone_hash,verified_at FROM customer_onboarding_otp_challenges WHERE challenge_id=? AND status='consumed'")
          .bind(consentId, customerId, otpReservation.challengeId)
      ]);
      if (Number(verification[0]?.meta?.changes || 0) !== 1 || Number(verification[1]?.meta?.changes || 0) !== 1) {
        throw new Error("The customer was created, but OTP verification could not be attached to the consent record.");
      }
      otpReservation = null;
    }
    if (customerId > 0) {
      await env.DB.prepare("INSERT INTO customer_audit_logs (customer_id,action,changes_json) VALUES (?, 'customer_created', ?)")
        .bind(customerId, JSON.stringify({ created_by_staff_id: session.staffId, created_by_role: session.role, nid_front_uploaded: Boolean(input.nid_photo_key), nid_back_uploaded: Boolean(nidBackObjectKey) })).run();
    }
    // Newly created PPPoE customers need a RouterOS provisioning command.
    // Reuse the existing outbound agent; do not alter telemetry or billing.
    if (customerId > 0) {
      try {
        const target = await env.DB.prepare(`SELECT COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AS router_id,
          r.connection_mode,c.protocol_type FROM customers c
          LEFT JOIN packages p ON p.id=c.package_id
          LEFT JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AND r.is_active=1
          WHERE c.id=?`).bind(customerId).first<{router_id:number|null;connection_mode:string|null;protocol_type:string|null}>();
        if (target?.connection_mode === "router_agent" && String(target.protocol_type||"").toLowerCase() === "pppoe") {
          await env.DB.prepare("INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,status) VALUES(?,?,'sync','pending')")
            .bind(target.router_id,customerId).run();
        }
      } catch (error) {
        console.error("New PPPoE customer created but router sync enqueue failed", {
          customerId,message:error instanceof Error?error.message:String(error)
        });
        return {error:"Customer created but MikroTik provisioning could not be queued. Do not create a duplicate customer; retry sync from the saved profile."};
      }
    }
    return redirect("/customers");
  } catch (error) {
    // A failed response can follow a committed customer insert. Only clean up
    // before an insert was attempted, so a saved front image is never deleted.
    if (!customerCreateAttempted && otpReservation) await releaseReservedCustomerOtp(env.DB, otpReservation.challengeId).catch(() => undefined);
    if (bucket && !customerCreateAttempted) await Promise.all(uploaded.map(key => bucket.delete(key).catch(() => undefined)));
    const message = error instanceof Error ? error.message : "Customer could not be created";
    return { error: customerCreated ? "The customer was created, but a follow-up record failed. Do not submit again; open the saved customer from Client List and contact an administrator." : customerCreateAttempted ? message + " Check Client List before retrying; the save result could not be confirmed and uploaded documents have been kept." : message };
  }
}

const inputStyle: React.CSSProperties = { width:"100%",minWidth:0,boxSizing:"border-box",padding:"11px 13px",border:"1px solid #d8dce1",borderRadius:7,background:"#fff",fontSize:12,color:"#17233b",minHeight:38,outlineColor:"#2563eb" };
const labelStyle: React.CSSProperties = { display:"grid",gap:6,fontSize:11,color:"#17233b",fontWeight:650,minWidth:0 };
function Field({label,name,type="text",required=false,placeholder="",multiline=false,children}:any) {
  return <label style={labelStyle}><span className="jos-field-caption">{label}{required&&<em aria-hidden="true"> *</em>}</span>
    {children || (multiline ? <textarea name={name} required={required} placeholder={placeholder} rows={3} style={{...inputStyle,borderRadius:12,resize:"vertical",minHeight:76}}/> : <input name={name} type={type} required={required} min={name==="billing_day"?1:undefined} max={name==="billing_day"?31:undefined} placeholder={placeholder} onClick={e=>{if(type==="date") (e.currentTarget as HTMLInputElement).showPicker?.();}} style={inputStyle}/>)}
  </label>;
}
function Section({title,subtitle,children}:any) {
  const sectionIcon = title.startsWith("Personal") ? "♙" : title.startsWith("Contact") ? "♧" : title.startsWith("Network") ? "◉" : "⚙";
  return <section className="new-customer-card" style={{background:"#fff",border:"1px solid #c7d8ef",borderRadius:14,overflow:"hidden",marginBottom:14,boxShadow:"0 5px 18px rgba(37,99,235,.09)"}}>
    <header style={{background:"linear-gradient(90deg,#e8f1ff,#f5f3ff)",color:"#163b72",padding:"13px 18px 9px",display:"flex",alignItems:"center",gap:10}}>
      <span aria-hidden="true" style={{color:"#2563eb",fontSize:22,fontWeight:800}}>{sectionIcon}</span>
      <strong style={{fontSize:15,fontWeight:800}}>{title}</strong>
    </header>
    <div className="registration-grid" style={{padding:"8px 18px 18px",display:"grid",gridTemplateColumns:"repeat(4,minmax(0,1fr))",gap:12}}>{children}</div>
  </section>;
}

function CustomerMapPicker() {
  const { t } = useUiLanguage();
  const mapElement = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const gpsMarkerRef = useRef<any>(null);
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [status, setStatus] = useState("Save করলে GPS থেকে গ্রাহকের Pin স্বয়ংক্রিয়ভাবে বসবে; প্রয়োজনে ম্যাপে ট্যাপ করুন");
  const [gpsPromptOpen, setGpsPromptOpen] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const w = window as any;
    const loadMap = async () => {
      if (!document.getElementById("leaflet-css")) {
        const link = document.createElement("link"); link.id = "leaflet-css"; link.rel = "stylesheet";
        link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; document.head.appendChild(link);
      }
      const ensureScript = () => new Promise<void>((resolve, reject) => {
        if (w.L) return resolve();
        const existing = document.getElementById("leaflet-js") as HTMLScriptElement | null;
        if (existing) { existing.addEventListener("load", () => resolve(), { once:true }); existing.addEventListener("error", () => reject(), { once:true }); return; }
        const script = document.createElement("script"); script.id = "leaflet-js"; script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
        script.onload = () => resolve(); script.onerror = () => reject(); document.body.appendChild(script);
      });
      try {
        await ensureScript();
        if (cancelled || !mapElement.current || mapRef.current) return;
        const map = w.L.map(mapElement.current).setView([23.8103, 90.4125], 12);
        mapRef.current = map;
        w.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom:19, attribution:"&copy; OpenStreetMap contributors" }).addTo(map);
        const placePin = (lat:number, lng:number) => {
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
          if (!markerRef.current) markerRef.current = w.L.marker([lat,lng], {draggable:true}).addTo(map);
          else markerRef.current.setLatLng([lat,lng]);
          markerRef.current.off("dragend");
          markerRef.current.on("dragend", () => { const p=markerRef.current.getLatLng(); setLatitude(p.lat.toFixed(6)); setLongitude(p.lng.toFixed(6)); setStatus("অবস্থান নির্বাচন করা হয়েছে"); });
          setLatitude(lat.toFixed(6)); setLongitude(lng.toFixed(6)); setStatus("অবস্থান নির্বাচন করা হয়েছে");
        };
        map.on("click", (e:any) => placePin(e.latlng.lat,e.latlng.lng));
        (map as any).__placePin = placePin;
        setTimeout(() => map.invalidateSize(), 100);

      } catch { if (!cancelled) setStatus("ম্যাপ লোড হয়নি। ইন্টারনেট সংযোগ পরীক্ষা করুন।"); }
    };
    loadMap();
    return () => { cancelled = true; if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; markerRef.current = null; } };
  }, []);
  const requestGps = () => {
    if (!window.isSecureContext) {
      setStatus("GPS ব্যবহারের জন্য HTTPS প্রয়োজন। নিরাপদ https:// ঠিকানা দিয়ে পেজটি খুলুন।");
      return;
    }
    if (!navigator.geolocation) {
      setStatus("এই ব্রাউজারে Location/GPS সুবিধা নেই। Chrome-এর Location permission ও ফোনের Location চালু করুন।");
      return;
    }
    setStatus("ব্রাউজারের Location permission চাইছি… Allow চাপুন।");
    navigator.geolocation.getCurrentPosition(pos => {
      const lat=pos.coords.latitude, lng=pos.coords.longitude;
      const map=mapRef.current;
      if (map) {
        map.setView([lat,lng],18);
        map.invalidateSize();
        const w = window as any;
        if (!gpsMarkerRef.current) {
          gpsMarkerRef.current = w.L.circleMarker([lat,lng], {radius:9,color:"#ffffff",weight:3,fillColor:"#941b81",fillOpacity:1}).addTo(map);
          gpsMarkerRef.current.bindTooltip("আপনার বর্তমান অবস্থান");
        } else gpsMarkerRef.current.setLatLng([lat,lng]);
        if ((map as any).__placePin) (map as any).__placePin(lat,lng);
        setStatus("GPS অবস্থান পাওয়া গেছে; গ্রাহকের Pin স্বয়ংক্রিয়ভাবে বসানো হয়েছে।");
      } else setStatus("GPS পাওয়া গেছে, কিন্তু ম্যাপ প্রস্তুত নয়। কয়েক সেকেন্ড পর আবার চেষ্টা করুন।");
    }, error => {
      if (error.code === 1) {
        setStatus("অনুমতি দেওয়া হয়নি। Chrome-এ এই সাইটের address bar-এর সাইট তথ্য → Permissions → Location → Allow করুন। Android Settings → Apps → Chrome → Permissions → Location-ও Allow দিন; এরপর পেজ Reload করে GPS চাপুন।");
      } else if (error.code === 2) {
        setStatus("ফোনের অবস্থান পাওয়া যাচ্ছে না। ফোনের Location চালু করুন, Precise location নির্বাচন করুন এবং বাইরে/জানালার কাছে গিয়ে আবার চেষ্টা করুন। চাইলে ম্যাপে হাতে Pin বসাতে পারবেন।");
      } else if (error.code === 3) {
        setStatus("GPS পেতে ৩০ সেকেন্ডেও সাড়া মেলেনি। ফোনের Location ও Precise location চালু রেখে আবার চেষ্টা করুন; অথবা ম্যাপে হাতে Pin বসান।");
      } else {
        setStatus("অবস্থান পাওয়া যায়নি। Chrome-এর Site settings এবং Android-এর App location permission পরীক্ষা করে আবার চেষ্টা করুন।");
      }
    }, {enableHighAccuracy:true,timeout:20000,maximumAge:0});
  };
  // On Save, automatically capture this device's GPS unless a customer pin already exists.
  useEffect(() => {
    const form = mapElement.current?.closest("form");
    if (!form) return;
    const onSubmit = (event: Event) => {
      const latInput = form.querySelector<HTMLInputElement>('input[name="latitude"]');
      const lngInput = form.querySelector<HTMLInputElement>('input[name="longitude"]');
      if (latInput?.value && lngInput?.value) return;
      event.preventDefault();
      if (!window.isSecureContext || !navigator.geolocation) {
        setStatus("স্বয়ংক্রিয় GPS-এর জন্য HTTPS, ফোনের Location এবং Browser permission প্রয়োজন। ম্যাপে একবার গ্রাহকের অবস্থানে Pin বসিয়ে আবার Save করুন।");
        return;
      }
      setStatus("Save করার আগে GPS অবস্থান নেওয়া হচ্ছে… Browser permission চাইলে Allow দিন।");
      navigator.geolocation.getCurrentPosition(pos => {
        const lat = pos.coords.latitude, lng = pos.coords.longitude;
        if (latInput) latInput.value = lat.toFixed(6);
        if (lngInput) lngInput.value = lng.toFixed(6);
        setLatitude(lat.toFixed(6)); setLongitude(lng.toFixed(6));
        const map = mapRef.current;
        if (map) { map.setView([lat,lng],18); (map as any).__placePin?.(lat,lng); }
        setStatus("GPS অবস্থান পাওয়া গেছে এবং Customer Save-এর সঙ্গে সংরক্ষণ করা হচ্ছে।");
        form.requestSubmit();
      }, error => {
        const message = error.code === 1 ? "Location permission দেওয়া হয়নি। Browser ও Android Settings-এ Location Allow করুন।" : error.code === 3 ? "GPS পেতে সময় শেষ হয়েছে। Location চালু রেখে আবার Save করুন।" : "ফোনের GPS অবস্থান পাওয়া যায়নি। Location চালু করে আবার চেষ্টা করুন।";
        setStatus(message + " বিকল্পভাবে ম্যাপে গ্রাহকের জায়গায় একবার Pin বসিয়ে Save করতে পারবেন।");
      }, { enableHighAccuracy:true, timeout:25000, maximumAge:0 });
    };
    form.addEventListener("submit", onSubmit);
    return () => form.removeEventListener("submit", onSubmit);
  }, []);
  const useMyLocation = () => setGpsPromptOpen(true);
  return <div className="full" style={{gridColumn:"1/-1",display:"grid",gap:8}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}>
      <strong style={{fontSize:12,color:"#334155"}}>{t("Customer Real Location Map")}</strong>
      <button type="button" onClick={useMyLocation} aria-label="Use GPS location" title="Use GPS location" style={{border:"1px solid #2563eb",borderRadius:10,width:40,height:40,display:"grid",placeItems:"center",padding:0,background:"#eff6ff",color:"#1d4ed8",fontSize:22,cursor:"pointer"}}>📍</button>
    </div>
    <div ref={mapElement} style={{height:200,width:"100%",borderRadius:12,border:"1px solid #cbd5e1",zIndex:0,background:"#e2e8f0"}} />
    {gpsPromptOpen && <div role="presentation" onClick={() => setGpsPromptOpen(false)} style={{position:"fixed",inset:0,zIndex:2000,background:"rgba(15,23,42,.62)",display:"flex",alignItems:"center",justifyContent:"center",padding:18}}>
      <section role="dialog" aria-modal="true" aria-labelledby="gps-permission-title" onClick={e => e.stopPropagation()} style={{width:"100%",maxWidth:420,background:"#fff",borderRadius:16,padding:20,boxShadow:"0 20px 60px rgba(0,0,0,.25)",color:"#243448"}}>
        <div style={{fontSize:28,textAlign:"center",marginBottom:8}}>📍</div>
        <h3 id="gps-permission-title" style={{fontSize:21,fontWeight:800,textAlign:"center",margin:"0 0 12px"}}>বর্তমান অবস্থান ব্যবহারের অনুমতি</h3>
        <p style={{fontSize:15,fontWeight:600,lineHeight:1.75,color:"#334155",margin:"0 0 14px"}}>আপনার ফোনের বর্তমান অবস্থান ম্যাপে দেখাতে Browser Location permission প্রয়োজন। পরের ধাপে ব্রাউজার নিজে Allow/Block চাইবে।</p>
        <div style={{background:"#f1f5f9",borderRadius:10,padding:16,fontSize:15,fontWeight:700,lineHeight:1.9,color:"#1e293b",marginBottom:18}}>
          <div>🔒 GPS ব্যবহারের জন্য ওয়েবসাইটটি <strong>HTTPS</strong> হতে হবে।</div>
          <div>📡 ফোনের <strong>Location/GPS চালু</strong> থাকতে হবে।</div>
          <div>🌐 Browser এবং Android Chrome-এর <strong>Location permission Allow</strong> করতে হবে।</div>
        </div>
        <div style={{display:"flex",gap:9}}>
          <button type="button" onClick={() => setGpsPromptOpen(false)} style={{flex:1,padding:"14px 10px",border:"1px solid #cbd5e1",borderRadius:9,background:"#fff",color:"#334155",fontSize:14,fontWeight:700,minHeight:50}}>এখন নয়</button>
          <button type="button" onClick={() => { setGpsPromptOpen(false); requestGps(); }} style={{flex:1,padding:"14px 10px",border:0,borderRadius:9,background:"#21465e",color:"#fff",fontSize:16,fontWeight:800,minHeight:50,boxShadow:"0 2px 5px rgba(33,70,94,.25)"}}>{t("Allow & Continue")}</button>
        </div>
      </section>
    </div>}
    <div style={{fontSize:14,fontWeight:700,lineHeight:1.6,color:"#334155"}}>{status}{latitude && longitude ? " · "+latitude+", "+longitude : ""}</div>
    <input type="hidden" name="latitude" value={latitude}/>
    <input type="hidden" name="longitude" value={longitude}/>
  </div>;
}

function CustomerAgeField() {
  const [dob,setDob]=useState("");
  const dobRef=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    const el=dobRef.current;
    if(!el)return;
    const sync=()=>setDob(el.value);
    el.addEventListener("input",sync);
    el.addEventListener("change",sync);
    sync();
    return ()=>{el.removeEventListener("input",sync);el.removeEventListener("change",sync);};
  },[]);
  const age=(()=>{
    if(!/^\d{4}-\d{2}-\d{2}$/.test(dob))return null;
    const date=new Date(dob+"T00:00:00"),today=new Date();
    if(Number.isNaN(date.getTime())||date>today||date.getFullYear()!==Number(dob.slice(0,4))||date.getMonth()+1!==Number(dob.slice(5,7))||date.getDate()!==Number(dob.slice(8,10)))return null;
    let years=today.getFullYear()-date.getFullYear();
    if(today.getMonth()<date.getMonth()||(today.getMonth()===date.getMonth()&&today.getDate()<date.getDate()))years--;
    return years>=0&&years<=130?years:null;
  })();
  return <label style={{display:"grid",gap:6,minWidth:0,fontSize:12}}>Date of Birth<input ref={dobRef} type="date" name="date_of_birth" value={dob} max={(()=>{const now=new Date();return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;})()} onChange={e=>setDob(e.target.value)} style={{width:"100%",minHeight:44,padding:9,border:"1px solid #cbd5e1",borderRadius:9,boxSizing:"border-box"}}/>{age!==null&&<span aria-live="polite" style={{color:"#15803d",fontWeight:700}}>Age: {age} years</span>}</label>;
}
export default function NewCustomerPage() {
  const { t } = useUiLanguage();
  const { packages,zones,subZones,boxes,configOptions,canManageLocations } = useLoaderData<typeof loader>();
  const choices=(category:string,fallback:string[])=>{const names=(configOptions||[]).filter((o:any)=>o.category===category).map((o:any)=>String(o.name));return names.length?names:fallback;};
  const result = useActionData<typeof action>();
  const locationFetcher = useFetcher();
  const [quickZoneName,setQuickZoneName] = useState("");
  const [quickSubZoneName,setQuickSubZoneName] = useState("");
  const [quickBoxName,setQuickBoxName] = useState("");
  const [zoneId,setZoneId] = useState("");
  const [subZoneId,setSubZoneId] = useState("");
  const [sameAddress,setSameAddress] = useState(false);
  const [showPppoeSecret,setShowPppoeSecret] = useState(false);
   const [selectedPackageId,setSelectedPackageId] = useState("");
  const [kycBusy,setKycBusy] = useState(false);
  const filteredSubZones = subZones.filter((item:any)=>String(item.parent_id)===zoneId);
  const filteredBoxes = boxes.filter((item:any)=>String(item.parent_id)===subZoneId);
   const selectedPackage = packages.find((item:any)=>String(item.id)===selectedPackageId);
  return <main className="new-customer-page" style={{maxWidth:1500,margin:"0 auto",padding:"8px 14px 24px",color:"#17233b"}}>
    <style>{`
      .new-customer-page{font-family:inherit}
      .new-customer-kyc{min-width:0}
      .new-customer-page .registration-grid input[type="file"]{font-size:11px;padding:9px;border:1px dashed #93c5fd!important;min-height:62px}
      @media(max-width:700px){.new-customer-page .registration-grid>.wide>div{min-width:0}.new-customer-page .registration-grid .wide[style*="repeat(3"]{grid-template-columns:1fr!important}}
      .new-customer-page .registration-grid>*{min-width:0}
      .new-customer-page .registration-grid input:not([type="checkbox"]):not([type="radio"]),.new-customer-page .registration-grid select,.new-customer-page .registration-grid textarea{max-width:100%;border-radius:7px!important;background:#fff!important;border-color:#cbd5e1!important}
      .new-customer-page .registration-grid input:focus,.new-customer-page .registration-grid select:focus,.new-customer-page .registration-grid textarea:focus{outline:2px solid #93c5fd!important;outline-offset:1px}
      .new-customer-page .new-customer-card:focus-within{border-color:#bfdbfe}
      .registration-grid>*{min-width:0}
      .registration-grid .wide{grid-column:span 2}
      .registration-grid .full{grid-column:1/-1}
      @media(max-width:767px){.registration-grid{grid-template-columns:1fr!important;gap:16px!important;padding:16px!important}.registration-grid .wide,.registration-grid .full{grid-column:1/-1!important}.registration-grid input,.registration-grid select,.registration-grid textarea{font-size:16px!important;max-width:100%;min-width:0}}
      @media(max-width:420px){.registration-grid{grid-template-columns:1fr!important}.registration-grid .wide{grid-column:span 1}}
    `}</style>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap",marginBottom:16}}>
      <div><div style={{display:"flex",alignItems:"center",gap:8,fontSize:12,marginBottom:10}}><Link to="/customers" style={{color:"#64748b"}}>Customers</Link><span aria-hidden="true">›</span><strong>New Customer</strong></div><div style={{display:"flex",alignItems:"center",gap:12}}><span aria-hidden="true" style={{fontSize:25,color:"#2563eb"}}>♙</span><div><h1 style={{fontSize:23,fontWeight:800,margin:"0 0 3px",color:"#0f172a"}}>New Customer</h1><div style={{fontSize:12,color:"#475569"}}>Add a new customer with personal, KYC, contact, network and billing information.</div></div></div></div>
      <span style={{fontSize:11,color:"#64748b"}}>* Required fields</span>
    </div>
    <Form method="post" encType="multipart/form-data" onInvalidCapture={e=>{const el=e.target as HTMLInputElement; if(el.validity && !el.validity.valid){el.setCustomValidity(el.validity.valueMissing?"এই আবশ্যক ঘরটি পূরণ করুন।":"সঠিক তথ্য দিন।");el.addEventListener("input",()=>el.setCustomValidity(""),{once:true});}}} onSubmit={e=>{if(kycBusy)e.preventDefault();}} style={{background:"transparent",borderRadius:10,padding:0}}>
      {locationFetcher.data?.error&&<div role="alert" style={{background:"#fee2e2",color:"#991b1b",padding:9,borderRadius:8,fontSize:12}}>{locationFetcher.data.error}</div>}
      {result?.error&&<div role="alert" style={{background:"#fee2e2",color:"#991b1b",padding:12,borderRadius:9,marginBottom:12,fontSize:13}}>{result.error}</div>}
      <Section title="Personal Information" subtitle="Fill in customer identity details">
        <Field label="Full Name (English)" name="name" required/>
        <Field label="নাম (বাংলা) · যাচাইয়ের জন্য (এখনো সংরক্ষিত নয়)" name="name_bn" placeholder="বাংলায় নাম লিখুন"/>
        <Field label="Father's Name" name="father_name"/>
        <Field label="Mother's Name" name="mother_name"/>
        <Field label={t("Gender")} name="gender"><select name="gender" style={inputStyle}><option value="">{t("Select")}</option><option value="male">{t("Male")}</option><option value="female">{t("Female")}</option><option value="other">Other</option></select></Field>
        <CustomerAgeField/>
        <Field label="Occupation" name="occupation"/>
        <Field label="NID / Passport / Birth Cert No." name="nid_number"/>
        <Field label="Reg. Form No." name="registration_form_no"/>
        <div className="wide" style={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",gap:10}}>
          <Field label="Profile Photo" name="customer_photo" type="file"/>
          <Field label="Reg. Form / Other" name="registration_form_photo" type="file"/>
        </div>
        <div className="wide"><Field label="Remarks / Special Note" name="special_note" multiline/></div>
        <CustomerNidDocuments/>
      </Section>
      <section className="new-customer-card new-customer-ocr-card" style={{background:"#fff",border:"1px solid #dce4f0",borderRadius:10,marginBottom:12,padding:"14px 18px",boxShadow:"0 1px 3px rgba(15,35,55,.045)"}}>
        <header style={{display:"flex",alignItems:"center",gap:10,marginBottom:12,color:"#0f172a"}}><span aria-hidden="true" style={{color:"#2563eb",fontSize:20}}>▧</span><strong style={{fontSize:15}}>Smart KYC (NID / ID Card)</strong><span style={{fontSize:11,color:"#6d28d9",background:"#f3e8ff",borderRadius:20,padding:"3px 9px"}}>✨ Smart OCR</span></header>
        <div className="new-customer-kyc"><CustomerKycOcr onBusyChange={setKycBusy}/></div>
      </section>
      <Section title="Contact & Address" subtitle="Phone, address and contact details">
        <CustomerMapPicker/>
        <Field label="Mobile Number" name="mobile_number"/>
        <Field label="Phone Number" name="phone" required/>
        <Field label="District" name="district"/>
        <Field label="Upazila / Thana" name="upazila"/>
        <Field label="Road Number" name="road_number"/>
        <Field label="House Number" name="house_number"/>
        <Field label="Email Address" name="email" type="email"/>
        <Field label="Facebook URL" name="facebook_url"/>
        <Field label="LinkedIn URL" name="linkedin_url"/>
        <Field label="Twitter URL" name="twitter_url"/>
        <Field label="Present Address" name="present_address" multiline/>
        <Field label="Permanent Address" name="permanent_address" multiline/>
        <Field label="Address (legacy)" name="address" multiline/>
      </Section>
      <Section title="Network & Product" subtitle="Assign the customer to the physical network">
        <div style={{display:"grid",gap:6,minWidth:0}}>
          <Field label={t("Zone")} name="zone"><select value={zoneId} onChange={e=>{setZoneId(e.target.value);setSubZoneId("");}} style={inputStyle}><option value="">{t("Select Zone")}</option>{zones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          {canManageLocations && <details><summary style={{fontSize:11,color:"#21465e",fontWeight:700,cursor:"pointer"}}>＋ Add Zone</summary><div style={{display:"flex",gap:5,marginTop:6}}><input value={quickZoneName} onChange={e=>setQuickZoneName(e.target.value)} maxLength={120} placeholder="New Zone name" style={{...inputStyle,minHeight:34,padding:7}}/><button type="button" disabled={locationFetcher.state!=="idle"} onClick={()=>{if(quickZoneName.trim())locationFetcher.submit({intent:"quick-add-location",category:"zone",location_name:quickZoneName.trim()},{method:"post"});}} style={{background:"#21465e",color:"#fff",border:0,borderRadius:8,padding:"0 10px"}}>Add</button></div></details>}
        </div>
        <div style={{display:"grid",gap:6,minWidth:0}}>
          <Field label={t("Sub Zone")} name="sub_zone"><select value={subZoneId} onChange={e=>setSubZoneId(e.target.value)} disabled={!zoneId} style={inputStyle}><option value="">{t("Select Sub Zone")}</option>{filteredSubZones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          {canManageLocations && <details><summary style={{fontSize:11,color:zoneId?"#21465e":"#94a3b8",fontWeight:700,cursor:zoneId?"pointer":"not-allowed"}}>＋ Add Sub Zone</summary><div style={{display:"flex",gap:5,marginTop:6}}><input value={quickSubZoneName} onChange={e=>setQuickSubZoneName(e.target.value)} disabled={!zoneId} maxLength={120} placeholder="New Sub Zone" style={{...inputStyle,minHeight:34,padding:7}}/><button type="button" disabled={!zoneId||locationFetcher.state!=="idle"} onClick={()=>{if(quickSubZoneName.trim())locationFetcher.submit({intent:"quick-add-location",category:"sub-zone",parent_id:zoneId,location_name:quickSubZoneName.trim()},{method:"post"});}} style={{background:"#21465e",color:"#fff",border:0,borderRadius:8,padding:"0 10px",opacity:zoneId?1:.5}}>Add</button></div></details>}
        </div>
        <div style={{display:"grid",gap:6,minWidth:0}}>
          <Field label={t("Box")} name="box_id"><select name="box_id" disabled={!subZoneId} style={inputStyle}><option value="">{t("Select Box")}</option>{filteredBoxes.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          {canManageLocations && <details><summary style={{fontSize:11,color:subZoneId?"#21465e":"#94a3b8",fontWeight:700,cursor:subZoneId?"pointer":"not-allowed"}}>＋ Add Box</summary><div style={{display:"flex",gap:5,marginTop:6}}><input value={quickBoxName} onChange={e=>setQuickBoxName(e.target.value)} disabled={!subZoneId} maxLength={120} placeholder="New Box name" style={{...inputStyle,minHeight:34,padding:7}}/><button type="button" disabled={!subZoneId||locationFetcher.state!=="idle"} onClick={()=>{if(quickBoxName.trim())locationFetcher.submit({intent:"quick-add-location",category:"box",parent_id:subZoneId,location_name:quickBoxName.trim()},{method:"post"});}} style={{background:"#21465e",color:"#fff",border:0,borderRadius:8,padding:"0 10px",opacity:subZoneId?1:.5}}>Add</button></div></details>}
        </div>
        
        <Field label={t("Connection Type")} name="connection_type"><select name="connection_type" style={inputStyle}><option value="">Select</option>{choices("connection-type",["Fiber","Wireless","Ethernet","Other"]).map((name:string)=><option key={name} value={name}>{name}</option>)}</select></Field>
        <Field label="Cable Requirement (Meter)" name="cable_requirement_m" type="number"/>
        <Field label="MikroTik / RADIUS Profile" name="mikrotik_profile" placeholder="Router profile name"/>
        <Field label="Fiber Code" name="fiber_code"/>
        <Field label="Number of Core" name="core_number"/>
        <Field label="Core Color" name="core_color"/>
        <Field label="Device" name="device_type"/>
        <Field label="Device MAC / Serial No." name="device_serial"/>
        <CustomerMacScanner targetName="device_serial"/>
        <Field label="Vendor" name="vendor"/>
        <Field label="Purchase Date" name="purchase_date" type="date"/>
      </Section>
      <Section title="Service Information" subtitle="Package, account and billing setup">
        <Field label="Customer Code (leave blank for auto-generate)" name="client_code" placeholder="e.g. JBD-000123"/>
        <Field label={t("Package")} name="package_id"><select name="package_id" value={selectedPackageId} onChange={event=>setSelectedPackageId(event.currentTarget.value)} style={inputStyle}><option value="">{t("Select Package")}</option>{packages.map((p:any)=><option key={p.id} value={p.id}>{p.name} · {p.speed_mbps} Mbps · ৳{p.price}</option>)}</select></Field>
        <label style={labelStyle}>Monthly Bill (from selected package)<input aria-label="Monthly Bill from selected package" type="text" value={selectedPackage?Number(selectedPackage.price||0).toFixed(2):"0.00"} readOnly style={{...inputStyle,background:"#f7faff",fontWeight:750}}/><small style={{fontSize:10,color:"#64748b",fontWeight:400}}>Calculated from package price; saved by existing billing logic.</small></label>
        <input type="hidden" name="client_profile" value="Home"/>
        <Field label={t("Protocol Type")} name="protocol_type"><select name="protocol_type" defaultValue="" style={inputStyle}><option value="">{t("Select Protocol")}</option><option value="pppoe">PPPoE</option><option value="ipoe">IPoE</option><option value="static-ip">Static IP</option><option value="hotspot">Hotspot</option><option value="dhcp">DHCP</option></select></Field>
        <Field label={t("Client Type")} name="client_type"><select name="client_type" style={inputStyle}><option value="">{t("Select Type")}</option>{choices("client-type",["Regular","Corporate","VIP","Free"]).map((name:string)=><option key={name} value={name}>{name}</option>)}</select></Field>
        <Field label="Billing Status" name="billing_status"><select name="billing_status" defaultValue="active" style={inputStyle}>{["left","free","personal","inactive","active"].map((value:string)=><option key={value} value={value}>{t(String((configOptions||[]).find((o:any)=>o.category==="billing-status" && String(o.code||o.name).toLowerCase()===value)?.name||value.charAt(0).toUpperCase()+value.slice(1)))}</option>)}</select></Field>
        <Field label="PPPoE Username" name="username" placeholder="PPPoE login username"/>
        <label style={labelStyle}>PPPoE Secret / Password<div style={{display:"flex",gap:6}}><input name="pppoe_secret" type={showPppoeSecret?"text":"password"} autoComplete="new-password" maxLength={256} placeholder={t("Enter PPPoE password")} style={{...inputStyle,flex:1}}/><button type="button" onClick={()=>setShowPppoeSecret(v=>!v)} aria-label={showPppoeSecret?"Hide PPPoE Secret":"Show PPPoE Secret"} style={{border:"1px solid #d8dce1",borderRadius:10,padding:"0 10px",background:"#fff",color:"#21465e"}}>{showPppoeSecret?"Hide":"Show"}</button></div></label>

        <Field label="Joining Date" name="connection_date" type="date"/>
        <Field label="Expire Date" name="expire_date" type="date"/>
        <Field label={t("Monthly Billing Day (1–31; defaults to Expire Date)")} name="billing_day" type="number" placeholder="1–31"/>
        <Field label="Reference By" name="reference_by"/>
        <Field label="Connected By" name="connected_by"/>
        <Field label="Assign To" name="assigned_to"/>
        <Field label="Affiliate ID" name="affiliate_id"/>
        <label style={{...labelStyle,display:"flex",alignItems:"center",gap:8}}><input type="checkbox" name="is_vip" value="1"/> {t("VIP Client")}</label>
      </Section>
      <CustomerOnboardingExtras/>
      <div className="new-customer-action-bar" style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap",padding:"14px 16px",background:"#fff",border:"1px solid #dce4f0",borderRadius:10,boxShadow:"0 1px 3px rgba(15,35,55,.06)",position:"sticky",bottom:8,zIndex:20}}><div style={{display:"flex",alignItems:"center",gap:10,fontSize:12,color:"#475569"}}><span aria-hidden="true" style={{fontSize:22,color:"#2563eb"}}>▣</span><strong style={{fontSize:14,color:"#0f172a"}}>Ready to save?</strong><span>All customer information will be saved using the existing onboarding process.</span></div><div style={{display:"flex",gap:10,alignItems:"center"}}>
        <Link to="/customers" style={{padding:"10px 20px",border:"1px solid #cbd5e1",borderRadius:7,color:"#334155",fontSize:13,fontWeight:700}}>Cancel</Link>
        <button type="submit" disabled={kycBusy} style={{padding:"11px 24px",border:0,borderRadius:7,background:"#0759ed",color:"#fff",fontWeight:700,fontSize:13,opacity:kycBusy?.5:1}}>{kycBusy?"Processing KYC…":"Save Changes"}</button>
      </div></div>
    </Form>
  </main>;
}


