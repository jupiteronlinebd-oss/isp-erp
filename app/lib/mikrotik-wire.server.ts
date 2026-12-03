const routerTextEncoder=new TextEncoder();
const routerTextDecoder=new TextDecoder("utf-8",{fatal:true});
// Bounded protocol input, independent of router addresses, ports or credentials.
const maximumWordBytes=65536;
const maximumSentenceBytes=1048576;
const maximumSentenceWords=256;
const maximumResponseBytes=16*1024*1024;
const maximumResponseRows=50000;
export class RouterApiCommandError extends Error {
  constructor(readonly operation:string,readonly reason:"permission"|"authentication"|"missing_record"|"interrupted"|"rejected",readonly category:string|null){
    // Keep the generic protocol error compatible. Only fixed, sanitized
    // metadata may reach an operator; RouterOS trap text can contain secrets.
    super("Router API rejected the request.");
  }
}
export function routerCommandRejectionReason(value:unknown,category:string|null=null):RouterApiCommandError["reason"]{
  const message=typeof value==="string"?value.trim().toLowerCase():"";
  return /^(?:not enough permissions|permission denied|not permitted)(?: \(\d+\))?$/.test(message)?"permission":
    /^(?:invalid user name or password|cannot log in|authentication failed)(?: \(\d+\))?$/.test(message)?"authentication":
    /^(?:no such item|no such command|item not found)(?: \(\d+\))?$/.test(message)?"missing_record":category==="2"?"interrupted":"rejected";
}
function commandTrap(words:string[],command:string):RouterApiCommandError{
  const values=routerAttributes(words);
  const category=/^[0-7]$/.test(values.category||"")?values.category:null;
  const reason=routerCommandRejectionReason(values.message,category);
  const operation=/^(?:\/[a-z][a-z0-9-]*)+$/i.test(command)?command:"router operation";
  return new RouterApiCommandError(operation,reason,category);
}
function routerEncodeLength(length:number):Uint8Array {
  if(length<0x80)return Uint8Array.of(length);
  if(length<0x4000)return Uint8Array.of((length>>8)|0x80,length&255);
  if(length<0x200000)return Uint8Array.of((length>>16)|0xc0,(length>>8)&255,length&255);
  if(length<0x10000000)return Uint8Array.of((length>>24)|0xe0,(length>>16)&255,(length>>8)&255,length&255);
  return Uint8Array.of(0xf0,(length>>>24)&255,(length>>>16)&255,(length>>>8)&255,length&255);
}
function routerEncodeSentence(words:string[]):Uint8Array {
  if(!words.length||words.length>maximumSentenceWords)throw new Error("Unsupported RouterOS API sentence.");
  const parts:Uint8Array[]=[];let size=1;
  for(const word of words){
    if(typeof word!=="string"||!word.length)throw new Error("Unsupported RouterOS API word.");
    const body=routerTextEncoder.encode(word);
    if(body.length>maximumWordBytes)throw new Error("RouterOS API word exceeds the supported limit.");
    const length=routerEncodeLength(body.length);parts.push(length,body);size+=length.length+body.length;
    if(size>maximumSentenceBytes)throw new Error("RouterOS API sentence exceeds the supported limit.");
  }
  parts.push(Uint8Array.of(0));const result=new Uint8Array(size);let offset=0;
  for(const part of parts){result.set(part,offset);offset+=part.length;}return result;
}
export class RouterSentenceReader {
  private buffer:Uint8Array=new Uint8Array(0);private offset=0;
  private consumed=0;private failed=false;
  get bytesRead(){return this.consumed;}
  assertUsable(){if(this.failed)throw new Error("Router API session cannot be reused.");}
  invalidate(){this.failed=true;}
  constructor(private reader:ReadableStreamDefaultReader<Uint8Array>){}
  private async byte():Promise<number>{while(this.offset>=this.buffer.length){const next=await this.reader.read();if(next.done)throw new Error("Router closed the API connection.");this.buffer=next.value;this.offset=0;}this.consumed++;return this.buffer[this.offset++];}
  private async exact(size:number):Promise<Uint8Array>{const out=new Uint8Array(size);let written=0;while(written<size){if(this.offset>=this.buffer.length){const next=await this.reader.read();if(next.done)throw new Error("Router closed the API connection.");this.buffer=next.value;this.offset=0;}const count=Math.min(size-written,this.buffer.length-this.offset);out.set(this.buffer.subarray(this.offset,this.offset+count),written);this.offset+=count;written+=count;this.consumed+=count;}return out;}
  async sentence():Promise<string[]>{
    this.assertUsable();
    const words:string[]=[],start=this.bytesRead;
    try{while(true){
      const first=await this.byte();let length=first;
      if(first===0)return words;
      if(first<0x80){}
      else if((first&0xc0)===0x80)length=((first&0x3f)<<8)|await this.byte();
      else if((first&0xe0)===0xc0)length=((first&0x1f)<<16)|((await this.byte())<<8)|await this.byte();
      else if((first&0xf0)===0xe0)length=((first&0x0f)<<24)|((await this.byte())<<16)|((await this.byte())<<8)|await this.byte();
      else if(first===0xf0)length=(await this.byte())*0x1000000+(await this.byte())*0x10000+(await this.byte())*0x100+await this.byte();
      else throw new Error("Unsupported RouterOS API frame.");
      if(length===0)return words;
      if(length>maximumWordBytes||this.bytesRead-start+length>maximumSentenceBytes||words.length>=maximumSentenceWords)
        throw new Error("RouterOS API response exceeds the supported limit.");
      try{words.push(routerTextDecoder.decode(await this.exact(length)))}
      catch(error){if(error instanceof TypeError)throw new Error("Invalid RouterOS API text.");throw error;}
    }}catch(error){this.invalidate();throw error;}
  }
}
function routerAttributes(words:string[]):Record<string,string>{
  const out:Record<string,string>={};
  for(const word of words){
    if(!word.startsWith("="))continue;
    const i=word.indexOf("=",1),key=word.slice(1,i);
    if(i<=1||Object.hasOwn(out,key)||["__proto__","constructor","prototype"].includes(key))throw new Error("Ambiguous RouterOS API attributes.");
    out[key]=word.slice(i+1);
  }
  return out;
}
export async function routerCommand(writer:WritableStreamDefaultWriter<Uint8Array>,reader:RouterSentenceReader,words:string[]):Promise<Record<string,string>[]>{
  reader.assertUsable();
  const encoded=routerEncodeSentence(words);
  let complete=false;
  try{
  await writer.write(encoded);
  const rows:Record<string,string>[]=[],start=reader.bytesRead;let trapped:RouterApiCommandError|null=null;
  for(let count=0;count<maximumResponseRows+2;count++){
    const reply=await reader.sentence();
    if(reader.bytesRead-start>maximumResponseBytes)throw new Error("RouterOS API response exceeds the supported limit.");
    if(reply[0]==="!re"){
      if(rows.length>=maximumResponseRows)throw new Error("RouterOS API response exceeds the supported limit.");
      rows.push(routerAttributes(reply.slice(1)));
    }else if(reply[0]==="!trap"){
      // A trap is followed by !done. Drain it before allowing another command;
      // otherwise the old !done can falsely confirm the next request.
      const failure=commandTrap(reply.slice(1),words[0]);
      if(!trapped||trapped.reason==="rejected")trapped=failure;
    }else if(reply[0]==="!fatal")throw new Error("Router API closed the connection after rejecting the request.");
    else if(reply[0]==="!done"){
      complete=true;
      if(trapped)throw trapped;
      // A legacy challenge is not a successful password login. Never issue
      // operations when the router has not confirmed this login protocol.
      if(words[0]==="/login"&&(rows.length||reply.length!==1)){reader.invalidate();throw new Error("Router API login was not confirmed.");}
      return rows;
    }else if(reply[0]!=="!empty"||reply.length!==1||words[0]==="/login")throw new Error("Unsupported RouterOS API reply.");
  }
  throw new Error("RouterOS API response exceeds the supported limit.");
  }catch(error){if(!complete)reader.invalidate();throw error;}
}
