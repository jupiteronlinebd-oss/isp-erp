import { useUiLanguage } from "../lib/use-ui-language";
import React, { useEffect, useRef, useState } from "react";
import { decryptPppoeSecret, encryptPppoeSecret } from "../lib/pppoe-secret.server";
import { encryptNid } from "../lib/nid-encryption.server";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { Form, Link, redirect, useActionData, useFetcher, useLoaderData } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

const editable = ["name","phone","email","address","client_code","username","package_id","status","billing_status","connection_date","expire_date","box_id","occupation","special_note","registration_form_no","gender","date_of_birth","father_name","mother_name","mobile_number","district","upazila","present_address","permanent_address","road_number","house_number","facebook_url","linkedin_url","twitter_url","server_name","protocol_type","connection_type","cable_requirement_m","fiber_code","core_number","core_color","device_type","device_serial","vendor","purchase_date","client_profile","client_type","billing_start_month","reference_by","connected_by","assigned_to","affiliate_id"] as const;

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
  return { customer, packages: packages.results, boxes: boxes.results, zones: zones.results, subZones: subZones.results, staff: staff.results, selectedZoneId: selectedBox?.zone_id ?? "", selectedSubZoneId: selectedBox?.sub_zone_id ?? "", existingPppoeSecret };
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
  const current = await db.prepare("SELECT * FROM customers WHERE id=?").bind(id).first<any>();
  if (!current) throw new Response("Customer not found", { status: 404 });

  const input: Record<string,string> = {};
  for (const key of editable) input[key] = String(form.get(key) ?? "").trim();
  const latitudeRaw = String(form.get("latitude") ?? "").trim();
  const longitudeRaw = String(form.get("longitude") ?? "").trim();
  const latitude = latitudeRaw ? Number(latitudeRaw) : null;
  const longitude = longitudeRaw ? Number(longitudeRaw) : null;
  if ((latitudeRaw && (!Number.isFinite(latitude) || latitude! < -90 || latitude! > 90)) || (longitudeRaw && (!Number.isFinite(longitude) || longitude! < -180 || longitude! > 180))) return { error: "Invalid map coordinates." };
  if ((latitude === null) !== (longitude === null)) return { error: "Select both latitude and longitude on the map." };
  if (String(latitude ?? "") !== String(current.latitude ?? "") || String(longitude ?? "") !== String(current.longitude ?? "")) {
    return { error: "Customer location can only be updated from the customer's own authenticated portal after live PPPoE session verification." };
  }
  if (!input.name || !input.phone || !input.client_code || !input.username || !input.package_id || !input.client_profile || !input.client_type || !input.billing_status || !input.connection_date || !input.expire_date || !input.assigned_to) return { error: "সব * চিহ্নিত ঘর পূরণ করুন। Customer Name, Phone, Customer Code, Username/IP, Package, Profile, Client Type, Billing Status, Joining Date, Expire Date এবং Assign To আবশ্যক।" };
  if (input.client_code.length > 60 || input.username.length > 100) return { error: "Customer Code or PPPoE Username is too long." };
  const activeStaff = await db.prepare("SELECT name FROM staff WHERE is_active=1 AND name IN (?,?)").bind(input.connected_by,input.assigned_to).all<{name:string}>();
  const activeStaffNames = new Set(activeStaff.results.map((x:any)=>x.name));
  if (input.connected_by && !activeStaffNames.has(input.connected_by)) return { error: "Select a valid active employee for Connected By." };
  if (!activeStaffNames.has(input.assigned_to)) return { error: "Select a valid active employee for Assign To." };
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
  const documentUploads = [
    { field: "customer_photo", column: "customer_photo_key", kind: "photo" },
    { field: "nid_photo", column: "nid_photo_key", kind: "nid" }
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

  const changes: Record<string,{from:unknown,to:unknown}> = {};
  for (const key of editable) {
    const next = key === "package_id" || key === "box_id" ? (input[key] ? Number(input[key]) : null) : (input[key] || null);
    const old = current[key] ?? null;
    if (String(old ?? "") !== String(next ?? "")) changes[key] = { from: old, to: next };
  }
  if (String(current.monthly_bill ?? 0) !== String(monthlyBill)) changes.monthly_bill = { from: Number(current.monthly_bill || 0), to: monthlyBill };\n  if (String(current.latitude ?? "") !== String(latitude ?? "")) changes.latitude = { from: current.latitude ?? null, to: latitude };
  if (String(current.longitude ?? "") !== String(longitude ?? "")) changes.longitude = { from: current.longitude ?? null, to: longitude };
  if (encryptedNid) changes.nid_number = { from: current.nid_number_ciphertext ? "[encrypted value]" : null, to: "[updated encrypted value]" };
  for (const column of Object.keys(documentChanges)) changes[column] = { from: current[column] ? "[existing file]" : null, to: "[new file uploaded]" };
  const nextVip = form.get("is_vip") === "1" ? 1 : 0;
  if (Number(current.is_vip || 0) !== nextVip) changes.is_vip = { from: Number(current.is_vip || 0), to: nextVip };
  if (Object.keys(changes).length === 0 && !encryptedSecret && !encryptedNid) return redirect(`/customers/${id}`);

  const profileColumns = editable.filter((key) => !["package_id","box_id"].includes(key));
  const profileValues = profileColumns.map((key) => input[key] || null);
  const assignments = profileColumns.map((key) => `${key}=?`).join(",");
  await db.batch([
    db.prepare(`UPDATE customers SET ${assignments},package_id=?,monthly_bill=?,box_id=?,latitude=?,longitude=?,nid_number=CASE WHEN ? IS NOT NULL THEN NULL ELSE nid_number END,nid_number_ciphertext=COALESCE(?,nid_number_ciphertext),pppoe_secret_ciphertext=COALESCE(?,pppoe_secret_ciphertext),customer_photo_key=COALESCE(?,customer_photo_key),nid_photo_key=COALESCE(?,nid_photo_key),is_vip=?,updated_at=datetime('now') WHERE id=?`)
      .bind(...profileValues,packageId,monthlyBill,boxId,latitude,longitude,encryptedNid,encryptedNid,encryptedSecret,documentChanges.customer_photo_key ?? null,documentChanges.nid_photo_key ?? null,nextVip,id),
    db.prepare("INSERT INTO customer_audit_logs (customer_id,action,changes_json) VALUES (?,'profile_updated',?)")
      .bind(id,JSON.stringify(changes)),
    ...(encryptedSecret ? [db.prepare("INSERT INTO customer_secret_audit_logs (customer_id,action) VALUES (?,?)").bind(id,current.pppoe_secret_ciphertext ? "secret_changed" : "secret_set")] : []),
    ...(encryptedNid ? [db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind((await getStaffSession(env, request))?.staffId ?? null,"customer.nid.updated","customers","customer",String(id),JSON.stringify({updated:true}))] : [])
  ]);
  if (bucket) {
    const oldKeys = documentUploads.filter(item => documentChanges[item.column]).map(item => current[item.column]).filter(Boolean);
    await Promise.all(oldKeys.map((key:any) => bucket.delete(String(key)).catch(() => undefined)));
  }
  return redirect(`/customers/${id}?tab=logs`);
}

