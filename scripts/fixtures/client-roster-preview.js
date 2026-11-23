// Synthetic visual-test data and router/network boundaries; no production access.
const search=new URLSearchParams(location.search),requestedPage=window.__previewPage||search.get('page'),page=['billing','monitoring','scheduler'].includes(requestedPage)?requestedPage:'customers',mode=search.get('theme')==='dark'?'dark':'light';
const videoScenario=search.get('scenario')==='video',language=videoScenario||search.get('language')==='bn'?'bn':'en';
const readOnlyMonitoring=page==='monitoring'&&search.get('permissions')==='read-only';
const hiddenBillingMonitoring=page==='monitoring'&&search.get('permissions')==='billing-hidden';
const savedState=__savedRosterStates[page==='billing'?'billing':'clients']?.[videoScenario?'video':search.get('layout')]?.[search.get('permissions')==='fields-denied'?'denied':'authorized'];
try{localStorage.setItem('jupiter-dashboard-theme',mode);localStorage.setItem('jupiter-ui-language',language);document.cookie=`jupiter-language=${language}; Path=/`;}catch{}
const routePath=page==='scheduler'?'/customers/scheduler':page==='billing'?'/billing/list':page==='monitoring'?'/network/online-clients':'/customers';
const DataContext=React.createContext(null);
const routeLocation={pathname:routePath,search:'',hash:'',key:'fixture'};
const rootData={language,ui:null,brand:null,appearance:null,stats:{openTickets:3,unpaidInvoices:2},subscription:null,sessionRole:'super_admin',sessionPermissions:['*'],assignedRoleNames:['Super Admin'],staffPhotoId:null,staffName:'Admin'};
if(readOnlyMonitoring)Object.assign(rootData,{sessionRole:'staff',sessionPermissions:['customers.view'],assignedRoleNames:['Monitoring'],staffName:'Observer'});
if(hiddenBillingMonitoring)Object.assign(rootData,{sessionRole:'staff',sessionPermissions:['customers.view','customers.update','network.mikrotik.manage','network.nms.view','network.olt.view','btrc.accounting.view','billing.view','payments.view','payments.create'],assignedRoleNames:['Staff'],staffName:'Staff'});
if(savedState)Object.assign(rootData,{sessionRole:savedState.actor.role,sessionPermissions:savedState.actor.permissions});
if(search.has('published')||savedState){
 const config=__r('app/lib/ui-catalog.ts').defaultUi();
 if(search.get('published')==='custom'){
  const palette=config.theme.presets.find(preset=>preset.key===config.theme.activePreset)[mode];
  Object.assign(palette,{primary:'#276749',header:'#284239',background:'#edf5ef',sidebar:'#e2eee5',sidebarText:'#163925'});
 }
 rootData.ui={...config,revision:1,customNav:false};
 // Match the real root loader's public brand projection, including the theme
 // consumed by the shell's appearance effect dependencies.
 rootData.brand={...config.branding,address:'',helpline:'',publicTheme:config.theme};
 if(savedState){rootData.ui.tables=[savedState.table];rootData.ui.navigation.behavior=videoScenario?'collapsible':'fixed';}
}
function createRosterRows(){
const names=['Rafiqul Islam','Abdullah Al Mamun','Fatema Akter','Tanvir Hasan','Mizanur Rahman'];
const amount=[500,600,1000,500,800];const recieved=[500,0,600,500,800];
const rows=names.map((name,i)=>({id:i+1,client_code:'JBD-'+(1001+i),username:['rafiq1081','mamun2082','fatema3001','tanvir4005','mizan5007'][i],name,phone:'0171234567'+i,mobile_number:'0171234567'+i,address:'Sadhona, Gazipur',present_address:'Sadhona, Gazipur',email:'',status:'active',billing_status:'active',connection_status:i===1?'offline':i===4?'unknown':'online',observed_connection_status:i===1?'offline':i===4?'unknown':'online',online_since:'2026-11-23T11:00:00Z',offline_since:i===1?'2026-11-23T09:10:00Z':null,package_name:['Basic 20 Mbps','Basic 20 Mbps','Premium 50 Mbps','Basic 20 Mbps','Standard 30 Mbps'][i],speed_mbps:i===2?50:i===4?30:20,zone_name:'Sadhona',sub_zone_name:'South',box_name:'Box-0'+(i+4),expire_date:i===1?'2026-11-22':'2026-11-28',monthly_bill:amount[i],due:amount[i]-recieved[i],received:recieved[i],advance:0,last_payment:recieved[i]?'2026-11-22':null,list_payment_status:recieved[i]===amount[i]?'paid':recieved[i]?'partial':'unpaid',period_amount:amount[i],period_received:recieved[i],period_due:amount[i]-recieved[i],period_invoice_count:1,period_payment_status:recieved[i]===amount[i]?'paid':recieved[i]?'partial':'unpaid',period_payment_method:recieved[i]?i===2?'nagad':'bkash':null,period_last_payment:recieved[i]?'2026-11-22':null,period_receipt_payment_id:recieved[i]===amount[i]?i+1:null,server_name:'JOS-R5',client_type:'Home',connection_type:'PPPoE',mikrotik_profile:'Basic_20M',live_rx_mbps:null,live_tx_mbps:null,traffic_fresh:false,listFields:{}}));
for(const row of rows){if(row.connection_status==='online')row.live_traffic={is_fresh:true,sampled_at:new Date().toISOString(),rate_sampled_at:new Date().toISOString(),download_bps:14_200_000,upload_bps:2_100_000,rate_history:[{sampled_at:new Date(Date.now()-60_000).toISOString(),download_bps:9_400_000,upload_bps:1_700_000},{sampled_at:new Date(Date.now()-30_000).toISOString(),download_bps:16_800_000,upload_bps:2_800_000},{sampled_at:new Date().toISOString(),download_bps:14_200_000,upload_bps:2_100_000}]};}
for(const row of rows)row.last_checked_at=new Date(Date.now()-(row.id===5?600_000:15_000)).toISOString();
rows[4].live_traffic={is_fresh:false,sampled_at:new Date(Date.now()-600_000).toISOString(),rate_sampled_at:null,download_bps:null,upload_bps:null,rate_history:[{sampled_at:new Date(Date.now()-630_000).toISOString(),download_bps:9_400_000,upload_bps:1_700_000},{sampled_at:new Date(Date.now()-600_000).toISOString(),download_bps:null,upload_bps:null}]};
for(const row of rows)if(row.live_traffic)Object.assign(row.live_traffic,{ip_state:row.connection_status==='online'?'live':'stale',live_pppoe_ip:row.connection_status==='online'?(row.id===3?'2001:db8::13':'100.64.1.'+(10+row.id)):null});
return rows;
}
function createVideoRosterRows(){
 const base=createRosterRows(),now=Date.now();
 // Reproduce the video's page size, language, missing-month invoices and stale
 // telemetry using invented subscribers. No production customer data is used.
 return Array.from({length:13},(_,index)=>{
  const id=index+1,row=JSON.parse(JSON.stringify(base[index%base.length]));
  const presence=[1,2,5].includes(id)?'online':[11,12].includes(id)?'unknown':'offline';
  const paid=[9,10,12,13].includes(id),due=id===11;
  const amount=id===9?5000:due?2500:id===12?1200:300+index*100;
  return {...row,id,name:`Fixture Subscriber ${String(id).padStart(2,'0')}`,client_code:`DEMO-${1000+id}`,username:id===12?'':`demo${1000+id}`,phone:`0171000${String(id).padStart(4,'0')}`,mobile_number:`0171000${String(id).padStart(4,'0')}`,
   address:'',present_address:'',zone_name:'',sub_zone_name:'',box_name:'',
   connection_status:presence,observed_connection_status:presence,
   online_since:presence==='online'?new Date(now-(id+3)*86_400_000).toISOString():null,
   offline_since:presence==='offline'?new Date(now-(id+2)*86_400_000).toISOString():null,
   last_checked_at:new Date(now-(presence==='unknown'?600_000:15_000)).toISOString(),
   package_name:id===9?'Enterprise 100 Mbps':`ISP ${10+index*10} Mbps`,mikrotik_profile:id===6?'11.1-35MBPS-525TK':'',speed_mbps:10+index*10,
   server_name:id<7?'DEMO-R5':'',monthly_bill:amount,expire_date:[11,12].includes(id)?null:'2026-11-'+String(id===1?30:10+index).padStart(2,'0'),
   list_payment_status:paid?'paid':due?'unpaid':'no-invoice',due:due?amount:0,received:paid?amount:0,
   last_payment:paid?'2026-10-15':null,period_amount:due?amount:0,period_received:0,period_due:due?amount:0,
   period_invoice_count:due?1:0,period_payment_status:due?'unpaid':'no-invoice',period_payment_method:null,period_last_payment:null,period_receipt_payment_id:null,
   live_traffic:{is_fresh:false,sampled_at:new Date(now-10*86_400_000).toISOString(),rate_sampled_at:null,download_bps:null,upload_bps:null,rate_history:[],ip_state:presence==='offline'?'offline':'stale',live_pppoe_ip:null},
  };
 });
}
// End shared fixture row seed.
const rows=savedState?.rows||createRosterRows();
if(savedState){
 const list=page==='billing'?'billing':'clients',key=`jupiter-list-columns:${list}:${savedState.view.revision}`,seedKey=`fixture-legacy-seeded:${list}:${videoScenario?'video':search.get('layout')}:${search.get('permissions')||'authorized'}`;
 if(!localStorage.getItem(seedKey)){localStorage.setItem(key,JSON.stringify(savedState.legacyHidden));localStorage.setItem(seedKey,'1');}
 window.__fixtureSavedState={...savedState,legacyKey:key};
}
function entryData(id,params){
 const entry_period=params.get("billing_period"),entry_request=params.get("collection_request");
 const row=rows.find(x=>x.id===id),authorized=!readOnlyMonitoring&&savedState?.canReadFinance!==false;
 const invoices=videoScenario&&row?.list_payment_status==='paid'?[{id:100+id,customer_id:id,invoice_number:'DEMO-OCT-'+id,amount:row.received,received:row.received,status:'paid',billing_period:'2026-10'}]:!row||row.period_payment_status==='no-invoice'?[]:[{id:100+id,customer_id:id,invoice_number:'JBD-2026-'+id,amount:row.period_amount,received:row.period_received,status:row.period_payment_status,billing_period:'2026-11'}];
 if(row&&search.get('entry')==='other-month'&&row.period_payment_status==='no-invoice')invoices.push({id:200+id,customer_id:id,invoice_number:'JBD-OCT-'+id,amount:400,received:0,status:'unpaid',billing_period:'2026-10'});
 return{initialCustomer:row,entry_period,entry_request,canCreate:authorized,canCreateInvoice:authorized,canAssignReceiver:authorized,entryByName:"Fixture Cashier",canDiscount:authorized,canBackdate:false,staffId:19,staff:[{id:19,name:"Fixture Cashier"},{id:20,name:"Scoped Colleague"}],invoices:invoices.filter(invoice=>!entry_period||invoice.billing_period===entry_period)};
}
window.__fixtureRequests=[];
const fixtureConnectionState=new Map();
window.fetch=async(url,options={})=>{
 const method=(options.method||'GET').toUpperCase(),u=new URL(String(url),'https://fixture.invalid');
 let body=null;try{body=typeof options.body==='string'?JSON.parse(options.body):null;}catch{}
 window.__fixtureRequests.push({url:String(url),method,...(body?{body}:{})});
 if(u.pathname==='/api/customers'&&u.searchParams.get('view')==='profile'){
  const id=Number(u.searchParams.get('customer_id')),row=rows.find(item=>item.id===id);
  if(!row)return Response.json({success:false,error:'Customer unavailable'},{status:404});
  const customer=Object.fromEntries(['name','client_code','username','phone','address','package_name','speed_mbps'].map(key=>[key,row[key]]));
  if(!readOnlyMonitoring&&!hiddenBillingMonitoring&&savedState?.canReadFinance!==false)Object.assign(customer,{monthly_bill:row.monthly_bill,expire_date:row.expire_date,billing_status:row.billing_status});
  return Response.json({success:true,customer_id:id,customer});
 }
 if(u.pathname==='/api/sms-send'){
  if(method!=='GET')return Response.json({success:false,error:'Visual tests must not send messages'},{status:403});
  const id=Number(u.searchParams.get('customer_id')),row=rows.find(item=>item.id===id);
  if(!row)return Response.json({success:false,error:'Customer unavailable'},{status:404});
  const digits=String(row.phone||'').replace(/\D/g,''),phone=digits.startsWith('0')?'88'+digits:digits;
  return Response.json({success:true,customer_id:id,name:row.name,client_code:row.client_code,phone:phone||null,can_send:rootData.sessionPermissions.includes('*')||rootData.sessionPermissions.includes('billing.create_invoice'),gateway_ready:true});
 }
 if(u.pathname==='/api/customer-connection-control'){
  const id=Number(method==='POST'?body?.customer_id:u.searchParams.get('customer_id'));
  const current=fixtureConnectionState.get(id)||(videoScenario?{desired_state:'on',sync_state:id===10?'synced':'pending',version:7}:{desired_state:id===2?'off':'on',sync_state:id===3?'pending':'synced',version:7});
  if(method==='POST'){
   if(body?.expected_version!==current.version)return Response.json({success:false,error:'Concurrent request; refresh and retry'},{status:409});
   const next={desired_state:body.desired_state,sync_state:'pending',version:current.version+1};fixtureConnectionState.set(id,next);
   return Response.json({success:true,...next});
  }
  return Response.json({success:true,router_mapped:true,pppoe_unique:!videoScenario||![11,12].includes(id),data:current,agent:{router_name:videoScenario?'DEMO-R5':'JOS-R5',connection_mode:'router_agent',agent_online:1,agent_version:'v1.21',last_seen_at:new Date().toISOString(),agent_error:null,command_status:current.sync_state==='pending'?'pending':'completed',command_error:null}});
 }
 if(u.pathname==='/api/nms'){
  const id=Number(u.searchParams.get('customer_id')),r=rows.find(x=>x.id===id);
  return Response.json({success:true,customer_id:id,optical_state:'fresh',optical:{olt_name:'Fixture OLT',pon_port_key:'0/1',onu_key:'4',serial_number:'FIXTURE-ONU-04',mac_address:'02:00:00:00:00:04',distance_m:1200,rx_power_dbm:-18.4,tx_power_dbm:2.1,status:'online',last_seen_at:new Date().toISOString()},traffic:{download_bps:r?.live_traffic?.download_bps??null,upload_bps:r?.live_traffic?.upload_bps??null,sampled_at:new Date().toISOString(),state:'fresh',history:r?.live_traffic?.rate_history||[]}});
 }
 if(u.pathname==='/api/payments'&&method==='POST')return Response.json({success:true,receipt_id:'fixture-pending-entry',applied:600,advance:0,due:0},{status:201});
 return Response.json({success:true,data:[],required:false});
};
const link=({to,children,end,className,...props})=>React.createElement('a',{...props,href:typeof to==='string'?to:to.pathname,className:typeof className==='function'?className({isActive:false,isPending:false}):className},children);
const navLink=({to,children,end,className,...props})=>{
 const href=typeof to==='string'?to:to.pathname,target=new URL(href,'https://fixture.invalid').pathname;
 const active=routePath===target||(!end&&target!=='/'&&routePath.startsWith(target+'/'));
 return React.createElement('a',{...props,href,'aria-current':active?'page':undefined,className:typeof className==='function'?className({isActive:active,isPending:false}):[className,active?'active':''].filter(Boolean).join(' ')},children);
};
const revalidator={state:'idle',revalidate(){window.__revalidations=(window.__revalidations||0)+1}};
const Router={
 Link:link,NavLink:navLink,Form:({children,navigate,reloadDocument,...props})=>React.createElement('form',{...props,onSubmit:event=>event.preventDefault()},children),
 useLoaderData:()=>React.useContext(DataContext),useActionData:()=>undefined,useRouteLoaderData:()=>rootData,useLocation:()=>routeLocation,useSearchParams:()=>[new URLSearchParams(),()=>{}],useNavigate:()=>()=>{},useNavigation:()=>({state:'idle'}),useRevalidator:()=>revalidator,useRouteError:()=>null,isRouteErrorResponse:()=>false,
 Outlet:()=>React.createElement(DataContext.Provider,{value:routeData},React.createElement(Route)),
 Meta:()=>React.createElement('title',null,'JupiterBD — local UI fixture'),Links:()=>React.createElement('style',{'data-fixture-styles':true},styleText),Scripts:()=>null,ScrollRestoration:()=>null,
 useFetcher:()=>{const [data,setData]=React.useState();const load=React.useCallback(async(url)=>{window.__fixtureRequests.push({url,method:'LOADER'});const params=new URL(url,'https://fixture.invalid').searchParams,id=Number(params.get('customer_id'));setData(params.get('view')==='approved-receipt'?{customer_id:id,billing_period:params.get('billing_period'),receipt_payment_id:params.has('billing_period')?(rows.find(row=>row.id===id)?.period_receipt_payment_id??null):(Number(rows.find(row=>row.id===id)?.received)>0?id:null)}:entryData(id,params));},[]);return{data,state:'idle',load}}
};
const initialItems=__r('app/lib/list-layout.ts').initialItems;
const options={staff:[],boxes:[],zones:[{id:1,name:'Sadhona'}],subZones:[],packages:[],servers:[],protocols:[],profiles:[],clientTypes:[],connectionTypes:[],billingStatuses:[]};
const filters={server:'',protocol:'',profile:'',zone:'',subZone:'',box:'',packageId:'',clientType:'',connectionType:'',billingStatus:'',connectionStatus:'',assignedTo:'',paymentStatus:'',internetState:'',expireFrom:'',expireTo:''};
const clients={listView:__savedRosterStates.defaultViews.clients,data:rows,filterPayments:true,filterInternet:true,search:'',status:'',page:1,total:5,totalPages:1,pageSize:10,limit:'10',sort:'default',direction:'asc',filters,filterOptions:options,stats:{active:5,due:2,newThisMonth:1,presence:{available:true,total:5,online:3,offline:1,unknown:1}},canBulk:true,canSync:true,canNotify:true,canPay:true,canBillingView:true,canNetworkDetails:true,smsConfigured:true,emailConfigured:false,staff:[],boxes:[]};
const billing={listView:__savedRosterStates.defaultViews.billing,rows,summary:{},periodSummary:{total_clients:5,total_bills:5,billed_clients:5,paid_clients:3,unpaid_clients:1,partial_clients:1,due_clients:2,collected:2400,due:1000},currentPeriod:'2026-11',billingPeriod:'2026-11',f:{q:'',method:'',server:'',protocol:'',zone:'',sub:'',box:'',pkg:'',billing:'',payment:'',live:'',connection:'',client:'',status:'',from:'',to:''},total:5,pages:1,page:1,limit:10,showAll:false,sortKey:'default',sortDirection:'desc',servers:[],protocols:[],zones:[{id:1,name:'Sadhona'}],subs:[],boxes:[],packages:[],billings:[],connections:[],clients:[],staff:[],auditRows:[],canBulk:true,canPay:true,canSync:true,canNotify:true,canGenerate:true,canViewPayments:true,canEditPayment:true,canNetworkDetails:true,canSearchNetwork:true,networkSearchAvailable:true,canFilterMethod:true,canFilterPayment:true,smsConfigured:true,emailConfigured:false};
Object.assign(clients,{canViewPayments:true,canEditPayment:true,canFilterServer:true,canFilterConnection:true});
Object.assign(billing,{canFilterServer:true,canFilterConnection:true});
if(savedState){
 const target=page==='customers'?clients:billing;
 target.listView=savedState.view;
 Object.assign(target,{canNetworkDetails:savedState.canReadNetwork,canSearchNetwork:savedState.canReadNetwork,networkSearchAvailable:savedState.canReadNetwork,canFilterServer:savedState.canReadNetwork,canFilterConnection:savedState.canReadNetwork,canPay:savedState.canReadFinance,canViewPayments:savedState.canReadFinance,canEditPayment:savedState.canReadFinance,canFilterPayment:savedState.canReadFinance,canFilterMethod:savedState.canReadFinance,filterPayments:savedState.canReadFinance,filterInternet:savedState.canReadNetwork});
 if(savedState.canReadFinance)billing.periodSummary={total_clients:5,total_bills:4,billed_clients:4,paid_clients:2,unpaid_clients:1,partial_clients:1,due_clients:2,collected:1900,due:1000};
 else{billing.periodSummary={};billing.summary={};clients.stats={active:5,newThisMonth:1,presence:{available:false}};}
}
if(videoScenario){
 Object.assign(clients,{total:13,pageSize:100,limit:'100',stats:{active:13,due:1,newThisMonth:1,presence:{available:true,total:13,online:3,offline:8,unknown:2}}});
 Object.assign(billing,{total:13,limit:100,periodSummary:{total_clients:13,total_bills:1,billed_clients:1,paid_clients:0,unpaid_clients:1,partial_clients:0,due_clients:1,collected:0,due:2500}});
}

