// Exercise the real payment UI with isolated loader/fetch boundaries. No live transactions.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { DatabaseSync } from "node:sqlite";

const compiled = ts.transpileModule(fs.readFileSync("app/components/BillingStatusAction.tsx", "utf8"), {
  fileName: "BillingStatusAction.tsx",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  reportDiagnostics: true,
});
assert.equal(compiled.diagnostics?.length || 0, 0);
const defaults = { customerId: 7, customerCode: "C-007", customerName: "Fixture client", phone: "01000000000", due: 600,
  received: 100, period: "2026-11", status: "partial", allowed: true, canViewPayments: true };
function fixture({ status = 201, body = { success: true, receipt_id: "test-payment", applied: 450, advance: 0, due: 0 }, reject = false, canCreate = true, canDiscount = true, deferMonths = false,
  receiptData = { customer_id: 7, billing_period: null, receipt_payment_id: 31 } } = {}) {
  let owner, current;
  const calls = [], loads = [], posts = [];
  let updates = 0;
  const data = {
    initialCustomer: { id: 7, client_code: "C-007", name: "Fixture client", phone: "01000000000" },
    invoices: [
      { id: 11, customer_id: 7, invoice_number: "OLD", amount: 999, received: 0, status: "unpaid", billing_period: "2026-10" },
      { id: 12, customer_id: 8, invoice_number: "OTHER", amount: 100, received: 0, status: "unpaid", billing_period: "2026-11" },
      { id: 13, customer_id: 7, invoice_number: "CURRENT", amount: 600, received: 150, status: "partial", billing_period: "2026-11" },
    ], canCreate, canDiscount, canBackdate: false, staffId: 19,
  };
  const monthReplies = [];
  const fetcher = { state: "idle", data: undefined, load(url) {
    loads.push(url);
    const params = new URL(url, "https://fixture.test").searchParams;
    const entry_period = params.get("billing_period"), entry_request = params.get("collection_request");
    const respond = () => { this.data = params.get("view") === "approved-receipt" ? receiptData : { ...data, entry_period, entry_request }; owner.dirty = true; };
    if (deferMonths && entry_request) monthReplies.push(respond); else respond();
    return Promise.resolve();
  } };
  const hook = () => { const index = current.cursor++; return { index, old: current.hooks[index] }; };
  const react = {
    useState(initial) { const { index, old } = hook(); const slot = old || { value: typeof initial === "function" ? initial() : initial }; current.hooks[index] = slot;
      return [slot.value, value => { slot.value = typeof value === "function" ? value(slot.value) : value; owner.dirty = true; }]; },
    useRef(initial) { const { index, old } = hook(); return current.hooks[index] = old || { current: initial }; },
    useEffect(effect, deps) { const { index, old } = hook(); const changed = !old || deps.some((value, i) => !Object.is(value, old.deps[i]));
      const slot = current.hooks[index] = old || {}; if (changed) { slot.deps = deps; current.effects.push(() => { slot.cleanup?.(); slot.cleanup = effect(); }); } },
  };
  const disclosure = ({ summary, summaryProps, className, panelClassName, onToggle, children }) => ({type:"details",props:{className,
    onToggle:event=>onToggle?.(event.currentTarget.open),children:[{type:"summary",props:{...summaryProps,children:summary}},{type:"nav",props:{className:panelClassName,children}}]}});
  const jsx = (type, props) => type === disclosure ? disclosure(props) : ({ type, props });
  const exports = {};
  vm.runInNewContext(compiled.outputText, {
    exports, URL, document: { activeElement: { focus() {} } }, Intl, Date, Number,
    fetch(url, options) { calls.push({ url, options }); return new Promise((resolve, rejectPromise) => posts.push(() => reject ? rejectPromise(new Error("uncertain response")) : resolve(Response.json(body, { status })))); },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "react-router") return { useFetcher: () => fetcher };
      if (name === "./ListColumns") return { ListActionDisclosure: disclosure };
      if (name === "../lib/use-ui-language") return { useUiLanguage: () => ({ t: value => value, language: "en" }) };
      if (name.endsWith(".css")) return {};
      throw new Error("Unexpected import " + name);
    },
  });
  function render() {
    current = owner; owner.cursor = 0; owner.effects = []; owner.dirty = false;
    owner.tree = (typeof owner.component === "function" ? owner.component : exports[owner.component])(owner.props);
    const dialog = find(owner.tree, node => node.type === "dialog");
    if (dialog?.props.ref) dialog.props.ref.current = { showModal() {} };
    for (const effect of owner.effects) effect();
  }
  const api = { calls, loads, data, monthReplies, get tree() { return owner.tree; }, get updates() { return updates; },
    mount(component = "QuickCollectDialog", props = {}) { owner = { component, props: { ...defaults, onClose() {}, onSubmitted() { updates++; }, ...props }, hooks: [], effects: [], dirty: true }; render(); return api; },
    update(props) { owner.props = { ...owner.props, ...props }; render(); return api; },
    async flush() { for (let i = 0; i < 8; i++) { await Promise.resolve(); if (owner.dirty) render(); } },
    submit() { return find(owner.tree, node => node.type === "form")?.props.onSubmit({ preventDefault() {} }); },
    respond() { posts.shift()?.(); },
  };
  return api;
}
function nodes(tree) { if (Array.isArray(tree)) return tree.flatMap(nodes); if (!tree || typeof tree !== "object") return []; return [tree, ...nodes(tree.props?.children)]; }
function find(tree, match) { return nodes(tree).find(match); }
function text(tree) { if (Array.isArray(tree)) return tree.map(text).join(" "); if (tree == null || typeof tree === "boolean") return ""; if (typeof tree === "object") return text(tree.props?.children); return String(tree); }

