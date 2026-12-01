import { getClientSession } from "./client-auth.server";
import { isSameOrigin } from "./auth.server";
import { assistantConfig, handleServiceRequest, supportChannelEnabled, supportError, supportHeaders, supportTenant, ticketSubjects, type SupportEnv } from "./support-assistant.server";
import { nearestSplitter, verifiedOpticalSource } from "./smart-noc.server";

export type SupportChannel="portal"|"app";
const intentRules=[
  ["cut",/ইঁদুর|ইদুর|তার কাটা|ফাইবার কাটা|rat.{0,20}(cut|chew)|cable.{0,12}cut|tar kata|idur/i],
  ["move",/ঠিকানা|বাসা বদল|বাসা পরিবর্তন|address|home shift|basha bodol|basa shift/i],
  ["room",/রুম|ঘর বদল|room|ghor/i],["wifi",/wifi|wi-fi|ওয়াইফাই|ওয়াইফাই|ওয়াই-ফাই/i],
  ["bill",/বিল|মেয়াদ|মেয়াদ|bill|expir|meyad|balance/i],
  ["network",/সিগনাল|অফলাইন|সংযোগ|আউটেজ|\bnetwork\b|\bconnection\b|optical|pon|onu|internet|pppoe|offline|rx|net nai|নেট/i]
] as const;
const abusive=/(?:\b(?:fuck|motherfucker|bastard|khanki|madarchod)\b|খানকি|মাদারচোদ|বোকাচোদ)/iu;
const secret=/(?:password|passphrase|otp|pin|পাসওয়ার্ড|পাসওয়ার্ড|ওটিপি)\s*[:=]\s*\S+/iu;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function assistantAccess(env:SupportEnv,request:Request,channel:SupportChannel) {
  const session=await getClientSession(env,request,{throwOnError:true});
  if(!session)return supportError(401,"Customer login required");
  const tenant=await supportTenant(env);
  const config=await assistantConfig(env.DB,tenant);
  if(!supportChannelEnabled(config,channel))return supportError(404,"Unavailable");
  return {session,tenant,config};
}
export async function supportHistory(env:SupportEnv,request:Request,channel:SupportChannel){
  const {session,tenant}=await assistantAccess(env,request,channel);
  const history=await env.DB.prepare("SELECT m.request_id,m.sender,m.original_message,m.flagged,m.created_at,v.id AS revision,v.body AS edited_message FROM support_assistant_messages m LEFT JOIN support_assistant_revisions v ON m.sender='customer' AND v.id=(SELECT max(r.id) FROM support_assistant_revisions r WHERE r.tenant_id=m.tenant_id AND r.customer_id=m.customer_id AND r.request_id=m.request_id) WHERE m.tenant_id=? AND m.customer_id=? ORDER BY m.rowid DESC LIMIT 50")
    .bind(tenant,session.customerId).all();
  return Response.json({messages:history.results.reverse()},{headers:supportHeaders});
}
export async function supportPost(env:SupportEnv,request:Request,channel:SupportChannel) {
  if(request.method!=="POST" || !isSameOrigin(request))return supportError(403,"Invalid origin or method");
  if(!request.headers.get("Content-Type")?.startsWith("application/json"))return supportError(415,"JSON required");
  const {session,tenant,config}=await assistantAccess(env,request,channel),customer=session.customerId,db=env.DB;
  const input=await request.json().catch(()=>null) as Record<string,unknown>|null;
  const bangla=input?.language==="bn";
  if(input?.op==="edit" || input?.op==="hide"){
    if(typeof input.requestId!=="string" || !uuid.test(input.requestId))return supportError(400,"Invalid original");
    const body=input.op==="hide"?null:typeof input.message==="string"?input.message.trim():input.message;
    if(body!==null&&(typeof body!=="string"||!body.trim()||body.length>1600||secret.test(body)||abusive.test(body)))return supportError(400,"Invalid revision");
    const revisionSource="FROM support_assistant_revisions r WHERE r.tenant_id=m.tenant_id AND r.customer_id=m.customer_id AND r.request_id=m.request_id";
    const currentBody=`CASE WHEN EXISTS(SELECT 1 ${revisionSource}) THEN (SELECT r.body ${revisionSource} ORDER BY r.id DESC LIMIT 1) ELSE m.original_message END`;
    const current=()=>db.prepare(`SELECT m.flagged,${currentBody} AS body,(SELECT COUNT(*) ${revisionSource}) AS revisions
      FROM support_assistant_messages m WHERE m.tenant_id=? AND m.customer_id=? AND m.request_id=? AND m.sender='customer'`)
      .bind(tenant,customer,input.requestId).first<{flagged:number;body:string|null;revisions:number}>();
    const before=await current();
    if(!before||before.flagged)return supportError(403,bangla?"মেসেজটি লক করা আছে।":"Message locked");
    if(before.body===body)return Response.json({success:true,unchanged:true},{headers:supportHeaders});
    // Limits and latest-body deduplication share the write, including concurrent requests.
    const result=await db.prepare(`INSERT INTO support_assistant_revisions(tenant_id,customer_id,request_id,body,ip_address)
      SELECT m.tenant_id,m.customer_id,m.request_id,?,? FROM support_assistant_messages m
      WHERE m.tenant_id=? AND m.customer_id=? AND m.request_id=? AND m.sender='customer' AND m.flagged=0
      AND (SELECT COUNT(*) FROM support_assistant_revisions recent WHERE recent.tenant_id=m.tenant_id AND recent.customer_id=m.customer_id AND recent.created_at>=datetime('now','-1 minute'))<?
      AND (SELECT COUNT(*) ${revisionSource})<? AND (${currentBody}) IS NOT ?`)
      .bind(body,request.headers.get("CF-Connecting-IP"),tenant,customer,input.requestId,config.revision_rate_per_minute,config.max_revisions_per_message,body).run();
    if(!result.meta.changes){
      const after=await current();
      if(!after||after.flagged)return supportError(403,bangla?"মেসেজটি লক করা আছে।":"Message locked");
      if(after.body===body)return Response.json({success:true,unchanged:true},{headers:supportHeaders});
      if(after.revisions>=config.max_revisions_per_message)return supportError(409,bangla?"এই মেসেজের এডিট বা সরানোর সীমা শেষ হয়েছে। আসল মেসেজ সংরক্ষিত আছে।":"This message has reached its edit/remove limit. The original remains preserved.");
      return supportError(429,bangla?"অনেকবার এডিট বা সরানো হয়েছে। এক মিনিট অপেক্ষা করে আবার চেষ্টা করুন।":"Too many edits or removals. Please wait one minute before trying again.",{"Retry-After":"60"});
    }
    return Response.json({success:true},{headers:supportHeaders});
  }
  if(!input || typeof input.message!=="string" || !input.message.trim() || input.message.length>1600 || typeof input.requestId!=="string" || !uuid.test(input.requestId))return supportError(400,"Invalid message");
  const message=input.message, id=input.requestId, lang=input.language==="bn"?"bn":"en";
  if(secret.test(message))return supportError(400,"Remove credentials from the message");
  const ip=request.headers.get("CF-Connecting-IP");
  const keys=[tenant,customer,id] as const;
  const flagged=abusive.test(message);
  const pair=()=>db.prepare("SELECT sender,original_message FROM support_assistant_messages WHERE tenant_id=? AND customer_id=? AND request_id=?").bind(...keys).all<{sender:string;original_message:string}>();
  const same=await pair();
  if(same.results.some(r=>r.sender==="customer"&&r.original_message!==message))return supportError(409,"Request identifier already used");
  const reply=same.results.find(r=>r.sender==="system");
  if(reply)return Response.json({success:true,flagged,answer:reply.original_message},{headers:supportHeaders});
  // The rate limit and deduplication operate in the same SQLite write statement.
  const save=await db.prepare("INSERT OR IGNORE INTO support_assistant_messages(tenant_id,customer_id,request_id,sender,original_message,ip_address,flagged) SELECT ?,?,?,'customer',?,?,? WHERE (SELECT COUNT(*) FROM support_assistant_messages WHERE tenant_id=? AND customer_id=? AND sender='customer' AND created_at>=datetime('now','-1 minute'))<?")
    .bind(...keys,message,ip,flagged?1:0,tenant,customer,config.message_rate_per_minute).run();
  if(!save.meta.changes && !(await pair()).results.some(r=>r.sender==="customer"&&r.original_message===message))return supportError(429,bangla?"অনেকগুলো মেসেজ পাঠানো হয়েছে। নতুন মেসেজ পাঠানোর আগে এক মিনিট অপেক্ষা করুন।":"Too many messages. Please wait one minute before sending another message.",{"Retry-After":"60"});
  const bn=lang==="bn";
  const operator=await db.prepare("SELECT operator_id FROM support_assistant_conversations WHERE tenant_id=? AND customer_id=?").bind(tenant,customer).first<{operator_id:number|null}>();
  const detected=intentRules.find(([,rule])=>rule.test(message))?.[0];
  const intent=detected==="wifi" && !/password|pass.?word|পাসওয়ার্ড|পাসওয়ার্ড|পাসওয়ার্ড|পরিবর্তন|বদল|change|bodol|pass change/iu.test(message)?"network":detected;
  let answer:string;
  if(flagged)answer=bn?"অনুগ্রহ করে শালীন ভাষায় সমস্যাটি জানান।":"Please describe the issue respectfully.";
  else if(operator?.operator_id)answer=bn?"আপনার মেসেজ সাপোর্ট স্টাফের কাছে পৌঁছেছে।":"Your message is in the staff conversation.";
  else if(intent==="bill"){
    const c=await db.prepare("SELECT monthly_bill,expire_date FROM customers WHERE id=? AND archived_at IS NULL").bind(customer).first<{monthly_bill:number|null;expire_date:string|null}>();
    answer=bn?`মাসিক বিল: ${c?.monthly_bill??"—"}। মেয়াদ: ${c?.expire_date??"—"}।`:`Monthly bill: ${c?.monthly_bill??"Unavailable"}. Expires: ${c?.expire_date??"Unavailable"}.`;
  } else if(intent==="network"){
    const freshness="-"+config.telemetry_max_age_seconds+" seconds";
    const [status,onu]=await Promise.all([
      db.prepare("SELECT connection_status FROM customer_connection_state WHERE customer_id=? AND datetime(last_checked_at) BETWEEN datetime('now',?) AND datetime('now')").bind(customer,freshness).first<{connection_status:string}>(),
      db.prepare("SELECT o.rx_power_dbm,o.status,(SELECT clients FROM support_pon_incidents i WHERE i.tenant_id=? AND i.olt_id=d.id AND i.pon_key=o.pon_port_key AND datetime(i.last_seen)>=datetime('now','-15 minutes') AND o.status IN ('offline','los')) AS outage "+verifiedOpticalSource+" AND c.id=? AND datetime(o.last_seen_at) BETWEEN datetime('now',?) AND datetime('now')").bind(tenant,1,0,customer,freshness).first<{rx_power_dbm:number|null;status:string;outage:number|null}>()
    ]);
    const unknown=bn?"তথ্য নেই":"Unavailable";
    answer=`${bn?"সংযোগের অবস্থা":"Connection status"}: ${status?.connection_status??unknown}. ONU: ${onu?.status??unknown}. Rx: ${onu?.rx_power_dbm==null?unknown:onu.rx_power_dbm+" dBm"}.`;
    if(onu?.outage)answer+=bn?" এই PON-এ বিভ্রাট শনাক্ত হয়েছে। রক্ষণাবেক্ষণ চলছে।":" An outage was detected on your PON. Maintenance assistance is in progress.";
  } else if(intent){
    let description=message;
    if(intent==="move"){
      const address=typeof input.address==="string"?input.address.trim():"";
      if(!address || address.length>400 || typeof input.lat!=="number" || !Number.isFinite(input.lat) || Math.abs(input.lat)>90 || typeof input.lon!=="number" || !Number.isFinite(input.lon)||Math.abs(input.lon)>180){
        return Response.json({success:true,needsAddress:true,answer:bn?"নতুন ঠিকানা ও GPS অবস্থান দিন।":"Enter your new address and GPS location."},{headers:supportHeaders});
      }
      const splitter=await nearestSplitter(db,customer,input.lat,input.lon);
      description+="\n"+address+"\nGPS "+input.lat+", "+input.lon+"\n"+(splitter?"Available splitter: "+splitter.name:"No available splitter found in the assigned service area");
    }
    const res=await handleServiceRequest(env,customer,id,intent,config,lang,description);
    if(res.mode==="processing")return Response.json({success:true,pending:true,answer:bn?"অনুরোধটি প্রক্রিয়াধীন।":"Your request is processing."},{status:202,headers:supportHeaders});
    answer=res.mode==="ticket" ? (bn?`সাপোর্ট টিকিট #${res.ticketId} · ${ticketSubjects[intent]}`:`Support ticket #${res.ticketId} · ${ticketSubjects[intent]}`)+(res.guide?"\n\n"+res.guide:"")
      : (bn?"ম্যানেজমেন্ট সিস্টেম অনুরোধটি গ্রহণ করেছে।":"The management system accepted your request.")+" "+res.reference;
  } else {
    const rules=config.knowledge_rules.split("\n").map(line=>line.split("=>")).find(([k,v])=>k?.trim()&&v?.trim()&&message.toLowerCase().includes(k.trim().toLowerCase()));
    answer=rules?.[1]?.trim() || (bn?"বিল, মেয়াদ, নেটওয়ার্ক স্ট্যাটাস, WiFi পরিবর্তন, তার কাটা বা বাসা বদল সম্পর্কে লিখুন।":"Ask about your bill, expiry, network status, WiFi, a damaged cable or moving service.");
  }
  await db.prepare("INSERT OR IGNORE INTO support_assistant_messages(tenant_id,customer_id,request_id,sender,original_message) VALUES(?,?,?,'system',?)").bind(...keys,answer).run();
  const recorded=(await pair()).results.find(r=>r.sender==="system");
  return Response.json({success:true,flagged,answer:recorded?.original_message??answer},{headers:supportHeaders});
}
