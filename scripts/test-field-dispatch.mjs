import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import vm from 'node:vm';
import ts from 'typescript';
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE staff(id PRIMARY KEY,name,role,is_active);CREATE TABLE customers(id PRIMARY KEY,name,client_code,mobile_number,phone);
CREATE TABLE tickets(id PRIMARY KEY,customer_id,ticket_number,status);CREATE TABLE staff_branch_scopes(staff_id);
CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key,module,action,description);CREATE TABLE roles(id,role_key);CREATE TABLE role_permissions(role_id,permission_id,allowed);
INSERT INTO staff VALUES(1,'Tech','staff',1),(2,'Other','staff',1);INSERT INTO customers VALUES(3,'Client','C-3','01712345678',NULL);`);
db.exec(readFileSync('migrations/2026-11-30-field-dispatch.sql','utf8'));
const DB={prepare(sql){const st=db.prepare(sql);const wrap=(...p)=>({first:async()=>st.get(...p),run:async()=>({meta:st.run(...p)}),all:async()=>({results:st.all(...p)})});return {...wrap(),bind:wrap}},async batch(ops){db.exec('BEGIN');try{const rows=[];for(const op of ops)rows.push(await op.all());db.exec('COMMIT');return rows}catch(e){db.exec('ROLLBACK');throw e}}};
let actor=1,sms,tenant='t';
const deps={
 './auth.server':{getStaffSession:async()=>({staffId:actor}),hasPermission:()=>true,currentStaffPermissions:async()=>['*'],isSameOrigin:()=>true},
 './installation-identity.server':{installationTenant:async()=>tenant},
 './customer-onboarding-otp.server':{getCustomerOtpSecret:()=>'x',normalizeBangladeshMobile:v=>v,customerOtpHmacHex:async(k,v)=>Buffer.from(v).toString('base64')},
 './sms':{isSmsModuleEnabled:async()=>true,sendSms:async(db,number,message)=>{sms=message.match(/code: (\d{6})/)[1];return {success:true}}}
};
const m={exports:{},require:n=>deps[n],Response,crypto,console};
vm.runInNewContext(ts.transpileModule(readFileSync('app/lib/field-dispatch.server.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,m);
const action=v=>m.exports.fieldChange({DB},new Request('https://a.invalid',{method:'POST'}),v);
await action({op:'assign',ref:crypto.randomUUID(),kind:'connection',customer:'C-3',staff:1});
actor=2;await assert.rejects(action({op:'send',task:1}),e=>e.status===404);
actor=1;tenant='other';await assert.rejects(action({op:'send',task:1}),e=>e.status===404);
tenant='t';const {share}=await action({op:'start'});
const position={op:'position',latitude:22,longitude:90,accuracy:10,stamp:Date.now(),share};
await action(position);assert.equal(db.prepare('SELECT count(*) n FROM field_dispatch_locations').get().n,1);
await action({op:'stop'});await action({...position,stamp:Date.now()});assert.equal(db.prepare('SELECT count(*) n FROM field_dispatch_locations').get().n,0);
await action({op:'send',task:1});await assert.rejects(action({op:'send',task:1}),e=>e.status===429);
await assert.rejects(action({op:'complete',task:1,code:'000000'}),e=>e.status===409);
assert.equal(db.prepare('SELECT otp_attempts a FROM field_dispatch_tasks').get().a,1);
await action({op:'complete',task:1,code:sms});await assert.rejects(action({op:'complete',task:1,code:sms}),e=>e.status===404);
console.log('Scoped technician assignments, foreground consent, stale GPS, OTP throttling and one-time completion passed');
