// Called by the existing real local-D1 router record integration suite.
module.exports=async function(db,env,admin,call,parsed,managedId){
 const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
 const vault=require('../app/lib/mikrotik-credentials.server.ts');
 const {encryptRouterPassword:encrypt,decryptRouterPassword:decrypt,routerEndpointCredentialScope:scope}=vault;
 const metadata=await db.prepare('SELECT endpoints_json,created_operation FROM mikrotik_managed_routers WHERE router_id=?').bind(managedId).first();
 const saved=JSON.parse(metadata.endpoints_json);
 for(const mode of ['api','api_ssl','direct_rest','tunnel_rest']){
  assert.match(saved[mode].cipher,/^v2\./);assert.equal(await decrypt(saved[mode].cipher,env.NID_ENCRYPTION_KEY,scope('owner_standalone',managedId,metadata.created_operation,mode)),'fixture-password');
  await assert.rejects(decrypt(saved[mode].cipher,env.NID_ENCRYPTION_KEY,scope('other-tenant',managedId,metadata.created_operation,mode)));
  await assert.rejects(decrypt(saved[mode].cipher,env.NID_ENCRYPTION_KEY,scope('owner_standalone',managedId,null,mode)));
 }
 assert.match(saved.snmp.cipher,/^v1\./,'separate SNMP enrollment cipher contract stays compatible');
 const before=await parsed(call('GET',managedId),200);
 await db.prepare("UPDATE mikrotik_router_connection_modes SET health_status='connected',is_active_route=1,last_checked_at=datetime('now'),latency_ms=2,updated_at='old-config' WHERE router_id=? AND mode_key='direct_rest'").bind(managedId).run();
 const changed={...before,endpoints:structuredClone(before.endpoints),requestId:crypto.randomUUID()};changed.endpoints.direct_rest.password='fixture-updated-rest';changed.endpoints.api_ssl.host='10.46.0.9';changed.endpoints.api_ssl.password='fixture-private-endpoint';
 await parsed(call('PATCH',managedId,changed),200);
 const health=await db.prepare("SELECT health_status,is_active_route,last_checked_at,updated_at FROM mikrotik_router_connection_modes WHERE router_id=? AND mode_key='direct_rest'").bind(managedId).first();
 assert.equal(health.health_status,'not_tested');assert.equal(health.is_active_route,0);assert.equal(health.last_checked_at,null);assert.notEqual(health.updated_at,'old-config');
 const raw=await db.prepare('SELECT endpoints_json FROM mikrotik_managed_routers WHERE router_id=?').bind(managedId).first('endpoints_json'),copied=JSON.parse(raw);copied.direct_rest.cipher=copied.api_ssl.cipher;
 await db.prepare('UPDATE mikrotik_managed_routers SET endpoints_json=? WHERE router_id=?').bind(JSON.stringify(copied),managedId).run();
 const tampered=await parsed(call('GET',managedId),200);await parsed(call('PATCH',managedId,{...tampered,requestId:crypto.randomUUID()}),409);
 await db.prepare('UPDATE mikrotik_managed_routers SET endpoints_json=? WHERE router_id=?').bind(raw,managedId).run();
 // Preserve the real native mode when a legacy inventory row is adopted.
 const legacyCipher=await encrypt('fixture-legacy-api',env.NID_ENCRYPTION_KEY);
 await db.prepare("INSERT INTO erp_mikrotik_routers(name,host,port,username,password_ciphertext,connection_mode,timeout_seconds) VALUES('Legacy plain API','10.46.1.1',8728,'fixture',?,'direct_api',10)").bind(legacyCipher).run();
 const plainId=await db.prepare("SELECT id FROM erp_mikrotik_routers WHERE name='Legacy plain API'").first('id'),plain=await parsed(call('GET',plainId),200);
 assert(plain.endpoints.api.hasSecret);assert.equal(plain.endpoints.api_ssl,undefined);assert.equal(plain.endpoints.api.tlsVerify,false);
 await db.prepare("INSERT INTO erp_mikrotik_routers(name,host,port,username,password_ciphertext,connection_mode,timeout_seconds) VALUES('Placeholder API','10.46.1.2',8728,'fixture','configured','direct_api',10)").run();
 const placeholderId=await db.prepare("SELECT id FROM erp_mikrotik_routers WHERE name='Placeholder API'").first('id');assert.equal((await parsed(call('GET',placeholderId),200)).endpoints.api,undefined,'nonempty placeholders are not usable stored credentials');
 // Exercise the actual legacy Worker handler, substituting only its external
 // RouterOS probe. Saved-credential crypto, inventory/metadata SQL and CAS run live.
 const source=fs.readFileSync('workers/app.ts','utf8'),file=ts.createSourceFile('worker.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const declaration=file.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='handleMikrotikRouters');assert(declaration);
 let probeHook=null,probeCalls=0;
 const auth=require('../app/lib/auth.server.ts'),records=require('../app/lib/mikrotik-legacy-endpoint.server.ts'),collection=require('../app/lib/mikrotik-collection.server.ts');
 const values={...vault,...records,...require('../app/lib/router-connection-evidence.server.ts'),isSameOrigin:auth.isSameOrigin,hasPermission:auth.hasPermission,
  networkIsAdmin:s=>['admin','super_admin'].includes(s.role),networkBranchPopAllowed:async()=>true,
  hardwareAccess:require('../app/lib/hardware-permissions.server.ts').hardwareAccess,hardwareAllowed:require('../app/lib/hardware-permissions.ts').hardwareAllowed,
  tenantForWorkspace:require('../app/lib/mikrotik-workspace.server.ts').tenantForWorkspace,
  collectionKeyPrefix:collection.collectionKeyPrefix,collectionFromForm:require('../app/lib/mikrotik-collection.ts').collectionFromForm,
  validateRouterHost:host=>{const value=host.trim().toLowerCase();assert(vault.routerEndpointHostValid(value));return value;},
  testRouterApi:async()=>{probeCalls++;if(probeHook){const hook=probeHook;probeHook=null;await hook();}return {version:'7.24.5-fixture',boardName:'fixture-board',serial:'FIXTURE-SERIAL'};},
 };
 const handler=new Function(...Object.keys(values),ts.transpileModule(declaration.getText(file),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText+'\nreturn handleMikrotikRouters;')(...Object.values(values));
 // The router suite now loads the original audit DDL; retain compatibility
 // with older minimal fixtures without attempting to add an existing column.
 if(!(await db.prepare("SELECT 1 FROM pragma_table_info('erp_audit_logs') WHERE name='before_json'").first()))
  await db.prepare('ALTER TABLE erp_audit_logs ADD COLUMN before_json TEXT').run();
 const legacy=async payload=>{const form=new FormData();for(const[k,v]of Object.entries(payload))form.set(k,String(v));return handler(new Request('https://erp.example.test/api/mikrotik/routers',{method:'POST',headers:{Origin:'https://erp.example.test'},body:form}),env,admin);};
 const add={op:'save-test',name:'Legacy TLS edit fixture',host:'10.46.2.1',port:8729,username:'fixture-tls',password:'fixture-password-one',timeoutSeconds:10};
 await parsed(legacy(add),200);const id=await db.prepare('SELECT id FROM erp_mikrotik_routers WHERE name=?').bind(add.name).first('id');
 async function endpoint(){const row=await db.prepare('SELECT endpoints_json,created_operation FROM mikrotik_managed_routers WHERE router_id=?').bind(id).first();return {...row,endpoint:JSON.parse(row.endpoints_json).api_ssl};}
 let current=await endpoint();assert.match(current.endpoint.cipher,/^v1\./);assert.equal(current.endpoint.host,add.host);
 const receipt=()=>db.prepare("SELECT status,version,checked_at FROM mikrotik_sync_health WHERE tenant_id='owner_standalone' AND router_id=? AND mode='api_ssl'").bind(id).first();
 assert.equal((await receipt()).status,'verified');assert.equal((await receipt()).version,'7.24.5-fixture');
 await parsed(legacy({...add,password:'fixture-password-two'}),200);current=await endpoint();assert.match(current.endpoint.cipher,/^v2\./);assert.equal(await decrypt(current.endpoint.cipher,env.NID_ENCRYPTION_KEY,scope('owner_standalone',id,current.created_operation,'api_ssl')),'fixture-password-two');
 const edit={op:'edit-api-ssl',id,host:add.host,port:add.port,username:add.username,password:'fixture-password-three'};
 await parsed(legacy(edit),200);current=await endpoint();assert.equal(await decrypt(current.endpoint.cipher,env.NID_ENCRYPTION_KEY,scope('owner_standalone',id,current.created_operation,'api_ssl')),'fixture-password-three');
 const previousCipher=current.endpoint.cipher;
 const beforeRace=await receipt();
 probeHook=()=>db.prepare('UPDATE mikrotik_managed_routers SET revision=revision+1 WHERE router_id=?').bind(id).run();
 await parsed(legacy({...edit,password:'fixture-stale-password'}),409);assert.equal((await endpoint()).endpoint.cipher,previousCipher);
 assert.deepEqual(await receipt(),beforeRace,'A losing credential save cannot advance or replace the successful API-SSL receipt');
 assert.equal(await db.prepare('SELECT password_ciphertext FROM erp_mikrotik_routers WHERE id=?').bind(id).first('password_ciphertext'),previousCipher);
 await parsed(legacy({...edit,host:'10.46.2.2',password:'fixture-moved-password'}),200);assert.equal((await endpoint()).endpoint.host,'10.46.2.2');
 const boundPolicy=require('../app/lib/mikrotik-workspace.ts').legacyPolicy([],false);boundPolicy.ipBinding={enabled:true,cidrs:['10.46.2.0/24']};
 await db.prepare('INSERT INTO mikrotik_sync_policy(tenant_id,router_id,revision,config_json) VALUES(?,?,1,?)').bind('owner_standalone',id,JSON.stringify(boundPolicy)).run();
 let priorProbes=probeCalls;
 await parsed(legacy({...edit,host:'10.47.2.2',password:'fixture-outside-bound-destination'}),400);assert.equal(probeCalls,priorProbes,'opted-in binding rejects changed target before sending credentials');
 boundPolicy.ipBinding={enabled:true,cidrs:['10.47.0.0/16']};await db.prepare('UPDATE mikrotik_sync_policy SET config_json=? WHERE router_id=?').bind(JSON.stringify(boundPolicy),id).run();
 await parsed(legacy({...add,host:'10.46.2.2',password:'fixture-blocked-current-destination'}),400);assert.equal(probeCalls,priorProbes,'legacy existing save-test cannot bypass opted-in destination binding');
 boundPolicy.ipBinding={enabled:false,cidrs:[]};await db.prepare('UPDATE mikrotik_sync_policy SET config_json=? WHERE router_id=?').bind(JSON.stringify(boundPolicy),id).run();
 await parsed(legacy({...edit,host:'10.46.2.2',password:'fixture-unbound-current-destination'}),200);assert.equal(probeCalls,priorProbes+1,'disabled binding permits configured destinations');
 probeHook=()=>db.prepare("UPDATE reseller_wallet_installation SET tenant_id='changed-during-probe'").run();
 await parsed(legacy({...add,name:'Rejected installation race',host:'10.46.3.1'}),409);
 assert.equal(await db.prepare("SELECT COUNT(*) FROM erp_mikrotik_routers WHERE name='Rejected installation race'").first('COUNT(*)'),0);
 await db.prepare("UPDATE reseller_wallet_installation SET tenant_id='owner_standalone'").run();
 await parsed(legacy({op:'archive',id}),200);await parsed(legacy({op:'restore',id}),200);
 assert.equal(await db.prepare('SELECT is_active FROM erp_mikrotik_routers WHERE id=?').bind(id).first('is_active'),1);
 await db.prepare('ALTER TABLE mikrotik_sync_health RENAME TO fixture_saved_health').run();
 try{
  await parsed(legacy({...add,host:'legacy-only.invalid',name:'No optional health table'}),200);
  assert.equal(await db.prepare("SELECT last_test_status FROM erp_mikrotik_routers WHERE name='No optional health table'").first('last_test_status'),'connected');
 }finally{await db.prepare('ALTER TABLE fixture_saved_health RENAME TO mikrotik_sync_health').run();}
 console.log('PASS real D1 credential saves: scoped v2 per mode, placeholder denial, v1 API adoption, no default IP lock, health invalidation, copied-context rejection, actual legacy create/edit canonical synchronization, pre-credential optional binding and stale probe/tenant CAS.');
};
