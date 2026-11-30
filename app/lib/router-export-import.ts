export function routerExportRows(text:string,maxRows=5000){
 let section="",rows:Record<string,string>[]=[];
 for(const original of text.replace(/\\\r?\n[ \t]*/g,"").split(/\r?\n/)){
  let line=original.trim();
  if(line.startsWith("/")){
   const match=/^(\/ppp[ /]secret)(?:\s+(add\s.*))?$/.exec(line);
   section=match?"secrets":"";
   line=match?.[2]||"";
  }
  if(section!=="secrets"||!/^add\s/.test(line))continue;
  const fields:Record<string,string>={};
  const tokens=/\s+([a-z-]+)=(?:"((?:[^"\\]|\\.)*)"|([^\s"]+))/gy;
  tokens.lastIndex=3;
  while(tokens.lastIndex<line.length){
   const field=tokens.exec(line);if(!field)throw Error("Unsupported RouterOS export syntax. Export PPP secrets as data.");
   const [,key,quoted,bare]=field;
   if(["name","comment","profile","service"].includes(key))fields[key]=(quoted??bare).replace(/\\(["\\])/g,"$1");
  }
  if(!fields.name||(fields.service&&!["pppoe","any"].includes(fields.service)))continue;
  rows.push({username:fields.name,name:fields.comment||"",client_code:"",phone:""});
  if(rows.length>maxRows)throw Error("This file exceeds the configured row limit.");
 }
 if(!rows.length)throw Error("No PPPoE secret records found.");
 return rows;
}
