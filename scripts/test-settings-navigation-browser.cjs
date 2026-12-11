const assert = require("node:assert/strict");
const fs = require("node:fs");
const { buildSync } = require("esbuild");
const { chromium } = require("playwright");

async function run() {
  const bundle = buildSync({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React from "react";
      import {createRoot} from "react-dom/client";
      import {MemoryRouter,useLocation} from "react-router";
      import {PublishedMenu} from "./app/components/PublishedUi";
      import {NetworkWorkspaceNav} from "./app/components/NetworkManagementNav";
      import {UnifiedSearchBar} from "./app/components/UnifiedSearchBar";
      import {CollectorSetupGuide} from "./app/components/CollectorSetupGuide";
      import {UiLanguageContext} from "./app/lib/ui-language-context";
      import {defaultMenu} from "./app/lib/ui-catalog";
      function Shell(){
        const {pathname}=useLocation();
        if(window.fixture.guide)return <UiLanguageContext.Provider value="en"><main data-section-key="ubuntu-collector"><h1>Collector &amp; Nodes</h1><CollectorSetupGuide pops={[]} enroll={async()=>{throw Error("unexpected enrollment")}}/></main></UiLanguageContext.Provider>;
        return <div className="j-shell" data-theme={window.fixture.mode}>
          <nav className="j-nav"><PublishedMenu items={defaultMenu()} lang={window.fixture.lang}/></nav>
          <header><UnifiedSearchBar aria-label="Global lookup"/></header>
          <main><output>{pathname}</output><NetworkWorkspaceNav items={defaultMenu()} allowed={()=>true} role="super_admin" permissions={["*"]} lang={window.fixture.lang}/><UnifiedSearchBar aria-label="Page lookup"/></main>
        </div>;
      }
      createRoot(document.getElementById("app")).render(<MemoryRouter initialEntries={["/modules/reports"]}><Shell/></MemoryRouter>);
    `},
    bundle: true, write: false, platform: "browser", jsx: "automatic", loader:{".css":"empty"}, define: {"process.env.NODE_ENV": '"production"'}
  }).outputFiles[0].text;
  const css = ["theme-tokens","settings-workspace","unified-search"].map(name => fs.readFileSync("app/styles/"+name+".css","utf8")).join("\n")+"\n"+fs.readFileSync("app/components/network-management-nav.css","utf8");
  const browser = await chromium.launch({headless:true});
  try {
    for (const [width,lang,mode] of [[390,"bn","dark"],[900,"en","light"],[1920,"en","dark"]]) {
      const page=await browser.newPage({viewport:{width,height:900}});
      await page.route("**/*", route => route.fulfill({contentType:"text/html",body:'<div id="app"></div>'}));
      await page.goto("http://fixture.test");
      await page.evaluate(state=>{window.fixture=state;}, {lang,mode});
      await page.addStyleTag({content:css});
      await page.addScriptTag({content:bundle});
      const settings=page.locator('details').filter({has:page.locator('a[href="/staff-permissions"]')}).first();
      const summary=settings.locator(":scope > summary");
      await summary.waitFor();
      assert.equal(await settings.getAttribute("open"),null);
      await summary.click();
      assert.equal(await page.locator("output").textContent(),"/modules/reports");
      const roles=settings.locator('a[href="/staff-permissions"]');
      await roles.click();
      await page.waitForFunction(()=>document.querySelector("output")?.textContent==="/staff-permissions");
      assert.notEqual(await settings.getAttribute("open"),null);
      await summary.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(()=>!document.querySelector('a[href="/staff-permissions"]').closest("details").open);
      await page.keyboard.press("Enter");
      assert.equal(await roles.isVisible(),true);
      const styles=await page.locator("input[type=search]").evaluateAll(inputs=>inputs.map(el=>{
        const s=getComputedStyle(el);return [s.height,s.width,s.fontSize,s.color,s.backgroundColor];
      }));
      assert.equal(styles.length,2);
      assert.deepEqual(styles[0],styles[1]);
      assert.equal(styles[0][0],"40px");
      const network=page.locator('details:has(> summary[data-menu-key="nav0.4"])');
      await network.locator(':scope > summary').click();
      const networkLinks=network.locator(':scope > .j-subnav > a[data-network-section]');
      assert.deepEqual(await networkLinks.evaluateAll(nodes=>nodes.map(n=>[n.getAttribute("href"),n.lastChild.textContent])),
        lang==="bn"?[
          ["/network/traffic-graphs","গ্রাফ"],["/network/packet-loss","পিং"],
          ["/network/olt-dashboard","মনিটরিং"],["/network/ftth-gis","FTTH GIS ম্যাপ"],
          ["/network/devices","সব ডিভাইস"]
        ]:[
          ["/network/traffic-graphs","Graphs"],["/network/packet-loss","Ping"],
          ["/network/olt-dashboard","Monitoring"],["/network/ftth-gis","FTTH GIS Map"],
          ["/network/devices","All Devices"]
        ]);
      assert.equal(await network.locator('a').count(),5);
      assert.equal(await network.locator(':scope > .j-subnav > details').count(),0);
      const engineLinks='a[href="/network/collector/ubuntu"],a[href="/network/collector"]';
      assert.equal(await network.locator(engineLinks).count(),0);
      assert.deepEqual(await settings.locator(engineLinks).evaluateAll(nodes=>nodes.map(n=>[n.getAttribute("href"),n.lastChild.textContent])),
        lang==="bn"?[["/network/collector/ubuntu","কালেক্টর"],["/network/collector","ভেন্ডর MIB"]]
          :[["/network/collector/ubuntu","Collector"],["/network/collector","Vendor MIB"]]);
      const devices=network.locator('a[href="/network/devices"]');
      await devices.click();
      await page.waitForFunction(()=>document.querySelector("output")?.textContent==="/network/devices");
      assert.equal(await devices.getAttribute("aria-current"),"page");
      const deviceWorkspace=page.locator('[data-network-workspace="nav0.4.devices"]');
      const discovery=deviceWorkspace.locator('a[href="/network/olt-router-discovery"]');
      await discovery.click();
      await page.waitForFunction(()=>document.querySelector("output")?.textContent==="/network/olt-router-discovery");
      assert.equal(await discovery.getAttribute("aria-current"),"page");
      assert.equal(await deviceWorkspace.locator('a[aria-current="page"]').count(),1);
      assert.equal(await devices.getAttribute("aria-current"),"page");
      assert.equal(await network.locator('a[href="/modules/mikrotik/telemetry/live"],a[href="/modules/mikrotik/telemetry/setup"],a[href="/network/olt-router-discovery"]').count(),0);
      const ping=network.locator('a[href="/network/packet-loss"]');
      await ping.click();
      await page.waitForFunction(()=>document.querySelector("output")?.textContent==="/network/packet-loss");
      assert.equal(await ping.getAttribute("aria-current"),"page");
      assert.equal(await network.locator('a[aria-current="page"]').count(),1);
      assert.equal(await page.locator('[data-network-workspace="nav0.4.ping"] a[href="/network/packet-loss"]').getAttribute("aria-current"),"page");
      const clients=page.locator('details:has(> summary[data-menu-key="nav0.1"])');
      await clients.locator(':scope > summary').click();
      const monitor=clients.locator('a[href="/network/online-clients"]');
      assert.equal(await monitor.evaluate(node=>node.lastChild.textContent),lang==="bn"?"গ্রাহক মনিটরিং তালিকা":"Client Monitoring List");
      await monitor.click();
      await page.waitForFunction(()=>document.querySelector("output")?.textContent==="/network/online-clients");
      assert.equal(await monitor.getAttribute("aria-current"),"page");
      assert.equal(await page.locator(".j-nav a[aria-current=page]").count(),1);
      assert.equal(await page.locator('[data-network-workspace="nav0.4.graphs"] a[href="/network/online-clients"]').getAttribute("aria-current"),"page");
      const links=await page.locator(".j-nav a").evaluateAll(nodes=>nodes.map(n=>n.getAttribute("href")));
      assert.equal(links.length,new Set(links).size);
      await page.close();
      console.log("PASS Settings, keyboard, search appearance and unique network navigation",width,lang,mode);
    }
    const guide=await browser.newPage({viewport:{width:1040,height:760}});
    await guide.route("**/*",route=>route.request().url().endsWith("/api/nms")?route.fulfill({json:{success:true,ticket:"a".repeat(64),sha:"b".repeat(64),tenant:"fixture-isp",expires:Date.now()+600000}}):route.fulfill({contentType:"text/html",body:'<div id="app"></div>'}));
    await guide.goto("https://fixture.invalid");await guide.evaluate(()=>{window.fixture={guide:true};localStorage.setItem("jupiter-ui-language","en")});
    await guide.addStyleTag({content:css});await guide.addScriptTag({content:bundle});await guide.locator("summary").click();
    await guide.locator('[name="network"]').fill("10.3.0.0/24");await guide.locator('[type="checkbox"]').check();
    const publicKey=await guide.evaluate(async()=>{const pair=await crypto.subtle.generateKey("X25519",true,["deriveBits"]);return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("raw",pair.publicKey))))});
    for(const [key,value] of Object.entries({interface:"wg-isp",routerKey:publicKey,endpoint:"gateway.example",port:"18321",address:"10.2.0.7"}))await guide.locator('[name="'+key+'"]').fill(value);
    if(process.env.DEVICE_PREVIEW_DIR){fs.mkdirSync(process.env.DEVICE_PREVIEW_DIR,{recursive:true});await guide.screenshot({path:require("node:path").join(process.env.DEVICE_PREVIEW_DIR,"collector-setup.png")})}
    await guide.locator('[data-menu-key="generate-collector-setup"]').click();
    const outputs=guide.locator("textarea");await outputs.last().waitFor();assert.equal(await outputs.count(),2);
    assert.match(await outputs.first().inputValue(),/interface="wg-isp".*allowed-address="10.2.0.7\/32"/);
    const cloud=await outputs.last().inputValue();assert.ok(cloud.startsWith("#cloud-config"));assert.ok(cloud.includes("gateway.example:18321")&&cloud.includes("https://fixture.invalid/api/nms/agent-config?collector=bootstrap"));
    const files=JSON.parse(cloud.split("\n").find(l=>l.startsWith("write_files: ")).slice(13));
    assert.ok(files.every(f=>f.permissions==="0600"));assert.ok(files.find(f=>f.path.endsWith("erp-collector.conf")).content.includes("AllowedIPs = 10.3.0.0/24"));
    await guide.getByRole("button",{name:"Hide configuration"}).click();assert.equal(await outputs.count(),0);await guide.close();
    console.log("PASS browser-generated tenant cloud-init, matching WireGuard peer, private file permissions and dismissal.");
  } finally {await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
