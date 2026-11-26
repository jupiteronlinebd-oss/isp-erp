// Run the actual component effects with isolated observer, clock and fetch boundaries.
// No customer, router, browser session or production endpoint is accessed.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const compiled=ts.transpileModule(fs.readFileSync("app/components/customer-connection-control.tsx","utf8"),{
 fileName:"customer-connection-control.tsx",
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true
});
assert.equal(compiled.diagnostics?.length||0,0);

function fixture({intersection=true,hold=false,ignoreAbort=false,holdPost=false,component="CustomerConnectionControl",confirm=true,desired="off",readPayloads={}}={}){
 const instances=[],calls=[],observers=new Set(),timers=new Map(),listeners=new Map(),saved=new Map();
 let current=null,nextTimer=0,holdRequests=hold,confirmation=confirm;
 const confirmations=[];
 const document={visibilityState:"visible",addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn);},removeEventListener(name,fn){listeners.get(name)?.delete(fn);}};
 const window={confirm:message=>{confirmations.push(message);return confirmation;},setInterval(fn,ms){timers.set(++nextTimer,{fn,ms});return nextTimer;},clearInterval(id){timers.delete(id);}};
 const hook=()=>{const owner=current,index=owner.cursor++;return{owner,index,previous:owner.hooks[index]};};
 const react={
  useState(initial){const{owner,index,previous}=hook();const slot=previous||{value:typeof initial==="function"?initial():initial};owner.hooks[index]=slot;return[slot.value,next=>{
   if(!owner.mounted)return;const value=typeof next==="function"?next(slot.value):next;if(!Object.is(value,slot.value)){slot.value=value;owner.dirty=true;}
  }];},
  useRef(initial){const{owner,index,previous}=hook();return owner.hooks[index]=previous||{current:initial};},
  useEffect(effect,deps){const{owner,index,previous}=hook();const changed=!previous||deps.length!==previous.deps.length||deps.some((v,i)=>!Object.is(v,previous.deps[i]));
   const slot=owner.hooks[index]=previous||{};if(changed){slot.deps=deps;owner.effects.push(()=>{slot.cleanup?.();slot.cleanup=effect();});}
  }
 };
 const jsx=(type,props)=>({type,props});
 class Observer{
  constructor(callback){this.callback=callback;observers.add(this);}
  observe(target){this.target=target;}
  disconnect(){observers.delete(this);}
 }
 const payload=id=>readPayloads[id]||({success:true,data:saved.get(id)||{desired_state:desired,sync_state:"pending",version:7},router_mapped:true,pppoe_unique:true});
 const fetch=(url,options={})=>{
  const entry={url,options};calls.push(entry);
  if(options.method==="POST"){
   const body=JSON.parse(options.body),data={desired_state:body.desired_state,sync_state:"pending",version:body.expected_version+1};
   const response=()=>{saved.set(body.customer_id,data);return Response.json({success:true,...data});};
   return holdPost?new Promise(resolve=>{entry.resolve=()=>resolve(response());}):Promise.resolve(response());
  }
  const id=Number(new URL(url,"https://test.invalid").searchParams.get("customer_id"));
  if(!holdRequests)return Promise.resolve(Response.json(payload(id)));
  return new Promise((resolve,reject)=>{
   entry.resolve=(body=payload(id))=>resolve(Response.json(body));
   if(!ignoreAbort)options.signal?.addEventListener("abort",()=>reject(new DOMException("Request cancelled","AbortError")),{once:true});
  });
 };
 const exports={};
 vm.runInNewContext(compiled.outputText,{exports,window,document,fetch,AbortController,DOMException,console,
  ...(intersection?{IntersectionObserver:Observer}:{}),
  require:name=>{
   if(name==="react")return react;
   if(name==="react-dom")return{createPortal:(children,target)=>({type:"portal",props:{children,target}})};
   if(name==="react/jsx-runtime")return{jsx,jsxs:jsx};
   if(name==="../lib/use-ui-language")return{useUiLanguage:()=>({t:x=>x})};
   throw Error("Unexpected import "+name);
  }
 });
 function render(owner){
  current=owner;owner.cursor=0;owner.effects=[];owner.dirty=false;
  owner.tree=exports[owner.component](owner.props);
  if(owner.tree?.props?.ref)owner.tree.props.ref.current=owner.node;
  for(const effect of owner.effects)effect();current=null;
 }
 const api={calls,timers,listeners,observers,instances,confirmations,
  confirm(value){confirmation=value;},
  mount(props={},name=component){const owner={component:name,props:{customerId:instances.length+1,lazy:true,allowed:true,observedStatus:"online",...props},hooks:[],mounted:true,dirty:true,node:{}};instances.push(owner);render(owner);return owner;},
  update(owner,props){owner.props={...owner.props,...props};render(owner);},
  show(owner,value=true){for(const observer of observers)if(observer.target===owner.node)observer.callback([{isIntersecting:value,target:owner.node}]);},
  hideTab(){document.visibilityState="hidden";for(const fn of [...listeners.get("visibilitychange")||[]])fn();},
  showTab(){document.visibilityState="visible";for(const fn of [...listeners.get("visibilitychange")||[]])fn();},
  tick(){for(const {fn}of [...timers.values()])fn();},
  hold(value){holdRequests=value;},
  unmount(owner){owner.mounted=false;for(const hook of owner.hooks)hook.cleanup?.();if(owner.tree?.props?.ref)owner.tree.props.ref.current=null;},
  dispose(){for(const owner of instances)if(owner.mounted)api.unmount(owner);},
  async flush(){for(let step=0;step<30;step++){await Promise.resolve();for(const owner of instances)if(owner.mounted&&owner.dirty)render(owner);}await new Promise(resolve=>setImmediate(resolve));for(const owner of instances)if(owner.mounted&&owner.dirty)render(owner);}
 };
 return api;
}
function find(node,predicate){
 if(!node||typeof node!=="object")return null;
 if(predicate(node))return node;
 for(const child of [node.props?.children].flat(Infinity)){const found=find(child,predicate);if(found)return found;}
 return null;
}
const control=owner=>find(owner.tree,node=>node.props?.role==="switch");
const segment=(owner,label)=>find(control(owner),node=>node.type==="span"&&node.props?.children===label);

