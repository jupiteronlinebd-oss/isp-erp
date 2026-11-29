import type {LicenseClaims} from "../server/license/verifier";
import {verifyLicense} from "../server/license/verifier";
import {installationTenant} from "./installation-identity.server";
import type {AuthEnv} from "./auth.server";
export type SyncEnv=AuthEnv & {ERP_INSTALL_ORIGIN?:string;ERP_LICENSE_PUBLIC_KEY?:string;SAAS_LICENSE_SYNC_ORIGIN?:string;ERP_INSTANCE_ED25519_PKCS8?:string;SAAS_LICENSE_SYNC_TOKEN?:string};
export function packageWrite(db:D1Database,tenant:string,license:LicenseClaims,token:string){
 if(!license.limits||!license.issued_at_ms)return null;
 const l=license.limits;
 return db.prepare("INSERT INTO tenant_signed_package_limits(tenant_id,issued_ms,clients,routers,pops,expires_ms) SELECT tenant_id,?,?,?,?,? FROM tenant_installation_state WHERE tenant_id=? AND signed_license=? ON CONFLICT(tenant_id) DO UPDATE SET issued_ms=excluded.issued_ms,clients=excluded.clients,routers=excluded.routers,pops=excluded.pops,expires_ms=excluded.expires_ms WHERE excluded.issued_ms>tenant_signed_package_limits.issued_ms").bind(license.issued_at_ms,l.clients,l.routers,l.pops,license.expires_at==="lifetime"?null:Date.parse(license.expires_at),tenant,token);
}
export async function syncTenantPackage(env:SyncEnv){
 if(!env.SAAS_LICENSE_SYNC_ORIGIN||!env.SAAS_LICENSE_SYNC_TOKEN||!env.ERP_LICENSE_PUBLIC_KEY||!env.ERP_INSTALL_ORIGIN)return;
 const url=new URL(env.SAAS_LICENSE_SYNC_ORIGIN);
 if(url.protocol!=="https:"||url.origin!==env.SAAS_LICENSE_SYNC_ORIGIN||url.username||url.password||url.port||!/^[A-Za-z0-9_-]{43}$/.test(env.SAAS_LICENSE_SYNC_TOKEN))throw Error("Invalid license service configuration");
 const tenant=await installationTenant(env);
 url.pathname="/saas/license-sync";url.searchParams.set("tenant_id",tenant);
 const headers=new Headers({Authorization:"Bearer "+env.SAAS_LICENSE_SYNC_TOKEN});
 if(env.ERP_INSTANCE_ED25519_PKCS8){
  const time=String(Date.now()),origin=env.ERP_INSTALL_ORIGIN;
  const key=await crypto.subtle.importKey("pkcs8",Uint8Array.from(atob(env.ERP_INSTANCE_ED25519_PKCS8),s=>s.charCodeAt(0)),"Ed25519",false,["sign"]);
  const sig=await crypto.subtle.sign("Ed25519",key,new TextEncoder().encode(["ERP-HEARTBEAT-V1",tenant,origin,time].join("\n")));
  headers.set("X-ERP-Installation",origin);headers.set("X-ERP-Signed-At",time);
  headers.set("X-ERP-Signature",btoa(String.fromCharCode(...new Uint8Array(sig))).replaceAll("+","-").replaceAll("/","_").replaceAll("=",""));
 }
 const r=await fetch(url,{headers,redirect:"error",signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw Error("License service unavailable");
 const token=await r.text(),verified=await verifyLicense(token,env.ERP_LICENSE_PUBLIC_KEY,{tenantId:tenant,origin:env.ERP_INSTALL_ORIGIN});
 if(verified.status!=="active"||!verified.claims.limits||!verified.claims.issued_at_ms)throw Error("Package signature, scope or expiry rejected");
 const write=packageWrite(env.DB,tenant,verified.claims,token)!;
 await env.DB.batch([env.DB.prepare("UPDATE tenant_installation_state SET signed_license=? WHERE tenant_id=? AND NOT EXISTS(SELECT 1 FROM tenant_signed_package_limits WHERE tenant_id=? AND issued_ms>=?)").bind(token,tenant,tenant,verified.claims.issued_at_ms),write]);
}
