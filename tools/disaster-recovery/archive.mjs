import {createCipheriv,createDecipheriv,randomBytes,createHash,hkdfSync} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {open,stat,readFile,link,unlink} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const maximum=4*1024*1024;
async function writeAll(file,buffer){for(let n=0;n<buffer.length;){const {bytesWritten}=await file.write(buffer,n,buffer.length-n);if(!bytesWritten)throw Error('Short write');n+=bytesWritten}}
async function readAll(file,size){const b=Buffer.alloc(size);for(let n=0;n<size;){const {bytesRead}=await file.read(b,n,size-n);if(!bytesRead)throw Error('Truncated archive');n+=bytesRead}return b}
const aad=(context,index)=>Buffer.from(JSON.stringify(['erp-recovery-v1',...context,index]));
// Publish completed archives without replacing an existing file. A failed
// authentication, write or sync leaves the intended destination available for retry.
async function privateOutput(target, write) {
 const temporary = join(dirname(target), '.erp-backup-' + randomBytes(16).toString('hex'));
 const file = await open(temporary, 'wx', 0o600);
 try {
  let result;
  try {
   if (process.platform === 'win32') {
    // POSIX mode bits do not restrict Windows access. Set the DACL on the
    // exclusively created, empty file before writing any backup bytes.
    const script = [
     "$ErrorActionPreference='Stop'",
     '$acl=New-Object System.Security.AccessControl.FileSecurity',
     '$acl.SetAccessRuleProtection($true,$false)',
     '$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User',
     "$rule=[System.Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow')",
     '$acl.AddAccessRule($rule)',
     '[System.IO.File]::SetAccessControl($env:ERP_TEMP_OUTPUT,$acl)',
    ].join('\n');
    const shell = join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    await promisify(execFile)(shell, ['-NoProfile','-NonInteractive','-Command',script], {
     env:{...process.env,ERP_TEMP_OUTPUT:temporary},windowsHide:true,
    });
   }
   result = await write(file);
   await file.sync();
  } finally { await file.close(); }
  await link(temporary, target);
  return result;
 } finally { await unlink(temporary); }
}
export async function seal(source,target,key,context){
 return privateOutput(target, async output => {
  let index = 0;
  async function frame(chunk) {
   const iv = randomBytes(12);
   const cipher = createCipheriv('aes-256-gcm',key,iv);
   cipher.setAAD(aad(context,index++));
   const encrypted = Buffer.concat([cipher.update(chunk),cipher.final()]);
   const size = Buffer.alloc(4);
   size.writeUInt32BE(encrypted.length);
   await writeAll(output,Buffer.concat([size,iv,cipher.getAuthTag(),encrypted]));
  }
  for await (const chunk of createReadStream(source,{highWaterMark:maximum})) await frame(chunk);
  await frame(Buffer.alloc(0));
 });
}
export async function unseal(source,target,key,context){
 const input = await open(source,'r');
 try {
  return await privateOutput(target, async output => {
   let index = 0;
   const digest = createHash('sha256');
   for (;;) {
    const header = await readAll(input,32);
    const size = header.readUInt32BE(0);
    if(size > maximum) throw Error('Invalid archive frame');
    const decipher = createDecipheriv('aes-256-gcm',key,header.subarray(4,16));
    decipher.setAAD(aad(context,index++));
    decipher.setAuthTag(header.subarray(16,32));
    const data = Buffer.concat([decipher.update(await readAll(input,size)),decipher.final()]);
    if(size === 0) {
     if((await input.read(Buffer.alloc(1),0,1)).bytesRead) throw Error('Trailing archive bytes');
     return digest.digest('hex');
    }
    digest.update(data);
    await writeAll(output,data);
   }
  });
 } finally { await input.close(); }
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
 try{await privateOutput(target,output=>writeAll(output,plain))}
 finally{plain.fill(0)}
 return {tenant:bundle.tenant_id,device:bundle.device_id,vendor:bundle.vendor_key,bytes:bundle.receipt.plaintextBytes};
}
