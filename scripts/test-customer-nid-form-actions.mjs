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
  'db.ts': {createCustomer: async (db,input) => {
    createCalls++;
    lastCreateInput = {...input};
    const result = await db.prepare('INSERT INTO customers(name,phone,client_code,username,package_id,status,monthly_bill,nid_photo_key,customer_photo_key,registration_form_photo_key) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .bind(String(input.name),String(input.phone),String(input.client_code),String(input.username),Number(input.package_id),'active',1000,input.nid_photo_key??null,input.customer_photo_key??null,input.registration_form_photo_key??null).run();
    if(failCreateResponse)throw new Error('Fixture lost customer creation response');
    return result;
  }},
};

async function load(filename) {
  const absolute = filename === 'react-router' ? filename : path.resolve(root,filename);
  if (modules.has(absolute)) return modules.get(absolute);
  const mock = mocks[path.basename(absolute)];
  if (mock) {
    const module = new vm.SyntheticModule(Object.keys(mock),function(){for(const [key,value] of Object.entries(mock))this.setExport(key,value);},{context,identifier:absolute});
    modules.set(absolute,module);return module;
  }
  let source = fs.readFileSync(absolute,'utf8');
  if (absolute.endsWith('/customers.new.tsx') || absolute.endsWith('/customers.$customerId.edit.tsx')) {
    // Preserve the actual loader/action and their data imports; exclude JSX only.
    const isNew = absolute.endsWith('/customers.new.tsx');
    const start = source.indexOf(isNew?'export async function loader(':'const editable =');
    const end = source.indexOf(isNew?'const inputStyle:':'const field:',start);
    assert.ok(start>=0&&end>start,'Customer server section must remain discoverable');
    const imports = source.split('\n').filter(line=>/^import .* from "\.\.\/lib\/(?!use-ui-language)/.test(line));
    source = imports.join('\n')+'\nimport {redirect} from "react-router";\n'+source.slice(start,end);
  }
  const module = new vm.SourceTextModule(stripTypeScriptTypes(source,{mode:'strip'}),{context,identifier:absolute});
  modules.set(absolute,module);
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

const textColumns = 'name phone email address client_code username status billing_status connection_date expire_date occupation special_note registration_form_no gender date_of_birth father_name mother_name mobile_number district upazila present_address permanent_address road_number house_number facebook_url linkedin_url twitter_url server_name protocol_type mikrotik_profile connection_type cable_requirement_m fiber_code core_number core_color device_type device_serial vendor purchase_date client_profile client_type reference_by connected_by assigned_to affiliate_id nid_number nid_number_ciphertext pppoe_secret_ciphertext customer_photo_key nid_photo_key registration_form_photo_key archived_at created_at updated_at';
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
    CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,box_id INTEGER,mikrotik_router_id INTEGER,monthly_bill REAL DEFAULT 1000,billing_day INTEGER,latitude REAL,longitude REAL,is_vip INTEGER DEFAULT 0,${textColumns.split(' ').map(column=>column+' TEXT').join(',')});
    CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,price REAL,is_active INTEGER,mikrotik_router_id INTEGER,speed_mbps INTEGER);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,branch_id INTEGER,pop_id INTEGER,is_active INTEGER,connection_mode TEXT);
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER);
    CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
    CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
    CREATE TABLE config_options(id INTEGER PRIMARY KEY,category TEXT,name TEXT,code TEXT,parent_id INTEGER,status TEXT);
    CREATE TABLE customer_audit_logs(id INTEGER PRIMARY KEY,customer_id INTEGER,action TEXT,changes_json TEXT);
    CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
    INSERT INTO staff VALUES(100,'Fixture staff',1),(200,'Other branch staff',1);
    INSERT INTO erp_mikrotik_routers VALUES(10,'Fixture router',1,100,1,'direct_api'),(20,'Other router',2,200,1,'direct_api');
    INSERT INTO packages VALUES(1,'Fixture package',1000,1,10,20),(2,'Other package',1000,1,20,20);
    INSERT INTO staff_branch_scopes VALUES(100,1,100),(200,2,200);
  `);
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
function newForm(files={}){const value=form(files);value.set('client_code','FIXTURE-NEW');value.set('username','fixture-new');return value;}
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