const f = fixture().mount();
await f.flush();
assert.deepEqual(f.loads, ["/billing/collections?customer_id=7&billing_period=2026-11"]);
assert.equal(find(f.tree, node => node.type === "select" && node.props.required)?.props.value, "13", "selected month/customer invoice only");
assert.equal(find(f.tree, node => node.type === "input" && node.props.type === "number")?.props.value, "450.00", "prefill excludes approved and already pending payments");
assert.deepEqual(nodes(f.tree).filter(node => node.type === "option").map(node => node.props.value).filter(value => ["11", "12", 11, 12].includes(value)), []);
for (const checkbox of nodes(f.tree).filter(node => node.type === "input" && node.props.type === "checkbox")) { assert.equal(checkbox.props.disabled, true); assert.equal(checkbox.props.checked, false); }
const first = f.submit();
const second = f.submit();
assert.equal(f.calls.length, 1, "same-frame duplicate submit is blocked");
const payload = JSON.parse(f.calls[0].options.body);
assert.equal(f.calls[0].url, "/api/payments");
assert.equal(payload.invoice_id, 13);
assert.equal(payload.linked_customer_id, 7);
assert.equal(payload.customer_code, "C-007");
assert.equal(payload.amount, 450);
assert.equal(payload.expected_remaining_paisa, 45000);
assert.equal(payload.received_by, 19);
assert.equal(payload.auto_unblock, undefined);
assert.equal(payload.send_sms, undefined);
f.respond(); await first; await second; await f.flush();
assert.match(text(f.tree), /Submitted for approval/);
assert.doesNotMatch(text(f.tree), /Approval pending/,'a submission acknowledgement is not a persistent claim about current approval status');
assert.equal(f.updates, 1, "row revalidation requested once after accepted entry");
assert.equal(find(f.tree, node => node.type === "form"), undefined, "accepted entry cannot be submitted twice");
assert.equal(nodes(f.tree).some(node => node.type === "a" && /payment-receipt/.test(node.props.href || "")), false, "pending reference is not an approved receipt id");

const uncertain = fixture({ reject: true }).mount(); await uncertain.flush();
const attempted = uncertain.submit(); uncertain.respond(); await attempted; await uncertain.flush();
assert.match(text(uncertain.tree), /Check payment history before submitting again/);
assert.equal(find(uncertain.tree, node => node.type === "fieldset")?.props.disabled, true);
await uncertain.submit(); assert.equal(uncertain.calls.length, 1, "unknown financial outcome is not automatically retried");

