// ERP Customizer -> native menu: isolated projection, not production API writes.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const ts = require('typescript');
function load(file, imports={}, globals={}) {
 const code=ts.transpileModule(readFileSync(file,'utf8'), {fileName:file,
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const exports={};
 runInNewContext(code,{exports,require(id) {
  assert.ok(Object.hasOwn(imports,id),'Unmocked dependency '+id+' from '+file);
  return imports[id];
 },Response,Request,Headers,URL,URLSearchParams,console,Set,Map,...globals},{filename:file,timeout:5000});
 return exports;
}
const projector=load('app/lib/mobile-menu-projection.ts');
const nav=(key,routeKey,children=[],visible=true)=>({key,routeKey,
 label:{en:key,bn:key+'-bn'},icon:'menu',children,visible});
const items=[
 nav('clients','customers'),
 nav('hidden','network',[nav('net-child','modules-olts')],false),
 nav('billing','billing-list',[nav('collect','billing-collections')]),
 nav('support','support'),
 nav('dup','customers'),
 nav('fake','https://evil.invalid')
];
const select=(allowMenu=()=>true,allowModule=()=>true)=>
 projector.projectVisibleMobileMenu(items,allowMenu,allowModule);
assert.deepEqual(Array.from(select(),x=>x.key),['customers','billing','collection','support']);
assert.deepEqual(Array.from(select(k=>k!=='billing'),x=>x.key),['customers','support']);
assert.deepEqual(Array.from(select(()=>true,k=>k!=='collection'),x=>x.key),['customers','billing','support']);
assert.equal(select()[0].label.bn,'clients-bn');
assert.deepEqual(Array.from(projector.projectVisibleMobileMenu([],()=>true,()=>true)),[]);
const modules=load('apps/mobile/src/lib/staff-modules.ts');
const native=load('apps/mobile/src/lib/mobile-menu.ts',{'./staff-modules':modules});
const staff={kind:'staff',name:'Fixture',role:'staff',
 permissions:['customers.view','billing.view','payments.view'],staffId:5};
const serverMenu={success:true,revision:7,customNav:true,
 items:[{key:'support',label:{en:'Help',bn:'সহায়তা'}},
  {key:'billing',label:{en:'Invoices',bn:'বিল'}},
  {key:'collection',label:{en:'Receive',bn:'আদায়'}},
  {key:'customers',label:{en:'Clients',bn:'গ্রাহক'}}]};
let parsed=native.parseNativeMenu(serverMenu);
assert.ok(parsed);
assert.deepEqual(Array.from(native.visibleNativeMenu(staff,parsed),x=>x.key),
 ['support','billing','collection','customers']);
assert.equal(native.menuLabel(parsed.items[0],'bn','Support'),'সহায়তা');
assert.deepEqual(Array.from(native.visibleNativeMenu({kind:'client',role:'client',permissions:['*']},parsed)),[]);
assert.equal(native.parseNativeMenu({...serverMenu,items:[...serverMenu.items,serverMenu.items[0]]}),null);
assert.equal(native.parseNativeMenu({...serverMenu,items:[{key:'https://evil.invalid',label:{en:'X',bn:'X'}}]}),null);
assert.equal(native.parseNativeMenu({...serverMenu,items:[{key:'customers',label:{en:'X',bn:'X'},token:'not-allowed'}]})?.items.length,1);
// Unknown settings fields are not echoed into the native menu.
assert.equal(native.parseNativeMenu({...serverMenu,success:false}),null);
assert.equal(native.parseNativeMenu({...serverMenu,customNav:false}),null);
// A new login / unavailable policy must not render a legacy menu; legacy
// navigation is admitted only by a verified explicit customNav:false response.
assert.deepEqual(Array.from(native.visibleNativeMenu(staff,null)),[]);
assert.deepEqual(Array.from(native.visibleNativeMenu({...staff,permissions:['payments.view']},null)),[]);
const legacy=native.parseNativeMenu({success:true,revision:0,customNav:false,items:[]});
assert.ok(legacy);
assert.deepEqual(Array.from(native.visibleNativeMenu(staff,legacy),x=>x.key),['customers','billing','collection','support','reports']);
assert.deepEqual(Array.from(native.visibleNativeMenu({...staff,permissions:['payments.view']},legacy),x=>x.key),['billing','reports','collection']);
// Legacy labels are localized by the existing screen dictionaries; a published
// label is already language-specific and must not be translated a second time.
assert.equal(native.menuLabel({key:'customers',label:{en:'Customers',bn:'Billing'}},'bn','Clients'),'Billing');
assert.equal(native.visibleNativeMenu({...staff,permissions:[]},parsed).length,0);
// Exercise the real provider render with synthetic hooks. Effects are not
// flushed: this specifically covers the first render after an actor switch.
let renderActor=staff,renderSnapshot={owner:staff,config:parsed};
const fakeContext={Provider:'fixture-provider'};
const provider=load('apps/mobile/src/components/mobile-menu-provider.tsx',{
 'react':{
  createContext:()=>fakeContext,
  useState:()=>[renderSnapshot,()=>{}],
  useCallback:fn=>fn,
  useEffect:()=>{},
  useRef:value=>({current:value})
 },
 'react/jsx-runtime':{jsx:(type,props)=>({type,props})},
 'react-native':{AppState:{}},
 '@/auth/auth-context':{useAuth:()=>({identity:renderActor})},
 '@/lib/api':{apiRequest:()=>{throw Error('No network during render');}},
 '@/lib/mobile-menu':native
});
const currentMenu=()=>provider.MobileMenuProvider({children:null}).props.value.config;
assert.equal(currentMenu(),parsed);
renderActor={...staff,staffId:6};
assert.equal(currentMenu(),null,'Different staff cannot render previous actor menu before effects');
renderActor={...staff};
assert.equal(currentMenu(),null,'Fresh authentication must not reuse old identity object');
renderActor=null;
assert.equal(currentMenu(),null,'Logout hides previous menu synchronously');
renderActor={kind:'client',role:'client',permissions:[]};
assert.equal(currentMenu(),null,'Customer cannot render staff menu');
renderActor=staff;renderSnapshot=null;
assert.equal(currentMenu(),null,'No published snapshot yet');
// Simulate committed effects across two authenticated actors. An older Home
// dashboard request may complete after the new actor's first menu request.
async function testStaleRefreshClosure(){
 const second={...staff,staffId:6};
 let identity=staff, snapshot=null, effect, cursor=0;
 const refs=[], pending=[];
 const module=load('apps/mobile/src/components/mobile-menu-provider.tsx',{
  'react':{
   createContext:()=>fakeContext,
   useState:()=>[snapshot,value=>{snapshot=value;}],
   useCallback:fn=>fn,
   useEffect:fn=>{effect=fn;},
   useRef:value=>{const index=cursor++;return refs[index]||(refs[index]={current:value});}
  },
  'react/jsx-runtime':{jsx:(type,props)=>({type,props})},
  'react-native':{AppState:{currentState:'active',addEventListener:()=>({remove(){}})}},
  '@/auth/auth-context':{useAuth:()=>({identity})},
  '@/lib/api':{apiRequest:()=>new Promise(resolve=>pending.push(resolve))},
  '@/lib/mobile-menu':native
 },{setInterval:()=>1,clearInterval:()=>{}});
 const render=()=>{cursor=0;return module.MobileMenuProvider({children:null}).props.value;};
 const first=render(),cleanupFirst=effect();
 assert.equal(pending.length,1);
 cleanupFirst();
 identity=second;
 render();
 const cleanupSecond=effect();
 try{
  assert.equal(pending.length,2);
  const stale=first.refresh();
  assert.equal(pending.length,2,'Stale closure must not start a request or supersede current actor');
  await stale;
  pending[1]({ok:true,json:async()=>({...serverMenu,revision:8})});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(snapshot.owner,second);
  assert.equal(snapshot.config.revision,8);
  pending[0]({ok:true,json:async()=>serverMenu});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(snapshot.owner,second,'Late result cannot overwrite current actor');
  assert.equal(snapshot.config.revision,8);
  const current=render();
  const unavailable=current.refresh();
  pending[2]({ok:false,status:503});
  await unavailable;
  assert.equal(snapshot.config.revision,8,'Temporary outage retains same-login verified menu');
  const older=current.refresh();
  const newer=current.refresh();
  pending[4]({ok:true,status:200,json:async()=>({...serverMenu,revision:9})});
  await newer;
  pending[3]({ok:false,status:401});
  await older;
  assert.equal(snapshot.config.revision,9,'Stale rejection cannot erase newer valid menu');
  const revoked=current.refresh();
  pending[5]({ok:false,status:401});
  await revoked;
  assert.equal(snapshot,null,'Current authentication rejection clears menu');
  const restored=current.refresh();
  pending[6]({ok:true,status:200,json:async()=>({...serverMenu,revision:10})});
  await restored;
  assert.equal(snapshot.config.revision,10,'Verified retry restores menu');
  const forbidden=current.refresh();
  pending[7]({ok:false,status:403});
  await forbidden;
  assert.equal(snapshot,null,'Current authorization rejection clears menu');
 }finally{cleanupSecond();}
}
const config={navigation:{items}};
let actor=staff,failAuth=false,failPublished=false,revision=4,dbQueries=0;
let capabilityReceipt={success:true,results:[{permission_key:'ui.resource.menu.collect.view'}]};
const fakeDb={prepare(sql){
 if(sql.includes("FROM settings"))return{all:async()=>({results:[{key:"pop_label",value:"Regional Hub"},{key:"master_pop_label",value:"Parent Hub"},{key:"sub_pop_label",value:"Child Hub"}]})};
 assert.match(sql,/erp_ui_capabilities/);dbQueries++;
 return{all:async()=>capabilityReceipt};
}};
const capability=(kind,key)=>'ui.resource.'+kind+'.'+key+'.view';
const route=load('app/routes/api.mobile.menu.ts',{
 '../lib/auth.server':{
  getStaffSession:async()=>{if(failAuth)throw Error('DB unavailable');return actor;},
  hasPermission:(a,key)=>a.permissions.includes('*')||a.permissions.includes(key)
 },
 '../lib/ui-settings.server':{
  published:async()=>{if(failPublished)throw Error('Invalid publication');return {revision,config};}
 },
 '../lib/ui-contract':{validateUi:()=>{}},
 '../lib/ui-catalog':{capability},
 '../lib/mobile-menu-projection':projector,
 '../lib/pop-display-labels.server':load('app/lib/pop-display-labels.server.ts')
});
const request=new Request('https://erp.example.invalid/api/mobile/menu');
const context={cloudflare:{env:{DB:fakeDb,CACHE:{}}}};
(async()=>{
 await testStaleRefreshClosure();
 let result=await route.loader({request,context});
 assert.equal(result.status,200);
 assert.equal(result.headers.get('Cache-Control'),'private, no-store');
 assert.equal(result.headers.get('Vary'),'Authorization, Cookie');
 let body=await result.json();
 assert.equal(body.customNav,true);
 assert.deepEqual(body.popLabels,{pop:"Regional Hub",master:"Parent Hub",sub:"Child Hub"});
 const popConfig=native.parseNativeMenu(body);
 assert.equal(native.branchPopTitle(popConfig,x=>x),"Branches / Regional Hub");
 assert.equal(native.popTitle(popConfig,"sub",x=>x),"Child Hub");
 const isolated=await route.loader({request,context:{cloudflare:{env:{DB:{prepare(sql){
  if(sql.includes("FROM settings"))return {all:async()=>({results:[{key:"pop_label",value:"Different ISP POP"}]})};
  return {all:async()=>({success:true,results:[]})};
 }},CACHE:{}}}}});
 const iso=await isolated.json();
 assert.equal(iso.popLabels.pop,"Different ISP POP");
 assert.equal(iso.popLabels.master,null);
 assert.equal((await (await route.loader({request,context})).json()).popLabels.pop,"Regional Hub");

 assert.deepEqual(Array.from(body.items,x=>x.key),['customers','billing','support']);
 // Server's menu capability blocks collection despite payment access.
 assert.equal(dbQueries,1,'Count capability reads only; POP labels use a separate settings query');
 actor={...staff,permissions:['customers.view','billing.view','payments.view','ui.resource.menu.collect.view']};
 result=await route.loader({request,context});
 body=await result.json();
 assert.deepEqual(Array.from(body.items,x=>x.key),['customers','billing','collection','support']);
 // Payment-only staff retain the existing native combined Billing entry.
 // Collection still requires its separately managed UI capability.
 actor={...staff,permissions:['payments.view']};
 result=await route.loader({request,context});
 body=await result.json();
 assert.deepEqual(Array.from(body.items,x=>x.key),['billing']);
 const paymentOnlyMenu=native.parseNativeMenu(body);
 assert.ok(paymentOnlyMenu);
 assert.deepEqual(Array.from(native.visibleNativeMenu(actor,paymentOnlyMenu),x=>x.key),['billing']);
 actor={...staff,permissions:['payments.view','ui.resource.menu.collect.view']};
 result=await route.loader({request,context});
 body=await result.json();
 assert.deepEqual(Array.from(body.items,x=>x.key),['billing','collection']);
 actor={...staff,permissions:['customers.view']};
 result=await route.loader({request,context});
 body=await result.json();
 assert.deepEqual(Array.from(body.items,x=>x.key),['customers','support']);
 // A storage failure must not be treated as a policy with no managed menus.
 for(const bad of [{success:false,results:[]},{success:true},{success:true,results:null},{success:true,results:[null]},{success:true,results:[{permission_key:''}]}]){
  capabilityReceipt=bad;
  const denied=await route.loader({request,context});
  assert.equal(denied.status,503);
  const payload=await denied.json();
  assert.equal(payload.retryable,true);
  assert.equal('items' in payload,false);
 }
 capabilityReceipt={success:true,results:[]};
 assert.equal((await route.loader({request,context})).status,200);
 capabilityReceipt={success:true,results:[{permission_key:'ui.resource.menu.collect.view'}]};
 actor=null;
 assert.equal((await route.loader({request,context})).status,401);
 actor=staff;failAuth=true;
 assert.equal((await route.loader({request,context})).status,503);
 failAuth=false;failPublished=true;
 assert.equal((await route.loader({request,context})).status,503);
 failPublished=false;config.navigation.items=[];dbQueries=0;
 result=await route.loader({request,context});
 body=await result.json();
 assert.equal(body.customNav,false);assert.deepEqual(body.items,[]);assert.equal(dbQueries,0);
 const routes=readFileSync('app/routes.ts','utf8'),worker=readFileSync('workers/app.ts','utf8');
 assert.ok(routes.includes('route("api/mobile/menu", "routes/api.mobile.menu.ts")'));
 assert.ok(worker.includes('path !== "/api/mobile/session" && path !== "/api/mobile/menu"'));
 const publicPaths=worker.match(/const publicPaths = new Set\(\[([^\]]+)\]\)/)?.[1]||'';
 assert.ok(!publicPaths.includes('/api/mobile/menu'),'Native menu must never be anonymous');
 const root=readFileSync('apps/mobile/src/app/_layout.tsx','utf8');
 assert.match(root,/<AuthProvider><MobileMenuProvider>/);
 assert.match(readFileSync('apps/mobile/src/components/mobile-menu-provider.tsx','utf8'),/60_000/);
 const shell=readFileSync('apps/mobile/src/components/mobile-shell.tsx','utf8');
 assert.match(shell,/shownTabs.filter/);
 assert.ok(shell.includes("const shownTabs = !config ? [tabs[0],tabs[4]]"),'Unknown policy keeps only Home and Menu');
 assert.ok(shell.includes("item.key==='collection'?navigate('billing','payments'):"),"Explicit collection uses payments");
 assert.ok(!shell.includes("item.key==='billing'?navigate('billing','invoices')"),'Combined billing uses existing operations permission-based default');
 assert.ok(shell.includes("selectedTab === tab.key"),'Combined billing selection is reflected');
 assert.ok(shell.includes("onPress={()=>void refresh()}"),'Unverified menu provides retry');
 assert.match(shell,/const drawerItems=config\?\.customNav \? menuItems : menuItems\.filter\(item=>item\.key!=='collection'\)/);
 assert.match(shell,/config\?\.customNav && item \? menuLabel\(item,language,t\(fallback\)\) : t\(fallback\)/);
 assert.match(shell,/accessibilityLabel=\{tabName\(tab\)\}/);
 const home=readFileSync('apps/mobile/src/app/index.tsx','utf8');
 assert.match(home,/menuConfig\?\.customNav \? menuLabel\(item,language,fallbackLabel\) : fallbackLabel/);
 assert.match(home,/accessibilityLabel=\{item.label\} accessibilityHint/);
 assert.match(readFileSync('apps/mobile/src/app/index.tsx','utf8'),/visibleNativeMenu\(identity,menuConfig\)/);
 // The existing public unified-login resource exposes only presentation fields.
 const brandRoute=load('app/routes/api.mobile.unified-login.tsx',{
   '../lib/auth.server':{},'./api.login':{},'../lib/staff-login.server':{},'./api.client.login':{},
   '../lib/ui-settings.server':{published:async db=>db.snapshot},
   '../lib/ui-catalog':{defaultUi:()=>({branding:{companyName:'Legacy fixture ISP'}})},
   '../lib/ui-contract':{validateUi:c=>{if(!c?.branding)throw Error('invalid')}}
 });
 const brandRequest=new Request('https://tenant.example.invalid/api/mobile/unified-login?view=branding');
 const fixtureBrand={companyName:'Another fixture ISP',tagline:{en:'Test',bn:'নমুনা'},logoMode:'uploaded',logoAsset:'a12345678-1234-1234-1234-123456789012',address:'not-public',helpline:'not-in-projection'};
 const invokeBrand=(branding,revision=1,req=brandRequest)=>brandRoute.loader({request:req,context:{cloudflare:{env:{DB:{snapshot:{revision,config:{branding,privateToken:'not-public'}}}}}}});
 const brandResponse=await invokeBrand(fixtureBrand);
 assert.equal(brandResponse.status,200);
 const projected=await brandResponse.json();
 assert.deepEqual(Object.keys(projected).sort(),['companyName','logoHidden','logoPath','success','tagline'].sort());
 assert.equal(projected.companyName,fixtureBrand.companyName);
 assert.equal(projected.logoPath,'/ui-assets/'+fixtureBrand.logoAsset);
 assert.equal(brandResponse.headers.get('Cache-Control'),'private, no-store');
 assert.equal((await (await invokeBrand({...fixtureBrand,logoMode:'builtin'})).json()).logoPath,null,'Another tenant must not inherit legacy artwork');
 assert.equal((await (await invokeBrand({...fixtureBrand,companyName:'Legacy fixture ISP',logoMode:'builtin'})).json()).logoPath,'/jupiter-logo.png');
 assert.equal((await (await invokeBrand({...fixtureBrand,logoMode:'hidden'})).json()).logoHidden,true);
 assert.equal((await invokeBrand(fixtureBrand,0)).status,503);
 assert.equal((await invokeBrand(fixtureBrand,1,new Request('https://tenant.example.invalid/api/mobile/unified-login'))).status,405);
 console.log('PASS public brand projection, no inherited tenant logo or private config, exact resource method and no-store');
 console.log('PASS published ERP mobile menu: order, hidden parents, UI capabilities, native allowlist, staff rights, unauthenticated/503 fail-closed and no public route.');
})().catch(error=>{console.error(error);process.exitCode=1});
