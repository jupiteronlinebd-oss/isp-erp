// Actual workspace rendering and event handlers. Only HTTP, browser timers and
// the clock-bound report data are synthetic; this never contacts a VPN host.
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),assert=require("node:assert/strict");
const ts=require("typescript"),React=require("react"),jsx=require("react/jsx-runtime"),ReactDOMServer=require("react-dom/server");
const shared=require("./phase2-network-ui.cjs"),root=shared.root;
const copy=value=>JSON.parse(JSON.stringify(value));
const response=(value,status=200)=>({ok:status>=200&&status<300,status,json:async()=>copy(value)});
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
function node(overrides={}){return{
  id:"fixture-node-a",tenantId:"fixture-tenant",name:"East VPN node",hostId:"fixture-linux",namespace:"jrt-fixture",
  vpnEndpoint:"vpn.fixture.invalid",publicAddress:"192.0.2.55",controlOrigin:"https://control.fixture.invalid:8443",controlPort:8443,
  subnetCidr:"10.77.20.0/24",gateway:"10.77.20.1",allowedPorts:[
    {protocol:"wireguard",transport:"udp",port:13231},{protocol:"l2tp_ike",transport:"udp",port:500},
    {protocol:"l2tp_nat_t",transport:"udp",port:4500},{protocol:"sstp",transport:"tcp",port:443},
    {protocol:"openvpn",transport:"tcp",port:1194},{protocol:"controller",transport:"tcp",port:8443}],
  lifecycle:"draft",revision:1,configurationRevision:1,configurationSha256:"a".repeat(64),enrollment:null,health:null,
  createdAt:"2026-12-03T10:00:00Z",updatedAt:"2026-12-03T10:00:00Z",...overrides};}
function board(overrides={}){return {page:{nodes:[node()],nextCursor:null,tenantId:"fixture-tenant"},mayManage:true,disabled:[],defaultNodeId:null,...overrides};}
function report(item=node()){return {schemaVersion:1,nodeId:item.id,configurationRevision:item.configurationRevision,
  configurationSha256:item.configurationSha256,checkedAt:"2026-12-03T10:10:00Z",challenge:"fixture-check-nonce-1",source:"worker",externalIngressVerified:false,
  dns:{hostname:item.vpnEndpoint,addresses:[item.publicAddress],matchesPublicAddress:true,reason:"DNS matches the saved public address."},
  checks:item.allowedPorts.map(port=>({...port,status:port.transport==="tcp"?"OPEN":"UNVERIFIED",assurance:port.transport==="tcp"?"tcp-connect":"none",latencyMs:port.transport==="tcp"?12:null,reason:port.transport==="tcp"?"TCP connection completed; native protocol acceptance remains unverified.":"No verified UDP protocol response is available.",checkedAt:"2026-12-03T10:10:00Z"})),
  templates:{ociJson:'{"fixture":"exact-server-template"}',ufw:"# Fixture rule text\nufw allow 8443/tcp",nftables:"# Fixture table text\ntcp dport 8443 accept",notes:["Rule imports do not prove live reachability."]}};}
