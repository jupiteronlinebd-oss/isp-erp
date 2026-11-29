import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

function load(path, modules={}) {
  const result=ts.transpileModule(fs.readFileSync(new URL("../"+path,import.meta.url),"utf8"),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React},reportDiagnostics:true});
  assert.deepEqual(result.diagnostics,[]);
  const exports={};
  vm.runInNewContext(result.outputText,{exports,React,require(id){
    if(!Object.hasOwn(modules,id))throw Error("Unexpected import "+id);return modules[id];
  }});
  return exports;
}
const navigation=load("app/lib/ui-navigation.ts");
const {parentBreadcrumbs}=load("app/lib/erp-parent-breadcrumbs.ts",{"./ui-navigation":navigation});
const crumbView=load("app/components/ErpParentBreadcrumbs.tsx",{"react-router":{
  Link:({to,children})=>React.createElement("a",{href:to},children),
}});
const all=()=>true, none=()=>false, hrefs=items=>Array.from(items,x=>x.to);
assert.deepEqual(hrefs(parentBreadcrumbs("/customers/42/edit",all)),["/customers"]);
assert.deepEqual(hrefs(parentBreadcrumbs("/billing/collections",all)),["/billing/list"]);
assert.deepEqual(hrefs(parentBreadcrumbs("/billing/payment-settlements",all)),["/billing/list"]);
assert.deepEqual(hrefs(parentBreadcrumbs("/network/olt-snmp-monitoring",all)),["/network","/modules/olts"]);
assert.deepEqual(hrefs(parentBreadcrumbs("/modules/sms/history",all)),["/modules/settings","/modules/sms"]);
assert.deepEqual(hrefs(parentBreadcrumbs("/settings/payments?view=mfs",all)),["/modules/settings"]);
assert.deepEqual(hrefs(parentBreadcrumbs("/modules/purchase",all)),["/modules/inventory"]);
assert.deepEqual(hrefs(parentBreadcrumbs("/customers/",all)),[]);
assert.deepEqual(hrefs(parentBreadcrumbs("/network-other",all)),[]);
assert.deepEqual(hrefs(parentBreadcrumbs("/settings/payments",none)),[]);
const p=parentBreadcrumbs("/network/olt-dashboard",to=>to!=="/network");
assert.deepEqual(hrefs(p),["/modules/olts"]);
const r=parentBreadcrumbs("/network/olt-dashboard",all,new Map([["/network","Network console"]]));
assert.deepEqual(hrefs(r),["/network"]);assert.equal(r[0].label,"Network console");
assert.deepEqual(hrefs(parentBreadcrumbs("/customers/42",all,new Map())),[]);
const render=items=>renderToStaticMarkup(React.createElement(crumbView.ErpParentBreadcrumbs,{items,language:"en",t:x=>x}));
assert.equal(render([]),"");
assert.match(render(r),/<a href="\/network">Network console<\/a>/);
assert.doesNotMatch(render(r),/\/modules\/olts|<button|>Back</);
const root=fs.readFileSync(new URL("../app/root.tsx",import.meta.url),"utf8");
assert.match(root,/const permission=permissionFor\?\.\(to,"GET"\)/);
assert.match(root,/publishedUnavailable \|\| \(uiSnapshot&&!ui\) \? \[\] : parentBreadcrumbs/);
assert.match(root,/item\.visible/);
console.log("PASS known parent links, page aliases, role-denied and tenant-hidden destinations, no empty rails or Back button");
