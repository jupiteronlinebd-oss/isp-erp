// Node.js >=22, built-ins only. Stage 5B-1 draft.
// Raw syslog is not proof of subscriber attribution. Restrict router access at firewall.
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {gzipSync,gunzipSync} from 'node:zlib';
import {randomUUID} from 'node:crypto';
import {parseArgs} from 'node:util';
const {values:opts}=parseArgs({options:{url:{type:'string'},token:{type:'string'},id:{type:'string'},search:{type:'string'}},strict:true});
const dir=path.resolve(process.env.LOG_DATA_DIR||'./data');
const token=opts.token||process.env.ERP_PAIRING_TOKEN||process.env.LOG_PAIRING_TOKEN;
const id=opts.id||process.env.LOG_SERVER_ID;
const endpoint=new URL('/api/dnsb-collectors',opts.url||process.env.ERP_LOG_URL||'https://invalid.invalid');
if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||!id||!/^[a-f0-9]{64}$/.test(token||''))throw Error('Trusted HTTPS ERP URL, server ID and pairing token required');
endpoint.searchParams.set('suite','logs');endpoint.searchParams.set('op','heartbeat');
const allow=new Set((process.env.LOG_ALLOWED_SOURCE_IPS||'').split(',').map(x=>x.trim()).filter(Boolean));
if(!allow.size||[...allow].some(x=>net.isIP(x)!==4))throw Error('Explicit authorized router IPv4 addresses required');
await fs.mkdir(dir,{recursive:true,mode:0o700});
let cfg=null,udp=null,tcp=null,clients=new Set(),pending=[],size=0,dropped=0,paused=true,busy=false,configuring=false,stopped=false;
const batchLimit=512*1024,recordLimit=8192;
const integer=(x,a,b)=>Number.isSafeInteger(x)&&x>=a&&x<=b;
function config(c,s,policy){
 if(!c||!s||!integer(c.config_version,1,2147483647)||net.isIP(c.listen_bind_ip)!==4||!integer(c.syslog_port,1,65535)||!integer(c.max_storage_gb,1,100000)||!integer(c.retention_days,1,3650)||!integer(s.max_local_log_gb,1,100000)||!integer(s.retention_days,1,3650)||![0,1].includes(s.local_btrc_disk_log_enabled)||![0,1].includes(s.log_module_enabled)||![0,1].includes(s.auto_purge_enabled))throw Error('Invalid ERP configuration');
 const modes=['legacy','inherit','preset','custom','lifetime'];
 if(policy&&(!modes.includes(policy.retention_mode)||!integer(policy.disk_threshold_percent,50,95)||!integer(policy.retention_days,1,3650)))throw Error('Invalid archive policy');
 return {threshold:policy?.disk_threshold_percent??90,version:c.config_version,bind:c.listen_bind_ip,port:c.syslog_port,cap:Math.min(c.max_storage_gb,s.max_local_log_gb)*1e9,days:policy?.retention_mode==="lifetime"?null:policy?.retention_days??Math.min(c.retention_days,s.retention_days),enabled:s.log_module_enabled===1&&s.local_btrc_disk_log_enabled===1,purge:s.auto_purge_enabled===1};
}
function receive(raw,source){
 if(paused||!cfg?.enabled||!allow.has(source))return;
 if(raw.length>recordLimit){dropped++;return;}
 const line=JSON.stringify({received_at:new Date().toISOString(),source_ip:source,raw:raw.toString('utf8')});
 const n=Buffer.byteLength(line)+1;
 if(size+n>batchLimit){dropped++;return;}pending.push(line);size+=n;
}
async function close(){
 for(const c of clients)c.destroy();clients.clear();
 if(udp){try{udp.close()}catch{}udp=null;}
 if(tcp){await new Promise(resolve=>tcp.close(resolve));tcp=null;}
}
async function listen(c){
 const u=dgram.createSocket('udp4'),t=net.createServer(sock=>{
  const source=sock.remoteAddress;
  if(!allow.has(source)||clients.size>=64){sock.destroy();return;}
  clients.add(sock);sock.setTimeout(60000,()=>sock.destroy());sock.on('error',()=>{});sock.on('close',()=>clients.delete(sock));
  let buf=Buffer.alloc(0);
  sock.on('data',chunk=>{
   if(buf.length+chunk.length>batchLimit){sock.destroy();dropped++;return;}
   buf=Buffer.concat([buf,chunk]);let n;
   while((n=buf.indexOf(10))>=0){receive(buf.subarray(0,n),source);buf=buf.subarray(n+1);}
   if(buf.length>recordLimit){sock.destroy();dropped++;}
  });
 });
 try{
  await new Promise((resolve,reject)=>{u.once('error',reject);u.bind(c.port,c.bind,()=>{u.removeListener('error',reject);resolve();});});
  await new Promise((resolve,reject)=>{t.once('error',reject);t.listen(c.port,c.bind,()=>{t.removeListener('error',reject);resolve();});});
 }catch(e){try{u.close()}catch{}try{t.close()}catch{}throw e;}
 u.on('error',()=>{paused=true});t.on('error',()=>{paused=true});u.on('message',(m,r)=>receive(m,r.address));udp=u;tcp=t;
}
async function segments(){
 const list=[];
 for(const name of await fs.readdir(dir)){
  if(!/^log-\d{4}-\d\d-\d\d-\d{13}-[a-f0-9-]{36}\.jsonl\.gz$/.test(name))continue;
  const file=path.join(dir,name),stat=await fs.lstat(file).catch(error=>{if(error.code!=="ENOENT")throw error});
  if(stat?.isFile()&&!stat.isSymbolicLink())list.push({file,bytes:stat.size,at:Number(name.slice(15,28))});
 }
 return list.sort((a,b)=>a.at-b.at||a.file.localeCompare(b.file));
}
async function disk(){
 const d=await fs.statfs(dir,{bigint:true});return {free:Number(d.bavail*d.bsize),total:Number(d.blocks*d.bsize)};
}
async function reserve(extra){
 const list=await segments();
 let volume=await disk(),used=list.reduce((n,f)=>n+f.bytes,0);
 if(!Number.isFinite(volume.total)||volume.total<=0||!Number.isFinite(volume.free))return false;
 const headroom=Math.max(64*1024*1024,Math.min(1024**3,volume.total*.05));
 const water=(100-cfg.threshold)/100;
 const pressure=v=>v.free-extra<=Math.max(headroom,v.total*water);
 // Reclaim down to two percentage points below the high-water mark so the next
 // small write does not start a fresh rotation. Use measured free space after unlink.
 const rotating=pressure(volume);
 const needSpace=v=>rotating&&v.free-extra<=Math.max(headroom,v.total*Math.min(1,water+.02));
 const cutoff=cfg.days===null?null:Date.now()-cfg.days*86400000;
 for(const file of list){
  const expired=cfg.purge&&cutoff!==null&&file.at<cutoff;
  const overCap=used+extra>cfg.cap;
  if(!expired&&!needSpace(volume)&&!overCap)break;
  try{await fs.unlink(file.file)}catch(error){if(error.code!=="ENOENT")throw error}
  used-=file.bytes;
  volume=await disk();
  if(!Number.isFinite(volume.total)||volume.total<=0||!Number.isFinite(volume.free))return false;
 }
 return used+extra<=cfg.cap&&!pressure(volume);
}
let flushWork=null;
function flush(){
 if(!flushWork)flushWork=writeBatch().finally(()=>{flushWork=null});
 return flushWork;
}
async function writeBatch(){
 if(!cfg)return;
 try{
  if(!cfg.enabled){dropped+=pending.length;pending=[];size=0;return;}
  if(!pending.length){const room=await reserve(0);if(!configuring)paused=!room||!udp||!tcp;return;}
  const batch=pending;pending=[];size=0;
  const data=gzipSync(batch.join('\n')+'\n',{level:3});
  if(!await reserve(data.length)){dropped+=batch.length;paused=true;return;}
  const date=new Date(),name=path.join(dir,'log-'+date.toISOString().slice(0,10)+'-'+date.getTime()+'-'+randomUUID()+'.jsonl.gz');
  try{await fs.writeFile(name+'.tmp',data,{mode:0o600,flag:'wx'});await fs.rename(name+'.tmp',name);}catch(e){await fs.unlink(name+'.tmp').catch(()=>{});dropped+=batch.length;throw e;}
 }catch{paused=true;console.error('Log storage unavailable');}
}
async function apply(next){
 if(cfg&&next.version<cfg.version)throw Error('Stale configuration');
 const changed=!cfg||cfg.bind!==next.bind||cfg.port!==next.port||cfg.enabled!==next.enabled||next.enabled&&(!udp||!tcp);
 configuring=true;paused=true;
 try{
  if(flushWork)await flushWork;
  if(changed){
   if(next.enabled)await flush();else{dropped+=pending.length;pending=[];size=0;}
   await close();if(next.enabled)await listen(next);
  }
  cfg=next;paused=!cfg.enabled||!await reserve(0);
 }finally{configuring=false;}
}
// Literal field-token search, not a vendor-specific parser or verified NAT join.
// No user-supplied regular expressions, paths or arbitrary remote commands.
async function search(q){
 const from=Date.parse(q.from),to=Date.parse(q.to);
 if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from||to-from>86400000)throw Error('Search window must be <=24 hours');
 const terms=[];
 if(q.ip!=null){if(!net.isIP(q.ip))throw Error('Invalid IP');terms.push(String(q.ip));}
 if(q.port!=null){if(!integer(q.port,1,65535))throw Error('Invalid port');terms.push(String(q.port));}
 if(q.mac!=null){if(typeof q.mac!=='string'||!/^(?:[a-f0-9]{2}[:-]){5}[a-f0-9]{2}$/i.test(q.mac))throw Error('Invalid MAC');terms.push(q.mac.toLowerCase());}
 if(q.pppoe!=null){if(typeof q.pppoe!=='string'||!q.pppoe.length||q.pppoe.length>128||/[\s\x00-\x1f]/.test(q.pppoe))throw Error('Invalid PPPoE');terms.push(q.pppoe);}
 if(!terms.length)throw Error('At least one filter required');
 const rows=[];let scanned=0;
 for(const f of (await segments()).reverse()){
  if(f.at<from)break;if(f.at>to+60000)continue;
  if(++scanned>128)return {rows,truncated:true,source:'raw_syslog'};
  const compressed=await fs.readFile(f.file).catch(error=>{if(error.code!=='ENOENT')throw error});
  if(!compressed)continue;
  const raw=gunzipSync(compressed,{maxOutputLength:batchLimit*2}).toString('utf8');
  for(const line of raw.split('\n')){
   if(!line)continue;const row=JSON.parse(line),at=Date.parse(row.received_at);
   const tokens=row.raw.toLowerCase().split(/[\s,;=()[\]{}"<>]+/).flatMap(x=>[x,...(x.includes(':')&&!/^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/i.test(x)?x.split(':'):[])]);
   if(at>=from&&at<to&&terms.every(t=>tokens.includes(t.toLowerCase()))){rows.push(row);if(rows.length>=100)return {rows,truncated:true,source:'raw_syslog'};}
  }
 }
 return {rows,truncated:false,source:'raw_syslog'};
}
async function heartbeat(){
 if(busy||stopped)return;busy=true;
 try{
  const d=await disk(),ips=Object.values(os.networkInterfaces()).flat().filter(x=>x&&x.family==='IPv4'&&!x.internal).map(x=>x.address);
  const publicIP=process.env.LOG_PUBLIC_IP||null;if(publicIP&&net.isIP(publicIP)!==4)throw Error('Invalid public IP');
  const r=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({id,archive_policy_version:2,applied_config_version:cfg?.version||0,detected_lan_ip:ips[0]||null,detected_public_ip:publicIP,status:paused&&cfg?.enabled?'degraded':'online',disk_used_bytes:d.total-d.free,disk_total_bytes:d.total,dropped_records:dropped})});
  if(!r.ok){if(r.status===401||r.status===403){paused=true;cfg=null;await close();}throw Error('Heartbeat rejected');}
  const data=await r.json();if(data.success!==true)throw Error('Invalid heartbeat');
  await apply(config(data.desired_config,data.settings,data.archive_policy));
  // ERP 5A has no authenticated remote forensic job/result protocol.
  // Do not execute unsolicited search commands or return private evidence to arbitrary destinations.
 }catch{console.error('ERP heartbeat or desired configuration unavailable');}finally{busy=false;}
}
if(opts.search){console.log(JSON.stringify(await search(JSON.parse(opts.search))));process.exit(0);}
await heartbeat();
const beat=setInterval(()=>void heartbeat(),30000),write=setInterval(()=>{if(!configuring)void flush()},5000);
async function shutdown(){if(stopped)return;stopped=true;clearInterval(beat);clearInterval(write);paused=true;await close();await flush();process.exit(0);}
process.on('SIGTERM',()=>void shutdown());process.on('SIGINT',()=>void shutdown());