// A large list must not start a request or polling timer for each off-screen row.
let f=fixture();
const rows=Array.from({length:100},()=>f.mount());await f.flush();
assert.equal(f.calls.length,0,"100 off-screen lazy rows perform no reads");
assert.equal(f.timers.size,0);
assert.equal(control(rows[0]).props.disabled,true,"No mutation before saved desired state is hydrated");
for(const row of rows.slice(0,8))f.show(row);await f.flush();
assert.equal(f.calls.length,8,"Only eight visible rows hydrate");
assert.equal(f.timers.size,8,"Only visible pending rows poll");
assert.equal(control(rows[0]).props["aria-checked"],false,"Saved OFF is preserved despite observed online telemetry");
assert.equal(control(rows[0]).props["data-connection-state"],"pending");
assert.equal(segment(rows[0],"OFF").props.style.background,"#64748b","Unacknowledged desired OFF stays gray");
assert.equal(control(rows[0]).props.disabled,false);
f.tick();await f.flush();assert.equal(f.calls.length,16,"One read per visible pending row per interval");
f.hideTab();const hidden=f.calls.length;f.tick();await f.flush();assert.equal(f.calls.length,hidden,"No polling while the page is hidden");
f.showTab();await f.flush();assert.equal(f.calls.length,hidden+8,"Visible rows refresh once on foreground resume");
for(const row of rows.slice(0,3))f.show(row,false);await f.flush();assert.equal(f.timers.size,5);
const fewer=f.calls.length;f.tick();await f.flush();assert.equal(f.calls.length,fewer+5);
assert.ok(f.calls.every(call=>call.options.method!=="POST"),"Mount/scroll/poll never issue an Internet command");
f.dispose();const stopped=f.calls.length;f.tick();await f.flush();assert.equal(f.calls.length,stopped);
assert.equal(f.timers.size,0);assert.equal(f.observers.size,0);assert.equal(f.listeners.get("visibilitychange").size,0);

