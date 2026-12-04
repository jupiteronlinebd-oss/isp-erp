// Real component layout/lifecycle. Every request is intercepted locally.
const assert=require("node:assert/strict"),fs=require("node:fs");
const {buildSync}=require("esbuild"),{chromium}=require("playwright");
const hostname="speedtest.cache.fixture.example.invalid";
const bundle=buildSync({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
 import React,{useState} from "react";import {createRoot} from "react-dom/client";
 import {RouterTrafficPreview} from "./app/components/RouterLiveReadings";
 import {themeVariables} from "./app/components/PublishedUi";import {defaultUi} from "./app/lib/ui-catalog";
 function Fixture(){const [on,setOn]=useState(true);window.hideTraffic=()=>setOn(false);
  const data={traffic:null,history:[],pings:[{target_key:"fixture",target_label:${JSON.stringify(hostname)},latency_ms:2.4,packet_loss:0,status:"online"}]};
  return <main className="mk-workspace" data-theme={window.fixtureMode} style={themeVariables(defaultUi().theme,window.fixtureMode)}><div className="router-wide-card"><RouterTrafficPreview id={7} data={data} graph={on} ping={true}/></div><div className="router-wide-card"><RouterTrafficPreview id={8} data={data} graph={on} ping={false}/></div></main>;}
 const root=createRoot(document.getElementById("app"));root.render(<Fixture/>);window.unmountFixture=()=>root.unmount();
 `},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}}).outputFiles[0].text;
const css=["app/styles/theme-tokens.css","app/components/mikrotik-workspace.css"].map(file=>fs.readFileSync(file,"utf8")).join("\n")+
 "\n*{box-sizing:border-box}body{margin:0;padding:16px;font:14px/1.5 system-ui,sans-serif}.mk-workspace{max-width:900px;margin:auto}.router-wide-card{max-width:420px;margin:0 0 16px;padding:16px;background:var(--erp-card);color:var(--erp-text);container-type:inline-size}";
(async()=>{
 const executable=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.BROWSER_BIN||undefined;
 const browser=await chromium.launch({headless:true,executablePath:executable,args:["--no-sandbox","--disable-dev-shm-usage"]});
 try{
  for(const width of [1536,390])for(const mode of ["light","dark"]){
   const page=await browser.newPage({viewport:{width,height:1100}}),requests=[],errors=[],external=[];
   page.on("pageerror",error=>errors.push(error.message));
   await page.route("**/*",async route=>{
    const url=new URL(route.request().url());if(url.origin!=="https://fixture.invalid"){external.push(url.href);await route.abort();return;}
    if(url.pathname==="/"){await route.fulfill({contentType:"text/html",body:'<div id="app"></div>'});return;}
    assert.equal(url.pathname,"/api/mikrotik/workspace");assert.equal(route.request().method(),"GET");requests.push(url);
    const id=Number(url.searchParams.get("router_id")),kind=url.searchParams.get("live_traffic");
    if(kind==="interfaces")await route.fulfill({json:{success:true,routerId:id,transport:"api",truncated:false,interfaces:[{name:"ether-fixture",type:"ether",running:true}]}});
    else {assert.equal(kind,"sample");assert.equal(url.searchParams.get("interface"),"ether-fixture");await route.fulfill({json:{success:true,routerId:id,interface:"ether-fixture",transport:"api",traffic:{rx_bps:0,tx_bps:1200,observed_at:new Date().toISOString()}}});}
   });
   await page.goto("https://fixture.invalid");await page.evaluate(value=>window.fixtureMode=value,mode);await page.addStyleTag({content:css});await page.addScriptTag({content:bundle});
   await page.locator('[name="router_live_open_7"]').waitFor();assert.equal(requests.length,0,"Cards do not start live polling themselves");
   await page.evaluate(async()=>{await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
   const target=page.locator(".router-ping-readings li>span");assert.equal(await target.textContent(),hostname);
   const full=await target.evaluate(node=>({scroll:node.scrollWidth,width:node.clientWidth,overflow:getComputedStyle(node).overflow,textOverflow:getComputedStyle(node).textOverflow,whiteSpace:getComputedStyle(node).whiteSpace}));
   assert(full.scroll<=full.width+1,"The complete target fits its wrapped label");assert.notEqual(full.textOverflow,"ellipsis");assert.notEqual(full.whiteSpace,"nowrap");
   await page.locator('[name="router_live_open_7"]').click();await page.locator('[name="router_live_interface_7"] option[value="ether-fixture"]').waitFor({state:"attached"});
   assert.equal(await page.locator('[name="router_live_start_7"]').isDisabled(),true);
   await page.locator('[name="router_live_interface_7"]').selectOption("ether-fixture");await page.locator('[name="router_live_start_7"]').click();
   await page.locator('.router-wide-card').first().locator("svg.router-traffic-sparkline").waitFor();
   assert.equal(await page.locator('.router-wide-card').first().getByText("0 bps",{exact:true}).count(),1,"Measured zero is not confused with missing data");
   assert.equal(await page.locator('.router-wide-card').first().locator("svg.router-traffic-sparkline").count(),1);
   await page.locator('[name="router_live_open_8"]').click();await page.locator('[name="router_live_interface_8"] option[value="ether-fixture"]').waitFor({state:"attached"});await page.locator('[name="router_live_interface_8"]').selectOption("ether-fixture");await page.locator('[name="router_live_start_8"]').click();
   await page.getByText("Stopped because another router preview started.",{exact:true}).waitFor();
   const oldCount=requests.filter(url=>url.searchParams.get("router_id")==="7"&&url.searchParams.get("live_traffic")==="sample").length;
   await page.locator('.router-wide-card').nth(1).locator("svg.router-traffic-sparkline").waitFor();assert.equal(requests.filter(url=>url.searchParams.get("router_id")==="7"&&url.searchParams.get("live_traffic")==="sample").length,oldCount);
   await page.evaluate(()=>window.hideTraffic());
   await page.locator(".router-preview-control").first().waitFor({state:"detached"});await page.locator("svg.router-traffic-sparkline").first().waitFor({state:"detached"});
   assert.equal(await page.locator(".router-preview-control").count(),0);assert.equal(await page.locator("svg.router-traffic-sparkline").count(),0);assert.equal(await target.textContent(),hostname,"Graph OFF preserves independently enabled Ping");
   const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);assert.equal(overflow,false,mode+" "+width+" has no page overflow");
   await page.evaluate(()=>window.unmountFixture());await page.locator(".mk-workspace").waitFor({state:"detached"});assert.deepEqual(errors,[]);assert.deepEqual(external,[]);await page.close();
   console.log("PASS live preview browser "+width+" "+mode+": full Ping hostname, explicit interface, true zero/graph, single active router and OFF cleanup.");
  }
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
