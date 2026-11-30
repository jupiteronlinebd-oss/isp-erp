export function address(ip:string){
 if(ip.includes(":")){
  if(!/^[0-9a-f:.]+$/i.test(ip))return null;
  let canonical:string;
  try{canonical=new URL("http://["+ip+"]").hostname.slice(1,-1);}catch{return null;}
  const [left,right]=canonical.split("::"),head=left?left.split(":"):[],tail=right?right.split(":"):[];
  const words=[...head,...Array(8-head.length-tail.length).fill("0"),...tail];
  return {bits:128,canonical,value:words.reduce((v:bigint,w:string)=>(v<<16n)+BigInt("0x"+w),0n) as bigint};
 }
 const octets=ip.split(".");
 if(octets.length!==4||!octets.every(n=>/^\d{1,3}$/.test(n)&&Number(n)<=255))return null;
 return {bits:32,canonical:octets.map(Number).join("."),value:octets.reduce((v,n)=>(v<<8n)+BigInt(n),0n)};
}
export function cidrRange(cidr:string){
 const parts=cidr.split("/"),ip=address(parts[0]),prefix=Number(parts[1]);
 if(!ip||parts.length!==2||!/^\d{1,3}$/.test(parts[1])||prefix>ip.bits)return null;
 const host=BigInt(ip.bits-prefix),start=(ip.value>>host)<<host;
 return {start,end:start+(1n<<host)-1n,bits:ip.bits,prefix,canonical:ip.canonical+"/"+prefix};
}
export function inRange(ip:string,range:NonNullable<ReturnType<typeof cidrRange>>){
 const v=address(ip);return !!v&&v.bits===range.bits&&v.value>=range.start&&v.value<=range.end;
}
