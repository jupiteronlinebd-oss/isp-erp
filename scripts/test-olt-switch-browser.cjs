// Actual route, dialogs and DOM against an in-memory device API. Never contacts hardware.
const assert=require("node:assert/strict"),fs=require("node:fs"),http=require("node:http"),path=require("node:path"),os=require("node:os");
const {spawn}=require("node:child_process");
const {build}=require("esbuild");
const d={id:"fixture",name:"Fixture OLT",device_category:"OLT",branch_id:null,pop_id:null,host:"test.invalid",snmp_port:5161,snmp_version:"2c",polling_interval_sec:null,snmp_ro_enabled:1,snmp_rw_enabled:1,revision:1,high_temp_c:60,rx_warning_dbm:-25,rx_critical_dbm:-30,uptime_text:"1d",cpu_usage_pct:23,ram_usage_pct:47,temperature_c:43,oper_status:"online",last_sample:null,canEdit:true,readonly:false,enrolled:true,profile:{}};
const src={...d,id:"router:3",name:"Fixture router",device_category:"ROUTER",readonly:true,canEdit:false,snmp_rw_enabled:0};
const state={devices:[d,src],groups:{SWITCH:[],ROUTER:[src],OLT:[d]},canAdd:["OLT"],branches:[],pops:[],kpis:{total_devices:2,online_ports:1,total_ports:1,offline_los_onus:0,high_temp_alerts:0},screens:[{id:"servers",label:"MikroTik Servers",bn:"MikroTik",to:"/modules/mikrotik"},{id:"devices",label:"OLT & Switch",bn:"OLT",to:"/network/olt-switch"}]};
function binary(){
 const cache=process.env.PLAYWRIGHT_BROWSERS_PATH||path.join(os.homedir(),".cache","ms-playwright");
 const shells=fs.existsSync(cache)?fs.readdirSync(cache).filter(p=>p.startsWith("chromium_headless_shell-")).flatMap(p=>["chrome-headless-shell-linux64/chrome-headless-shell","chrome-linux/headless_shell","chrome-headless-shell-win64/chrome-headless-shell.exe"].map(n=>path.join(cache,p,n))):[];
 return [process.env.BROWSER_BIN,...shells,"/usr/bin/chromium","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&fs.existsSync(p));
}
(async()=>{
 const js=await build({stdin:{contents:'import React from "react";import {createRoot} from "react-dom/client";import {RouterProvider,createMemoryRouter} from "react-router";import Page from "./app/routes/network-olt-switch";createRoot(document.querySelector("#root")).render(<RouterProvider router={createMemoryRouter([{path:"/",Component:Page,loader:()=>window.fixture}])}/>);',resolveDir:process.cwd(),loader:"tsx"},bundle:true,preserveSymlinks:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'},plugins:[{name:"fixture",setup(b){b.onResolve({filter:/\.server$|\/use-ui-language$/},a=>({path:a.path,namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:'export const inventory=()=>{},staffScope=()=>{},useUiLanguage=()=>({language:location.search==="?bn"?"bn":"en"});'}))}}]});
 const server=http.createServer(async(req,res)=>{
 if(req.url==="/app.js"){res.setHeader("content-type","text/javascript");return res.end(js.outputFiles[0].text)}
 if(req.url.startsWith("/api/")){
 const id=req.url.split("/")[3],dev=state.devices.find(x=>x.id===decodeURIComponent(id||""));
 let body="";for await(const chunk of req)body+=chunk;
 res.setHeader("content-type","application/json");
 if(req.method==="PUT"&&dev){const b=JSON.parse(body);Object.assign(dev,b,{id:dev.id,snmp_ro_enabled:+b.snmp_ro_enabled,snmp_rw_enabled:+b.snmp_rw_enabled});return res.end(JSON.stringify({id:dev.id}))}
 if(req.url==="/api/olt-switches")return res.end(JSON.stringify(state));
 if(req.url.endsWith("/inspect")&&dev)return res.end(JSON.stringify({device:dev,pon_ports:[],interfaces:[],uplink_interfaces:[],connected_onus:dev===d?[{key:"1.1",serial:"synthetic",admin_status:"up",rx_power_dbm:-27}]:[],operations:[]}));
 res.statusCode=404;return res.end("{}");
 }
 res.setHeader("content-type","text/html");res.end('<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.fixture='+JSON.stringify(state)+'</script><script src="/app.js"></script>')});
 await new Promise(r=>server.listen(0,"127.0.0.1",r));
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),"olt-switch-test-")),bin=binary();assert.ok(bin,"Chromium required");
 const proc=spawn(bin,["--headless=new","--no-sandbox","--disable-gpu","--disable-extensions","--disable-background-networking","--remote-debugging-pipe","--user-data-dir="+profile,"about:blank"],{stdio:["ignore","ignore","ignore","pipe","pipe"],windowsHide:true});
 const pending=new Map();let n=0,session,buffer="";
 proc.stdio[4].on("data",chunk=>{buffer+=chunk.toString();let i;while((i=buffer.indexOf("\0"))!==-1){const msg=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);pending.get(msg.id)?.(msg)}});
 function call(method,params={}){return new Promise((resolve,reject)=>{const id=++n;const timer=setTimeout(()=>{pending.delete(id);reject(Error(method+" timed out"))},20000);pending.set(id,m=>{clearTimeout(timer);pending.delete(id);m.error?reject(Error(m.error.message)):resolve(m.result)});proc.stdio[3].write(JSON.stringify({id,method,params,sessionId:session})+"\0")})}
 try{
 const {targetId}=await call("Target.createTarget",{url:"about:blank"});session=(await call("Target.attachToTarget",{targetId,flatten:true})).sessionId;
 for(const lang of ["en","bn"]){
 d.snmp_ro_enabled=d.snmp_rw_enabled=1;
 await call("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?"+lang});
 const expression="("+async function(language){
 const one=s=>document.querySelector(s),all=s=>Array.from(document.querySelectorAll(s)),wait=async(fn,msg)=>{for(let i=0;i<160;i++){if(fn())return;await new Promise(r=>setTimeout(r,40))}throw Error(msg)};
 await wait(()=>one(".os-table tbody tr"),"Device did not render");
 if(one(".os-table [role=switch]")||one(".os-table [name=description]")||all(".os-perms input").length!==1)throw Error("Historical write controls exposed");
 if(all(".os-kpi").length!==4||all(".os-table nav button").length!==3)throw Error("Summary or subtabs missing");
 if(language==="bn"&&!one(".os-top h1").textContent.includes("নেটওয়ার্ক"))throw Error("Bengali heading missing");
 one(".os-top button").click();await wait(()=>one("dialog[open]"),"Add did not open");
 if(one("input[name=ro_community]")||one("input[name=rw_community]"))throw Error("Inactive credential in DOM");
 const flags=all(".os-dialog .os-check input");if(flags.length!==1)throw Error("Write mode control exposed");flags[0].click();await wait(()=>!one("[name=rw_community]")&&one("[name=ro_community]"),"Read-only credential field missing");
 flags[0].click();await wait(()=>!one("[name=rw_community]")&&!one("[name=ro_community]"),"Credential retained");
 one("dialog footer button").click();await wait(()=>!one("dialog"),"Cancel failed");
 if(one(".os-table [name=description]")||one(".os-table [role=switch]"))throw Error("Write tools visible");
 all(".os-devices button").find(b=>b.textContent.includes("Fixture router")).click();await wait(()=>one(".os-health strong")?.textContent==="Fixture router","Selection failed");
 if(one(".os-health button")||one(".os-tools"))throw Error("Read-only router exposed a control");
 }.toString()+")("+JSON.stringify(lang)+")";
 const result=await call("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
 }
 console.log("PASS OLT & switch production React components in Chromium, EN/BN, selection, immutable ERP router, add/cancel and strict SNMP DOM visibility");
 }finally{proc.kill();server.closeAllConnections();server.close();if(proc.exitCode===null&&proc.signalCode===null)await new Promise(r=>proc.once("exit",r));fs.rmSync(profile,{recursive:true,force:true,maxRetries:4})}
})().catch(e=>{console.error(e);process.exitCode=1});