// Slow responses cannot stack up even over multiple intervals or visibility events.
f=fixture();let row=f.mount();f.show(row);await f.flush();f.hold(true);
f.tick();await f.flush();const slow=f.calls.at(-1);const started=f.calls.length;
for(let i=0;i<5;i++)f.tick();f.showTab();await f.flush();
assert.equal(f.calls.length,started,"Poll/foreground hydration share one in-flight GET");
f.show(row,false);await f.flush();assert.equal(slow.options.signal.aborted,true,"Leaving viewport aborts a read");
assert.equal(f.timers.size,0);
f.show(row);await f.flush();const resumed=f.calls.at(-1);assert.notEqual(resumed,slow);
f.hideTab();await f.flush();assert.equal(resumed.options.signal.aborted,true,"Backgrounding aborts an in-flight read");
f.showTab();await f.flush();const beforeUnmount=f.calls.at(-1);f.unmount(row);await f.flush();
assert.equal(beforeUnmount.options.signal.aborted,true,"Navigation/unmount aborts reads");f.dispose();

// Even an underlying transport that resolves after cancellation cannot mutate a new row.
f=fixture({hold:true,ignoreAbort:true});row=f.mount({lazy:false,customerId:11});await f.flush();const old=f.calls.at(-1);
f.update(row,{customerId:12});await f.flush();const next=f.calls.at(-1);
assert.equal(old.options.signal.aborted,true);
old.resolve({success:true,data:{desired_state:"on",sync_state:"synced",version:99},router_mapped:true,pppoe_unique:true});await f.flush();
assert.equal(control(row).props.disabled,true,"A prior customer's response must not enable the new row");
next.resolve();await f.flush();assert.equal(control(row).props.disabled,false);assert.equal(control(row).props["aria-checked"],false);
f.dispose();

// Existing detail controls stay eager; browsers without IntersectionObserver retain functionality.
for(const options of [{intersection:true},{intersection:false}]){
 f=fixture(options);row=f.mount({lazy:options.intersection?false:true});await f.flush();assert.equal(f.calls.length,1);f.dispose();
}
f=fixture();row=f.mount({allowed:false});f.show(row);await f.flush();f.tick();await f.flush();
assert.equal(f.calls.length,0);assert.equal(control(row).props.disabled,true);f.dispose();
f=fixture();row=f.mount({customerId:31});const oldObserver=[...f.observers][0];f.update(row,{customerId:32});await f.flush();
oldObserver.callback([{isIntersecting:true,target:row.node}]);await f.flush();
assert.equal(f.calls.length,0,"Queued observer callback from a departed row cannot activate a new row");f.dispose();

// One deliberate click sends one versioned POST without a native confirmation.
f=fixture({ignoreAbort:true,confirm:false});row=f.mount({customerName:"Test Client",customerCode:"JBD-001"});f.show(row);await f.flush();f.hold(true);f.tick();await f.flush();const earlier=f.calls.at(-1);
assert.match(control(row).props["aria-label"],/^Test Client · JBD-001 · PPPoE desired state:/);
control(row).props.onClick();await f.flush();
const posts=f.calls.filter(call=>call.options.method==="POST");assert.equal(posts.length,1);
assert.equal(f.confirmations.length,0,"Per-client ON/OFF never opens a native confirmation");
assert.deepEqual(JSON.parse(posts[0].options.body),{customer_id:1,desired_state:"on",expected_version:7});
assert.equal(earlier.options.signal.aborted,true,"A stale read cannot overwrite the command result");
assert.equal(control(row).props["aria-checked"],true);
assert.equal(control(row).props["data-connection-state"],"pending");
assert.equal(segment(row,"ON").props.style.background,"#64748b","Queue acceptance does not turn ON green");
earlier.resolve({success:true,data:{desired_state:"off",sync_state:"pending",version:7},router_mapped:true,pppoe_unique:true});await f.flush();
assert.equal(control(row).props["aria-checked"],true,"Late pre-command GET stays ignored even if transport ignores abort");
f.tick();await f.flush();assert.equal(f.calls.filter(call=>call.options.method==="POST").length,1,"Polling never retries commands");f.dispose();

