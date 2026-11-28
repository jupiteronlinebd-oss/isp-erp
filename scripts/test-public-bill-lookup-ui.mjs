import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "esbuild";

const route=resolve("app/routes/public-bill-lookup.tsx");
const require=createRequire(import.meta.url);
const browserFixture={
  tenantSlug:"tenant-a",companyName:"Synthetic ISP",logoPath:null,supportPhone:null,language:"en",
};
const bundle=await build({
  stdin:{contents:`
    import React from "react";
    import {createRoot} from "react-dom/client";
    import View from ${JSON.stringify(route)};
    createRoot(document.getElementById("fixture")).render(<View/>);
  `,loader:"tsx",resolveDir:process.cwd()},
  bundle:true, write:false, outdir:"fixture-dist", jsx:"automatic",
  plugins:[{name:"fixture-stub",setup(plugin){
    plugin.onResolve({filter:/^(react-router|.*public-bill-lookup\.server|.*language-preference)$/},arg=>({path:arg.path,namespace:"fixture"}));
    plugin.onLoad({filter:/.*/,namespace:"fixture"},({path})=>({
      contents:path==="react-router"?
        `export const data = value => value; export const useLoaderData = () => ({...window.fixture,auto:location.search==="?auto=1"});`:
        `export const resolvePublicBillTenant = () => null; export const requestLanguage = () => "en";`,
    }));
    plugin.onResolve({filter:/^react(?:-dom)?(?:\/.*)?$/},({path})=>({path:require.resolve(path)}));
  }}],
});
// Exercise the actual loader with a synthetic tenant resolver for host/slug outcomes.
const serverBundle=await build({
  stdin:{contents:`export {loader,headers} from ${JSON.stringify(route)};`,resolveDir:process.cwd()},
  platform:"node",format:"esm",bundle:true,write:false,jsx:"automatic",loader:{".css":"empty"},
  plugins:[{name:"loader-fixture",setup(plugin){
    plugin.onResolve({filter:/^(react-router|.*public-bill-lookup\.server|.*language-preference)$/},arg=>({path:arg.path,namespace:"fixture"}));
    plugin.onLoad({filter:/.*/,namespace:"fixture"},({path})=>({contents:
      path==="react-router"?`export const data=(body,init)=>({body,init}); export const useLoaderData=()=>null;`:
      path.endsWith("language-preference")?`export const requestLanguage=()=> "bn";`:
      `export const resolvePublicBillTenant = (env,request,slug) => slug===env.allowSlug &&
        new URL(request.url).origin===env.allowOrigin ? env.tenant : null;`
    }));
    plugin.onResolve({filter:/^react(?:-dom)?(?:\/.*)?$/},({path})=>({path:require.resolve(path)}));
  }}],
});
const productionLoader = await import("data:text/javascript;base64,"+Buffer.from(serverBundle.outputFiles[0].text).toString("base64"));
const apiOrigin="https://fixture.invalid";
const loaderEnv={allowSlug:"tenant-a",allowOrigin:apiOrigin,tenant:{
  slug:"tenant-a",companyName:"Synthetic ISP",logoPath:"/ui-assets/synthetic",
  supportPhone:"+880 1712-345678",tenantId:41,origin:apiOrigin,
}};
const runLoader=(url,tenantSlug,env=loaderEnv)=>productionLoader.loader({
  params:{tenantSlug}, context:{cloudflare:{env}},request:new Request(url),
});
const loaded=await runLoader(apiOrigin+"/pay/tenant-a?auto=1","tenant-a");
assert.deepEqual(loaded.body,{
  tenantSlug:"tenant-a",companyName:"Synthetic ISP",logoPath:"/ui-assets/synthetic",
  supportPhone:"+8801712345678",language:"bn",auto:true,
});
const responseHeaders=new Headers(loaded.init.headers);
assert.equal(responseHeaders.get("Cache-Control"),"private, no-store");
assert.equal(new Headers(productionLoader.headers()).get("Referrer-Policy"),"no-referrer");
for(const [url,slug] of [[apiOrigin+"/pay/tenant-b","tenant-b"],["https://wrong.invalid/pay/tenant-a","tenant-a"]]){
  await assert.rejects(runLoader(url,slug),error=>error instanceof Response && error.status===404 &&
    error.headers.get("Cache-Control")==="private, no-store");
}
const unsafeBrand=await runLoader(apiOrigin+"/pay/tenant-a","tenant-a",{
  ...loaderEnv,tenant:{...loaderEnv.tenant,logoPath:"//wrong.invalid/logo",supportPhone:"redirect;123"},
});
assert.equal(unsafeBrand.body.logoPath,null);
assert.equal(unsafeBrand.body.supportPhone,null);

