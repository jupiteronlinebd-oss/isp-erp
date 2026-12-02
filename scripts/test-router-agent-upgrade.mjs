// Regression guard for issue #419: existing v1.17 RouterOS agents must be upgraded,
// not merely have their authentication key replaced. This is source-level verification;
// live RouterOS compatibility and check-in still require operator-approved testing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";

const source = readFileSync(new URL("../app/lib/mikrotik-router-agent-installer.ts", import.meta.url), "utf8");
const between = (start, end) => {
  const i = source.lastIndexOf(start);
  assert.ok(i >= 0, `Missing installer section: ${start}`);
  const j = source.indexOf(end, i + start.length);
  assert.ok(j > i, `Missing installer section terminator: ${end}`);
  return source.slice(i, j);
};

assert.ok(source.includes("agent_version") && source.includes("1.23"), "Current Router Agent version must be declared");
const upgrade = between("'  :if ([:len $scriptIds]=1) do={',", "'  } else={',");
for (const marker of [
  "Existing Router Agent script endpoint did not match",
  "Existing Router Agent does not match the supported 1.17+ source",
  "Multiple Router Agent token declarations found",
  "Existing Router Agent token format did not match",
  "Router Agent upgrade failed; previous script restored",
  "Agent source verification failed; original script restored",
  "Router Agent updated to 1.23",
]) assert.ok(upgrade.includes(marker), `Missing safe upgrade guard: ${marker}`);
assert.ok(upgrade.includes("source=$newSource") && source.includes("installerSource(source)"), "Existing script must receive full current source, not token-only replacement");
assert.ok(upgrade.includes("/system script set $scriptId source=$oldSource"), "Rollback must restore original source");
for (const marker of ["/poll", "accounting_due", "/ack", "1.23"]) {
  assert.ok(upgrade.includes(marker), `Upgrade verification must check ${marker}`);
}
assert.ok(source.includes("Existing Router Agent scheduler was left unchanged."), "Preserve existing scheduler");
assert.ok(source.includes("Telemetry scheduler exists without its script; no changes made"), "Preserve telemetry safeguards");
// Optional IPv6 metadata cannot be a precondition for IPv4 accounting. Keep
// this guard separate from the outer block that reports a whole-batch failure.
assert.ok(source.includes(':local ipv6UsedRows [:toarray ""]'));
assert.match(source, /:onerror ipv6PoolReadError in=\{ :set ipv6UsedRows \[\/ipv6 pool used print as-value proplist=info,prefix\] \} do=\{ :log warning "JOS ERP IPv6 pool read unavailable; accounting continues" \}/);
assert.ok(source.includes(':if ([:typeof $separator]="num") do={'), "Absent counter delimiter must not be treated as a numeric position");
assert.ok(source.includes('([:typeof $download]="num") && ([:typeof $upload]="num") && ($download>=0) && ($upload>=0)'),
  "Null or malformed RouterOS counters must not enter an accounting payload");
assert.ok(source.includes('} else={ :set skippedStats ($skippedStats+1) }') && source.includes(':if ($skippedStats=0) do={'),
  "Missing counters must keep a snapshot incomplete so unmeasured sessions are not closed");
console.log("Router Agent existing-script upgrade regression guards passed");

// Exercise the real generators with isolated credentials, then decode the exact
// RouterOS source quoted by the installer. This is not a RouterOS emulator.
const ts=createRequire(import.meta.url)("typescript");
function loadGenerator(text,dependencies={}){
 const exports={};
 const compiled=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
 assert.equal(compiled.diagnostics.length,0);
 runInNewContext(compiled.outputText,{exports,URL,Error,require:specifier=>{assert.ok(Object.hasOwn(dependencies,specifier));return dependencies[specifier];}},{timeout:3000});
 return exports;
}
const monitorExports=loadGenerator(readFileSync(new URL("../app/lib/mikrotik-telemetry-source.ts",import.meta.url),"utf8"));
const generators=loadGenerator(source,{"./mikrotik-telemetry-source":monitorExports});
const legacy=loadGenerator(readFileSync(new URL("../app/lib/mikrotik-pppoe-agent-template.ts",import.meta.url),"utf8"));
const controlToken="josmt_"+"a".repeat(64),monitorToken="b".repeat(64),origin="https://erp.example.invalid";
const both=generators.buildMikrotikRouterAgentInstaller(controlToken,origin,23,"both",monitorToken);
const monitor=generators.buildMikrotikRouterAgentInstaller(controlToken,origin,23,"monitor",monitorToken);
const pppoe=generators.buildMikrotikRouterAgentInstaller(controlToken,origin,23,"pppoe",monitorToken);
const firstProgram=pppoe.indexOf('\n\n{\n  :local scriptName "jos-erp-router-agent";');
assert.ok(firstProgram>0,"Control preflight precedes the canonical installer block");
const preflight=pppoe.slice(0,firstProgram);
assert.ok(both.startsWith(preflight+"\n\n"),"A combined install checks duplicate writers before either script can change");
for(const marker of ['name="jupiterbd-erp-pppoe-agent"','name="JOS-ERP"',"/api/mikrotik/pppoe-agents/","/system script get $oldId source","/system scheduler get $oldId on-event"])
 assert.ok(preflight.includes(marker),"Legacy writer preflight covers "+marker);
