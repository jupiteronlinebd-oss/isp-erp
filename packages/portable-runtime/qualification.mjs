// Isolated local storage and runtime qualification. Not production hosting.
// Use the installed Wrangler's local bindings; never connect production data.
import {randomUUID,randomBytes} from "node:crypto";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,realpathSync,lstatSync} from "node:fs";
import {tmpdir,networkInterfaces} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {getPlatformProxy} from "wrangler";
import {validateInstallationManifest} from "../../scripts/tenant-installation-preflight.mjs";
export const projectRoot=fileURLToPath(new URL("../../",import.meta.url));
export const storageKeys=Object.freeze(["CUSTOMER_DOCUMENTS","BRAND_ASSETS","BACKUPS","MOBILE_APP_DOWNLOADS"]);
export function loopbackAddress(){
 const candidate=Object.values(networkInterfaces()).flat().find(x=>x?.internal&&x.family==="IPv4"&&/^127\./.test(x.address));
 if(!candidate)throw Error("An IPv4 loopback interface is required");
 return candidate.address;
}
export function freshQualificationIdentity(){
 if(process.platform!=="linux"||!["x64","arm64"].includes(process.arch))throw Error("Unqualified operating system or architecture");
 const slug="qualification-"+randomBytes(6).toString("hex");
 return {provider:"self_hosted",installationId:randomUUID(),tenantId:slug,credentialScope:slug+"-scope",hostId:randomUUID(),os:"ubuntu",
  architecture:process.arch==="arm64"?"arm64":"amd64",
  endpoint:{scheme:"https",host:slug+".example.test",port:443},
  storage:{sqliteId:randomUUID(),kvId:randomUUID(),objects:Object.fromEntries(storageKeys.map(k=>[k,randomUUID()]))}};
}
export function qualificationConfig(root,identity){
 const review=validateInstallationManifest({schemaVersion:2,tenants:[identity]});
 if(!review.ok||review.deployAllowed!==false||identity.provider!=="self_hosted")throw Error("Invalid isolated installation declaration");
 if(!/^qualification-[a-f0-9]{12}$/.test(identity.tenantId)||identity.endpoint.host!==identity.tenantId+".example.test")throw Error("Only synthetic qualification identities are permitted");
 const cfg=JSON.parse(readFileSync(join(root,"wrangler.jsonc"),"utf8"));
 if(typeof cfg.compatibility_date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(cfg.compatibility_date)||
    !Array.isArray(cfg.compatibility_flags)||!cfg.compatibility_flags.includes("nodejs_compat"))throw Error("Runtime compatibility settings unavailable");
 // Explicit construction: do not copy production IDs, routes, secrets, cron,
 // remote bindings or variables from the repository's deployment config.
 return {name:"qualification-"+identity.installationId,
  compatibility_date:cfg.compatibility_date,compatibility_flags:[...cfg.compatibility_flags],
  d1_databases:[{binding:"DB",database_name:"local-"+identity.storage.sqliteId,database_id:identity.storage.sqliteId}],
  kv_namespaces:[{binding:"CACHE",id:identity.storage.kvId.replaceAll("-","")}],
  r2_buckets:storageKeys.map(binding=>({binding,bucket_name:"local-"+identity.storage.objects[binding]}))};
}
export function newQualificationDirectory(){
 const directory=mkdtempSync(join(tmpdir(),"erp-portable-qualification-"));
 return {directory,dispose:()=>rmSync(directory,{recursive:true,force:true})};
}
export async function openQualification({directory,identity,root=projectRoot}){
 const config=qualificationConfig(root,identity);
 const base=realpathSync(directory);
 if(!lstatSync(base).isDirectory()||(lstatSync(base).mode&0o077)!==0)throw Error("Private qualification directory required");
 const folder=join(base,identity.installationId);
 mkdirSync(folder,{mode:0o700,recursive:true});
 if(realpathSync(folder)!==folder||(lstatSync(folder).mode&0o077)!==0)throw Error("Private non-symlink storage required");
 const temp=mkdtempSync(join(tmpdir(),"erp-local-config-"));
 const configPath=join(temp,"wrangler.local.json");
 writeFileSync(configPath,JSON.stringify(config),{flag:"wx",mode:0o600});
 let platform;
 try{
  platform=await getPlatformProxy({configPath,persist:{path:join(folder,"storage")},remoteBindings:false});
  const env=Object.fromEntries(["DB","CACHE",...storageKeys].map(key=>{
   if(!platform.env[key])throw Error("Missing local binding "+key);
   return [key,platform.env[key]];
  }));
  return {env,ctx:platform.ctx,dispose:async()=>{try{await platform.dispose();}finally{rmSync(temp,{recursive:true,force:true});}}};
 }catch(e){try{await platform?.dispose();}finally{rmSync(temp,{recursive:true,force:true});}throw e;}
}