const conflict = fixture({ status: 409, body: { success: false, error: "Invoice balance changed. Reload and review the payment." } }).mount();
await conflict.flush(); const rejected = conflict.submit(); conflict.respond(); await rejected; await conflict.flush();
assert.match(text(conflict.tree), /Invoice balance changed/);
assert.equal(conflict.updates, 0);
assert.equal(find(conflict.tree, node => node.type === "form") !== undefined, true);

const denied = fixture({ canCreate: false }).mount(); await denied.flush();
assert.equal(find(denied.tree, node => node.type === "form"), undefined);
assert.match(text(denied.tree), /Payment collection permission required/);
const disabled = fixture().mount("BillingStatusAction", { allowed: false });
assert.equal(find(disabled.tree, node => node.type === "button")?.props.disabled, true);
assert.equal(disabled.loads.length, 0, "collapsed rows perform no payment read");
const paid = fixture().mount("BillingStatusAction", { status: "paid", receiptPaymentId: 31, canEditPayment: false, allowed: false });
assert.match(text(paid.tree), /✓ Paid/);
assert.equal(find(paid.tree,node=>node.type==="summary")?.props["data-menu-key"],"billing-status-paid","appearance control identity must not depend on the customer's name");
assert.equal(find(paid.tree, node => node.type === "a" && node.props.href === "/billing/payment-receipt?payment_id=31") !== undefined, true);
assert.equal(nodes(paid.tree).some(node => node.type === "a" && /Refund|Edit/.test(text(node))), false);
const privatePaid = fixture().mount("BillingStatusAction", { status: "paid", receiptPaymentId: 31, canViewPayments: false, allowed: false });
assert.equal(nodes(privatePaid.tree).filter(node => node.type === "a").length, 0);
const wrongMonth = fixture().mount("QuickCollectDialog", { period: "2026-12" }); await wrongMonth.flush();
assert.equal(find(wrongMonth.tree, node => node.type === "form"), undefined);
assert.match(text(wrongMonth.tree), /No eligible invoice for the selected month/);
const allMonths = fixture().mount("QuickCollectDialog", { period: undefined }); await allMonths.flush();
assert.equal(find(allMonths.tree, node => node.type === "select" && node.props.required)?.props.value, "11", "Customers may collect an outstanding invoice from any month");
assert.match(text(allMonths.tree), /Selected month due/);
assert.equal(find(allMonths.tree, n=>n.type==="input"&&n.props.type==="month").props.value,"2026-10");
assert.equal(nodes(allMonths.tree).some(node => node.type === "option" && node.props.value === 12), false, "all-month collection still excludes another customer");

for (const [status, action] of [["unpaid", "Pay Now"], ["partial", "Pay Remaining"]]) {
  const row = fixture().mount("BillingStatusAction", { status, style: { color:"#123456", background:"#abcdef" } });
  const button = find(row.tree, node => node.type === "button" && node.props["data-menu-key"] === "receive-bill");
  assert.equal(text(find(button, node => node.props?.className === "billing-status-hover")), action, "action is real hover/focus text, not only a tooltip");
  assert.ok(button.props["aria-label"].includes(action), "keyboard and screen-reader action matches the status");
  assert.equal(button.props.style["--billing-status-custom-background"], "#abcdef");
  assert.equal(button.props.style["--billing-status-custom-color"], "#123456");
}

