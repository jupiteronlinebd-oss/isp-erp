// Synthetic browser data only. The production pages and shared components below
// are loaded from the repository; all loader/actions use this isolated state.
const {createMemoryRouter,RouterProvider,Outlet,useLocation,useRevalidator}=Router;
const {UnifiedAppShell}=__r(ids.shell);
const {PublishedMenu,themeVariables}=__r(ids.menu);
const {defaultMenu,destinations,defaultUi}=__r(ids.catalog);
const {DEFAULT_APPEARANCE_CONFIG}=__r(ids.appearance);
const {UiLanguageContext}=__r(ids.language);
const {supportChannelEnabled,validateSupportControls,supportControlFlags,supportControlLimits}=__r(ids.support);
const {nocOperationCapabilities}=__r(ids.operations);
const NocPage=__r(ids.noc).default,ControlsPage=__r(ids.controls).default;
const params=new URLSearchParams(location.search);
let config=structuredClone(initialConfig),scenario=params.get('scenario')||'admin',saveCount=0;
const syntheticCustomer={id:1024,code:'DEMO-1024',name:'Demo Customer — synthetic',username:'demo.customer',packageName:'30 Mbps Demo',status:'active',expiry:'2026-12-15',isVip:true,graceUntil:'2026-12-18',monthlyBill:850,due:1700,lastPaymentAt:'2026-11-30T12:05:00Z'};
const timestamp='2026-12-01T06:00:00Z';
const admin={role:'admin',staffId:1,permissions:['*']};
const restricted={role:'technician',staffId:2,permissions:['tickets.manage','customers.view','network.nms.view']};
function actor(){return scenario==='restricted'?restricted:admin;}
function capabilities(){return nocOperationCapabilities(actor(),config);}
function resetScenario(next){scenario=next;config=structuredClone(initialConfig);if(next==='off')config.master_enabled=0;saveCount=0;}
resetScenario(scenario);
function menuItems(){
  const cap=capabilities(),enabled=supportChannelEnabled(config,'staff');
  function filter(items){return items.flatMap(item=>{
    const path=item.routeKey&&destinations[item.routeKey]?.path;
    if(path?.startsWith('/support/noc')){
      if(!enabled||path.includes('view=reports')&&!cap.summary||path.includes('view=customers')&&!cap.customers||path.includes('view=diagnostics')&&!cap.diagnosis)return [];
    }
    if(scenario==='restricted'&&['/support','/settings/network-connectors'].includes(path))return [];
    return [{...item,children:filter(item.children)}];
  });}
  return filter(defaultMenu());
}
function operations(view,query,report){
  const cap=capabilities();
  const base={capabilities:cap,generatedAt:timestamp,timeZone:'Asia/Dhaka',currency:'BDT',scope:scenario==='restricted'?'assigned':'installation',period:{from:'2026-12-01',to:'2026-12-31'},choices:[],notice:null};
  if(view==='assistant'&&!query)return null;
  if(view==='reports'&&report==='summary'||view==='assistant'&&query==='summary')return {...base,view:'summary',summary:{customerCount:156,activeCustomers:141,onlineCustomers:119,unknownConnectionCustomers:22,invoiced:125000,collected:118500,outstanding:18400,unpaidInvoices:23}};
  if(view==='reports')return {...base,view:report,worklist:[syntheticCustomer],truncated:report==='due'};
  if(view==='diagnostics')return {...base,view:'diagnosis',diagnosis:{customer:syntheticCustomer,
    pppoe:{state:'online',observedState:'online',lastSeenAt:'2026-12-01T05:59:30Z',ageSeconds:30,freshness:'fresh',source:'radius'},
    onu:{state:'unknown',observedState:'offline',lastSeenAt:'2026-12-01T03:00:00Z',ageSeconds:10800,freshness:'stale',rxDbm:null,observedRxDbm:-29.2,pon:'PON 1/2'},
    observed:['Fresh connection status reports online.','Optical evidence is older than the configured freshness window.'],
    possibleCauses:['Refresh the collector reading before identifying a fault.']}};
  if(view==='customers'||view==='assistant')return {...base,view:'customers',customers:[syntheticCustomer]};
  return null;
}
function nocLoader({request}){
  const url=new URL(request.url),view=url.searchParams.get('view')||'desk',query=url.searchParams.get('q')||'',report=url.searchParams.get('report')||'summary';
  const enabled=supportChannelEnabled(config,'staff'),desk=enabled&&view==='desk';
  return {id:1024,admin:scenario!=='restricted',enabled,view,query,report,from:url.searchParams.get('from')||'',to:url.searchParams.get('to')||'',capabilities:capabilities(),operations:enabled?operations(view,query,report):null,
    chats:desk?[{id:1024,name:syntheticCustomer.name,latest:timestamp}]:[],
    tickets:desk?[{id:17,subject:'Synthetic connection check',ticket_number:'DEMO-0017',status:'open',assigned_to:null,name:syntheticCustomer.name}]:[],
    messages:desk?[
      {sender:'customer',request_id:'demo-edit',original_message:'Original synthetic connection request.',flagged:0,created_at:'2026-12-01T05:30:00Z',revision:2,edited_message:'Updated synthetic request: connection intermittent.'},
      {sender:'system',request_id:'demo-edit',original_message:'Please select a supported service or request a technician.',flagged:0,created_at:'2026-12-01T05:30:10Z',revision:null,edited_message:null},
      {sender:'customer',request_id:'demo-remove',original_message:'Original synthetic message retained in audit history.',flagged:0,created_at:'2026-12-01T05:35:00Z',revision:3,edited_message:null}
    ]:[],revisions:desk?[
      {id:1,request_id:'demo-edit',body:'First synthetic edit.',created_at:'2026-12-01T05:31:00Z'},
      {id:2,request_id:'demo-edit',body:'Updated synthetic request: connection intermittent.',created_at:'2026-12-01T05:32:00Z'},
      {id:3,request_id:'demo-remove',body:null,created_at:'2026-12-01T05:36:00Z'}
    ]:[],revisionsTruncated:false};
}
function controlsLoader(){return {config:structuredClone(config),technicians:[{id:7,name:'Demo Technician — synthetic'}],bindings:{acs:false,cpe:false},controlLimits:supportControlLimits};}
async function controlsAction({request}){
  const form=await request.formData(),requested={...config};
  for(const key of supportControlFlags)requested[key]=form.get(key)==='on'?1:0;
  for(const key of Object.keys(supportControlLimits))requested[key]=Number(form.get(key));
  const controls=validateSupportControls(requested);
  const legacy={portal_enabled:'portal',app_enabled:'app',acs_enabled:'acs',cpe_enabled:'cpe',notify_sms:'sms',notify_whatsapp:'whatsapp'};
  config={...config,...controls,controls_invalid:false,technician_id:Number(form.get('technician'))||null,guide:String(form.get('guide')||''),knowledge_rules:String(form.get('rules')||'')};
  for(const [key,name] of Object.entries(legacy))config[key]=form.get(name)==='on'?1:0;
  saveCount++;
  return {saved:true,error:null};
}
function FixtureShell(){
  const current=useLocation(),refresh=useRevalidator();
  const ui=defaultUi();
  const [mode,setMode]=React.useState(params.get('theme')==='dark'?'dark':'light');
  const [lang,setLang]=React.useState(params.get('lang')==='bn'?'bn':'en');
  const [drawer,setDrawer]=React.useState(false);
  const [desktopSidebar,setDesktopSidebar]=React.useState(false);
  const [drawerLayout,setDrawerLayout]=React.useState(()=>window.matchMedia('(width < 1101px), (max-device-width: 760px)').matches);
  const sidebarOpen=drawerLayout?drawer:desktopSidebar;
  React.useEffect(()=>{const media=window.matchMedia('(width < 1101px), (max-device-width: 760px)');const sync=()=>{setDrawerLayout(media.matches);setDrawer(false);};media.addEventListener('change',sync);return()=>media.removeEventListener('change',sync);},[]);
  React.useEffect(()=>{if(drawerLayout)setDrawer(false);},[current.pathname,current.search,drawerLayout]);
  React.useEffect(()=>{localStorage.setItem('jupiter-ui-language',lang);document.cookie='jupiter-ui-language='+lang+'; Path=/';document.documentElement.lang=lang;window.dispatchEvent(new Event('jupiter-language-change'));},[lang]);
  return <UiLanguageContext.Provider value={lang}><UnifiedAppShell className="j-shell" mode={mode} appearance={DEFAULT_APPEARANCE_CONFIG} style={themeVariables(ui.theme,mode)} data-theme={mode} data-accent="blue" data-customized="yes" data-nav-placement={ui.navigation.placement} data-nav-mode={ui.navigation.behavior} data-nav-color={ui.navigation.appearance}>
    <aside id="fixture-sidebar" className={'j-sidebar'+(sidebarOpen?' j-sidebar-open':'')}><div className="j-brand"><strong>JupiterBD · Demo</strong></div><nav className="j-nav" aria-label="Fixture sidebar"><PublishedMenu items={menuItems()} lang={lang}/></nav></aside>
    <button type="button" className={'j-sidebar-backdrop'+(drawer?' j-backdrop-open':'')} aria-label="Close preview menu" onClick={()=>setDrawer(false)}/>
    <div className="j-main"><header className="j-topbar"><button className="j-menu-toggle" aria-label={sidebarOpen?'Close preview menu':'Open preview menu'} aria-expanded={sidebarOpen} aria-controls="fixture-sidebar" onClick={()=>drawerLayout?setDrawer(!drawer):setDesktopSidebar(!desktopSidebar)}>{sidebarOpen?'×':'☰'}</button><div className="j-top-title">Smart NOC preview</div><div className="fixture-toolbar"><button type="button" onClick={()=>setMode(mode==='light'?'dark':'light')}>{mode==='light'?'Dark':'Normal'}</button><button type="button" onClick={()=>setLang(lang==='en'?'bn':'en')}>{lang==='en'?'বাংলা':'English'}</button></div></header>
      <div className="j-content"><p className="fixture-banner" role="note">Synthetic fixture data · no live customers or services · simulated saves only</p><Outlet/></div>
    </div>
  </UnifiedAppShell></UiLanguageContext.Provider>;
}
function FixtureBoundary(){const error=Router.useRouteError();return <main><h1>Preview fixture error</h1><pre>{String(error?.stack||error)}</pre></main>;}
const initialPage=params.get('page')||'assistant';
const initialPath=initialPage==='controls'?'/settings/network-connectors':'/support/noc?'+new URLSearchParams({view:initialPage,...(params.get('q')?{q:params.get('q')}:{})});
const router=createMemoryRouter([{id:'root',path:'/',Component:FixtureShell,ErrorBoundary:FixtureBoundary,loader:()=>({scenario,saveCount}),children:[
  {path:'support/noc',Component:NocPage,loader:nocLoader,action:()=>({ok:true})},
  {path:'settings/network-connectors',Component:ControlsPage,loader:controlsLoader,action:controlsAction},
  {path:'*',Component:()=> <section className="noc-empty"><h1>Synthetic preview</h1><p>This unrelated destination is outside this preview.</p><Router.Link to="/support/noc?view=assistant">Return to Smart NOC</Router.Link></section>}
]}],{initialEntries:[initialPath]});
window.__NOC_PREVIEW__={navigate:path=>router.navigate(path),setScenario:name=>{resetScenario(name);return new Promise(resolve=>{const unsubscribe=router.subscribe(state=>{if(state.revalidation==='idle'){unsubscribe();resolve();}});router.revalidate();});},state:()=>({config:structuredClone(config),scenario,saveCount,path:router.state.location.pathname+router.state.location.search})};
ReactDOMClient.createRoot(document.getElementById('app')).render(<RouterProvider router={router}/>);
