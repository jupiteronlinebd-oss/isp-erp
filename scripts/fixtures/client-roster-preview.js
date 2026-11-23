// Synthetic visual-test data and router/network boundaries; no production access.
const search=new URLSearchParams(location.search),requestedPage=window.__previewPage||search.get('page'),page=['billing','monitoring','daily','print'].includes(requestedPage)?requestedPage:'customers',mode=search.get('theme')==='dark'?'dark':'light';
const readOnlyMonitoring=page==='monitoring'&&search.get('permissions')==='read-only';
const hiddenBillingMonitoring=page==='monitoring'&&search.get('permissions')==='billing-hidden';
const savedState=__savedRosterStates[page==='customers'?'clients':page]?.[search.get('layout')]?.[search.get('permissions')==='fields-denied'?'denied':'authorized'];
try{localStorage.setItem('jupiter-dashboard-theme',mode);localStorage.setItem('jupiter-ui-language','en');document.cookie='jupiter-language=en; Path=/';}catch{}
const routePath=page==='billing'?'/billing/list':page==='monitoring'?'/network/online-clients':page==='daily'?'/billing/collections':page==='print'?'/billing/invoices/print':'/customers';
const DataContext=React.createContext(null);
const routeLocation={pathname:routePath,search:'',hash:'',key:'fixture'};
const rootData={language:'en',ui:null,brand:null,appearance:null,stats:{openTickets:3,unpaidInvoices:2},subscription:null,sessionRole:'super_admin',sessionPermissions:['*'],assignedRoleNames:['Super Admin'],staffPhotoId:null,staffName:'Admin'};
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
 if(savedState){rootData.ui.tables=[savedState.table];rootData.ui.navigation.behavior='fixed';}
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
// End shared fixture row seed.
const rows=savedState?.rows||createRosterRows();
if(savedState){
 const list=page==='customers'?'clients':'billing',key=`jupiter-list-columns:${list}:${savedState.view.revision}`,seedKey=`fixture-legacy-seeded:${list}:${search.get('layout')}:${search.get('permissions')||'authorized'}`;
 if(!localStorage.getItem(seedKey)){localStorage.setItem(key,JSON.stringify(savedState.legacyHidden));localStorage.setItem(seedKey,'1');}
 window.__fixtureSavedState={...savedState,legacyKey:key};
}
function entryData(id,params){
 const entry_period=params.get("billing_period"),entry_request=params.get("collection_request");
 const row=rows.find(x=>x.id===id),authorized=!readOnlyMonitoring&&savedState?.canReadFinance!==false;
 const invoices=!row||row.period_payment_status==='no-invoice'?[]:[{id:100+id,customer_id:id,invoice_number:'JBD-2026-'+id,amount:row.period_amount,received:row.period_received,status:row.period_payment_status,billing_period:'2026-11'}];
 if(row&&search.get('entry')==='other-month'&&row.period_payment_status==='no-invoice')invoices.push({id:200+id,customer_id:id,invoice_number:'JBD-OCT-'+id,amount:400,received:0,status:'unpaid',billing_period:'2026-10'});
 return{initialCustomer:row,entry_period,entry_request,canCreate:authorized,canCreateInvoice:authorized,canPrintInvoice:authorized,canAssignReceiver:authorized,entryByName:"Fixture Cashier",canDiscount:authorized,canBackdate:false,staffId:19,staff:[{id:19,name:"Fixture Cashier"},{id:20,name:"Scoped Colleague"}],invoices:invoices.filter(invoice=>!entry_period||invoice.billing_period===entry_period)};
}
window.__fixtureRequests=[];
const fixtureConnectionState=new Map();
window.fetch=async(url,options={})=>{
 const method=(options.method||'GET').toUpperCase(),u=new URL(String(url),'https://fixture.invalid');
 let body=null;try{body=typeof options.body==='string'?JSON.parse(options.body):null;}catch{}
 window.__fixtureRequests.push({url:String(url),method,...(body?{body}:{})});
 if(u.pathname==='/api/customers')return Response.json({success:true,data:rows.filter(row=>row.name.toLowerCase().includes((u.searchParams.get('q')||'').toLowerCase()))});

 if(u.pathname==='/api/customer-connection-control'){
  const id=Number(method==='POST'?body?.customer_id:u.searchParams.get('customer_id'));
  const current=fixtureConnectionState.get(id)||{desired_state:id===2?'off':'on',sync_state:id===3?'pending':'synced',version:7};
  if(method==='POST'){
   if(body?.expected_version!==current.version)return Response.json({success:false,error:'Concurrent request; refresh and retry'},{status:409});
   const next={desired_state:body.desired_state,sync_state:'pending',version:current.version+1};fixtureConnectionState.set(id,next);
   return Response.json({success:true,...next});
  }
  return Response.json({success:true,router_mapped:true,pppoe_unique:true,data:current,agent:{router_name:'JOS-R5',connection_mode:'router_agent',agent_online:1,agent_version:'v1.21',last_seen_at:new Date().toISOString(),agent_error:null,command_status:current.sync_state==='pending'?'pending':'completed',command_error:null}});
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
 useLoaderData:()=>React.useContext(DataContext),useRouteLoaderData:()=>rootData,useLocation:()=>routeLocation,useSearchParams:()=>[new URLSearchParams(),()=>{}],useNavigate:()=>()=>{},useNavigation:()=>({state:'idle'}),useRevalidator:()=>revalidator,useRouteError:()=>null,isRouteErrorResponse:()=>false,
 Outlet:()=>React.createElement(DataContext.Provider,{value:routeData},React.createElement(Route)),
 Meta:()=>React.createElement('title',null,'JupiterBD — local UI fixture'),Links:()=>React.createElement('style',{'data-fixture-styles':true},styleText),Scripts:()=>null,ScrollRestoration:()=>null,
 useFetcher:()=>{const [data,setData]=React.useState();const load=React.useCallback(async(url)=>{window.__fixtureRequests.push({url,method:'LOADER'});const params=new URL(url,'https://fixture.invalid').searchParams,id=Number(params.get('customer_id'));setData(params.get('view')==='approved-receipt'?{customer_id:id,billing_period:params.get('billing_period'),receipt_payment_id:id}:entryData(id,params));},[]);return{data,state:'idle',load}}
};
const initialItems=__r('app/lib/list-layout.ts').initialItems;
const options={staff:[],boxes:[],zones:[{id:1,name:'Sadhona'}],subZones:[],packages:[],servers:[],protocols:[],profiles:[],clientTypes:[],connectionTypes:[],billingStatuses:[]};
const filters={server:'',protocol:'',profile:'',zone:'',subZone:'',box:'',packageId:'',clientType:'',connectionType:'',billingStatus:'',connectionStatus:'',assignedTo:'',paymentStatus:'',internetState:'',expireFrom:'',expireTo:''};
const clients={listView:{revision:0,items:initialItems('clients'),canManage:true},data:rows,filterPayments:true,filterInternet:true,search:'',status:'',page:1,total:5,totalPages:1,pageSize:10,limit:'10',sort:'default',direction:'asc',filters,filterOptions:options,stats:{active:5,due:2,newThisMonth:1,presence:{available:true,total:5,online:3,offline:1,unknown:1}},canBulk:true,canSync:true,canNotify:true,canPay:true,canBillingView:true,canNetworkDetails:true,smsConfigured:true,emailConfigured:false,staff:[],boxes:[]};
const billing={listView:{revision:0,items:initialItems('billing'),canManage:true},rows,summary:{},periodSummary:{total_clients:5,total_bills:5,billed_clients:5,paid_clients:3,unpaid_clients:1,partial_clients:1,due_clients:2,collected:2400,due:1000},currentPeriod:'2026-11',billingPeriod:'2026-11',f:{q:'',method:'',server:'',protocol:'',zone:'',sub:'',box:'',pkg:'',billing:'',payment:'',live:'',connection:'',client:'',status:'',from:'',to:''},total:5,pages:1,page:1,limit:10,showAll:false,sortKey:'default',sortDirection:'desc',servers:[],protocols:[],zones:[{id:1,name:'Sadhona'}],subs:[],boxes:[],packages:[],billings:[],connections:[],clients:[],staff:[],auditRows:[],canBulk:true,canPay:true,canSync:true,canNotify:true,canGenerate:true,canViewPayments:true,canEditPayment:true,canNetworkDetails:true,canSearchNetwork:true,networkSearchAvailable:true,canFilterMethod:true,canFilterPayment:true,smsConfigured:true,emailConfigured:false};
Object.assign(clients,{canViewPayments:true,canEditPayment:true,canFilterServer:true,canFilterConnection:true});
Object.assign(billing,{canFilterServer:true,canFilterConnection:true});
if(savedState){
 const target=page==='customers'?clients:billing;
 target.listView=savedState.view;
 Object.assign(target,{canNetworkDetails:savedState.canReadNetwork,canSearchNetwork:savedState.canReadNetwork,networkSearchAvailable:savedState.canReadNetwork,canFilterServer:savedState.canReadNetwork,canFilterConnection:savedState.canReadNetwork,canPay:savedState.canReadFinance,canViewPayments:savedState.canReadFinance,canEditPayment:savedState.canReadFinance,canFilterPayment:savedState.canReadFinance,canFilterMethod:savedState.canReadFinance,filterPayments:savedState.canReadFinance,filterInternet:savedState.canReadNetwork});
 if(savedState.canReadFinance)billing.periodSummary={total_clients:5,total_bills:4,billed_clients:4,paid_clients:2,unpaid_clients:1,partial_clients:1,due_clients:2,collected:1900,due:1000};
 else{billing.periodSummary={};billing.summary={};clients.stats={active:5,newThisMonth:1,presence:{available:false}};}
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
 ...(canViewMonitoringBilling?{payment_status:row.list_payment_status,due:row.due,received:row.received}:{})
}));
const monitoring={clients:monitoringClients,stats:{total:5,online:3,offline:1,unknown:1},
 options:{olts:readOnlyMonitoring?[]:[{id:1,name:'Fixture OLT'}],zones:[{id:1,name:'Sadhona'}],subZones:[{id:2,parent_id:1,name:'South'}],boxes:[{id:3,parent_id:2,name:'Box-04'}],servers:['JOS-R5'],protocols:['pppoe'],types:['PPPoE']},
 f:{q:'',server:'',protocol:'',status:'',zone:'',sub_zone:'',box:'',connection_type:'',olt:''},matching:5,currentPage:1,totalPages:1,
 canOlt:!readOnlyMonitoring,canAccounting:!readOnlyMonitoring,canInternet:!readOnlyMonitoring,canNetworkDetails:!readOnlyMonitoring,canViewAllocatedIp:!readOnlyMonitoring&&!hiddenBillingMonitoring,
 canViewBillingStatus:canViewMonitoringBilling,canPay:!readOnlyMonitoring,canViewPayments:!readOnlyMonitoring,canEditPayment:!readOnlyMonitoring&&!hiddenBillingMonitoring,
 availability:{sessions:true,usage:true,allocations:true}};
