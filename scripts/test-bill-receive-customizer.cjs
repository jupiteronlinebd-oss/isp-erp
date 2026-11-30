const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const ts = require(process.env.TYPESCRIPT_PATH || 'typescript');
const root = path.join(__dirname, '..');
const defaults = require('../docs/white-label/jupiter-defaults.json');
function compile(file, deps = {}) {
  const { outputText, diagnostics } = ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'), {
    fileName:file,reportDiagnostics:true,compilerOptions:{target:9,module:1,jsx:4},
  });
  assert.deepEqual(diagnostics,[]);
  const mod={exports:{}};
  new Function('module','exports','require',outputText)(mod,mod.exports,k=>k in deps?deps[k]:require(k));
  return mod.exports;
}
const bill=compile('app/lib/bill-receive-design.ts');
const catalog={destinations:{},fonts:[defaults.theme.typography.fontFamily],widgetKeys:[],
  routeKey:()=>null,label:k=>({en:k,bn:k}),defaultUi:()=>structuredClone(defaults),defaultMenu:()=>[],capability:()=>''};
const staff1={staffId:1,role:'admin',permissions:['*']};
const staff2={staffId:2,role:'staff',permissions:['ui.customize']};
const actors={'1':staff1,'2':staff2,'3':{staffId:3,role:'staff',permissions:[]}};
const auth={getStaffSession:(_env,req)=>actors[req.headers.get('x-test-actor')]||null,
  hasPermission:(actor,key)=>actor.permissions.includes('*')||actor.permissions.includes(key),
  isSameOrigin:req=>req.headers.get('origin')===new URL(req.url).origin};
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT);
INSERT INTO staff VALUES(1,'Publisher'),(2,'Editor'),(3,'Viewer');
CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
CREATE TABLE erp_audit_logs(actor_staff_id INT,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT);
CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE customers(id INTEGER PRIMARY KEY); CREATE TABLE packages(id INTEGER PRIMARY KEY);
CREATE TABLE invoices(id INTEGER PRIMARY KEY); CREATE TABLE payments(id INTEGER PRIMARY KEY);
CREATE TABLE pop_funding(id INTEGER PRIMARY KEY); CREATE TABLE customer_network_devices(id INTEGER PRIMARY KEY);`);
db.exec(fs.readFileSync(path.join(root,'migrations/0153_erp_ui_customizer.sql'),'utf8'));
const DB={prepare(sql){return{bind(...p){const s=db.prepare(sql);return {
  first:()=>s.get(...p),all:()=>({results:s.all(...p)}),run:()=>({meta:s.run(...p)}),
  statement:()=>s.columns().length?{results:s.all(...p)}:{meta:s.run(...p)},
}}}},batch(st){db.exec('BEGIN');try{const out=st.map(s=>s.statement());db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}};
// D1's .bind() is optional for statements with no parameters.
const original=DB.prepare;
DB.prepare=(sql)=>{const prepared=original(sql);return {...prepared,...prepared.bind()}};
async function main(){
  const generated=await import('../app/lib/ui-schema.generated.js');
  const contract=compile('app/lib/ui-contract.ts',{'./ui-schema.generated.js':{...generated,__esModule:true},'./ui-catalog':catalog,'./bill-receive-design':bill});
  const service=compile('app/lib/ui-settings.server.ts',{'./auth.server':auth,'./ui-navigation':{mikrotikMenuItems:[]},'./ui-catalog':catalog,
    './ui-contract':contract,'./bill-receive-design':bill});
  const save=(id,op,config,base=null,version=0,origin='https://erp.example',restore)=> service.persist({DB},new Request('https://erp.example/api/ui-settings',
    {method:'POST',headers:{'x-test-actor':id,'content-type':'application/json',origin},body:JSON.stringify({op,config,base,version,restore,requestId:crypto.randomUUID()})}));
  contract.validateUi(defaults);
  for(const palette of Object.values(bill.billReceiveDefaults)) bill.assertBillReceiveDesign({palette:{light:palette}});
  const design={text:{en:{title:'Counter Collection',remarksHelp:'Review the note.'},bn:{title:'বিল সংগ্রহ ডেস্ক'}},
    palette:{light:bill.billReceiveDefaults.light,dark:bill.billReceiveDefaults.dark}};
  const cfg={...defaults,billReceiveDesign:design};
  contract.validateUi(cfg);
  for(const block of [
    {...design,logo:'/another.svg'}, {text:{en:{fieldId:'amount'}}}, {text:{bn:{submit:'<b>fake</b>'}}},
    {text:{en:{amount:'a'.repeat(61)}}}, {text:{fr:{title:'Other'}}},
    {palette:{light:{...bill.billReceiveDefaults.light,accent:'url(example)'}}},
    {palette:{light:{...bill.billReceiveDefaults.light,accent:'#fffffe',accentInk:'#000000'}}},
    {palette:{light:{...bill.billReceiveDefaults.light,border:'#fffffe'}}},
  ]) assert.throws(()=>contract.validateUi({...defaults,billReceiveDesign:block}));
  await assert.rejects(save('3','draft',cfg),e=>e.status===403);
  await assert.rejects(save('2','publish',cfg),e=>e.status===403);
  await assert.rejects(save('1','draft',cfg,null,0,'https://other.example'),e=>e.status===403);
  assert.equal((await save('2','draft',cfg)).version,1);
  assert.equal((await service.editPage({DB},staff1)).config.billReceiveDesign,undefined);
  assert.deepEqual((await service.editPage({DB},staff2)).config.billReceiveDesign,design);
  assert.equal((await service.published(DB)).config.billReceiveDesign,undefined);
  const rev=await save('1','publish',cfg);
  assert.ok(rev.revision>0);
  const state=await service.published(DB);
  // Shared cache with two independently provisioned tenant databases whose
  // immutable UI revisions happen to have the same numeric ID.
  const shared=new Map(), reads=[], writes=[];
  const cache={get:async(key,format)=>{reads.push(key);assert.equal(format,"json");return shared.has(key)?JSON.parse(shared.get(key)):null;},
    put:async(key,value,options)=>{writes.push(key);assert.equal(options.expirationTtl,86400);shared.set(key,value);}};
  const tenantFixture=(tenantId,title)=>{
    let revision=1,configReads=0;
    const db={
      prepare(query){
        return {
          first:async()=>{
            if(query.includes("erp_ui_publication"))return {revision_id:revision};
            if(query.includes("nms_connection_tenant"))return tenantId==null?null:{tenant_id:tenantId};
            throw Error("unexpected query");
          },
          bind(id){
            assert.equal(id,revision);
            return {first:async()=>{
              configReads++;
              return {config_json:JSON.stringify({...cfg,branding:{...cfg.branding,companyName:title+" "+id}})};
            }};
          }
        };
      }
    };
    return {db,advance(){revision++;},reads:()=>configReads};
  };
  const a=tenantFixture("fixture-isp-a","ISP A"),b=tenantFixture("fixture-isp-b","ISP B"),unbound=tenantFixture(null,"Unbound");
  shared.set("ui:v1:jupiterbd:r:1",JSON.stringify({revision:1,config:cfg}));
  assert.equal((await service.published(a.db,cache)).config.branding.companyName,"ISP A 1");
  assert.equal((await service.published(b.db,cache)).config.branding.companyName,"ISP B 1");
  assert.equal((await service.published(a.db,cache)).config.branding.companyName,"ISP A 1");
  assert.equal(a.reads(),1);assert.equal(b.reads(),1);
  assert.notEqual(writes[0],writes[1]);
  assert.equal(writes[0],"ui:v1:tenant:fixture-isp-a:menu:r:1");
  assert.ok(!reads.includes("ui:v1:jupiterbd:r:1"));
  shared.set(writes[0],shared.get(writes[1]));
  assert.equal((await service.published(a.db,cache)).config.branding.companyName,"ISP A 1");
  assert.equal(a.reads(),2);
  const before=reads.length+writes.length;
  assert.equal((await service.published(unbound.db,cache)).config.branding.companyName,"Unbound 1");
  assert.equal(reads.length+writes.length,before);
  for(const invalid of [null,undefined,"","a:b","../a","a\n","A"]){assert.equal(service.uiRevisionCacheKey(invalid,1),null);}
  a.advance();
  assert.equal((await service.published(a.db,cache)).config.branding.companyName,"ISP A 2");
  assert.equal((await service.published(b.db,cache)).config.branding.companyName,"ISP B 1");
  assert.equal((await service.published(a.db,{get:async()=>{throw Error("offline")},put:async()=>{throw Error("offline")}})).config.branding.companyName,"ISP A 2");
  console.log("PASS: published cache tenant/revision isolation, wrong-tenant envelope rejection, legacy/unbound bypass and cache outage fallback");
  const projection=await service.staffProjection(DB,staff2,state);
  assert.deepEqual(projection.billReceiveDesign,design);
  assert.equal((await service.staffProjection(DB,staff2,{...state,config:{...state.config,billReceiveDesign:{palette:{light:{}}}}})).billReceiveDesign,undefined);
  assert.deepEqual(state.config.branding,defaults.branding);
  assert.deepEqual(state.config.forms,defaults.forms);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM erp_audit_logs WHERE action='publish' AND actor_staff_id=1").get().n,1);
  await assert.rejects(save('1','publish',cfg),/stale UI revision/);
  const appearance=compile('app/components/bill-receive-appearance.ts',{'react-router':{useRouteLoaderData:()=>({ui:projection})},
    '../lib/use-ui-language':{useUiLanguage:()=>({language:'bn'})},'../lib/bill-receive-design':bill}).useBillReceiveAppearance();
  assert.equal(appearance.text('title'),'বিল সংগ্রহ ডেস্ক');
  assert.equal(appearance.text('remarksHelp'),undefined);
  assert.equal(appearance.style['--bill-receive-accent-dark'],'#d8a9ec');
  const preview=compile('app/components/BillReceiveDesignEditor.tsx',{'../lib/bill-receive-design':bill}).BillReceiveDesignPreview;
  const React=require('react'), html=require('react-dom/server').renderToStaticMarkup(React.createElement(preview,{config:design,bn:true,night:true}));
  assert.match(html,/বিল সংগ্রহ ডেস্ক/);assert.match(html,/--bill-receive-accent:#d8a9ec/);assert.match(html,/Sample|SAMPLE/);
  assert.ok(!html.includes('<form')&&!html.includes('<input'));
  const restored=await save('1','restore',cfg,rev.revision,0,'https://erp.example',rev.revision);
  assert.ok(restored.revision>rev.revision);
  // Layout-only recovery reuses the real immutable revision/audit triggers.
  const navItem={key:"fixture-linked-menu",label:{en:"Fixture menu",bn:"পরীক্ষা"},icon:"menu",routeKey:null,visible:true,children:[]};
  const custom={...cfg,branding:{...cfg.branding,companyName:"Fixture custom branding"},navigation:{...cfg.navigation,behavior:"mini",items:[navItem]}};
  const publishedLayout=await save("1","publish",custom,restored.revision);
  db.exec("INSERT INTO customers(id) VALUES(91)");
  db.prepare("INSERT INTO erp_ui_record_links(kind,resource_key,customer_id) VALUES('menu',?,91)").run(navItem.key);
  await assert.rejects(save("2","layout-reset",custom,publishedLayout.revision),e=>e.status===403);
  const resetLayout=await save("1","layout-reset",defaults,publishedLayout.revision);
  const resetState=await service.published(DB);
  assert.equal(resetState.revision,resetLayout.revision);
  assert.equal(resetState.config.navigation.behavior,defaults.navigation.behavior);
  assert.equal(resetState.config.navigation.items.find(n=>n.key===navItem.key).visible,false);
  assert.deepEqual(resetState.config.branding,custom.branding);
  assert.deepEqual(resetState.config.forms,custom.forms);
  assert.deepEqual(resetState.config.billReceiveDesign,custom.billReceiveDesign);
  assert.deepEqual(resetState.config.documents,custom.documents);
  await assert.rejects(save("1","layout-reset",defaults,publishedLayout.revision),/stale UI revision/);
  const undoLayout=await save("1","layout-undo",defaults,resetLayout.revision);
  const undoState=await service.published(DB);
  assert.equal(undoState.revision,undoLayout.revision);
  assert.deepEqual(undoState.config.navigation,custom.navigation);
  assert.deepEqual(undoState.config.branding,custom.branding);
  assert.deepEqual(undoState.config.documents,custom.documents);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM customers WHERE id=91").get().n,1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM erp_ui_record_links WHERE customer_id=91").get().n,1);
  assert.equal(db.prepare("SELECT operation FROM erp_ui_revisions WHERE id=?").get(resetLayout.revision).operation,"reset");
  assert.equal(db.prepare("SELECT operation FROM erp_ui_revisions WHERE id=?").get(undoLayout.revision).operation,"restore");
  console.log("PASS: audited layout-only reset/undo preserves branding, forms, documents and linked business records");
  console.log('PASS: real generated schema and migration, private drafts, same-origin authorization, audited publish/restore and stale rejection, localized fallback, dark contrast, noninteractive SSR preview.');
  if(process.env.BILL_RECEIVE_PREVIEW_OUT){
    const light=require('react-dom/server').renderToStaticMarkup(React.createElement(preview,{config:design,bn:false,night:false}));
    fs.writeFileSync(process.env.BILL_RECEIVE_PREVIEW_OUT,`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bill Receive · ERP Customizer preview</title><style>*{box-sizing:border-box}body{font:16px system-ui,sans-serif;margin:0;background:#f7f4fb;color:#211634}main{max-width:1180px;margin:auto;padding:32px 20px}.shell{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,355px),1fr));gap:22px;margin:24px 0}h1{margin:.5rem 0}header small{font-weight:700;color:#71328b;letter-spacing:.08em}h2{font-size:17px}h3{font-size:23px;margin:0}</style><main><header><small>JUPITERBD ERP CUSTOMIZER</small><h1>Bill Receive design preview</h1><p>Rendered from the actual preview component. Illustrative customer and amount only.</p></header><div class="shell"><section><h2>Normal · English</h2>${light}</section><section lang="bn"><h2>ডার্ক · বাংলা</h2>${html}</section></div><p>Preview only. Billing operations, authorizations, brand assets, and real records are unchanged.</p></main></html>`);
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