assert.ok(!/\/system (script|scheduler) (add|set|remove)/.test(preflight),"Preflight never deletes or rewrites a legacy writer");
assert.ok(monitor.includes("Existing telemetry source contains a legacy PPPoE hook"),"Monitor-only upgrade cannot silently discard a legacy control hook");
function decodedProgram(installer,name="newSource"){
 const checked=name==="newSource"?"checkedProgram":name+"Checked";
 const declaration=installer.split(":local "+name+" (")[1].split(");\n  :local "+checked)[0];
 return declaration.split(" . "+String.fromCharCode(92,10)+"    ")
  .map(line=>JSON.parse(line.replaceAll(String.fromCharCode(92)+"$","$"))).join("");
}
const monitorProgram=decodedProgram(monitor),pppoeProgram=decodedProgram(pppoe);
const standaloneProgram=decodedProgram(generators.buildMikrotikRouterAgentInstaller(controlToken,origin,null,"pppoe"));
assert.equal(decodedProgram(both,"josPreparedMonitorSource"),monitorProgram,"Combined installer prepares the same monitor program once");
assert.equal(decodedProgram(both,"josPreparedControlSource"),pppoeProgram,"Combined installer prepares the same control program once");
assert.equal((both.match(/:local josPrepared(?:Monitor|Control)Source \(/g)||[]).length,2);
assert.ok(!both.includes(":local newSource ("),"Full installer does not duplicate the two embedded programs for preflight");
const firstMutation=/^\s*\/system (?:script|scheduler) (?:set|add|remove) /m.exec(both)?.index;
assert.ok(firstMutation>0);
const allPreflight=both.slice(0,firstMutation);
for(const marker of [":parse $josPreparedMonitorSource",":parse $josPreparedControlSource",
 "More than one telemetry script found","Telemetry scheduler name is used by another task","Existing telemetry endpoint did not match",
 "More than one Router Agent script found","Router Agent scheduler name is used by another task","Existing Router Agent token format did not match"])
 assert.ok(allPreflight.includes(marker),"Predictable second-script failures are checked before the first mutation: "+marker);
assert.ok(both.includes(':local newSource $josPreparedMonitorSource;')&&both.includes(':local newSource $josPreparedControlSource;'),"Prepared sources remain available to their nested apply blocks");
assert.ok(!monitorProgram.includes('"+06:00"'),"Canonical monitor uses the router's actual UTC offset");
for(const marker of ['[/system clock get gmt-offset]','[:typeof $gmtOffset]!="num"','($gmtOffset-4294967296)','($gmtOffset < -50400)','($gmtOffset>50400)','($gmtOffset%60)!=0','($gmtOffset/3600)','(($gmtOffset%3600)/60)','$gmtSign . $gmtHours . ":" . $gmtMinutes'])
 assert.ok(monitorProgram.includes(marker),"Validated RouterOS clock formatting: "+marker);
assert.ok(monitorProgram.indexOf('telemetry_clock_offset_invalid')<monitorProgram.indexOf('/tool fetch'),"Invalid clock offset is rejected before telemetry is sent");
const snapshotLine=monitorProgram.split("\n").find(line=>line.startsWith(":local meta "));
assert.ok(snapshotLine.startsWith(':local meta [:serialize to=json value={')&&snapshotLine.endsWith('options=json.no-string-conversion]'),"Snapshot metadata uses the typed serializer, not concatenated JSON");
for(const field of ["identity","board_name","routeros_version","uptime"])
 assert.ok(snapshotLine.includes((field.includes("_")?JSON.stringify(field):field)+'=[:tostr $'),"Snapshot string remains escaped text: "+field);
for(const field of ['"cpu_load"=$cpu','"free_memory"=$free','"total_memory"=$total'])
 assert.ok(snapshotLine.includes(field),"Snapshot measurement keeps its real numeric type: "+field);
for(const field of ["event_id","event_type","board_name","routeros_version","cpu_load","free_memory","total_memory"])
 assert.ok(snapshotLine.includes('"'+field+'"='),"Non-lowercase dictionary key follows RouterOS quoted-key syntax: "+field);
assert.ok(monitorProgram.includes(':local token "'+monitorToken+'"'),"Existing independent telemetry credential is used only by its transport");
assert.ok(monitorProgram.includes(':local controlToken "'+controlToken+'"'),"Discovery retains the canonical control credential");
assert.ok(monitorProgram.includes('"Authorization: Bearer " . $controlToken'));
assert.ok(pppoeProgram.includes(':local token "'+controlToken+'"')&&!pppoeProgram.includes(monitorToken));
assert.ok(pppoeProgram.includes('value=($pollResult->"data") options=json.no-string-conversion'));
assert.ok(pppoeProgram.includes(':serialize to=json value={results=$results} options=json.no-string-conversion'));
assert.ok(pppoeProgram.includes('value=($ackResponse->"data") options=json.no-string-conversion'));
assert.ok(pppoeProgram.includes('($ackAccepted+$ackFailed)!=[:len $results]'),"HTTP acceptance alone cannot certify every queued result");
// Oracle CHR / RouterOS 7.24.5 demonstrated that ($rows,$dictionary) merges
// dictionary keys: a single four-field ACK became an object with :len = 4.
// Check the actual embedded programs, not a JS imitation of RouterOS arrays.
function indexedRows(program,sites){
 for(const [name,count] of Object.entries(sites)){
  const append=':set ($'+name+'->[:len $'+name+']) ';
  assert.equal(program.split(append).length-1,count,name+" keeps each dictionary as one nested row");
  assert.ok(!program.includes(':set '+name+' ($'+name+','),name+" never concatenates dictionary keys");
 }
 assert.ok(!/:set (\w+) \(\$\1,\{/.test(program),"No remaining literal dictionary concatenation");
}
indexedRows(pppoeProgram,{activeRows:1,activeKickRows:1,capturedRows:1,results:1,inventoryPppoe:1,inventoryHotspot:1,inventoryProfiles:1,inventoryPools:1,inventoryQueues:1});
indexedRows(standaloneProgram,{activeRows:1,activeKickRows:1,capturedRows:1,results:1,inventoryPppoe:1,inventoryHotspot:1,inventoryProfiles:1,inventoryPools:1,inventoryQueues:1,oltNeighbors:1,pingRows:1,discovered:2,pppoeBridgeRows:1});
indexedRows(monitorProgram,{peers:1,leases:1,sessions:1,nets:2,queues:1,rules:1,discovered:2,pppoeBridgeRows:1});
// RouterOS 7.24.5 also reproduced {event_id=...;event_type=...;cpu_load=0}
// as [false,false,false]. Keys containing underscores must be quoted before
// serialization; correct array nesting alone cannot preserve those fields.
for(const [name,program] of [["control",pppoeProgram],["standalone control",standaloneProgram],["monitor",monitorProgram]]){
 const bareKeys=[...program.matchAll(/[{;]\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*=/g)].map(match=>match[1]);
 assert.deepEqual(bareKeys.filter(key=>!/^[a-z]+$/.test(key)),[],name+" contains no bare nonlowercase dictionary key");
}
for(const key of ["session_id","session_uptime","session_uptime_seconds","control_version","operation_token","profile_synced","profile_warning","ipam_binding"])
 assert.ok(pppoeProgram.includes('"'+key+'"='),"Control wire field remains an explicit string key: "+key);
for(const key of ["event_id","target_key","target_label","target_address","packet_loss"])
 assert.ok(standaloneProgram.includes('"'+key+'"='),"Ping wire field remains an explicit string key: "+key);
for(const program of [standaloneProgram,monitorProgram])for(const key of ["pppoe_bridge","pppoe_username","caller_id_mac","bridge_interface","vlan_id"])
 assert.ok(program.includes('"'+key+'"='),"Discovery wire field remains an explicit string key: "+key);
for(const marker of [':set ($byteCounters->$counterUser)',':set ($ipv6PrefixByUser->$ipv6Username)',':set ($ipv6AddressByUser->$ipv6NeighborUsername)',':set matching ($matching,$liveId)',':set finalActive ($finalActive,$activeId)',':local batchJson "["',':set batchJson ($batchJson . $recordJson)'])
 assert.ok(pppoeProgram.includes(marker),"Dictionary lookups, scalar IDs and explicit accounting JSON remain unchanged: "+marker);
assert.ok(pppoeProgram.includes(':local profileRows [/ppp profile print as-value'),"Native as-value profile rows already form a list");
const referenceMonitor=monitorExports.buildMikrotikTelemetrySource(origin+"/api/network-ingest/23",monitorToken,"7");
assert.ok(referenceMonitor.includes(':set peers ($peers,{')&&!referenceMonitor.includes(':set ($peers->[:len $peers])'),"Shared legacy/reference telemetry source is not rewritten");
const changedBoundary=loadGenerator(source,{"./mikrotik-telemetry-source":{...monitorExports,buildMikrotikTelemetrySource:(...args)=>monitorExports.buildMikrotikTelemetrySource(...args).replace(':set peers ($peers,{',':set changedPeers ($peers,{')}});
assert.throws(()=>changedBoundary.buildMikrotikRouterAgentInstaller(controlToken,origin,23,"monitor",monitorToken),/Canonical telemetry row boundary changed/,"Canonical adaptation must stop if the protected source contract changes");
assert.ok(!pppoeProgram.includes('error=$commandError'),"Raw command diagnostics must not expose a password");
const kickStart=pppoeProgram.indexOf(':if ($operation="kick") do={');
const kickEnd=pppoeProgram.indexOf('  } else={\n  :onerror commandError',kickStart);
assert.ok(kickStart>0&&kickEnd>kickStart);
const kickProgram=pppoeProgram.slice(kickStart,kickEnd);
assert.ok(!kickProgram.includes('/ppp secret'),"A kick has no path to changing a permanent secret");
for(const marker of ['service]="pppoe"','session-id]]=$sessionId','[:len $matching]!=1','/ppp active remove $kickId','($result->"kicked") true','($controlVersion<0)'])
 assert.ok(kickProgram.includes(marker),"Exact-session kick guard: "+marker);
assert.ok(kickProgram.indexOf('[:len $matching]!=1')<kickProgram.indexOf('/ppp active remove $kickId'));
assert.ok(kickProgram.indexOf('kick_not_verified')<kickProgram.indexOf('($result->"success") true'),"Kick needs post-removal evidence");
assert.ok(!kickProgram.includes('enabled=')&&!kickProgram.includes('password='),"Kick ACK cannot certify permanent secret state");
for(const marker of ['"session_uptime_seconds"=$sessionUptimeSeconds','[:typeof $sessionUptimeSeconds]!="num"','($sessionUptimeSeconds<3)','($sessionUptimeSeconds>315576000)','[:len $capturedRows]!=1','$kickId!=($captured->"id")','kick_snapshot_changed','kick_session_replaced'])
 assert.ok(kickProgram.includes(marker),"Kick incarnation readback fence: "+marker);
assert.ok(kickProgram.indexOf('kick_session_replaced')<kickProgram.indexOf('/ppp active remove $kickId'),"Uptime continuity is checked before the only removal");
assert.ok(pppoeProgram.indexOf(':set ($activeKickRows->[:len $activeKickRows])')<pppoeProgram.indexOf(':local pollResult'),"The local session and router clocks are captured before the request");
// Evaluate only the integer arithmetic emitted by the actual generator. This
// checks the monotonic-time fence; it is not a RouterOS command interpreter.
function integerExpression(expression,values){
 const numeric=expression.replace(/\[:tonsec \$(\w+)\]/g,(_match,key)=>"$"+key+"Ns")
  .replace(/\$(\w+)/g,(_match,key)=>{assert.ok(Object.hasOwn(values,key),key);return "("+BigInt(values[key])+"n)";})
  .replace(/\b\d+\b/g,digits=>digits+"n");
 assert.match(numeric,/^[\d\sn()+\-*/%<>=!|&]+$/);
 return Function('"use strict";return ('+numeric+');')();
}
const capturedMismatch=kickProgram.match(/:if \((\(\$capturedNs\/1000000000\)!=\$sessionUptimeSeconds)\)/)[1];
const elapsedExpression=kickProgram.match(/:local elapsedNs (.+)/)[1],driftExpression=kickProgram.match(/:local driftNs (.+)/)[1];
const driftReject=kickProgram.match(/:if \((\(\$elapsedNs<0\).+)\) do=\{ :error "kick_session_replaced"/)[1];
function uptimeFence(seconds,capturedNs,capturedClockNs,currentUptimeNs,currentClockNs){
 const values={sessionUptimeSeconds:seconds,capturedNs,capturedClockNs,currentUptimeNs,currentClockNs};
 if(integerExpression(capturedMismatch,values))return false;
 values.elapsedNs=integerExpression(elapsedExpression,values);
 values.driftNs=integerExpression(driftExpression,values);
 return !integerExpression(driftReject,values);
}
const second=1000000000n;
assert.equal(uptimeFence(10,10n*second,1000n*second,12n*second,1002n*second),true);
assert.equal(uptimeFence(10,10n*second,1000n*second,2n*second,1002n*second),false,"A reused session ID with reset uptime cannot be kicked");
assert.equal(uptimeFence(10,10n*second,1000n*second,9n*second,999n*second),false,"Router clock rollback cannot verify identity");
assert.equal(uptimeFence(11,10n*second,1000n*second,12n*second,1002n*second),false,"A command for a different captured uptime cannot remove the session");
assert.equal(uptimeFence(10,10n*second+750000000n,1000n*second,12n*second+750000000n,1002n*second),true,"Fractional duration is floored only for the echoed seconds");
assert.equal(uptimeFence(10,10n*second,1000n*second,11n*second,1002n*second),true,"Read rounding tolerance is at most one second");
assert.equal(uptimeFence(10,10n*second,1000n*second,11n*second-1n,1002n*second),false);
assert.equal(uptimeFence(10,10n*second,1000n*second,13n*second+1n,1002n*second),false);
const syncProgram=pppoeProgram.slice(kickEnd,pppoeProgram.indexOf(':if ([:len $results]>0)',kickEnd));
for(const marker of ['[:typeof $enabled]!="bool"','[:typeof $forcePassword]!="bool"','if ($hasCallerId=true)','caller-id=$callerId','($callerObserved!=$callerId)','($result->"operation_token") $operationToken','($oldService!="pppoe") && ($oldService!="any")'])
 assert.ok(syncProgram.includes(marker),"Typed and explicit MAC sync: "+marker);
assert.ok(syncProgram.includes(':local disabled true')&&syncProgram.includes(':set disabled false'),"Disabled setter and readback use the same actual boolean type");
const macLiteral=syncProgram.match(/\$callerId~"([^"\n]+)"/)[1];
assert.ok(macLiteral.endsWith(String.fromCharCode(92)+"$"),"Regex anchor must be literal, not RouterOS variable interpolation");
const macPattern=new RegExp(macLiteral.replaceAll(String.fromCharCode(92)+"$","$"));
for(const value of ["AA:BB:CC:DD:EE:FF","00:11:22:33:44:55"])assert.ok(macPattern.test(value));
for(const value of ["aa:bb:cc:dd:ee:ff","AA:BB:CC:DD:EE:FF:00","AA-BB-CC-DD-EE-FF","AA:BB:CC:DD:EE:FZ","prefix-AA:BB:CC:DD:EE:FF"])assert.ok(!macPattern.test(value));
assert.ok(syncProgram.includes('($callerId!="")'),"Explicit empty caller ID remains the supported unbind operation");
const inventoryStart=pppoeProgram.indexOf(':onerror inventoryError in={');
const inventoryEnd=pppoeProgram.indexOf(':local pollResult',inventoryStart);
const inventoryProgram=pppoeProgram.slice(inventoryStart,inventoryEnd);
for(const family of ["Pppoe","Hotspot","Profiles","Pools","Queues"])
 assert.ok(inventoryProgram.includes('[:len $inventory'+family+']>=500'),"Inventory bounds the actual "+family+" list as well as pre-counts");
assert.ok(inventoryProgram.includes('($inventoryNow-$josPppoeInventoryUptime)>=5m')&&inventoryProgram.includes('[:typeof $josPppoeInventoryUptime]!="time"'),"Inventory has first-run and five-minute pacing");
assert.ok(inventoryProgram.includes('($inventoryAllowed=true)')&&inventoryProgram.includes('[:len $inventoryBody]<=60000'),"Inventory is omitted on snapshot fallback or combined body overflow");
assert.ok(pppoeProgram.indexOf(':local inventoryAllowed')<pppoeProgram.indexOf(':if ([:len $pollBody] > 60000)'),"Fallback cannot masquerade as a complete inventory opportunity");
assert.ok(inventoryProgram.includes('(($item->"service")="pppoe") || (($item->"service")="any")'));
assert.ok(!/password|caller-id|caller_id/.test(inventoryProgram),"Read-only inventory excludes passwords and MAC values");
assert.ok(inventoryProgram.includes('version=1;complete=true;pppoe=')&&inventoryProgram.includes('options=json.no-string-conversion'));
assert.ok(pppoeProgram.includes('name=[:tostr $activeName];"session_id"='),"Complete active snapshot includes captured session identity");
assert.ok(pppoeProgram.includes(':local activeUptime [/ppp active get $activeId uptime]')&&pppoeProgram.includes('"session_uptime"=[:tostr $activeUptime]'),"Session incarnation evidence carries the same captured RouterOS uptime as the local fence");
const pollBodies=pppoeProgram.split("\n").filter(line=>/:(?:local|set) pollBody (?:\(|")/.test(line));
assert.ok(pollBodies.length>=3&&pollBodies.every(line=>line.includes('pppoe_operations_version')),"Every normal and fallback poll declares the new typed operation capability");
assert.ok(pollBodies.every(line=>line.includes('1.23')&&line.includes('pppoe_operations_version'+String.fromCharCode(92)+'":1')),"Every fallback identifies the fixed agent while preserving operation protocol version 1");
const completeMarker=String.fromCharCode(92)+'"active_sessions_complete'+String.fromCharCode(92)+'":true';
for(const body of pollBodies){
 assert.equal(body.includes(completeMarker),body.includes('$activeJson'),"Only a complete successfully read active list may prove absence");
 if(!body.includes('$activeJson'))assert.ok(!body.includes('active_sessions_complete'),"Heartbeat fallback cannot create a new session incarnation");
}
assert.ok(pppoeProgram.indexOf('"session_uptime"=')<pppoeProgram.indexOf(':local pollBody'),"All active reads finish before a complete list can be uploaded");
for(const identifier of ["username","sessionId","eventId","sampleTime","completeId"])
 assert.ok(pppoeProgram.includes(':serialize to=json value=$'+identifier+' options=json.no-string-conversion'),"Accounting identity remains a string: "+identifier);
const compatibility=legacy.buildPppoeAgentTerminalInstaller(23,monitorToken,"fixture",origin);
assert.ok(compatibility.startsWith("{\n")&&compatibility.endsWith("\n}"),"Collision guard locals share one interactive scope");
assert.ok(compatibility.includes(':local origin "'+origin+'"')&&!compatibility.includes("erp.jupiterbd.net"));
assert.ok(compatibility.includes(':local josApplied false')&&compatibility.includes(':set josApplied true'));
assert.ok(compatibility.includes(':serialize to=json value=$josAck options=json.no-string-conversion'));
assert.ok(compatibility.includes('[:typeof $josCustomerId] != "num"')&&compatibility.includes('9007199254740991'));
assert.ok(!compatibility.includes('appliedText')&&!compatibility.includes('observedJson'));
assert.ok(!compatibility.includes('/system scheduler add')&&!compatibility.includes('/system script set'));
for(const invalidOrigin of ["http://erp.example.invalid","https://user:pass@erp.example.invalid","https://erp.example.invalid/path","https://erp.example.invalid/?key=x","https://erp.example.invalid/#x"]){
 assert.throws(()=>generators.buildMikrotikRouterAgentInstaller(controlToken,invalidOrigin,23,"both",monitorToken));
 assert.throws(()=>legacy.buildPppoeAgentTerminalInstaller(23,monitorToken,"fixture",invalidOrigin));
}
assert.throws(()=>generators.buildMikrotikRouterAgentInstaller(controlToken,origin,23,"both","invalid"));
const escapedOrigin="https://erp$literal.invalid",escapedValue="https://erp"+String.fromCharCode(92)+"$literal.invalid";
assert.ok(legacy.buildPppoeAgentTerminalInstaller(23,monitorToken,"fixture",escapedOrigin).includes(escapedValue));
const escaped=generators.buildMikrotikRouterAgentInstaller(controlToken,escapedOrigin,23,"both",monitorToken);
for(const name of ["josPreparedMonitorSource","josPreparedControlSource"]){
 const decoded=decodedProgram(escaped,name);
 assert.ok(decoded.includes(escapedValue),"Literal dollar survives both installer and program quoting layers");
}
console.log("PASS actual generated sources: actual clock offset, typed snapshot/ACK, exact-session kick, explicit MAC/readback, bounded paced inventory, duplicate-writer preflight, dual credentials and trusted escaping (RouterOS runtime acceptance remains separate)");