// Confirmed colors require the server ACK and no reported disconnection/error.
for(const desired of ["on","off"]){
 f=fixture({readPayloads:{1:{success:true,data:{desired_state:desired,sync_state:"synced",version:7},router_mapped:true,pppoe_unique:true,
  agent:{router_name:"Fixture router",agent_online:1,connection_mode:"router_agent"}}}});
 row=f.mount({lazy:false,compact:true,observedStatus:desired==="on"?"offline":"online"});await f.flush();
 assert.equal(control(row).props["data-connection-state"],desired);
 assert.equal(segment(row,desired.toUpperCase()).props.style.background,desired==="on"?"#15803d":"#dc2626","Only acknowledged desired state uses green/red");
 assert.deepEqual([...f.timers.values()].map(timer=>timer.ms),[30000],"Synced visible rows refresh connectivity at a slower read-only cadence");
 f.hold(true);f.tick();await f.flush();f.calls.at(-1).resolve({success:true,data:{desired_state:desired,sync_state:"synced",version:7},router_mapped:true,pppoe_unique:true,
  agent:{router_name:"Fixture router",agent_online:0,connection_mode:"router_agent"}});await f.flush();
 assert.equal(control(row).props["data-connection-state"],"disconnected");
 assert.equal(segment(row,desired.toUpperCase()).props.style.background,"#64748b","A disconnected router cannot remain green/red from an old ACK");
 assert.equal(control(row).props.disabled,false,"Disconnected routers still accept a guarded queued request");
 control(row).props.onClick();await f.flush();
 assert.equal(f.calls.filter(call=>call.options.method==="POST").length,1);
 assert.equal(f.confirmations.length,0);
 assert.equal(control(row).props["data-connection-state"],"pending");
 assert.equal(segment(row,desired==="on"?"OFF":"ON").props.style.background,"#64748b");
 f.dispose();
}
f=fixture({readPayloads:{1:{success:true,data:{desired_state:"on",sync_state:"synced",version:7},router_mapped:true,pppoe_unique:true}}});
row=f.mount({lazy:false});await f.flush();f.hold(true);f.tick();await f.flush();
f.calls.at(-1).resolve({success:false,error:"Connection status unavailable"});await f.flush();
assert.equal(control(row).props["data-connection-state"],"disconnected");
assert.equal(segment(row,"ON").props.style.background,"#64748b","Lost ERP status read clears confirmed color without changing saved desired state");
assert.equal(control(row).props["aria-checked"],true);
assert.equal(f.calls.filter(call=>call.options.method==="POST").length,0,"Read failure never resubmits a router command");f.dispose();

// Old row callbacks and invalid/denied identities cannot submit after a rerender.
for(const replacement of [{customerId:2},{allowed:false}]){
 f=fixture();row=f.mount({lazy:false});await f.flush();const oldClick=control(row).props.onClick;
 f.update(row,replacement);await f.flush();oldClick();await f.flush();
 assert.equal(f.calls.filter(call=>call.options.method==="POST").length,0,"A stale identity/permission callback cannot submit");f.dispose();
}
for(const payload of [
 {success:true,data:{desired_state:"on",sync_state:"synced",version:7},router_mapped:false,pppoe_unique:true},
 {success:true,data:{desired_state:"on",sync_state:"synced",version:7},router_mapped:true,pppoe_unique:false}
]){
 f=fixture({readPayloads:{1:payload}});row=f.mount({lazy:false});await f.flush();control(row).props.onClick();await f.flush();
 assert.equal(f.calls.filter(call=>call.options.method==="POST").length,0,"Unmapped/nonunique identity remains blocked even when handler is invoked directly");f.dispose();
}
f=fixture();row=f.mount({lazy:false,customerId:0});await f.flush();assert.equal(control(row).props.disabled,true);control(row).props.onClick();await f.flush();
assert.equal(f.calls.filter(call=>call.options.method==="POST").length,0);f.dispose();

// A foreground event or fast second click cannot interleave with an unfinished command.
f=fixture({holdPost:true});row=f.mount({lazy:false});await f.flush();
const click=control(row).props.onClick;click();click();await f.flush();
const command=f.calls.find(call=>call.options.method==="POST");
assert.equal(f.calls.filter(call=>call.options.method==="POST").length,1,"Synchronous command guard blocks a double click");
const duringPost=f.calls.length;f.hideTab();f.showTab();f.tick();await f.flush();
assert.equal(f.calls.length,duringPost,"Visibility resume/poll must not read stale state during a pending POST");
assert.equal(control(row).props["data-connection-state"],"pending");
assert.equal(segment(row,"ON").props.style.background,"#64748b","An in-flight POST remains gray");
assert.equal(command.options.signal,undefined,"Mutation request is never aborted or blindly retried");
command.resolve();await f.flush();assert.equal(control(row).props["aria-checked"],true);
assert.equal(control(row).props.disabled,false,"Queue acceptance releases the submit lock while waiting for router sync");
f.tick();await f.flush();assert.equal(f.calls.filter(call=>call.options.method==="POST").length,1);f.dispose();