const daily={initialCustomer:null,canCreate:true,canApprove:false,canAssignReceiver:true,canEditRemarks:false,
  payments:[{id:90,customer_id:1,customer_name:rows[0].name,client_code:rows[0].client_code,customer_phone:rows[0].phone,
    invoice_id:101,amount:600,applied_amount:500,advance_amount:100,discount_amount:0,monthly_bill:500,
    payment_date:'2026-11-20',payment_method:'cash',balance_due:0,payment_status:'completed',
    approved_at:'2026-11-20',received_by_name:'Fixture Cashier',billing_period:'2026-11'}],
  page:1,pages:1,limit:25,total:1,period:'monthly',periodValue:'2026-11',from:'2026-11-01',to:'2026-11-30',q:'fixture',zones:[],staff:[],
  summary:{received:600,discount:0,transactions:1},due:{due:0},methodTotals:[]};
const printInvoiceId=Number(search.get('invoice_id')||101);
const printRow=rows.find(row=>row.id===printInvoiceId-100);
const printData={invoices:printRow?[{id:printInvoiceId,invoice_number:'JBD-2026-'+printRow.id,amount:printRow.period_amount,
 status:printRow.period_payment_status,issue_date:'2026-11-01',due_date:'2026-11-30',billing_period:'2026-11',
 customer_name:printRow.name,client_code:printRow.client_code,username:printRow.username,phone:printRow.phone,address:'Fixture address',
 package_name:printRow.package_name,payments_json:printRow.period_received?JSON.stringify([{amount:printRow.period_received,discount:0,advance:0,method:'cash',payment_date:'2026-11-08'}]):'[]'}]:[],
 brand:{showLogo:true,logo:'/jupiter-logo.svg',companyName:'JupiterBD',address:'Synthetic print preview',currency:'BDT'},
 canEdit:false,exactInvoice:true};
const routeData=page==='billing'?billing:page==='monitoring'?monitoring:page==='daily'?daily:page==='print'?printData:clients;
