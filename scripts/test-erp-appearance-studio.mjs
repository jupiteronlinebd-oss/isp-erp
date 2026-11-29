import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
function load(path, deps = {}) {
  const code = ts.transpileModule(read(path), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React,
  }, reportDiagnostics: true });
  assert.deepEqual(code.diagnostics, [], path);
  const exports = {};
  new vm.Script(code.outputText, { filename: path }).runInNewContext({
    exports, React, Response, Request, crypto, require(id) {
      if (!Object.hasOwn(deps, id)) throw Error("Unexpected dependency " + id);
      return deps[id];
    },
  });
  return exports;
}
const a = load("app/lib/erp-appearance.ts");
const { DEFAULT_APPEARANCE_CONFIG: defaults, SHORTCUT_PLACEMENTS: pins } = a;
assert.equal(defaults.fontScale, 100);
assert.equal(defaults.primary, "#0088CC");
assert.equal(defaults.accent, "#7A2382");
assert.equal(Object.values(defaults.button_placements_json).some(Boolean), false);
const studio = {...defaults, fontScale:120, fontWeight:700, fontStyle:"corporate", buttonStyle:"tactile", tableDensity:"compact",
  button_placements_json:Object.fromEntries(pins.map(p => [p, true])) };
assert.equal(a.validAppearanceStudio(studio), true);
for (const invalid of [{...studio, fontScale:400},{...studio, fontWeight:"700"},{...studio, primary:"red;display:none"},
  {...studio, button_placements_json:{...studio.button_placements_json,pin_top_header:"false"}},{...studio, extra:true}]) {
  assert.equal(a.validAppearanceStudio(invalid), false);
  assert.equal(a.appearanceTokens(invalid,"light")["--color-primary"],defaults.primary);
}
assert.equal(a.appearanceTokens(studio,"light")["--font-size-scale"],"1.2");
assert.equal(a.appearanceTokens(studio,"dark")["--bg-sidebar"],"#0F172A");
assert.match(a.appearanceTokens(studio,"light")["--font-family-base"],/Inter/);
assert.notEqual(a.appearanceTokens(studio,"light")["--button-shadow"],"none");
assert.notEqual(a.appearanceTokens(studio,"light")["--table-row-density"],a.appearanceTokens(defaults,"light")["--table-row-density"]);

const panel = load("app/components/AppearanceStudioPanel.tsx", {"../lib/erp-appearance": a});
for (const mode of ["light", "dark"]) {
  const config = {...studio, fontWeight:500, text:mode==="dark" ? "#000000" : "#FFFFFF"};
  const tokens = a.appearanceTokens(config, mode);
  assert.equal(tokens["--color-text-main"], mode==="dark" ? "#E2E8F0" : defaults.text);
  const html = renderToStaticMarkup(React.createElement(panel.AppearanceStudioPanel,{config,mode,onChange(){},t:s=>s}));
  for (const label of ["Compact (90%)","Standard (100%)","Large (110%)","Saved custom size","Saved custom weight","Normal","Bold","Primary color","Top header","Dashboard quick actions"])
    assert.ok(html.includes(label), mode + ": " + label);
  assert.doesNotMatch(html,/type="range"|Extra Large|Left sidebar|Dashboard widget|Floating shortcut/);
}

const shell=load("app/components/ThemeAppearanceProvider.tsx", {react:React,"../lib/erp-appearance":a});
function render(cfg,canEdit,placement) {
  return renderToStaticMarkup(React.createElement(shell.UnifiedAppShell,{appearance:cfg,mode:"light",canEdit},React.createElement(shell.AppearanceShortcut,{label:"Appearance",placement})));
}
for (const pin of pins) {
  assert.doesNotMatch(render(defaults,true,pin),/data-appearance-shortcut/);
  assert.doesNotMatch(render(studio,false,pin),/data-appearance-shortcut/);
  assert.match(render(studio,true,pin),new RegExp('data-appearance-shortcut="'+pin+'"'));
  for (const other of pins.filter(k=>k!==pin)) assert.doesNotMatch(render({...defaults, button_placements_json:{...defaults.button_placements_json,[pin]:true}},true,other),/data-appearance-shortcut/);
}
assert.match(render(defaults,true),/data-appearance-shortcut="settings"/);
assert.doesNotMatch(render(studio,false),/data-appearance-shortcut/);

const route = load("app/routes/api.erp-appearance.tsx", {"../lib/erp-appearance":a,"../lib/auth.server":{
  getStaffSession: async env=>env.actor, hasPermission:actor=>actor.manage,
  isSameOrigin:req=>req.headers.get("Origin")===new URL(req.url).origin,
}});
function tenant(actor) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)");
  return {actor, DB:{prepare:sql=>({bind:(...p)=>({
    first:async()=>db.prepare(sql).get(...p), run:async()=>({meta:{changes:db.prepare(sql).run(...p).changes}})
  })})}};
}
const sample = {revision:"",light:{menu:{text:"#112233"}},dark:{},hiddenHelp:["test"],studio};
const left=tenant({manage:true}), right=tenant({manage:true}), denied=tenant({manage:false});
const post=(env,body,origin="https://appearance.test.invalid")=>route.action({context:{cloudflare:{env}},request:new Request("https://appearance.test.invalid/api/erp-appearance",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(body)})});
assert.equal((await post(denied,sample)).status,403);
assert.equal((await post(left,sample,"https://other.test.invalid")).status,403);
assert.equal((await post(left,{...sample,studio:{...studio,fontScale:500}})).status,400);
const response=await post(left,sample);
assert.equal(response.status,200);
assert.equal(response.headers.get("Cache-Control"),"private,no-store");
const saved=(await response.json()).appearance;
assert.equal(saved.studio.fontScale,120);
assert.equal((await post(right,saved)).status,409);
assert.equal((await post(left,sample)).status,409);
const {studio:ignored,...legacy}=saved;
const legacyResponse=await post(left,legacy);
assert.equal(legacyResponse.status,200);
const updated=(await legacyResponse.json()).appearance;
assert.equal(updated.studio.fontScale,120);
const reset=await post(left,{...updated,light:{},dark:{},studio:defaults});
assert.equal(reset.status,200);
const restored=(await reset.json()).appearance;
assert.equal(restored.studio.fontScale,100);
assert.deepEqual(restored.hiddenHelp,["test"]);
assert.ok(Object.values(restored.studio.button_placements_json).every(pin=>pin===false));
assert.equal((await post(left,updated)).status,409);
assert.equal((await post(right,sample)).status,200);
console.log("PASS appearance studio: strict tokens; all five OFF placements absent; RBAC, CSRF, tenant DB isolation, revision conflicts, and restore");

