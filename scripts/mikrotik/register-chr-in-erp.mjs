#!/usr/bin/env node
// Offline host bootstrap for a dedicated local lab inventory. No Cloudflare or remote DB client.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes, randomUUID} from 'node:crypto';
import {closeSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {encryptRouterPassword, decryptRouterPassword} from '../../app/lib/mikrotik-credentials.server.ts';
import {legacyPolicy} from '../../app/lib/mikrotik-workspace.ts';

const arg=process.argv.slice(2);
if(arg.length>1) throw Error('Usage: register-chr-in-erp.mjs [private-local-lab-directory]');
const dir=resolve(arg[0]??'/var/lib/mikrotik-chr/erp-lab');
const guest=resolve(process.env.CHR_STATE_DIR??'/var/lib/mikrotik-chr');
const source=fileURLToPath(new URL('../../',import.meta.url));
const cfg=JSON.parse(readFileSync(join(guest,'settings.json'),'utf8'));
const credentials=JSON.parse(readFileSync(join(guest,'credentials','registration.json'),'utf8'));
if(!existsSync(join(guest,'ready'))||!credentials.api||!credentials.snmp)throw Error('Commission the lab guest first');
mkdirSync(dir,{mode:0o700,recursive:true});
if(realpathSync(dir)!==dir || (process.platform!=='win32' && ((lstatSync(dir).mode&0o077)||lstatSync(dir).uid!==process.getuid())))throw Error('Use a private directory owned by the local operator');
const appId=0x4a434852;
const manifestPath=process.env.CHR_STAGING_MANIFEST;
let staging;
if(manifestPath){
 regular(manifestPath);
 staging=JSON.parse(readFileSync(manifestPath,'utf8'));
 if(staging.environment!=='local-staging'||!/^[-a-zA-Z0-9_]{1,96}$/.test(staging.tenant)||![staging.database,staging.key_file].every(f=>typeof f==='string'&&resolve(f)===f))throw Error('Expected an explicit local-staging manifest with absolute SQLite and vault-key paths');
 regular(staging.database);regular(staging.key_file);
}
const filename=staging?.database??join(dir,'erp-lab.sqlite'),keyfile=staging?.key_file??join(dir,'vault.key');

function regular(file) {
 const st=lstatSync(file);
 if(!st.isFile()||st.nlink!==1||realpathSync(file)!==file||(process.platform!=='win32'&&(st.mode&0o077)))throw Error('Untrusted lab state');
}
function createKey(){
 if(!existsSync(keyfile)){
   if(existsSync(filename))throw Error('Missing original lab vault key');
   const tmp=keyfile+'.'+randomUUID();
   writeFileSync(tmp,randomBytes(32).toString('hex'),{mode:0o600,flag:'wx'});
   try{linkSync(tmp,keyfile);}catch(e){if(e.code!=='EEXIST')throw e;}finally{unlinkSync(tmp);}
 }
 regular(keyfile);return readFileSync(keyfile,'utf8').trim();
}
function buildInventory(db) {
 // These are the ERP's canonical table declarations. Only the lab inventory is bootstrapped here.
 db.exec(readFileSync(join(source,'schema.sql'),'utf8'));
 const table=(filename,name)=>{
   const sql=readFileSync(join(source,'migrations',filename),'utf8');
   const ddl=sql.match(new RegExp('CREATE TABLE IF NOT EXISTS '+name+'\\s*\\([\\s\\S]*?\\);','i'));
   if(!ddl)throw Error('Missing canonical table declaration: '+name);
   db.exec(ddl[0]);
 };
 for(const [file,name] of [
   ['0015_branch_pop_scope.sql','branches'],['0008_pop_module.sql','pops'],['0024_mikrotik_routers.sql','erp_mikrotik_routers'],
   ['2026-11-30-reseller-wallets.sql','reseller_wallet_installation'],['0012_rbac_payment_approvals.sql','erp_audit_logs'],
   ['2026-12-05-mikrotik-sync-workspace.sql','mikrotik_managed_routers'],['2026-12-05-mikrotik-sync-workspace.sql','mikrotik_sync_policy']
 ])table(file,name);
 for(const [file,pattern] of [
   ['0015_branch_pop_scope.sql',/ALTER TABLE pops ADD COLUMN branch_id[^;]*;/i],
   ['0038_branch_network_device_inventory.sql',/ALTER TABLE erp_mikrotik_routers ADD COLUMN branch_id[^;]*;/i],
   ['0038_branch_network_device_inventory.sql',/ALTER TABLE erp_mikrotik_routers ADD COLUMN pop_id[^;]*;/i]
 ]){
   const sql=readFileSync(join(source,'migrations',file),'utf8').match(pattern);
   if(!sql)throw Error('Missing canonical ownership migration');db.exec(sql[0]);
 }
 db.exec('PRAGMA application_id='+appId);
}
const key=createKey();
const tenant=staging?.tenant??('chr-lab-'+createHash('sha256').update(key).digest('hex').slice(0,16));
const ownerMarker='chr-lab:'+tenant;
const privateDb=filename+'.'+randomUUID()+'.new';
const newDb=!existsSync(filename);
if(newDb){closeSync(openSync(privateDb,'wx',0o600));}else{regular(filename);}
const db=new DatabaseSync(newDb?privateDb:filename);
let committed=false;
try{
 db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
 if(newDb){
   buildInventory(db);db.prepare('INSERT INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?)').run(tenant);
 }else if((!staging&&db.prepare('PRAGMA application_id').get().application_id!==appId) || db.prepare('SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1').get()?.tenant_id!==tenant){
   throw Error('Refusing to adopt a foreign installation or database');
 }
 const managed=db.prepare('SELECT m.router_id,m.endpoints_json,p.config_json,r.name,r.username,r.password_ciphertext,r.host,r.port,b.branch_code,o.pop_code,o.branch_id,r.branch_id AS router_branch FROM mikrotik_managed_routers m JOIN erp_mikrotik_routers r ON r.id=m.router_id JOIN branches b ON b.id=r.branch_id JOIN pops o ON o.id=r.pop_id JOIN mikrotik_sync_policy p ON p.router_id=m.router_id AND p.tenant_id=m.tenant_id WHERE m.tenant_id=? AND m.created_operation=?').get(tenant,ownerMarker);
 if(managed){
   const pol=JSON.parse(managed.config_json),ends=JSON.parse(managed.endpoints_json);
   if(managed.name!==cfg.name||managed.host!=='127.0.0.1'||managed.port!==18729||managed.username!=='erp-lab-read'||managed.branch_code!==ownerMarker||managed.pop_code!==ownerMarker||managed.branch_id!==managed.router_branch||pol.push!==false||!pol.pull||pol.routes.filter(r=>r.enabled).map(r=>r.key).sort().join()!=='api_ssl,snmp'||await decryptRouterPassword(managed.password_ciphertext,key)!==credentials.api||ends.snmp.host!=='127.0.0.1'||Number(ends.snmp.port)!==18161||await decryptRouterPassword(ends.snmp.cipher,key)!==credentials.snmp)throw Error('Lab ownership, credentials or protection drift; refusing overwrite');
 }else{
   const branch=db.prepare('INSERT INTO branches(branch_code,name) VALUES(?,?)').run(ownerMarker,'CHR Lab').lastInsertRowid;
   const pop=db.prepare('INSERT INTO pops(pop_code,name,branch_id,notes) VALUES(?,?,?,?)').run(ownerMarker,'Lab POP',branch,'Isolated CHR lab. Protected read-only router.').lastInsertRowid;
   for(const [table,id] of [['branches',branch],['pops',pop]]){
     const cols=db.prepare('select name from pragma_table_info(?)').all(table).map(c=>c.name);
     if(cols.includes('access_restricted')&&cols.includes('access_level'))db.prepare('UPDATE '+table+" SET access_restricted=1,access_level='read' WHERE id=?").run(id);
   }
   const cipher=await encryptRouterPassword(credentials.api,key);
   const router=db.prepare('INSERT INTO erp_mikrotik_routers(name,host,port,username,password_ciphertext,branch_id,pop_id) VALUES(?,?,?,?,?,?,?)').run(cfg.name,'127.0.0.1',18729,'erp-lab-read',cipher,branch,pop).lastInsertRowid;
   const endpoints={api_ssl:{host:'127.0.0.1',port:'18729',username:'erp-lab-read',tlsVerify:true,cipher},snmp:{host:'127.0.0.1',port:'18161',username:'',tlsVerify:false,cipher:await encryptRouterPassword(credentials.snmp,key)}};
   const pol=legacyPolicy([],true);pol.push=false;pol.pull=true;for(const r of pol.routes)r.enabled=['api_ssl','snmp'].includes(r.key);
   db.prepare("INSERT INTO mikrotik_managed_routers(tenant_id,router_id,role,endpoints_json,revision,last_operation,created_operation) VALUES(?,?,'POP',?,1,?,?)").run(tenant,router,JSON.stringify(endpoints),ownerMarker,ownerMarker);
   db.prepare('INSERT INTO mikrotik_sync_policy(tenant_id,router_id,revision,config_json) VALUES(?,?,1,?)').run(tenant,router,JSON.stringify(pol));
   db.prepare("INSERT INTO erp_audit_logs(action,module,entity_type,entity_id) VALUES('local.lab.router.register','network','router',?)").run(String(router));
 }
 db.exec('COMMIT');committed=true;
}finally{
 if(!committed){try{db.exec('ROLLBACK');}catch{}}
 db.close();
 if(newDb){try{if(committed)linkSync(privateDb,filename);}finally{unlinkSync(privateDb);}}
}
console.log(JSON.stringify({database:filename,tenant,router:cfg.name,pop:'Lab POP',protected:true}));
