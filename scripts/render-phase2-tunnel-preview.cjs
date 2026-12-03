// Actual component output with synthetic read-only HTTP fixtures. The saved
// documents contain no executable script, credential, installer or live action.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {harness,response,plain}=require('./fixtures/phase1-api-ui.cjs');
const {load,h,render,root}=require('./fixtures/phase2-network-ui.cjs');
const pool={cidr:'10.77.20.0/24',gateway:'10.77.20.1',revision:1},at=new Date().toISOString();
const config={protocol:'openvpn',endpoint:'vpn.fixture.invalid',port:1194,interfaceName:'fixture-tunnel',managementCidrs:[pool.cidr],serverPublicKey:'',clientCertificate:'',keepalive:25};
function view(state,scenario){
 const ready=state!=='prepared';
 const listeners=[{protocol:'wireguard',endpoint:'vpn.fixture.invalid',port:51820,serverPublicKey:'A'.repeat(43)+'=',serverCaFingerprints:[]},
  {protocol:'l2tp',endpoint:'vpn.fixture.invalid',port:1701,serverCaFingerprints:[]},
  {protocol:'sstp',endpoint:'vpn.fixture.invalid',port:443,serverCaFingerprints:['b'.repeat(64)]},
  {protocol:'openvpn',endpoint:'vpn.fixture.invalid',port:1194,openvpnCompatibility:'routeros6',auth:'SHA1',allowPasswordTls:true,serverCaFingerprints:['b'.repeat(64)]}];
 const selected=scenario.protocol??'openvpn',c={...config,protocol:selected,port:listeners.find(item=>item.protocol===selected).port,
  serverPublicKey:selected==='wireguard'?'A'.repeat(43)+'=':'',...(selected==='openvpn'&&ready?{openvpnCompatibility:'routeros6'}:{})};
 return {success:true,routerId:7,pool,mayEdit:true,mayInstall:true,mayManagePool:true,identityConfirmed:false,routerOsVersion:null,ipBindingEnabled:false,
  provider:{available:true,protocols:['wireguard','l2tp','sstp','openvpn'],reason:null,installerTrustReady:scenario.trust!==false,installerCaFingerprints:scenario.trust===false?[]:['a'.repeat(64)],listeners},
  profile:{revision:ready?3:1,config:c,pool,address:'10.77.20.2',publicKey:'',username:'',secretConfigured:ready,state,
   receipt:ready?{tenantId:'synthetic-fixture',routerId:7,generation:'12345678-1234-1234-1234-123456789abc',address:'10.77.20.2',protocol:selected,state,checkedAt:at,code:'synthetic_preview_only',transports:[]}:null,updatedAt:at}};
}
(async()=>{
 const scenarios=[
  {name:'setup',file:'phase2-tunnel',state:'prepared',heading:'Initial NAT tunnel setup',detail:'Choose an explicit HMAC profile and optional client certificate. The synthetic approved listener reports legacy SHA1 for v6 or v7. Hardware has not been confirmed; no connection is claimed.'},
  {name:'bootstrap',file:'phase2-tunnel-bootstrap-ready',state:'server_ready',heading:'NAT bootstrap after server verification',detail:'Synthetic server-ready receipt and enrolled public CA fingerprints, unknown hardware. The copied command imports approved CAs before verified HTTPS and VPN TLS. No Agent or public-IP reachability is required.'},
  {name:'trust',file:'phase2-tunnel-certificate-enrollment',state:'prepared',trust:false,heading:'Public certificate enrollment prerequisite',detail:'Synthetic missing public ERP certificate enrollment. Protocol choices remain selectable; an executable connect command is withheld until the approved trust material is verified.'},
  {name:'wireguard',file:'phase2-tunnel-wireguard-public-key',state:'prepared',protocol:'wireguard',heading:'Approved WireGuard public settings',detail:'Synthetic approved endpoint and server public key can populate the form. No server key or address is invented and no private server key is returned.'},
  {name:'l2tp',file:'phase2-tunnel-l2tp-enrollment',state:'prepared',protocol:'l2tp',heading:'Private L2TP shared-secret enrollment',detail:'Leaving the new shared secret blank requests scoped enrollment from the approved host. ERP encrypts the result for the saved router generation; the workspace never receives that secret.'},
  {name:'retirement',file:'phase2-tunnel-retirement',state:'connected',heading:'Explicit tunnel retirement confirmation',detail:'Synthetic connected state. Opening confirmation sends no retirement request; the text explains disconnection and reserved-address handling.'},
 ];
 const {themeVariables}=load('app/components/PublishedUi.tsx'),theme=load('app/lib/ui-catalog.ts').defaultUi().theme;
 for(const preset of theme.presets)for(const mode of ['light','dark']){preset[mode].primary='#0088CC';preset[mode].accent='#7A2382';preset[mode].secondary='#7A2382';}
 const css=['app/styles/theme-tokens.css','app/styles/erp-responsive.css','app/components/router-tunnel-setup.css'].map(file=>fs.readFileSync(path.join(root,file),'utf8')).join('\n');
 const directory=path.join(root,'docs/phase2-network-preview');fs.mkdirSync(directory,{recursive:true});
 for(const scenario of scenarios){
  const fixture=harness('tunnel',{routerId:7,routerName:'Synthetic NAT router'},request=>{assert(!request.options.body,'A preview cannot dispatch an operation');return response(plain(view(scenario.state,scenario)));});
  await fixture.settle();
  if(scenario.name==='retirement'){fixture.all(node=>node.props['data-menu-key']==='network-tunnel-retire')[0].props.onClick();await fixture.settle();}
  assert.equal(fixture.requests.length,1);const markup=fixture.html();
  assert(markup.includes('Not confirmed yet'));if(!scenario.protocol)assert(markup.includes('tunnel-openvpn-compatibility'));assert(!/name="(?:password|ipsecSecret)"[^>]*value="[^"]+"/.test(markup));
  if(scenario.name==='retirement')assert(markup.includes('Confirm disconnect &amp; retire'));
  if(scenario.name==='bootstrap')assert(!/data-menu-key="network-tunnel-installer"[^>]*disabled/.test(markup));
  for(const mode of ['light','dark']){
   const frame=render(h('main',{className:'j-shell tunnel-preview','data-theme':mode,'data-customized':'yes',style:themeVariables(theme,mode)},h('div',{dangerouslySetInnerHTML:{__html:markup}})));
   const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'"><title>'+scenario.heading+' · '+mode+' · synthetic preview</title><style>'+css+
    '\n*{box-sizing:border-box}body{margin:0;background:'+(mode==='dark'?'#101a29':'#edf3f8')+';font:14px/1.5 system-ui,sans-serif}.preview-note{max-width:900px;margin:20px auto;padding:0 22px;color:'+(mode==='dark'?'#d7e5f4':'#334c64')+'}.preview-note h1{font-size:20px;margin:0 0 8px}.preview-note p{margin:6px 0}.tunnel-preview{max-width:900px;margin:0 auto 30px;padding:24px;border-radius:16px;background:var(--jos-paper);color:var(--jos-ink)}@media(max-width:600px){.preview-note{margin-top:14px;padding:0 12px}.tunnel-preview{padding:14px;border-radius:0}}</style><body><header class="preview-note"><h1>'+scenario.heading+' · '+(mode==='dark'?'Dark':'Light')+'</h1><p><strong>Synthetic actual-component preview.</strong> No production data, secrets, executable scripts or network actions. Controls are inert. This render is not browser or native VPN validation.</p><p>'+scenario.detail+'</p></header><div inert>'+frame+'</div></body></html>';
   assert(!/<script\b/i.test(html));assert(!/Bearer |private-key=|synthetic-nat-bootstrap-ticket/.test(html));
   const output=path.join(directory,scenario.file+'-'+mode+'.html');fs.writeFileSync(output,html);console.log('Rendered synthetic '+scenario.name+' '+mode+': '+path.relative(root,output));
  }
  fixture.unmount();
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
