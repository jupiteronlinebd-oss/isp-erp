function routerMasterKeyBytes(secret?: string): Uint8Array {
  if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) throw new Error("NID_ENCRYPTION_KEY must be configured as 64 hexadecimal characters.");
  const out = new Uint8Array(32);
  for (let i=0;i<32;i++) out[i]=parseInt(secret.slice(i*2,i*2+2),16);
  return out;
}
async function routerCredentialKey(secret?: string, usage: KeyUsage[]=["encrypt"]): Promise<CryptoKey> {
  const root=await crypto.subtle.importKey("raw",routerMasterKeyBytes(secret),"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:new TextEncoder().encode("jupiterbd:erp:key-derivation:v1"),info:new TextEncoder().encode("mikrotik-api-credential:v1")},root,{name:"AES-GCM",length:256},false,usage);
}
function routerHex(bytes: Uint8Array): string { return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join(""); }
export async function encryptRouterPassword(value:string, secret?:string):Promise<string> {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const key=await routerCredentialKey(secret,["encrypt"]);
  const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:new TextEncoder().encode("jupiterbd:mikrotik-api-credential:v1")},key,new TextEncoder().encode(value)));
  return "v1."+routerHex(iv)+"."+routerHex(ciphertext);
}
export function routerHostIsPublic(host:string):boolean {
  const value=host.toLowerCase();
  if(!value||value==="localhost"||value.endsWith(".local")||value.endsWith(".localhost")||value.includes(":"))return false;
  if(/^\d{1,3}(\.\d{1,3}){3}$/.test(value)){
    const octets=value.split(".").map(Number); if(octets.some(x=>x<0||x>255))return false;
    const [a,b,c]=octets;
    if(a===0||a===10||a===127||a>=224||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&(b===168||(b===0&&c===0)))||(a===100&&b>=64&&b<=127)||(a===198&&(b===18||b===19||b===51))||(a===203&&b===0&&c===113))return false;
    return true;
  }
  return /^[a-z0-9.-]+$/.test(value)&&value.includes(".")&&!value.startsWith(".")&&!value.endsWith(".");
}
export async function decryptRouterPassword(value:string,secret?:string):Promise<string>{
  const parts=value.split(".");if(parts.length!==3||parts[0]!=="v1")throw new Error("Unsupported encrypted router credential.");
  const fromHex=(s:string)=>{if(!/^(?:[0-9a-f]{2})+$/i.test(s))throw new Error("Invalid encrypted router credential.");const out=new Uint8Array(s.length/2);for(let i=0;i<out.length;i++)out[i]=parseInt(s.slice(i*2,i*2+2),16);return out;};
  const key=await routerCredentialKey(secret,["decrypt"]);
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:fromHex(parts[1]),additionalData:new TextEncoder().encode("jupiterbd:mikrotik-api-credential:v1")},key,fromHex(parts[2]));
  return new TextDecoder().decode(plain);
}