// All three entry surfaces share the row component. Billing is month-scoped;
// Clients and Online Monitoring deliberately use all customer invoices.
for (const source of ["clients", "billing", "monitoring"]) {
  for (const status of ["paid", "unpaid", "partial", "overdue"]) {
    const period = source === "billing" ? "2026-11" : undefined;
    const state = fixture().mount("BillingStatusAction", {status, period});
    const button = find(state.tree, n => n.type === "button" && Boolean(n.props.onClick));
    assert.ok(button, source + ":" + status);
    assert.notEqual(button.type, "a");
    button.props.onClick(); await state.flush();
    const dialog = find(state.tree, n => typeof n.type === "function" && n.type.name === "QuickCollectDialog");
    assert.ok(dialog, source + ":" + status + " opens form");
    state.data.invoices.push(
      { id: 14, customer_id: 7, invoice_number: "PAID", amount: 250, received: 250, status: "paid", billing_period: "2026-11" },
      { id: 15, customer_id: 7, invoice_number: "OVERDUE", amount: 250, received: 0, status: "overdue", billing_period: "2026-11" },
      { id: 16, customer_id: 8, invoice_number: "OTHER PAID", amount: 25, received: 25, status: "paid", billing_period: "2026-11" },
      { id: 17, customer_id: 7, invoice_number: "FALSE PAID", amount: 250, received: 200, status: "paid", billing_period: "2026-11" });
    state.mount(dialog.type, dialog.props);await state.flush();
    assert.match(text(state.tree), /Receive Bill.*Fixture client/);
    assert.equal(state.loads.at(-1), "/billing/collections?customer_id=7" + (period ? "&billing_period=2026-11" : ""));
    const invoice = find(state.tree, n => n.type === "select" && n.props.required);
    assert.equal(invoice?.props.value, String(status === "paid" ? 14 : status === "overdue" ? 15 : period ? 13 : 11));
    assert.equal(nodes(invoice).some(n => [12,16,17].includes(n.props.value)), false);
    if(status === "paid"){
      const amount = find(state.tree,n=>n.type==="input"&&n.props.type==="number");
      assert.equal(amount.props.value,"");
      amount.props.onChange({target:{value:"23.50"}});await state.flush();
      const sent=state.submit();
      assert.equal(JSON.parse(state.calls[0].options.body).invoice_id,14);
      assert.equal(JSON.parse(state.calls[0].options.body).amount,23.5);
      assert.equal(JSON.parse(state.calls[0].options.body).discount_amount,0);
      assert.equal(JSON.parse(state.calls[0].options.body).expected_remaining_paisa,0);
      state.respond();await sent;await state.flush();
    }
  }
}
const noInvoiceForm = fixture().mount("QuickCollectDialog",{status:"paid"}); await noInvoiceForm.flush();
assert.equal(find(noInvoiceForm.tree, n=>n.type==="form"),undefined);
assert.match(text(noInvoiceForm.tree),/No eligible paid invoice/);
const noInvoiceRow = fixture().mount("BillingStatusAction",{status:"no-invoice"}); await noInvoiceRow.flush();
assert.equal(find(noInvoiceRow.tree, n=>n.type==="button")?.props.disabled,true);
assert.equal(noInvoiceRow.loads.length,0);

const changeMonth = (state,value)=>find(state.tree,n=>n.type==="input"&&n.props.type==="month").props.onChange({target:{value}});
const switched = fixture({deferMonths:true}).mount();
await switched.flush();
assert.match(text(switched.tree), /Auto-unblock MikroTik PPPoE and SMS receipts are unavailable/);
assert.equal(nodes(switched.tree).filter(n=>n.type==="input"&&n.props.type==="checkbox").length,0);
assert.equal(find(switched.tree,n=>n.type==="input"&&n.props.type==="date").props.value.length,10);
switched.data.invoices.push({id:24,customer_id:7,invoice_number:"PAID-APRIL",amount:300,received:300,status:"paid",billing_period:"2026-04"});
changeMonth(switched,"2026-10");await switched.flush();
assert.equal(find(switched.tree,n=>n.type==="form"),undefined,"Old form is removed while a selected month loads");
assert.equal(switched.calls.length,0,"Month selection never posts a payment");
changeMonth(switched,"2026-04");await switched.flush();
assert.equal(switched.loads.at(-1),"/billing/collections?customer_id=7&billing_period=2026-04&collection_request=2");
switched.monthReplies.shift()();await switched.flush();
assert.equal(find(switched.tree,n=>n.type==="form"),undefined,"Late response from an earlier month must not restore a form");
switched.monthReplies.shift()();await switched.flush();
assert.equal(find(switched.tree,n=>n.type==="select"&&n.props.required).props.value,"24");
assert.equal(find(switched.tree,n=>n.type==="input"&&n.props.type==="number").props.value,"");
assert.match(text(switched.tree),/advance for approval/,"Advance follows actual invoice, not the original row status");
changeMonth(switched,"2026-10");await switched.flush();
changeMonth(switched,"2026-05");await switched.flush();
changeMonth(switched,"2026-10");await switched.flush();
switched.monthReplies.shift()();await switched.flush();
assert.equal(find(switched.tree,n=>n.type==="form"),undefined,"Even an old response for the same month may not restore a form");
switched.monthReplies.shift()();await switched.flush();
switched.monthReplies.shift()();await switched.flush();
assert.equal(find(switched.tree,n=>n.type==="select"&&n.props.required).props.value,"11");
assert.equal(find(switched.tree,n=>n.type==="input"&&n.props.type==="number").props.value,"999.00");
changeMonth(switched,"2026-05");await switched.flush();
switched.monthReplies.shift()();await switched.flush();
assert.match(text(switched.tree),/No eligible invoice for the selected month/);
assert.equal(find(switched.tree,n=>n.type==="form"),undefined);
assert.equal(switched.calls.length,0);

