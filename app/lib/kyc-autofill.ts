/** Remove only values supplied by the previous unreviewed scan. Staff edits win. */
export function releaseKycAutofill(
  previous:Readonly<Record<string,string>>,
  read:(name:string)=>string|undefined,
  write:(name:string,value:string)=>void,
){
  for(const [name,value] of Object.entries(previous)){
    if(read(name)===value)write(name,"");
  }
}
