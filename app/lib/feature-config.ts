import type {StaffUi} from "./ui-catalog";
import type {UiNavItem} from "./ui-types";
// Only consume the existing server-authorized published projection.
// No independent toggle store, no browser claims, no authorization grants.
export type FeatureConfig=Readonly<Record<string,boolean>>;
export function projectFeatureConfig(ui:StaffUi|null|undefined):FeatureConfig{
 const enabled:Record<string,boolean>=Object.create(null);
 if(!ui)return Object.freeze(enabled);
 const nav=(items:UiNavItem[])=>{for(const item of items){if(item.visible!==true)continue;enabled["menu."+item.key]=true;nav(item.children);}};
 nav(ui.navigation.items);
 for(const w of ui.widgets)if(w.visible===true)enabled["widget."+w.key]=true;
 for(const a of ui.actions)if(a.visible===true)enabled["action."+a.key]=true;
 for(const t of ui.tables)for(const c of t.columns)if(c.visible===true)enabled["column."+t.key+"."+c.key]=true;
 for(const h of ui.helpLocations)if(h.visible===true)enabled["help."+h.page+"."+h.location]=true;
 return Object.freeze(enabled);
}
export function isFeatureEnabled(config:FeatureConfig,key:string):boolean{
 return Object.hasOwn(config,key)&&config[key]===true;
}
