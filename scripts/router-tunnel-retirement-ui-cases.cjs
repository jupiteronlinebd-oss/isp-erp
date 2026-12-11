const assert=require('node:assert/strict');
const {harness,response,deferred,plain,text}=require('./fixtures/phase1-api-ui.cjs');
const pool={cidr:'10.77.20.0/24',gateway:'10.77.20.1',revision:1};
const config={protocol:'wireguard',endpoint:'vpn.fixture.invalid',port:51820,interfaceName:'fixture-tunnel',managementCidrs:[pool.cidr],serverPublicKey:'A'.repeat(43)+'=',clientCertificate:'',keepalive:25};
const ready=()=>({success:true,routerId:7,pool,mayEdit:true,mayInstall:true,mayManagePool:true,identityConfirmed:true,provider:{available:true,protocols:['wireguard','l2tp','sstp','openvpn'],reason:null,installerTrustReady:true,installerCaFingerprints:['a'.repeat(64)],listeners:[{protocol:'wireguard',endpoint:config.endpoint,port:config.port,serverPublicKey:config.serverPublicKey,serverCaFingerprints:[]}]},profile:{revision:3,config,pool,address:'10.77.20.2',publicKey:'B'.repeat(43)+'=',username:'',secretConfigured:true,state:'server_ready',receipt:{tenantId:'fixture',routerId:7,generation:'12345678-1234-1234-1234-123456789abc',address:'10.77.20.2',protocol:'wireguard',state:'server_ready',checkedAt:new Date().toISOString(),code:'fixture_verified',transports:[]},updatedAt:new Date().toISOString()}});
const button=(h,key)=>h.all(node=>node.props['data-menu-key']==='network-tunnel-'+key)[0];
module.exports=async function retirementUiCases(){
 {
  const view=ready();view.provider.installerTrustReady=false;view.provider.installerCaFingerprints=[];
  const h=harness('tunnel',{routerId:7},()=>response(plain(view)));await h.settle();
  assert.match(text(h.tree),/Public certificate enrollment required/);assert.equal(button(h,'installer').props.disabled,true);
  assert(h.all(node=>node.props['data-field-key']==='tunnel-protocol')[0].props.children.every(option=>!option.props.disabled),'Missing trust never disables a connection-mode choice');
  assert.equal(h.requests.length,1);h.unmount();
 }
 {
  const view=ready();view.profile={...view.profile,state:'prepared',receipt:null,config:{...config,endpoint:'pending.fixture.invalid',serverPublicKey:'B'.repeat(43)+'='}};
  const h=harness('tunnel',{routerId:7},()=>response(plain(view)));await h.settle();
  button(h,'approved-settings').props.onClick();await h.settle();
  assert.equal(h.all(node=>node.props['data-field-key']==='tunnel-endpoint')[0].props.value,config.endpoint);
  assert.equal(h.all(node=>node.props['data-field-key']==='tunnel-server-key')[0].props.value,config.serverPublicKey);
  assert.equal(h.requests.length,1,'Applying public reviewed defaults changes only the form until save');
  h.all(node=>node.props['data-field-key']==='tunnel-protocol')[0].props.onChange({target:{value:'l2tp'}});await h.settle();
  const secret=h.all(node=>node.props['data-field-key']==='tunnel-ipsec-secret')[0];assert(!secret.props.required);assert.equal(secret.props.type,'password');
  assert.match(text(h.tree),/enrolled securely from the approved server/);h.unmount();
 }
 {
  const view={...ready(),identityConfirmed:false,routerOsVersion:null},sent=[];
  const h=harness('tunnel',{routerId:7},request=>{if(!request.options.body)return response(plain(view));sent.push(JSON.parse(request.options.body));return response({...plain(view),installer:{line:'synthetic-nat-bootstrap-ticket',expires:Date.now()+60000}});});
  await h.settle();assert.equal(button(h,'installer').props.disabled,false,'Unknown hardware does not block a scoped NAT bootstrap');assert.match(text(h.tree),/Not confirmed yet/);
  button(h,'installer').props.onClick();await h.settle();assert.deepEqual(sent,[{operation:'installer',revision:3}]);assert(h.all(node=>node.props.value==='synthetic-nat-bootstrap-ticket').length);h.unmount();
 }
 {
  let view={...ready(),identityConfirmed:false,routerOsVersion:null};view.profile={...view.profile,state:'prepared',receipt:null};const sent=[];
  const h=harness('tunnel',{routerId:7},request=>{if(!request.options.body)return response(plain(view));const body=JSON.parse(request.options.body);sent.push(body);view={...view,profile:{...view.profile,config:body.config,revision:4}};return response(plain(view));},{formData:class{get(){return '';}}});
  await h.settle();h.all(node=>node.props['data-field-key']==='tunnel-protocol')[0].props.onChange({target:{value:'openvpn'}});await h.settle();
  const compatibility=h.all(node=>node.props['data-field-key']==='tunnel-openvpn-compatibility')[0],certificate=h.all(node=>node.props['data-field-key']==='tunnel-certificate')[0];
  assert.equal(compatibility.props.required,true);assert.equal(compatibility.props.value,'','No observed version means no fabricated compatibility choice');assert(!certificate.props.required);assert.match(text(h.tree),/password authentication over verified server TLS/);
  assert.match(text(compatibility),/RouterOS v6 & v7.*SHA1/);assert.match(text(compatibility),/RouterOS v7.*SHA256/);
  compatibility.props.onChange({target:{value:'routeros6'}});await h.settle();await h.all(node=>node.type==='form')[1].props.onSubmit({preventDefault(){},currentTarget:{}});await h.settle();
  assert.equal(sent[0].config.openvpnCompatibility,'routeros6');assert.equal(sent[0].config.clientCertificate,'');assert.equal(sent[0].config.serverPublicKey,'');assert(!Object.hasOwn(sent[0],'routerOsVersion'));
  assert.match(text(h.tree),/Not confirmed yet/,'A declared install target never marks hardware observed');
  h.all(node=>node.props['data-field-key']==='tunnel-protocol')[0].props.onChange({target:{value:'sstp'}});await h.settle();assert.equal(h.all(node=>node.props['data-field-key']==='tunnel-openvpn-compatibility').length,0);h.unmount();
 }
 {
  let view=ready();const pending=deferred(),sent=[];
  const h=harness('tunnel',{routerId:7,routerName:'Fixture router'},async request=>{
   if(!request.options.body)return response(plain(view));
   const body=JSON.parse(request.options.body);sent.push(body);
   if(body.operation==='installer'){view={...view,profile:{...view.profile,revision:4}};return response({...plain(view),installer:{line:'synthetic-retirement-ticket',expires:Date.now()+60000}});}
   if(body.operation==='retire')return pending.promise;
   if(body.operation==='status'){assert.equal(body.revision,6);view={...view,profile:{...view.profile,revision:7,state:'retired',receipt:null,retirement:{checkedAt:new Date(Date.now()-3600000).toISOString(),code:'retired_verified'},publicKey:'',secretConfigured:false}};return response(plain(view));}
   if(body.operation==='save'){assert.equal(body.revision,7);assert.equal(body.config.protocol,'sstp');view={...view,profile:{...view.profile,revision:8,state:'prepared',config:body.config,address:'10.77.20.3',secretConfigured:true,retirement:null}};return response(plain(view));}
   assert.fail('Unexpected '+body.operation);
  },{formData:class{get(){return '';}}});
  await h.settle();button(h,'installer').props.onClick();await h.settle();assert(h.all(node=>node.props.value==='synthetic-retirement-ticket').length);
  button(h,'retire').props.onClick();await h.settle();assert.match(text(h.tree),/disconnects the tunnel and immediately invalidates its installer tickets/);assert.match(text(h.tree),/stays reserved until the server verifies/);assert.equal(sent.length,1,'Opening confirmation sends no retirement');assert(!h.all(node=>node.props.value==='synthetic-retirement-ticket').length);
  button(h,'retire-cancel').props.onClick();await h.settle();assert.equal(button(h,'retire-confirm'),undefined);assert.equal(sent.length,1);
  button(h,'retire').props.onClick();await h.settle();const confirm=button(h,'retire-confirm');confirm.props.onClick();confirm.props.onClick();await h.settle();assert.equal(sent.filter(row=>row.operation==='retire').length,1,'Immediate repeat click cannot dispatch twice');assert.deepEqual(sent.at(-1),{operation:'retire',revision:4,confirmDisconnect:true});
  view={...view,profile:{...view.profile,revision:6,state:'retire_unconfirmed',receipt:null}};
  pending.resolve(response({...plain(view),success:false,error:'Retirement not yet verified; address remains reserved.'},503));await h.settle();assert.match(text(h.tree),/Retirement unconfirmed/);assert.equal(button(h,'installer'),undefined);assert.equal(text(button(h,'status')),'Verify retirement');
  button(h,'status').props.onClick();await h.settle();assert.match(text(h.tree),/Released tunnel IP/);assert.match(text(h.tree),/fresh credentials/);assert.equal(button(h,'retire'),undefined);assert.equal(button(h,'installer'),undefined);
  const protocols=h.all(node=>node.props['data-field-key']==='tunnel-protocol')[0];assert.equal(protocols.props.children.length,4);assert(protocols.props.children.every(option=>!option.props.disabled));protocols.props.onChange({target:{value:'sstp'}});await h.settle();
  const form=h.all(node=>node.type==='form')[1];assert.equal(form.props.children.props.disabled,false,'Verified retirement unlocks configuration');await form.props.onSubmit({preventDefault(){},currentTarget:{}});await h.settle();assert.equal(sent.at(-1).operation,'save');assert.equal(button(h,'prepare').props.disabled,false);h.unmount();
 }
 for(const restriction of ['edit','missing','installer','provider']){
  const view=ready();if(restriction==='edit')view.mayEdit=false;if(restriction==='missing'){delete view.mayEdit;delete view.mayInstall;}if(restriction==='installer')view.mayInstall=false;if(restriction==='provider')view.provider={available:false,protocols:[],reason:'No approved server'};
  const h=harness('tunnel',{routerId:7},()=>response(plain(view)));await h.settle();
  if(['edit','missing'].includes(restriction))assert.equal(button(h,'retire'),undefined,restriction+' completely hides retirement');
  else assert.equal(button(h,'retire').props.disabled,restriction==='provider');
  assert.equal(h.requests.length,1);h.unmount();
 }
 {
  const pending=deferred(),view=ready();let requests=0;
  const h=harness('tunnel',{routerId:7},request=>{if(request.options.body){requests++;return pending.promise;}return response({...plain(view),routerId:request.url.endsWith('8')?8:7});});await h.settle();button(h,'retire').props.onClick();await h.settle();button(h,'retire-confirm').props.onClick();await h.settle();const retiring=h.requests.at(-1);
  h.setProps({routerId:8});await h.settle();assert.equal(retiring.options.signal.aborted,true);pending.resolve(response({...view,profile:{...view.profile,state:'retired'}}));await h.settle();assert(!text(h.tree).includes('address released'));assert.equal(requests,1);h.unmount();assert.equal(h.writes(),0);
 }
 console.log('PASS real tunnel component handlers: optional-hardware NAT bootstrap, explicit truthful OpenVPN compatibility/password TLS choice, explicit cancel/confirm disconnect flow, no duplicate retire, ticket erasure, uncertain-response revision refresh, read-only reconciliation, new protocol editing, OFF/missing permission hiding and late-response cancellation.');
};
