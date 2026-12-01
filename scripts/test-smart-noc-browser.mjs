// Actual support pages, shared theme/menu and real React Router with synthetic
// loader/action boundaries. No application build, device or external API access.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import esbuild from 'esbuild';
const require=createRequire(import.meta.url);
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const output=path.join(repo,'artifacts/smart-noc');
const safeServerExports={
  'app/lib/support-assistant.server.ts':['supportControlDefaults','supportControlFlags','supportControlLimits','supportSafetyControlKeys','validateSupportControls','supportChannelEnabled'],
  'app/lib/smart-noc.server.ts':['nocOperationCapabilities'],
  'app/lib/auth.server.ts':['hasPermission']
};
function initialSupportConfig(){
  const file=path.join(repo,'app/lib/support-assistant.server.ts'),module={exports:{}};
  const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const boundary=new Proxy({},{get:()=>()=>{throw Error('Unexpected fixture dependency invocation');}});
  vm.runInNewContext(code,{module,exports:module.exports,Response,console,require:()=>boundary},{filename:file});
  const db={prepare:()=>({bind:()=>({first:async()=>null})})};
  return module.exports.assistantConfig(db,'synthetic-preview');
}
async function buildPreview(){
  fs.mkdirSync(output,{recursive:true});
  const modules=new Map();
  function resolve(specifier,parent){
    const base=path.resolve(path.dirname(parent),specifier);
    const file=['','.tsx','.ts','.json','/index.ts','/index.tsx'].map(s=>base+s).find(p=>fs.existsSync(p)&&fs.statSync(p).isFile());
    if(!file)throw Error('Missing preview import '+specifier+' from '+parent);
    return file;
  }
  function gather(file){
    const id=path.relative(repo,file).split(path.sep).join('/');
    if(modules.has(id))return id;
    if(/\.server\.[jt]sx?$/.test(file)&&!safeServerExports[id]){modules.set(id,'module.exports=serverBoundary;');return id;}
    if(file.endsWith('.json')){modules.set(id,'module.exports='+fs.readFileSync(file,'utf8')+';');return id;}
    if(file.endsWith('.css')){modules.set(id,'module.exports={};');return id;}
    modules.set(id,'');
    const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true},reportDiagnostics:true});
    if(compiled.diagnostics?.length)throw Error(ts.formatDiagnosticsWithColorAndContext(compiled.diagnostics,{getCanonicalFileName:x=>x,getCurrentDirectory:()=>repo,getNewLine:()=> '\n'}));
    let code=compiled.outputText.replace(/require\("([^"\n]+)"\)/g,(_match,specifier)=>`__r(${JSON.stringify(specifier.startsWith('.')?gather(resolve(specifier,file)):specifier)})`);
    if(safeServerExports[id])code+=`\nfor(const key of Object.keys(module.exports))if(!${JSON.stringify(safeServerExports[id])}.includes(key)&&typeof module.exports[key]==='function')module.exports[key]=()=>{throw Error('Server boundary invoked: '+${JSON.stringify(id)}+'.'+key)};`;
    modules.set(id,code);return id;
  }
  const ids=Object.fromEntries(Object.entries({noc:'app/routes/support.noc.tsx',controls:'app/routes/settings.network-connectors.tsx',shell:'app/components/ThemeAppearanceProvider.tsx',appearance:'app/lib/erp-appearance.ts',menu:'app/components/PublishedUi.tsx',catalog:'app/lib/ui-catalog.ts',language:'app/lib/ui-language-context.ts',support:'app/lib/support-assistant.server.ts',operations:'app/lib/smart-noc.server.ts'}).map(([key,file])=>[key,gather(path.join(repo,file))]));
  const root=fs.readFileSync(path.join(repo,'app/root.tsx'),'utf8');
  const importedCss=[...root.matchAll(/import "(\.\/styles\/[^"\n]+\.css)"/g)].map(m=>fs.readFileSync(path.resolve(repo,'app',m[1]),'utf8'));
  const layoutCss=root.match(/<style>\{`([\s\S]*?)`\}<\/style>/)?.[1];
  assert.ok(layoutCss&&!layoutCss.includes('${'),'The actual root layout must expose its static shared CSS');
  const css=[...importedCss,Function('return `'+layoutCss+'`;')()].join('\n').replace(/@import\s+url\([^;]+;/g,'').replace(/url\((\/fonts\/[^)]+)\)/g,(_match,url)=>{
    const file=path.join(repo,'public',url);
    assert.ok(fs.existsSync(file),'Restore the repository font asset before visual verification: '+url);
    return 'url(data:font/woff2;base64,'+fs.readFileSync(file).toString('base64')+')';
  });
  const fixtureCss='.fixture-toolbar{display:flex;gap:6px;margin-left:auto}.fixture-toolbar button{background:transparent;border:1px solid currentColor;border-radius:6px;color:inherit;padding:5px 8px;cursor:pointer}.fixture-banner{margin:0 0 16px;padding:9px 12px;border:1px dashed var(--erp-border,var(--line));border-radius:8px;font-size:12px;color:var(--erp-muted,var(--muted));overflow-wrap:anywhere}.fixture-toolbar{flex-shrink:0}';
  const entry=`import * as React from 'react';import * as ReactDOMClient from 'react-dom/client';import * as jsxRuntime from 'react/jsx-runtime';import * as Router from 'react-router';
const serverBoundary=new Proxy({},{get:(_t,key)=>key==='__esModule'?false:()=>{throw Error('Server boundary invoked in synthetic preview: '+String(key))}});
const modules={${[...modules].map(([id,code])=>JSON.stringify(id)+':(module,exports)=>{'+code+'}').join(',\n')}};
const cache={};function __r(id){if(id==='react')return React;if(id==='react/jsx-runtime')return jsxRuntime;if(id==='react-router')return Router;if(cache[id])return cache[id].exports;const module=cache[id]={exports:{}};if(!modules[id])throw Error('Unmapped preview import '+id);modules[id](module,module.exports);return module.exports;}
const ids=${JSON.stringify(ids)},initialConfig=${JSON.stringify(await initialSupportConfig())};
${fs.readFileSync(path.join(repo,'scripts/fixtures/smart-noc-preview.js'),'utf8')}`;
  const bundle=await esbuild.build({stdin:{contents:entry,resolveDir:repo,loader:'jsx'},bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',define:{'process.env.NODE_ENV':'"development"'},logLevel:'error'});
  const js=bundle.outputFiles[0].text;
  fs.writeFileSync(path.join(output,'app.js'),js);
  fs.writeFileSync(path.join(output,'preview.css'),css+'\n'+fixtureCss);
  const fontLicenses=["plus-jakarta-sans.OFL.txt","noto-sans-bengali.OFL.txt"].map(name=>({name,license:fs.readFileSync(path.join(repo,"public/fonts/appearance",name),"utf8")}));
  const head='<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Smart NOC — actual UI, synthetic data</title>'+'<script type="application/json" id="embedded-font-licenses">'+JSON.stringify(fontLicenses).replace(/</g,'\\u003c')+'</script>';
  fs.writeFileSync(path.join(output,'index.html'),'<!doctype html><html><head>'+head+'<link rel="stylesheet" href="/preview.css"></head><body><div id="app"></div><script src="/app.js"></script></body></html>');
  fs.writeFileSync(path.join(output,'smart-noc-preview.html'),'<!doctype html><html><head>'+head+'<style>'+css+fixtureCss+'</style></head><body><div id="app"></div><script>'+js.replace(/<\/script/gi,'<\\/script')+'</script></body></html>');
  return {modules:modules.size,defaults:await initialSupportConfig()};
}
function playwright(){
  try{return require('playwright');}catch(error){
    if(!process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES)throw error;
    return require(path.join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES,'playwright'));
  }
}
function browserBinary(){
  const cache=process.env.PLAYWRIGHT_BROWSERS_PATH||path.join(os.homedir(),'.cache/ms-playwright');
  const candidates=fs.existsSync(cache)?fs.readdirSync(cache).filter(p=>p.startsWith('chromium')).flatMap(p=>['chrome-headless-shell-linux64/chrome-headless-shell','chrome-linux/headless_shell','chrome-linux64/chrome','chrome-linux/chrome'].map(f=>path.join(cache,p,f))):[];
  return [process.env.BROWSER_BIN,...candidates,'/usr/bin/chromium','/usr/bin/chromium-browser'].find(p=>p&&fs.existsSync(p));
}
async function run(){
  const built=await buildPreview();
  const server=http.createServer((request,response)=>{
    const pathname=new URL(request.url,'http://localhost').pathname;
    const name=pathname==='/app.js'?'app.js':pathname==='/preview.css'?'preview.css':'index.html';
    response.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html');
    response.end(fs.readFileSync(path.join(output,name)));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const {chromium}=playwright();
  let browser;
  try{browser=await chromium.launch({headless:true,executablePath:browserBinary(),args:['--no-sandbox']});}
  catch(error){await new Promise(resolve=>server.close(resolve));throw error;}
  const problems=[],results=[];
  async function pageFor({width=1440,theme='light',view='assistant',scenario='admin',lang='en'}={}){
    const page=await browser.newPage({viewport:{width,height:1000},deviceScaleFactor:1});
    page.on('pageerror',error=>problems.push(error.message));
    await page.route('**/*',route=>{const url=new URL(route.request().url());return url.origin===origin?route.continue():route.abort();});
    await page.goto(origin+'/?'+new URLSearchParams({page:view,theme,scenario,lang}));
    await page.locator('[data-ui-control="noc.workspace"],[data-ui-control="noc.settings.workspace"]').waitFor();
    await page.waitForFunction(()=>window.__NOC_PREVIEW__!==undefined);
    await page.evaluate(()=>document.fonts.ready);
    assert.notEqual(await page.locator('.support-workspace').evaluate(el=>getComputedStyle(el).fontFamily),'"Times New Roman"','Use the actual shared theme font tokens');
    if(width>=1101){await page.getByRole('button',{name:'Open preview menu',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.j-sidebar-open')?.getBoundingClientRect().left>=0);}
    return page;
  }
  async function noOverflow(page,label){
    const size=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth,body:document.body.scrollWidth,
      clipped:[...document.querySelectorAll('.support-workspace input,.support-workspace select,.support-workspace textarea,.support-workspace button,.support-workspace a,.support-workspace article')].filter(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&(r.left< -1||r.right>innerWidth+1);}).map(el=>({tag:el.tagName,label:el.getAttribute('name')||el.textContent?.slice(0,50)}))}));
    assert.ok(size.document<=size.viewport+1&&size.body<=size.viewport+1,label+' horizontal overflow: '+JSON.stringify(size));
    assert.deepEqual(size.clipped,[],label+' must not hide clipped controls outside the viewport');
    results.push({check:'no horizontal overflow',label,...size});
  }
  async function screenshot(page,name){await page.screenshot({path:path.join(output,name+'.png'),fullPage:true});}
  async function navigate(page,to){
    await page.evaluate(path=>window.__NOC_PREVIEW__.navigate(path),to);
    await page.waitForFunction(path=>{
      if(window.__NOC_PREVIEW__.state().path!==path)return false;
      if(path.startsWith('/settings/network-connectors'))return !!document.querySelector('[data-ui-control="noc.settings.workspace"]');
      const view=new URL(path,'http://fixture.test').searchParams.get('view')||'desk';
      return !!document.querySelector('[data-ui-control="noc.workspace"]')&&!!(document.querySelector('[data-ui-control="noc.paused"]')||document.querySelector('[data-ui-control="noc.nav.'+view+'"][aria-current="page"]'));
    },to);
  }
  try{
    for(const width of [360,1440])for(const theme of ['light','dark']){
      const page=await pageFor({width,theme});
      assert.equal(await page.locator('summary[data-menu-key="smart-noc.master"]').count(),1);
      const master=page.locator('details').filter({has:page.locator('summary[data-menu-key="smart-noc.master"]')}).first();
      assert.equal(await master.locator(':scope > .j-subnav > a').filter({hasText:/^Overview$/}).count(),0);
      assert.equal(await master.locator('a[aria-current="page"]').count(),1);
      assert.equal(await master.locator('a[aria-current="page"]').getAttribute('href'),'/support/noc?view=assistant');
      await noOverflow(page,`${width} ${theme} assistant`);await screenshot(page,`assistant-${width}-${theme}`);
      if(width===360){await page.getByRole('button',{name:'Open preview menu',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.j-sidebar-open')?.getBoundingClientRect().left>=0);await screenshot(page,`menu-${width}-${theme}`);await page.locator('.j-sidebar-backdrop').click({position:{x:width-10,y:20}});}
      await navigate(page,'/settings/network-connectors');
      await noOverflow(page,`${width} ${theme} controls`);await screenshot(page,`controls-${width}-${theme}`);
      if(theme==='dark'){
        const toggle=page.locator('#noc-master_enabled');
        const checked=await toggle.evaluate(el=>getComputedStyle(el).backgroundColor);
        await toggle.uncheck();
        const unchecked=await toggle.evaluate(el=>getComputedStyle(el).backgroundColor);
        assert.notEqual(checked,unchecked,'Dark ON and OFF switch tracks must remain distinct');
        await page.getByRole('button',{name:'Discard changes',exact:true}).click();
        results.push({check:'dark switch distinction',width,checked,unchecked});
      }
      await page.close();
    }
    const page=await pageFor({view:'controls'});
    const masterSwitch=page.locator('#noc-master_enabled');
    assert.equal(await masterSwitch.isChecked(),true);
    for(const [key,value] of Object.entries(built.defaults))if(await page.locator('#noc-'+key).count()){
      const input=page.locator('#noc-'+key),type=await input.getAttribute('type');
      if(type==='number')assert.equal(await input.inputValue(),String(value),key+' must use actual defaults');
    }
    assert.equal(await page.locator('#noc-acs_enabled').isDisabled(),true,'Unconfigured network adapter remains disabled');
    await masterSwitch.uncheck();
    assert.match(await page.locator('[data-ui-control="noc.settings.preview"]').innerText(),/Master OFF/);
    assert.equal(await page.evaluate(()=>window.__NOC_PREVIEW__.state().config.master_enabled),1,'Preview must not save');
    await page.getByRole('button',{name:'Discard changes',exact:true}).click();assert.equal(await masterSwitch.isChecked(),true);
    await page.locator('#noc-max_results').fill('25');
    await page.getByRole('button',{name:'Save changes',exact:true}).click();
    await page.getByRole('status').filter({hasText:'Settings saved successfully.'}).waitFor();
    assert.equal(await page.evaluate(()=>window.__NOC_PREVIEW__.state().saveCount),1);
    assert.equal(await page.evaluate(()=>window.__NOC_PREVIEW__.state().config.max_results),25);
    await masterSwitch.uncheck();await page.getByRole('button',{name:'Save changes',exact:true}).click();
    await page.waitForFunction(()=>window.__NOC_PREVIEW__.state().config.master_enabled===0);
    assert.equal(await page.locator('[data-ui-control="noc.settings.workspace"]').count(),1);
    await navigate(page,'/support/noc?view=assistant');
    await page.locator('[data-ui-control="noc.paused"]').waitFor();
    await page.getByRole('link',{name:'Open Settings & Controls',exact:true}).click();
    await page.locator('#noc-master_enabled').waitFor();assert.equal(await page.locator('#noc-master_enabled').isChecked(),false);
    results.push({check:'controls',result:'Actual defaults, preview/discard, simulated save, master OFF admin access passed'});
    await page.evaluate(()=>window.__NOC_PREVIEW__.setScenario('admin'));
    await navigate(page,'/support/noc?view=reports');
    const invoice=await page.locator('[data-ui-control="noc.report.invoiced"]').innerText(),collection=await page.locator('[data-ui-control="noc.report.collected"]').innerText(),due=await page.locator('[data-ui-control="noc.report.outstanding"]').innerText();
    assert.match(invoice,/125,000/);assert.match(collection,/118,500/);assert.match(due,/18,400/);
    assert.match(collection,/including advances/);assert.match(due,/All current unpaid balances/);
    await noOverflow(page,'1440 reports');await screenshot(page,'reports-1440-light');
    await page.evaluate(()=>window.__NOC_PREVIEW__.setScenario('restricted'));
    await page.waitForFunction(()=>document.querySelectorAll('.noc-financial-grid .noc-stat').length===0);
    assert.equal(await page.locator('.noc-financial-grid .noc-stat').count(),0,'Financial cards require separate grants');
    await navigate(page,'/support/noc?view=diagnostics');
    await page.getByText('Stale — check again',{exact:true}).waitFor();
    assert.equal(await page.locator('.noc-evidence-card').filter({hasText:'ONU / Optical'}).locator('.noc-status-pill').textContent(),'unknown');
    assert.match(await page.locator('.noc-evidence-card').filter({hasText:'ONU / Optical'}).innerText(),/No fresh reading/);
    await page.setViewportSize({width:360,height:900});await noOverflow(page,'360 stale diagnostics');await screenshot(page,'diagnostics-360-light');
    await page.evaluate(()=>window.__NOC_PREVIEW__.setScenario('admin'));
    await navigate(page,'/support/noc?view=desk');
    assert.equal(await page.locator('nav[aria-label="Fixture sidebar"] a[aria-current="page"]').getAttribute('href'),'/support/noc');
    await page.getByText('Message removed',{exact:true}).waitFor();
    const histories=page.locator('.support-chat details');assert.equal(await histories.count(),2);
    await histories.nth(0).locator('summary').click();await histories.nth(1).locator('summary').click();
    assert.match(await histories.nth(0).innerText(),/Original synthetic connection request\./);
    assert.match(await histories.nth(0).innerText(),/First synthetic edit\./);
    assert.match(await histories.nth(1).innerText(),/Original synthetic message retained in audit history\./);
    assert.match(await histories.nth(1).innerText(),/Removed from customer view/);
    await noOverflow(page,'360 edit/removal history');await screenshot(page,'history-360-light');
    results.push({check:'reports and support',result:'Separate invoiced/collected/outstanding, financial-card visibility, stale evidence and original/edit/removal history passed'});
    await page.close();
    const bangla=await pageFor({width:360,view:'controls',theme:'dark',lang:'bn'});
    await noOverflow(bangla,'360 Bengali dark controls');await screenshot(bangla,'controls-360-dark-bn');await bangla.close();
    assert.deepEqual(problems,[],'Browser runtime must have no uncaught errors');
    fs.writeFileSync(path.join(output,'browser-results.json'),JSON.stringify({synthetic:true,modules:built.modules,results,errors:problems},null,2));
    console.log('PASS Smart NOC actual-component browser preview: desktop/mobile Normal/Dark, menu identity/query state, actual defaults, preview/discard/simulated save, OFF admin controls, financial-card visibility, stale evidence and revision history.');
    console.log(JSON.stringify({output,modules:built.modules,screenshots:fs.readdirSync(output).filter(file=>file.endsWith('.png')).length}));
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