const field: React.CSSProperties = { display:"grid",gap:6,fontSize:12,color:"#475569" };
const control: React.CSSProperties = { width:"100%",boxSizing:"border-box",padding:10,border:"1px solid #cbd5e1",borderRadius:7,fontSize:14,background:"#fff" };
function CustomerMapPicker({initialLatitude,initialLongitude}:any) {
  const mapElement = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const gpsMarkerRef = useRef<any>(null);
  const [latitude, setLatitude] = useState(initialLatitude == null ? "" : String(initialLatitude));
  const [longitude, setLongitude] = useState(initialLongitude == null ? "" : String(initialLongitude));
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
        const hasLocation = latitude !== "" && longitude !== "";
        const map = w.L.map(mapElement.current).setView(hasLocation ? [Number(latitude), Number(longitude)] : [23.8103, 90.4125], hasLocation ? 17 : 12);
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
        if (hasLocation) placePin(Number(latitude), Number(longitude));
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
      <strong style={{fontSize:12,color:"#334155"}}>Customer Real Location Map</strong>
      <button type="button" onClick={useMyLocation} style={{border:"2px solid #21465e",borderRadius:10,padding:"12px 16px",background:"#fff",color:"#21465e",fontSize:15,fontWeight:800,minHeight:48}}>◎ Allow Browser Location / Use GPS</button>
    </div>
    <div ref={mapElement} style={{height:320,width:"100%",borderRadius:12,border:"1px solid #cbd5e1",zIndex:0,background:"#e2e8f0"}} />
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
          <button type="button" onClick={() => { setGpsPromptOpen(false); requestGps(); }} style={{flex:1,padding:"14px 10px",border:0,borderRadius:9,background:"#21465e",color:"#fff",fontSize:16,fontWeight:800,minHeight:50,boxShadow:"0 2px 5px rgba(33,70,94,.25)"}}>Allow & Continue</button>
        </div>
      </section>
    </div>}
    <div style={{fontSize:14,fontWeight:700,lineHeight:1.6,color:"#334155"}}>{status}{latitude && longitude ? " · "+latitude+", "+longitude : ""}</div>
    <input type="hidden" name="latitude" value={latitude}/>
    <input type="hidden" name="longitude" value={longitude}/>
  </div>;
}
function PppoeSecretField(){ return <label style={field}>PPPoE Secret / Password<input name="pppoe_secret" type="text" autoComplete="new-password" maxLength={256} placeholder="Enter new password; leave blank to keep current secret" style={control}/><small style={{color:"#64748b"}}>Password is visible while entering. Leave blank to retain the saved password.</small></label>; }
function Input({label,name,value,type="text",required=false,placeholder="",multiline=false}:any) {
  return <label style={field}>{label}{multiline
    ? <textarea name={name} defaultValue={value??""} placeholder={placeholder} rows={3} style={{...control,borderRadius:10,resize:"vertical"}}/>
    : <input style={control} name={name} type={type} defaultValue={value??""} required={required} placeholder={placeholder}/>}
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
  const {customer:c,packages,boxes,zones,subZones,staff,selectedZoneId,selectedSubZoneId,existingPppoeSecret}=useLoaderData<typeof loader>();
  const result=useActionData<typeof action>();
  const secretFetcher=useFetcher<typeof action>();
  const [zoneId,setZoneId]=useState(String(selectedZoneId??""));
  const [subZoneId,setSubZoneId]=useState(String(selectedSubZoneId??""));\n  const [monthlyBill,setMonthlyBill]=useState(String(c.monthly_bill??0));
  const filteredSubZones=(subZones as any[]).filter((x:any)=>String(x.parent_id)===zoneId);
  const filteredBoxes=(boxes as any[]).filter((x:any)=>String(x.sub_zone_id)===subZoneId);
  return <main style={{maxWidth:1180,margin:"0 auto",padding:"8px 10px 30px",color:"#243448"}}>
    <style>{".edit-grid>*{min-width:0}@media(max-width:700px){.edit-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important}}@media(max-width:430px){.edit-grid{grid-template-columns:1fr!important}}"}</style>
    <Link to={"/customers/"+c.id} style={{color:"#941b81",fontSize:13}}>← Back to Profile</Link>
    <h1 style={{fontSize:23,margin:"12px 0 4px"}}>{t("Edit Customer")}</h1>
    <p style={{fontSize:12,color:"#64748b",marginBottom:18}}>New Customer-এর মতো Personal, Contact, Network ও Service Information এখানে সম্পাদনা করা যাবে। Balance, payment history ও invoice amount এই ফর্মে পরিবর্তন করা যাবে না।</p>
    <Form method="post" encType="multipart/form-data" style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:14,display:"grid",gap:12}}>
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
        <Input label={c.customer_photo_key ? "Replace Customer Photo (JPG/PNG/WebP, max 5 MB)" : "Customer Photo (JPG/PNG/WebP, max 5 MB)"} name="customer_photo" type="file"/>
        <Input label={c.nid_photo_key ? "Replace NID Photo (JPG/PNG/WebP, max 5 MB)" : "NID Photo (JPG/PNG/WebP, max 5 MB)"} name="nid_photo" type="file"/>
      </Section>
      <Section title="Contact Information">
        <CustomerMapPicker initialLatitude={c.latitude} initialLongitude={c.longitude}/>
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
        <Input label="Permanent Address" name="permanent_address" value={c.permanent_address} multiline/>
        <Input label="Address (legacy)" name="address" value={c.address} multiline/>
      </Section>
      <Section title="Network & Product Information">
        <Input label="Server" name="server_name" value={c.server_name}/>
        <SelectField label="Protocol Type" name="protocol_type" value={c.protocol_type}><option value="">Select</option><option>PPPoE</option><option>Hotspot</option><option>Static IP</option><option>DHCP</option></SelectField>
        <label style={field}>{t("Zone")}<select value={zoneId} onChange={e=>{setZoneId(e.target.value);setSubZoneId("");}} style={control}><option value="">Select Zone</option>{(zones as any[]).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label style={field}>{t("Sub Zone")}<select value={subZoneId} onChange={e=>setSubZoneId(e.target.value)} style={control}><option value="">Select Sub Zone</option>{filteredSubZones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label style={field}>Box<select name="box_id" defaultValue={c.box_id??""} style={control}><option value="">{t("Unassigned")}</option>{filteredBoxes.map((b:any)=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <SelectField label="Connection Type" name="connection_type" value={c.connection_type}><option value="">Select</option><option>Fiber</option><option>Wireless</option><option>Ethernet</option><option>Other</option></SelectField>
        <Input label="Cable Requirement (Meter)" name="cable_requirement_m" value={c.cable_requirement_m} type="number"/>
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
        <SelectField label="Client Type *" name="client_type" value={c.client_type} required><option value="">Select Type</option><option>Regular</option><option>Corporate</option><option>VIP</option><option>Free</option></SelectField>
        <SelectField label="Customer Status" name="status" value={c.status}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="left">{t("Left")}</option><option value="blocked">{t("Blocked")}</option></SelectField>
        <SelectField label="Billing Status *" name="billing_status" value={c.billing_status} required><option value="pending">{t("Pending")}</option><option value="active">{t("Active")}</option><option value="waived">Waived</option><option value="suspended">Suspended</option></SelectField>
        <Input label="Joining Date *" name="connection_date" value={c.connection_date} type="date" required/>
        <Input label="Billing Start Month" name="billing_start_month" value={c.billing_start_month} type="month"/>
        <Input label="Expire Date *" name="expire_date" value={c.expire_date} type="date" required/>
        <Input label="Reference By" name="reference_by" value={c.reference_by}/>
        <SelectField label="Connected By" name="connected_by" value={c.connected_by}><option value="">Select Employee</option>{(staff as any[]).map((s:any)=><option key={s.id} value={s.name}>{s.name}</option>)}</SelectField>
        <SelectField label="Assign To *" name="assigned_to" value={c.assigned_to} required><option value="">Select Employee</option>{(staff as any[]).map((s:any)=><option key={s.id} value={s.name}>{s.name}</option>)}</SelectField>
        <Input label="Affiliate ID" name="affiliate_id" value={c.affiliate_id}/>
        <label style={{...field,display:"flex",alignItems:"center",gap:8}}><input type="checkbox" name="is_vip" value="1" defaultChecked={!!c.is_vip}/> VIP Client</label>
      </Section>
      <div style={{display:"flex",justifyContent:"flex-end",gap:9,marginTop:8}}><Link to={"/customers/"+c.id} style={{padding:"10px 16px",border:"1px solid #cbd5e1",borderRadius:7}}>Cancel</Link><button type="submit" style={{padding:"10px 18px",background:"#21465e",color:"#fff",border:0,borderRadius:7,fontWeight:700}}>Save Changes</button></div>
    </Form>
  </main>;
}
