const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const f=require("./fixtures/vpn-node-ui.cjs"),{harness,board,node,report,response,deferred,copy,markup}=f;
const {load}=require("./fixtures/phase2-network-ui.cjs");
const fail=()=>assert.fail("No HTTP request was expected");
const submit={preventDefault(){}};
async function click(w,key){const control=w.key(key);assert(control,"Missing control "+key);control.props.onClick();await w.settle();}
async function change(w,name,value){assert(w.named(name),name);w.named(name).props.onChange({target:{value}});await w.settle();}
async function step(w,key){await click(w,"vpn-node-step-"+key);}
async function post(w,predicate){const form=w.all(item=>item.type==="form"&&predicate(item))[0];assert(form,"Expected form");await form.props.onSubmit(submit);await w.settle();}

(async()=>{
  const initial=board(),html=markup(initial);
  assert.match(html,/Tenant scope/);assert.match(html,/fixture-tenant/);assert.match(html,/value="vpn.fixture.invalid"/);
  assert.match(html,/data-section-key="network-vpn-nodes"/);assert.match(html,/data-erp-style="network.vpn-nodes"/);
  assert.equal((html.match(/type="checkbox"/g)||[]).length,4,"All tunnel protocols are selectable");
  assert.equal((html.match(/type="number"/g)||[]).length,6,"All listener ports are editable");
  assert.equal(markup(board({disabled:["workspace"]})),"","Workspace OFF removes all content");
  const off=markup(board({disabled:["field.publicAddress","protocol.wireguard","section.summary","action.add","action.edit"]}));
  assert.doesNotMatch(off,/name="vpn_node_publicAddress"|vpn_node_protocol_wireguard|vpn_node_port_wireguard|Nodes loaded|data-menu-key="vpn-node-add"|data-menu-key="vpn-node-save"/);
  const readonly=markup(board({mayManage:false}));assert.doesNotMatch(readonly,/data-menu-key="vpn-node-add"|data-menu-key="vpn-node-save"/);assert.match(readonly,/<fieldset disabled=""/);
  const css=fs.readFileSync(path.join(f.root,"app/components/vpn-node-workspace.css"),"utf8");
  const cssBuild=require("esbuild").transformSync(css,{loader:"css",logLevel:"silent"});assert.deepEqual(cssBuild.warnings,[],"CSS parses without ignored declarations");
  assert.match(css,/--erp-text/);assert.match(css,/data-theme=dark/);assert.match(css,/overflow-wrap:anywhere/);

  // New configuration uses only explicit current-tenant values. Turning a
  // protocol OFF removes its port fields; re-enabling keeps the entered value.
  const w=harness(board({page:{nodes:[],tenantId:"fixture-tenant",nextCursor:null}}),request=>{
    const body=JSON.parse(request.options.body);assert.equal(body.operation,"save");assert.equal(body.id,undefined);assert.equal(body.draft.name,"North node");assert.equal(body.draft.allowedPorts.find(p=>p.protocol==="wireguard").port,52999);
    const saved=node({...body.draft});return response({ok:true,...board({page:{nodes:[saved],tenantId:saved.tenantId,nextCursor:null}}),node:saved,selectedNodeId:saved.id});
  });await w.settle();await click(w,"vpn-node-add");
  assert.equal(w.named("vpn_node_vpnEndpoint").props.value,"");assert.equal(w.named("vpn_node_port_wireguard").props.value,"");
  await change(w,"vpn_node_name","North node");await change(w,"vpn_node_vpnEndpoint","vpn.north.fixture.invalid");await change(w,"vpn_node_port_wireguard","52999");
  w.named("vpn_node_protocol_wireguard").props.onChange({target:{checked:false}});await w.settle();assert.equal(w.named("vpn_node_port_wireguard"),undefined);
  w.named("vpn_node_protocol_wireguard").props.onChange({target:{checked:true}});await w.settle();assert.equal(w.named("vpn_node_port_wireguard").props.value,52999);
  await post(w,item=>item.props["data-section-key"]==="vpn-node-details");assert.match(w.text,/Node settings saved/);assert(w.key("vpn-node-enroll"));w.unmount();

  // Exact server errors survive and an unsuccessful save cannot progress.
  const errors=harness(board(),()=>response({ok:false,error:"Controller origin port must match the configured listener."},400));await errors.settle();await change(errors,"vpn_node_name","Changed node");await post(errors,item=>item.props["data-section-key"]==="vpn-node-details");assert.match(errors.text,/Controller origin port must match/);assert.equal(errors.named("vpn_node_name").props.value,"Changed node");errors.unmount();

  // One command per click burst; secrets are not stored in board data and are
  // erased on expiration, policy loss, node switch and a new request.
  const pending=deferred();let commandCalls=0;
  const tickets=harness(board(),request=>{const body=JSON.parse(request.options.body);assert.equal(body.operation,"enrollment");commandCalls++;return pending.promise;});await tickets.settle();await step(tickets,"enrollment");
  const enroll=tickets.key("vpn-node-enroll").props.onClick;enroll();enroll();await tickets.settle();assert.equal(commandCalls,1);
  const oneTimeToken="synthetic-enrollment-token_"+"a".repeat(20);
  pending.resolve(response({ok:true,...board(),enrollmentCommand:{command:"fixture-single-use-token-command",token:oneTimeToken,expiresAt:new Date(Date.now()+30000).toISOString()}}));await tickets.settle();assert.match(tickets.text,/One-time host enrollment/);assert(tickets.all(item=>item.type==="textarea").some(item=>item.props.value==="fixture-single-use-token-command"));
  await click(tickets,"vpn-node-copy-enrollment");assert.deepEqual(tickets.copied,["fixture-single-use-token-command"]);
  assert.equal(tickets.named("vpn_node_enrollment_token").props.type,"password");assert.equal(tickets.named("vpn_node_enrollment_token").props.value,oneTimeToken);await click(tickets,"vpn-node-copy-token");assert.equal(tickets.copied[1],oneTimeToken);
  const timer=[...tickets.timers.values()][0];assert(timer.delay>0);timer.fn();await tickets.settle();assert(!tickets.all(item=>item.type==="textarea").length);assert.equal(tickets.named("vpn_node_enrollment_token"),undefined);assert.match(tickets.text,/command expired/);tickets.unmount();
  for(const kind of ["policy","permission","expired"]){
    const v=harness(board(),()=>response({ok:true,...board(kind==="policy"?{disabled:["action.enrollment"]}:kind==="permission"?{mayManage:false}:{}),enrollmentCommand:{command:"should-never-display",expiresAt:new Date(Date.now()+(kind==="expired"?-1000:30000)).toISOString()}}));await v.settle();await step(v,"enrollment");await click(v,"vpn-node-enroll");assert(!v.html().includes("should-never-display"));if(kind!=="expired")assert.equal(v.key("vpn-node-enroll"),undefined);v.unmount();
  }

  // Renewal sends only the saved node/revision. It preserves the existing
  // configuration and clearly distinguishes the ERP leaf from the host file.
  const enrolled=node({lifecycle:"active",enrollment:{enrolledAt:new Date(Date.now()-86400000).toISOString(),
    certificateExpiresAt:new Date(Date.now()+86400000).toISOString(),certificateSha256:"1".repeat(64),
    certificatePem:"-----BEGIN CERTIFICATE-----\nOLDPUBLICCERTIFICATE\n-----END CERTIFICATE-----\n"}});
  const enrolledBoard=(overrides={})=>board({page:{nodes:[enrolled],tenantId:enrolled.tenantId,nextCursor:null},...overrides});
  const renewalPending=deferred();let renewalCalls=0;
  const renewal=harness(enrolledBoard(),request=>{renewalCalls++;assert.deepEqual(JSON.parse(request.options.body),{operation:"renew_identity",id:enrolled.id,revision:enrolled.revision});return renewalPending.promise;});
  await renewal.settle();await step(renewal,"enrollment");assert(renewal.key("vpn-node-download-identity").props.href.includes("OLDPUBLICCERTIFICATE"));
  const renew=renewal.key("vpn-node-renew-identity").props.onClick;renew();renew();await renewal.settle();assert.equal(renewalCalls,1);assert.match(renewal.text,/Verifying & renewing/);
  const renewed={...enrolled,revision:enrolled.revision+1,enrollment:{...enrolled.enrollment,certificateSha256:"2".repeat(64),
    certificateExpiresAt:new Date(Date.now()+90*86400000).toISOString(),certificatePem:"-----BEGIN CERTIFICATE-----\nNEWPUBLICCERTIFICATE\n-----END CERTIFICATE-----\n"}};
  renewalPending.resolve(response({ok:true,...enrolledBoard({page:{nodes:[renewed],tenantId:renewed.tenantId,nextCursor:null}}),node:renewed,
    identityRenewal:{certificateSha256:renewed.enrollment.certificateSha256,certificateExpiresAt:renewed.enrollment.certificateExpiresAt,hostSnapshotUpdated:false}}));
  await renewal.settle();assert.match(renewal.text,/ERP node identity renewed/);assert.match(renewal.text,/host's saved certificate file was not changed/);
  assert(renewal.key("vpn-node-download-identity").props.href.includes("NEWPUBLICCERTIFICATE"));assert.equal(renewal.key("vpn-node-download-identity").props.download,"vpn-node-"+enrolled.id+"-identity.pem");renewal.unmount();
  for(const hidden of ["section.identity_renewal","action.renew_identity","action.edit"]){
    const view=harness(enrolledBoard({disabled:[hidden]}),fail);await view.settle();await step(view,"enrollment");assert.equal(view.key("vpn-node-renew-identity"),undefined);
    if(hidden==="section.identity_renewal")assert.equal(view.key("vpn-node-download-identity"),undefined);view.unmount();
  }
  for(const hidden of ["action.download_identity","field.controlOrigin"]){const view=harness(enrolledBoard({disabled:[hidden]}),fail);await view.settle();await step(view,"enrollment");assert.equal(view.key("vpn-node-download-identity"),undefined);view.unmount();}
  for(const state of ["disabled","expired"]){const value={...enrolled,...(state==="disabled"?{lifecycle:"disabled"}:{enrollment:{...enrolled.enrollment,certificateExpiresAt:new Date(Date.now()-1000).toISOString()}})};
    const view=harness(enrolledBoard({page:{nodes:[value],tenantId:value.tenantId,nextCursor:null}}),fail);await view.settle();await step(view,"enrollment");assert.equal(view.key("vpn-node-renew-identity").props.disabled,true);if(state==="expired")assert.match(view.text,/This identity has expired/);view.unmount();}
  const renewalFailure=harness(enrolledBoard(),()=>response({ok:false,error:"A fresh signed controller response over verified HTTPS is required to renew this identity."},409));await renewalFailure.settle();await step(renewalFailure,"enrollment");await click(renewalFailure,"vpn-node-renew-identity");assert.match(renewalFailure.text,/fresh signed controller response/);assert(renewalFailure.key("vpn-node-download-identity").props.href.includes("OLDPUBLICCERTIFICATE"));renewalFailure.unmount();

  // Genuine result labels come only from the server's evidence. A successful
  // TCP check never changes UDP to OPEN or implies full protocol acceptance.
  let imported=null;
  const ingress=harness(board(),request=>{const body=JSON.parse(request.options.body);if(body.operation==="import_diagnostic"){imported=body;return response({ok:true,...board(),ingress:report()});}assert.equal(body.operation,"check_ingress");return response({ok:true,...board(),ingress:report()});});await ingress.settle();await step(ingress,"ingress");
  assert.equal(ingress.all(item=>item.props["data-status"]==="UNVERIFIED").length,6);await click(ingress,"vpn-node-check-ingress");assert.equal(ingress.all(item=>item.props["data-status"]==="OPEN").length,3);assert.equal(ingress.all(item=>item.props["data-status"]==="UNVERIFIED").length,3);
  assert.match(ingress.html(),/exact-server-template/);await click(ingress,"vpn-node-copy-firewall");assert.deepEqual(ingress.copied,[report().templates.ociJson]);
  await change(ingress,"vpn_node_diagnostic","{broken");await post(ingress,item=>!item.props["data-section-key"]);assert.equal(imported,null);
  await change(ingress,"vpn_node_diagnostic",'{"password":"private"}');await post(ingress,item=>!item.props["data-section-key"]);assert.equal(imported,null);assert.match(ingress.text,/contains private credentials/);
  await change(ingress,"vpn_node_diagnostic_kind","oci");await change(ingress,"vpn_node_diagnostic",'{"ingressSecurityRules":[]}');await post(ingress,item=>!item.props["data-section-key"]);assert.equal(imported.diagnosticKind,"oci");assert.deepEqual(imported.diagnostic,{ingressSecurityRules:[]});assert.equal(ingress.named("vpn_node_diagnostic").props.value,"");await step(ingress,"activation");assert.match(ingress.text,/Protocol reachability is not yet fully verified/);ingress.unmount();

  // A signed preparation report gives the owner the exact package closure and
  // apply command; host readiness never changes unverified public UDP evidence.
  const selected=node(),planHash="b".repeat(64),directory="/var/lib/fixture-enrollment",argv=["sudo","/usr/bin/python3","-I","-B",directory+"/source/onboard.py","apply","--directory",directory,"--approve-dependency-plan",planHash];
  const hostReport={checkedAt:new Date().toISOString(),report:{kind:"vpn-node-host-preparation",state:"prepared",code:"ready_for_review",directory,dependencyPlanSha256:planHash,packages:[{name:"fixture-vpn-package",version:"1.2.3",architecture:"arm64",sha256:"c".repeat(64),url:"https://packages.fixture.invalid/fixture.deb",bytes:12345,maintainerScripts:{postinst:"d".repeat(64)},units:["usr/lib/systemd/system/fixture.service"],preservedDirectoryDifferenceCount:2}],applyCommand:argv,stages:[{name:"dependencies",ok:true,code:"prepared"}],activated:false,productionTunnelsVerified:false}};
  const controller={health:{checkedAt:new Date().toISOString(),configurationRevision:selected.configurationRevision,configurationSha256:selected.configurationSha256,hostId:selected.hostId,version:"router-tunnel-host-v1",signatureVerified:true,tlsVerified:true,hostReady:true,externalIngressVerified:false,ingressEvidenceSha256:null},protocols:[{protocol:"wireguard",ready:true,code:"verified",listeners:[{transport:"udp",port:13231}],sessions:{active:0,observed:true,basis:"recent-handshake-180s"}}],code:"controller_ready"};
  const reportView=harness(board({ingress:report(),controller,hostReport}),fail);await reportView.settle();await step(reportView,"enrollment");assert.match(reportView.text,/fixture-vpn-package/);assert.match(reportView.text,/https:\/\/packages.fixture.invalid\/fixture.deb/);assert.match(reportView.text,/postinst/);assert.match(reportView.text,/fixture.service/);assert.match(reportView.text,/Existing directory metadata preserved/);
  await click(reportView,"vpn-node-copy-host-apply");assert.equal(reportView.copied[0],argv.map(part=>"'"+part+"'").join(" "));assert.match(reportView.copied[0],new RegExp(planHash));await step(reportView,"ingress");assert.match(reportView.text,/IDENTITY VERIFIED/);assert.match(reportView.text,/Recent handshakes: 0/);assert.equal(reportView.all(item=>item.props["data-protocol"]&&item.props["data-protocol"]==="wireguard").length,1);assert.match(reportView.text,/No verified UDP protocol response/);reportView.unmount();
  const hiddenFields=board({disabled:["field.name","field.vpnEndpoint","field.publicAddress","field.controlOrigin","field.hostId","field.port.wireguard"],ingress:report(),controller,hostReport});
  const hiddenView=harness(hiddenFields,fail);await hiddenView.settle();assert.equal(hiddenView.all(item=>item.props["data-node-id"]).length,1,"Hiding every searchable field does not remove the node itself");assert.doesNotMatch(hiddenView.html(),/East VPN node|vpn.fixture.invalid|control.fixture.invalid|192\.0\.2\.55|fixture-linux/);await step(hiddenView,"ingress");assert.equal(hiddenView.key("vpn-node-copy-firewall"),undefined);assert.equal(hiddenView.all(item=>item.props["data-protocol"]==="wireguard").length,0);assert.doesNotMatch(hiddenView.html(),/UDP 13231|exact-server-template|vpn.fixture.invalid|192\.0\.2\.55/);hiddenView.unmount();

  // A tenant switch aborts an old request, and late completions cannot restore
  // a command or write state after unmount.
  for(const unmount of [false,true]){
    const later=deferred(),v=harness(board(),()=>later.promise);await v.settle();await step(v,"enrollment");v.key("vpn-node-enroll").props.onClick();await v.settle();
    if(unmount)v.unmount();else v.setProps(board({page:{nodes:[],tenantId:"other-fixture-tenant",nextCursor:null}}));await v.settle();assert(v.requests[0].options.signal.aborted);
    later.resolve(response({ok:true,...board(),enrollmentCommand:{command:"late-old-tenant-token",expiresAt:new Date(Date.now()+30000).toISOString()}}));await v.settle();assert.equal(v.writes(),0);assert(!v.html().includes("late-old-tenant-token"));if(!unmount){assert.match(v.text,/other-fixture-tenant/);v.unmount();}
  }
  const wrong=harness(board(),()=>response({ok:true,...board({page:{nodes:[node({tenantId:"other-tenant"})],tenantId:"other-tenant",nextCursor:null}})}));await wrong.settle();await click(wrong,"vpn-node-refresh");assert.match(wrong.text,/does not match the current tenant/);wrong.unmount();

  // Pagination remains unbounded by an artificial browser node count.
  const many=board({page:{nodes:Array.from({length:70},(_,index)=>node({id:"node-"+index,name:"Node "+index})),tenantId:"fixture-tenant",nextCursor:"next-page"}});
  const pages=harness(many,request=>{assert.equal(new URL(request.url,"https://fixture.invalid").searchParams.get("cursor"),"next-page");return response(board({page:{nodes:[node({id:"node-70",name:"Seventy first"})],tenantId:"fixture-tenant",nextCursor:null}}));});await pages.settle();assert.equal(pages.all(item=>item.props["data-node-id"]).length,70);pages.all(item=>item.props.className==="vn-load-more")[0].props.onClick();await pages.settle();assert.equal(pages.all(item=>item.props["data-node-id"]).length,71);await change(pages,"vpn_node_search","Seventy first");assert.equal(pages.all(item=>item.props["data-node-id"]).length,1);pages.unmount();

  const {defaultMenu,destinations}=load("app/lib/ui-catalog.ts"),{networkMenu,menuNodes}=load("app/lib/sidebar-menu.ts"),seed=defaultMenu();
  assert.equal(destinations["network-vpn-nodes"].path,"/network/vpn-nodes");assert.equal(menuNodes(seed).filter(item=>item.key==="network.vpn-nodes").length,1);
  const prior=copy(seed);prior.find(item=>item.key==="nav0.4").children.find(item=>item.key==="nav0.4.devices").children=prior.find(item=>item.key==="nav0.4").children.find(item=>item.key==="nav0.4.devices").children.filter(item=>item.key!=="network.vpn-nodes");
  assert(menuNodes(networkMenu(prior,seed)).some(item=>item.key==="network.vpn-nodes"&&item.visible));
  prior.find(item=>item.key==="nav0.4").visible=false;assert(!menuNodes(networkMenu(prior,seed)).some(item=>item.key==="network.vpn-nodes"&&item.visible));
  const hidden=copy(seed);menuNodes(hidden).find(item=>item.key==="network.vpn-nodes").visible=false;assert.equal(menuNodes(networkMenu(hidden,seed)).find(item=>item.key==="network.vpn-nodes").visible,false);

  // Compile actual browser fixture even on a runner without Chromium.
  assert(f.browserBundle().length>10000);
  if(process.env.VPN_NODE_PREVIEW_DIR){fs.mkdirSync(process.env.VPN_NODE_PREVIEW_DIR,{recursive:true});for(const mode of ["light","dark"])fs.writeFileSync(path.join(process.env.VPN_NODE_PREVIEW_DIR,"vpn-nodes-"+mode+".html"),f.previewDocument(mode));}
  console.log("PASS VPN node UI: actual SSR and handlers, all configurable protocols, tenant scope, exact server errors, strict OFF and role controls, single-use command lifecycle, honest TCP/UDP evidence, JSON import, exact templates, pagination, additive hidden-safe navigation, Light/Dark SSR and browser bundle.");
})().catch(error=>{console.error(error);process.exitCode=1;});
