import {mkdir,mkdtemp,readFile,writeFile,copyFile,rename,realpath,rm,statfs,lstat,open} from 'node:fs/promises';
import {join,relative,resolve,isAbsolute,dirname,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {seal,unseal,hashFile,unsealNetworkConfigBundle} from './archive.mjs';
const exec=promisify(execFile),helper=fileURLToPath(new URL('./snapshot.py',import.meta.url));
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);
const inside=(base,path)=>{const r=relative(base,path);return r!==''&&!r.startsWith('..'+sep)&&r!=='..'&&!isAbsolute(r)};
const missing=async p=>{try{await lstat(p);return false}catch(e){if(e.code==='ENOENT')return true;throw e}};
async function privateDirectory(path){await mkdir(path,{recursive:true,mode:0o700});if((await lstat(path)).isSymbolicLink())throw Error('Symlink directory refused');return realpath(path)}
async function retireScratch(root,path){
 if(!inside(root,path)||!inside(root,await realpath(path)))throw Error('Invalid temporary directory');
 await rm(path,{recursive:true});
}
async function persist(path,data){const temp=path+'.'+randomUUID()+'.tmp',file=await open(temp,'wx',0o600);try{await file.writeFile(JSON.stringify(data));await file.sync()}finally{await file.close()}await rename(temp,path)}
export async function setup(configFile){
 const config=await realpath(configFile),cfg=JSON.parse(await readFile(config,'utf8'));
 if(typeof cfg.tenant!=='string'||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(cfg.tenant))throw Error('Invalid tenant');
 const archiveBase=await realpath(cfg.archive_root),recoveryBase=await realpath(cfg.recovery_root);
 if(archiveBase===recoveryBase||inside(archiveBase,recoveryBase)||inside(recoveryBase,archiveBase))throw Error('Recovery and archive roots must be separate');
 for(const path of [cfg.sqlite_source,cfg.export_config,config].filter(Boolean)){
  const p=await realpath(path);if(inside(archiveBase,p)||inside(recoveryBase,p))throw Error('Recovery storage overlaps a source');
 }
 const archives=await privateDirectory(join(archiveBase,cfg.tenant)),recovery=await privateDirectory(join(recoveryBase,cfg.tenant));
 const key=process.env[cfg.key_env];if(!/^[0-9a-f]{64}$/i.test(key||''))throw Error('32-byte archive key required');
 return {cfg,config,archives,recovery,key:Buffer.from(key,'hex')};
}
async function snapshot(ctx,command,file){
 await exec(ctx.cfg.python||'python3',[helper,command,ctx.config,file],{windowsHide:true,timeout:3300000,maxBuffer:65536});
}
async function verified(ctx,archive,out){
 if(!uuid(archive))throw Error('Invalid archive ID');
 const source=await realpath(join(ctx.archives,archive));if(!inside(ctx.archives,source))throw Error('Invalid archive root');
 const hashes={};
 for(const name of ['database','configuration']){
  const path=join(source,name+'.gcm');if((await lstat(path)).isSymbolicLink())throw Error('Invalid archive member');
  hashes[name]=await unseal(path,join(out,name),ctx.key,[ctx.cfg.tenant,archive,name]);
 }
 await snapshot(ctx,'verify',join(out,'database'));return hashes;
}
async function loadState(ctx){
 const path=join(ctx.recovery,'active.json');
 if(await missing(path))return {active:null,previous:null,lastJob:null};
 const state=JSON.parse(await readFile(path,'utf8'));
 for(const entry of [state.active,state.previous].filter(Boolean))if(!uuid(entry.slot)||!uuid(entry.archive))throw Error('Invalid recovery state');
 return state;
}
async function checkSlot(ctx,entry){
 const dir=await realpath(join(ctx.recovery,entry.slot));if(!inside(ctx.recovery,dir))throw Error('Invalid restore slot');
 for(const name of ['database','configuration'])if(await hashFile(join(dir,name))!==entry.hashes[name])throw Error('Recovery slot integrity failed');
 await snapshot(ctx,'verify',join(dir,'database'));
}
export async function runJob(ctx,job){
 if(!uuid(job.id))throw Error('Invalid job');
 const state=await loadState(ctx),pointer=join(ctx.recovery,'active.json');
 if(job.kind!=='backup'&&state.lastJob===job.id){await checkSlot(ctx,state.active);return 'Recovery slot verified'}
 if(job.kind==='rollback'){
  if(!state.previous)throw Error('Previous slot unavailable');
  await checkSlot(ctx,state.previous);
  await persist(pointer,{active:state.previous,previous:state.active,lastJob:job.id});return 'Previous isolated slot verified and selected';
 }
 const scratch=await mkdtemp(join(ctx.recovery,'.verify-'));
 try{
  if(job.kind==='backup'){
   const final=join(ctx.archives,job.id);
   if(await missing(final)){
    const building=await mkdtemp(join(ctx.archives,'.building-'));
    try{
     await snapshot(ctx,'snapshot',join(scratch,'source.db'));
     await copyFile(ctx.cfg.export_config,join(scratch,'source.config'));
     for(const [src,name] of [['source.db','database'],['source.config','configuration']])await seal(join(scratch,src),join(building,name+'.gcm'),ctx.key,[ctx.cfg.tenant,job.id,name]);
     // Authenticate both members before publishing the archive.
     for(const name of ['database','configuration'])await unseal(join(building,name+'.gcm'),join(scratch,name),ctx.key,[ctx.cfg.tenant,job.id,name]);
     await snapshot(ctx,'verify',join(scratch,'database'));
     if(await hashFile(join(scratch,'source.config'))!==await hashFile(join(scratch,'configuration')))throw Error('Configuration mismatch');
     await rename(building,final);
    }finally{if(!await missing(building))await retireScratch(ctx.archives,building)}
   }else{await verified(ctx,job.id,scratch)}
   return 'Encrypted database and configuration authenticated; SQLite and tenant checks passed';
  }
  if(job.kind!=='restore'||!uuid(job.archive))throw Error('Invalid recovery request');
  const hashes=await verified(ctx,job.archive,scratch),dest=join(ctx.recovery,job.id);
  const entry={slot:job.id,archive:job.archive,hashes};
  if(await missing(dest))await rename(scratch,dest);else await checkSlot(ctx,entry);
  await persist(pointer,{active:entry,previous:state.active,lastJob:job.id});return 'Isolated database and configuration verified and selected';
 }finally{if(!await missing(scratch))await retireScratch(ctx.recovery,scratch)}
}
async function request(ctx,body){
 const u=new URL(ctx.cfg.erp_origin);if(u.protocol!=='https:'||u.origin!==ctx.cfg.erp_origin)throw Error('Invalid installation origin');
 const token=process.env[ctx.cfg.token_env];if(!token||token.length<32)throw Error('Agent credential required');
 const r=await fetch(u.origin+'/api/recovery-agent',{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({tenant:ctx.cfg.tenant,...body}),signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error('Recovery control unavailable');return r.json();
}
async function serve(config){
 const ctx=await setup(config);
 for(;;){
  try{
   const state=await loadState(ctx),stats=await statfs(ctx.archives);
   const {job}=await request(ctx,{op:'claim',free:Math.min(Number.MAX_SAFE_INTEGER,stats.bavail*stats.bsize),active:state.active?.archive,previous:state.previous?.archive});
   if(job){
    let ok=false,detail='Host verification failed; last recovery pointer retained';
    const renew=setInterval(()=>{void request(ctx,{op:'renew',job:job.id,lease:job.lease}).catch(()=>{})},45000);
    try{detail=await runJob(ctx,job);ok=true}catch{console.error('Recovery job failed verification')}finally{clearInterval(renew)}
    await request(ctx,{op:'finish',job:job.id,lease:job.lease,ok,detail});
   }
  }catch{console.error('Recovery heartbeat unavailable')}
  await new Promise(resolve=>setTimeout(resolve,30000));
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 process.umask(0o077);
 if(process.argv[2]==='--decrypt-network-config'){
  const [source,target,keyEnv='BACKUP_ENCRYPTION_KEY']=process.argv.slice(3),hex=process.env[keyEnv];
  if(!source||!target||!/^[A-Z][A-Z0-9_]*$/.test(keyEnv)||!/^[a-f0-9]{64}$/i.test(hex||''))throw Error('Provide an encrypted bundle, a new output path and an environment variable containing the existing backup key');
  const key=Buffer.from(hex,'hex');try{const result=await unsealNetworkConfigBundle(source,target,key);console.log('Network configuration authenticated and decrypted to a new local file:',result)}finally{key.fill(0)}
 }else await serve(process.argv[2]);
}
