export type OpticalReading = {mac_address:string;rx_power_dbm:number;status:"online"|"high_loss_warning"|"fiber_los";source_line:number;context:string};
const macPattern=/\b(?:[0-9a-f]{2}(?::[0-9a-f]{2}){5}|[0-9a-f]{2}(?:-[0-9a-f]{2}){5}|[0-9a-f]{4}(?:[.:-][0-9a-f]{4}){2}|[0-9a-f]{12})\b/gi;
const rxLabel=/\b(?:onu[-_\s]+)?(?:rx|receive[d]?)(?:[-_\s]*(?:optical|signal|power|level))*\s*(?:\(\s*dBm\s*\))?\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*(?:dBm\b)?/i;
const powerUnit=/(?<![\w.-])(-?\d+(?:\.\d+)?)\s*dBm\b/gi;
const columns=(line:string)=>line.trim().split(/\s*\|\s*|\t+|\s{2,}/).filter(Boolean);
export function parseUniversalOltOpticalPower(raw:unknown):OpticalReading[]{
  if(typeof raw!=="string"||raw.length>200000)throw Error("Provide up to 200 KB of OLT output");
  const lines=raw.split(/\r?\n/);
  if(lines.length>5000)throw Error("Provide at most 5000 lines per import");
  const result:OpticalReading[]=[];
  let rxColumn=-1,headerWidth=0;
  for(const [index,line] of lines.entries()){
    const cells=columns(line),macs=[...line.matchAll(macPattern)];
    if(!macs.length){
      if(/\bmac(?:[-_\s]*address)?\b/i.test(line)){
        rxColumn=cells.findIndex(c=>/^(?:onu[-_\s]*)?(?:rx|receive[d]?)(?:[-_\s]*(?:optical|signal|power|level))*(?:\s*\(?dBm\)?)?$/i.test(c));
        headerWidth=cells.length;
      }else if(!line.trim()){rxColumn=-1;headerWidth=0;}
      continue;
    }
    if(macs.length!==1)continue;
    const cleaned=line.replace(macPattern," ");
    const value=cleaned.match(rxLabel)?.[1];
    const table=rxColumn>=0 && cells.length===headerWidth ? cells[rxColumn].match(/^(-?\d+(?:\.\d+)?)\s*(?:dBm)?$/i)?.[1]:undefined;
    const units=[...cleaned.matchAll(powerUnit)];
    const single=units.length===1 && !/\b(tx|transmit(?:ted)?|threshold|alarm)\b/i.test(cleaned)?units[0][1]:undefined;
    const power=Number(value??table??single);
    if(!Number.isFinite(power)||power < -80 || power > 10) continue;
    result.push({mac_address:macs[0][0].replace(/[:.-]/g,"").toUpperCase(),rx_power_dbm:power,
      status:power<=-30?"fiber_los":power < -27?"high_loss_warning":"online",source_line:index+1,context:line.trim().slice(0,300)});
  }
  return result;
}