// A confirmed local submission must not leave a stale approval claim after the
// server's amounts change while the status remains partially paid.
for (const changed of [{ due:500, received:200 }, { period:"2026-12" }, { customerId:8 }, { status:"paid" }]) {
  const row = fixture().mount("BillingStatusAction");
  find(row.tree, node => node.type === "button" && node.props["data-menu-key"] === "receive-bill").props.onClick();await row.flush();
  const dialog = find(row.tree, node => typeof node.type === "function" && node.type.name === "QuickCollectDialog");
  assert.ok(dialog);dialog.props.onSubmitted();await row.flush();
  assert.match(text(row.tree), /Payment submitted.*Check approval/);
  row.update({});await row.flush();
  assert.doesNotMatch(text(row.tree), /approval pending/i,"unchanged amounts after a possible rejection never imply the payment is still pending");
  row.update(changed);await row.flush();
  assert.doesNotMatch(text(row.tree), /Payment submitted.*Check approval/, "ledger/customer/month changes clear the local submission notice");
  if(changed.period || changed.customerId || changed.status === "paid")assert.equal(find(row.tree,node=>typeof node.type === "function"&&node.type.name === "QuickCollectDialog"),undefined);
}
f.update({ due:300, received:300, status:"partial" });await f.flush();
assert.doesNotMatch(text(f.tree), /Approval pending/);
assert.match(text(f.tree), /Check payment history for current status/, "an open submission dialog does not claim approval or continued pending after a ledger update");

const latest = fixture().mount("BillingStatusAction", { status:"paid", period:undefined, allowed:false });
assert.equal(latest.loads.length,0,"paid rows do not read receipt data until their menu opens");
find(latest.tree,node=>node.type==="details").props.onToggle({currentTarget:{open:true}});await latest.flush();
const latestChild=find(latest.tree,node=>typeof node.type==="function"&&node.type.name==="ApprovedReceiptLink");assert.ok(latestChild);
latest.mount(latestChild.type,latestChild.props);await latest.flush();
assert.deepEqual(latest.loads,["/billing/collections?customer_id=7&view=approved-receipt"]);
assert.match(text(latest.tree),/Latest Approved Receipt/);
assert.equal(find(latest.tree,node=>node.type==="a")?.props.href,"/billing/payment-receipt?payment_id=31");
const noReceipt = fixture({receiptData:{customer_id:7,billing_period:null,receipt_payment_id:null}}).mount("BillingStatusAction",{status:"paid",period:undefined,allowed:false});
find(noReceipt.tree,node=>node.type==="details").props.onToggle({currentTarget:{open:true}});await noReceipt.flush();
assert.match(text(noReceipt.tree),/Payment History/);
const missingChild=find(noReceipt.tree,node=>typeof node.type==="function"&&node.type.name==="ApprovedReceiptLink");
noReceipt.mount(missingChild.type,missingChild.props);await noReceipt.flush();
assert.match(text(noReceipt.tree),/Approved receipt unavailable/);assert.equal(find(noReceipt.tree,node=>node.type==="a"),undefined);
assert.equal(find(privatePaid.tree,node=>node.type==="button")?.props.disabled,true);await privatePaid.flush();
assert.equal(find(privatePaid.tree,node=>typeof node.type==="function"&&node.type.name==="ApprovedReceiptLink"),undefined,"no view permission means no lazy receipt read");
assert.equal(privatePaid.loads.length,0);

