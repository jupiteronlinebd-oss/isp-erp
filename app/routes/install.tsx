import {useState,type FormEvent} from "react";
import {Link,type LoaderFunctionArgs} from "react-router";
import {installationReady,type InstallationEnv} from "../lib/tenant-installation.server";
import {localizationKeys,localizationPresetCountries,suggestTenantLocalization,validateTenantLocalization,type TenantLocalization} from "../lib/tenant-localization";
export const headers=()=>({"Cache-Control":"private, no-store"});
export async function loader({request,context}:LoaderFunctionArgs){
 if(!await installationReady(context.cloudflare.env as InstallationEnv,request))throw new Response("Installation unavailable",{status:404,headers:{"Cache-Control":"private, no-store"}});
 return null;
}
const names:Record<keyof TenantLocalization,string>={
 country_code:"Country code",phone_dial_code:"Dial code",address_region_label:"Address region label",kyc_id_label:"Identity document label",
 default_locale:"Locale",number_grouping:"Number grouping",timezone:"IANA time zone",date_format:"Date format",time_format:"Time format",week_start_day:"Week starts",
 currency_code:"Currency code",currency_symbol:"Currency symbol",currency_position:"Currency position",currency_decimals:"Decimal places",fiscal_year_start_month:"Fiscal year starts"
};
const choices:Partial<Record<keyof TenantLocalization,string[]>>={
 number_grouping:["south_asian","international"],date_format:["DD/MM/YYYY","MM/DD/YYYY","YYYY-MM-DD"],time_format:["12h","24h"],week_start_day:["saturday","sunday","monday"],currency_position:["before","after"],currency_decimals:["0","2"],fiscal_year_start_month:Array.from({length:12},(_,i)=>String(i+1))
};
export default function Install(){
 const [values,setValues]=useState<Record<string,string>>({}),[busy,setBusy]=useState(false),[complete,setComplete]=useState(false),[message,setMessage]=useState("");
 function pick(code:string){
  const suggestion=suggestTenantLocalization(code);
  if(suggestion)setValues(Object.fromEntries(localizationKeys.map(k=>[k,String(suggestion[k])])));
  else setValues(previous=>({...previous,country_code:code.toUpperCase()}));
 }
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(busy||complete)return;
  setBusy(true);setMessage("");
  const form=event.currentTarget;
  try{
   const fields=new FormData(form),profile=validateTenantLocalization({...Object.fromEntries(localizationKeys.map(k=>[k,values[k]??""])),currency_decimals:Number(values.currency_decimals),fiscal_year_start_month:Number(values.fiscal_year_start_month)});
   const response=await fetch("/api/bootstrap-admin",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({setupToken:String(fields.get("setupToken")??""),license:String(fields.get("license")??""),organization_name:String(fields.get("organization_name")??""),name:String(fields.get("name")??""),email:String(fields.get("email")??""),phone:String(fields.get("phone")??""),password:String(fields.get("password")??""),localization:profile})});
   const result=await response.json() as {success?:boolean;message?:string};
   if(!response.ok||!result.success)throw Error(result.message||"Setup unavailable.");
   form.reset();setValues({});setComplete(true);setMessage(result.message||"Setup complete.");
  }catch(e){setMessage(e instanceof Error?e.message:"Setup unavailable.");}
  finally{setBusy(false);}
 }
 return <main style={{maxWidth:760,margin:"0 auto",padding:24}}>
  <h1>ERP first-time setup</h1>
  <p>For an explicitly provisioned, empty and already-migrated installation only. This page cannot migrate or replace an existing ERP database.</p>
  {complete?<section role="status"><p>{message}</p><Link to="/login">Sign in</Link></section>:<form method="post" action="/api/bootstrap-admin" onSubmit={submit} autoComplete="off" style={{display:"grid",gap:16}}>
   <fieldset style={{display:"grid",gap:10}}><legend>Organization and administrator</legend>
    <label>Organization name<input name="organization_name" required maxLength={80}/></label>
    <label>Administrator name<input name="name" required maxLength={150}/></label>
    <label>Email<input type="email" name="email" required maxLength={254}/></label>
    <label>Phone (optional, international format)<input type="tel" name="phone" maxLength={30}/></label>
    <label>New password<input type="password" name="password" required minLength={12} maxLength={256} autoComplete="new-password"/></label>
   </fieldset>
   <fieldset style={{display:"grid",gap:10}}><legend>Localization</legend>
    <label>Country suggestion<select value={localizationPresetCountries.includes(values.country_code as typeof localizationPresetCountries[number])?values.country_code:""} onChange={e=>pick(e.target.value)}><option value="">Select or enter your own</option>{localizationPresetCountries.map(code=><option key={code} value={code}>{code}</option>)}</select></label>
    <p>Review all values. Countries with several time zones require the appropriate local IANA zone.</p>
    {localizationKeys.map(key=><label key={key}>{names[key]}{choices[key]?<select required value={values[key]??""} onChange={e=>setValues(old=>({...old,[key]:e.target.value}))}><option value="">Select</option>{choices[key]!.map(x=><option key={x} value={x}>{x}</option>)}</select>:<input required value={values[key]??""} maxLength={100} onChange={e=>setValues(old=>({...old,[key]:e.target.value}))}/>}</label>)}
   </fieldset>
   <fieldset style={{display:"grid",gap:10}}><legend>Installation authorization</legend>
    <label>Setup token<input type="password" name="setupToken" required maxLength={1024} autoComplete="off"/></label>
    <label>Signed license<textarea name="license" required maxLength={24000} autoComplete="off" spellCheck={false}/></label>
   </fieldset>
   <button type="submit" disabled={busy}>{busy?"Creating installation…":"Create installation"}</button>
   {message&&<p role="alert">{message}</p>}
  </form>}
 </main>;
}
