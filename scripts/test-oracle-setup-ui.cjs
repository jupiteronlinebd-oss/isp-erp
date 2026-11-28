// Offline lifecycle checks for the actual central Collector setup component.
// No browser, real network, real credential or installer execution is involved.
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert/strict');
const deps=require;
const ts=deps('typescript'),jsx=deps('react/jsx-runtime'),ReactDOMServer=deps('react-dom/server');
const source=fs.readFileSync(path.resolve(__dirname,'../app/components/OracleSetupCard.tsx'),'utf8');
const code=ts.transpileModule(source,{fileName:'OracleSetupCard.tsx',reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
assert.equal((code.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
const sample='a'.repeat(64),origin='https://erp.example.invalid';
const response=(body,status=200)=>({ok:status>=200&&status<300,status,json:async()=>body});
const status=(registered=false,connected=false)=>response({success:true,registered,host:{connected,last_seen_at:connected?'2026-11-24 12:34:56':null,version:connected?'fixture-version':null}});
const deferred=()=>{let resolve;return{promise:new Promise(r=>resolve=r),resolve:v=>resolve(v)}};
const installer=()=>({success:true,installer:{oracle_key:sample,key_from_existing_host_required:false,version:'fixture-version',capabilities:['router-api-test']}});
function harness(replies,{helperError=false,helperWait=null,collection=false,management=false}={}){
 let cursor=0,mounted=true,tree,postUnmountWrites=0;const slots=[],effects=[],intervals=new Map(),timeouts=[],requests=[],files=new Map(),downloads=[],helperCalls=[],revoked=[],generated=[];
 const react={useState(initial){const i=cursor++;if(!slots[i])slots[i]={state:typeof initial==='function'?initial():initial};return[slots[i].state,v=>{if(!mounted)postUnmountWrites++;slots[i].state=typeof v==='function'?v(slots[i].state):v}]},useRef(initial){const i=cursor++;if(!slots[i])slots[i]={ref:{current:initial}};return slots[i].ref},useEffect(fn,deps){const i=cursor++;const old=slots[i];if(!old||deps.some((v,n)=>!Object.is(v,old.deps[n]))){old?.cleanup?.();slots[i]={deps};effects.push(()=>slots[i].cleanup=fn())}}};
 const buildOracleHostInstaller=async input=>{helperCalls.push({origin:input.origin,keyWasValid:input.payload.oracle_key===sample,collectionPolicy:input.allow_router_collection,plainPolicy:input.allow_public_plain_api});if(helperError)throw Error(sample);if(helperWait)await helperWait.promise;const result={filename:'jupiterbd-oracle-host-install.sh',script:'#!/bin/sh\n# synthetic fixture '+input.payload.oracle_key+'\n'};generated.push(result);return result};
 const module={exports:{}};
 const sandbox={module,exports:module.exports,require:id=>id==='react'?react:id==='react/jsx-runtime'?jsx:id==='../lib/use-ui-language'?{useUiLanguage:()=>({t:s=>s})}:id==='../lib/oracle-host-installer'?{default:buildOracleHostInstaller}:(()=>{throw Error(id)})(),AbortController,Blob,Date,Intl,window:{location:{origin},confirm:()=>true,setInterval(fn){const id=intervals.size+1;intervals.set(id,fn);return id},clearInterval:id=>intervals.delete(id),setTimeout:fn=>timeouts.push(fn)},URL:{createObjectURL(file){const url='blob:fixture-'+files.size;files.set(url,file);return url},revokeObjectURL:url=>revoked.push(url)},document:{createElement(tag){assert.equal(tag,'a');return{href:'',download:'',click(){downloads.push({href:this.href,filename:this.download,file:files.get(this.href)})}}}},fetch:async(url,options)=>{requests.push({url,options,body:JSON.parse(options.body)});if(!replies.length)throw Error('Unexpected request');return replies.shift()}};
 vm.runInNewContext(code.outputText,sandbox);const Component=management?module.exports.OracleRouterManagementPanel:collection?module.exports.OracleRouterCollectionPanel:module.exports.default;
 function render(){cursor=0;tree=Component(collection||management?{routerId:3}:undefined);while(effects.length)effects.shift()();return tree}
 function nodes(value,result=[]){if(!value||typeof value!=='object')return result;if(value.props){result.push(value);const children=value.props.children;for(const child of Array.isArray(children)?children:[children])nodes(child,result)}else if(Array.isArray(value))for(const child of value)nodes(child,result);return result}
 const named=name=>nodes(tree).find(n=>n.props.name===name),settle=async()=>{for(let i=0;i<18;i++)await Promise.resolve();if(mounted)render()};
 render();return{render,settle,named,requests,downloads,helperCalls,generated,revoked,slots,tick:()=>{for(const fn of intervals.values())fn()},flushTimeouts:()=>{while(timeouts.length)timeouts.shift()()},unmount:()=>{mounted=false;for(const slot of slots)slot?.cleanup?.()},writes:()=>postUnmountWrites,html:()=>ReactDOMServer.renderToStaticMarkup(tree)};
}
(async()=>{
 const bootstrap=installer(),a=harness([status(),response(bootstrap),status(true)]);await a.settle();
 assert.match(a.html(),/Collector setup not started/);assert.deepEqual(a.requests.map(r=>r.body),[{operation:'oracle_sync_status'}]);assert.equal(a.downloads.length,0);
 a.named('oracle-setup-download').props.onClick();await a.settle();assert.deepEqual(a.requests.map(r=>r.body),[{operation:'oracle_sync_status'},{operation:'oracle_sync_installer'},{operation:'oracle_sync_status'}]);assert.equal(a.helperCalls[0].origin,origin);assert.equal(a.helperCalls[0].keyWasValid,true);assert.equal(a.downloads.length,1);assert.equal(a.downloads[0].filename,'jupiterbd-oracle-host-install.sh');assert.match(await a.downloads[0].file.text(),new RegExp(sample));assert.equal(bootstrap.installer.oracle_key,null);assert.equal(a.generated[0].script,'');assert(!JSON.stringify(a.slots).includes(sample));assert(!a.html().includes(sample));assert.match(a.html(),/Waiting for Network Collector config sync/);a.flushTimeouts();assert.deepEqual(a.revoked,['blob:fixture-0']);
 const waiting=deferred(),payloadB=installer(),b=harness([status(true),waiting.promise]);await b.settle();b.named('oracle-setup-download').props.onClick();b.unmount();waiting.resolve(response(payloadB));await b.settle();assert.equal(b.downloads.length,0);assert.equal(b.writes(),0);assert.equal(payloadB.installer.oracle_key,null);
 const queued=deferred(),payloadC=installer(),c=harness([status(true),queued.promise,status(true,true)]);await c.settle();c.named('oracle-setup-download').props.onClick();await c.settle();c.tick();assert.equal(c.requests.length,2);assert.equal(c.named('oracle-setup-download').props.disabled,true);queued.resolve(response(payloadC));await c.settle();assert.equal(c.downloads.length,1);assert.match(c.html(),/Network Collector config sync connected/);assert.match(c.html(),/Last Network Collector config sync/);
 const stale=deferred(),d=harness([status(),stale.promise,response(installer()),status(true,true)]);await d.settle();d.tick();d.named('oracle-setup-download').props.onClick();await d.settle();stale.resolve(status());await d.settle();assert.match(d.html(),/Network Collector config sync connected/);assert.equal(d.downloads.length,1);
 const bad=installer(),e=harness([status(true),response(bad,403)]);await e.settle();e.named('oracle-setup-download').props.onClick();await e.settle();assert.equal(e.downloads.length,0);assert.equal(bad.installer.oracle_key,null);assert.match(e.html(),/Could not prepare Collector setup/);assert(!e.html().includes(sample));
 const f=harness([status(true),response(installer())],{helperError:true});await f.settle();f.named('oracle-setup-download').props.onClick();await f.settle();assert.equal(f.downloads.length,0);assert(!f.html().includes(sample));assert(!JSON.stringify(f.slots).includes(sample));
 const g=harness([{ok:false,status:403,json:async()=>{throw Error('not JSON')}}]);await g.settle();assert.match(g.html(),/Network Collector status unavailable/);assert.equal(g.requests.length,1);
 const helperWait=deferred(),payloadH=installer(),h=harness([status(true),response(payloadH)],{helperWait});await h.settle();h.named('oracle-setup-download').props.onClick();await h.settle();assert.equal(h.helperCalls.length,1);h.unmount();helperWait.resolve();await h.settle();assert.equal(h.downloads.length,0);assert.equal(h.writes(),0);assert.equal(payloadH.installer.oracle_key,null);assert.equal(h.generated[0].script,'');
 const options=response({success:true,router_id:3,can_authorize:true,test_revision:sample,devices:[{id:7,name:"Fixture router"}]});
 const noGrant=response({success:true,state:"not_configured",measurement_state:"unavailable"});
 const receipt=response({success:true,state:"authorized",device_id:7,bandwidth_interface:"ether1",measurement_state:"fresh",erp_ingest_verified:true,last_measurement:{source:"oracle-router",source_timestamp:"2026-11-26T15:00:00.000Z",metrics:[{key:"rx_bps",value:0},{key:"tx_bps",value:null}]}});
 const panel=harness([noGrant,options,response({success:true}),receipt,options,response({success:true}),noGrant,options],{collection:true});
 assert.equal(panel.requests.length,0);panel.named('oracle-collection-open').props.onClick();await panel.settle();await panel.settle();
 assert.equal(panel.requests.length,2);assert.equal(panel.named('oracle-collection-authorize').props.disabled,true);
 panel.named("oracle-collection-ping").props.onChange({target:{checked:true}});panel.render();
 assert.equal(panel.named("oracle-collection-ping-target").props.value,"");assert.equal(panel.named("oracle-collection-authorize").props.disabled,true);
 panel.named("oracle-collection-ping-target").props.onChange({target:{value:"192.0.2.9"}});panel.render();
 panel.named("oracle-collection-ping").props.onChange({target:{checked:false}});panel.render();
 panel.named('oracle-collection-device').props.onChange({target:{value:"7"}});panel.named('oracle-collection-interface').props.onChange({target:{value:"ether1"}});panel.named('oracle-collection-confirm').props.onChange({target:{checked:true}});panel.render();
 panel.named('oracle-collection-authorize').props.onClick();panel.named('oracle-collection-authorize').props.onClick();await panel.settle();
 assert.deepEqual(panel.requests[2].body,{operation:"oracle_router_collection_authorize",router_id:3,test_revision:sample,device_id:7,bandwidth_interface:"ether1",ping_enabled:false,collection_confirmed:true});
 assert.equal(panel.requests.length,5);assert.match(panel.html(),/Recent verified ERP measurement receipt/);assert.match(panel.html(),/RX \(bps\)<\/dt><dd[^>]*>0<\/dd>/);assert.match(panel.html(),/TX \(bps\)<\/dt><dd[^>]*>—<\/dd>/);
 assert.equal(panel.named('oracle-collection-authorize'),undefined);
 panel.named('oracle-collection-revoke').props.onClick();await panel.settle();assert.equal(panel.requests[5].body.operation,"oracle_router_collection_revoke");assert.match(panel.html(),/Collection not authorized/);
 panel.unmount();
 const late=deferred(),closing=harness([late.promise,options],{collection:true});closing.named('oracle-collection-open').props.onClick();closing.render();closing.unmount();late.resolve(noGrant);await closing.settle();assert.equal(closing.writes(),0);
 const denied=harness([response({},403),options],{collection:true});denied.named('oracle-collection-open').props.onClick();await denied.settle();await denied.settle();assert.match(denied.html(),/Collection status unavailable/);assert.equal(denied.named('oracle-collection-authorize'),undefined);denied.unmount();
 const managementStatus=(state='not_configured',canStage=true)=>response({success:true,router_id:3,state,can_stage:canStage,...(canStage?{test_revision:sample}:{}),credential_verified:false,management_enabled:false,queue_connected:false});
 const m=harness([managementStatus(),response({success:true}),managementStatus('credential_staged'),response({success:true}),managementStatus('stale_or_revoked',false)],{management:true});
 assert.equal(m.requests.length,0);
 m.named('oracle-management-open').props.onClick();await m.settle();await m.settle();
 assert.deepEqual(m.requests[0].body,{operation:"oracle_router_management_status",router_id:3});
 assert.match(m.html(),/Full management: disabled/);
 assert.equal(m.named('oracle-management-stage').props.disabled,true);
 const usernameNode={value:'fixture-management-user'},passwordNode={value:'fixture-management-password'};
 m.named('oracle-management-user').props.ref.current=usernameNode;m.named('oracle-management-password').props.ref.current=passwordNode;
 m.named('oracle-management-confirm').props.onChange({target:{checked:true}});m.render();
 m.named('oracle-management-stage').props.onClick();m.named('oracle-management-stage').props.onClick();await m.settle();
 assert.deepEqual(m.requests[1].body,{operation:"oracle_router_management_stage",router_id:3,test_revision:sample,username:'fixture-management-user',password:'fixture-management-password',management_confirmed:true});
 assert.equal(m.requests.length,3);assert.equal(usernameNode.value,'');assert.equal(passwordNode.value,'');
 assert.match(m.html(),/Encrypted management credentials staged/);assert.match(m.html(),/Full management: disabled/);
 assert(!m.html().includes('fixture-management-password'));assert(!JSON.stringify(m.slots).includes('fixture-management-password'));
 m.named('oracle-management-revoke').props.onClick();await m.settle();
 assert.equal(m.requests[3].body.operation,'oracle_router_management_revoke');assert.match(m.html(),/Management credentials stale or revoked/);assert.equal(m.named('oracle-management-stage'),undefined);m.unmount();
 const failedMgmt=harness([response({},403)],{management:true});failedMgmt.named('oracle-management-open').props.onClick();await failedMgmt.settle();await failedMgmt.settle();assert.match(failedMgmt.html(),/Management status unavailable/);assert.equal(failedMgmt.named('oracle-management-stage'),undefined);failedMgmt.unmount();
 const delayedMgmt=deferred(),lateMgmt=harness([delayedMgmt.promise],{management:true});lateMgmt.named('oracle-management-open').props.onClick();lateMgmt.render();lateMgmt.unmount();delayedMgmt.resolve(managementStatus());await lateMgmt.settle();assert.equal(lateMgmt.writes(),0);
 const local=harness([status(true),response(installer()),status(true,true)]);await local.settle();
 assert.equal(local.named('oracle-router-collection-policy').props.value,'keep');
 local.named('oracle-router-collection-policy').props.onChange({target:{value:'enable'}});local.render();
 local.named('oracle-setup-download').props.onClick();await local.settle();
 assert.equal(local.helperCalls[0].collectionPolicy,true);assert.equal(local.helperCalls[0].plainPolicy,undefined);
 local.unmount();
 for(const h of [a,c,d,e,f,g])h.unmount();
 console.log('Central Network Collector UI passed: explicit global download; key/script cleanup; status/heartbeat distinction; stale request, polling, unmount and permission error guards; no secret in state or rendered UI.');
})().catch(e=>{console.error(e);process.exit(1)});