// A completed command for a departed row must not change another customer's control.
f=fixture({holdPost:true});row=f.mount({lazy:false,customerId:21});await f.flush();control(row).props.onClick();await f.flush();
const previousCommand=f.calls.find(call=>call.options.method==="POST");f.update(row,{customerId:22});await f.flush();
assert.equal(control(row).props["aria-checked"],false);previousCommand.resolve();await f.flush();
assert.equal(control(row).props["aria-checked"],false,"Old POST response cannot write into the new customer");
assert.equal(control(row).props.disabled,false);f.dispose();

f=fixture();f.hideTab();row=f.mount({lazy:false});await f.flush();assert.equal(f.calls.length,0,"Do not hydrate an eager control in a hidden tab");
f.showTab();await f.flush();assert.equal(f.calls.length,1);f.dispose();
// A successful queue save never produces a false router-completed toast.
f=fixture();row=f.mount({lazy:false,compact:true});await f.flush();
assert.equal(find(row.tree,node=>node.props?.className==="connection-sync-toast"),null,'Existing state does not announce an action');
control(row).props.onClick();await f.flush();
assert.equal(find(row.tree,node=>node.props?.className==="connection-sync-toast"),null,'Pending command is not a completed MikroTik sync');
f.hold(true);f.tick();await f.flush();
f.calls.at(-1).resolve({success:true,data:{desired_state:"on",sync_state:"synced",version:8},router_mapped:true,pppoe_unique:true});await f.flush();
assert.ok(find(row.tree,node=>node.props?.className==="connection-sync-toast"),'The exact submitted version announces successful sync after its server ACK');
control(row).props.onClick();await f.flush();assert.equal(find(row.tree,node=>node.props?.className==="connection-sync-toast"),null);
f.tick();await f.flush();f.calls.at(-1).resolve({success:true,data:{desired_state:"off",sync_state:"synced",version:10},router_mapped:true,pppoe_unique:true});await f.flush();
assert.equal(find(row.tree,node=>node.props?.className==="connection-sync-toast"),null,'A later request from another actor cannot complete this toast');f.dispose();
f=fixture({hold:true});row=f.mount({lazy:false,compact:true});await f.flush();
f.calls[0].resolve({success:true,data:{desired_state:"on",sync_state:"synced",version:99},router_mapped:true,pppoe_unique:true});await f.flush();
assert.equal(find(row.tree,node=>node.props?.className==="connection-sync-toast"),null,'Loading an already synced record is not a new completion');f.dispose();

// Native closed disclosures keep routine rows compact without concealing queue
// failures, actual connectivity, missing mappings or an unknown desired state.
function visibleText(node){
 if(node===null||node===undefined||typeof node==="boolean")return "";
 if(typeof node!=="object")return String(node);
 const children=[node.props?.children].flat(Infinity);
 const shown=node.type==="details"&&!node.props?.open?children.filter(child=>child?.type==="summary"):children;
 return shown.map(visibleText).join(" ");
}
f=fixture({hold:true});row=f.mount({lazy:false,compact:true,observedStatus:"offline"});await f.flush();
assert.match(visibleText(row.tree),/PPPoE desired state.*Unknown/,'Unhydrated desired state is visibly unknown');
f.calls[0].resolve({success:true,data:{desired_state:"on",sync_state:"pending",version:8},router_mapped:true,pppoe_unique:true,
 agent:{router_name:"Fixture router",agent_online:1,agent_version:"1.21",command_status:"pending"}});await f.flush();
