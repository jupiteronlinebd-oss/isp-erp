/** Parse labels locally. A serial is never guessed from an arbitrary QR URL. */
export type DeviceIdentifier = {kind:"mac"|"serial";value:string};
export function deviceMac(value:string):string {
  const match=value.match(/(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}|(?<![0-9a-f])[0-9a-f]{12}(?![0-9a-f])/i);
  if(!match)return "";
  return match[0].replace(/[^0-9a-f]/gi,"").toUpperCase().match(/.{2}/g)!.join(":");
}
export function onuIdentifier(input:unknown):DeviceIdentifier|null {
  if(typeof input!=="string"||input.length>128)return null;
  const serialHint=/^(?:S\/N|SN|SERIAL(?:\s+NUMBER)?)\s*[:=]/i.test(input.trim());
  const value=input.trim().replace(/^(?:S\/N|SN|SERIAL(?:\s+NUMBER)?|MAC(?:\s+ADDRESS)?)\s*[:=]\s*/i,"").toUpperCase();
  if(!serialHint&&/^(?:[\dA-F]{2}[:-]){5}[\dA-F]{2}$|^[\dA-F]{12}$/.test(value))return {kind:"mac",value:deviceMac(value).replace(/:/g,"")};
  if(/^[A-Z\d][A-Z\d._:-]{5,63}$/.test(value))return {kind:"serial",value};
  return null;
}
