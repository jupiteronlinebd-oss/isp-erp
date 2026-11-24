import {useEffect,useState} from "react";
import {Form,useLoaderData,useActionData,useNavigation,type LoaderFunctionArgs,type ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin} from "../lib/auth.server";
import {readInvoiceBrand,readInvoiceBrandSnapshot,printedBrand,invoiceBrandKey,invoiceBrandPermission} from "../lib/invoice-presentation";
import {isInvoicePaperMode} from "../lib/invoice-paper";
import {saveBrandImage} from "../lib/brand-image.server";
import type {UiEnv} from "../lib/ui-settings.server";
import {useUiLanguage} from "../lib/use-ui-language";

const canSetPaper=(staff:{role:string})=>staff.role==="admin"||staff.role==="super_admin";

async function authorize({request,context}:LoaderFunctionArgs|ActionFunctionArgs){
 const env=context.cloudflare.env as UiEnv,staff=await getStaffSession(env,request);
 if(!staff||!hasPermission(staff,invoiceBrandPermission))throw new Response("Invoice settings permission required",{status:staff?403:401});
 return {env,staff};
}
export async function loader(args:LoaderFunctionArgs){
 const {env,staff}=await authorize(args);
 const [settings,effective]=await Promise.all([readInvoiceBrand(env.DB),printedBrand(env.DB)]);
 return {...settings,canSetPaper:canSetPaper(staff),hasLayout:!!effective.document,effectiveLogo:effective.logo,effectiveShowLogo:effective.showLogo,
   effectiveAddress:effective.address,effectiveShowAddress:effective.document&&!settings.customPresentation?effective.document.showAddress:settings.showAddress};
}
export async function action(args:ActionFunctionArgs){
 if(args.request.method!=="POST"||!isSameOrigin(args.request))throw new Response("Invalid request",{status:403});
 const {env,staff}=await authorize(args);
 if(Number(args.request.headers.get("content-length")||0)>3*1024*1024)return Response.json({message:"Choose an image under 2 MB."},{status:413});
 const {settings:current,raw}=await readInvoiceBrandSnapshot(env.DB),form=await args.request.formData();
 const revision=String(form.get("revision")||"");
 const conflict=()=>Response.json({message:"Record changed or unavailable. Reload and try again."},{status:409});
 if(revision!==current.revision)return conflict();
 // Compare the exact source string, including existing legacy rows without a
 // revision. Two editors starting from the same row cannot overwrite each other.
 const save=(json:string)=>raw!==null?env.DB.prepare("UPDATE settings SET value=?,updated_at=CURRENT_TIMESTAMP WHERE key=? AND value=?").bind(json,invoiceBrandKey,raw).run():
   env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(invoiceBrandKey,json).run();
 const requestedPaper=form.get("paperMode");
 if(form.get("intent")==="paper-default"){
   if(!canSetPaper(staff))return Response.json({message:"Only administrators can set the default paper size."},{status:403});
   if(!isInvoicePaperMode(requestedPaper))return Response.json({message:"Select Auto or A4 paper."},{status:400});
   // A paper-only save must not change logo, office address or inheritance.
   const existing=raw!==null?JSON.parse(raw):current;
   const saved=await save(JSON.stringify({...existing,paperMode:requestedPaper,revision:crypto.randomUUID()}));
   return saved.meta.changes?{message:"Saved"}:conflict();
 }
 const inherit=form.has("inheritLayout");
 const address=String(form.get("address")??current.address).trim();
 const showAddress=inherit?current.showAddress:form.has("showAddress"),showLogo=inherit?current.showLogo:form.has("showLogo");
 if(address.length>400||(!inherit&&showAddress&&!address))return Response.json({message:"Enter an office address of up to 400 characters."},{status:400});
 let uploaded="";
 let logoAsset=form.has("removeLogo")?"":current.logoAsset;
 const file=form.get("logoFile");
 if(file instanceof File&&file.size){
   try{uploaded=await saveBrandImage(env,file,"logo",staff.staffId);logoAsset=uploaded;}
   catch(error){if(error instanceof Response)return Response.json({message:await error.text()},{status:error.status});throw error;}
 }
 const json=JSON.stringify({address,showAddress,showLogo,customPresentation:!inherit,logoAsset,paperMode:current.paperMode,revision:crypto.randomUUID()});
 const saved=await save(json);
 if(saved.meta.changes)return {message:"Saved"};
 if(uploaded){
   const deleted=await env.DB.prepare("DELETE FROM erp_ui_assets WHERE asset_id=? RETURNING object_key").bind(uploaded).first<{object_key:string}>();
   if(deleted)await env.BRAND_ASSETS.delete(deleted.object_key);
 }
 return conflict();
}
export default function InvoiceSettings(){
 const settings=useLoaderData<typeof loader>();
 return <InvoiceBrandForm key={settings.revision} settings={settings}/>;
}
function InvoiceBrandForm({settings}:{settings:Awaited<ReturnType<typeof loader>>}){
 const result=useActionData<{message:string}>(),nav=useNavigation(),{t,language}=useUiLanguage(),bn=language==="bn";
 const [inherit,setInherit]=useState(settings.hasLayout&&!settings.customPresentation);
 const [file,setFile]=useState<File|null>(null),[preview,setPreview]=useState(""),[remove,setRemove]=useState(false);
 useEffect(()=>{if(!file){setPreview("");return;}const url=URL.createObjectURL(file);setPreview(url);return()=>URL.revokeObjectURL(url);},[file]);
 const logo=preview||(!remove?settings.effectiveLogo:"");
 return <main className="subscription-settings"><h1>{t("Invoice settings")}</h1><Form method="post" encType="multipart/form-data">
 <input type="hidden" name="revision" value={settings.revision}/>
 <fieldset className="invoice-logo-control"><legend>{bn?"ইনভয়েসের লোগো":"Invoice logo"}</legend>
 {logo&&<img src={logo} alt={bn?"ইনভয়েস লোগোর প্রিভিউ":"Invoice logo preview"} width="136" height="78" style={{display:"block",objectFit:"contain",background:"white",borderRadius:6,marginBlock:8}}/>}
 <label>{bn?"লোগো আপলোড বা বদলান":"Upload or replace logo"}<input type="file" name="logoFile" accept="image/png,image/jpeg,image/webp" onChange={event=>{const chosen=event.currentTarget.files?.[0]||null;setFile(chosen);if(chosen)setRemove(false);}}/></label>
 <small>PNG, JPG, WebP · {bn?"সর্বোচ্চ ২ এমবি":"Up to 2 MB"}</small>
 {settings.logoAsset&&!file&&<label><input type="checkbox" name="removeLogo" checked={remove} onChange={e=>setRemove(e.target.checked)}/>{bn?"আলাদা লোগো সরিয়ে প্রতিষ্ঠানের লোগো ব্যবহার করুন":"Remove invoice logo and use company logo"}</label>}
 </fieldset>
 {settings.hasLayout&&<label><input type="checkbox" name="inheritLayout" checked={inherit} onChange={e=>setInherit(e.target.checked)}/>{bn?"লোগো ও ঠিকানা দেখানোর জন্য ইনভয়েস ডিজাইনারের সেটিংস ব্যবহার করুন":"Use invoice designer settings for logo and address visibility"}</label>}
 <label><input type="checkbox" name="showLogo" disabled={inherit} defaultChecked={settings.effectiveShowLogo}/>{t("Show company logo")}</label>
 <label><input type="checkbox" name="showAddress" disabled={inherit} defaultChecked={settings.effectiveShowAddress}/>{t("Show office address")}</label>
 <label>{t("Office address")}<textarea rows={3} name="address" disabled={inherit} maxLength={400} defaultValue={settings.effectiveAddress||settings.address}/></label>
 <button disabled={nav.state!=="idle"}>{t("Save settings")}</button></Form>
 {settings.canSetPaper&&<Form method="post"><input type="hidden" name="revision" value={settings.revision}/>
 <input type="hidden" name="intent" value="paper-default"/>
 <fieldset className="invoice-logo-control"><legend>{bn?"প্রিন্ট ও PDF":"Print and PDF"}</legend>
 <label>{bn?"ডিফল্ট কাগজের সাইজ":"Default paper size"} <select name="paperMode" defaultValue={settings.paperMode}>
  <option value="auto">{bn?"অটো (প্রিন্ট ডায়ালগের সাইজ)":"Auto (print dialog paper)"}</option>
  <option value="a4">A4</option>
 </select></label>
 <small>{bn?"প্রতি ইনভয়েসে প্রিন্ট করার আগে এই সাইজ বদলানো যায়।":"You can override this on each invoice before printing."}</small>
 <button disabled={nav.state!=="idle"}>{bn?"ডিফল্ট কাগজ সংরক্ষণ":"Save paper default"}</button>
 </fieldset></Form>}
 {result&&<p role="status">{bn&&result.message==="Select Auto or A4 paper."?"অটো বা A4 কাগজ নির্বাচন করুন।":bn&&result.message==="Only administrators can set the default paper size."?"শুধু অ্যাডমিন ডিফল্ট কাগজ নির্বাচন করতে পারেন।":t(result.message)}</p>}</main>;
}
