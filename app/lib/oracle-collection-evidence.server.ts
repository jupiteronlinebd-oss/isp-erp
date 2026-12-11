/** Private raw receipt timestamps for the existing collector evidence view.
 * Caller owns canonical operator, installation and router/configuration scope. */
import {requestOracleHistoryRead,type OracleHistoryEnv} from "./oracle-history.server";

export type CollectionEvidenceMinimum={network_router_ping_samples:number;network_traffic_samples:number};
export type CollectionEvidenceRow={router_id:number;received_at:string|null};
const tables=["network_router_ping_samples","network_traffic_samples"] as const;
const encoder=new TextEncoder();
const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const integer=(value:unknown,min=0):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=min;
const unavailable=():never=>{throw Error("Recorded collection evidence unavailable");};

/** SQLite BINARY compares UTF-8 bytes, while JavaScript compares UTF-16 code
 * units. Receipt strings deliberately have no new date/freshness restriction. */
export function mergeCollectionEvidenceTimestamp(left:string|null,right:string|null):string|null{
  const a=left??"",b=right??"",aa=encoder.encode(a),bb=encoder.encode(b);
  for(let i=0;i<Math.min(aa.length,bb.length);i++)if(aa[i]!==bb[i])return (aa[i]>bb[i]?a:b)||null;
  return (aa.length>=bb.length?a:b)||null;
}

export async function readOracleCollectionEvidence(env:OracleHistoryEnv,input:{
  tenant:string;routerIds:readonly number[];minimum:CollectionEvidenceMinimum;
}):Promise<CollectionEvidenceRow[]>{
  if(!Array.isArray(input.routerIds)||!input.routerIds.length||input.routerIds.length>5000||
    input.routerIds.some(id=>!integer(id,1))||new Set(input.routerIds).size!==input.routerIds.length||
    !object(input.minimum)||Object.keys(input.minimum).length!==tables.length||tables.some(table=>!integer(input.minimum[table])))return unavailable();
  const result=await requestOracleHistoryRead(env,input.tenant,"collection_evidence",{
    router_ids:input.routerIds,minimum_through_ids:input.minimum
  });
  if(!object(result.coverage)||Object.keys(result.coverage).length!==tables.length||
    !object(result.snapshot_through_ids)||!Array.isArray(result.rows)||result.rows.length!==input.routerIds.length)return unavailable();
  let available=0;
  for(const table of tables){
    const receipt=result.coverage[table],snapshot=result.snapshot_through_ids[table];
    if(!object(receipt)||!integer(receipt.through_id,input.minimum[table])||!integer(receipt.row_count)||
      receipt.row_count>receipt.through_id||!integer(receipt.source_sequence,receipt.through_id)||
      !integer(snapshot,input.minimum[table])||snapshot!==receipt.through_id)return unavailable();
    available+=receipt.row_count;
  }
  let measured=0;
  const rows=result.rows.map((row,index)=>{
    if(!object(row)||Object.keys(row).length!==2||row.router_id!==input.routerIds[index]||
      !(row.received_at===null||typeof row.received_at==="string"&&row.received_at.length>0))return unavailable();
    if(row.received_at!==null)measured++;
    return {router_id:row.router_id as number,received_at:row.received_at as string|null};
  });
  if(measured>available)return unavailable();
  return rows;
}
