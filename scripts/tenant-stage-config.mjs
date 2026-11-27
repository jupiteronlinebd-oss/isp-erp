// Offline staging configuration generation. Does not provision or deploy.
// Pass the authoritative manifest and the current production Wrangler config.
import {validateInstallationManifest} from "./tenant-installation-preflight.mjs";
const safeName=v=>typeof v==="string"&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v);
export function makeTenantStageConfig({manifest,tenantId,hostname,databaseName,productionConfig,expectedSourceSha,accessAudience,accessEmails,accessIssuer}={}){
 if(!validateInstallationManifest(manifest).ok||!/^[a-f0-9]{40}$/.test(expectedSourceSha||""))throw Error("Invalid reviewed staging manifest or source");
 const t=manifest.tenants.find(x=>x.tenantId===tenantId);
 if(!t||!t.domains.includes(hostname)||!safeName(databaseName)||!t.workerName.startsWith("stage-"))throw Error("Explicit staging worker, database and registered hostname required");
 const p=productionConfig,prodDb=p?.d1_databases?.find(x=>x.binding==="DB"),prodCache=p?.kv_namespaces?.find(x=>x.binding==="CACHE");
 const prodBuckets=p?.r2_buckets;
 if(p?.main!=="./workers/app.ts"||p?.assets?.directory!=="./build/client"||!safeName(p.name)||!prodDb?.database_id||!prodDb?.database_name||!prodCache?.id||!Array.isArray(prodBuckets)||!["CUSTOMER_DOCUMENTS","BRAND_ASSETS","BACKUPS","MOBILE_APP_DOWNLOADS"].every(key=>prodBuckets.some(b=>b.binding===key&&b.bucket_name))||!(/^\d{4}-\d{2}-\d{2}$/.test(p.compatibility_date||"")))throw Error("Current production binding inventory required");
 if(t.workerName===p.name||databaseName===prodDb.database_name||t.databaseId===prodDb.database_id||t.cacheNamespaceId===prodCache.id||Object.values(t.buckets).some(name=>prodBuckets.some(b=>b.bucket_name===name))||["erp.jupiterbd.net","portal.jupiterbd.net","bill.jupiterbd.net","jupiterbd.net"].includes(hostname))throw Error("Production resource or hostname is reserved");
 const origin="https://"+hostname;
 // Offline config only. No Access application or MFA policy is created here.
 const accessConfigured=accessAudience!==undefined||accessEmails!==undefined||accessIssuer!==undefined;
 if(accessConfigured&&(typeof accessIssuer!=="string"||!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/.test(accessIssuer)||typeof accessAudience!=="string"||!/^[a-f0-9]{64}$/.test(accessAudience)||!Array.isArray(accessEmails)||accessEmails.length<1||accessEmails.length>20||accessEmails.some(email=>typeof email!=="string"||email.length>200||!/^\S+@[^\s@,]+$/.test(email)||email.split("@").length!==2||email.includes(","))))throw Error("Explicit valid staging Access audience and operator emails required");
 const accessVars=accessConfigured?{TENANT_STAGE_ACCESS_AUD:accessAudience,TENANT_STAGE_ACCESS_ISSUER:accessIssuer,TENANT_STAGE_ACCESS_EMAILS:[...new Set(accessEmails.map(email=>email.toLowerCase()))].join(",")}:{};

 return {
  sourceSha:expectedSourceSha,tenantId,deployAllowed:false,origin,
  // Write this config at repo root only after reviewed actual staging ownership.
  config:{
   name:t.workerName,main:p.main,compatibility_date:p.compatibility_date,compatibility_flags:[...(p.compatibility_flags||[])],
   workers_dev:false,preview_urls:false,assets:{directory:p.assets.directory,run_worker_first:true},
   triggers:{crons:[]},
   vars:{TENANT_STAGE_ID:tenantId,TENANT_STAGE_ORIGIN:origin,PUBLIC_APP_URL:origin,...accessVars},
   d1_databases:[{binding:"DB",database_name:databaseName,database_id:t.databaseId}],
   kv_namespaces:[{binding:"CACHE",id:t.cacheNamespaceId}],
   r2_buckets:Object.entries(t.buckets).map(([binding,bucket_name])=>({binding,bucket_name}))
  },
  identity:{database:{tenant_id:tenantId,origin},kv:{key:"saas:stage-identity:v1",value:JSON.stringify([tenantId,origin])},r2:{key:".saas-stage/identity-v1",value:JSON.stringify([tenantId,origin]),contentType:"application/json"}},
  requiredChecks:["verify actual resource ownership","verify independent secret scope","seed synthetic data only","verify exact domain and TLS","verify dedicated Access issuer, audience, allowed operators and MFA","verify all binding identity markers","explicit staging approval"]
 };
}
