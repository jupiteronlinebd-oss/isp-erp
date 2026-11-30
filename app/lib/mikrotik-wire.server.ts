const routerTextEncoder=new TextEncoder();
const routerTextDecoder=new TextDecoder();
function routerEncodeLength(length:number):Uint8Array {
  if(length<0x80)return Uint8Array.of(length);
  if(length<0x4000)return Uint8Array.of((length>>8)|0x80,length&255);
  if(length<0x200000)return Uint8Array.of((length>>16)|0xc0,(length>>8)&255,length&255);
  if(length<0x10000000)return Uint8Array.of((length>>24)|0xe0,(length>>16)&255,(length>>8)&255,length&255);
  return Uint8Array.of(0xf0,(length>>>24)&255,(length>>>16)&255,(length>>>8)&255,length&255);
}
function routerEncodeSentence(words:string[]):Uint8Array {
  const parts:Uint8Array[]=[];let size=1;
  for(const word of words){const body=routerTextEncoder.encode(word);const length=routerEncodeLength(body.length);parts.push(length,body);size+=length.length+body.length;}
  parts.push(Uint8Array.of(0));const result=new Uint8Array(size);let offset=0;
  for(const part of parts){result.set(part,offset);offset+=part.length;}return result;
}
export class RouterSentenceReader {
  private buffer:Uint8Array=new Uint8Array(0);private offset=0;
  constructor(private reader:ReadableStreamDefaultReader<Uint8Array>){}
  private async byte():Promise<number>{while(this.offset>=this.buffer.length){const next=await this.reader.read();if(next.done)throw new Error("Router closed the API connection.");this.buffer=next.value;this.offset=0;}return this.buffer[this.offset++];}
  private async exact(size:number):Promise<Uint8Array>{const out=new Uint8Array(size);let written=0;while(written<size){if(this.offset>=this.buffer.length){const next=await this.reader.read();if(next.done)throw new Error("Router closed the API connection.");this.buffer=next.value;this.offset=0;}const count=Math.min(size-written,this.buffer.length-this.offset);out.set(this.buffer.subarray(this.offset,this.offset+count),written);this.offset+=count;written+=count;}return out;}
  async sentence():Promise<string[]>{const words:string[]=[];while(true){const first=await this.byte();let length=first;if(first===0)return words;if(first<0x80){}else if((first&0xc0)===0x80)length=((first&0x3f)<<8)|await this.byte();else if((first&0xe0)===0xc0)length=((first&0x1f)<<16)|((await this.byte())<<8)|await this.byte();else if((first&0xf0)===0xe0)length=((first&0x0f)<<24)|((await this.byte())<<16)|((await this.byte())<<8)|await this.byte();else if(first===0xf0)length=(await this.byte())*0x1000000+(await this.byte())*0x10000+(await this.byte())*0x100+await this.byte();else throw new Error("Unsupported RouterOS API frame.");if(length===0)return words;words.push(routerTextDecoder.decode(await this.exact(length)));}}
}
function routerAttributes(words:string[]):Record<string,string>{const out:Record<string,string>={};for(const word of words){if(!word.startsWith("="))continue;const i=word.indexOf("=",1);if(i>1)out[word.slice(1,i)]=word.slice(i+1);}return out;}
export async function routerCommand(writer:WritableStreamDefaultWriter<Uint8Array>,reader:RouterSentenceReader,words:string[]):Promise<Record<string,string>[]>{
  await writer.write(routerEncodeSentence(words));const rows:Record<string,string>[]=[];
  while(true){const reply=await reader.sentence();if(reply[0]==="!re")rows.push(routerAttributes(reply.slice(1)));else if(reply[0]==="!trap"||reply[0]==="!fatal")throw new Error(routerAttributes(reply.slice(1)).message||"Router API rejected the request.");else if(reply[0]==="!done")return rows;}
}