// Execute the actual collection loader and shared Branch/POP predicate against
// isolated SQLite, including legacy invoices and the minimal receipt projection.
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
 CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT,username TEXT,name TEXT,phone TEXT,monthly_bill REAL,expire_date TEXT,billing_status TEXT,present_address TEXT,address TEXT,box_id INTEGER,package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,mikrotik_router_id INTEGER);
 CREATE TABLE config_options(id INTEGER PRIMARY KEY,name TEXT,parent_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number TEXT,customer_id INTEGER,package_id INTEGER,amount REAL,status TEXT,due_date TEXT,issue_date TEXT,billing_period TEXT,archived_at TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT,approved_at TEXT,payment_date TEXT);
 INSERT INTO erp_mikrotik_routers VALUES(1,10,1,1),(2,20,2,1);
 INSERT INTO staff_branch_scopes VALUES(19,10,1);
 INSERT INTO staff VALUES(19,'Cashier',1);
 INSERT INTO packages VALUES(1,'Basic',1),(2,'Foreign',2);
 INSERT INTO customers(id,client_code,username,name,phone,package_id,mikrotik_router_id) VALUES
   (7,'C-007','ppp7','Customer 7','01000000000',1,1),(8,'C-008','ppp8','Foreign',NULL,2,2),(9,'C-009','ppp9','No receipt',NULL,1,1);
 INSERT INTO invoices VALUES
   (71,'LEGACY-CURRENT',7,1,600,'partial','2026-11-30','2026-11-03',NULL,NULL),
   (72,'LEGACY-OLD',7,1,500,'partial','2026-10-31','2026-10-03',NULL,NULL),
   (73,'NO-MONTH',7,1,100,'unpaid',NULL,NULL,NULL,NULL),
   (74,'ARCHIVED',7,1,100,'paid',NULL,'2026-11-01','2026-11','2026-11-02'),
   (81,'FOREIGN',8,2,100,'paid',NULL,'2026-11-01','2026-11',NULL);
 INSERT INTO payments VALUES
   (710,71,7,100,0,'completed','2026-11-20 10:00:00','2026-11-20'),
   (711,71,7,50,0,'pending','2026-11-25 10:00:00','2026-11-25'),
   (712,71,7,10,0,'completed',NULL,'2026-11-25'),
   (713,81,7,100,0,'completed','2026-11-26 10:00:00','2026-11-26'),
   (714,74,7,100,0,'completed','2026-11-26 10:00:00','2026-11-26'),
   (715,81,8,100,0,'completed','2026-11-26 10:00:00','2026-11-26'),
   (716,71,7,20,0,'completed','2026-11-22 10:00:00','2026-11-22'),
   (720,72,7,50,0,'completed','2026-10-20 10:00:00','2026-10-20');
