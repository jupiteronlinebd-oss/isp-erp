import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative,isAbsolute,sep} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {runJob,setup} from '../tools/disaster-recovery/agent.mjs';
const root=await mkdtemp(join(tmpdir(),'erp-recovery-fixture-'));
try{
 const archives=join(root,'archives'),recovery=join(root,'recovery'),source=join(root,'source.sqlite'),settings=join(root,'settings.json'),cfg=join(root,'agent.json');
 await mkdir(archives);await mkdir(recovery);await writeFile(settings,'{"locale":"bn"}');
 const db=new DatabaseSync(source);db.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY);CREATE TABLE settings(key,value);CREATE TABLE staff(id INTEGER PRIMARY KEY);CREATE TABLE tenant_installation_state(tenant_id);INSERT INTO tenant_installation_state VALUES('test-tenant');INSERT INTO customers VALUES(1);");db.close();
 process.env.FIXTURE_ARCHIVE_KEY=randomBytes(32).toString('hex');
 await writeFile(cfg,JSON.stringify({tenant:'test-tenant',erp_origin:'https://example.invalid',archive_root:archives,recovery_root:recovery,sqlite_source:source,export_config:settings,key_env:'FIXTURE_ARCHIVE_KEY',python:process.platform==='win32'?'python':'python3'}));
 const ctx=await setup(cfg),first=randomUUID(),second=randomUUID(),firstSlot=randomUUID(),secondSlot=randomUUID();
 await runJob(ctx,{id:first,kind:'backup'});await runJob(ctx,{id:first,kind:'backup'});
 await runJob(ctx,{kind:'restore',id:firstSlot,archive:first});
 const changed=new DatabaseSync(source);changed.exec('INSERT INTO customers VALUES(2)');changed.close();await writeFile(settings,'{"locale":"en"}');
 await runJob(ctx,{id:second,kind:'backup'});await runJob(ctx,{kind:'restore',id:secondSlot,archive:second});
 const pointer=join(ctx.recovery,'active.json'),state=()=>readFile(pointer,'utf8').then(JSON.parse);
 assert.equal((await state()).active.archive,second);
 const rollback={id:randomUUID(),kind:'rollback'};await runJob(ctx,rollback);await runJob(ctx,rollback);
 const after=await state();assert.equal(after.active.archive,first);assert.equal(after.previous.archive,second);
 const restored=new DatabaseSync(join(ctx.recovery,after.active.slot,'database'),{readOnly:true});
 assert.equal(restored.prepare('SELECT count(*) n FROM customers').get().n,1);restored.close();
 assert.equal(await readFile(join(ctx.recovery,after.active.slot,'configuration'),'utf8'),'{"locale":"bn"}');
 const path=join(ctx.archives,second,'database.gcm'),encrypted=await readFile(path);encrypted[35]^=1;await writeFile(path,encrypted);
 await assert.rejects(runJob(ctx,{id:randomUUID(),kind:'restore',archive:second}));
 assert.deepEqual(await state(),after);
 const live=new DatabaseSync(source,{readOnly:true});assert.equal(live.prepare('SELECT count(*) n FROM customers').get().n,2);live.close();
 console.log('Encrypted DB/config snapshots, integrity checks, isolated restore, idempotent rollback and tamper rejection passed');
}finally{
 const parent=await realpath(tmpdir()),target=await realpath(root),sub=relative(parent,target);
 if(!sub.startsWith('erp-recovery-fixture-')||sub.includes(sep)||isAbsolute(sub))throw Error('Invalid fixture cleanup');
 await rm(target,{recursive:true});
}
