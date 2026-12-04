#!/usr/bin/env node
/* Real WebCrypto/X.509, OpenSSL chain validation and SQLite initialization races.
 * Ephemeral synthetic keys only; no network or production enrollment. */
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto'),ts=require('typescript');
const {execFileSync}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const ROOT=path.resolve(__dirname,'..'),modules=new Map();let clockOffset=0;
class FixtureDate extends Date{static now(){return Date.now()+clockOffset;}}
function load(file){const full=path.resolve(ROOT,file);if(modules.has(full))return modules.get(full);
 if(path.basename(full)==='auth.server.ts')return {hasPermission:(actor,key)=>actor.permissions.includes('*')||actor.permissions.includes(key)};
 const exports={};modules.set(full,exports);
 const code=ts.transpileModule(fs.readFileSync(full,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(code,{exports,require:name=>name.startsWith('.')?load(path.resolve(path.dirname(full),name+'.ts')):require(name),crypto:crypto.webcrypto,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,Date:FixtureDate,URL,Response,Request,Error,atob,btoa,console},{filename:full});return exports;}
const pki=load('app/lib/vpn-node-pki.server.ts'),registry=load('app/lib/vpn-nodes.server.ts');
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'vpn-node-pki-fixture-'));fs.chmodSync(temporary,0o700);
const openssl=(...args)=>execFileSync('openssl',args,{cwd:temporary,stdio:['ignore','pipe','pipe']});
const write=(name,value)=>{const file=path.join(temporary,name);fs.writeFileSync(file,value,{mode:0o600});return file;};
const pem=name=>fs.readFileSync(path.join(temporary,name),'utf8');
const dbs=[];
function environment(tenant){const sql=new DatabaseSync(':memory:');dbs.push(sql);sql.exec('CREATE TABLE tenant_installation_state(tenant_id TEXT)');sql.prepare('INSERT INTO tenant_installation_state VALUES(?)').run(tenant);
 const migration=fs.readFileSync(path.join(ROOT,'migrations/2026-12-03-vpn-node-authorities.sql'),'utf8');sql.exec(migration);sql.exec(migration);
 let insertAttempts=0;
 const DB={prepare(query){let values=[];const statement={bind(...args){values=args;return statement;},async first(){return sql.prepare(query).get(...values)??null;},async all(){return {success:true,results:sql.prepare(query).all(...values)};},async run(){if(query.startsWith('INSERT OR IGNORE INTO vpn_node_authorities'))insertAttempts++;const result=sql.prepare(query).run(...values);return {success:true,meta:{changes:Number(result.changes)}};}};return statement;}};
 return {sql,env:{DB,CACHE:{},PAYMENT_POLICY_MODE:'central_managed',PAYMENT_POLICY_DB:{},PAYMENT_POLICY_TENANT_ID:tenant,NID_ENCRYPTION_KEY:'f1'.repeat(32)},insertAttempts:()=>insertAttempts};}
const tenant='pki-fixture-tenant',a=environment(tenant),b=environment('different-pki-tenant');
const node={id:'11111111-1111-4111-8111-111111111111',tenantId:tenant,controlOrigin:'https://control.fixture.invalid:8443',configurationSha256:'a'.repeat(64)};
let checks=0;
async function denied(call,status){let caught;try{await call();}catch(error){caught=error;}assert(caught instanceof Response,'Typed failure expected');assert.equal(caught.status,status);const body=await caught.json();assert.equal(typeof body.error,'string');assert(!body.error.includes(a.env.NID_ENCRYPTION_KEY));checks++;}
function csr(name,{san='DNS:control.fixture.invalid',key='rsa3072.key',hash='-sha256',extensions=[]}={}){
 openssl('req','-new','-key',key,hash,'-subj','/CN=Ignored untrusted request name','-addext','subjectAltName='+san,...extensions.flatMap(value=>['-addext',value]),'-out',name+'.csr.pem');return pem(name+'.csr.pem');}
