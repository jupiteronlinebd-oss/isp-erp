import {createCipheriv,createDecipheriv,randomBytes,createHash,hkdfSync} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {open,stat,readFile} from 'node:fs/promises';
const maximum=4*1024*1024;
async function writeAll(file,buffer){for(let n=0;n<buffer.length;){const {bytesWritten}=await file.write(buffer,n,buffer.length-n);if(!bytesWritten)throw Error('Short write');n+=bytesWritten}}
async function readAll(file,size){const b=Buffer.alloc(size);for(let n=0;n<size;){const {bytesRead}=await file.read(b,n,size-n);if(!bytesRead)throw Error('Truncated archive');n+=bytesRead}return b}
const aad=(context,index)=>Buffer.from(JSON.stringify(['erp-recovery-v1',...context,index]));
export async function seal(source,target,key,context){
 const out=await open(target,'wx',0o600);let index=0;
 async function frame(chunk){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(aad(context,index++));
  const encrypted=Buffer.concat([cipher.update(chunk),cipher.final()]),size=Buffer.alloc(4);size.writeUInt32BE(encrypted.length);
  await writeAll(out,Buffer.concat([size,iv,cipher.getAuthTag(),encrypted]));
 }
 try{for await(const chunk of createReadStream(source,{highWaterMark:maximum}))await frame(chunk);await frame(Buffer.alloc(0));await out.sync()}finally{await out.close()}
}
export async function unseal(source,target,key,context){
 const input=await open(source,'r'),out=await open(target,'wx',0o600);let index=0;const digest=createHash('sha256');
 try{for(;;){const header=await readAll(input,32),size=header.readUInt32BE(0);if(size>maximum)throw Error('Invalid archive frame');
  const d=createDecipheriv('aes-256-gcm',key,header.subarray(4,16));d.setAAD(aad(context,index++));d.setAuthTag(header.subarray(16,32));
  const data=Buffer.concat([d.update(await readAll(input,size)),d.final()]);
  if(!size){if((await input.read(Buffer.alloc(1),0,1)).bytesRead)throw Error('Trailing archive bytes');break}
  digest.update(data);await writeAll(out,data);
 }await out.sync();return digest.digest('hex')}finally{await input.close();await out.close()}
}
export async function hashFile(path){const hash=createHash('sha256');for await(const b of createReadStream(path))hash.update(b);return hash.digest('hex')}

/** Match workers/lib/backup-crypto.ts exactly; this is an offline, local export.
 * Neither this function nor the CLI restores a device or replaces an ERP DB.
 */
export function decryptNetworkConfigBundle(bundle,key){
 if(!Buffer.isBuffer(key)||key.length!==32||!bundle||bundle.format!=='jupiterbd-network-config-v1'||
  !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(bundle.id||'')||
  !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(bundle.tenant_id||'')||!Number.isSafeInteger(bundle.device_id)||bundle.device_id<1||
  !/^[a-z0-9_-]{1,100}$/i.test(bundle.vendor_key||''))throw Error('Invalid encrypted configuration bundle');
 const receipt=bundle.receipt,path=`backups/${bundle.id}/network/${bundle.tenant_id}/${bundle.device_id}/${bundle.vendor_key}.config.enc`;
 if(!receipt||receipt.format!=='jupiterbd-backup-chunk-v1'||receipt.key!==path||!Number.isSafeInteger(receipt.plaintextBytes)||
  receipt.plaintextBytes<1||receipt.plaintextBytes>maximum||receipt.ciphertextBytes!==receipt.plaintextBytes+28||
  typeof bundle.encrypted_base64!=='string'||bundle.encrypted_base64.length>Math.ceil((maximum+28)/3)*4)throw Error('Invalid backup receipt');
 const packed=Buffer.from(bundle.encrypted_base64,'base64');
 if(packed.toString('base64')!==bundle.encrypted_base64||packed.length!==receipt.ciphertextBytes||createHash('sha256').update(packed).digest('hex')!==receipt.sha256)throw Error('Backup ciphertext integrity failed');
 const derived=Buffer.from(hkdfSync('sha256',key,Buffer.from('jupiterbd:backup:v1'),Buffer.from(JSON.stringify([bundle.id,path])),32));
 try{
  const decrypt=createDecipheriv('aes-256-gcm',derived,packed.subarray(0,12));
  decrypt.setAAD(Buffer.from(JSON.stringify(['jupiterbd-backup-chunk-v1',bundle.id,path])));decrypt.setAuthTag(packed.subarray(-16));
  const plain=Buffer.concat([decrypt.update(packed.subarray(12,-16)),decrypt.final()]);
  if(plain.length!==receipt.plaintextBytes)throw Error('Backup plaintext size mismatch');return plain;
 }finally{derived.fill(0)}
}
export async function unsealNetworkConfigBundle(source,target,key){
 if((await stat(source)).size>6*1024*1024)throw Error('Encrypted bundle too large');
 const bundle=JSON.parse(await readFile(source,'utf8')),plain=decryptNetworkConfigBundle(bundle,key);
 try{const output=await open(target,'wx',0o600);try{await writeAll(output,plain);await output.sync()}finally{await output.close()}}
 finally{plain.fill(0)}
 return {tenant:bundle.tenant_id,device:bundle.device_id,vendor:bundle.vendor_key,bytes:bundle.receipt.plaintextBytes};
}