// Render the real monitoring route with the same three financial states and
// measured/absent/stale telemetry used by the other actual-route fixtures.
// Permission variants model the loader's flags AND omit redacted financial data.
const canViewMonitoringBilling=!readOnlyMonitoring&&!hiddenBillingMonitoring;
const monitoringClients=rows.map(row=>({
 id:row.id,name:row.name,phone:row.phone,client_code:row.client_code,username:row.username,
 server_name:row.server_name,protocol_type:'pppoe',connection_type:row.connection_type,
 mikrotik_profile:row.mikrotik_profile,zone_name:row.zone_name,sub_zone_name:row.sub_zone_name,
 box_name:row.box_name,package_name:row.package_name,live_status:row.connection_status,
 last_checked_at:row.last_checked_at,online_since:row.connection_status==='online'?new Date(Date.now()-(row.id+1)*3_600_000).toISOString():null,
 offline_since:row.connection_status==='offline'?new Date(Date.now()-7_200_000).toISOString():null,
 olt_name:readOnlyMonitoring?null:'Fixture OLT',
 network:{live_pppoe_ip:row.live_traffic?.live_pppoe_ip??null,
  ip_state:row.connection_status==='online'?'live':row.connection_status==='offline'?'offline':'stale',
  ip_checked_at:row.last_checked_at,upload_bps:row.live_traffic?.upload_bps??null,download_bps:row.live_traffic?.download_bps??null,
  rate_sampled_at:row.live_traffic?.rate_sampled_at??null,rate_history:row.live_traffic?.rate_history||[],allocated_ip:readOnlyMonitoring||hiddenBillingMonitoring?null:'100.64.1.'+(10+row.id)},
 ...(canViewMonitoringBilling?{payment_status:row.list_payment_status,due:row.due,received:row.received,expire_date:row.expire_date,last_payment:row.last_payment,payment_method:row.period_payment_method||(row.received>0?'cash':null)}:{})
}));
const monitoring={clients:monitoringClients,stats:{total:5,online:3,offline:1,unknown:1},
 actionView:videoScenario?savedState.view:__savedRosterStates.monitoringActions[readOnlyMonitoring?'read-only':hiddenBillingMonitoring?'billing-hidden':'full'],
 options:{olts:readOnlyMonitoring?[]:[{id:1,name:'Fixture OLT'}],zones:[{id:1,name:'Sadhona'}],subZones:[{id:2,parent_id:1,name:'South'}],boxes:[{id:3,parent_id:2,name:'Box-04'}],servers:['JOS-R5'],protocols:['pppoe'],types:['PPPoE']},
 f:{q:'',server:'',protocol:'',status:'',zone:'',sub_zone:'',box:'',connection_type:'',olt:''},matching:5,currentPage:1,totalPages:1,
 canOlt:!readOnlyMonitoring,canAccounting:!readOnlyMonitoring,canInternet:!readOnlyMonitoring,canNetworkDetails:!readOnlyMonitoring,canViewAllocatedIp:!readOnlyMonitoring&&!hiddenBillingMonitoring,
 canViewBillingStatus:canViewMonitoringBilling,canPay:!readOnlyMonitoring,canViewPayments:!readOnlyMonitoring,canEditPayment:!readOnlyMonitoring&&!hiddenBillingMonitoring,
 canViewExpiry:canViewMonitoringBilling,canViewPaymentMetadata:canViewMonitoringBilling,
 availability:{sessions:true,usage:true,allocations:true}};
if(videoScenario)Object.assign(monitoring,{stats:{total:13,online:3,offline:8,unknown:2},matching:13});
const scheduleKind=search.get('kind')==='status'?'status':'package',scheduleFrom=search.get('from')||'clients';
const scheduler={kind:scheduleKind,customerId:1,back:scheduleFrom==='billing'?'/billing/list':scheduleFrom==='monitoring'?'/network/online-clients':'/customers',from:scheduleFrom,ready:true,
 customer:{id:1,name:rows[0].name,username:rows[0].username,desired_state:'on',...(scheduleKind==='package'?{package_id:1,package_name:'Basic 20 Mbps',monthly_bill:500}:{})},
 eligibility:null,packages:scheduleKind==='package'?[{id:2,name:'Premium 50 Mbps',price:900,mikrotik_router_id:10,mikrotik_profile_name:'premium'}]:[],schedules:[],snapshotKey:'fixture-snapshot',number:'JBD-SCH-00000000-0000-4000-8000-000000000001',customers:[],staff:[],canWrite:true};
const routeData=page==='scheduler'?scheduler:page==='billing'?billing:page==='monitoring'?monitoring:clients;
