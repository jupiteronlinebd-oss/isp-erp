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

assert.ok(source.includes("agent_version") && source.includes("1.24"), "Current Router Agent version must be declared");
const upgrade = between("'  :if ([:len $scriptIds]=1) do={',", "'  } else={',");
for (const marker of [
  "Existing Router Agent script endpoint did not match",
  "Existing Router Agent does not match the supported 1.17+ source",
  "Multiple Router Agent token declarations found",
  "Existing Router Agent token format did not match",
  "Router Agent upgrade failed; previous script restored",
  "Agent source verification failed; original script restored",
  "Router Agent updated to 1.24",
]) assert.ok(upgrade.includes(marker), `Missing safe upgrade guard: ${marker}`);
assert.ok(upgrade.includes("source=$newSource") && source.includes("installerSource(source)"), "Existing script must receive full current source, not token-only replacement");
assert.ok(upgrade.includes("/system script set $scriptId source=$oldSource"), "Rollback must restore original source");
for (const marker of ["/poll", "accounting_due", "/ack", "1.24"]) {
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
const both=generators.buildMikrotikRouterAgentInstaller(controlToken,origin,23,"both",monitorToken,7);
const monitor=generators.buildMikrotikRouterAgentInstaller(controlToken,origin,23,"monitor",monitorToken,7);
const pppoe=generators.buildMikrotikRouterAgentInstaller(controlToken,origin,23,"pppoe",monitorToken,7);
for(const invalidId of [undefined,null,0,-1,1.5,"7"])
 assert.throws(()=>generators.buildMikrotikRouterAgentInstaller(controlToken,origin,23,"both",monitorToken,invalidId),/authenticated inventory router ID/,"No generated installer may omit its authenticated inventory identity");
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
const standaloneProgram=decodedProgram(generators.buildMikrotikRouterAgentInstaller(controlToken,origin,null,"pppoe",controlToken,7));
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
function installerBinding(program){
 const mutation=/^\s*\/system (?:script|scheduler) (?:set|add|remove) /m.exec(program)?.index;
 assert.ok(mutation>0);
 const before=program.slice(0,mutation);
 assert.ok(before.includes('/api/mikrotik/install/7?part=pppoe&snmp=0'),"Old-token ownership check uses the exact inventory ID");
 assert.ok(before.includes('url=$credentialCheck http-method=get http-header-field=("Authorization: Bearer " . $oldToken) check-certificate=yes http-max-redirect-count=0 output=none'),"Existing credential must authenticate for this router before any script or scheduler write");
 assert.ok(before.includes('Existing Router Agent credential is not authorized for this router and installation'),"Unverified old credential fails closed");
 assert.ok(before.includes('[:find $oldSource $expectedApiDeclaration]'),"A different ERP origin cannot pass the existing control source preflight");
}
installerBinding(both);
installerBinding(pppoe);
assert.throws(()=>installerBinding(pppoe.replace('url=$credentialCheck http-method=get','url=$credentialCheck http-method=post')),/authenticate for this router/);
const endpointLine=monitor.split('\n').find(line=>line.includes(':local expectedEndpoint '));
const endpointLiteral=endpointLine.slice(endpointLine.indexOf('expectedEndpoint ')+17,-1);
const exactEndpoint=JSON.parse(endpointLiteral.replaceAll(String.fromCharCode(92)+'$','$'));
assert.equal(exactEndpoint,':local endpoint "'+origin+'/api/network-ingest/23"');
assert.ok(monitorProgram.includes(exactEndpoint));
assert.ok(!monitorProgram.replace('/api/network-ingest/23"','/api/network-ingest/230"').includes(exactEndpoint),"Telemetry ID prefixes cannot pass exact endpoint ownership");
assert.ok(!monitorProgram.replace(origin,'https://another.example.invalid').includes(exactEndpoint),"Different tenant origins cannot pass exact endpoint ownership");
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
const trafficLine=monitorProgram.split("\n").find(line=>line.trimStart().startsWith(":local trafficEvent "));
assert.ok(trafficLine.trimStart().startsWith(':local trafficEvent [:serialize to=json value={')&&trafficLine.endsWith('options=json.no-string-conversion]'),
 "Aggregate rates use native typed JSON so absent values cannot leave empty numeric literals");
for(const field of ['"event_id"=("traffic-" . $eventBase)','"event_type"="traffic_sample"','"interface_name"="aggregate"','"rx_bps"=$trafficRx','"tx_bps"=$trafficTx'])
 assert.ok(trafficLine.includes(field),"Aggregate traffic wire field remains explicit and typed: "+field);
const trafficRead=monitorProgram.slice(monitorProgram.indexOf(':global jupiterTrafficRx ""'),monitorProgram.indexOf(trafficLine));
for(const marker of [':global jupiterTrafficRx ""',':global jupiterTrafficTx ""',
 ':local sampleRx $"rx-bits-per-second"',':local sampleTx $"tx-bits-per-second"',
 ':set sampleRx $"received-bits-per-second"',':set sampleTx $"sent-bits-per-second"',
 '[:typeof $trafficRx]="num"','[:typeof $trafficTx]="num"',
 '($trafficRx>=0)','($trafficTx>=0)','($trafficRx<=1000000000000)','($trafficTx<=1000000000000)',
 ':if ($trafficValid=true) do={'])
 assert.ok(trafficRead.includes(marker),"Traffic is sent only after an available bounded numeric pair: "+marker);
assert.ok(!monitorProgram.includes(':global jupiterTrafficRx 0')&&!monitorProgram.includes(':global jupiterTrafficTx 0'),
 "An unavailable callback must not fabricate a zero-rate sample");
assert.ok(monitorProgram.includes('} else={ :log warning "JOS ERP traffic_sample_unavailable" }'),"Missing rates leave a gap with a bounded diagnostic");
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
indexedRows(pppoeProgram,{activeRows:1,activeKickRows:1,capturedRows:1,results:1,inventoryRows:5});
indexedRows(standaloneProgram,{activeRows:1,activeKickRows:1,capturedRows:1,results:1,inventoryRows:5,oltNeighbors:1,pingRows:1,discovered:2,pppoeBridgeRows:1});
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
assert.ok(pppoeProgram.includes(':set profileRows [/ppp profile print as-value'),"Native as-value profile rows already form a list");
const referenceMonitor=monitorExports.buildMikrotikTelemetrySource(origin+"/api/network-ingest/23",monitorToken,"7");
assert.ok(referenceMonitor.includes(':set peers ($peers,{')&&!referenceMonitor.includes(':set ($peers->[:len $peers])'),"Shared legacy/reference telemetry source is not rewritten");
assert.ok(referenceMonitor.includes(':global jupiterTrafficRx 0')&&referenceMonitor.includes(':local trafficEvent (')&&!referenceMonitor.includes(':local trafficEvent [:serialize'),
 "The traffic correction is confined to the canonical adapter; frozen legacy/reference source remains unchanged");
const changedBoundary=loadGenerator(source,{"./mikrotik-telemetry-source":{...monitorExports,buildMikrotikTelemetrySource:(...args)=>monitorExports.buildMikrotikTelemetrySource(...args).replace(':set peers ($peers,{',':set changedPeers ($peers,{')}});
assert.throws(()=>changedBoundary.buildMikrotikRouterAgentInstaller(controlToken,origin,23,"monitor",monitorToken,7),/Canonical telemetry row boundary changed/,"Canonical adaptation must stop if the protected source contract changes");
const changedTrafficBoundary=loadGenerator(source,{"./mikrotik-telemetry-source":{...monitorExports,buildMikrotikTelemetrySource:(...args)=>monitorExports.buildMikrotikTelemetrySource(...args).replace(':global jupiterTrafficRx 0',':global changedTrafficRx 0')}});
assert.throws(()=>changedTrafficBoundary.buildMikrotikRouterAgentInstaller(controlToken,origin,23,"monitor",monitorToken,7),/Canonical traffic source boundary changed/,"Canonical traffic adaptation must stop on a changed source boundary");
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
const createStart=syncProgram.indexOf(':if ([:len $secretIds]=0) do={');
const existingStart=syncProgram.indexOf('    } else={\n      :local secretId ',createStart);
const creation=syncProgram.slice(createStart,existingStart);
for(const marker of ['[/ppp profile find where name=$profile]','[:len $availableProfiles]!=1','[/ppp profile find where name="default"]','[:len $defaultProfiles]!=1',':set profile "default"',':set profileSynced false',':set profileWarning "pppoe_profile_default_fallback"'])
 assert.ok(creation.includes(marker),"New secret uses only a live verified default and reports fallback truth: "+marker);
assert.ok(creation.indexOf('pppoe_default_profile_unavailable')<creation.indexOf('/ppp secret add'),"Missing default stops before creating a secret");
assert.ok(!syncProgram.slice(existingStart).includes(':set profile "default"'),"State-only ON/OFF never resets an existing working speed profile merely because ERP mapping is absent");
assert.ok(syncProgram.includes('profile=$finalProfile;"profile_synced"=$profileSynced;"profile_warning"=$profileWarning'),"ACK reports actual readback profile and preserves the fallback warning");
assert.ok(syncProgram.includes('($profileWarning="pppoe_profile_default_fallback") && ($finalProfile!="default")'),"Default fallback readback mismatch fails the command instead of producing a contradictory successful receipt");
assert.ok(syncProgram.indexOf('pppoe_default_profile_readback_mismatch')<syncProgram.indexOf('success=true;username=$username;service=$finalService'),"Only verified default readback may report fallback success");
const macLiteral=syncProgram.match(/\$callerId~"([^"\n]+)"/)[1];
assert.ok(macLiteral.endsWith(String.fromCharCode(92)+"$"),"Regex anchor must be literal, not RouterOS variable interpolation");
const macPattern=new RegExp(macLiteral.replaceAll(String.fromCharCode(92)+"$","$"));
for(const value of ["AA:BB:CC:DD:EE:FF","00:11:22:33:44:55"])assert.ok(macPattern.test(value));
for(const value of ["aa:bb:cc:dd:ee:ff","AA:BB:CC:DD:EE:FF:00","AA-BB-CC-DD-EE-FF","AA:BB:CC:DD:EE:FZ","prefix-AA:BB:CC:DD:EE:FF"])assert.ok(!macPattern.test(value));
assert.ok(syncProgram.includes('($callerId!="")'),"Explicit empty caller ID remains the supported unbind operation");
const inventoryStart=pppoeProgram.indexOf(':onerror inventoryError in={');
const inventoryProgram=pppoeProgram.slice(inventoryStart,pppoeProgram.indexOf(':onerror accountingBlockError in={',inventoryStart));
for(const kind of ["pppoe","hotspot","profile","pool","queue"])
 assert.ok(inventoryProgram.includes('kind="'+kind+'"'),"Chunked inventory preserves "+kind);
