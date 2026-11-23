// Validate customer Monitoring freshness semantics without a production D1 connection.
// Run: node scripts/test-customer-monitoring-freshness.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

const code = readFileSync(new URL("../app/routes/customers.$customerId.tsx", import.meta.url), "utf8");
const helper = code.match(/function freshCustomerObservation\(value: unknown\): boolean \{[\s\S]*?\n\}/)?.[0];
assert.ok(helper, "freshness helper must exist");
const transpiled = ts.transpileModule(helper + "\nexports.freshCustomerObservation = freshCustomerObservation;", {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const exports = {};
runInNewContext(transpiled, { exports, Date, Number, String }, { timeout: 2000 });
const fresh = exports.freshCustomerObservation;
const stamp = ms => new Date(Date.now() - ms).toISOString().replace("T", " ").replace("Z", "");
assert.equal(fresh(stamp(25_000)), true, "fresh Router Agent observation is usable");
assert.equal(fresh(stamp(4 * 60_000)), true, "observation within 5-minute freshness is usable");
assert.equal(fresh(stamp(6 * 60_000)), false, "retained session older than 5 minutes is not live");
assert.equal(fresh(stamp(-2 * 60_000)), false, "far-future timestamp cannot claim live");
assert.equal(fresh("not-a-timestamp"), false);
assert.equal(fresh(null), false);
assert.ok(code.includes('customer.connection_status="unknown"'), "unknown until fresh status is checked");
assert.ok(code.includes('freshCustomerObservation(state.last_checked_at)'), "current customer state needs a fresh observation");
assert.ok(code.includes('customer.connection_status==="online"'), "router-state verification is required for online evidence");
assert.ok(code.includes('sessionFresh?"online":"stale / unverified"'), "historic active session must not invent an online device");
assert.ok(code.includes('monitoringDeviceStatus(d)'), "connected devices must indicate stale data");
assert.ok(code.includes('monitoringSessionStatus(s)'), "historic active session must not claim live status");
assert.ok(code.includes("Refresh Monitoring"), "staff need a manual refresh action");
console.log("PASS customer monitoring freshness: historical active session/device never equals verified live status");

// Exercise the actual profile effect with a controlled document and router.
// No browser, network request, customer mutation or production database is used.
const traffic={};
runInNewContext(ts.transpileModule(readFileSync(new URL("../app/lib/traffic-graph.ts",import.meta.url),"utf8"),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText,{exports:traffic,Date});
const compiled=ts.transpileModule(code+"\nexport {monitoringDate as monitoringDateForTest,date as dateForTest,Table as TableForTest};",{
 fileName:"customers.$customerId.tsx",
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true,
});
assert.equal(compiled.diagnostics?.length||0,0);
function profileFixture({tab="monitoring",visible=true}={}){
 const timers=new Map(),listeners=new Set(),hooks=[],effects=[],calls=[];
 let nextTimer=0,cursor=0,hold=false,fail=false;
 const document={visibilityState:visible?"visible":"hidden",addEventListener(name,fn){assert.equal(name,"visibilitychange");listeners.add(fn);},removeEventListener(name,fn){assert.equal(name,"visibilitychange");listeners.delete(fn);}};
 const window={setInterval(fn,ms){timers.set(++nextTimer,{fn,ms});return nextTimer;},clearInterval(id){timers.delete(id);}};
 const navigation={state:"idle"};
 const revalidator={state:"idle",revalidate(){const call={};calls.push(call);return hold?new Promise(resolve=>{call.resolve=resolve;}):fail?Promise.reject(Error("Loader unavailable")):Promise.resolve();}};
 const data={customer:{id:7,name:"Sample Client",connection_status:"unknown"},extraRows:[],invoices:[],payments:[],tickets:[],usage:[],liveTrafficSamples:[],sessions:[],audit:[],messages:[],devices:[],deviceHistory:[],monitoringSources:{},routerAgentState:null,lastPppoeCommand:null,rangeValid:true};
 const unused=new Proxy({},{get(){return()=>{throw Error("Profile rendering must not invoke server or child-control handlers");};}});
 const values={};
 runInNewContext(compiled.outputText,{
  exports:values,window,document,Date,URLSearchParams,console,
  require(name){
   if(name==="react")return {useEffect(effect,deps){const index=cursor++,previous=hooks[index];if(!previous||deps.some((value,i)=>!Object.is(value,previous.deps[i]))){const slot=hooks[index]=previous||{};slot.deps=deps;effects.push(()=>{slot.cleanup?.();slot.cleanup=effect();});}}};
   if(name==="react/jsx-runtime")return jsxRuntime;
   if(name==="react-router")return {Link:props=>React.createElement("a",{href:props.to},props.children),useLoaderData:()=>data,useRevalidator:()=>revalidator,useNavigation:()=>navigation,useSearchParams:()=>[new URLSearchParams({tab}),()=>{}]};
   if(name==="../lib/use-ui-language")return {useUiLanguage:()=>({t:value=>value})};
   if(name==="../lib/traffic-graph")return traffic;
   if(name.endsWith(".css"))return {};
   assert.ok(name.startsWith("../lib/")||name.startsWith("../components/"),"Unexpected profile import: "+name);
   return unused;
  },
 },{timeout:2000});
 const fixture={values,timers,listeners,calls,revalidator,navigation,data,
  render(){cursor=0;values.default();for(const effect of effects.splice(0))effect();},
  tab(value){tab=value;fixture.render();},
  visible(value){document.visibilityState=value?"visible":"hidden";for(const fn of [...listeners])fn();},
  tick(){for(const {fn}of [...timers.values()])fn();},
  hold(value){hold=value;},fail(value){fail=value;},
  unmount(){for(const hook of hooks)hook.cleanup?.();},
  async flush(){for(let i=0;i<4;i++)await Promise.resolve();},
 };
 fixture.render();return fixture;
}

let f=profileFixture();
assert.equal(f.calls.length,0,"The initial loader result must not cause an immediate duplicate read");
assert.deepEqual([...f.timers.values()].map(timer=>timer.ms),[30_000]);
f.tick();await f.flush();assert.equal(f.calls.length,1,"Visible Monitoring refreshes on the 30-second cadence");
f.hold(true);f.tick();const pending=f.calls.at(-1),started=f.calls.length;
for(let i=0;i<5;i++)f.tick();f.visible(true);await f.flush();
assert.equal(f.calls.length,started,"Slow revalidation and visibility events cannot overlap requests");
f.visible(false);assert.equal(f.timers.size,0,"Backgrounding stops the timer");
f.tick();assert.equal(f.calls.length,started);
pending.resolve();await f.flush();f.hold(false);
f.visible(true);await f.flush();assert.equal(f.calls.length,started+1,"Returning to the foreground refreshes once");
assert.equal(f.timers.size,1);
f.revalidator.state="loading";f.tick();await f.flush();assert.equal(f.calls.length,started+1,"Manual or router-owned revalidation blocks a poll");
f.revalidator.state="idle";f.navigation.state="loading";f.render();f.tick();await f.flush();
assert.equal(f.calls.length,started+1,"Navigation blocks background revalidation");
f.navigation.state="idle";f.render();f.fail(true);f.tick();await f.flush();
const failed=f.calls.length;f.fail(false);f.tick();await f.flush();
assert.equal(f.calls.length,failed+1,"Router-owned loader failures do not leave the poll locked forever");
const oldTick=[...f.timers.values()][0].fn;
f.data.customer.id=8;f.render();oldTick();await f.flush();
assert.equal(f.calls.length,failed+1,"A queued callback from a departed customer stays stopped");
f.tab("usage");f.tick();await f.flush();assert.equal(f.calls.length,failed+2,"Usage & Sessions also refreshes");
for(const tab of ["service","personal","invoices","devices"]){f.tab(tab);assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);}
f.tab("monitoring");const departedTick=[...f.timers.values()][0].fn;const beforeUnmount=f.calls.length;
f.unmount();assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);departedTick();await f.flush();assert.equal(f.calls.length,beforeUnmount);
f=profileFixture({visible:false});assert.equal(f.timers.size,0);f.tick();assert.equal(f.calls.length,0);f.visible(true);await f.flush();assert.equal(f.calls.length,1);f.unmount();
console.log("PASS customer monitoring refresh: 30-second visible-tab cadence, foreground resume, no overlap, manual/navigation guards, failure recovery and cleanup.");

const format=f.values.monitoringDateForTest;
const local=format("2026-11-23 15:58:06");
assert.ok(local.includes("23 Nov 2026")&&local.includes("21:58:06")&&local.endsWith("(Asia/Dhaka)"));
assert.equal(format("2026-11-23T15:58:06Z"),local);
assert.equal(format("2026-11-23T21:58:06+06:00"),local,"Explicit offsets and SQLite UTC timestamps describe the same instant");
assert.ok(format("2026-11-23T19:30:00Z").includes("24 Nov 2026"),"Dhaka midnight rolls over the displayed day");
assert.ok(format("2026-11-23 15:58:06",true).includes("21:58:06"),"Graph and monitoring tables use the same local clock");
assert.equal(format("2026-11-23"),"2026-11-23","Calendar dates remain calendar dates");
assert.equal(f.values.dateForTest("2026-11-23"),"2026-11-23","Existing billing/customer date formatting is unchanged");
assert.equal(format(null),"—");assert.equal(format("invalid"),"—");
const table=props=>renderToStaticMarkup(React.createElement(f.values.TableForTest,props));
const empty=table({headers:["Start","End","Duration","Download","Upload","IP","Status"],rows:[],empty:"No MikroTik/RADIUS session history available."});
assert.ok(empty.includes('role="status"')&&empty.includes("No MikroTik/RADIUS session history available."));
assert.ok(!empty.includes("<table")&&!empty.includes("min-width:600"),"Empty-state text is outside the wide scrolling table");
assert.ok(empty.includes("max-width:100%")&&empty.includes("white-space:normal")&&empty.includes("overflow-wrap:anywhere"));
const populated=table({headers:["Date","Download"],rows:[{id:1,cells:["2026-11-23","2 MB"]}]});
assert.ok(populated.includes("<table")&&populated.includes("overflow-x:auto")&&populated.includes("min-width:600px"),"Recorded rows retain their full scrollable table");
assert.ok(populated.includes("2026-11-23")&&populated.includes("2 MB")&&!populated.includes('role="status"'));
console.log("PASS monitoring presentation: Dhaka UTC/offset agreement, midnight and calendar-date preservation, wrapping empty states and scrollable populated tables.");
