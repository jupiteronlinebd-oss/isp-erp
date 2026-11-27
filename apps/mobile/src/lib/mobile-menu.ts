import type { MobileIdentity } from './api';
import { STAFF_MODULES, canOpenStaffModule, hasStaffPermission } from './staff-modules';
import type { StaffModuleKey } from './staff-modules';

export type NativeMenuKey = StaffModuleKey | 'collection';
export type NativeMenuItem = { key: NativeMenuKey; label: {en:string;bn:string} };
export type NativeMenuConfig = {revision:number;customNav:boolean;items:NativeMenuItem[]};
const known = new Set<string>([...STAFF_MODULES.map(item=>item.key), 'collection']);

export function parseNativeMenu(value:unknown):NativeMenuConfig | null {
  if(!value || typeof value !== 'object' || Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(v.success !== true || !Number.isSafeInteger(v.revision) || (v.revision as number)<0 ||
     typeof v.customNav !== 'boolean' || !Array.isArray(v.items) || v.items.length>40)return null;
  const seen=new Set<string>();
  const items:NativeMenuItem[]=[];
  for(const row of v.items){
    if(!row||typeof row!=='object'||Array.isArray(row))return null;
    const item=row as Record<string,unknown>;
    if(typeof item.key!=='string'||!known.has(item.key)||seen.has(item.key))return null;
    if(!item.label||typeof item.label!=='object'||Array.isArray(item.label))return null;
    const label=item.label as Record<string,unknown>;
    if(typeof label.en!=='string'||typeof label.bn!=='string' ||
       label.en.length>100||label.bn.length>100)return null;
    seen.add(item.key);items.push({key:item.key as NativeMenuKey,label:{en:label.en,bn:label.bn}});
  }
  if(!v.customNav && items.length)return null;
  return {revision:v.revision as number,customNav:v.customNav,items};
}
function canOpen(identity:MobileIdentity|null,key:NativeMenuKey){
  if(key==='collection')return hasStaffPermission(identity,'payments.view');
  const module=STAFF_MODULES.find(m=>m.key===key);
  return !!module && canOpenStaffModule(identity,module);
}
/** Server owns the published order and filtering; the native allowlist and
 * existing permissions are a second check. Legacy menus stay unchanged when
 * no custom ERP navigation has been published. */
export function visibleNativeMenu(identity:MobileIdentity|null, config:NativeMenuConfig|null):NativeMenuItem[] {
  if(identity?.kind!=='staff')return [];
  if(config?.customNav) return config.items.filter(item=>canOpen(identity,item.key));
  const result:NativeMenuItem[]=STAFF_MODULES.filter(m=>canOpenStaffModule(identity,m))
    .map(m=>({key:m.key,label:{en:m.label,bn:m.label}}));
  if(hasStaffPermission(identity,'payments.view')){
    // Preserve the pre-Customizer Home quick-action position.
    result.splice(Math.min(2,result.length),0,{key:'collection',label:{en:'Collection',bn:'আদায়'}});
  }
  return result;
}
export function menuLabel(item:NativeMenuItem,lang:'en'|'bn',fallback:string):string {
  return item.label[lang]?.trim()||fallback;
}