assert.ok(inventoryProgram.includes('($inventoryNow-$josPppoeInventoryUptime)>=5m')&&inventoryProgram.includes('[:typeof $josPppoeInventoryUptime]!="time"'),"Inventory has first-run and five-minute success pacing");
assert.ok(inventoryProgram.includes('($inventoryNow-$josPppoeInventoryAttempt)<1m'),"An unavailable upload has a bounded retry cadence");
assert.ok(inventoryProgram.indexOf(':local inventoryReceipt [$josUploadBatch')<inventoryProgram.indexOf(':set josPppoeInventoryUptime [/system resource get uptime]'),"Success cadence advances only after a validated complete receipt");
assert.ok(inventoryProgram.includes('(($item->"service")="pppoe") || (($item->"service")="any")'));
assert.ok(!/password|caller-id|caller_id/.test(inventoryProgram),"Read-only inventory excludes passwords and MAC values");
assert.ok(inventoryStart>pppoeProgram.indexOf('JOS ERP pppoe_ack_unverified'),"Inventory upload follows command application and ACK");
assert.ok(inventoryStart<pppoeProgram.indexOf(':onerror accountingBlockError in={'),"Optional accounting failure cannot prevent inventory synchronization");
assert.ok(!pppoeProgram.includes('inventory_limit')&&!pppoeProgram.includes('inventoryAllowed')&&!pppoeProgram.includes('activeJson'),"The old all-or-nothing500 / full-active-string path is removed");
assert.ok(pppoeProgram.includes('name=[:tostr $activeName];"session_id"='),"Complete active snapshot includes captured session identity");
assert.ok(pppoeProgram.includes(':local activeUptime [/ppp active get $activeId uptime]')&&pppoeProgram.includes('"session_uptime"=[:tostr $activeUptime]'),"Session incarnation evidence carries the same captured RouterOS uptime as the local fence");
const batchStart=pppoeProgram.indexOf(':local josUploadBatch do={');
const batchEnd=pppoeProgram.indexOf(':local profileRows ',batchStart);
const batchProgram=pppoeProgram.slice(batchStart,batchEnd);
for(const marker of [':local batchRows $3',':local batchStream $5',':local byteLength $6',':local stop $offset','(($stop-$offset)<200)','($pageBytes+$rowBytes+1)>=48000','[:serialize to=json value=$nextRow options=json.no-string-conversion]','pppoe_batch_row_too_large','($batchBytes>16777216)','($batchPages>1024)'])
 assert.ok(batchProgram.includes(marker),"Byte-bounded native array page: "+marker);
