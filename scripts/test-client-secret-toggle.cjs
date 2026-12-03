// Execute the actual reveal component's handlers/effects. Only React hook state,
// fetcher and browser time/visibility are fixtures; no credential leaves memory.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),ts=require("typescript"),jsx=require("react/jsx-runtime");
const file=path.resolve(__dirname,"../app/components/ClientSecretToggle.tsx");
const compiled=ts.transpileModule(fs.readFileSync(file,"utf8"),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
function nodes(node,out=[]){if(Array.isArray(node)){for(const child of node)nodes(child,out);}else if(node?.props){out.push(node);nodes(node.props.children,out);}return out;}
function harness(initialProps={customerId:17,allowed:true}){
 let cursor=0,dirty=false,props=initialProps,tree,timerId=0;const slots=[],effects=[],requests=[],timers=new Map(),listeners=new Map();
 const fetcher={state:"idle",data:undefined,reset(){this.data=undefined;this.state="idle";},submit(body,options){requests.push({body,options});this.state="submitting";}};
 const document={visibilityState:"visible",addEventListener(name,callback){listeners.set(name,callback);},removeEventListener(name,callback){if(listeners.get(name)===callback)listeners.delete(name);}};
 const react={useState(initial){const at=cursor++;if(!slots[at])slots[at]={value:typeof initial==="function"?initial():initial};return [slots[at].value,value=>{const next=typeof value==="function"?value(slots[at].value):value;if(!Object.is(next,slots[at].value)){slots[at].value=next;dirty=true;}}];},
 useRef(initial){const at=cursor++;if(!slots[at])slots[at]={value:{current:initial}};return slots[at].value;},
 useEffect(callback,deps){const at=cursor++,previous=slots[at];if(!previous||deps.some((value,index)=>!Object.is(value,previous.deps[index]))){previous?.cleanup?.();slots[at]={deps};effects.push(()=>{slots[at].cleanup=callback();});}}};
 const module={exports:{}};vm.runInNewContext(compiled,{module,exports:module.exports,require(id){if(id==="react")return react;if(id==="react/jsx-runtime")return jsx;if(id==="react-router")return {useFetcher:()=>fetcher};if(id.endsWith("use-ui-language"))return {useUiLanguage:()=>({t:text=>text})};throw Error("Unexpected secret component dependency "+id);},document,window:{setTimeout(callback,delay){timers.set(++timerId,{callback,delay});return timerId;},clearTimeout(id){timers.delete(id);}}},{filename:file});
 function render(){for(let loop=0;loop<10;loop++){cursor=0;dirty=false;tree=module.exports.ClientSecretToggle(props);while(effects.length)effects.shift()();if(!dirty)return tree;}throw Error("Secret fixture did not settle");}
 render();return {get tree(){return tree;},requests,fetcher,timers,listeners,document,render,
 button:()=>nodes(tree).find(node=>node.type==="button"),code:()=>nodes(tree).find(node=>node.type==="code"),
 response(data){fetcher.state="idle";fetcher.data=data;render();},props(next){props=next;render();},
 blur(){tree.props.onBlur({currentTarget:{contains:()=>false},relatedTarget:null});render();},
 unmount(){for(const slot of slots)slot?.cleanup?.();},
 };
}
const hidden=harness({customerId:17,allowed:false});assert.equal(hidden.tree,null);assert.equal(hidden.requests.length,0);
const fixture=harness();assert.equal(fixture.requests.length,0,"Mount/scroll never fetches a secret");assert.equal(fixture.code(),undefined);
fixture.button().props.onClick();fixture.button().props.onClick();assert.equal(fixture.requests.length,1,"Immediate duplicate click submits once");fixture.render();
assert.deepEqual(JSON.parse(JSON.stringify(fixture.requests[0])),{body:{intent:"reveal-secret"},options:{method:"post",action:"/customers/17/edit"}},"Reuses existing audited admin edit action");
assert.notEqual(fixture.button().props.disabled,true,"Pending reveal stays focusable so native disabled-button blur cannot conceal it");
assert.equal(fixture.button().props["aria-disabled"],true);assert.equal(fixture.button().props["aria-busy"],true);
fixture.button().props.onClick();fixture.render();assert.equal(fixture.requests.length,1,"Pending activation neither submits twice nor conceals the in-flight reveal");
assert.equal(fixture.button().props["aria-pressed"],true);assert.equal([...fixture.timers.values()][0].delay,30000);
const secret={revealedSecret:"disposable-fixture-only"};fixture.response(secret);assert.equal(fixture.code().props.children,secret.revealedSecret);
fixture.blur();assert.equal(fixture.code(),undefined);assert.equal(secret.revealedSecret,undefined);assert.equal(fixture.fetcher.data,undefined);assert.equal(fixture.timers.size,0);
const late={revealedSecret:"late-disposable-fixture-only"};fixture.response(late);assert.equal(fixture.code(),undefined);assert.equal(late.revealedSecret,undefined,"Late response after conceal is deleted");assert.equal(fixture.fetcher.data,undefined);
fixture.button().props.onClick();fixture.render();assert.equal(fixture.requests.length,2,"Reopening requires a new audited read");fixture.response({revealedSecret:"third-fixture-only"});
fixture.document.visibilityState="hidden";fixture.listeners.get("visibilitychange")();fixture.render();assert.equal(fixture.code(),undefined);assert.equal(fixture.fetcher.data,undefined);
fixture.document.visibilityState="visible";fixture.button().props.onClick();fixture.render();fixture.response({revealedSecret:"timeout-fixture-only"});[...fixture.timers.values()][0].callback();fixture.render();assert.equal(fixture.code(),undefined);assert.equal(fixture.fetcher.data,undefined);
fixture.button().props.onClick();fixture.render();fixture.response({revealedSecret:"revoked-fixture-only"});fixture.props({customerId:17,allowed:false});assert.equal(fixture.tree,null);assert.equal(fixture.fetcher.data,undefined);
fixture.props({customerId:18,allowed:true});fixture.button().props.onClick();fixture.render();assert.equal(fixture.requests.at(-1).options.action,"/customers/18/edit");const unmounted={revealedSecret:"unmounted-fixture-only"};fixture.response(unmounted);fixture.unmount();assert.equal(unmounted.revealedSecret,undefined);assert.equal(fixture.fetcher.data,undefined);assert.equal(fixture.timers.size,0);
console.log("PASS actual Client Secret eye: explicit audited read only, duplicate guard, no denied access, bounded reveal, focus/visibility/permission/unmount cleanup and late response discard.");