const css=bundle.outputFiles.find(f=>f.path.endsWith(".css")).text;
const js=bundle.outputFiles.find(f=>f.path.endsWith(".js")).text;
const posted=[];
let responseMode="anonymous";
const bill={
  customerName:"Synthetic Customer <img src=x onerror=alert(1)>",
  customerCode:"CODE-A",username:"user-a",maskedMobile:"017****678",packageName:"Fictional Fiber",speed:"50 Mbps",
  connectionStatus:"Expired",expiryDate:"2026-10-31",monthlyBill:500,previousDue:200,discount:25,totalPayable:675,
  lastPaymentDate:"2026-09-28",paymentHistory:{count:3,totalPaid:1500},
};
const server=createServer(async (request,response)=>{
  if(request.url==="/fixture.js"){response.setHeader("Content-Type","application/javascript");return response.end(js);}
  if(request.url==="/fixture.css"){response.setHeader("Content-Type","text/css");return response.end(css);}
  if(request.url==="/api/v1/public/tenant-a/lookup-bill"){
    let body="";
    for await (const chunk of request) body+=chunk;
    posted.push({method:request.method,body:JSON.parse(body)});
    response.setHeader("Content-Type","application/json");
    if(responseMode==="limited"){response.statusCode=429;return response.end("{}");}
    if(responseMode==="error"){response.statusCode=503;return response.end("{}");}
    if(responseMode==="anonymous")return response.end(JSON.stringify({status:"verification_required"}));
    if(responseMode==="unsafe")return response.end(JSON.stringify({status:"verified",bill:{...bill,maskedMobile:"01712345678"},payPath:"/\\example.invalid/pay"}));
    return response.end(JSON.stringify({status:"verified",bill,payPath:"/checkout/fixture"}));
  }
  response.setHeader("Content-Type","text/html;charset=utf-8");
  response.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div class="erp-public" id="fixture"></div><script>window.fixture=${JSON.stringify(browserFixture)};</script><script src="/fixture.js"></script></body></html>`);
});
server.listen(0,"127.0.0.1"); await once(server,"listening");
const base="http://127.0.0.1:"+server.address().port;
let browser;
try {
  const executablePath=process.env.BILL_TEST_BROWSER || undefined;
  browser=await chromium.launch({executablePath,headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
  for(const viewport of [{width:320,height:700},{width:395,height:850},{width:1440,height:900}]){
    const page=await browser.newPage({viewport});
    responseMode="anonymous";
    await page.goto(base+"/pay/tenant-a?auto=1");
    await page.getByText("Verify your customer account", {exact:false}).waitFor();
    assert.deepEqual(posted.at(-1),{method:"POST",body:{kind:"mine"}});
    assert.equal(await page.getByText("Bill details",{exact:true}).count(),0);
    assert.equal(await page.getByRole("link",{name:"Sign in",exact:true}).getAttribute("href"),"/login");
    for(const [kind,identifier] of [["code","CODE-A"],["username","user-a"],["mobile","01712345678"]]){
      await page.getByLabel("Search by").selectOption(kind);
      await page.getByLabel("Enter identifier").fill(identifier);
      await page.getByRole("button",{name:"Look up"}).click();
      await page.getByText("Verify your customer account",{exact:false}).waitFor();
      assert.deepEqual(posted.at(-1),{method:"POST",body:{kind,identifier}});
      assert.ok(!page.url().includes(identifier));
    }
    responseMode="verified";
    await page.getByRole("button",{name:"Look up"}).click();
    await page.getByRole("heading",{name:"Bill details"}).waitFor();
    assert.ok((await page.locator("main").innerText()).includes("017****678"));
    assert.ok((await page.locator("main").innerText()).includes("Your Internet Bill is Due"));
    assert.ok((await page.locator("main").innerText()).includes("3 payments"));
    assert.equal(await page.getByRole("link",{name:"Continue to payment"}).getAttribute("href"),"/checkout/fixture");
    assert.equal(await page.locator("main img").count(),0,"customer names stay plain text");
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"layout fits viewport");
    await page.locator("#fixture").evaluate(node=>node.setAttribute("data-theme","dark"));
    const darkInk=await page.locator("main").evaluate(node=>getComputedStyle(node).color);
    assert.equal(darkInk,"rgb(237, 246, 255)");
    responseMode="anonymous";
    await page.evaluate(()=>dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
    await page.getByText("Verify your customer account", {exact:false}).waitFor();
    assert.equal(await page.getByRole("heading",{name:"Bill details"}).count(),0);
    await page.getByLabel("Enter identifier").fill("01712345678");
    responseMode="unsafe";
    await page.getByRole("button",{name:"Look up"}).click();
    await page.getByText("Online payment is not currently available",{exact:false}).waitFor();
    assert.ok(!((await page.locator("main").innerText()).includes("01712345678")),"unmasked number is not rendered as a detail");
    assert.equal(await page.getByRole("link",{name:"Continue to payment"}).count(),0);
    responseMode="limited";
    await page.getByRole("button",{name:"Look up"}).click();
    await page.getByText("Too many attempts",{exact:false}).waitFor();
    assert.equal(await page.getByRole("heading",{name:"Bill details"}).count(),0);
    responseMode="error";
    await page.getByRole("button",{name:"Look up"}).click();
    await page.getByText("Bill lookup is temporarily unavailable",{exact:false}).waitFor();
    await page.close();
  }
  console.log("Public bill lookup UI: synthetic browser checks passed at 320, 395, and 1440 px.");
} finally {
  await browser?.close(); server.close();
}
