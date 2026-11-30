// Exercise the actual browser effect with isolated clock/GPS/fetch boundaries.
// No browser session, real location, network call or production token is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source=fs.readFileSync('app/components/SessionLocationGuard.tsx','utf8');
const compiled=ts.transpileModule(source,{fileName:'SessionLocationGuard.tsx',compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});
assert.equal(compiled.diagnostics?.length||0,0);
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();await new Promise(resolve=>setImmediate(resolve));};
function monitor({gps='error',permission='unsupported',required=true,getStatus=200,getBody,postStatus=200,postBody,offline=false,getMode='normal',language='en',initialWarning=false}={}){
 let now=1_800_000_000_000,gpsMode=gps,networkOffline=offline,statusMode=getMode;
 const calls=[],gpsCalls=[],redirects=[],warnings=[],effects=[],timers=new Map(),timeouts=new Map(),listeners=new Map(),pendingGets=[];
 let timerId=0;
 class Clock extends Date{static now(){return now;}}
 const document={visibilityState:'visible',addEventListener:(event,fn)=>listeners.set(event,fn),removeEventListener:event=>listeners.delete(event)};
 const window={location:{assign:url=>redirects.push(url)},setInterval:(fn,ms)=>{timers.set(++timerId,{fn,ms});return timerId;},clearInterval:id=>timers.delete(id),setTimeout:(fn,ms)=>{const id=++timerId;timeouts.set(id,{fn,due:now+ms});return id;},clearTimeout:id=>timeouts.delete(id)};
 const navigator={};
 if(gps!=='unsupported')navigator.geolocation={getCurrentPosition(ok,error,options){
  gpsCalls.push({ok,error,options});
  if(gpsMode==='throw')throw Error('Geolocation provider unavailable');
  if(gpsMode==='success')void Promise.resolve().then(()=>ok({coords:{latitude:23,longitude:90,accuracy:25},timestamp:now}));
  if(gpsMode==='error')void Promise.resolve().then(()=>error({code:1}));
 }};
 if(permission!=='unsupported')navigator.permissions={query:async()=>{if(permission==='error')throw Error('Permissions API unavailable');if(permission==='hold')return new Promise(()=>{});return{state:permission};}};
 const exports={};
 const jsx=(type,props)=>({type,props});
 const imports={react:{useEffect:fn=>effects.push(fn),useState:()=>[initialWarning,value=>warnings.push(value)]},'../lib/use-ui-language':{useUiLanguage:()=>({language})},'react/jsx-runtime':{jsx,jsxs:jsx}};
 vm.runInNewContext(compiled.outputText,{exports,require:name=>{assert.ok(imports[name],'unexpected import '+name);return imports[name];},window,document,navigator,Date:Clock,Response,console,
  fetch:async(url,options={})=>{
   calls.push({url,options});assert.ok(calls.length<60,'GPS denial must not cause a tight status/GPS retry loop');
   if(networkOffline)throw Error('fixture offline');
   const post=options.method==='POST';
   if(!post&&statusMode==='hold')return new Promise(resolve=>pendingGets.push(resolve));
   return Response.json(post?(postBody??{success:true,required}):(getBody??{success:true,required}),{status:post?postStatus:getStatus});
  }
 });
 const rendered=exports.default();assert.equal(effects.length,1);
 const cleanup=effects[0]();
 return{calls,gpsCalls,redirects,warnings,timers,timeouts,listeners,rendered,cleanup,pendingGets,
  setGps:mode=>{gpsMode=mode;},setOffline:value=>{networkOffline=value;},setGetMode:mode=>{statusMode=mode;},
  async advance(ms){now+=ms;for(const [id,{fn,due}] of [...timeouts])if(due<=now){timeouts.delete(id);fn();}for(const {fn}of [...timers.values()])fn();await flush();},
  async visibility(value){document.visibilityState=value;listeners.get('visibilitychange')?.();await flush();}
 };
}
let m=monitor();await flush();
assert.equal(m.gpsCalls.length,1,'One initial fix attempt');
const initialCalls=m.calls.length,initialWarning=m.warnings.at(-1);
await m.advance(90_000);await m.advance(90_000);
assert.equal(m.redirects.length,0,'A delayed/denied GPS fix must not end a valid session');
assert.equal(initialCalls,2,'Initial status plus bounded status confirmation after GPS denial');
assert.equal(initialWarning,true,'A status response alone does not claim GPS recovered');
assert.ok(m.calls.every(c=>c.url==='/api/session-location'),'Monitor never POSTs destructive logout');
assert.equal(m.gpsCalls.length,3,'GPS retry is bounded by the existing polling interval');
assert.equal(m.gpsCalls[0].options.maximumAge,20_000,'Cached fix stays within server freshness bound');
m.setGps('success');await m.advance(20_000);
assert.equal(m.warnings.at(-1),false,'Successful fresh location acknowledgement clears warning');
assert.ok(m.calls.some(c=>c.options.method==='POST'&&JSON.parse(c.options.body).captured_at>0));
const before=m.calls.length;m.cleanup();await m.advance(100_000);
assert.equal(m.calls.length,before);assert.equal(m.timers.size,0);assert.equal(m.listeners.size,0);

