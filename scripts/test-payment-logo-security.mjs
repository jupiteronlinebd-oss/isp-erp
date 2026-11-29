import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import {DatabaseSync} from 'node:sqlite';
import {renderToStaticMarkup} from 'react-dom/server';
import React from 'react';
// Execute actual route action and logo implementation. Only session lookup and
// Cloudflare bindings are substituted; SQL runs against isolated SQLite DBs.
const read=p=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
const compile=(p,imports={})=>{
 const js=ts.transpileModule(read(p),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText;
 const exports={};
 new Function('exports','require','React',js)(exports,id=>{if(!(id in imports))throw Error('Unexpected import '+id);return imports[id]},React);
 return exports;
};
const logo=compile('app/lib/payment-logo.server.ts');
const component=compile('app/lib/payment-provider-logo.tsx');
const policy=compile('app/lib/payment-tenant-policy.server.ts');
const auth={getStaffSession:async env=>env.testSession,hasPermission:(s,p)=>s.permissions.includes(p)||s.permissions.includes('*'),isSameOrigin:r=>r.headers.get('Origin')===new URL(r.url).origin};
const paymentAccess=compile('app/lib/payment-settings-access.server.ts',{
 './auth.server':auth,'./payment-tenant-policy.server':policy
});
let rootUi={extraNavReady:true};
const paymentNav=compile('app/components/PaymentSubNavigation.tsx',{
 'react-router':{
  Link:({to,...rest})=>React.createElement('a',{href:to,...rest}),
  useRouteLoaderData:()=>rootUi
 },
 '../lib/use-ui-language':{useUiLanguage:()=>({language:'en'})},
 '../lib/published-route-visibility':compile('app/lib/published-route-visibility.ts'),
 '../lib/ui-catalog':{routeKey:path=>path.slice(1).replaceAll('/','-')},
 '../styles/payment-subnavigation.css':{}
});
const route=compile('app/routes/settings-payments.tsx',{
 '../lib/payment-provider-logo':component,'../lib/payment-logo.server':logo,'../lib/payment-tenant-policy.server':policy,
 '../lib/payment-merchant-vault.server':{},'../lib/use-ui-language':{},'react-router':{},react:React,'../lib/auth.server':auth,
 '../components/PaymentSubNavigation':paymentNav,'../lib/payment-settings-access.server':paymentAccess,
 '../lib/payment-settlement.constants':{SETTLEMENT_GATEWAYS:['bkash','nagad','rocket','sslcommerz','cash','manual_send_money'],SETTLEMENT_GATEWAY_LABELS:{}}
});
function db(){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT)");
 function prepare(sql,args=[]){return {bind:(...v)=>prepare(sql,v),first:async()=>sqlite.prepare(sql).get(...args)||null,run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}})}}
 return {sqlite,prepare,batch:async stmts=>{sqlite.exec('BEGIN');try{const r=[];for(const s of stmts)r.push(await s.run());sqlite.exec('COMMIT');return r}catch(e){sqlite.exec('ROLLBACK');throw e}}};
}
const objects=new Map();
const bucket={put:async(k,v)=>objects.set(k,Uint8Array.from(v)),get:async k=>{const v=objects.get(k);return v?{size:v.length,arrayBuffer:async()=>v.buffer.slice(v.byteOffset,v.byteOffset+v.byteLength)}:null},delete:async k=>objects.delete(k)};
const registry={prepare:()=>({bind:id=>({all:async()=>({results:id==='denied'?[]:['gateway.bkash','feature.configure_credentials'].map(grant_key=>({grant_key}))})})})};
const env=id=>({DB:db(),BRAND_ASSETS:bucket,PAYMENT_POLICY_MODE:'central_managed',PAYMENT_POLICY_TENANT_ID:id,PAYMENT_POLICY_DB:registry,testSession:{staffId:1,role:'admin',permissions:['payment.configure','payments.settlement.settings']}});
const a=env('synthetic-a'),b=env('synthetic-b');
const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M1 1L9 9" stroke="#E2136E"/></svg>';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
const webp=Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA','base64');
const upload=(bytes,type='image/svg+xml')=>new File([bytes],'test-logo',{type});
async function post(e,file,intent='logo_upload',origin='https://test.invalid'){
 const form=new FormData();form.set('intent',intent);form.set('provider','bkash');if(file)form.set('logo',file);
 return route.action({context:{cloudflare:{env:e}},request:new Request('https://test.invalid/settings/payments',{method:'POST',headers:{Origin:origin},body:form})});
}
const sources=e=>logo.logoSources(e,['bkash']);
const render=src=>renderToStaticMarkup(React.createElement(component.PaymentProviderLogo,{provider:'bkash',src}));
for(const [bytes,mime] of [[png,'image/png'],[webp,'image/webp'],[svg,'image/svg+xml']]){
 assert.equal((await post(a,upload(bytes,mime))).status,200);
 const src=(await sources(a)).bkash;assert.ok(src.startsWith('data:'+mime+';base64,'));
 assert.match(render(src),/<img/);assert.equal(objects.size,1);
}
assert.equal((await post(a,null,'logo_remove')).status,200);assert.deepEqual(await sources(a),{});assert.equal(objects.size,0);assert.match(render(undefined),/<svg/);
assert.deepEqual(a.DB.sqlite.prepare('SELECT action FROM erp_audit_logs ORDER BY rowid').all().map(x=>x.action),['payments.logo.upload','payments.logo.replace','payments.logo.replace','payments.logo.remove']);
console.log('PASS payment logo lifecycle: route upload PNG/WebP/SVG, replacement, removal, audit and rendered default fallback');
for(const payload of ['<svg><script>alert(1)</script></svg>','<svg onload="alert(1)"></svg>','<svg><path onclick="alert(1)" d="M1 1"/></svg>','<svg><path href="https://example.invalid/logo.svg"/></svg>','<svg><image src="https://example.invalid/a.png"/></svg>','<svg><path fill="url(https://example.invalid/x)"/></svg>']){
 assert.equal((await post(a,upload(payload))).status,400);assert.equal(objects.size,0);assert.deepEqual(await sources(a),{});
}
assert.equal((await post(a,upload(new Uint8Array(2*1024*1024+1),'image/png'))).status,400);
console.log('PASS payment logo malicious SVG and oversized upload rejected without storage mutation');
assert.equal((await post(a,upload(svg))).status,200);
const aSrc=(await sources(a)).bkash;
assert.deepEqual(await sources(b),{});
assert.equal((await post(b,upload(png,'image/png'))).status,200);
assert.equal((await sources(a)).bkash,aSrc);assert.notEqual((await sources(b)).bkash,aSrc);
// Inject a foreign mapping into B; the shared bucket must not expose A.
const foreign=a.DB.sqlite.prepare('SELECT key,value FROM settings').get();
b.DB.sqlite.prepare('UPDATE settings SET value=? WHERE key=?').run(foreign.value,foreign.key);
assert.deepEqual(await sources(b),{});
const denied=env('denied');assert.equal((await post(denied,upload(svg))).status,403);
b.testSession.permissions=['payments.settlement.settings'];assert.equal((await post(b,upload(svg))).status,403);assert.equal((await post(b,null,'logo_remove')).status,403);
b.testSession=null;assert.equal((await post(b,upload(svg))).status,401);
assert.equal((await post(a,upload(svg),'logo_upload','https://foreign.invalid')).status,403);
assert.equal((await sources(a)).bkash,aSrc);
assert.deepEqual(await logo.logoSources(a,[]),{});
console.log('PASS payment logo tenant isolation, foreign mapping denial, RBAC, central deny, unauthenticated and CSRF rejection');

