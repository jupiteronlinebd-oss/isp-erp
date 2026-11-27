// Offline preview planning only. Never applies Expo config, allocates a project,
// signs an APK, contacts a tenant, or publishes a release. The registry and
// fingerprints are declarations; actual ownership must be verified separately.
import {validateInstallationManifest} from "../../scripts/tenant-installation-preflight.mjs";
const hex=(value,n)=>typeof value==="string"&&value.length===n&&/^[a-f0-9]+$/.test(value);
const slug=value=>typeof value==="string"&&/^[a-z0-9][a-z0-9-]{0,62}$/.test(value);
const uuid=value=>typeof value==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const scheme=value=>typeof value==="string"&&/^[a-z][a-z0-9-]{2,62}$/.test(value);
function exact(value,keys){
 return value!==null&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
}
export function planWhiteLabelAndroid({installationManifest,preview,existingExpo,existingSigningSha256,expectedSourceSha}={}){
 if(!validateInstallationManifest(installationManifest).ok)throw Error("Invalid installation registry");
 if(!exact(preview,["sourceSha","builds"])||!hex(expectedSourceSha,40)||preview.sourceSha!==expectedSourceSha||!Array.isArray(preview.builds)||preview.builds.length===0)throw Error("Reviewed source and explicit build list required");
 const reserved=existingExpo?.expo;
 if(!reserved?.android?.package||!uuid(reserved?.extra?.eas?.projectId)||!slug(reserved.owner)||!slug(reserved.slug)||!scheme(reserved.scheme)||!hex(existingSigningSha256,64))throw Error("Verified existing app identity and signing fingerprint required");
 const seen={tenant:new Set(),app:new Set([reserved.android.package]),project:new Set([reserved.extra.eas.projectId]),slug:new Set([reserved.owner+"/"+reserved.slug]),scheme:new Set([reserved.scheme]),signing:new Set([existingSigningSha256])};
 const plans=[];
 function unique(key,value){
  if(seen[key].has(value))throw Error("Duplicate or reserved "+key+" identity");
  seen[key].add(value);
 }
 for(const row of preview.builds){
  if(!exact(row,["tenantId","hostname","displayName","expoOwner","expoSlug","expoProjectId","scheme","signingCertificateSha256"]))throw Error("Invalid build fields");
  const tenant=installationManifest.tenants.find(t=>t.tenantId===row.tenantId);
  if(!tenant||!tenant.whiteLabelAppId||!tenant.domains.includes(row.hostname)||row.hostname==="erp.jupiterbd.net")throw Error("Build must belong to a registered non-legacy tenant and its declared ERP domain");
  if(typeof row.displayName!=="string"||row.displayName!==row.displayName.trim()||row.displayName.length<1||row.displayName.length>80||/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(row.displayName)||
   !slug(row.expoOwner)||!slug(row.expoSlug)||!uuid(row.expoProjectId)||!scheme(row.scheme)||!hex(row.signingCertificateSha256,64))throw Error("Invalid build identity");
  unique("tenant",tenant.tenantId);
  unique("app",tenant.whiteLabelAppId);
  unique("project",row.expoProjectId);
  unique("slug",row.expoOwner+"/"+row.expoSlug);
  unique("scheme",row.scheme);
  unique("signing",row.signingCertificateSha256);
  plans.push({
   tenantId:tenant.tenantId,sourceSha:expectedSourceSha,mode:"white-label-preview",releaseAllowed:false,
   apiOrigin:"https://"+row.hostname,
   expoOverrides:{name:row.displayName,owner:row.expoOwner,slug:row.expoSlug,scheme:row.scheme,android:{package:tenant.whiteLabelAppId},extra:{eas:{projectId:row.expoProjectId}}},
   expectedSigningCertificateSha256:row.signingCertificateSha256
  });
 }
 return {schemaVersion:1,sourceSha:expectedSourceSha,plans};
}


/**
 * Preview-only Universal App directory. DNS/TLS and asset ownership MUST be
 * independently attested before a record is marked verified. A tenant's claim
 * or a manifest declaration is not proof. No sessions or network requests here.
 */
export function planUniversalAppDirectory({installationManifest,verifiedTenants,expectedSourceSha}={}) {
 if(!validateInstallationManifest(installationManifest).ok)throw Error("Invalid installation registry");
 if(!hex(expectedSourceSha,40)||!Array.isArray(verifiedTenants))throw Error("Reviewed source and verified tenant list required");
 const allowed=new Map(installationManifest.tenants.map(t=>[t.tenantId,t]));
 const entries=[],ids=new Set(),hosts=new Set();
 const label=value=>typeof value==="string"&&value===value.trim()&&value.length>0&&value.length<=80&&
   !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value);
 for(const row of verifiedTenants){
  if(!exact(row,["tenantId","hostname","name","logoAssetId","primaryColor","verified","active"]))throw Error("Invalid Universal App directory fields");
  const tenant=allowed.get(row.tenantId);
  if(!tenant||row.verified!==true||row.active!==true||!tenant.domains.includes(row.hostname))throw Error("Unverified, suspended or foreign ISP");
  if(!label(row.name)||!/^#[0-9a-fA-F]{6}$/.test(row.primaryColor)||
     typeof row.logoAssetId!=="string"||!/^[a-z0-9][a-z0-9_-]{0,95}$/.test(row.logoAssetId))
    throw Error("Invalid ISP branding");
  if(ids.has(row.tenantId)||hosts.has(row.hostname))throw Error("Duplicate ISP directory entry");
  ids.add(row.tenantId);hosts.add(row.hostname);
  // Only stable asset IDs: tenant-controlled arbitrary image URLs are rejected.
  entries.push({tenantId:row.tenantId,name:row.name,origin:"https://"+row.hostname,
    logoAssetId:row.logoAssetId,primaryColor:row.primaryColor});
 }
 return {schemaVersion:1,sourceSha:expectedSourceSha,releaseAllowed:false,
   mode:"universal-directory-preview",entries:entries.sort((a,b)=>a.tenantId.localeCompare(b.tenantId))};
}