assert.ok(batchProgram.includes('from=json value=($downloaded->"data") options=json.no-string-conversion'));
assert.ok(batchProgram.includes('[:typeof $generation]!="str"')&&batchProgram.includes('[:len $generation]!=36'));
for(const phase of ["begin","page","commit"])
 assert.ok(batchProgram.includes('($receipt->"phase")!="'+phase+'"'),"Receipt explicitly verifies "+phase);
for(const marker of ['($receipt->"stream")!=$batchStream','($receipt->"generation")!=$generation','($receipt->"next_offset")!=$stop','($receipt->"next_offset")!=$rowCount','($receipt->"complete")!=true'])
 assert.ok(batchProgram.includes(marker),"A response alone cannot promote an incomplete/wrong generation: "+marker);
function verifyBatchRetrySafety(program){
 const transport=program.slice(program.indexOf(':local josUploadBatch do={'),program.indexOf(':local profileRows '));
 assert.ok(transport.includes('"defer_if_not_due"=true'),"begin explicitly negotiates a typed cooldown response with a quoted RouterOS key");
 for(const marker of ['($deferred->"version")!=1','($deferred->"stream")!=$batchStream','($deferred->"phase")!="begin"','($deferred->"reason")!="snapshot_not_due"','[:typeof $retrySeconds]!="num"','($retrySeconds<1) || ($retrySeconds>$maximumRetry)','[:typeof ($reply->"sync_batch")]!="nothing"','[:typeof ($reply->"commands")]!="nothing"'])
  assert.ok(transport.includes(marker),"deferred reply must remain bounded, typed and separate from a receipt or command: "+marker);
 const pageBudget=transport.indexOf('($pageBytes+$rowBytes+1)>=48000'),pageAppend=transport.indexOf(':set ($pageRows->[:len $pageRows]) $nextRow');
 assert.ok(pageBudget>=0&&pageBudget<pageAppend,"UTF-8 envelope budget must be checked before appending each row");
 assert.ok(transport.includes('(($stop-$offset)<200)'),"a page must never exceed 200 records");
 const send=transport.indexOf(':set reply [$postBatch $batchApi $batchHeaders $body "page"]');
 assert.ok(transport.lastIndexOf(':if ([$byteLength $body]>=48000)',send)>pageAppend,"final serialized page must be byte checked before HTTP POST");
 assert.ok(!transport.includes('[:pick $batchRows $offset $stop]'),"do not serialize an unbounded candidate page before discovering its size");
 for(const phase of ['begin','page','commit'])assert.ok(transport.includes('$body "'+phase+'"]'),"HTTP failures identify the exact batch phase");
 assert.ok(transport.includes('("Status " . $status)')&&transport.includes('("http_" . $status)'),"native HTTP status becomes a fixed, credential-free diagnostic code");
 assert.ok(transport.includes('http-max-redirect-count=0'),"batch bearer requests cannot follow redirects");
 assert.ok(!/:log[^\n]*\$(?:requestError|downloaded|postHeaders|postBody)/.test(transport),"raw transport errors and request secrets are never logged");
 const inventory=program.slice(program.indexOf(':local inventoryStage '),program.indexOf(':onerror accountingBlockError in={'));
 const inventoryWait=inventory.slice(inventory.indexOf(':if ([:typeof $inventoryDeferred]="array")'),inventory.indexOf('  } else={',inventory.indexOf(':if ([:typeof $inventoryDeferred]="array")')));
 assert.ok(inventoryWait.includes(':set josPppoeInventoryRetryAt')&&!inventoryWait.includes(':set josPppoeInventoryUptime'),"inventory deferral sets only a retry deadline, never successful completion");
 assert.ok(inventory.includes('($inventoryReceipt->"sync_batch"->"complete")!=true'),"inventory completion clock requires an actual complete receipt");
 assert.ok(inventory.includes('($josPppoeInventoryRetryAt-$inventoryNow)<=5m'),"inventory retry deadline is bounded after clock reset");
 const sessions=program.slice(program.indexOf(':local basePoll '),program.indexOf(':local results [:toarray ""]'));
 const sessionWait=sessions.slice(sessions.indexOf(':if ([:typeof $sessionsDeferred]="array")'),sessions.indexOf('   } else={',sessions.indexOf(':if ([:typeof $sessionsDeferred]="array")')));
 assert.ok(sessionWait.includes(':set josPppoeSessionsRetryAt')&&!sessionWait.includes(':set josPppoeSessionsUptime')&&!sessionWait.includes(':set pollReceived true'),"session deferral cannot claim successful capture or allow operations");
 assert.ok(sessions.includes('($response->"sync_batch"->"complete")!=true'),"session completion clock requires an actual complete receipt");
 assert.ok(sessions.includes('($josPppoeSessionsRetryAt-$sessionsNow)<=30s'),"session retry deadline is bounded after clock reset");
}
verifyBatchRetrySafety(pppoeProgram);
assert.throws(()=>verifyBatchRetrySafety(pppoeProgram.replace('"defer_if_not_due"=true','defer_if_not_due=true')),/quoted RouterOS key/);
assert.throws(()=>verifyBatchRetrySafety(pppoeProgram.replace('($pageBytes+$rowBytes+1)>=48000','false')),/before appending each row/);
assert.throws(()=>verifyBatchRetrySafety(pppoeProgram.replace('(($stop-$offset)<200)','(($stop-$offset)<5000)')),/200 records/);
assert.throws(()=>verifyBatchRetrySafety(pppoeProgram.replace(':set josPppoeInventoryRetryAt ([/system resource get uptime]',':set josPppoeInventoryUptime ([/system resource get uptime]')),/never successful completion/);
assert.throws(()=>verifyBatchRetrySafety(pppoeProgram.replace('($inventoryReceipt->"sync_batch"->"complete")!=true','false')),/actual complete receipt/);
assert.throws(()=>verifyBatchRetrySafety(pppoeProgram.replace('($response->"sync_batch"->"complete")!=true','false')),/actual complete receipt/);
const byteProgram=pppoeProgram.slice(pppoeProgram.indexOf(':local josByteLength do={'),batchStart);
assert.ok(byteProgram.includes('[:pick $josText $josPos ($josPos+4096)]')&&byteProgram.includes('[:len [:convert $josPart from=raw to=hex]]/2'),"Byte measurement never doubles an unbounded body into one temporary string");
const pollStart=pppoeProgram.indexOf(':local basePoll ');
const pollEnd=pppoeProgram.indexOf(':local results [:toarray ""]',pollStart);
const pollProgram=pppoeProgram.slice(pollStart,pollEnd);
assert.ok(pollProgram.includes('[:len $activeRows]<=200')&&pollProgram.includes('"sessions" $josByteLength $pppoeSummary $profileRows'),"Large snapshots use the staged session protocol with the same captured rows");
assert.ok(pollProgram.includes('($sessionsNow-$josPppoeSessionsUptime)<30s'),"Large session cadence matches the bounded server publication interval");
assert.ok(pollProgram.includes('"defer_operations"=true'),"Failed capture/batch heartbeat explicitly defers typed operations");
const fallback=pollProgram.slice(pollProgram.indexOf(':if (($activeComplete=false) || ($useSessionBatch=true))'));
assert.ok(!fallback.includes('"active_sessions_complete"')&&!fallback.includes('"active_sessions"'),"Fallback cannot prove absence or a session incarnation");
assert.ok(pollProgram.includes('($summaryAge<1m)'),"An old capture cannot refresh summary freshness after a slow failed batch");
assert.ok(!pppoeProgram.includes('"olt_neighbors"=' )&&!pppoeProgram.includes('->"olt_neighbors"'),"Control-only program does not clear the telemetry discovery snapshot");
assert.ok(pppoeProgram.includes('[/ppp profile print count-only]<=500'),"Preserve existing complete profile-detail coverage when it fits");
assert.ok(pollProgram.split("\n").filter(line=>line.includes(':set ($pollPayload->"profiles")')).every(line=>line.includes('($profileReady=true)')),"Unavailable profiles are omitted, never represented as a complete empty list");
const envelopeLines=pppoeProgram.split("\n").filter(line=>/:(?:local|set) (?:basePoll|envelope|pollPayload) \{/.test(line));
assert.ok(envelopeLines.length>=5);
for(const line of envelopeLines){
 assert.ok(line.includes('"agent_version"="1.24"')&&line.includes('"pppoe_operations_version"=1'),"Every normal/fallback/batch envelope preserves the typed operation capability");
}
const summary=pppoeProgram.slice(pppoeProgram.indexOf(':local pppoeSummary '),pollStart);
for(const marker of ['($activeComplete=true)','proplist=name,service,disabled','("ppp:" .','[:typeof ($names->$key)]!="bool"','($activeNames->$key)=true','version=1;complete=true;total=$total;online=$online;disabled=$disabled'])
 assert.ok(summary.includes(marker),"Complete unique local-secret summary: "+marker);
for(const [name,program] of [["control",pppoeProgram],["standalone control",standaloneProgram],["monitor",monitorProgram]]){
 assert.ok(!/:return(?=[ \t]*(?:[;}\r\n]|$))/.test(program),name+" has no value-less return on RouterOS7.24.5");
 assert.ok(program.split("\n")[0].includes(':return ""'),name+" overlap guard returns an explicit empty value");
}
assert.ok(referenceMonitor.includes(':return }'),"Owner-frozen reference retains its exact original return syntax");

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
 assert.throws(()=>generators.buildMikrotikRouterAgentInstaller(controlToken,invalidOrigin,23,"both",monitorToken,7));
 assert.throws(()=>legacy.buildPppoeAgentTerminalInstaller(23,monitorToken,"fixture",invalidOrigin));
}
assert.throws(()=>generators.buildMikrotikRouterAgentInstaller(controlToken,origin,23,"both","invalid",7));
const escapedOrigin="https://erp$literal.invalid",escapedValue="https://erp"+String.fromCharCode(92)+"$literal.invalid";
assert.ok(legacy.buildPppoeAgentTerminalInstaller(23,monitorToken,"fixture",escapedOrigin).includes(escapedValue));
const escaped=generators.buildMikrotikRouterAgentInstaller(controlToken,escapedOrigin,23,"both",monitorToken,7);
for(const name of ["josPreparedMonitorSource","josPreparedControlSource"]){
 const decoded=decodedProgram(escaped,name);
 assert.ok(decoded.includes(escapedValue),"Literal dollar survives both installer and program quoting layers");
}
console.log("PASS actual generated sources: actual clock offset, typed snapshot/ACK, exact-session kick, explicit MAC/readback, bounded staged inventory/session sync, explicit return values, duplicate-writer preflight, dual credentials and trusted escaping (RouterOS runtime acceptance remains separate)");
