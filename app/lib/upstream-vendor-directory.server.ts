const categories = ["IIG","GGC","FNA","BDIX","CDN","NTTN","IP Transit"];
// Explicitly imported editable reference labels. Never used as live network configuration.
const presetDefaults = {
  category: categories,
  vendor: ["Summit Communications","Exabyte","Fiber@Home","Mango","BdHub","BTCL"],
  bandwidth: ["10","20","30","50","100"],
  threshold: ["90"],
};
const vendorFields = ["asn","ipv4Peer","ipv6Peer","vlan","linkRole","ipBlocks","bgpMapping","mrtgMapping","snmpMapping","bandwidth","threshold","nocPhone","nocEmail","nocWhatsApp","linkDownChannel","monitorGraphId","alertCooldown"] as const;
export class VendorDirectoryInputError extends Error {}
type AssetKind = "logo" | "contract";
type Env = {DB:D1Database; CUSTOMER_DOCUMENTS?:R2Bucket; BRAND_ASSETS?:R2Bucket};
type Preset = {id:string;kind:keyof typeof presetDefaults;value:string};
type Vendor = {id:string;name:string;category:string;details:string;logo_key:string|null;contract_key:string|null;revision:number};
const idPattern = /^[A-Za-z0-9_-]{1,80}$/;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const allowedLogos = new Map([["image/png",[137,80,78,71,13,10,26,10]],["image/jpeg",[255,216,255]],["image/webp",[82,73,70,70]]]);
function setting(text:unknown, max=180) {
  if(typeof text!=="string" || text.trim().length>max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))throw new VendorDirectoryInputError("Invalid text.");
  return text.trim();
}
function bounded(value:string,min:number,max:number,whole=false) {
  if(!/^\d{1,15}(\.\d{1,2})?$/.test(value)||Number(value)<min||Number(value)>max||(whole&&!Number.isInteger(Number(value))))throw new VendorDirectoryInputError("Invalid numeric field.");
  return Number(value);
}
function bucket(env:Env,kind:AssetKind) {
  return kind==="logo" ? env.BRAND_ASSETS??env.CUSTOMER_DOCUMENTS : env.CUSTOMER_DOCUMENTS;
}
async function saveAsset(env:Env,kind:AssetKind,file:File) {
  const target=bucket(env,kind);
  if(!target)throw new VendorDirectoryInputError("Private file storage is unavailable.");
  if(file.size>(kind==="logo"?2:10)*1024*1024)throw new VendorDirectoryInputError("Uploaded file exceeds its size limit.");
  const sig=kind==="logo"?allowedLogos.get(file.type):file.type==="application/pdf"?[37,80,68,70,45]:undefined;
  const bytes=new Uint8Array(await file.slice(0,12).arrayBuffer());
  if(!sig?.every((b,i)=>bytes[i]===b)||(file.type==="image/webp" && String.fromCharCode(...bytes.slice(8,12))!=="WEBP"))throw new VendorDirectoryInputError("Use PNG, JPEG, or WebP for a logo and PDF for a contract.");
  const key="upstream-directory/"+kind+"/"+crypto.randomUUID();
  await target.put(key,await file.arrayBuffer(),{httpMetadata:{contentType:file.type}});
  return key;
}
export async function getVendorAsset(env:Env,id:string,kind:string) {
  if(!uuidPattern.test(id)||(kind!=="logo"&&kind!=="contract"))return new Response("Not found",{status:404});
  const row=await env.DB.prepare("SELECT logo_key,contract_key FROM upstream_directory_vendors WHERE id=?").bind(id).first<Vendor>();
  const key=kind==="logo"?row?.logo_key:row?.contract_key;
  const prefix="upstream-directory/"+kind+"/";
  if(!key?.startsWith(prefix)||!uuidPattern.test(key.slice(prefix.length)))return new Response("Not found",{status:404});
  const object=await bucket(env,kind)?.get(key);
  const type=object?.httpMetadata?.contentType;
  if(!object||!type||(kind==="logo"?!allowedLogos.has(type):type!=="application/pdf"))return new Response("Not found",{status:404});
  return new Response(object.body,{headers:{"Content-Type":type,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Content-Disposition":kind==="contract"?'attachment; filename="upstream-contract.pdf"':"inline","Content-Security-Policy":"default-src 'none'; sandbox"}});
}
type VendorAlert = {vendor_id:string;condition:string;detected_at_ms:number;resolved_at_ms:number|null;utilization_pct:number|null;delivery_status:string;delivery_reason:string};
type VendorGraph = {id:number; title:string; interface_name:string; router_name:string};
const activeGraph="g.enabled=1 AND g.device_type='mikrotik' AND lower(g.interface_name)<>'aggregate'";
async function vendorAlertSchema(db:D1Database){
 const names=["upstream_directory_alert_candidates","network_graph_definitions","network_ingest_routers","network_router_link_state","network_traffic_samples"];
 const result=await db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table' AND name IN (SELECT value FROM json_each(?))").bind(JSON.stringify(names)).first<{n:number}>();
 return result?.n===names.length;
}
export async function readVendorDirectory(db:D1Database) {
  // Missing additive migration must not break the existing report.
  const tables=await db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('upstream_directory_presets','upstream_directory_vendors','upstream_directory_vendor_history')").first<{n:number}>();
  if(tables?.n!==3)return null;
  const monitoringReady=await vendorAlertSchema(db);
  const [presets,vendors,graphs,alerts] = await Promise.all([
    db.prepare("SELECT id,kind,value FROM upstream_directory_presets ORDER BY kind,value,id").all<Preset>(),
    db.prepare("SELECT id,name,category,details,logo_key,contract_key,revision FROM upstream_directory_vendors ORDER BY name,category,id LIMIT 300").all<Vendor>(),
    monitoringReady?db.prepare("SELECT g.id,g.graph_title AS title,g.interface_name,r.name AS router_name FROM network_graph_definitions g JOIN network_ingest_routers r ON r.id=g.device_id AND r.is_active=1 WHERE "+activeGraph+" ORDER BY r.name,g.graph_title,g.id LIMIT 300").all<VendorGraph>():null,
    monitoringReady?db.prepare("SELECT vendor_id,condition,detected_at_ms,resolved_at_ms,utilization_pct,delivery_status,delivery_reason FROM upstream_directory_alert_candidates ORDER BY detected_at_ms DESC,id LIMIT 300").all<VendorAlert>():null,
  ]);
  if(!presets.success||!vendors.success||(graphs&&!graphs.success)||(alerts&&!alerts.success))throw new Error("Directory read could not be verified.");
  return {presets:presets.results,graphs:graphs?.results??[],alerts:alerts?.results??[],monitoringReady,vendors:vendors.results.map(({details,logo_key,contract_key,...rest})=>({...rest,details:JSON.parse(details) as Record<string,string>,hasLogo:!!logo_key,hasContract:!!contract_key}))};
}
function normalizeIp(value:string,v6:boolean){
  if(v6){
    if(!/^[\da-f:.]+$/i.test(value)||!value.includes(":"))throw new VendorDirectoryInputError("Invalid IPv6 address.");
    try{new URL("http://["+value+"]");}catch{throw new VendorDirectoryInputError("Invalid IPv6 address.");}
  } else if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(value)||value.split(".").some(part=>Number(part)>255||String(Number(part))!==part))throw new VendorDirectoryInputError("Invalid IPv4 address.");
}
export async function writeVendorDirectory(env:Env,form:FormData,staffId:number,intent:string) {
  const value=(key:string,max?:number)=>setting(form.get(key)??"",max);
  if(intent==="vendor-import-presets"){
    const result=await env.DB.batch(Object.entries(presetDefaults).flatMap(([kind,items]) => items.map((item,i)=>env.DB.prepare("INSERT OR IGNORE INTO upstream_directory_presets (id,kind,value,updated_by) VALUES (?,?,?,?)").bind(kind+"-"+i,kind,item,staffId))));
    if(result.some(r=>!r.success))throw new Error("Preset import was not verified.");
    return "Defaults imported. Existing edits were kept.";
  }
  if(intent==="vendor-save-preset"){
    const id=value("id"),kind=value("kind"),preset=value("value");
    if(!idPattern.test(id)||!Object.hasOwn(presetDefaults,kind)||!preset)throw new VendorDirectoryInputError("Invalid preset.");
    if(kind==="bandwidth")bounded(preset,0.01,1000000);
    if(kind==="threshold")bounded(preset,0.01,100);
    const result=await env.DB.prepare("UPDATE upstream_directory_presets SET value=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND kind=?").bind(preset,staffId,id,kind).run();
    if(!result.success||result.meta.changes!==1)throw new Error("Preset save was not verified.");
    return "Preset updated.";
  }
  if(intent!=="vendor-save")throw new VendorDirectoryInputError("Unknown directory action.");
  const requestedId=value("id"),id=requestedId||crypto.randomUUID(),name=value("name"),category=value("category");
  if(!uuidPattern.test(id)||!name||!category)throw new VendorDirectoryInputError("Vendor name and category are required.");
  const details=Object.fromEntries(vendorFields.map(field=>[field,value(field,field.endsWith("Mapping")||field==="ipBlocks"?1000:180)]));
  if(details.asn)bounded(details.asn,1,4294967295,true);
  if(details.vlan)bounded(details.vlan,1,4094,true);
  if(details.bandwidth)bounded(details.bandwidth,0.01,1000000);
  if(details.alertCooldown)bounded(details.alertCooldown,1,1440,true);
  if(details.monitorGraphId){
    const graphId=bounded(details.monitorGraphId,1,Number.MAX_SAFE_INTEGER,true);
    if(!await vendorAlertSchema(env.DB))throw new VendorDirectoryInputError("Monitoring setup is not ready.");
    const graph=await env.DB.prepare("SELECT g.id FROM network_graph_definitions g JOIN network_ingest_routers r ON r.id=g.device_id AND r.is_active=1 WHERE g.id=? AND "+activeGraph).bind(graphId).first();
    if(!graph)throw new VendorDirectoryInputError("Choose an active MikroTik interface graph.");
  }
  if(details.threshold)bounded(details.threshold,0.01,100);
  if(details.ipv4Peer)normalizeIp(details.ipv4Peer,false);
  if(details.ipv6Peer)normalizeIp(details.ipv6Peer,true);
  for(const block of details.ipBlocks.split(/[\s,;]+/).filter(Boolean)){
    const [address,prefix,...rest]=block.split("/"),v6=address.includes(":");
    if(!prefix||rest.length)throw new VendorDirectoryInputError("Use CIDR notation for network blocks.");
    normalizeIp(address,v6);
    bounded(prefix,0,v6?128:32,true);
  }
  if(!["","primary","backup"].includes(details.linkRole)||!["","sms","whatsapp"].includes(details.linkDownChannel))throw new VendorDirectoryInputError("Invalid link or channel option.");
  if(details.nocEmail&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.nocEmail))throw new VendorDirectoryInputError("Invalid NOC email.");
  for(const phone of [details.nocPhone,details.nocWhatsApp])if(phone&&!/^\+?[0-9]{5,20}$/.test(phone))throw new VendorDirectoryInputError("Invalid NOC phone.");
  const configuredRates=new Set<string>();
  const rates=value("rates",6000);
  for(const row of rates.split(/\r?\n/).filter(row=>row.trim())){
    const [rawCategory,amount,vat,ait,...extra]=row.split(",").map(field=>field.trim());
    if(!rawCategory||extra.length||configuredRates.has(rawCategory.toLowerCase())||![amount,vat,ait].every(Boolean))throw new VendorDirectoryInputError("Use one rate row per category: category, buy rate, VAT %, AIT %.");
    configuredRates.add(rawCategory.toLowerCase());
    bounded(amount,0,1000000000);bounded(vat,0,100);bounded(ait,0,100);
  }
  const existing=requestedId?await env.DB.prepare("SELECT id,revision,logo_key,contract_key FROM upstream_directory_vendors WHERE id=?").bind(id).first<Vendor>():null;
  if (requestedId&&(!existing||String(existing.revision)!==value("revision")))throw new VendorDirectoryInputError("This record changed. Reload before saving.");
  const fileFor=async(kind:AssetKind,previous?:string|null)=>{
    const file=form.get(kind);
    return file&&typeof file!=="string"&&file.size?saveAsset(env,kind,file):previous??null;
  };
  const logo=await fileFor("logo",existing?.logo_key);
  const contract=await fileFor("contract",existing?.contract_key);
  const json=JSON.stringify({...details,rates});
  const result=existing
    ?await env.DB.prepare("UPDATE upstream_directory_vendors SET name=?,category=?,details=?,logo_key=?,contract_key=?,revision=revision+1,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND revision=?").bind(name,category,json,logo,contract,staffId,id,existing.revision).run()
    :await env.DB.prepare("INSERT INTO upstream_directory_vendors (id,name,category,details,logo_key,contract_key,updated_by) VALUES (?,?,?,?,?,?,?)").bind(id,name,category,json,logo,contract,staffId).run();
  if(!result.success||result.meta.changes!==1)throw new Error("Vendor save could not be verified.");
  return "Vendor saved.";
}

const evidenceSql = `
WITH evaluation AS (
  SELECT ? AS now_ms,? AS oldest_ms
), configured AS (
  SELECT v.id AS vendor_id,g.id AS graph_id,g.device_id,g.interface_name,
    json_extract(v.details,'$.linkDownChannel') AS channel,
    CAST(json_extract(v.details,'$.threshold') AS REAL) AS threshold,
    CAST(json_extract(v.details,'$.bandwidth') AS REAL)*1000000 AS capacity_bps,
    IFNULL(NULLIF(CAST(json_extract(v.details,'$.alertCooldown') AS INTEGER),0),15)*60000 AS cooldown_ms
  FROM upstream_directory_vendors v
  JOIN network_graph_definitions g ON g.id=CAST(json_extract(v.details,'$.monitorGraphId') AS INTEGER)
    AND g.enabled=1 AND g.device_type='mikrotik' AND lower(g.interface_name)<>'aggregate'
  JOIN network_ingest_routers r ON r.id=g.device_id AND r.is_active=1
), link AS (
  SELECT c.vendor_id,c.graph_id,c.cooldown_ms,c.channel,'link_down' AS condition,
    l.status='down' AS alarming,
    CAST(unixepoch(l.last_changed_at)*1000 AS INTEGER) AS observed_at_ms,
    'link:' || l.last_changed_at AS source_id,NULL AS utilization_pct
  FROM configured c JOIN network_router_link_state l
    ON l.router_id=c.device_id AND l.interface_name=c.interface_name
  CROSS JOIN evaluation e
  WHERE l.status IN ('up','down') AND l.link_type IN ('interface','upstream','wan')
    AND unixepoch(l.last_seen_at)*1000 BETWEEN e.oldest_ms AND e.now_ms
    AND unixepoch(l.last_changed_at)*1000<=unixepoch(l.last_seen_at)*1000
), traffic AS (
  SELECT c.vendor_id,c.graph_id,c.cooldown_ms,'' AS channel,'high_utilization' AS condition,
    max(t.rx_bps,t.tx_bps)*100/c.capacity_bps>=c.threshold AS alarming,
    CAST(ROUND((julianday(t.source_timestamp)-2440587.5)*86400000) AS INTEGER) AS observed_at_ms,
    'traffic:' || t.id || ':' || t.event_id AS source_id,
    max(t.rx_bps,t.tx_bps)*100/c.capacity_bps AS utilization_pct
  FROM configured c
  JOIN network_traffic_samples t ON t.id=(
    SELECT s.id FROM network_traffic_samples s CROSS JOIN evaluation w
    WHERE s.router_id=c.device_id AND s.interface_name=c.interface_name
      AND s.source_timestamp BETWEEN strftime('%Y-%m-%dT%H:%M:%fZ',w.oldest_ms/1000.0,'unixepoch')
        AND strftime('%Y-%m-%dT%H:%M:%fZ',w.now_ms/1000.0,'unixepoch')
    ORDER BY s.source_timestamp DESC,s.id DESC LIMIT 1
  )
  CROSS JOIN evaluation e
  WHERE c.capacity_bps>0 AND c.threshold>0 AND c.threshold<=100
    AND t.rx_bps>=0 AND t.tx_bps>=0
    AND unixepoch(t.received_at)*1000 BETWEEN e.oldest_ms AND e.now_ms
), evidence AS (
  SELECT * FROM link UNION ALL SELECT * FROM traffic
)`;

// Silence is neither DOWN nor recovery. Fresh identity-matched evidence only.
export async function evaluateUpstreamVendorAlerts(db:D1Database,now=Date.now()){
  if(!Number.isSafeInteger(now)||now<=0)throw Error("Invalid scheduler timestamp.");
  if(!await vendorAlertSchema(db))return {generated:0,resolved:0,ready:false};
  // Two normal 5-minute poll intervals. This is evidence freshness, not a tenant threshold.
  const oldest=now-10*60_000;
  const [closed,opened]=await db.batch([
    db.prepare(evidenceSql+`
      UPDATE upstream_directory_alert_candidates AS incident SET resolved_at_ms=?
      WHERE incident.resolved_at_ms IS NULL AND EXISTS (
        SELECT 1 FROM evidence e WHERE e.vendor_id=incident.vendor_id AND e.graph_id=incident.graph_id AND e.condition=incident.condition
          AND NOT e.alarming AND e.observed_at_ms>incident.observed_at_ms
      )`).bind(now,oldest,now),
    db.prepare(evidenceSql+`
      INSERT OR IGNORE INTO upstream_directory_alert_candidates
        (id,vendor_id,graph_id,condition,observed_at_ms,detected_at_ms,utilization_pct,channel_preference,delivery_status,delivery_reason)
      SELECT e.vendor_id || ':' || e.graph_id || ':' || e.condition || ':' || e.source_id,e.vendor_id,e.graph_id,e.condition,
        e.observed_at_ms,?,e.utilization_pct,
        CASE WHEN e.channel IN ('sms','whatsapp') THEN e.channel ELSE '' END,
        CASE WHEN e.channel IN ('sms','whatsapp') THEN 'blocked' ELSE 'internal' END,
        CASE WHEN e.channel IN ('sms','whatsapp') THEN 'No verified vendor delivery adapter is configured. No message was sent.'
          ELSE 'External delivery is off. No message was sent.' END
      FROM evidence e WHERE e.alarming AND NOT EXISTS (
        SELECT 1 FROM upstream_directory_alert_candidates p WHERE p.vendor_id=e.vendor_id AND p.graph_id=e.graph_id AND p.condition=e.condition
          AND (p.resolved_at_ms IS NULL OR p.resolved_at_ms+e.cooldown_ms>? OR p.observed_at_ms>=e.observed_at_ms)
      )`).bind(now,oldest,now,now),
  ]);
  if(!closed?.success||!opened?.success)throw Error("Vendor candidate batch could not be verified.");
  return {generated:opened.meta.changes,resolved:closed.meta.changes,ready:true};
}

