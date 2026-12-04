export const ledgerNetworkLabels={
 remoteAddress:"Remote Address (PPPoE)",assignedIp:"Assigned IP",callerMac:"MAC (PPPoE)",olt:"OLT",pon:"PON",
 opticalRx:"Optical RX (dBm)",opticalTx:"Optical TX (dBm)",downloadRate:"Download (Mbps)",uploadRate:"Upload (Mbps)",
} as const;
export type NetworkField=keyof typeof ledgerNetworkLabels;
export function allowedLedgerNetwork(details:boolean,mac:boolean,allocation:boolean,optical:boolean,traffic:boolean):NetworkField[]{
 if(!details)return [];
 return (Object.keys(ledgerNetworkLabels) as NetworkField[]).filter(k=>k==="callerMac"?mac:k==="assignedIp"?allocation:k==="downloadRate"||k==="uploadRate"?traffic:k==="remoteAddress"||optical);
}
export const ledgerFieldOn=(view:{items:ReadonlyArray<{id:string;place:string;enabled?:boolean}>},id:string)=>view.items.some(i=>i.place==="column"&&i.id===id&&i.enabled!==false);
