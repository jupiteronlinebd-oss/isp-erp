const VERSION = "v1";
function keyBytes(secret?: string): Uint8Array<ArrayBuffer> {
  if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) throw new Error("NID_ENCRYPTION_KEY must be configured as 64 hexadecimal characters.");
  const bytes = new Uint8Array(32);
  for (let i=0;i<32;i++) bytes[i]=parseInt(secret.slice(i*2,i*2+2),16);
  return bytes;
}
function toHex(bytes: Uint8Array): string {
  return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
}
function fromHex(value: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error("Invalid encrypted NID format.");
  const out=new Uint8Array(value.length/2);
  for(let i=0;i<out.length;i++) out[i]=parseInt(value.slice(i*2,i*2+2),16);
  return out;
}
async function cryptoKey(secret?:string):Promise<CryptoKey>{
  return crypto.subtle.importKey("raw",keyBytes(secret),{name:"AES-GCM"},false,["encrypt","decrypt"]);
}
export async function encryptNid(value:string,secret?:string):Promise<string>{
  const normalized=value.trim();
  if(!normalized) return "";
  if(normalized.length>40) throw new Error("NID number must be 40 characters or fewer.");
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const key=await cryptoKey(secret);
  const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:new TextEncoder().encode("jupiterbd:customer-nid:v1")},key,new TextEncoder().encode(normalized));
  return VERSION+"."+toHex(iv)+"."+toHex(new Uint8Array(encrypted));
}
export async function decryptNid(value:string,secret?:string):Promise<string>{
  const parts=value.split(".");
  if(parts.length!==3||parts[0]!==VERSION) throw new Error("Unsupported encrypted NID format.");
  const iv=fromHex(parts[1]);
  if(iv.length!==12) throw new Error("Invalid encrypted NID IV.");
  const key=await cryptoKey(secret);
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:new TextEncoder().encode("jupiterbd:customer-nid:v1")},key,fromHex(parts[2]));
  return new TextDecoder().decode(plain);
}
export function maskNid(value:string):string{
  const clean=value.replace(/\s+/g,"");
  if(clean.length<=4) return "•".repeat(clean.length);
  return "•".repeat(Math.max(4,clean.length-4))+clean.slice(-4);
}
