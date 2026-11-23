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

function fixture({intersection=true,hold=false,ignoreAbort=false,holdPost=false}={}){
 const instances=[],calls=[],observers=new Set(),timers=new Map(),listeners=new Map(),saved=new Map();
 let current=null,nextTimer=0,holdRequests=hold;
 const document={visibilityState:"visible",addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn);},removeEventListener(name,fn){listeners.get(name)?.delete(fn);}};
 const window={confirm:()=>true,setInterval(fn,ms){timers.set(++nextTimer,{fn,ms});return nextTimer;},clearInterval(id){timers.delete(id);}};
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
 const payload=id=>({success:true,data:saved.get(id)||{desired_state:"off",sync_state:"pending",version:7},router_mapped:true,pppoe_unique:true});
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
   if(name==="react/jsx-runtime")return{jsx,jsxs:jsx};
   if(name==="../lib/use-ui-language")return{useUiLanguage:()=>({t:x=>x})};
   throw Error("Unexpected import "+name);
  }
 });
 function render(owner){
  current=owner;owner.cursor=0;owner.effects=[];owner.dirty=false;
  owner.tree=exports.CustomerConnectionControl(owner.props);
  if(owner.tree.props.ref)owner.tree.props.ref.current=owner.node;
  for(const effect of owner.effects)effect();current=null;
 }
 const api={calls,timers,listeners,observers,instances,
  mount(props={}){const owner={props:{customerId:instances.length+1,lazy:true,allowed:true,observedStatus:"online",...props},hooks:[],mounted:true,dirty:true,node:{}};instances.push(owner);render(owner);return owner;},
  update(owner,props){owner.props={...owner.props,...props};render(owner);},
  show(owner,value=true){for(const observer of observers)if(observer.target===owner.node)observer.callback([{isIntersecting:value,target:owner.node}]);},
  hideTab(){document.visibilityState="hidden";for(const fn of [...listeners.get("visibilitychange")||[]])fn();},
  showTab(){document.visibilityState="visible";for(const fn of [...listeners.get("visibilitychange")||[]])fn();},
  tick(){for(const {fn}of [...timers.values()])fn();},
  hold(value){holdRequests=value;},
  unmount(owner){owner.mounted=false;for(const hook of owner.hooks)hook.cleanup?.();if(owner.tree.props.ref)owner.tree.props.ref.current=null;},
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

// Keep command confirmation/version behavior. Only a deliberate click sends one POST.
f=fixture({ignoreAbort:true});row=f.mount();f.show(row);await f.flush();f.hold(true);f.tick();await f.flush();const earlier=f.calls.at(-1);
control(row).props.onClick();await f.flush();
const posts=f.calls.filter(call=>call.options.method==="POST");assert.equal(posts.length,1);
assert.deepEqual(JSON.parse(posts[0].options.body),{customer_id:1,desired_state:"on",expected_version:7});
assert.equal(earlier.options.signal.aborted,true,"A stale read cannot overwrite the command result");
assert.equal(control(row).props["aria-checked"],true);
earlier.resolve({success:true,data:{desired_state:"off",sync_state:"pending",version:7},router_mapped:true,pppoe_unique:true});await f.flush();
assert.equal(control(row).props["aria-checked"],true,"Late pre-command GET stays ignored even if transport ignores abort");
f.tick();await f.flush();assert.equal(f.calls.filter(call=>call.options.method==="POST").length,1,"Polling never retries commands");f.dispose();

// A foreground event or fast second click cannot interleave with an unfinished command.
f=fixture({holdPost:true});row=f.mount({lazy:false});await f.flush();
const click=control(row).props.onClick;click();click();await f.flush();
const command=f.calls.find(call=>call.options.method==="POST");
assert.equal(f.calls.filter(call=>call.options.method==="POST").length,1,"Synchronous command guard blocks a double click");
const duringPost=f.calls.length;f.hideTab();f.showTab();f.tick();await f.flush();
assert.equal(f.calls.length,duringPost,"Visibility resume/poll must not read stale state during a pending POST");
assert.equal(command.options.signal,undefined,"Mutation request is never aborted or blindly retried");
command.resolve();await f.flush();assert.equal(control(row).props["aria-checked"],true);
f.tick();await f.flush();assert.equal(f.calls.filter(call=>call.options.method==="POST").length,1);f.dispose();

// A completed command for a departed row must not change another customer's control.
f=fixture({holdPost:true});row=f.mount({lazy:false,customerId:21});await f.flush();control(row).props.onClick();await f.flush();
const previousCommand=f.calls.find(call=>call.options.method==="POST");f.update(row,{customerId:22});await f.flush();
assert.equal(control(row).props["aria-checked"],false);previousCommand.resolve();await f.flush();
assert.equal(control(row).props["aria-checked"],false,"Old POST response cannot write into the new customer");
assert.equal(control(row).props.disabled,false);f.dispose();

f=fixture();f.hideTab();row=f.mount({lazy:false});await f.flush();assert.equal(f.calls.length,0,"Do not hydrate an eager control in a hidden tab");
f.showTab();await f.flush();assert.equal(f.calls.length,1);f.dispose();
console.log("PASS actual customer connection effects: 100 lazy rows / 8 visible reads; viewport and hidden-tab pause; single-flight GET; abort/stale identity protection; eager fallback; no GET during POST; no double command; explicit versioned POST preserved.");
