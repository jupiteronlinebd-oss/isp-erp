import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
const localFS=new Set(['ext2','ext3','ext4','xfs','btrfs','zfs','apfs','hfs','ntfs','ntfs3','fuseblk','ufs']);
export async function safeDirectory(dir){
 const resolved=path.resolve(dir);
 const real=await fs.realpath(resolved);
 if(real!==resolved||!(await fs.lstat(resolved)).isDirectory())throw Error('Unsafe data directory');
 return resolved;
}
export async function diskInfo(dir){
 const d=await fs.statfs(await safeDirectory(dir),{bigint:true});
 const total=Number(d.blocks*d.bsize),free=Number(d.bavail*d.bsize);
 if(!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(free)||free<0||free>total)throw Error('Unknown disk capacity');
 return {total,free};
}
export function admitsWrite({total,free},extra,threshold=90){
 if(!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(free)||free<0||free>total||!Number.isSafeInteger(extra)||extra<0||threshold<50||threshold>90)return false;
 const reserve=Math.max(64*1024**2,Math.min(1024**3,total*.05),total*(100-threshold)/100);
 return free-extra>reserve;
}
export async function listEligibleMounts(){
 let mounts=[];
 if(process.platform==='linux'){
  const {stdout}=await exec('findmnt',['--json','--list','--output','TARGET,SOURCE,FSTYPE,OPTIONS'],{timeout:5000,maxBuffer:1024*1024});
  const blocks=JSON.parse((await exec('lsblk',['--json','--paths','--output','NAME,RM,HOTPLUG,TYPE'],{timeout:5000,maxBuffer:1024*1024})).stdout).blockdevices;
  const fixed=new Set();
  const visit=(items,eligible=true)=>{for(const item of items){const ok=eligible&&item.rm===false&&item.hotplug===false;if(ok)fixed.add(item.name);if(item.children)visit(item.children,ok);}};
  visit(blocks);
  mounts=JSON.parse(stdout).filesystems.filter(m=>localFS.has(m.fstype)&&!m.options.split(',').includes('ro')&&fixed.has(m.source.split('[')[0])).map(m=>m.target);
 }else if(process.platform==='win32'){
  const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command','Get-Partition | Where-Object { $_.DriveLetter -and (Get-Disk -Number $_.DiskNumber).BusType -in @("ATA","SATA","NVMe","SAS","RAID","Virtual") } | ForEach-Object { [string]$_.DriveLetter + ":" }'],{timeout:10000,maxBuffer:16384});
  mounts=stdout.trim().split(/\r?\n/).filter(m=>/^[A-Za-z]:$/.test(m)).map(m=>m+path.sep);
 }else if(process.platform==='darwin'){
  const {stdout}=await exec('mount',[],{timeout:5000,maxBuffer:1024*1024});
  for(const m of stdout.split('\n').map(l=>l.match(/^([^ ]+) on (.+) \((apfs|hfs),.*local/)).filter(Boolean)){
   try{
    const {stdout:info}=await exec('diskutil',['info','-plist',m[1]],{timeout:5000,maxBuffer:65536});
    if(/<key>Internal<\/key>\s*<true\s*\/>/.test(info))mounts.push(m[2]);
   }catch{/* Unknown device classification is ineligible */}
  }
 }
 const eligible=[];
 for(const mount of new Set(mounts)){
  try{
   await fs.access(mount,2);const d=await diskInfo(mount);
   eligible.push({mount,...d});
  }catch{/* read-only, linked, or inaccessible volumes are ineligible */}
 }
 return eligible.sort((a,b)=>b.free-a.free);
}
export async function selectDataDirectory(configured,auto=false){
 // Explicit existing paths remain authoritative. Never migrate or delete old stores.
 if(configured||!auto){
  const dir=path.resolve(configured||'./data');
  const existing=await fs.lstat(dir).catch(e=>{if(e.code!=='ENOENT')throw e;});
  if(existing)return safeDirectory(dir);
  const missing=[];let ancestor=dir;
  while(!await fs.lstat(ancestor).catch(e=>{if(e.code!=='ENOENT')throw e;})){missing.push(ancestor);const parent=path.dirname(ancestor);if(parent===ancestor)throw Error('Data mount unavailable');ancestor=parent;}
  await safeDirectory(ancestor);
  for(const name of missing.reverse()){await safeDirectory(path.dirname(name));await fs.mkdir(name,{mode:0o700});}
  return safeDirectory(dir);
 }
 for(const {mount} of await listEligibleMounts()){
  const candidate=path.join(mount,'jupiterbd-portable-log-agent');
  try{await fs.mkdir(candidate,{mode:0o700});return await safeDirectory(candidate);}
  catch{/* Existing paths are never adopted implicitly */}
 }
 throw Error('No eligible writable local disk; configure an approved directory');
}
