import {requirePrint} from "../lib/ui-settings.server";
import {Link,useLoaderData,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {invoiceBrandPermission,printableInvoiceQuery,printedBrand,type PrintedInvoice} from "../lib/invoice-presentation";
import {InvoiceSheet} from "../components/InvoiceSheet";
import {useUiLanguage} from "../lib/use-ui-language";
import printStyle from "../styles/invoice-sheet.css?inline";

export async function loader({request,context}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv, staff=await getStaffSession(env,request);
  if(!staff||!hasPermission(staff,"billing.view")) throw new Response("Billing view permission required",{status:staff?403:401});
  await requirePrint(env.DB,staff,"invoice");
  const raw=new URL(request.url).searchParams.get("customer_ids")||"";
  const ids=[...new Set(raw.split(",").map(Number).filter(id=>Number.isSafeInteger(id)&&id>0))].slice(0,100);
  if(!ids.length) throw new Response("Select at least one customer.",{status:400});
  const all=staff.role==="admin"||staff.role==="super_admin";
  const {results:invoices}=await env.DB.prepare(printableInvoiceQuery+
    " AND c.id IN ("+ids.map(()=>"?").join(",")+")"+(all?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL)+
    " ORDER BY c.name,i.created_at DESC,i.id DESC LIMIT 1000").bind(...ids,...(all?[]:[staff.staffId])).all<PrintedInvoice>();
  return Response.json({invoices,brand:await printedBrand(env.DB),canEdit:hasPermission(staff,invoiceBrandPermission)},{headers:{"Cache-Control":"private,no-store"}});
}
export default function BillingInvoicePrintPage(){
  const {invoices,brand,canEdit}=useLoaderData<typeof loader>() as {invoices:PrintedInvoice[];brand:Awaited<ReturnType<typeof printedBrand>>;canEdit:boolean};
  const {t,language}=useUiLanguage();
  return <main className="invoice-print"><style>{printStyle}</style><style>{`
    .invoice-print{min-height:100%;padding:clamp(10px,2vw,24px);background:#edf3f7}.invoice-print-head{max-width:810px;margin:0 auto 14px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px}.invoice-print-head h1{font-size:20px;margin:0}.invoice-print-head button{background:#155778;color:white;border:0;border-radius:7px;padding:9px 14px;font-weight:700}.invoice-print-head nav{display:flex;align-items:center;gap:10px}
    @media print{.j-shell:has(.invoice-print),.j-content:has(.invoice-print),[data-help-page]:has(.invoice-print){display:block!important;overflow:visible!important;height:auto!important;min-height:0!important;margin:0!important;padding:0!important}.j-shell:has(.invoice-print) :is(.j-topbar,.j-sidebar,.j-mobile-backdrop,[data-page-help]),.invoice-print-head{display:none!important}.invoice-print{position:static;min-height:0;padding:0;background:white}}
  `}</style><header className="invoice-print-head"><h1>{t("Invoice")}</h1><nav>{canEdit&&<Link to="/settings/invoice-brand">{t("Invoice settings")}</Link>}<button onClick={()=>window.print()}>{t("Print / Save PDF")}</button></nav></header>
    {invoices.map(invoice=><InvoiceSheet key={invoice.id} invoice={invoice} brand={brand} language={language}/>)}{!invoices.length&&<p>{t("No invoice records found.")}</p>}</main>;
}
