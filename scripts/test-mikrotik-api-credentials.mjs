// Actual WebCrypto credential envelope checks; every key/password is synthetic.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
const require=createRequire(import.meta.url),ts=require("typescript");
require.extensions[".ts"]=(m,file)=>m._compile(ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {encryptRouterPassword:encrypt,decryptRouterPassword:decrypt,routerEndpointCredentialScope:scope,routerEndpointHostValid:validHost,routerCredentialEnvelopePresent:envelope}=require("../app/lib/mikrotik-credentials.server.ts");
const key="ab".repeat(32),password="fixture-only-api-password";
// Produced by the unchanged 2044cc4 credential helper, before the v2 extension.
const legacy="v1.614caeb531129d46ae278d29.e21978107a7305b323534f8bb6a1177bc55d0644a072201a09cf496044b2d9c12855c3244bd6d3b167";
assert.equal(await decrypt(legacy,key),password);
assert.equal(await decrypt(legacy,key,scope("tenant-a",7,null,"api_ssl")),password,"Existing encrypted records are not silently rotated or made unreadable");
const a=scope("tenant-a",7,null,"api_ssl"),b=scope("tenant-b",7,null,"api_ssl");
const first=await encrypt(password,key,a),second=await encrypt(password,key,a);
assert.match(first,/^v2\.[a-f0-9]{24}\.[a-f0-9]+$/);
assert.notEqual(first,second,"Each save uses a new random AES-GCM nonce");
assert(!first.includes(password));
assert.equal(await decrypt(first,key,a),password);
for(const wrong of [undefined,b,scope("tenant-a",8,null,"api_ssl"),scope("tenant-a",7,null,"direct_rest")]){
 await assert.rejects(decrypt(first,key,wrong),"A v2 credential cannot be read outside its authenticated tenant/router/transport");
}
const created=crypto.randomUUID(),newScope=scope("tenant-a",null,created,"direct_rest");
const draft=await encrypt("fixture-created",key,newScope);
assert.equal(await decrypt(draft,key,scope("tenant-a",14,created,"direct_rest")),"fixture-created","Immutable creation binding survives numeric ID allocation");
await assert.rejects(decrypt(draft,key,scope("tenant-a",14,crypto.randomUUID(),"direct_rest")));
for(const changed of [first.replace(/^v2/,"v1"),first.slice(0,-2)+ (first.endsWith("00")?"01":"00"),"v2.00."+first.split(".")[2],"v2."+first.split(".")[1]+".00"]){
 await assert.rejects(decrypt(changed,key,a),"Tampering and malformed envelopes fail closed");
}
await assert.rejects(decrypt(first,"cd".repeat(32),a));
await assert.rejects(encrypt(password,"too-short",a));
for(const args of [["",7,null,"api_ssl"],["tenant-a",null,null,"api_ssl"],["tenant-a",7,"wrong","api_ssl"],["tenant-a",7,null,"unsupported"]])assert.throws(()=>scope(...args));
const wrapper=await encrypt(JSON.stringify({agent:"fixture-agent",monitor:"fixture-monitor"}),key);
assert.match(wrapper,/^v1\./,"Frozen enrollment wrappers retain their existing compatible encryption contract");
assert.deepEqual(JSON.parse(await decrypt(wrapper,key)),{agent:"fixture-agent",monitor:"fixture-monitor"});
for(const host of ['10.0.0.7','192.168.1.1','100.64.0.8','203.0.113.3','dynamic.example.test','router.local','localhost','::1','[2001:db8::7]'])assert(validHost(host),host+' is valid endpoint syntax, not authorization');
for(const host of ['https://router.test','router.test:8729','user@router.test','256.1.1.1','127.1','01.2.3.4','router..test','bad/host','[::1]:80','%zone','router.test\n'])assert(!validHost(host),host+' is malformed endpoint syntax');
assert(envelope(first));assert(envelope(legacy));assert(!envelope('configured'));assert(!envelope('v1.00.00'));
console.log("PASS AES-256-GCM API credentials: known live-baseline v1 compatibility, per-tenant/router/transport v2 AAD, random nonces, creation binding, tamper/key/scope rejection and unchanged enrollment wrappers.");
