import {createCipheriv,createDecipheriv,randomBytes,createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {open} from 'node:fs/promises';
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