async function main(){
 openssl('genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:3072','-out','rsa3072.key');
 openssl('genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out','rsa2048.key');
 openssl('genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:3072','-pkeyopt','rsa_keygen_pubexp:3','-out','rsa-exponent3.key');
 openssl('genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-out','ec.key');
 const good=csr('valid');const validated=await pki.validateVpnControllerCsr(node,good);assert.equal(validated.hostname,'control.fixture.invalid');
 for(const [name,options] of [['wrong-name',{san:'DNS:another.fixture.invalid'}],['wildcard',{san:'DNS:*.fixture.invalid'}],['extra-name',{san:'DNS:control.fixture.invalid,DNS:another.fixture.invalid'}],['uri-only',{san:'URI:https://control.fixture.invalid'}],['mixed-uri',{san:'DNS:control.fixture.invalid,URI:urn:untrusted'}],['ca-request',{extensions:['basicConstraints=critical,CA:TRUE']}],['unknown-extension',{extensions:['1.2.3.4=ASN1:UTF8String:unapproved']}],['weak-rsa',{key:'rsa2048.key'}],['wrong-exponent',{key:'rsa-exponent3.key'}],['ec-request',{key:'ec.key'}],['weak-signature',{hash:'-sha1'}]])await denied(()=>pki.validateVpnControllerCsr(node,csr(name,options)),400);
 const tampered=openssl('req','-in','valid.csr.pem','-outform','DER');tampered[tampered.length-1]^=1;
 const damaged='-----BEGIN CERTIFICATE REQUEST-----\n'+tampered.toString('base64').match(/.{1,64}/g).join('\n')+'\n-----END CERTIFICATE REQUEST-----\n';
 for(const bad of [damaged,good+'\n'+pem('rsa3072.key'),'not a CSR','x'.repeat(16385),null])await denied(()=>pki.issueVpnNodeIdentity(a.env,node,bad),400);
 assert.equal(a.sql.prepare('SELECT COUNT(*) count FROM vpn_node_authorities').get().count,0,'Invalid CSRs cannot initialize a CA');
 await denied(()=>pki.issueVpnNodeIdentity(a.env,{...node,tenantId:'different-pki-tenant'},good),403);
 // Both concurrent requests see an absent CA before generation. Actual SQLite
 // INSERT OR IGNORE selects a single authority without overwriting its key.
 const [issued,concurrent]=await Promise.all([pki.issueVpnNodeIdentity(a.env,node,good),pki.issueVpnNodeIdentity(a.env,{...node,id:'22222222-2222-4222-8222-222222222222'},good)]);
 assert.equal(a.insertAttempts(),2);assert.equal(a.sql.prepare('SELECT COUNT(*) count FROM vpn_node_authorities').get().count,1);
 assert.equal(issued.caPem,concurrent.caPem);assert.notEqual(issued.certificateSha256,concurrent.certificateSha256);
 write('issued.pem',issued.certificatePem);write('issuer.pem',issued.caPem);
 assert.match(openssl('verify','-CAfile','issuer.pem','-verify_hostname','control.fixture.invalid','-purpose','sslserver','issued.pem').toString(),/OK/);
 assert.throws(()=>openssl('verify','-CAfile','issuer.pem','-verify_hostname','another.fixture.invalid','issued.pem'));
 const leaf=new crypto.X509Certificate(issued.certificatePem),ca=new crypto.X509Certificate(issued.caPem);
 const privatePublic=crypto.createPublicKey(pem('rsa3072.key')).export({type:'spki',format:'der'});
 assert(leaf.publicKey.export({type:'spki',format:'der'}).equals(privatePublic),'Issued key exactly matches the verified CSR key');
 assert(leaf.verify(ca.publicKey));assert.equal(leaf.ca,false);assert.equal(ca.ca,true);
 assert.equal(leaf.checkHost('control.fixture.invalid'),'control.fixture.invalid');assert.equal(leaf.checkHost('another.fixture.invalid'),undefined);
 assert.match(leaf.subjectAltName,/DNS:control\.fixture\.invalid/);assert(leaf.subjectAltName.includes('urn:erp:vpn:'+tenant+':'+node.id+':'+node.configurationSha256));
 assert(!leaf.subject.includes('Ignored'));assert(leaf.subject.includes(node.id));
 assert.equal(issued.csrSha256,crypto.createHash('sha256').update(openssl('req','-in','valid.csr.pem','-outform','DER')).digest('hex'));
 assert.equal(issued.certificateSha256,crypto.createHash('sha256').update(leaf.raw).digest('hex'));
 assert.equal(issued.caSha256,crypto.createHash('sha256').update(ca.raw).digest('hex'));
 assert.equal(issued.certificateExpiresAt,new Date(leaf.validTo).toISOString());assert(Date.parse(leaf.validTo)-Date.now()<=90*86400000);
 const caText=openssl('x509','-in','issuer.pem','-text','-noout').toString();assert.match(caText,/CA:TRUE, pathlen:0/);assert.match(caText,/Certificate Sign, CRL Sign/);
 const row=a.sql.prepare('SELECT * FROM vpn_node_authorities').get();assert.match(row.private_key_ciphertext,/^vpn1\./);assert(!row.private_key_ciphertext.includes('PRIVATE KEY'));
 const key=await registry.openVpnSecret(a.env,tenant,'authority','tenant-ca',row.private_key_ciphertext);
 const caPrivate=crypto.createPrivateKey({key:Buffer.from(key,'base64url'),format:'der',type:'pkcs8'});
 assert(crypto.createPublicKey(caPrivate).export({type:'spki',format:'der'}).equals(ca.publicKey.export({type:'spki',format:'der'})));
 await denied(()=>registry.openVpnSecret(a.env,tenant,'other-resource','tenant-ca',row.private_key_ciphertext),503);
 await denied(()=>registry.openVpnSecret(a.env,tenant,'authority','other-purpose',row.private_key_ciphertext),503);
 await denied(()=>registry.openVpnSecret(b.env,'different-pki-tenant','authority','tenant-ca',row.private_key_ciphertext),503);
 const foreign=await pki.issueVpnNodeIdentity(b.env,{...node,tenantId:'different-pki-tenant'},good);assert.notEqual(foreign.caSha256,issued.caSha256);
 const foreignRow=b.sql.prepare('SELECT * FROM vpn_node_authorities').get();
 b.sql.prepare('UPDATE vpn_node_authorities SET certificate_pem=?,certificate_sha256=?,private_key_ciphertext=?,not_after_ms=?').run(row.certificate_pem,row.certificate_sha256,row.private_key_ciphertext,row.not_after_ms);
 await denied(()=>pki.issueVpnNodeIdentity(b.env,{...node,tenantId:'different-pki-tenant'},good),503);
 b.sql.prepare('UPDATE vpn_node_authorities SET certificate_pem=?,certificate_sha256=?,private_key_ciphertext=?,not_after_ms=?').run(foreignRow.certificate_pem,foreignRow.certificate_sha256,foreignRow.private_key_ciphertext,foreignRow.not_after_ms);
 a.sql.prepare('UPDATE vpn_node_authorities SET certificate_sha256=?').run('0'.repeat(64));await denied(()=>pki.issueVpnNodeIdentity(a.env,node,good),503);
 a.sql.prepare('UPDATE vpn_node_authorities SET certificate_sha256=?').run(row.certificate_sha256);
 const foreignKey=await registry.openVpnSecret(b.env,'different-pki-tenant','authority','tenant-ca',foreignRow.private_key_ciphertext);
 const wrongKeyCipher=await registry.sealVpnSecret(a.env,tenant,'authority','tenant-ca',foreignKey);
 a.sql.prepare('UPDATE vpn_node_authorities SET private_key_ciphertext=?').run(wrongKeyCipher);await denied(()=>pki.issueVpnNodeIdentity(a.env,node,good),503);
 a.sql.prepare('UPDATE vpn_node_authorities SET private_key_ciphertext=?').run(row.private_key_ciphertext);
 clockOffset=6*365*86400000;await denied(()=>pki.issueVpnNodeIdentity(a.env,node,good),503);clockOffset=0;
 const signing=await pki.createVpnNodeRequestKey();const requestPrivate=await crypto.webcrypto.subtle.importKey('pkcs8',Buffer.from(signing.requestPrivateKeyPkcs8,'base64url'),{name:'Ed25519'},false,['sign']);
 const requestPublic=await crypto.webcrypto.subtle.importKey('raw',Buffer.from(signing.requestPublicKey,'base64url'),{name:'Ed25519'},false,['verify']);const proof=crypto.randomBytes(32);
 assert(await crypto.webcrypto.subtle.verify('Ed25519',requestPublic,await crypto.webcrypto.subtle.sign('Ed25519',requestPrivate,proof),proof));
 assert(!Object.keys(issued).some(name=>/private|secret|token/i.test(name)));
 console.log(`VPN node PKI tests passed: ${checks} typed negative boundaries, actual OpenSSL chain/SAN/key verification, independent encrypted tenant CAs and concurrent SQLite initialization.`);
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{for(const db of dbs)db.close();fs.rmSync(temporary,{recursive:true,force:true});});
