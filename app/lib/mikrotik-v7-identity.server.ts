// Binding primitive for a future approved v7-only enrollment adapter.
// Not a route; never consumes browser claims or enables write authorization.
// The caller must independently authenticate the existing router transport
// and resolve the exact inventory router ID before calling this function.
import {paymentPortalTenant,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
export type VerifiedV7Transport={routerId:number;mode:"agent"|"hybrid";credentialHash:string};
export type V7IdentityEvidence={serial_kind:"routerboard"|"software-id";serial:string;identity:string;board_name:string;routeros_version:string};
const safeText=(v:unknown,max:number)=>typeof v==="string"&&v.trim().length>0&&v===v.trim()&&v.length<=max&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(v);
export function parseV7IdentityEvidence(raw:unknown):V7IdentityEvidence|null{
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
 const v=raw as Record<string,unknown>,keys=["serial_kind","serial","identity","board_name","routeros_version"];
 if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k))||
    (v.serial_kind!=="routerboard"&&v.serial_kind!=="software-id")||
    typeof v.serial!=="string"||!/^[A-Za-z0-9_-]{4,64}$/.test(v.serial)||
    /^(?:unknown|none|null|0+)$/i.test(v.serial)||!safeText(v.identity,64)||!safeText(v.board_name,80)||
    typeof v.routeros_version!=="string"||!/^7\.\d+(?:\.\d+)?(?:[A-Za-z0-9.+() -]{0,24})$/.test(v.routeros_version))return null;
 return {serial_kind:v.serial_kind,serial:v.serial.toUpperCase(),identity:v.identity as string,board_name:v.board_name as string,routeros_version:v.routeros_version};
}
export async function bindV7RouterIdentity(env:PaymentPolicyEnv,transport:VerifiedV7Transport,raw:unknown){
 const tenant=paymentPortalTenant(env),evidence=parseV7IdentityEvidence(raw);
 const reject={bound:false,writeAllowed:false as const};
 if(!tenant||!evidence||!Number.isSafeInteger(transport.routerId)||transport.routerId<=0||
    !["agent","hybrid"].includes(transport.mode)||!/^[a-f0-9]{64}$/.test(transport.credentialHash))return reject;
 // Fence by the current (not staged/pending) active agent credential. Existing
 // API/API-SSL/SNMP and old agent endpoints are not changed. An opted-in future
 // enrollment row must already exist for the authenticated router.
 const fence="EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens t JOIN erp_mikrotik_routers r ON r.id=t.router_id WHERE t.router_id=? AND t.is_active=1 AND r.is_active=1 AND t.token_hash=? AND (r.connection_mode='router_agent' OR (?='hybrid' AND EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent' AND m.enabled=1))))";
 try{
  // First valid evidence binds atomically; a different router's existing serial
  // cannot be claimed. Subsequent evidence must match exactly. No heartbeat
  // write churn: repeat identical evidence returns a readback only.
  await env.DB.prepare("UPDATE mikrotik_v7_identity_locks SET serial_kind=?,serial_value=?,identity=?,board_name=?,routeros_version=?,bound_at_ms=? WHERE tenant_id=? AND router_id=? AND mode=? AND serial_value IS NULL AND "+fence)
   .bind(evidence.serial_kind,evidence.serial,evidence.identity,evidence.board_name,evidence.routeros_version,Date.now(),tenant,transport.routerId,transport.mode,transport.routerId,transport.credentialHash,transport.mode).run();
  const row=await env.DB.prepare("SELECT serial_kind,serial_value FROM mikrotik_v7_identity_locks WHERE tenant_id=? AND router_id=? AND mode=? AND "+fence)
   .bind(tenant,transport.routerId,transport.mode,transport.routerId,transport.credentialHash,transport.mode).first<{serial_kind:string|null;serial_value:string|null}>();
  return {bound:row?.serial_kind===evidence.serial_kind&&row.serial_value===evidence.serial,writeAllowed:false as const};
 }catch{return reject;}
}