// A rejected Permissions API query (for example in Safari) does not mean GPS
// is unavailable. Prompt must also allow the browser to request consent.
for(const permission of ['granted','prompt','error']){
 m=monitor({gps:'success',permission});await flush();
 assert.equal(m.gpsCalls.length,1,permission+' must allow a normal location fix');
 assert.ok(m.calls.some(c=>c.options.method==='POST'),permission+' must reach server verification');
 assert.equal(m.redirects.length,0,'Permission API results alone never expire sessions');
 m.cleanup();
}
// Permissions API can stall forever in embedded Android WebViews. Its optional
// preflight has a bounded fallback that still asks the real GPS provider and
// waits for server acknowledgement, without triggering a logout.
m=monitor({gps:'success',permission:'hold'});await flush();
assert.equal(m.gpsCalls.length,0,'Do not request GPS before permission preflight settles or times out');
assert.equal(m.timeouts.size,1,'Only one permission watchdog is armed');
await m.advance(2_000);
assert.equal(m.gpsCalls.length,0,'Wait for the bounded preflight period');
await m.advance(1_000);
assert.equal(m.gpsCalls.length,1,'Hung optional permission check must not freeze GPS indefinitely');
assert.equal(m.calls.filter(c=>c.options.method==='POST').length,1,'Fallback GPS still verifies via existing authenticated endpoint');
assert.equal(m.redirects.length,0,'Hung permission preflight must not log out valid staff');
assert.equal(m.timeouts.size,0,'Permission timeout must be cleared after fallback');
m.cleanup();
m=monitor({gps:'success',permission:'hold'});await flush();
assert.equal(m.timeouts.size,1);
m.cleanup();
assert.equal(m.timeouts.size,0,'Unmount clears even a pending permission watchdog');
await m.advance(5_000);
assert.equal(m.gpsCalls.length,0,'Unmounted permission preflight cannot request GPS');

// A synchronous browser geolocation exception must never pin inFlight forever.
m=monitor({gps:'throw'});await flush();
assert.equal(m.gpsCalls.length,1,'One initial geolocation invocation');
assert.equal(m.warnings.at(-1),true,'Synchronous geolocation failure shows a retryable warning');
assert.equal(m.redirects.length,0,'Browser API failure never ends the staff session');
assert.ok(m.calls.length>=2,'Server validity is checked after synchronous GPS failure');
m.setGps('success');await m.advance(20_000);
assert.ok(m.calls.some(c=>c.options.method==='POST'),'Next interval can recover and submit a fresh fix');
assert.equal(m.warnings.at(-1),false,'Verified recovery clears the warning');
m.cleanup();
// A hung browser geolocation request must not permanently suppress GPS
// verification. Timeout recovery must also ignore late callbacks from a
// superseded attempt (including stale positive samples).
m=monitor({gps:'hold'});await flush();
assert.equal(m.gpsCalls.length,1);
const staleAttempt=m.gpsCalls[0];
await m.advance(20_000);
assert.equal(m.gpsCalls.length,1,'Do not prompt again before the watchdog threshold');
await m.advance(20_000);
assert.equal(m.gpsCalls.length,2,'A stalled GPS callback can be retried after 40 seconds');
const previousPosts=m.calls.filter(c=>c.options.method==='POST').length;
await staleAttempt.ok({coords:{latitude:23,longitude:90,accuracy:25},timestamp:1_800_000_000_000});
await flush();
assert.equal(m.calls.filter(c=>c.options.method==='POST').length,previousPosts,'Late stale GPS callback must not submit a location');
await m.gpsCalls[1].ok({coords:{latitude:23,longitude:90,accuracy:25},timestamp:1_800_000_040_000});
await flush();
assert.equal(m.calls.filter(c=>c.options.method==='POST').length,previousPosts+1,'Latest GPS attempt may verify location');
assert.equal(m.warnings.at(-1),false,'Latest server-verified recovery clears warning');
assert.equal(m.redirects.length,0);
m.cleanup();