// Render the same actual rail from each destination's active section, checking
// deep links, active styling, and strict OFF policy using fabricated access.
const rail=(active,access={settings:true,mfs:true,settlements:true})=>
 renderToStaticMarkup(React.createElement(paymentNav.PaymentSubNavigation,{active,access}));
const destinationByTab={
 gateways:'/settings/payments',mfs:'/settings/payments?view=mfs',
 permissions:'/settings/payments?view=permissions',settlements:'/billing/payment-settlements'
};
for(const tab of Object.keys(destinationByTab)){
 const html=rail(tab);
 for(const path of Object.values(destinationByTab))assert.ok(html.includes('href="'+path+'"'));
 assert.ok(html.includes('href="'+destinationByTab[tab]+'" aria-current="page"'));
 assert.doesNotMatch(html,/>Back</);
}
assert.equal(paymentNav.paymentSettingsSection('?view=mfs',true),'mfs');
assert.equal(paymentNav.paymentSettingsSection('?view=mfs',false),'gateways');
assert.equal(paymentNav.paymentSettingsSection('?view=permissions',false),'permissions');
assert.equal(paymentNav.paymentSettingsSection('?view=invalid',true),'gateways');
assert.doesNotMatch(rail('gateways',{settings:true,mfs:false,settlements:false}),/view=mfs|view-payment-settlements|billing\/payment-settlements/);
assert.doesNotMatch(rail('settlements',{settings:false,mfs:false,settlements:true}),/settings\/payments/);
rootUi={extraNavReady:true,ui:{customNav:true,navigation:{items:[
 {routeKey:'settings-payments',visible:false,children:[]},
 {routeKey:'billing-payment-settlements',visible:true,children:[]}
]}}};
assert.doesNotMatch(rail('settlements'),/settings\/payments/);
rootUi={extraNavReady:true,ui:{customNav:true,navigation:{items:[
 {routeKey:null,visible:false,children:[{routeKey:'settings-payments',visible:true,children:[]}]}
]}}};
assert.equal(rail('gateways'),'');
rootUi={ui:null,brand:{}};
assert.equal(rail('gateways'),'');

