const encoder=new TextEncoder();
function decodeKey(secret?:string):Uint8Array{
 if(!secret||!/^[0-9a-f]{64}$/i.test(secret))throw new Error("NID_ENCRYPTION_KEY must be configured before storing SNMP credentials.");
 return Uint8Array.from({length:32},(_,i)=>parseInt(secret.slice(i*2,i*2+2),16));
}
function hex(bytes:Uint8Array){return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
function fromHex(value:string){if(!/^(?:[0-9a-f]{2})+$/i.test(value))throw new Error("Invalid encrypted SNMP credential.");return Uint8Array.from({length:value.length/2},(_,i)=>parseInt(value.slice(i*2,i*2+2),16));}
async function getKey(secret:string|undefined,usage:KeyUsage[]){const root=await crypto.subtle.importKey("raw",decodeKey(secret),"HKDF",false,["deriveKey"]);return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:encoder.encode("jos-erp:nms:credential-salt:v1"),info:encoder.encode("jos-erp:nms:snmp-credential:v1")},root,{name:"AES-GCM",length:256},false,usage);}
export async function encryptNmsSnmpCredential(value:unknown,secret?:string):Promise<string>{const iv=crypto.getRandomValues(new Uint8Array(12)),key=await getKey(secret,["encrypt"]),plain=encoder.encode(JSON.stringify(value)),cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:encoder.encode("jos-erp:nms:snmp-credential:v1")},key,plain);return `nms1.${hex(iv)}.${hex(new Uint8Array(cipher))}`;}
export async function decryptNmsSnmpCredential(value:string,secret?:string):Promise<any>{const parts=value.split(".");if(parts.length!==3||parts[0]!=="nms1")throw new Error("Unsupported encrypted SNMP credential format.");const iv=fromHex(parts[1]);if(iv.length!==12)throw new Error("Invalid encrypted SNMP credential IV.");const key=await getKey(secret,["decrypt"]),plain=await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:encoder.encode("jos-erp:nms:snmp-credential:v1")},key,fromHex(parts[2]));return JSON.parse(new TextDecoder().decode(plain));}