const actualStatus=find(row.tree,node=>node.props?.className==="connection-actual-status");
assert.ok(actualStatus,'Compact control retains a separate observed connectivity status');
assert.equal(actualStatus.props.role,"status");
assert.equal(actualStatus.props["aria-label"],"Actual connection: Offline",'Accessible status identifies observed Offline');
assert.equal(actualStatus.props.title,"Actual connection: Offline");
assert.match(visibleText(actualStatus),/Offline/,'Observed Offline remains visible in the compact row');
assert.equal(control(row).props["aria-checked"],true,'Desired ON stays selected independently of observed Offline');
assert.match(control(row).props["aria-label"],/PPPoE desired state: ON; Actual connection: Offline;/,'Switch announces desired and observed state separately');
assert.equal(segment(row,"ON").props.style.background,"#64748b",'Desired ON remains gray while the observed connection is Offline and sync is pending');
assert.match(visibleText(row.tree),/Pending Sync/,'Collapsed compact control exposes the pending queue');
assert.doesNotMatch(visibleText(row.tree),/Fixture router|Router command queued|Retry Sync/,'Diagnostics do not expand a closed list row');
const details=find(row.tree,node=>node.type==="details");assert.ok(details);
assert.match(visibleText({...details,props:{...details.props,open:true}}),/Fixture router.*Router command queued.*Retry Sync/,'Opening details exposes router context and retry');
f.dispose();

for(const state of ['failed','mapping','permission']){
 f=fixture({hold:true});row=f.mount({lazy:false,compact:true,allowed:state!=="permission",observedStatus:null});await f.flush();
 if(state!=="permission")f.calls[0].resolve({success:true,data:{desired_state:"off",sync_state:state==='failed'?'failed':'pending',version:8},router_mapped:state!=='mapping',pppoe_unique:true});
 await f.flush();const text=visibleText(row.tree);
 const actual=find(row.tree,node=>node.props?.className==="connection-actual-status");
 assert.equal(actual?.props["aria-label"],"Actual connection: Unknown",'Missing telemetry is explicitly unknown in the accessible status');
 assert.match(visibleText(actual),/Unknown/,'Compact status does not replace unknown telemetry with desired OFF');
 assert.ok(text.includes(state==='failed'?'Sync failed':state==='mapping'?'Mapping required':'No permission'),'Collapsed control preserves failure/block reason');
 if(state!=='failed')assert.equal(control(row).props.disabled,true);
 if(state==='failed')assert.equal(segment(row,"OFF").props.style.background,"#64748b","Failed sync is not confirmed OFF");
 f.dispose();
}
// Batch OFF uses the same current/versioned API with one explicit confirmation.
const bulkButton=owner=>find(owner.tree,node=>node.props?.['data-menu-key']==='billing-bulk-internet-off');
const stopButton=owner=>find(owner.tree,node=>node.type==='button'&&node.props?.children==='Stop remaining');
const state=(desired_state='on',sync_state='synced',version=7,extra={})=>({success:true,data:{desired_state,sync_state,version},router_mapped:true,pppoe_unique:true,...extra});
f=fixture({component:'CustomerConnectionBulkControl',desired:'on',confirm:false});row=f.mount({ids:[1,2],allowed:true});await f.flush();
assert.equal(f.calls.length,0,'Selecting rows never reads or mutates connection state');bulkButton(row).props.onClick();await f.flush();
assert.equal(f.confirmations.length,1);assert.equal(f.calls.length,0,'Declined confirmation sends neither GET nor POST');f.dispose();

f=fixture({component:'CustomerConnectionBulkControl',desired:'on'});row=f.mount({ids:[1,1,2,0,-1,NaN],allowed:true});bulkButton(row).props.onClick();await f.flush();
assert.equal(f.calls.filter(call=>!call.options.method).length,2,'Duplicate/invalid IDs are removed');
assert.deepEqual(f.calls.filter(call=>call.options.method==='POST').map(call=>JSON.parse(call.options.body)),[
 {customer_id:1,desired_state:'off',expected_version:7},{customer_id:2,desired_state:'off',expected_version:7}
]);assert.match(visibleText(row.tree),/Pending.*2/);assert.doesNotMatch(visibleText(row.tree),/router verified|Sync Completed/,'Queue acknowledgement is not completion');f.dispose();

f=fixture({component:'CustomerConnectionBulkControl',desired:'on'});row=f.mount({ids:Array.from({length:101},(_,i)=>i+1),allowed:true});
assert.equal(bulkButton(row).props.disabled,true);bulkButton(row).props.onClick();await f.flush();assert.equal(f.calls.length,0);assert.equal(f.confirmations.length,0);f.dispose();
f=fixture({component:'CustomerConnectionBulkControl',desired:'on'});row=f.mount({ids:Array.from({length:100},(_,i)=>i+1),allowed:true});bulkButton(row).props.onClick();
for(let spin=0;spin<50&&f.calls.filter(call=>call.options.method==='POST').length<100;spin++)await f.flush();
assert.equal(f.calls.filter(call=>call.options.method==='POST').length,100,'A valid 100-client batch stays bounded and completes sequentially');
assert.equal(f.calls.length,200);assert.equal(f.confirmations.length,1);f.dispose();

