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
      import {UnifiedSearchBar} from "./app/components/UnifiedSearchBar";
      import {defaultMenu} from "./app/lib/ui-catalog";
      function Shell(){
        const {pathname}=useLocation();
        return <div className="j-shell" data-theme={window.fixture.mode}>
          <nav className="j-nav"><PublishedMenu items={defaultMenu()} lang={window.fixture.lang}/></nav>
          <header><UnifiedSearchBar aria-label="Global lookup"/></header>
          <main><output>{pathname}</output><UnifiedSearchBar aria-label="Page lookup"/></main>
        </div>;
      }
      createRoot(document.getElementById("app")).render(<MemoryRouter initialEntries={["/modules/reports"]}><Shell/></MemoryRouter>);
    `},
    bundle: true, write: false, platform: "browser", jsx: "automatic", define: {"process.env.NODE_ENV": '"production"'}
  }).outputFiles[0].text;
  const css = ["theme-tokens","settings-workspace","unified-search"].map(name => fs.readFileSync("app/styles/"+name+".css","utf8")).join("\n");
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
      const groups=network.locator(':scope > .j-subnav > details > summary');
      assert.deepEqual(await groups.evaluateAll(nodes=>nodes.map(n=>n.lastChild.textContent)),
        lang==="bn"?["ডিভাইস","ডিসকভারি ও ম্যাপ","মনিটরিং","সেটিংস"]:["Devices","Discovery & Maps","Monitoring","Settings"]);
      assert.equal(await network.locator('a').count(),17);
      await network.locator('summary[data-menu-key="nav0.4.discovery"]').click();
      const discovery=network.locator('a[href="/network/olt-router-discovery"]');
      await discovery.click();
      await page.waitForFunction(()=>document.querySelector("output")?.textContent==="/network/olt-router-discovery");
      assert.equal(await discovery.getAttribute("aria-current"),"page");
      await network.locator('summary[data-menu-key="nav0.4.monitoring"]').click();
      assert.equal(await network.locator('a[href="/modules/mikrotik/telemetry/live"],a[href="/network/devices"]').count(),0);
      const ping=page.locator('a[href="/network/packet-loss"]');
      await ping.click();
      await page.waitForFunction(()=>document.querySelector("output")?.textContent==="/network/packet-loss");
      assert.equal(await ping.getAttribute("aria-current"),"page");
      const links=await page.locator(".j-nav a").evaluateAll(nodes=>nodes.map(n=>n.getAttribute("href")));
      assert.equal(links.length,new Set(links).size);
      await page.close();
      console.log("PASS Settings, keyboard, search appearance and unique network navigation",width,lang,mode);
    }
  } finally {await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
