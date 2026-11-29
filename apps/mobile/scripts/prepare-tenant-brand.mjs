// Run before the signed build with EXPO_PUBLIC_ERP_ORIGIN set to the installation.
import {mkdir,mkdtemp,writeFile,rename} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
if(process.argv.includes("--when-enabled")&&process.env.EXPO_USE_TENANT_BRAND!=="true")process.exit(0);
const origin=new URL(process.env.EXPO_PUBLIC_ERP_ORIGIN||'');
if(origin.protocol!=='https:'||origin.href!==origin.origin+'/')throw Error('Set a secure installation origin');
const base=fileURLToPath(new URL('../.tenant-brand/',import.meta.url));
await mkdir(base,{recursive:true});
const dir=await mkdtemp(join(base,'release-'));
const response=await fetch(new URL('/api/mobile/presentation',origin),{redirect:'error',signal:AbortSignal.timeout(12000)});
if(!response.ok)throw Error('Mobile settings unavailable');
const p=await response.json();
if(typeof p.name!=='string'||!p.name.trim()||p.name.length>120||!/^\d+\.\d+\.\d+$/.test(p.release))throw Error('Publish an application name and release version first');
const bundle={name:p.name,version:p.release,origin:origin.origin,primary:/^#[0-9a-f]{6}$/i.test(p.primary)?p.primary:null};
for(const key of ['logo','splash']){
  if(!p[key])throw Error('Publish a '+key+' image before packaging a tenant build');
  const u=new URL(p[key],origin);
  if(u.origin!==origin.origin||u.username||u.password)throw Error('For native packaging, upload '+key+' in the ERP or host it on the installation origin');
  const r=await fetch(u,{redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!r.ok||Number(r.headers.get('content-length'))>2097152)throw Error('Image unavailable or too large');
  const chunks=[];let size=0;
  for await(const chunk of r.body){size+=chunk.length;if(size>2097152)throw Error('Image exceeds 2 MB');chunks.push(chunk)}
  const bytes=Buffer.concat(chunks);
  if(!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('Use a PNG for native packaging');
  const file=join(dir,key+'.png');await writeFile(file,bytes);bundle[key]=file.slice(base.length).replaceAll('\\','/');
}
const temporary=join(dir,'profile.json');
await writeFile(temporary,JSON.stringify(bundle));await rename(temporary,join(base,'current.json'));
console.log('Prepared mobile branding for '+origin.origin);