const standalone={PAYMENT_POLICY_MODE:'owner_standalone',DB:{
 prepare:()=>({bind:()=>({all:async()=>({results:[]})})})
}};
const owner={staffId:1,role:'admin',permissions:['payment.view','payment.configure','payments.settlement.view','payments.settlement.settings']};
const reviewer={...owner,role:'staff',permissions:['payments.settlement.view']};
const mixed={...owner,permissions:['payment.view','payments.settlement.view']};
const scoped={...standalone,DB:{prepare:()=>({bind:()=>({all:async()=>({results:[{branch_id:1,pop_id:null}]})})})}};
assert.deepEqual(await paymentAccess.paymentNavigationFromSettlements(standalone,owner),{settings:true,mfs:true,settlements:true});
assert.deepEqual(await paymentAccess.paymentNavigationFromSettlements(standalone,reviewer),{settings:false,mfs:false,settlements:true});
assert.deepEqual(await paymentAccess.paymentNavigationFromSettlements(standalone,mixed),{settings:true,mfs:false,settlements:true});
assert.deepEqual(await paymentAccess.paymentNavigationFromSettlements(scoped,owner),{settings:true,mfs:false,settlements:true});
assert.deepEqual(await paymentAccess.paymentNavigationFromSettlements(denied,{...owner,role:'super_admin'}),{settings:true,mfs:false,settlements:true});
for(const file of ['settings-payments','payment-settlements']){
 const source=read('app/routes/'+file+'.tsx');assert.equal(source.match(/<PaymentSubNavigation\b/g)?.length,1);
 assert.doesNotMatch(source,/Gateway Settlement Settings|setActiveTab/);
}
console.log('PASS shared payment navigation: four deep links and current section, root-projected menu visibility, scoped access and no duplicate return controls');
