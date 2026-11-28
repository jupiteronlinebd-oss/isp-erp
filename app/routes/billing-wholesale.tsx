import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {Form,Link,useActionData,useLoaderData} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {readHrmTimeZone} from "../lib/hrm-attendance-reconcile.server";
import {hrmWorkDate} from "../lib/hrm-punch-state";
import {createWholesaleAgreement,stopWholesaleAgreement,isWholesaleMonth,readWholesaleReport,scaledDecimal,wholesaleCategories,wholesalePools,wholesaleReady} from "../lib/wholesale-bandwidth.server";

function positiveId(raw:FormDataEntryValue|string|null) {
  if (typeof raw!=="string"||!/^\d+$/.test(raw)) return 0;
  const id=Number(raw);
  return Number.isSafeInteger(id)&&id>0?id:0;
}
async function auth({context,request}:LoaderFunctionArgs|ActionFunctionArgs) {
  const env=context.cloudflare.env as Env & AuthEnv;
  const session=await getStaffSession(env,request);
  if (!session) throw new Response("Unauthorized",{status:401});
  if (!hasPermission(session,"billing.view") || !hasPermission(session,"btrc.upstream.view")) throw new Response("Billing and Upstream view permissions are required.",{status:403});
  const broad=session.role==="admin"||session.role==="super_admin";
  const canManage=hasPermission(session,"billing.create_invoice")&&hasPermission(session,"btrc.upstream.manage");
  return {db:env.DB,session,scope:broad?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL,scopeArgs:broad?[]:[session.staffId],canManage};
}
export async function loader(a:LoaderFunctionArgs) {
  const {db,session,scope,scopeArgs,canManage}=await auth(a);
  const today=hrmWorkDate(Date.now(),await readHrmTimeZone(db)), currentMonth=today.slice(0,7);
  const url=new URL(a.request.url);
  const month=url.searchParams.get("month")||currentMonth, rawSource=url.searchParams.get("source_month")||currentMonth;
  if (!isWholesaleMonth(month)||!isWholesaleMonth(rawSource)) throw new Response("Invalid month.",{status:400});
  const customerId=positiveId(url.searchParams.get("customer"));
  if (!await wholesaleReady(db)) return {ready:false as const};
  const customer=customerId?await db.prepare("SELECT c.id,c.name,c.client_code FROM customers c WHERE c.id=? AND c.archived_at IS NULL"+scope)
    .bind(customerId,...scopeArgs).first<{id:number;name:string;client_code:string|null}>():null;
  if (customerId&&!customer) throw new Response("Customer not found.",{status:404});
  const term=canManage&&customer?await db.prepare(`SELECT a.id,a.category,a.first_month,a.last_month,a.stopped_after_month
    FROM wholesale_bandwidth_agreements a JOIN customers c ON c.id=a.customer_id WHERE c.id=? AND a.last_month>=? ${scope} ORDER BY a.first_month,a.category LIMIT 100`)
    .bind(customer.id,currentMonth,...scopeArgs).all<{id:number;category:string;first_month:string;last_month:string;stopped_after_month:string|null}>():null;
  if (term && !term.success) throw new Response("Agreements temporarily unavailable.",{status:503});
  return {ready:true as const,customer,month,sourceMonth:rawSource,currentMonth,canManage,terms:term?.results||[],
    categories:wholesaleCategories,
    pools:customer&&canManage?await wholesalePools(db,rawSource):[],
    report:customer?await readWholesaleReport(db,month,customer.id,scope,scopeArgs,hasPermission(session,"billing.vat.view")):null};
}
export async function action(a:ActionFunctionArgs) {
  const {db,session,scope,scopeArgs,canManage}=await auth(a);
  if (!canManage || !isSameOrigin(a.request)) throw new Response("Forbidden.",{status:403});
  if (!await wholesaleReady(db)) throw new Response("Wholesale Billing database setup is pending.",{status:409});
  const form=await a.request.formData();
  const today=hrmWorkDate(Date.now(),await readHrmTimeZone(db)), currentMonth=today.slice(0,7);
  const intent=form.get("intent");
  if (intent==="stop") {
    const id=positiveId(form.get("term"));
    const saved=!!id&&await stopWholesaleAgreement(db,id,currentMonth,session.staffId,scope,scopeArgs);
    return {ok:saved,message:saved?"Stopped unissued months. Existing invoices remain unchanged.":"No eligible agreement was stopped."};
  }
  if (intent!=="approve") throw new Response("Invalid action.",{status:400});
  const customer_id=positiveId(form.get("customer")), purchaseId=positiveId(form.get("pool"));
  const category=String(form.get("category")||""),buyer_kind=String(form.get("buyer_kind")||"");
  const first_month=String(form.get("first_month")||""),last_month=String(form.get("last_month")||"");
  const due_day=positiveId(form.get("due_day"));
  const mbps_milli=scaledDecimal(form.get("mbps"),3,1_000_000_000);
  const rate_paisa=scaledDecimal(form.get("rate"),2,1_000_000_000);
  if (!customer_id||!purchaseId||!wholesaleCategories.some(c=>c===category)||!["corporate","sub_isp"].includes(buyer_kind)||
    !isWholesaleMonth(first_month)||!isWholesaleMonth(last_month)||first_month<currentMonth||last_month<first_month||
    due_day<1||due_day>31||!mbps_milli||!rate_paisa||form.get("confirm")!=="yes") return {ok:false,message:"Review the buyer, upstream pool, rates and term, then confirm automatic invoice generation."};
  const saved=await createWholesaleAgreement(db,{customer_id,purchaseId,category,buyer_kind,first_month,last_month,due_day,mbps_milli,rate_paisa},session.staffId,scope,scopeArgs);
  return {ok:saved,message:saved?"Approved. The next eligible billing run creates a normal ERP invoice.":"Agreement conflicts with the customer, upstream pool, an existing term or invoice."};
}
const bdt=(amount:number|null)=>amount===null?"Not verified":new Intl.NumberFormat("en-BD",{style:"currency",currency:"BDT"}).format(amount/100);
export default function WholesaleBilling(){
  const data=useLoaderData<typeof loader>(),feedback=useActionData<typeof action>();
  if(!data.ready)return <main><h1>Wholesale Bandwidth</h1><p>Database setup is pending. No wholesale invoices are generated.</p></main>;
  const {customer,report,terms}=data;
  return <main style={{padding:16}}>
    <Link to="/billing/list">← Billing List</Link><h1>Wholesale Bandwidth</h1>
    <p>Manage IIG, GGC, FNA and BDIX agreements for corporate customers and sub-ISPs. Use a separate active, non-retail ERP customer record for wholesale billing.</p>
    <Form method="get" style={{display:"flex",gap:12,flexWrap:"wrap"}}>
      <label>Customer ID <input name="customer" type="number" min="1" defaultValue={customer?.id} required /></label>
      <label>Report month <input name="month" type="month" defaultValue={data.month} required /></label>
      <label>Upstream reference month <input name="source_month" type="month" defaultValue={data.sourceMonth} required /></label>
      <button>View</button>
    </Form>
    {feedback&&<p role={feedback.ok?"status":"alert"}>{feedback.message}</p>}
    {customer&&report&&<section>
      <h2>{customer.name} · {data.month}</h2>
      <p>{report.projected?"Projected contractual revenue (not billed)":report.cancelled?"Cancelled invoice: no billed revenue":"Invoiced revenue (not cash collected)"}: {bdt(report.revenue)}. Allocated purchase cost: {bdt(report.cost)}. Net bandwidth contribution: {bdt(report.margin)}{report.marginPct===null?"":" ("+report.marginPct.toFixed(2)+"%)"}.</p>
      <p>Costs use verified canonical Upstream purchases with recorded VAT, apportioned by committed Mbps. Missing, partial, multi-month, ambiguous or overallocated purchases have no reported margin. This excludes other overhead and does not estimate withholding or tax credits from mutable directory rates.</p>
      {report.invoiceId&&!report.cancelled&&<Link to={"/billing?customer="+customer.id+"&period="+data.month+"&invoice_id="+report.invoiceId}>Open invoice in Invoice Records</Link>}
      {report.adjusted&&<p>The invoice amount was adjusted. Line revenue below reflects the original contracts.</p>}
      <div style={{overflowX:"auto"}}><table style={{minWidth:420,width:"100%"}}><thead><tr><th>Category</th><th>Mbps</th><th>Contract value</th><th>Allocated purchase cost</th></tr></thead><tbody>
        {report.lines.map(l=><tr key={l.category}><td>{l.category}</td><td>{l.mbps}</td><td>{bdt(l.revenue)}</td><td>{bdt(l.allocatedCost)}</td></tr>)}
      </tbody></table></div>
      {data.canManage&&<section>
        <h3>Approve agreement</h3>
        <Form method="post" style={{display:"grid",gap:8,maxWidth:480}}>
          <input type="hidden" name="intent" value="approve" /><input type="hidden" name="customer" value={customer.id} />
          <label>Buyer type <select name="buyer_kind"><option value="corporate">Corporate</option><option value="sub_isp">Sub-ISP</option></select></label>
          <label>Category <select name="category">{data.categories.map(c=><option key={c}>{c}</option>)}</select></label>
          <label>Existing Upstream pool <select name="pool" required><option value="">Select pool for the same category</option>{data.pools.map(p=><option key={p.id} value={p.id}>{p.operator_type} · {p.operator_name} · {p.bw_distribution_point}</option>)}</select></label>
          <label>Committed Mbps <input name="mbps" inputMode="decimal" required /></label>
          <label>Agreed monthly invoice rate per Mbps (BDT) <input name="rate" inputMode="decimal" required /></label>
          <label>First billing month <input type="month" name="first_month" min={data.currentMonth} required /></label>
          <label>Last billing month <input type="month" name="last_month" min={data.currentMonth} required /></label>
          <label>Monthly invoice and due day <input type="number" name="due_day" min="1" max="31" required /></label>
          <label><input type="checkbox" name="confirm" value="yes" required /> Automatically invoice this customer for the approved months. No payment or message is sent.</label>
          <button disabled={!data.pools.length}>Approve automatic billing</button>
        </Form>
        <h3>Current and upcoming agreements</h3>
        {terms.map(t=><Form key={t.id} method="post" style={{display:"flex",gap:10,flexWrap:"wrap",marginBlock:8}}>
          <span>{t.category} · {t.first_month} to {t.last_month}</span><input type="hidden" name="intent" value="stop"/><input type="hidden" name="term" value={t.id}/>
          {t.stopped_after_month?<span>Stopped for future billing</span>:<button>Stop unissued months</button>}
        </Form>)}
      </section>}
    </section>}
  </main>;
}
