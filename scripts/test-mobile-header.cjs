// Run from the patched ERP checkout. Uses the real React routes with synthetic loaders.
// Only the two local preview files are served. No production session, API or D1 access.
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const {chromium} = require("playwright");
const {buildPreview} = require("./client-roster-preview.cjs");
const origin = "https://mobile-ui.invalid";
const header = ".j-topbar > .j-header-shortcuts";
const pending = '[data-dash-card="status"]:has([data-dash-card="pending-clients"])';
const shortcuts = [["routers","/modules/mikrotik"],["newClient","/customers/new"],
  ["receive","/billing/collections"],["support","/support"]];
const count = "a[data-status=pending] b";
const failures = [];
let passed = 0;

async function check(name,fn){
  try { await fn(); console.log("PASS",name); passed++; }
  catch(e){ console.error("FAIL",name,e.message); failures.push(name); }
}
async function checkDots(trigger,theme){
  const dock=await trigger.evaluate(el=>!!el.closest(".j-staff-dock"));
  const dot=trigger.locator(dock?"svg":".j-more-dots");
  await dot.waitFor();
  if(dock){
    assert.equal(await dot.locator("circle").count(),3);
    if(theme==="dark")return;
  }else{
    const result=await dot.evaluate(el=>{
      const mark=getComputedStyle(el,"::before"),box=el.getBoundingClientRect();
      return {size:parseFloat(mark.width),fill:mark.backgroundColor,shadow:mark.boxShadow,
        css:getComputedStyle(el).color,visible:box.width>=16&&box.height>=16,content:mark.content};
    });
    if(theme==="dark"){ assert.equal(result.content,"none"); return; }
    assert.ok(result.visible&&result.size>=4);
    assert.equal(result.fill,result.css);
    assert.match(result.shadow,/-6px 0px.* 6px 0px/);
  }
  // Measure all three painted dots on the actual button, including inherited CSS.
  const image=await trigger.screenshot({scale:"css",animations:"disabled"});
  const ratios=await dot.evaluate(async(el,png)=>{
    const img=new Image(); img.src="data:image/png;base64,"+png; await img.decode();
    const canvas=document.createElement("canvas");canvas.width=img.width;canvas.height=img.height;
    const ctx=canvas.getContext("2d");ctx.drawImage(img,0,0);
    const rect=el.getBoundingClientRect(),parent=el.closest("button,summary").getBoundingClientRect();
    const x=Math.floor(rect.x-parent.x+rect.width/2),y=Math.floor(rect.y-parent.y+rect.height/2);
    function lum(i,j){
      const rgb=Array.from(ctx.getImageData(i,j,1,1).data).slice(0,3).map(v=>v/255)
        .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
      return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]+.05;
    }
    const spacing=el.tagName.toLowerCase()==="svg"?rect.width/3:6;
    return [-spacing,0,spacing].map(dx=>{
      const bg=lum(Math.round(x+dx),y+5),fg=lum(Math.round(x+dx),y);
      return Math.max(bg,fg)/Math.min(bg,fg);
    });
  },image.toString("base64"));
  assert.ok(ratios.every(n=>n>=3),"Contrast ratios "+ratios.join(", "));
  return Math.min(...ratios);
}
async function run(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"erp-mobile-"));
  let browser;
  try{
    await buildPreview(dir,{brandPages:true});
    browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||process.env.BROWSER_BIN||undefined});
    console.log("Chromium",browser.version());
    const page=await browser.newPage({isMobile:true,hasTouch:true,deviceScaleFactor:2,serviceWorkers:"block"});
    const errors=[];
    page.on("pageerror",err=>errors.push(err.message));
    page.setDefaultTimeout(5000);
    await page.route("**/*",route=>{
      const u=new URL(route.request().url());
      if(u.origin!==origin||!["/","/app.js"].includes(u.pathname))return route.abort();
      return route.fulfill({path:path.join(dir,u.pathname==="/"?"index.html":"app.js")});
    });
    async function load(width,query){
      await page.setViewportSize({width,height:820});
      await page.goto(origin+"/?page="+query);
      await page.locator(".j-shell[data-jupiter-brand]").waitFor();
      await page.evaluate(()=>document.fonts.ready);
      assert.equal(await page.locator('[data-header-shortcut="pending"],[data-header-shortcut="monitoring"],.j-header-shortcuts a[href^="/network/online-clients"]').count(),0);
    }
    const card=page.locator(pending),bar=page.locator(header);
    const readActions=()=>bar.locator("a").evaluateAll(list=>list.map(a=>[a.dataset.headerShortcut,a.getAttribute("href")]));
    const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"Page overflow");
    const minimum=[];
    for(const [width,theme,lang] of [[320,"light","en"],[360,"light","bn"],[390,"light","en"],[412,"dark","bn"],[430,"dark","en"],[768,"light","en"],[1440,"light","en"]]){
      await check("dashboard "+[width,theme,lang].join(" "),async()=>{
        await load(width,"dashboard&pending_case=full&theme="+theme+"&language="+lang);
        await bar.locator("[data-header-shortcut=routers]").waitFor();
        assert.deepEqual(await readActions(),shortcuts);
        if(lang==="en")assert.deepEqual(await bar.locator("a>span").allTextContents(),
          ["○ — Router Online","＋ New Client","৳ Quick Receive","Open Ticket"]);
        else assert.match(await bar.innerText(),/নতুন ক্লায়েন্ট/);
        assert.equal(await bar.locator('[data-header-shortcut="support"] b').innerText(),"3");
        const support=bar.getByRole("link",{name:lang==="bn"?"খোলা সাপোর্ট টিকিট 3":"Open tickets 3",exact:true});
        assert.equal(await support.getAttribute("href"),"/support");
        assert.equal(await page.locator('.j-header-shortcuts').count(),1);
        assert.ok(await bar.evaluate(nav=>{
          const rect=nav.parentElement.getBoundingClientRect();
          return [...nav.children].every(a=>{
            const b=a.getBoundingClientRect();
            return b.width>0&&b.height>=30&&b.left>=rect.left-1&&b.right<=rect.right+1&&b.top>=rect.top-1&&b.bottom<=rect.bottom+1&&
              a.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
          });
        }),"All header actions are reachable");
        assert.equal(await page.locator(".j-topbar").evaluate(el=>getComputedStyle(el).backgroundColor),
          await page.locator("#staff-sidebar").evaluate(el=>getComputedStyle(el).backgroundColor));
        assert.equal(await page.locator('[data-dash-card="pending-clients"]').count(),1);
        assert.equal(await card.locator("a[data-status=pending]").getAttribute("href"),"/customers/inactive-pending?billing_status=pending");
        assert.equal(await card.locator(count).textContent(),lang==="bn"?"৪":"4");
        await card.locator("summary").tap();
        await card.locator('a[href="/customers/71/edit?billing_status=active"]').waitFor();
        assert.equal(await card.locator("tbody tr").count(),1);
        await fits();
        if(width<=600){
          const more=page.locator(".j-staff-dock button");
          const ratio=await checkDots(more,theme);if(ratio)minimum.push(ratio);
          await more.tap();
          await page.locator("#staff-sidebar.j-sidebar-open").waitFor();
          const monitoring=page.locator('#staff-sidebar a[href="/network/online-clients"]').first();
          await monitoring.evaluate(el=>{for(let p=el.parentElement;p;p=p.parentElement)if(p.tagName==="DETAILS")p.open=true});
          await monitoring.waitFor();
          await page.keyboard.press("Escape");
          await page.locator("#staff-sidebar.j-sidebar-open").waitFor({state:"detached"});
        }
      });
    }
    for(const view of ["customers","billing","monitoring"])for(const theme of ["light","dark"]){
      await check(view+" menus "+theme,async()=>{
        await load(360,view+"&theme="+theme);
        const top=page.locator(".j-topbar");
        assert.ok((await top.boundingBox()).height<=56);
        if(theme==="light")assert.equal(await top.locator(".j-menu-toggle").evaluate(e=>getComputedStyle(e).color),await top.evaluate(e=>getComputedStyle(e).color));
        for(const parent of [".roster-page-more",".list-row-actions"]){
          const menu=page.locator(parent).first(),trigger=menu.locator(":scope>summary");
          await trigger.evaluate(el=>el.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"}));
          const ratio=await checkDots(trigger,theme);if(ratio)minimum.push(ratio);
          await trigger.tap();
          await menu.locator("[data-anchor-ready=true]").waitFor();
          await page.keyboard.press("Escape");
          assert.equal(await menu.getAttribute("open"),null);
        }
        await fits();
      });
    }
    for(const [lang,names] of [["en",["Open tickets","Unavailable","Unpaid invoices"]],["bn",["খোলা সাপোর্ট টিকিট","পাওয়া যাচ্ছে না","অপরিশোধিত ইনভয়েস"]]]){
      await check("header badge accessible links "+lang,async()=>{
        await load(1440,"customers&theme=light&language="+lang);
        const top=page.locator(".j-topbar"),support=top.getByRole("link",{name:names[0]+" 3",exact:true});
        const unpaid=top.getByRole("link",{name:names[2],exact:true});
        assert.equal(await support.getAttribute("href"),"/support");
        assert.equal(await unpaid.getAttribute("href"),"/billing/list?payment_status=due");
        assert.equal(await unpaid.locator("small").innerText(),"2");
        await load(360,"customers&theme=light&language="+lang+"&header_badges=unknown");
        const unavailable=top.getByRole("link",{name:names[0]+" "+names[1],exact:true});
        assert.equal(await unavailable.getAttribute("href"),"/support");
        assert.equal(await unavailable.locator("b").innerText(),"—");
        assert.equal(await top.locator('a[href="/billing/list?payment_status=due"]').locator("small").innerText(),"—");
        await load(360,"customers&theme=light&language="+lang+"&header_badges=denied");
        assert.equal(await top.locator('a[href="/support"],a[href="/billing/list?payment_status=due"]').count(),0);
      });
    }
    await check("saved order excludes monitoring",async()=>{
      await load(360,"dashboard&theme=light&header_shortcuts=saved");
      await bar.locator("[data-header-shortcut=receive]").waitFor();
      assert.deepEqual(await readActions(),[shortcuts[3],shortcuts[2]]);
    });
    await check("custom light palette",async()=>{
      await load(390,"dashboard&theme=light&published=custom");
      await bar.locator("[data-header-shortcut=routers]").waitFor();
      const colors=await page.locator(".j-topbar").evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el.querySelector(".j-menu-toggle")).color]);
      assert.deepEqual(colors,["rgb(226, 238, 229)","rgb(22, 57, 37)"]);
      await fits();
    });
    for(const variant of ["zero","unknown","view","count","hidden","disabled","billing"]){
      await check("scope "+variant,async()=>{
        await load(390,"dashboard&theme=light&"+(variant==="billing"?"dashboard_role=billing":"pending_case="+variant));
        if(variant==="count"){
          await card.waitFor();
          assert.equal(await bar.count(),0);
        }else await bar.locator("[data-header-shortcut=receive]").waitFor();
        if(["billing","hidden"].includes(variant))assert.deepEqual(await readActions(),[shortcuts[2]]);
        if(["billing","hidden","disabled"].includes(variant)){
          assert.equal(await card.count(),0);
          assert.equal(await page.getByText("Fixture Client").count(),0);return;
        }
        assert.equal(await card.locator(count).textContent(),variant==="zero"?"0":variant==="unknown"?"—":"4");
        if(variant==="count"){assert.equal(await card.locator("details,tbody").count(),0);return;}
        await card.locator("summary").tap();
        if(variant==="view"){
          assert.equal(await card.locator('a[href="/customers/71"]').count(),1);
          assert.equal(await card.locator('a[href*="/edit"]').count(),0);
        }else assert.match(await card.innerText(),variant==="zero"?/No pending clients found/:/unavailable/i);
      });
    }
    if(minimum.length)console.log("Lowest measured dot contrast",Math.min(...minimum).toFixed(2));
    assert.deepEqual(errors,[]);
    console.log(passed+" passed, "+failures.length+" failed");
    if(failures.length)process.exitCode=1;
  }finally{await browser?.close();fs.rmSync(dir,{recursive:true,force:true});}
}
run().catch(e=>{console.error(e);process.exitCode=1});
