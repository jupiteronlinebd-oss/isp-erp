export const popModes={
  own:"Own Branch POP",mac_reseller:"MAC Reseller POP",
  bw_reseller:"Bandwidth (BW) Reseller POP",sub_isp:"White-Label Sub-ISP POP"
} as const;
export type PopMode=keyof typeof popModes;
export function readPopMode(value:FormDataEntryValue|null):PopMode|null{
  if(value===null)return "own";
  return typeof value==="string"&&Object.hasOwn(popModes,value)?value as PopMode:null;
}
