// Regenerate when adding navigation routes or built-in dashboard renderers.
import {readFileSync,writeFileSync} from "node:fs";
import {navGroups,networkContextualLinks,networkEngineSettings,networkSections,mikrotikDestinations} from "../app/lib/ui-navigation.ts";
const entries={};
const itemKey=path=>"page."+(path==="/"?"dashboard":path.slice(1).replace(/[^a-zA-Z0-9_.:-]/g,"-"));
function add(items,parent=""){
 for(const item of items){
  const key=itemKey(item.to);
  entries[key]??={label:item.label,path:item.to,parent:parent===key?"":parent};
  if(item.children)add(item.children,key);
 }
}
for(const group of navGroups)add(group.items);
for(const section of networkSections)add(section.items);
add([...networkContextualLinks,...networkEngineSettings,...mikrotikDestinations]);
const read=p=>readFileSync(new URL(p,import.meta.url),"utf8");
const dashboard=read("../app/routes/_index.tsx");
for(const [,path] of read("../app/routes.ts").matchAll(/route\("([^"]+)"/g)){
 if(/^(api|client|downloads|verify|login|forgot-password|install|ui-assets|team-access)(\/|$)/.test(path)||/[:*]/.test(path))continue;
 add([{to:"/"+path,label:path.replaceAll("-"," ")}]);
}
for(const [,key,label] of dashboard.matchAll(/\{id:"([^"]+)",label:"([^"]+)",allowed:/g))entries["widget."+key]={label,path:"",parent:"page.dashboard"};
for(const match of dashboard.matchAll(/const (?:cards|financeCards)=\[([\s\S]*?)\n  \]/g)){
 for(const [,title] of match[1].matchAll(/^\s*\["([^"]+)"/gm))card(title);
}
function card(title){
 entries["card."+title.toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^_|_$/g,"")]={label:title,path:"",parent:"page.dashboard"};
}
card("Overdue Clients");card("Expiring Clients");
entries["widget.central-overview"]={label:"Central overview",path:"",parent:"page.dashboard"};
writeFileSync(new URL("../app/config/access-resources.json",import.meta.url),JSON.stringify(entries,null,2)+"\n");
