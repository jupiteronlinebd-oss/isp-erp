import {readFileSync,writeFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {validateInstallationManifest} from "../../scripts/tenant-installation-preflight.mjs";

// Generate installation configuration offline. The caller supplies the complete
// allocation manifest, so duplicate business resources can be detected before output.
export function monitoringProfile(manifest,tenantId,registryId,publicKey,compatibilityDate){
  const review=validateInstallationManifest(manifest);
  if(!review.ok||manifest.schemaVersion!==1)throw Error("Invalid tenant resource assignments");
  const tenant=manifest.tenants.find(t=>t.tenantId===tenantId);
  if(!tenant||tenant.domains.length!==1)throw Error("Choose a tenant with one canonical monitoring origin");
  if(!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(registryId)||manifest.tenants.some(t=>t.databaseId.toLowerCase()===registryId.toLowerCase()))throw Error("The registry must be separate from every tenant database");
  if(!/^[A-Za-z0-9_-]{43}$/.test(publicKey)||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(compatibilityDate))throw Error("Supply the installation license public key and reviewed compatibility date");
  const origin="https://"+tenant.domains[0];
  return {
    name:tenant.workerName,main:"./workers/app.ts",compatibility_date:compatibilityDate,compatibility_flags:["nodejs_compat"],
    workers_dev:false,preview_urls:false,routes:[{pattern:tenant.domains[0],custom_domain:true}],assets:{directory:"./build/client"},
    vars:{ISP_PRODUCT_MODE:"monitoring",ERP_INSTALL_MODE:"isolated-d1-v1",ERP_INSTALL_ORIGIN:origin,STAFF_WEBAUTHN_ORIGIN:origin,ERP_LICENSE_PUBLIC_KEY:publicKey,
      PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:tenant.tenantId},
    triggers:{crons:["*/5 * * * *","0 2 * * *"]},
    d1_databases:[{binding:"DB",database_id:tenant.databaseId},{binding:"PAYMENT_POLICY_DB",database_id:registryId}],
    kv_namespaces:[{binding:"CACHE",id:tenant.cacheNamespaceId}],r2_buckets:Object.entries(tenant.buckets).map(([binding,bucket_name])=>({binding,bucket_name}))
  };
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [manifest,tenant,registry,key,date,output]=process.argv.slice(2);
  if(!output)throw Error("Usage: node packages/monitoring/prepare.mjs manifest.json tenant-id registry-uuid public-key compatibility-date output.json");
  const profile=monitoringProfile(JSON.parse(readFileSync(manifest,"utf8")),tenant,registry,key,date);
  writeFileSync(output,JSON.stringify(profile,null,2)+"\n",{flag:"wx",mode:0o600});
}
