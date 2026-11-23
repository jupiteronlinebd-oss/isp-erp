import {assertBillReceiveDesign} from "./bill-receive-design";
import validConfig from "./ui-schema.generated.js";
import {destinations,fonts,widgetKeys} from "./ui-catalog";
import type {UiConfig,UiNavItem} from "./ui-types";

export function validateUi(value:unknown):asserts value is UiConfig{
 if(!validConfig(value)){const e=validConfig.errors?.[0];throw new Error("Invalid settings "+(e?.instancePath||"") +" "+(e?.message||""));}
 const c=value as UiConfig;
 if(c.billReceiveDesign!==undefined)assertBillReceiveDesign(c.billReceiveDesign);
 const unique=(ids:string[])=>{if(new Set(ids).size!==ids.length)throw new Error("Keys must be unique");};
 const route=(key:string|null)=>{if(key&&!Object.hasOwn(destinations,key))throw new Error("Unknown page: "+key);};
 const menuKeys:string[]=[];function menu(items:UiNavItem[],depth:number){if(depth>6)throw new Error("Menu nesting exceeds six levels");for(const n of items){menuKeys.push(n.key);route(n.routeKey);menu(n.children,depth+1);}}
 menu(c.navigation.items,0);unique(menuKeys);unique(c.theme.presets.map(p=>p.key));
 if(!c.theme.presets.some(p=>p.key===c.theme.activePreset)||!fonts.includes(c.theme.typography.fontFamily))throw new Error("Select a registered preset and font");
 unique(c.widgets.map(w=>w.key));for(const w of c.widgets){route(w.page);if(w.renderer==="shortcut"){if(!w.sourceKey)throw Error("Select a shortcut destination");route(w.sourceKey);}else if(!widgetKeys.includes(w.renderer)||w.page!=="dashboard"||w.key!==w.renderer)throw new Error("Unknown dashboard widget");}
 unique(c.actions.map(a=>a.key));for(const a of c.actions){route(a.page);route(a.commandKey);}
 unique(c.forms.map(f=>f.entity));for(const f of c.forms){unique(f.sections.map(s=>s.key));const fields=f.sections.flatMap(s=>s.fields);unique(fields.map(f=>f.key));for(const field of fields){
  unique((field.options||[]).map(o=>o.key));if(field.rules?.min!=null&&field.rules?.max!=null&&field.rules.min>field.rules.max)throw new Error("Minimum exceeds maximum");
  if(field.required&&!field.visible&&field.default==null)throw new Error("Hidden required field needs a default");
 }}
 unique(c.tables.map(t=>t.key));for(const table of c.tables)unique(table.columns.map(col=>col.key));
 unique(c.documents.map(d=>d.kind));if(c.documents.length!==2)throw new Error("Invoice and receipt templates are required");
}

