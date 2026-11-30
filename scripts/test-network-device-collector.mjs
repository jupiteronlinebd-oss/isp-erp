import assert from "node:assert/strict";
import {collectWithQueue} from "./snmp-collector-delivery.mjs";
const origin="https://collector.example.test/api/olt/collector";
const device={device_id:71,snmp_version:"v3"};
let requests=[],reads=0;
async function send(url,init){
  assert.equal(url.origin,new URL(origin).origin);
  assert.equal(init.redirect,"error");
  const body=JSON.parse(init.body);requests.push(body);
  if(body.op==="poll"){assert.deepEqual(body.modes,["snmp3"]);return Response.json({task:{id:4,lease:"sample",device_id:71,transport:"snmp3",operation:"sync"}})}
  return Response.json({ok:true});
}
await collectWithQueue(origin,device,async()=>{reads++;return true},"fixture",send);
assert.equal(reads,1);assert.equal(requests[1].status,"completed");
await collectWithQueue(origin,device,async()=>undefined,"fixture",send);
assert.equal(requests.at(-1).status,"failed");
await assert.rejects(collectWithQueue(origin,device,async()=>{throw Error("sampling failed")},"fixture",send));
assert.equal(requests.at(-1).status,"failed");
await collectWithQueue(origin,device,async()=>{reads++},"",()=>{throw Error("old collector contacted queue")});assert.equal(reads,2);
console.log("PASS enrolled SNMP collectors ACK only delivered samples and preserve ordinary collection.");
