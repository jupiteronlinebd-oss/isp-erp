import {installationTenant} from "./installation-identity.server";
import {published} from "./ui-settings.server";
import staffLabels from "../../apps/mobile/src/lib/staff-module-labels.json";
import type {AuthEnv} from "./auth.server";
import {httpsUrl} from "./expired-portal";
export const mobileMenus=[...Object.entries(staffLabels).map(([key,label])=>({key:"staff."+key,label})),...["home","ping","history","support","assistant"].map(key=>({key:"client."+key,label:"Customer · "+key}))];
export type MobileProfile={name:string;logo:string;splash:string;primary:string;secondary:string;minimum:string;release:string;android:string;ios:string;hidden:string[]};
export const mobileDefaults:MobileProfile={name:"",logo:"",splash:"",primary:"",secondary:"",minimum:"",release:"",android:"",ios:"",hidden:[]};
export function normalizeMobile(raw:unknown){
 const fail=():never=>{throw new Response("Invalid mobile presentation",{status:400})};
 if(!raw||typeof raw!=="object")return fail();const v=raw as MobileProfile;
 if(!Array.isArray(v.hidden)||v.hidden.some(k=>!mobileMenus.some(m=>m.key===k)))return fail();
 const p={...mobileDefaults,hidden:[...new Set(v.hidden)]};
 for(const key of Object.keys(mobileDefaults) as (keyof MobileProfile)[]){
  if(key==="hidden")continue;
  if(typeof v[key]!=="string"||v[key].length>1600||/[<>\x00-\x1f]/.test(v[key]))return fail();
  const val=v[key].trim();if(!val)continue;
  if(key==="name"&&val.length>120)return fail();
  if((key==="logo"||key==="splash")&&!httpsUrl(val)&&!/^\/ui-assets\/a[a-f0-9-]{36}$/.test(val))return fail();
  if((key==="android"||key==="ios")&&!httpsUrl(val))return fail();
  if((key==="primary"||key==="secondary")&&!/^#[0-9a-f]{6}$/i.test(val))return fail();
  if((key==="minimum"||key==="release")&&!/^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,3})){2}$/.test(val))return fail();
  p[key]=val;
 }
 const n=(v:string)=>v.split(".").reduce((a,b)=>a*10000+Number(b),0);
 if(p.minimum&&(!(p.android||p.ios)||!p.release||n(p.release)<n(p.minimum)))return fail();
 return p;
}
export async function readMobileProfile(env:AuthEnv){
 const tenant=await installationTenant(env);
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind("mobile.presentation."+tenant).first<{value:string}>();
 if(row)return {tenant,profile:normalizeMobile(JSON.parse(row.value)),revision:row.value};
 const s=await published(env.DB),b=s.revision?s.config.branding:null;
 const org=await env.DB.prepare("SELECT value FROM settings WHERE key='organization_name'").first<{value:string}>();
 const colors=s.revision?s.config.theme.presets.find(p=>p.key===s.config.theme.activePreset)?.light:null;
 return {tenant,revision:"",profile:{...mobileDefaults,name:b?.companyName||org?.value||"",logo:b?.logoMode==="uploaded"&&b.logoAsset?"/ui-assets/"+b.logoAsset:"",primary:colors?.primary||"",secondary:colors?.secondary||""}};
}
