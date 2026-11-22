import {Form,useLoaderData,useActionData,useNavigation,type LoaderFunctionArgs,type ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {readInvoiceBrand,invoiceBrandKey,invoiceBrandPermission} from "../lib/invoice-presentation";
import {useUiLanguage} from "../lib/use-ui-language";
async function authorize({request,context}:LoaderFunctionArgs|ActionFunctionArgs){
  const env=context.cloudflare.env as AuthEnv,staff=await getStaffSession(env,request);
  if(!staff||!hasPermission(staff,invoiceBrandPermission))throw new Response("Invoice settings permission required",{status:staff?403:401});
  return env.DB;
}
export async function loader(args:LoaderFunctionArgs){return readInvoiceBrand(await authorize(args));}
export async function action(args:ActionFunctionArgs){
  if(args.request.method!=="POST"||!isSameOrigin(args.request))throw new Response("Invalid request",{status:403});
  const db=await authorize(args),form=await args.request.formData(),address=String(form.get("address")||"").trim();
  const showAddress=form.has("showAddress"),showLogo=form.has("showLogo");
  if(address.length>400||(showAddress&&!address))return Response.json({message:"Enter an office address of up to 400 characters."},{status:400});
  const revision=String(form.get("revision")||"");
  const json=JSON.stringify({address,showAddress,showLogo,revision:crypto.randomUUID()});
  const saved=revision?await db.prepare("UPDATE settings SET value=?,updated_at=CURRENT_TIMESTAMP WHERE key=? AND json_extract(value,'$.revision')=?").bind(json,invoiceBrandKey,revision).run():
    await db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(invoiceBrandKey,json).run();
  return saved.meta.changes?{message:"Saved"}:Response.json({message:"Record changed or unavailable. Reload and try again."},{status:409});
}
export default function InvoiceSettings(){
  const settings=useLoaderData<typeof loader>(),result=useActionData<{message:string}>(),nav=useNavigation(),{t}=useUiLanguage();
  return <main className="subscription-settings"><h1>{t("Invoice settings")}</h1><Form method="post" key={settings.revision}>
    <input type="hidden" name="revision" value={settings.revision}/>
    <label><input type="checkbox" name="showLogo" defaultChecked={settings.showLogo}/>{t("Show company logo")}</label>
    <label><input type="checkbox" name="showAddress" defaultChecked={settings.showAddress}/>{t("Show office address")}</label>
    <label>{t("Office address")}<textarea rows={3} name="address" maxLength={400} defaultValue={settings.address}/></label>
    <button disabled={nav.state!=="idle"}>{t("Save settings")}</button>{result&&<p role="status">{t(result.message)}</p>}</Form></main>;
}
