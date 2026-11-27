export const erpSearchKeys=["customers","invoices","payments","tickets","staff","routers","connections","olt","switches","inventory"] as const;
export type ErpSearchKey=typeof erpSearchKeys[number];
export type ErpSearchHit={id:number;label:string;detail:string;href:string};
export type ErpSearchGroup={key:ErpSearchKey;hits:ErpSearchHit[];more:boolean};
export type ErpSearchResponse={groups:ErpSearchGroup[];unavailable:ErpSearchKey[]};
export function normalizeErpSearch(value:unknown):string{
 return typeof value==="string"?value.normalize("NFC").replace(/[\x00-\x1f\x7f]/g," ").trim().slice(0,100):"";
}