f=fixture({component:'CustomerConnectionBulkControl',readPayloads:{
 1:state('on','synced',10,{router_mapped:false}),2:state('on','synced',12,{pppoe_unique:false}),
 3:state('off','pending',14),4:state('off','synced',16),5:state('off','failed',18),6:state('on','synced',39),
 7:{success:false,error:'Scoped record unavailable'}
}});row=f.mount({ids:[1,2,3,4,5,6,7],allowed:true});bulkButton(row).props.onClick();
for(let spin=0;spin<10;spin++)await f.flush();
assert.deepEqual(f.calls.filter(call=>call.options.method==='POST').map(call=>JSON.parse(call.options.body)),[{customer_id:6,desired_state:'off',expected_version:39}],'Unmapped/nonunique clients and already OFF requests are never requeued');
const results=find(row.tree,node=>node.props?.className==='bulk-connection-result');const allResults=visibleText({...results,props:{...results.props,open:true}});
assert.match(allResults,/Already OFF.*router verified/);assert.match(allResults,/OFF already pending/);assert.match(allResults,/OFF request failed/);assert.match(allResults,/Scoped record unavailable/);f.dispose();

f=fixture({component:'CustomerConnectionBulkControl',hold:true,desired:'on'});row=f.mount({ids:[1,2],allowed:true});const disable=bulkButton(row).props.onClick;disable();disable();await f.flush();
assert.equal(f.confirmations.length,1);assert.equal(f.calls.length,1,'Double-click cannot start a second batch');
stopButton(row).props.onClick();f.calls[0].resolve();await f.flush();assert.equal(f.calls.length,1,'Stopping a pending read prevents the first POST and remaining clients');f.dispose();

for(const end of ['stop','unmount']){
 f=fixture({component:'CustomerConnectionBulkControl',holdPost:true,desired:'on'});let updated=0;row=f.mount({ids:[1,2],allowed:true,onUpdated:()=>updated++});bulkButton(row).props.onClick();await f.flush();
 assert.equal(f.calls.length,2);const submitted=f.calls.at(-1);assert.equal(submitted.options.method,'POST');
 if(end==='stop')stopButton(row).props.onClick();else f.unmount(row);
 assert.equal(submitted.options.signal,undefined,'An in-flight command must not be aborted and blindly retried');
 submitted.resolve();await f.flush();assert.equal(f.calls.length,2,end+' prevents all remaining customers');assert.equal(updated,end==='stop'?1:0);f.dispose();
}
f=fixture({component:'CustomerConnectionBulkControl',hold:true,desired:'on'});row=f.mount({ids:[1,2],allowed:true});bulkButton(row).props.onClick();await f.flush();f.unmount(row);f.calls[0].resolve();await f.flush();assert.equal(f.calls.length,1,'Unmount during GET prevents command submission');f.dispose();
f=fixture({component:'CustomerConnectionBulkControl',hold:true,desired:'on'});row=f.mount({ids:[1,2],allowed:true});bulkButton(row).props.onClick();await f.flush();
f.update(row,{allowed:false});assert.equal(row.tree,null);f.calls[0].resolve();await f.flush();
assert.equal(f.calls.length,1,'Revoked UI permission during GET prevents the first POST and all remaining customers');f.dispose();
f=fixture({component:'CustomerConnectionBulkControl'});row=f.mount({ids:[1],allowed:false});await f.flush();assert.equal(row.tree,null);assert.equal(f.calls.length,0);f.dispose();
console.log('PASS batch OFF: explicit confirmation, 100 unique-ID bound, sequential current-version POST, skip unsafe/already OFF, no false sync success, duplicate click guard, stop/unmount/revoked-permission boundary.');

console.log("PASS actual customer connection effects: 100 lazy rows / 8 visible reads; viewport and hidden-tab pause; single-flight GET; stale identity/permission protection; direct per-client click without confirmation; one versioned POST; gray pending/disconnected/failed states; confirmed-only green/red; read-only connectivity refresh; truthful sync notices.");
