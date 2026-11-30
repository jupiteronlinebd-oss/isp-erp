import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {installationTenant} from "./installation-identity.server";
import {httpsUrl} from "./expired-portal";

type DownloadEnv = PaymentPolicyEnv & {MOBILE_APP_ANDROID_OBJECT?:string; MOBILE_APP_DOWNLOADS?:R2Bucket};
const legacyObject = "android/jupiterbd-erp-mobile-1.0.0.apk";
const downloadPath = "/mobile-app/android.apk";

async function release(env:DownloadEnv, origin:string) {
  if (env.PAYMENT_POLICY_MODE || env.PAYMENT_POLICY_TENANT_ID || env.PAYMENT_POLICY_DB) {
    const tenant=await installationTenant(env);
    const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind("mobile.presentation."+tenant).first<{value:string}>();
    if(row) {
      const configured:unknown=JSON.parse(row.value)?.android;
      if (configured) {
        const url=typeof configured==="string" && httpsUrl(configured);
        if (!url) return null;
        const target=new URL(url);
        if(target.origin!==origin || target.pathname!==downloadPath) return {url};
      }
    }
    if(tenant!=="owner_standalone" && !env.MOBILE_APP_ANDROID_OBJECT) return null;
  }
  return env.MOBILE_APP_DOWNLOADS ? {object:env.MOBILE_APP_ANDROID_OBJECT || legacyObject} : null;
}

export async function androidDownloadLink(env:DownloadEnv, request:Request) {
  const target=await release(env,new URL(request.url).origin);
  if(target?.url) return target.url;
  return target?.object && await env.MOBILE_APP_DOWNLOADS?.head(target.object) ? downloadPath : null;
}

export async function serveAndroidDownload(env:DownloadEnv, request:Request) {
  if (!["GET","HEAD"].includes(request.method)) return new Response(null,{status:405,headers:{Allow:"GET, HEAD"}});
  const target=await release(env,new URL(request.url).origin);
  if(target?.url) return new Response(null,{status:302,headers:{Location:target.url,"Cache-Control":"private, no-store"}});
  const bucket=env.MOBILE_APP_DOWNLOADS;
  const object=target?.object && bucket && (request.method==="HEAD" ? await bucket.head(target.object) : await bucket.get(target.object));
  if(!object) return new Response("Android app package is not available",{status:404,headers:{"Cache-Control":"no-store"}});
  return new Response("body" in object ? (object as R2ObjectBody).body : null,{headers:{
    "Content-Type":"application/vnd.android.package-archive","Content-Disposition":'attachment; filename="ERP-Android.apk"',
    "Content-Length":String(object.size),ETag:object.httpEtag,"Cache-Control":"private, max-age=300","X-Content-Type-Options":"nosniff"
  }});
}