function all(value,result=[]){if(Array.isArray(value)){for(const child of value)all(child,result);}else if(value&&typeof value==="object"&&value.props){result.push(value);all(value.props.children,result);}return result;}
function text(value){if(Array.isArray(value))return value.map(text).join("");if(value?.props)return text(value.props.children);return value==null||typeof value==="boolean"?"":String(value);}
function harness(initial,handler){
  let cursor=0,dirty=false,mounted=true,tree,props={initial},writes=0,timerId=0;
  const slots=[],effects=[],requests=[],timers=new Map(),copied=[];
  const changed=(before,after)=>!before||!after||before.length!==after.length||before.some((value,index)=>!Object.is(value,after[index]));
  const react={
    useState(initial){const index=cursor++;if(!slots[index])slots[index]={value:typeof initial==="function"?initial():initial};return[slots[index].value,next=>{if(!mounted)writes++;const value=typeof next==="function"?next(slots[index].value):next;if(!Object.is(value,slots[index].value)){slots[index].value=value;dirty=true;}}];},
    useRef(initial){const index=cursor++;return(slots[index]??={ref:{current:initial}}).ref;},
    useMemo(fn,deps){const index=cursor++;if(changed(slots[index]?.deps,deps))slots[index]={value:fn(),deps};return slots[index].value;},
    useEffect(fn,deps){const index=cursor++;if(changed(slots[index]?.deps,deps)){slots[index]?.cleanup?.();slots[index]={deps};effects.push(()=>{slots[index].cleanup=fn();});}},
  };
  const file="app/components/VpnNodeWorkspace.tsx",source=fs.readFileSync(path.join(root,file),"utf8");
  const compiled=ts.transpileModule(source,{fileName:file,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  assert.equal(compiled.diagnostics.filter(item=>item.category===ts.DiagnosticCategory.Error).length,0);
  const module={exports:{}};
  vm.runInNewContext(compiled.outputText,{module,exports:module.exports,console,Date,Intl,URL,URLSearchParams,AbortController,TextEncoder,
    require(id){if(id==="./ReferenceDesign")return {ReferenceIcon:()=>null,MetricTile:()=>null};if(id==="react")return react;if(id==="react/jsx-runtime")return jsx;if(id.endsWith("use-ui-language"))return{useUiLanguage:()=>({t:value=>value,language:"en"})};if(id.endsWith("vpn-nodes"))return shared.load("app/lib/vpn-nodes.ts");if(id.endsWith(".css"))return{};throw Error("Unexpected dependency "+id);},
    setTimeout(fn,delay){const id=++timerId;timers.set(id,{fn,delay});return id;},clearTimeout:id=>timers.delete(id),
    navigator:{clipboard:{async writeText(value){copied.push(value);}}},
    fetch:async(url,options={})=>{const request={url,options};requests.push(request);return handler(request,requests.length-1);},
  },{filename:file});
  function render(){cursor=0;dirty=false;tree=module.exports.VpnNodeWorkspace(props);while(effects.length)effects.shift()();return tree;}
  async function settle(){for(let i=0;i<100;i++){await Promise.resolve();if(mounted&&dirty)render();}}
  render();
  return {render,settle,requests,timers,copied,get tree(){return tree;},get text(){return text(tree);},
    all:fn=>all(tree).filter(fn),named:name=>all(tree).find(item=>item.props.name===name),key:key=>all(tree).find(item=>item.props["data-menu-key"]===key),
    setProps(initial){props={initial};render();},unmount(){mounted=false;for(const slot of slots)slot?.cleanup?.();},writes:()=>writes,
    html:()=>ReactDOMServer.renderToStaticMarkup(tree)};
}
const Component=shared.load("app/components/VpnNodeWorkspace.tsx").VpnNodeWorkspace;
const markup=initial=>ReactDOMServer.renderToStaticMarkup(React.createElement(Component,{initial}));
function previewDocument(mode="light"){
  const {themeVariables}=shared.load("app/components/PublishedUi.tsx"),theme=shared.load("app/lib/ui-catalog.ts").defaultUi().theme;
  const css=["app/styles/theme-tokens.css","app/components/vpn-node-workspace.css"].map(file=>fs.readFileSync(path.join(root,file),"utf8")).join("\n");
  const body=ReactDOMServer.renderToStaticMarkup(React.createElement("div",{className:"j-shell",style:themeVariables(theme,mode),"data-theme":mode},React.createElement(Component,{initial:board()})));
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'"><title>VPN Nodes · '+mode+' fixture</title><style>'+css+'\n*{box-sizing:border-box}body{margin:0;padding:20px;font:14px/1.5 system-ui,sans-serif;background:'+(mode==="dark"?"#0f172a":"#f3f6fa")+'}.j-shell{max-width:1440px;margin:auto}.fixture-note{color:'+(mode==="dark"?"#cbd5e1":"#475569")+';font-size:12px}@media(max-width:600px){body{padding:10px}}</style><body><p class="fixture-note">Synthetic local preview · actual component and tenant theme tokens · no backend operations.</p>'+body+'</body></html>';
}
function browserBundle(){return require("esbuild").buildSync({stdin:{resolveDir:root,loader:"tsx",contents:`
  import React from "react";import{createRoot}from"react-dom/client";
  import{VpnNodeWorkspace}from"./app/components/VpnNodeWorkspace";
  import{UiLanguageContext}from"./app/lib/ui-language-context";
  import{themeVariables}from"./app/components/PublishedUi";import{defaultUi}from"./app/lib/ui-catalog";
  const root=createRoot(document.getElementById("app")),mode=window.fixtureMode||"light",theme=defaultUi().theme;
  window.unmountFixture=()=>root.unmount();
  window.renderFixture=initial=>root.render(<UiLanguageContext.Provider value="en"><div className="j-shell" data-theme={mode} style={themeVariables(theme,mode)}><VpnNodeWorkspace initial={initial}/></div></UiLanguageContext.Provider>);
  window.renderFixture(window.fixtureBoard);
  `},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}}).outputFiles[0].text;}
module.exports={root,copy,node,board,report,response,deferred,all,text,harness,markup,previewDocument,browserBundle};
