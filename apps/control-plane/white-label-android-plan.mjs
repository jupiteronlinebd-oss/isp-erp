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
