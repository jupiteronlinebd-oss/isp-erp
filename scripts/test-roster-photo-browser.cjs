const fs=require('node:fs'), {join}=require('node:path'), assert=require('node:assert/strict');
const {build}=require('esbuild'), ts=require('typescript'), {chromium}=require('playwright');
const { DatabaseSync }=require('node:sqlite');
const nodePaths=(process.env.NODE_PATH||'').split(require('node:path').delimiter).filter(Boolean);
const root=join(__dirname,'..');
const read=file=>fs.readFileSync(join(root,file),'utf8');
for (const file of ['app/components/CustomerImagePreview.tsx','app/components/ListColumns.tsx','app/lib/roster-customer-photo.server.ts','app/routes/billing-list.tsx','app/routes/customers._index.tsx','app/routes/network-online-clients.tsx']) {
  const out=ts.transpileModule(read(file),{fileName: file,reportDiagnostics:true,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});
  assert.equal(out.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,file);
}
const helper=ts.transpileModule(read('app/lib/roster-customer-photo.server.ts'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const scopeSource=read('app/lib/customer-branch-scope.server.ts');
const scope=ts.transpileModule(scopeSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const scopeModule={exports:{}};
new Function('exports',scope)(scopeModule.exports);
const hmod={exports:{}};
new Function('require','exports',helper)(id=>{assert.equal(id,'./customer-branch-scope.server');return scopeModule.exports},hmod.exports);
async function sql(){
 const db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE customers(id integer,mikrotik_router_id integer,archived_at text,customer_photo_key text,package_id integer);
 CREATE TABLE packages(id integer,mikrotik_router_id integer);
 CREATE TABLE erp_mikrotik_routers(id integer,is_active integer,branch_id integer,pop_id integer);
 CREATE TABLE customer_network_devices(customer_id integer,router_id integer,status text);
 CREATE TABLE enterprise_staff_scopes(staff_id integer,branch_id integer,pop_id integer);
 INSERT INTO erp_mikrotik_routers VALUES(4,1,4,1),(5,1,4,2);
 INSERT INTO enterprise_staff_scopes VALUES(4,4,1);
 INSERT INTO customers VALUES(1,4,NULL,'customers/a.webp',NULL),(2,5,NULL,'customers/b.webp',NULL),(3,4,'archived','customers/c.webp',NULL),(4,4,NULL,'untrusted.webp',NULL),(5,4,NULL,NULL,NULL);`);
 const prepared=[];
 const d1={prepare(s){prepared.push(s);const q=db.prepare(s);return {bind(...args){return {async all(){return {results:q.all(...args)}}}}}}};
 const check=hmod.exports.scopedRosterPhotoIds;
 assert.deepEqual([...await check(d1,[1,2,3,4,5,1,0,NaN,Infinity,1.5],4,false)],[1]);
 assert.deepEqual([...await check(d1,[1,2,3,4,5],4,true)],[1,2]);
 assert.deepEqual([...await check({prepare(){throw new Error('no such column')}},[1],4,false)],[]);
 assert.equal(prepared.length,2);
}
async function browser(){
 const file=read('app/components/ListColumns.tsx');
 const start=file.indexOf('export function RosterCustomerPhoto('), end=file.indexOf('/** Reveal the existing row fields',start);
 const entry=`import React,{useEffect,useState,type ReactNode} from 'react'; import {createRoot} from 'react-dom/client'; import {CustomerImagePreview} from './CustomerImagePreview'; const useUiLanguage=()=>({language:'en'}); ${file.slice(start,end)} createRoot(document.querySelector('#root')).render(<><RosterCustomerPhoto id={42} name="Test Person" hasPhoto><span className="roster-presence-dot online"/></RosterCustomerPhoto><RosterCustomerPhoto id={43} name="No Photo"/><RosterCustomerPhoto id={44} name="Missing File" hasPhoto/></>);`;
 const script=await build({stdin:{contents:entry,resolveDir:join(root,'app/components'),loader:'tsx'},bundle:true,write:false,nodePaths,jsx:'automatic',loader:{'.css':'empty'},plugins:[{name:'language-fixture',setup(b){b.onResolve({filter:/use-ui-language/},()=>({path:'lang',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const useUiLanguage=()=>({language:"en"});'}));}}]});
 const b=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
 try{
  for(const width of [390,1440,1920]){
   const page=await b.newPage({viewport:{width,height:780}});
   const fetched=[];
   await page.route('**/*', async r=>{
    const path=new URL(r.request().url()).pathname;
    if(path==='/roster')return r.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>${read('app/styles/client-roster.css')}</style><div id="root"></div><script src="/fixture.js"></script>`});
    if(path==='/fixture.js')return r.fulfill({contentType:'text/javascript',body:script.outputFiles[0].text});
    fetched.push(path);
    if(path==='/api/customer-documents/42/photo')return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="blue"/></svg>'});
    return r.fulfill({status:404,body:''});
   });
   await page.goto('http://fixture.test/roster');
   const thumb=page.getByRole('button',{name:'Customer photo: Test Person'}), dialog=page.getByRole('dialog');
   await thumb.locator('img').waitFor();
   assert.equal(await thumb.locator('..').locator('.roster-photo-presence .roster-presence-dot').count(),1);
   assert.equal(await thumb.evaluate(el=>getComputedStyle(el).borderRadius),'50%');
   assert.equal(await page.locator('span[data-customer-number="43"]').count(),1);
   await page.locator('.roster-photo[data-customer-number="44"] > span.roster-avatar').waitFor();
   assert(!fetched.some(path=>path.endsWith('/43/photo')));
   await thumb.click();await dialog.waitFor();
   assert.equal(page.url(),'http://fixture.test/roster');
   const stage=page.locator('.roster-photo-stage'), full=page.locator('.roster-photo-full');
   if(width===390){
    await stage.evaluate(el=>{
     const touches=x=>[new Touch({identifier:1,target:el,clientX:10,clientY:10}),new Touch({identifier:2,target:el,clientX:x,clientY:10})];
     el.dispatchEvent(new TouchEvent('touchstart',{touches:touches(30),cancelable:true}));
     el.dispatchEvent(new TouchEvent('touchmove',{touches:touches(50),cancelable:true}));
    });
    await page.waitForFunction(()=>document.querySelector('.roster-photo-full').style.transform==='scale(2)');
   }else{
    await stage.hover();await page.mouse.wheel(0,-120);
    await page.waitForFunction(()=>document.querySelector('.roster-photo-full').style.transform==='scale(1.25)');
   }
   assert.notEqual(await full.evaluate(el=>el.style.transform),'scale(1)');
   await dialog.getByRole('button',{name:'Close photo'}).click();await dialog.waitFor({state:'hidden'});
   assert.equal(await thumb.evaluate(el=>document.activeElement===el),true);
   await page.close();
  }
 }finally{await b.close();}
}
sql().then(browser).then(()=>console.log('PASS: 6 TS/TSX files parse; SQLite scoped flags/fallback; Chromium mobile pinch and desktop mouse wheel, circular photo, initials, same URL, close returns focus')).catch(e=>{console.error(e);process.exitCode=1});
