// Exercise real settings, language catalogs and switch previews without router or billing requests.
const {chromium}=require("playwright");
const {build}=require("esbuild");
const assert=require("node:assert/strict");

async function main(){
  const output=await build({
    bundle:true,write:false,outdir:"switch-preview",jsx:"automatic",loader:{".woff2":"empty",".woff":"empty"},
    stdin:{loader:"tsx",resolveDir:process.cwd(),contents:`
      import {useState} from "react";
      import {createRoot} from "react-dom/client";
      import {ConnectionButtonFields} from "./app/components/AppearanceStudioPanel";
      import {DEFAULT_CONNECTION_BUTTON_DESIGN} from "./app/lib/erp-appearance";
      import {translateText} from "./app/locales";
      import "./app/styles/jupiter-brand.css";
      import "./app/styles/reference-workspaces.css";
      function Settings(){
        const [value,set]=useState(DEFAULT_CONNECTION_BUTTON_DESIGN);
        const language=document.documentElement.lang;
        return <section className="list-switch-editor"><ConnectionButtonFields value={value} onChange={set} bn={language==="bn"} t={k=>translateText(k,language)}/></section>
      }
      createRoot(document.querySelector("main")).render(<Settings/>);
    `},
  });
  const asset=ext=>output.outputFiles.find(f=>f.path.endsWith(ext)).text;
  const browser=await chromium.launch({executablePath:process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  try{
    for(const width of [360,1440])for(const theme of ["light","dark"]){
      const page=await browser.newPage({viewport:{width,height:960}});
      const lang=width===360?"bn":"en";
      await page.route("**/*",r=>r.abort());
      await page.setContent(`<html lang="${lang}"><body class="j-shell appearance-shell" data-theme="${theme}" data-jupiter-brand="default"><main class="j-content"></main></body></html>`);
      await page.addStyleTag({content:asset(".css")});
      await page.addScriptTag({content:asset(".js")});
      const field=name=>page.locator('[data-connection-field="'+name+'"]');
      const toggle=field("showText");
      assert.equal(await field("style").inputValue(),"glossy");
      assert.equal(await toggle.isChecked(),true);
      assert.equal(await toggle.evaluate(el=>el.parentNode.textContent.trim()),lang==="bn"?"ON/OFF লেখা দেখান":"Show ON/OFF Text");
      for(const size of ["compact","standard","large"]){
        await field("size").selectOption(size);
        for(const finish of ["glossy","slim","glass","flat","rounded","tactile","square"]){
          await field("style").selectOption(finish);
          for(const enabled of [false,true]){
            await toggle.setChecked(enabled);
            await page.locator(".connection-design-preview").evaluate(el=>Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished)));
            const info=await page.locator(".connection-pill").evaluateAll(els=>els.map(el=>{
              const label=el.querySelector(".connection-pill-label"),knob=el.querySelector(".connection-pill-knob");
              const k=knob.getBoundingClientRect(),l=label.getBoundingClientRect(),r=el.getBoundingClientRect();
              const range=document.createRange();range.selectNodeContents(label);
              const text=range.getBoundingClientRect();
              return [label.textContent,text.width>0,text.width<=l.width+1&&text.height<=l.height,
                k.top>=r.top+1&&k.bottom<=r.bottom-1,el.dataset.desiredState==="on"?k.left>l.right:k.right<l.left];
            }));
            assert.deepEqual(info,[["ON",enabled,true,true,true],["OFF",enabled,true,true,true]],JSON.stringify({width,theme,size,finish,enabled,info}));
          }
        }
      }
      await page.close();
    }
    console.log("PASS switch settings and single-line labels across four new and three legacy styles, every preset size, two languages, both themes");
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