// A stalled initial session-status GET must not stop verification forever.
// A superseded 401 with should_logout=true must never revoke a new probe.
m=monitor({gps:'hold',getMode:'hold'});await flush();
assert.equal(m.pendingGets.length,1,'Initial status probe is deliberately held');
await m.advance(20_000);
assert.equal(m.calls.length,1,'Only one status probe during the normal timeout');
m.setGetMode('normal');
await m.advance(20_000);
assert.equal(m.calls.length,2,'Stalled status probe retries after 40 seconds');
assert.equal(m.gpsCalls.length,1,'Fresh response restarts GPS verification');
m.pendingGets[0](Response.json({success:false,should_logout:true},{status:401}));
await flush();
assert.equal(m.redirects.length,0,'Superseded status response cannot log out a valid session');
m.cleanup();

// Foreground restoration must start a new GET immediately even when a
// previous hidden-tab status request is unresolved.
m=monitor({gps:'hold',getMode:'hold'});await flush();
assert.equal(m.pendingGets.length,1);
m.setGetMode('normal');
await m.visibility('hidden');
await m.visibility('visible');
assert.equal(m.calls.length,2,'Foreground resumes with a fresh status request');
assert.equal(m.gpsCalls.length,1,'Fresh foreground policy resumes GPS');
m.pendingGets[0](Response.json({success:false,should_logout:true},{status:401}));
await flush();
assert.equal(m.redirects.length,0,'Pre-background GET cannot revoke a foreground session');
m.cleanup();

// A still-pending GPS success that fires while the tab is hidden must not
// submit a location checkpoint; a fresh foreground fix may do so. This avoids
// treating a late hidden-tab callback as the current visible location.
m=monitor({gps:'hold'});await flush();
const hiddenGps=m.gpsCalls[0];
await m.visibility('hidden');
const postedBeforeHide=m.calls.filter(c=>c.options.method==='POST').length;
await hiddenGps.ok({coords:{latitude:23,longitude:90,accuracy:25},timestamp:1_800_000_000_000});
await flush();
assert.equal(m.calls.filter(c=>c.options.method==='POST').length,postedBeforeHide,'Hidden-tab GPS callback cannot submit a stale checkpoint');
assert.equal(m.redirects.length,0,'Hidden-tab GPS callback cannot end the browser session');
await m.visibility('visible');
assert.equal(m.gpsCalls.length,2,'Returning to the foreground requests a fresh GPS sample');
await m.gpsCalls[1].ok({coords:{latitude:23,longitude:90,accuracy:25},timestamp:1_800_000_000_000});
await flush();
assert.equal(m.calls.filter(c=>c.options.method==='POST').length,postedBeforeHide+1,'Foreground location may be verified');
m.cleanup();

// Returning from the background invalidates old pending browser callbacks.
m=monitor({gps:'hold'});await flush();
const backgroundAttempt=m.gpsCalls[0];
await m.visibility('hidden');
await m.visibility('visible');
assert.equal(m.gpsCalls.length,2,'Foreground status check starts a fresh GPS attempt');
const foregroundPosts=m.calls.filter(c=>c.options.method==='POST').length;
await backgroundAttempt.ok({coords:{latitude:23,longitude:90,accuracy:25},timestamp:1_800_000_000_000});
await flush();
assert.equal(m.calls.filter(c=>c.options.method==='POST').length,foregroundPosts,'Pre-background callbacks cannot submit after resume');
await m.gpsCalls[1].ok({coords:{latitude:23,longitude:90,accuracy:25},timestamp:1_800_000_000_000});
await flush();
assert.equal(m.calls.filter(c=>c.options.method==='POST').length,foregroundPosts+1);
m.cleanup();

m=monitor({gps:'success',permission:'denied'});await flush();
assert.equal(m.gpsCalls.length,0,'Known permission denial must not issue repeated GPS prompts');
assert.equal(m.redirects.length,0,'Permission denial alone must not revoke session');
assert.equal(m.warnings.at(-1),true,'Permission denial should show a retryable warning');
m.cleanup();