`);
const sqlCalls=[];
function statement(sql,args=[]) { return {bind(...values){return statement(sql,values);},async first(){sqlCalls.push(sql);return sqlite.prepare(sql).get(...args)??null;},async all(){sqlCalls.push(sql);return {results:sqlite.prepare(sql).all(...args)};},run(){throw new Error("Receipt/invoice reads must never write");}}; }
let principal={staffId:19,role:"cashier",name:"Cashier",permissions:["payments.view","payments.create"]};
const scopeExports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync("app/lib/customer-branch-scope.server.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:scopeExports});
const routeExports={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("app/routes/daily-collection.tsx","utf8"),{fileName:"daily-collection.tsx",compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{
 exports:routeExports,URL,Response,Intl,Date,console,
 require(name){
   if(name==="../lib/auth.server")return {getStaffSession:async()=>principal,hasPermission:(actor,key)=>actor?.permissions.includes("*")||actor?.permissions.includes(key)};
   if(name==="../lib/customer-branch-scope.server")return scopeExports;
   if(["react","react-router","react/jsx-runtime","../components/BillReceiveButton","../lib/use-ui-language"].includes(name)||name.endsWith(".css"))return {};
   throw new Error("Unexpected collection import "+name);
 }
});
const request=(query)=>routeExports.loader({request:new Request("https://erp.example.invalid/billing/collections?"+query),context:{cloudflare:{env:{DB:{prepare:statement}}}}});
const receiptQuery="customer_id=7&view=approved-receipt";
const cashier=principal;
for(const deniedActor of [null,{...cashier,permissions:[]}]){
 principal=deniedActor;sqlCalls.length=0;await assert.rejects(request(receiptQuery),error=>error.status===403);assert.equal(sqlCalls.length,0,"unauthorized receipt lookups cannot read customer or payment data");
}
principal=cashier;
for(const invalid of ["","0","-7","7.0","bad","9007199254740993"]){sqlCalls.length=0;await assert.rejects(request("view=approved-receipt&customer_id="+invalid),error=>error.status===400);assert.equal(sqlCalls.length,0);}
await assert.rejects(request(receiptQuery+"&billing_period=2026-13"),error=>error.status===400);
sqlCalls.length=0;await assert.rejects(request("customer_id=8&view=approved-receipt"),error=>error.status===404);
assert.equal(sqlCalls.some(sql=>sql.includes("FROM payments p")),false,"foreign customer is rejected before receipt data is read");
let response=await request(receiptQuery);assert.equal(response.headers.get("Cache-Control"),"no-store");
assert.deepEqual(await response.json(),{customer_id:7,billing_period:null,receipt_payment_id:716},"latest actual approved receipt excludes pending, unapproved, archived and mismatched invoices");
assert.deepEqual(await (await request(receiptQuery+"&billing_period=2026-10")).json(),{customer_id:7,billing_period:"2026-10",receipt_payment_id:720},"legacy invoice issue month scopes the receipt correctly");
assert.equal((await (await request(receiptQuery+"&billing_period=2026-12")).json()).receipt_payment_id,null,"no current-month receipt is invented");
assert.equal((await (await request("customer_id=9&view=approved-receipt")).json()).receipt_payment_id,null,"no approved records yields an explicit unavailable result");
const linked=await request("customer_id=7");
assert.equal(linked.invoices.find(invoice=>invoice.id===71).billing_period,"2026-11","legacy nullable billing_period uses actual issue month");
assert.equal(linked.invoices.find(invoice=>invoice.id===72).billing_period,"2026-10");
assert.equal(linked.invoices.find(invoice=>invoice.id===73).billing_period,null,"unknown issue month stays unknown");
assert.ok(linked.invoices.every(invoice=>invoice.customer_id===7));
// The latest paid invoice may belong to another month; this must not prevent
// collecting an advance against an older eligible invoice in Billing List.
sqlite.exec(`INSERT INTO invoices VALUES (75,'OLD-PAID',7,1,100,'paid',NULL,'2026-10-01',NULL,NULL),
 (76,'NEW-PAID',7,1,100,'paid',NULL,'2026-11-01','2026-11',NULL);`);
const olderPeriod=await request("customer_id=7&billing_period=2026-10");
assert.deepEqual(Array.from(olderPeriod.invoices.map(x=>x.id)).sort((a,b)=>a-b),[72,75]);
assert.equal((await request("customer_id=7")).invoices.some(x=>x.id===75),false);
await assert.rejects(request("customer_id=8&billing_period=2026-10"),error=>error.status===404);
await assert.rejects(request("customer_id=7&billing_period=bad"),error=>error.status===400);
sqlite.close();
console.log("PASS Billing status action: month/all-invoice collection, pending balance, permissions, one submit, stale approval notice reset, hover/focus actions, custom colors, lazy approved receipt scope and nullable legacy invoice month");
