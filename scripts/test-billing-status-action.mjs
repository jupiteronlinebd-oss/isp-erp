// Exercise the real payment UI with isolated loader/fetch boundaries. No live transactions.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const compiled = ts.transpileModule(fs.readFileSync("app/components/BillingStatusAction.tsx", "utf8"), {
  fileName: "BillingStatusAction.tsx",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  reportDiagnostics: true,
});
assert.equal(compiled.diagnostics?.length || 0, 0);
const defaults = { customerId: 7, customerCode: "C-007", customerName: "Fixture client", phone: "01000000000", due: 600,
  received: 100, period: "2026-11", status: "partial", allowed: true, canViewPayments: true };
function fixture({ status = 201, body = { success: true, receipt_id: "test-payment", applied: 450, advance: 0, due: 0 }, reject = false, canCreate = true, canDiscount = true } = {}) {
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
  const fetcher = { state: "idle", data: undefined, load(url) { loads.push(url); this.data = data; owner.dirty = true; return Promise.resolve(); } };
  const hook = () => { const index = current.cursor++; return { index, old: current.hooks[index] }; };
  const react = {
    useState(initial) { const { index, old } = hook(); const slot = old || { value: typeof initial === "function" ? initial() : initial }; current.hooks[index] = slot;
      return [slot.value, value => { slot.value = typeof value === "function" ? value(slot.value) : value; owner.dirty = true; }]; },
    useRef(initial) { const { index, old } = hook(); return current.hooks[index] = old || { current: initial }; },
    useEffect(effect, deps) { const { index, old } = hook(); const changed = !old || deps.some((value, i) => !Object.is(value, old.deps[i]));
      const slot = current.hooks[index] = old || {}; if (changed) { slot.deps = deps; current.effects.push(() => { slot.cleanup?.(); slot.cleanup = effect(); }); } },
  };
  const jsx = (type, props) => ({ type, props });
  const exports = {};
  vm.runInNewContext(compiled.outputText, {
    exports, document: { activeElement: { focus() {} } }, Intl, Date, Number,
    fetch(url, options) { calls.push({ url, options }); return new Promise((resolve, rejectPromise) => posts.push(() => reject ? rejectPromise(new Error("uncertain response")) : resolve(Response.json(body, { status })))); },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "react-router") return { useFetcher: () => fetcher };
      if (name === "../lib/use-ui-language") return { useUiLanguage: () => ({ t: value => value, language: "en" }) };
      if (name.endsWith(".css")) return {};
      throw new Error("Unexpected import " + name);
    },
  });
  function render() {
    current = owner; owner.cursor = 0; owner.effects = []; owner.dirty = false;
    owner.tree = exports[owner.component](owner.props);
    const dialog = find(owner.tree, node => node.type === "dialog");
    if (dialog?.props.ref) dialog.props.ref.current = { showModal() {} };
    for (const effect of owner.effects) effect();
  }
  const api = { calls, loads, data, get tree() { return owner.tree; }, get updates() { return updates; },
    mount(component = "QuickCollectDialog", props = {}) { owner = { component, props: { ...defaults, onClose() {}, onSubmitted() { updates++; }, ...props }, hooks: [], effects: [], dirty: true }; render(); return api; },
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
assert.deepEqual(f.loads, ["/billing/collections?customer_id=7"]);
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
assert.equal(payload.received_by, 19);
assert.equal(payload.auto_unblock, undefined);
assert.equal(payload.send_sms, undefined);
f.respond(); await first; await second; await f.flush();
assert.match(text(f.tree), /Approval pending/);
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
const paid = fixture().mount("BillingStatusAction", { status: "paid", receiptPaymentId: 31, canEditPayment: false });
assert.match(text(paid.tree), /✓ Paid/);
assert.equal(find(paid.tree, node => node.type === "a" && node.props.href === "/billing/payment-receipt?payment_id=31") !== undefined, true);
assert.equal(nodes(paid.tree).some(node => node.type === "a" && /Refund|Edit/.test(text(node))), false);
const privatePaid = fixture().mount("BillingStatusAction", { status: "paid", receiptPaymentId: 31, canViewPayments: false });
assert.equal(nodes(privatePaid.tree).filter(node => node.type === "a").length, 0);
const wrongMonth = fixture().mount("QuickCollectDialog", { period: "2026-12" }); await wrongMonth.flush();
assert.equal(find(wrongMonth.tree, node => node.type === "form"), undefined);
assert.match(text(wrongMonth.tree), /No collectable balance/);
console.log("PASS Billing status action: period/customer selection, pending balance, permissions, one submit, pending approval, uncertain outcome lock and real receipt links");