for(const config of [{gps:'unsupported'},{offline:true},{getStatus:503,getBody:{success:false,retryable:true}},{getStatus:403,getBody:{success:false,error:'Invalid origin'}},{getStatus:401,getBody:{success:false}}]){
 m=monitor(config);await flush();await m.advance(120_000);
 assert.equal(m.redirects.length,0,'Only explicit server revocation may navigate to sign-in');
 assert.ok(m.calls.every(c=>c.url==='/api/session-location'));m.cleanup();
}
for(const config of [{getStatus:401,getBody:{success:false,should_logout:true}},{gps:'success',postStatus:403,postBody:{success:false,should_logout:true}}]){
 m=monitor(config);await flush();assert.deepEqual(m.redirects,['/login?reason=session_expired']);
 assert.ok(m.calls.every(c=>c.url==='/api/session-location'),'Server revocation needs no browser logout mutation');
 await m.advance(120_000);assert.equal(m.redirects.length,1);m.cleanup();
}
m=monitor({gps:'success',postStatus:400,postBody:{success:false,error:'Fresh fix required'}});await flush();await m.advance(90_000);
assert.equal(m.redirects.length,0,'A rejected location sample is not session revocation');m.cleanup();
m=monitor({required:false});await flush();await m.advance(120_000);
assert.equal(m.gpsCalls.length,0,'Admin/disabled/nonmonitored sessions do not request GPS');assert.equal(m.redirects.length,0);m.cleanup();
m=monitor({gps:'success'});await flush();await m.visibility('hidden');const hiddenCalls=m.calls.length;
await m.advance(300_000);assert.equal(m.calls.length,hiddenCalls,'No background GPS polling');
await m.visibility('visible');assert.equal(m.redirects.length,0,'Returning from background probes server before resuming');
assert.ok(m.calls.length>hiddenCalls);m.cleanup();
m=monitor({gps:'hold'});await flush();const callback=m.gpsCalls[0];m.cleanup();const stopped=m.calls.length;
await callback.ok({coords:{latitude:23,longitude:90,accuracy:25},timestamp:Date.now()});await flush();
assert.equal(m.calls.length,stopped,'Unmounted callbacks cannot submit location');
for(const language of ['en','bn']){
 m=monitor({required:false,initialWarning:true,language});assert.equal(m.rendered.props.role,'status');
 assert.match(m.rendered.props.children,language==='bn'?/লোকেশন/:/Location verification/);m.cleanup();
}
console.log('PASS actual location guard: permission prompt/denied/rejected/stalled-preflight/synchronous-throw handling, stalled GPS watchdog, stale foreground callback rejection, bounded retries, offline/background recovery, explicit revocation only, cleanup and bilingual status.');

{

 // Exercise the root heartbeat itself rather than trusting a response type cast.
 const rootSource=fs.readFileSync('app/root.tsx','utf8');
 const heartbeatStart=rootSource.indexOf('  // No inactivity logout;');
 const heartbeatEnd=rootSource.indexOf('  useEffect(()=>{',heartbeatStart);
 assert.ok(heartbeatStart>=0&&heartbeatEnd>heartbeatStart);
 const heartbeatSource=rootSource.slice(heartbeatStart,heartbeatEnd);
 const heartbeatJS=ts.transpileModule(heartbeatSource,{compilerOptions:{target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert.equal(heartbeatJS.diagnostics?.length||0,0);
 for(const [status,body,expected] of [
   [401,{should_logout:true},true],[401,{should_logout:false},false],
   [401,{should_logout:'true'},false],[401,null,false],[401,[],false],
   [401,'invalid',false],[401,{},false],[403,{should_logout:true},false],
   [503,{should_logout:true},false],[200,{should_logout:true},false],
 ]){
   for(const pathname of ['/','/client']){
     let tick,cleanup;
     const redirects=[];
     vm.runInNewContext(heartbeatJS.outputText,{
       useEffect:fn=>{cleanup=fn();},location:{pathname},sessionRole:'admin',
       document:{visibilityState:'visible',addEventListener(){},removeEventListener(){}},
       window:{location:{assign:url=>redirects.push(url)},setInterval:fn=>{tick=fn;return 1;},clearInterval(){}},
       fetch:async()=>({status,json:async()=>body})
     });
     await tick();await flush();
     assert.deepEqual(redirects,expected?[pathname==='/client'?'/client/login':'/login?reason=expired']:[]);
     cleanup();
   }
 }
 console.log('PASS root heartbeat: 20 staff/customer response cases; explicit 401 revocation only.');

}
