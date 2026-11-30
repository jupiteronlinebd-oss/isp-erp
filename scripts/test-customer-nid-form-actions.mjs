// Execute the real customer form actions and document helper against isolated
// SQLite/R2 fixtures. Authentication, encryption and createCustomer are boundary
// stubs; this does not contact production or claim browser/upload integration.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

let principal = null;
let createCalls = 0;
let failCreateResponse = false;
let lastCreateInput = null;
const root = process.cwd();
const modules = new Map();
const context = vm.createContext({Response, Request, URL, Headers, FormData, File, Blob, crypto, Error, Date, Uint8Array, TextEncoder, TextDecoder, atob, console:{...console,error(){}}});
const mocks = {
  'react-router': {redirect: location => new Response(null,{status:302,headers:{Location:location}})},
  'auth.server.ts': {
    getStaffSession: async () => principal,
    hasPermission: (actor, key) => !!actor && (actor.permissions.includes('*') || actor.permissions.includes(key)),
    isSameOrigin: request => request.headers.get('Origin') === new URL(request.url).origin,
  },
  'nid-encryption.server.ts': {encryptNid: async () => {throw new Error('Unexpected NID number write');}},
  'pppoe-secret.server.ts': {
    decryptPppoeSecret: async () => {throw new Error('Unexpected PPPoE secret read');},
    encryptPppoeSecret: async () => {throw new Error('Unexpected PPPoE secret write');},
  },
  'customer-onboarding-otp.server.ts': {
    getCustomerOtpSecret: () => {throw new Error('Unexpected OTP operation');},
    normalizeBangladeshMobile: () => {throw new Error('Unexpected OTP operation');},
    releaseReservedCustomerOtp: async () => {throw new Error('Unexpected OTP operation');},
    reserveVerifiedCustomerOtp: async () => {throw new Error('Unexpected OTP operation');},
  },
  'db.ts': {createCustomer: async (db,input,_secretKey,_nidKey,override) => {
    createCalls++;
    lastCreateInput = {...input};
    const result = await db.prepare('INSERT INTO customers(name,phone,client_code,username,package_id,status,monthly_bill,nid_photo_key,customer_photo_key,registration_form_photo_key) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .bind(String(input.name),String(input.phone),String(input.client_code),String(input.username),Number(input.package_id),'active',override??1000,input.nid_photo_key??null,input.customer_photo_key??null,input.registration_form_photo_key??null).run();
    if(failCreateResponse)throw new Error('Fixture lost customer creation response');
    return result;
  }},
};

async function load(filename,{real=false}={}) {
  const absolute = filename === 'react-router' ? filename : path.resolve(root,filename);
  const key=real?absolute+"#real":absolute;
  if (modules.has(key)) return modules.get(key);
  const mock = !real && mocks[path.basename(absolute)];
  if (mock) {
    const module = new vm.SyntheticModule(Object.keys(mock),function(){for(const [key,value] of Object.entries(mock))this.setExport(key,value);},{context,identifier:absolute});
    modules.set(key,module);return module;
  }
  let source = fs.readFileSync(absolute,'utf8');
  if (path.basename(absolute)==='customers.new.tsx' || path.basename(absolute)==='customers.$customerId.edit.tsx') {
    // Preserve the actual loader/action and their data imports; exclude JSX only.
    const isNew = path.basename(absolute)==='customers.new.tsx';
    const start = source.indexOf(isNew?'export async function loader(':'const editable =');
    const end = source.indexOf(isNew?'const inputStyle:':'const field:',start);
    assert.ok(start>=0&&end>start,'Customer server section must remain discoverable');
    const imports = source.split('\n').filter(line=>/^import .* from "\.\.\/lib\/(?!use-ui-language)/.test(line)||line==='import {action as addCustomerAction} from "./customers.new";');
    source = imports.join('\n')+'\nimport {redirect} from "react-router";\n'+source.slice(start,end);
  }
  const module = new vm.SourceTextModule(stripTypeScriptTypes(source,{mode:'strip'}),{context,identifier:absolute});
  modules.set(key,module);
  await module.link((specifier,owner)=>{
    if(specifier==='react-router')return load(specifier);
    const base=path.resolve(path.dirname(owner.identifier),specifier);
    const target=[base,base+'.ts',base+'.tsx'].find(candidate=>mocks[path.basename(candidate)]||fs.existsSync(candidate));
    if(!target)throw new Error('Unexpected import: '+specifier);
    return load(target);
  });
  return module;
}
async function route(name){const module=await load('app/routes/'+name);if(module.status!=='evaluated')await module.evaluate();return module.namespace;}

const textColumns = 'name zone sub_zone phone email address client_code username status billing_status connection_date expire_date billing_start_month occupation special_note registration_form_no gender date_of_birth father_name mother_name mobile_number district upazila present_address permanent_address road_number house_number facebook_url linkedin_url twitter_url server_name protocol_type mikrotik_profile connection_type cable_requirement_m fiber_code core_number core_color device_type device_serial vendor purchase_date client_profile client_type reference_by connected_by assigned_to affiliate_id nid_number nid_number_ciphertext pppoe_secret_ciphertext customer_photo_key nid_photo_key registration_form_photo_key archived_at created_at updated_at';
const originalFront='customers/1/11111111-1111-4111-8111-111111111111-nid';
const originalBack='customers/1/22222222-2222-4222-8222-222222222222-nid-back';
const profile = {
  name:'Fixture customer',phone:'01700000000',client_code:'FIXTURE-1',username:'fixture-1',package_id:'1',status:'active',billing_status:'active',connection_date:'2026-11-01',expire_date:'2026-12-01',billing_day:'1',client_profile:'Home',client_type:'Regular',assigned_to:'Fixture staff',monthly_bill:'1000',
};
const actor = (staffId=100,permissions=['customers.view','customers.update','customers.create','customers.nid.view'],role='manager') => ({staffId,permissions,role,name:'Fixture staff'});

function fixture({history=true}={}) {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,box_id INTEGER,mikrotik_router_id INTEGER,monthly_bill REAL DEFAULT 1000,balance REAL DEFAULT 0,billing_day INTEGER,latitude REAL,longitude REAL,is_vip INTEGER DEFAULT 0,${textColumns.split(' ').map(column=>column+' TEXT').join(',')});
    CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,price REAL,is_active INTEGER,mikrotik_router_id INTEGER,speed_mbps INTEGER,mikrotik_profile_name TEXT);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,branch_id INTEGER,pop_id INTEGER,is_active INTEGER,connection_mode TEXT);
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER,role TEXT DEFAULT 'staff');
    CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
    CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
    CREATE TABLE config_options(id INTEGER PRIMARY KEY,category TEXT,name TEXT,code TEXT,parent_id INTEGER,status TEXT);
    CREATE TABLE customer_audit_logs(id INTEGER PRIMARY KEY,customer_id INTEGER,action TEXT,changes_json TEXT);
    CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
    INSERT INTO staff(id,name,is_active) VALUES(100,'Fixture staff',1),(200,'Other branch staff',1);
    INSERT INTO erp_mikrotik_routers VALUES(10,'Fixture router',1,100,1,'direct_api'),(20,'Other router',2,200,1,'direct_api');
    INSERT INTO packages(id,name,price,is_active,mikrotik_router_id,speed_mbps) VALUES(1,'Fixture package',1000,1,10,20),(2,'Other package',1000,1,20,20);
    INSERT INTO config_options(id,name,category,status) VALUES(90,'Fixture zone','zone','active');
    INSERT INTO staff_branch_scopes VALUES(100,1,100),(200,2,200);
  `);
  sqlite.exec("CREATE TABLE permissions(permission_key TEXT PRIMARY KEY,module TEXT,action TEXT,description TEXT)");
  sqlite.exec(fs.readFileSync("migrations/0145_customer_entry_fields.sql","utf8"));
  sqlite.exec(fs.readFileSync("migrations/0146_customer_entry_sections.sql","utf8"));
  const columns=Object.keys(profile);
  sqlite.prepare(`INSERT INTO customers(id,${columns.join(',')},mikrotik_router_id,nid_photo_key) VALUES(1,${columns.map(()=>'?').join(',')},10,?)`).run(...Object.values(profile),originalFront);
  sqlite.prepare("INSERT INTO customers(id,name,package_id,mikrotik_router_id,client_code,username,nid_photo_key) VALUES(2,'Other customer',2,20,'FIXTURE-2','fixture-2','other-branch-private-file')").run();
  if(history){
    sqlite.exec(fs.readFileSync('migrations/0123_customer_document_history.sql','utf8'));
    sqlite.prepare("INSERT INTO customer_document_history(customer_id,document_kind,object_key,replaced_by_staff_id) VALUES(1,'nid',?,100)").run(originalBack);
  }
  const state={sqlite,puts:[],deletes:[],reads:[],writes:0,objects:new Map([[originalFront,Uint8Array.of(1)],[originalBack,Uint8Array.of(2)]])};
  function statement(sql,args=[]){return{sql,args,bind(...values){return statement(sql,values);},async first(){state.reads.push(sql);return sqlite.prepare(sql).get(...args)??null;},async all(){state.reads.push(sql);return{results:sqlite.prepare(sql).all(...args)};},async run(){const result=sqlite.prepare(sql).run(...args);state.writes++;return{success:true,meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};}};}
  const db={prepare:statement,async batch(statements){sqlite.exec('BEGIN');let results;try{results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');}catch(error){sqlite.exec('ROLLBACK');throw error;}if(state.failAfterCommit)throw new Error('Fixture lost commit response');return results;}};
  const bucket={async put(key,body,options){const bytes=new Uint8Array(await new Response(body).arrayBuffer());state.puts.push({key,bytes,options});state.objects.set(key,bytes);return{key};},async delete(key){state.deletes.push(key);state.objects.delete(key);}};
  state.env={DB:db,CUSTOMER_DOCUMENTS:bucket};
  return state;
}

const frontBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=','base64');
const backBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const image = (side='front') => new File([side==='front'?frontBytes:backBytes],side+'.png',{type:'image/png'});
function form(files={}){const value=new FormData();for(const [key,item] of Object.entries(profile))value.set(key,item);for(const [key,item] of Object.entries(files))value.set(key,item);return value;}
function newForm(files={}){const value=form({mobile_number:'01700000000',protocol_type:'ipoe',zone:'90',connection_type:'Fiber',billing_start_month:'2026-11',...files});value.set('client_code','FIXTURE-NEW');value.set('username','fixture-new');return value;}
function args(state,body,id=1,method='POST') {return{context:{cloudflare:{env:state.env}},params:{customerId:String(id)},request:new Request('https://erp.example.invalid/customers/'+id+'/edit',{method,headers:{Origin:'https://erp.example.invalid'},...(method==='GET'?{}:{body})})};}
async function call(fn,input){try{return await fn(input);}catch(error){if(error instanceof Response)return error;throw error;}}
function assertFailure(result,message){assert.ok(result?.error||(result instanceof Response&&result.status>=400),message+' must reject');}
function assertSaved(result,message){assert.ok(result instanceof Response&&result.status===302,message+': '+JSON.stringify(result));}
const row = (state,id=1) => state.sqlite.prepare('SELECT * FROM customers WHERE id=?').get(id);
const historyRows = state => state.sqlite.prepare('SELECT * FROM customer_document_history ORDER BY id').all();
const currentBack = (state,id=1) => state.sqlite.prepare("SELECT object_key FROM customer_document_history WHERE customer_id=? AND object_key GLOB 'customers/*-nid-back' ORDER BY id DESC LIMIT 1").get(id)?.object_key;

const create=await route('customers.new.tsx');
const edit=await route('customers.$customerId.edit.tsx');
principal=actor();

// Optional Bangla identity text is added without changing previously saved clients.
{
  const state=fixture();
  state.sqlite.exec(fs.readFileSync("migrations/0190_customer_bangla_name.sql","utf8"));
  const stored=(id=1)=>state.sqlite.prepare("SELECT name_bn FROM customer_entry_values WHERE id=?").get(id)?.name_bn??null;
  assert.equal(stored(),null);
  principal=actor(100,["*"],"admin");
  const layout=(await create.loader(args(state,undefined,1,"GET"))).layout;
  const bangla="পরীক্ষার বাংলা নাম";
  const newClient=newForm({name_bn:" "+bangla+" "});
  assertSaved(await call(create.action,args(state,newClient)),"Client Add saves Bangla name");
  assert.equal(lastCreateInput.name_bn,bangla.normalize("NFC"),"Add forwards the normalized saved name to the writer");
  const real=await load("app/lib/db.ts",{real:true});
  if(real.status!=="evaluated")await real.evaluate();
  await real.namespace.createCustomer(state.env.DB,{name:"Database fixture",phone:"01700000099",client_code:"FIXTURE-BANGLA",name_bn:lastCreateInput.name_bn});
  const saved=state.sqlite.prepare("SELECT e.name_bn FROM customers c JOIN customer_entry_values e ON e.id=c.id WHERE c.client_code='FIXTURE-BANGLA'").get();
  assert.equal(saved.name_bn,bangla.normalize("NFC"));
  const revision=String(layout.revision);
  state.sqlite.prepare("INSERT INTO customer_entry_values(id,custom_form_data) VALUES(1,'{}')").run();
  assertSaved(await call(edit.action,args(state,form({intent:"entry-parity",entry_revision:revision,name_bn:bangla}))),"Existing client saves Bangla name");
  assert.equal(stored(),bangla.normalize("NFC"));
  const loaded=await edit.loader(args(state,undefined,1,"GET"));
  assert.equal(loaded.customer.name_bn,bangla.normalize("NFC"),"Edit loader shows the saved name");
  assertSaved(await call(edit.action,args(state,form({intent:"entry-parity",entry_revision:revision}))),"Unsubmitted Bangla name stays unchanged");
  assert.equal(stored(),bangla.normalize("NFC"));
  assertFailure(await call(edit.action,args(state,form({intent:"entry-parity",entry_revision:revision,name_bn:"ক".repeat(191)}))),"Overlong Bangla name");
  assert.equal(stored(),bangla.normalize("NFC"));
  assertSaved(await call(edit.action,args(state,form({intent:"entry-parity",entry_revision:revision,name_bn:""}))),"Optional Bangla name can be cleared explicitly");
  assert.equal(stored(),null);
  assert.equal(row(state).name,"Fixture customer");
  principal=actor();state.sqlite.close();
}

// Zone/sub-zone save and reopen must not depend on a Box, and mismatches do not write.
{
  const state=fixture();
  principal=actor(100,["*"],"admin");
  state.sqlite.exec("INSERT INTO config_options(id,name,category,status,parent_id) VALUES(91,'Fixture sub','sub-zone','active',90),(92,'Other zone','zone','active',NULL),(93,'Other sub','sub-zone','active',92)");
  const layout=(await create.loader(args(state,undefined,1,"GET"))).layout;
  const revision=String(layout.revision);
  assertSaved(await call(create.action,args(state,newForm({sub_zone:"91"}))),"Add validates Zone/Sub Zone without a Box");
  assert.equal(lastCreateInput.zone,"Fixture zone");
  assert.equal(lastCreateInput.sub_zone,"Fixture sub");
  const real=await load("app/lib/db.ts",{real:true});if(real.status!=="evaluated")await real.evaluate();
  const created=await real.namespace.createCustomer(state.env.DB,{name:"Location fixture",phone:"01700000123",client_code:"FIXTURE-ZONE",zone:lastCreateInput.zone,sub_zone:lastCreateInput.sub_zone});
  const reopened=await edit.loader(args(state,undefined,created.meta.last_row_id,"GET"));
  assert.equal(reopened.selectedZoneId,90);assert.equal(reopened.selectedSubZoneId,91);
  assertSaved(await call(edit.action,args(state,form({intent:"entry-parity",entry_revision:revision,zone:"92",sub_zone:"93",box_id:""}))),"Edit Zone/Sub Zone");
  assert.equal(row(state).zone,"Other zone");assert.equal(row(state).sub_zone,"Other sub");
  assertFailure(await call(edit.action,args(state,form({intent:"entry-parity",entry_revision:revision,zone:"90",sub_zone:"93",box_id:""}))),"Wrong Zone/Sub Zone hierarchy");
  assert.equal(row(state).zone,"Other zone");
  assertSaved(await call(edit.action,args(state,form({intent:"entry-parity",entry_revision:revision}))),"Unrelated Edit");
  assert.equal(row(state).sub_zone,"Other sub");
  state.sqlite.prepare("UPDATE customers SET zone=NULL,sub_zone=NULL WHERE id=1").run();
  state.sqlite.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) VALUES(1,'customer_created',?)").run(JSON.stringify({zone_id:90,sub_zone_id:91}));
  const legacy=await edit.loader(args(state,undefined,1,"GET"));
  assert.equal(legacy.selectedZoneId,90);assert.equal(legacy.selectedSubZoneId,91);
  principal=actor();state.sqlite.close();
}

// #826: exercise the same configured entry layout on a real existing-record update.
// Missing hidden values, a forged hidden input, documents, balance and identity must survive.
{
  const state=fixture();
  principal=actor(100,['*'],'admin');
  const initial=(await create.loader(args(state,undefined,1,'GET'))).layout;
  const key='custom_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const other='custom_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const fields=[...initial.fields.map(f=>['special_note','phone','is_vip'].includes(f.id)?{...f,hidden:true}:f),
    {id:key,label:'Install note',kind:'text',section:'contact',hidden:false,rule:'optional',source:'',equals:''},
    {id:other,label:'Other note',kind:'text',section:'service',hidden:false,rule:'optional',source:'',equals:''}];
  const config=new FormData();
  config.set('intent','entry-layout');
  config.set('layout',JSON.stringify({revision:initial.revision,fields,sections:initial.sections}));
  const saved=await call(create.action,args(state,config));
  assert.ok((saved instanceof Response?await saved.json():saved).saved);
  const revision=(await create.loader(args(state,undefined,1,'GET'))).layout.revision;
  state.sqlite.prepare("UPDATE customers SET special_note='Private legacy note',is_vip=1,balance=432 WHERE id=1").run();
  state.sqlite.prepare("INSERT INTO customer_entry_values(id,custom_form_data) VALUES(1,?)").run(JSON.stringify({[key]:'old',[other]:'retain'}));
  const body=form({intent:'entry-parity',entry_revision:String(revision),[key]:'old'});
  body.delete('phone');
  body.delete('monthly_bill');
  body.set('special_note','must not overwrite');
  const before=row(state);
  const beforeWrites=state.writes;
  assertSaved(await call(edit.action,args(state,body)),'Configured Edit no-op');
  assert.deepEqual(row(state),before);
  assert.equal(state.writes,beforeWrites);
  body.set('name','Updated fixture customer');
  body.set(key,'updated');
  assertSaved(await call(edit.action,args(state,body)),'Configured Edit update');
  const after=row(state);
  assert.equal(after.id,before.id);
  assert.equal(after.name,'Updated fixture customer');
  for(const field of ['phone','special_note','is_vip','monthly_bill','balance','client_code','username','nid_photo_key','mikrotik_router_id'])assert.equal(after[field],before[field],field+' must remain unchanged');
  assert.equal(currentBack(state),originalBack);
  assert.equal(state.sqlite.prepare("SELECT COUNT(*) n FROM customers").get().n,2);
  assert.deepEqual(JSON.parse(state.sqlite.prepare("SELECT custom_form_data FROM customer_entry_values WHERE id=1").get().custom_form_data),{[key]:'updated',[other]:'retain'});
  body.set('entry_revision',String(revision-1));
  body.set('name','stale update');
  assertFailure(await call(edit.action,args(state,body)),'Stale form layout');
  assert.equal(row(state).name,'Updated fixture customer');
  principal=actor();
  state.sqlite.close();
}

// #826: reuse the authorized Add form configuration action and remain in Edit.
{
  const state=fixture();
  const quick=new FormData();
  quick.set('intent','quick-add-location');
  quick.set('category','sub-zone');
  quick.set('parent_id','90');
  quick.set('location_name','Fixture sub-zone');
  principal=actor();
  assertFailure(await call(edit.action,args(state,quick)),'Unauthorized quick add');
  principal=actor(100,['*'],'admin');
  const result=await call(edit.action,args(state,quick));
  assert.ok(result instanceof Response&&result.status===200);
  assert.ok((await result.json()).saved);
  assert.equal(state.sqlite.prepare("SELECT parent_id FROM config_options WHERE name='Fixture sub-zone'").get().parent_id,90);
  assert.equal(state.sqlite.prepare("SELECT COUNT(*) n FROM customers").get().n,2);
  principal=actor();
  state.sqlite.close();
}

// #826: existing published values are scoped to one customer and only changed
// visible values are written, while a stale publication is rejected.
{
  const state=fixture();
  principal=actor(100,['*'],'admin');
  state.sqlite.exec(`CREATE TABLE erp_ui_revisions(id INTEGER PRIMARY KEY,config_json TEXT);
    CREATE TABLE erp_ui_publication(singleton INTEGER PRIMARY KEY,revision_id INTEGER);
    CREATE TABLE erp_ui_field_values(id INTEGER PRIMARY KEY,entity TEXT,field_key TEXT,customer_id INTEGER,value_json TEXT,edited_by INTEGER,updated_at TEXT,UNIQUE(customer_id,field_key));
    INSERT INTO erp_ui_publication VALUES(1,1);`);
  const field=(key,visible)=>({key,source:'custom',label:{en:key,bn:key},type:'text',visible,required:false,width:1});
  const config={forms:[{entity:'customer',sections:[{key:'test',visible:true,label:{en:'Details',bn:'Details'},fields:[field('fixture_note',true),field('hidden_note',false)]}]}]};
  state.sqlite.prepare('INSERT INTO erp_ui_revisions VALUES(1,?)').run(JSON.stringify(config));
  const put=state.sqlite.prepare("INSERT INTO erp_ui_field_values(entity,field_key,customer_id,value_json,edited_by) VALUES('customer',?,?,?,100)");
  put.run('fixture_note',1,JSON.stringify('old'));
  put.run('hidden_note',1,JSON.stringify('private legacy'));
  put.run('fixture_note',2,JSON.stringify('other customer'));
  const initial=await edit.loader(args(state,undefined,1,'GET'));
  assert.equal(initial.publishedValues.fixture_note,'old');
  assert.ok(!Object.hasOwn(initial.publishedValues,'hidden_note'));
  assert.equal(initial.publishedSections[0].fields.length,1);
  const body=form({intent:'entry-parity',entry_revision:String(initial.entryLayout.revision),published_revision:initial.publishedRevision,'ui_field.fixture_note':'new'});
  assertSaved(await call(edit.action,args(state,body)),'Published edit');
  const get=state.sqlite.prepare('SELECT value_json FROM erp_ui_field_values WHERE customer_id=? AND field_key=?');
  assert.equal(JSON.parse(get.get(1,'fixture_note').value_json),'new');
  assert.equal(JSON.parse(get.get(1,'hidden_note').value_json),'private legacy');
  assert.equal(JSON.parse(get.get(2,'fixture_note').value_json),'other customer');
  body.set('ui_field.hidden_note','forged');
  assertFailure(await call(edit.action,args(state,body)),'Hidden published field');
  body.delete('ui_field.hidden_note');
  body.set('published_revision','stale');
  assertFailure(await call(edit.action,args(state,body)),'Stale publication');
  principal=actor();
  state.sqlite.close();
}

// Scoped choices, copied addresses and package metadata are resolved in the real form action.
{
  const state=fixture();
  for (const field of ['name','mobile_number','protocol_type','zone','connection_type','package_id','client_type','billing_status','connection_date','billing_start_month','expire_date']) {
    const incomplete=newForm();incomplete.set(field,'');
    assert.equal((await call(create.action,args(state,incomplete))).field,field);
  }
  const noProfile=newForm({protocol_type:'pppoe'});
  assert.equal((await call(create.action,args(state,noProfile))).field,'mikrotik_profile');
  assert.equal(state.writes,0);
  const routed=await create.loader(args(state,undefined,1,'GET'));
  assert.deepEqual([...routed.staff],['Fixture staff']);
  assert.deepEqual(Array.from(routed.packages,p=>p.id),[1]);
  const details=newForm({mobile_number:'01700000001',phone:'',connected_by:'Fixture staff',present_address:'Example road',permanent_address:'Old',same_as_present:'1',billing_start_month:'2026-11'});
  state.sqlite.exec("UPDATE packages SET mikrotik_profile_name='Demo 30M' WHERE id=1");
  assertSaved(await call(create.action,args(state,details)),'Scoped onboarding');
  assert.equal(lastCreateInput.permanent_address,'Example road');
  assert.equal(lastCreateInput.phone,'01700000001');
  assert.equal(lastCreateInput.connected_by,'Fixture staff');
  assert.equal(lastCreateInput.server_name,'Fixture router');
  assert.equal(lastCreateInput.mikrotik_profile,'Demo 30M');
  const before=state.writes;
  details.set('connected_by','Other branch staff');
  assert.equal((await call(create.action,args(state,details))).field,'connected_by');
  details.set('connected_by','Fixture staff');details.set('package_id','2');
  assert.equal((await call(create.action,args(state,details))).field,'package_id');
  assert.equal(state.writes,before);
  state.sqlite.close();
}

// Only an authorized, explicit edit changes a customer's rate.
{
  const state=fixture();
  for(const invalid of ["","NaN","-1","10000000.01","999.999","2e3"]) {
    assert.equal((await call(create.action,args(state,newForm({monthly_bill_override:invalid})))).field,"monthly_bill_override");
  }
  principal=actor(100,["customers.create"]);
  assert.equal((await create.loader(args(state,undefined,1,"GET"))).canEditMonthlyBill,false);
  assert.equal((await call(create.action,args(state,newForm({monthly_bill_override:"499"})))).field,"monthly_bill_override");
  assert.equal(state.writes,0);
  principal=actor();
  assertSaved(await call(create.action,args(state,newForm({monthly_bill_override:"499.50"}))),'Manual monthly charge');
  const saved=state.sqlite.prepare("SELECT monthly_bill FROM customers WHERE client_code='FIXTURE-NEW'").get();
  assert.equal(saved.monthly_bill,499.50);
  const audit=JSON.parse(state.sqlite.prepare("SELECT changes_json FROM customer_audit_logs ORDER BY id DESC LIMIT 1").get().changes_json);
  assert.equal(audit.monthly_bill,499.50);assert.equal(audit.package_price,1000);
  state.sqlite.close();
}

// KYC remains intact after the uploads. Remarks fills the gap after the
// registration number without mutating persisted form settings.
{
  const definition=await load('app/lib/customer-entry.ts',{real:true});
  if(definition.status!=='evaluated')await definition.evaluate();
  const {initialFields,initialSections,visibleEntryFields}=definition.namespace;
  const ids=(fields,section)=>Array.from(visibleEntryFields(fields,section),f=>f.id);
  const fields=Array.from(initialFields,f=>Object.freeze({...f}));
  Object.freeze(fields);
  const before=JSON.stringify(fields);
  const originalIdentity=fields.filter(f=>f.section==='identity').map(f=>f.id);
  const expected=originalIdentity.filter(id=>id!=='special_note');
  expected.splice(expected.indexOf('registration_form_no')+1,0,'special_note');
  expected.push('ekyc');
  assert.deepEqual(ids(fields,'identity'),expected);
  assert.deepEqual(ids(fields,'contact'),fields.filter(f=>f.section==='contact'&&f.id!=='ekyc').map(f=>f.id));
  for(const section of ['network','service'])assert.deepEqual(ids(fields,section),fields.filter(f=>f.section===section).map(f=>f.id));
  const visibleAll=initialSections.flatMap(({id})=>ids(fields,id));
  assert.equal(visibleAll.filter(id=>id==='ekyc').length,1);
  assert.equal(visibleAll.filter(id=>id==='special_note').length,1);
  assert.equal(JSON.stringify(fields),before,'Saved layout remains byte-for-byte unchanged');
  // Hidden controls stay hidden. If either registration or Remarks is
  // unavailable, keep the preceding approved KYC layout.
  const hiddenNote=fields.map(f=>f.id==='special_note'?{...f,hidden:true}:f);
  for(const {id} of initialSections)assert.deepEqual(ids(hiddenNote,id),hiddenNote.filter(f=>f.section===id&&!f.hidden).map(f=>f.id));
  const hiddenKyc=fields.map(f=>f.id==='ekyc'?{...f,hidden:true}:f);
  assert.deepEqual(ids(hiddenKyc,'identity'),expected.filter(id=>id!=='ekyc'));
  const hiddenRegistration=fields.map(f=>f.id==='registration_form_no'?{...f,hidden:true}:f);
  const fallback=originalIdentity.filter(id=>id!=='registration_form_no');
  fallback.splice(fallback.indexOf('special_note'),0,'ekyc');
  assert.deepEqual(ids(hiddenRegistration,'identity'),fallback);
  const customSection='section_11111111-1111-4111-8111-111111111111';
  const customized=fields.map(f=>f.id==='special_note'?{...f,section:customSection,label:'Custom remarks'}:f);
  const snapshot=JSON.stringify(customized);
  assert.deepEqual(ids(customized,customSection),['ekyc']);
  assert.deepEqual(ids(customized,'identity'),expected.filter(id=>id!=='ekyc'));
  assert.ok(!ids(customized,'contact').includes('ekyc'));
  assert.equal(JSON.stringify(customized),snapshot);
  for(const route of ['customers.new.tsx','customers.$customerId.edit.tsx']){
    const source=fs.readFileSync(path.join(root,'app/routes',route),'utf8');
    assert.ok(source.includes('const visible=visibleEntryFields(layout.fields,section);'));
    assert.equal((source.match(/ekyc:<div className="client-identity-check">/g)||[]).length,1);
  }
  console.log('PASS Registration/Remarks and Smart KYC placement: shared display order, hidden settings, custom sections and no mutation');
}

// A form manager can change onboarding rules. In-use definitions are protected in SQLite.
{
  const state=fixture(), db=state.env.DB;
  const ordinary=actor();
  const manager=actor(100,['customers.create','customers.update','customers.form.manage']);
  const defaults=(await create.loader(args(state,undefined,1,'GET'))).layout;
  assert.ok(defaults.fields.find(f=>f.id==='client_code').rule==='required');
  const key='custom_11111111-1111-4111-8111-111111111111';
  const extra={id:key,label:'Install note',kind:'text',section:'contact',hidden:false,rule:'when',source:'protocol_type',equals:'ipoe'};
  const fields=[...defaults.fields.map(f=>f.id==='client_code'?{...f,rule:'optional'}:f),extra];
  const definition=await load('app/lib/customer-entry.ts',{real:true});
  if(definition.status!=='evaluated') await definition.evaluate();
  const checkValue=definition.namespace.customValueError;
  assert.equal(checkValue({...extra,kind:'number'},'-12.5'),'');
  assert.equal(checkValue({...extra,kind:'date'},'2028-02-29'),'');
  assert.ok(checkValue({...extra,kind:'number'},'twelve'));
  assert.ok(checkValue({...extra,kind:'date'},'2026-02-29'));
  function settings(revision,fields,sections=defaults.sections){
    const body=new FormData();body.set('intent','entry-layout');body.set('layout',JSON.stringify({revision,fields,sections}));
    return call(create.action,args(state,body)).then(result=>result instanceof Response?result.json():result);
  }
  assert.match((await settings(0,fields)).error,/permission/i);
  principal=manager;
  assert.ok((await settings(0,fields)).saved);
  assert.match((await settings(0,fields)).error,/another administrator/i);
  const client=newForm();client.delete('client_code');
  assert.equal((await call(create.action,args(state,client))).field,key);
  const raw=await load('app/lib/db.ts',{real:true});if(raw.status!=='evaluated') await raw.evaluate();
  const record=await raw.namespace.createCustomer(db,{name:'Layout test',phone:'01',client_code:'LAYOUT'},undefined,undefined,undefined,{[key]:'A note'},1);
  const id=record.meta.last_row_id;
  const formJson=async()=> (await db.prepare("SELECT custom_form_data FROM customer_entry_values WHERE id=?").bind(id).first()).custom_form_data;
  assert.equal(JSON.parse(await formJson())[key],'A note');
  assert.ok((await create.loader(args(state,undefined,1,'GET'))).used.includes(key));
  assert.match((await settings(1,fields.filter(f=>f.id!==key))).error,/contains customer data/i);
  assert.match((await settings(1,fields.map(f=>f.id===key?{...f,hidden:true}:f))).error,/contains customer data/i);
  assert.match((await settings(1,fields.map(f=>f.id===key?{...f,kind:'number'}:f))).error,/contains customer data/i);
  const clear=new FormData();clear.set('intent','extra-values');clear.set(key,'');clear.set('previous',await formJson());
  principal=actor(100,['*'],'admin');
  assert.ok((await call(edit.action,args(state,clear,id))).extraSaved);
  assert.ok((await settings(1,fields.filter(f=>f.id!==key))).saved);
  await assert.rejects(raw.namespace.createCustomer(db,{name:'Race',phone:'01',client_code:'RACE'},undefined,undefined,undefined,{[key]:'stale'}),/field_unavailable/);
  assert.equal(state.sqlite.prepare("SELECT COUNT(*) n FROM customers WHERE client_code='RACE'").get().n,0);
  await assert.rejects(raw.namespace.createCustomer(db,{name:'Stale rules',phone:'01',client_code:'RULES'},undefined,undefined,undefined,{},1),/settings changed/);
  assert.equal(state.sqlite.prepare("SELECT COUNT(*) n FROM customers WHERE client_code='RULES'").get().n,0);
  const newSection={id:'section_11111111-1111-4111-8111-111111111111',label:'Installation details'};
  const sections=[newSection,...defaults.sections];
  const requiredExtra={...extra,section:newSection.id,rule:'required',source:'',equals:''};
  const arranged=[...defaults.fields,requiredExtra];
  principal=ordinary;
  assert.match((await settings(2,arranged,sections)).error,/permission/i);
  principal=manager;
  assert.ok((await settings(2,arranged,sections)).saved);
  const updated=await create.loader(args(state,undefined,1,'GET'));
  assert.deepEqual({...updated.layout.sections[0]},newSection);
  assert.equal(updated.layout.fields.find(f=>f.id===key).section,newSection.id);
  assert.equal((await call(create.action,args(state,newForm()))).field,key);
  assert.ok((await settings(3,arranged,defaults.sections)).error);
  assert.ok((await settings(3,arranged,[newSection,...sections])).error);
  const relocated=arranged.map(f=>f.id===key?{...f,section:'service'}:f);
  assert.ok((await settings(3,relocated,defaults.sections)).saved);
  principal=ordinary;state.sqlite.close();
}

// Exercise the real persistence helper separately from the ambiguous-write failure stub.
{
  const state=fixture();
  const module=await load('app/lib/db.ts',{real:true});await module.evaluate();
  const input={name:'Sample',phone:'01700000001',package_id:'1',client_code:'TEST-NEW',monthly_bill:3,
    connection_date:'2026-11-01',billing_start_month:'2026-12',expire_date:'2026-12-18',connected_by:'First; Second'};
  const saved=await module.namespace.createCustomer(state.env.DB,input);
  const customer=row(state,saved.meta.last_row_id);
  assert.equal(customer.monthly_bill,1000);assert.equal(customer.connected_by,'First; Second');
  for(const price of [0,499.50,10000000]) {
    const overridden=await module.namespace.createCustomer(state.env.DB,{...input,client_code:'CUSTOM-'+price},undefined,undefined,price);
    assert.equal(row(state,overridden.meta.last_row_id).monthly_bill,price);
  }
  assert.equal(state.sqlite.prepare('SELECT price FROM packages WHERE id=1').get().price,1000);
  assert.equal(customer.billing_start_month,'2026-12');assert.equal(customer.billing_day,18);
  assert.equal(customer.connection_date,input.connection_date);assert.equal(customer.expire_date,input.expire_date);
  await assert.rejects(module.namespace.createCustomer(state.env.DB,input),error=>error.field==='client_code');
  await assert.rejects(module.namespace.createCustomer(state.env.DB,{...input,billing_start_month:'2026-13'}),error=>error.field==='billing_start_month');
  state.sqlite.close();
}

// New clients receive two independent private objects, not duplicated front bytes.
{
  const state=fixture();
  const result=await call(create.action,args(state,newForm({nid_photo:image(),nid_back_photo:image('back')})));
  assertSaved(result,'Create with both sides');
  const created=state.sqlite.prepare('SELECT * FROM customers ORDER BY id DESC LIMIT 1').get();
  const back=currentBack(state,created.id);
  assert.match(created.nid_photo_key,/^customers\/pending\/.+-nid$/);
  assert.match(back,/^customers\/pending\/.+-nid-back$/);
  assert.notEqual(created.nid_photo_key,back);
  assert.deepEqual(Buffer.from(state.objects.get(created.nid_photo_key)),frontBytes);
  assert.deepEqual(Buffer.from(state.objects.get(back)),backBytes);
  assert.equal(state.puts.length,2);
  for(const upload of state.puts)assert.equal(upload.options.httpMetadata.cacheControl,'private, no-store');
  assert.equal(historyRows(state).filter(item=>item.customer_id===created.id&&item.object_key===back).length,1);
  assert.equal(state.deletes.length,0);
  state.sqlite.close();
}

// A submitted storage pointer must never attach another customer's private image.
{
  const state=fixture(),body=newForm();
  body.set('nid_photo_key','customers/2/99999999-9999-4999-8999-999999999999-nid');
  assertSaved(await call(create.action,args(state,body)),'Create with a forged raw NID pointer');
  assert.equal(lastCreateInput.nid_photo_key,undefined,'Only server-generated upload keys may reach createCustomer');
  const created=state.sqlite.prepare('SELECT * FROM customers ORDER BY id DESC LIMIT 1').get();
  assert.equal(created.nid_photo_key,null,'No uploaded front means no private front reference');
  assert.equal(state.puts.length,0);
  state.sqlite.close();
}

// A simultaneous replacement archives the former front and preserves earlier backs.
{
  const state=fixture();
  assertSaved(await call(edit.action,args(state,form({nid_photo:image(),nid_back_photo:image('back')}))),'Edit both sides');
  const front=row(state).nid_photo_key,back=currentBack(state);
  assert.match(front,/^customers\/1\/.+-nid$/);
  assert.notEqual(back,originalBack);assert.notEqual(front,back);
  assert.deepEqual(Buffer.from(state.objects.get(front)),frontBytes);
  assert.deepEqual(Buffer.from(state.objects.get(back)),backBytes);
  assert.equal(state.puts.length,2);
  const retained=historyRows(state).map(item=>item.object_key);
  assert.ok(retained.includes(originalFront)&&retained.includes(originalBack)&&retained.includes(back));
  assert.equal(state.deletes.length,0);
  state.sqlite.close();
}

// A back-only edit must be treated as a change, even when every profile field matches.
{
  const state=fixture();
  assertSaved(await call(edit.action,args(state,form({nid_back_photo:image('back')}))),'Back-only edit');
  const back=currentBack(state);
  assert.match(back,/^customers\/1\/.+-nid-back$/);
  assert.notEqual(back,originalBack);
  assert.equal(row(state).nid_photo_key,originalFront);
  assert.deepEqual(Buffer.from(state.objects.get(back)),backBytes);
  assert.equal(state.puts.length,1);
  assert.equal(historyRows(state).length,2,'Prior back version remains available');
  assert.ok(state.sqlite.prepare('SELECT changes_json FROM customer_audit_logs WHERE customer_id=1').get(),'Back-only save is audited');
  assert.equal(state.deletes.length,0);
  assert.ok(state.objects.has(originalFront)&&state.objects.has(originalBack));
  state.sqlite.close();
}

// An ordinary no-file submit leaves both the legacy front and current back intact.
{
  const state=fixture();
  const empty=new File([],'',{type:'application/octet-stream'});
  assertSaved(await call(edit.action,args(state,form({nid_photo:empty,nid_back_photo:empty}))),'No-image edit');
  assert.equal(row(state).nid_photo_key,originalFront);
  assert.equal(currentBack(state),originalBack);
  assert.equal(historyRows(state).length,1);
  assert.equal(state.puts.length,0);
  assert.equal(state.deletes.length,0);
  state.sqlite.close();
}

// Validate every selected file before storing the first valid file or writing D1.
for(const invalid of [new File(['fixture'],'bad.svg',{type:'image/svg+xml'}),new File(['not an image'],'spoof.png',{type:'image/png'}),new File([new Uint8Array(5*1024*1024+1)],'large.png',{type:'image/png'})]) {
  for(const [name,action] of [['create',create.action],['edit',edit.action]]) {
    const state=fixture();const before=createCalls;
    const result=await call(action,args(state,(name==='create'?newForm:form)({nid_photo:image(),nid_back_photo:invalid})));
    assertFailure(result,name+' with invalid second image');
    assert.equal(state.puts.length,0,name+' must validate the second image before the first R2 put');
    assert.equal(state.writes,0,name+' invalid uploads cannot write D1');
    assert.equal(createCalls,before,'Invalid selection cannot create a customer');
    assert.equal(state.deletes.length,0);
    state.sqlite.close();
  }
}

// Missing optional history schema fails before either upload or customer creation.
{
  const state=fixture({history:false});const before=createCalls;
  assertFailure(await call(create.action,args(state,newForm({nid_photo:image(),nid_back_photo:image('back')}))),'Create without history table');
  assert.equal(state.puts.length,0);assert.equal(state.writes,0);assert.equal(createCalls,before);
  state.sqlite.close();
}

// Missing permissions and out-of-scope customers cannot expose or mutate images.
for(const [who,id] of [[actor(100,[]),1],[null,1],[actor(),2]]) {
  principal=who;
  for(const [name,fn,method] of [['edit action',edit.action,'POST'],['edit loader',edit.loader,'GET']]) {
    const state=fixture();
    const denied=await call(fn,args(state,form({nid_photo:image(),nid_back_photo:image('back')}),id,method));
    if(id===2)assert.ok(denied instanceof Response&&denied.status===404,name+' must conceal out-of-scope customer');
    else if(method==='GET')assert.ok(denied instanceof Response&&denied.status===403,name+' must require edit permission');
    else assert.match(denied.error,/permission required/i,name+' must reject missing edit permission');
    assert.equal(state.puts.length,0);assert.equal(state.writes,0);assert.equal(state.deletes.length,0);
    assert.ok(!state.reads.some(sql=>/FROM customer_(?:document_history|kyc_documents|kyc_extended_documents)/.test(sql)),name+' must reject before private document reads');
    assert.ok(!state.reads.some(sql=>/SELECT \* FROM customers/.test(sql)),name+' must reject before reading the full profile');
    state.sqlite.close();
  }
}
principal=actor();

// Fail the append after the UPDATE has run: D1 batch rollback keeps both prior sides.
{
  const state=fixture();
  state.sqlite.exec("CREATE TEMP TRIGGER fail_nid_back BEFORE INSERT ON customer_document_history WHEN NEW.object_key GLOB '*-nid-back' BEGIN SELECT RAISE(ABORT,'Fixture history write failure'); END");
  let result;
  try{result=await call(edit.action,args(state,form({nid_photo:image(),nid_back_photo:image('back')})));}
  catch(error){assert.match(String(error),/Fixture history write failure/);result={error:String(error)};}
  assertFailure(result,'Failed document batch');
  assert.equal(row(state).nid_photo_key,originalFront,'Failed batch must roll back front replacement');
  assert.equal(currentBack(state),originalBack,'Failed batch must retain original back');
  assert.equal(historyRows(state).length,1,'History insertion must be atomic with front update');
  assert.equal(state.sqlite.prepare('SELECT COUNT(*) n FROM customer_audit_logs').get().n,0,'Failed save cannot leave a success audit');
  assert.ok(state.objects.has(originalFront)&&state.objects.has(originalBack),'Existing R2 documents must remain');
  assert.ok(!state.deletes.includes(originalFront)&&!state.deletes.includes(originalBack),'Cleanup must never delete earlier committed documents');
  state.sqlite.close();
}

// A lost success response is ambiguous: committed references must still point to images.
{
  const state=fixture();state.failAfterCommit=true;
  assertFailure(await call(edit.action,args(state,form({nid_photo:image(),nid_back_photo:image('back')}))),'Lost commit response');
  const front=row(state).nid_photo_key,back=currentBack(state);
  assert.notEqual(front,originalFront);assert.notEqual(back,originalBack);
  assert.ok(state.objects.has(front)&&state.objects.has(back),'A committed image must not be deleted because its success response was lost');
  assert.equal(state.deletes.length,0);
  state.sqlite.close();
}

// A failure after createCustomer committed cannot remove its front document.
{
  const state=fixture();
  state.sqlite.exec("CREATE TEMP TRIGGER fail_created_back BEFORE INSERT ON customer_document_history WHEN NEW.object_key GLOB '*-nid-back' BEGIN SELECT RAISE(ABORT,'Fixture follow-up failure'); END");
  const result=await call(create.action,args(state,newForm({nid_photo:image(),nid_back_photo:image('back')})));
  assertFailure(result,'Create follow-up failure');
  const created=state.sqlite.prepare('SELECT * FROM customers ORDER BY id DESC LIMIT 1').get();
  assert.ok(created.id>2,'The committed customer must remain identifiable');
  assert.ok(state.objects.has(created.nid_photo_key),'Committed front image must not be deleted');
  assert.equal(state.deletes.length,0,'Do not delete uploaded objects after customer creation committed');
  state.sqlite.close();
}

// createCustomer may commit but lose its response before returning the new ID.
{
  const state=fixture();failCreateResponse=true;
  let result;
  try{result=await call(create.action,args(state,newForm({nid_photo:image(),nid_back_photo:image('back')})));}
  finally{failCreateResponse=false;}
  assertFailure(result,'Lost customer creation response');
  assert.match(result.error,/Client List/i,'An uncertain save must direct the operator to check Client List before retrying');
  const created=state.sqlite.prepare('SELECT * FROM customers ORDER BY id DESC LIMIT 1').get();
  assert.ok(created.id>2,'The fixture must commit customer creation before throwing');
  assert.ok(state.objects.has(created.nid_photo_key),'An uncertain create response must not remove the committed front');
  assert.equal(state.deletes.length,0,'Preserve uploaded objects when createCustomer may have committed');
  state.sqlite.close();
}

console.log('PASS: customer form actions save independent NID sides, retain prior versions, validate before writes, enforce edit scope and preserve committed images on failure');

{
  const state=fixture();
  state.sqlite.exec(fs.readFileSync("migrations/2026-11-27_customer_contact_cards.sql","utf8"));
  const bytes=Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA","base64");
  const privateCard=()=>new File([bytes],"fixture.webp",{type:"image/webp"});
  const payload=()=>form({contact_card_image:privateCard(),contact_card_type:"visiting",contact_card_company:"Fixture Company"});
  principal=actor(100,["customers.view","customers.update"]);
  assertFailure(await call(edit.action,args(state,payload())),"Contact card cannot be written without private-document scope");
  assert.equal(state.puts.length,0);
  principal=actor();
  assertSaved(await call(edit.action,args(state,payload())),"Card-only Edit attaches the private card");
  const saved=state.sqlite.prepare("SELECT customer_id, card_type, object_key FROM customer_contact_cards").get();
  assert.equal(saved.customer_id,1);
  assert.equal(saved.card_type,"visiting");
  assert.ok(state.objects.has(saved.object_key));
  assert.equal(row(state).nid_photo_key,originalFront);
  assert.equal(state.puts[0].options.httpMetadata.cacheControl,"private, no-store");
}

{
  const state=fixture();
  state.sqlite.exec(fs.readFileSync("migrations/2026-11-27_customer_contact_cards.sql","utf8"));
  state.sqlite.exec(`
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO settings VALUES('timezone','Asia/Dhaka');
    CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,wallet_mode TEXT);
    INSERT INTO pops VALUES(100,1,'prepaid');
    UPDATE packages SET mikrotik_router_id=10 WHERE id=2;
    CREATE TABLE pop_tariffs(id INTEGER PRIMARY KEY,pop_id INTEGER,package_id INTEGER,status TEXT,admin_buy_minor INTEGER,
      pop_rate_minor INTEGER,customer_mrp_minor INTEGER,effective_from TEXT,effective_to TEXT);
    INSERT INTO pop_tariffs VALUES(1,100,1,'active',40000,50000,100000,NULL,NULL),(2,100,2,'active',60000,75000,130000,NULL,NULL);
    CREATE TABLE pop_tariff_adjustments(pop_id INTEGER,customer_id INTEGER,from_tariff_id INTEGER,to_tariff_id INTEGER,
      effective_date TEXT,remaining_days INTEGER,period_days INTEGER,admin_delta_minor INTEGER,company_delta_minor INTEGER,
      customer_delta_minor INTEGER,commission_delta_minor INTEGER,created_by INTEGER);
  `);
  const bytes=Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA","base64");
  principal=actor();
  assertSaved(await call(edit.action,args(state,form({package_id:"2",contact_card_image:new File([bytes],"fixture.webp",{type:"image/webp"}),contact_card_type:"company"}))),"POP package change and private card coexist");
  assert.deepEqual({...state.sqlite.prepare("SELECT package_id,monthly_bill FROM customers WHERE id=1").get()},{package_id:2,monthly_bill:1300});
  assert.deepEqual({...state.sqlite.prepare("SELECT pop_id,from_tariff_id,to_tariff_id FROM pop_tariff_adjustments WHERE customer_id=1").get()},{pop_id:100,from_tariff_id:1,to_tariff_id:2});
  assert.equal(state.sqlite.prepare("SELECT COUNT(*) n FROM customer_contact_cards WHERE customer_id=1").get().n,1);
  assert.equal(row(state).nid_photo_key,originalFront);
  console.log("PASS contact-card Edit continues to enforce scope and preserves atomic POP tariff integration");
}
