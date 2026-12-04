#!/usr/bin/env node
/* Actual SQLite transactions and WebCrypto; entirely offline synthetic data. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');
const ts = require('typescript');
const ROOT = path.resolve(__dirname, '..');
const modules = new Map();
function load(file) {
  const full = path.resolve(ROOT, file);
  if (modules.has(full)) return modules.get(full);
  if (path.basename(full)==='auth.server.ts') return {hasPermission: (s, p) => s.permissions.includes('*') || s.permissions.includes(p)};
  const exports = {};
  modules.set(full, exports);
  const compiled = ts.transpileModule(fs.readFileSync(full, 'utf8'), {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS}}).outputText;
  vm.runInNewContext(compiled, {exports, crypto: crypto.webcrypto, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, Date, URL, Response, Request, atob, btoa, console,
    require: name => {assert(name.startsWith('.'), 'Only local modules in registry fixture');return load(path.resolve(path.dirname(full), name + '.ts'));}}, {filename: full});
  return exports;
}
const registry = load('app/lib/vpn-nodes.server.ts');
const admin = {staffId: 1, role: 'admin', permissions: ['network.manage'], name: 'Synthetic administrator', email: 'admin@fixture.invalid'};
const sql = new DatabaseSync(':memory:');
sql.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);
  INSERT INTO staff VALUES(1,'admin',1),(2,'staff',1),(3,'super_admin',1),(4,'admin',0);
  CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);CREATE TABLE staff_branch_scopes(staff_id INTEGER);
  CREATE TABLE tenant_installation_state(tenant_id TEXT);INSERT INTO tenant_installation_state VALUES('fixture-tenant');
  CREATE TABLE erp_audit_logs(actor_staff_id INTEGER REFERENCES staff(id),action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);`);
const migration = fs.readFileSync(path.join(ROOT, 'migrations/2026-12-03-vpn-node-registry.sql'), 'utf8');
sql.exec(migration);sql.exec(migration);
let beforeBatch = null;
const DB = {
  prepare(query) {
    let values = [];
    const prepared = {bind(...v) {values = v;return prepared;},
      async first(column) {const row = sql.prepare(query).get(...values) ?? null;return column ? row?.[column] ?? null : row;},
      async all() {return {success: true, results: sql.prepare(query).all(...values)};},
      execute() {const result = sql.prepare(query).run(...values);return {success: true, results: [], meta: {changes: Number(result.changes)}};},
      async run() {return prepared.execute();}};
    return prepared;
  },
  async batch(statements) {if(beforeBatch){const apply = beforeBatch;beforeBatch=null;apply();}sql.exec('BEGIN');try {const results = statements.map(s => s.execute());sql.exec('COMMIT');return results;} catch (error) {sql.exec('ROLLBACK');throw error;}},
};
const env = {DB, CACHE: {}, PAYMENT_POLICY_MODE: 'central_managed', PAYMENT_POLICY_DB: {}, PAYMENT_POLICY_TENANT_ID: 'fixture-tenant', NID_ENCRYPTION_KEY: 'ab'.repeat(32)};
const fixture = (index = 1) => ({name: 'Synthetic VPN ' + index, vpnEndpoint: `vpn-${index}.fixture.invalid`, publicAddress: `8.8.4.${index}`,
  controlOrigin: `https://control-${index}.fixture.invalid:8443`, controlPort: 8443, hostId: 'fixture-host-' + index, namespace: 'jrt-fixture-' + index,
  subnetCidr: '10.40.1.0/24', gateway: '10.40.1.1', allowedPorts: [
    {protocol: 'wireguard', transport: 'udp', port: 51820}, {protocol: 'l2tp_ike', transport: 'udp', port: 500}, {protocol: 'l2tp_nat_t', transport: 'udp', port: 4500},
    {protocol: 'sstp', transport: 'tcp', port: 443}, {protocol: 'openvpn', transport: 'tcp', port: 1194}, {protocol: 'controller', transport: 'tcp', port: 8443}]});
const draft = node => Object.fromEntries(Object.keys(fixture()).map(key => [key, node[key]]));
const edit = (node, fields) => ({...draft(node), ...fields, id: node.id, revision: node.revision});
const count = table => Number(sql.prepare('SELECT count(*) count FROM ' + table).get().count);
let assertions = 0;
async function denied(call, status) {
  let result;try {await call();} catch (error) {result = error;}
  assert(result instanceof Response, 'Expected typed response rejection');assert.equal(result.status, status);
  const body = await result.json();assert.equal(body.success, false);assert.equal(typeof body.error, 'string');assert(!body.error.includes(env.NID_ENCRYPTION_KEY));assertions++;
}
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const b64 = value => Buffer.from(value).toString('base64url');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-node-registry-fixture-'));
fs.chmodSync(temporary, 0o700);
function openssl(...args) {return execFileSync('openssl', args, {cwd: temporary, stdio: ['ignore', 'pipe', 'pipe']});}
openssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '2', '-subj', '/CN=Registry fixture CA', '-keyout', 'ca.key', '-out', 'ca.pem');
openssl('req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-subj', '/CN=control-1.fixture.invalid', '-keyout', 'host.key', '-out', 'host.csr.pem');
openssl('x509', '-req', '-in', 'host.csr.pem', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '1', '-out', 'host.pem');
const caPem = fs.readFileSync(path.join(temporary, 'ca.pem'), 'utf8'), csrPem = fs.readFileSync(path.join(temporary, 'host.csr.pem'), 'utf8'), certificatePem = fs.readFileSync(path.join(temporary, 'host.pem'), 'utf8');
async function material() {
  const request = await crypto.webcrypto.subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify']);
  const response = await crypto.webcrypto.subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify']);
  const enrollment = {enrolledAt: new Date().toISOString(), requestKeyId: 'request-fixture', requestPublicKey: b64(await crypto.webcrypto.subtle.exportKey('raw', request.publicKey)),
    responseKeyId: 'response-fixture', responsePublicKey: b64(await crypto.webcrypto.subtle.exportKey('raw', response.publicKey)), wireguardPublicKey: crypto.randomBytes(32).toString('base64'),
    csrPem, csrSha256: sha(openssl('req', '-in', 'host.csr.pem', '-outform', 'DER')), certificatePem, certificateSha256: new crypto.X509Certificate(certificatePem).fingerprint256.replaceAll(':', '').toLowerCase(),
    caPem, caSha256: new crypto.X509Certificate(caPem).fingerprint256.replaceAll(':', '').toLowerCase(), certificateExpiresAt: new Date(new crypto.X509Certificate(certificatePem).validTo).toISOString()};
  const secrets = {requestPrivateKeyPkcs8: b64(await crypto.webcrypto.subtle.exportKey('pkcs8', request.privateKey)), requestKeyId: enrollment.requestKeyId,
    responsePublicKey: enrollment.responsePublicKey, responseKeyId: enrollment.responseKeyId, controlCaCertificatePem: caPem};
  return {enrollment, secrets};
}
async function main() {
  for (const actor of [null, {...admin, role: 'staff', staffId: 2}, {...admin, permissions: []}, {...admin, staffId: 4}, {...admin, role: 'super_admin'}])
    await denied(() => registry.listVpnNodes(env, actor), 403);
  for(const table of ['enterprise_staff_scopes','staff_branch_scopes']) {
    sql.exec('INSERT INTO '+table+' VALUES(1)');await denied(() => registry.listVpnNodes(env,admin),403);sql.exec('DELETE FROM '+table);
  }
  await denied(() => registry.listVpnNodes({...env, PAYMENT_POLICY_TENANT_ID: 'foreign-tenant'}, admin), 403);
  await denied(() => registry.listVpnNodes({...env, PAYMENT_POLICY_DB: DB}, admin), 503);
  await denied(() => registry.saveVpnNode(env, admin, {...fixture(), tenantId: 'foreign-tenant'}), 403);
  for (const publicAddress of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '100.64.0.1', '192.0.2.1', '198.18.0.1', '203.0.113.8', '224.0.0.1', '008.8.4.1'])
    await denied(() => registry.saveVpnNode(env, admin, {...fixture(), publicAddress}), 400);
  for (const invalid of [{namespace: 'default'}, {subnetCidr: '10.40.1.7/24'}, {gateway: '10.40.1.0'}, {controlOrigin: 'http://control.fixture.invalid:8443'},
    {controlOrigin: 'https://control.fixture.invalid:443'}, {name: 'bad\nname'}, {secret: 'not-a-public-field'}, {allowedPorts: [{protocol: 'controller', transport: 'udp', port: 8443}]},
    {allowedPorts: fixture().allowedPorts.filter(p => p.protocol !== 'l2tp_nat_t')}, {allowedPorts: fixture().allowedPorts.map(p => p.protocol === 'controller' ? {...p, port: 443} : p)}])
    await denied(() => registry.saveVpnNode(env, admin, {...fixture(), ...invalid}), 400);
  await denied(() => registry.saveVpnNode(env, admin, {...fixture(), allowedPorts: [{protocol:'controller',transport:'tcp',port:8443}]}),400);
  await denied(() => registry.saveVpnNode(env, admin, {...fixture(), allowedPorts: fixture().allowedPorts.map(p => p.protocol==='l2tp_ike'?{...p,port:501}:p)}),400);
  let node = await registry.saveVpnNode(env, admin, fixture());assert.equal(node.revision, 1);assert.equal(node.configurationRevision, 1);assert.equal(node.lifecycle, 'draft');
  assert.equal(count('vpn_node_port_claims'), 12);assert.equal(count('vpn_node_network_claims'), 2);assert.equal(count('erp_audit_logs'), 1);
  const start = {nodes: count('vpn_nodes'), audit: count('erp_audit_logs'), ports: count('vpn_node_port_claims')};
  const otherPorts = fixture(2).allowedPorts.filter(p => !p.protocol.startsWith('l2tp_')).map(p => ({...p, port: p.port + 10}));
  for (const conflict of [{...fixture(2), hostId: node.hostId}, {...fixture(2), publicAddress: node.publicAddress},
    {...fixture(2), hostId: node.hostId, allowedPorts: otherPorts, controlPort: 8453, controlOrigin: 'https://control-2.fixture.invalid:8453'},
    {...fixture(2), publicAddress: node.publicAddress, namespace: 'jrt-other', allowedPorts: otherPorts, controlPort: 8453, controlOrigin: 'https://control-2.fixture.invalid:8453'}])
    await denied(() => registry.saveVpnNode(env, admin, conflict), 409);
  assert.equal(count('vpn_nodes'), start.nodes);assert.equal(count('erp_audit_logs'), start.audit);assert.equal(count('vpn_node_port_claims'), start.ports);
  const original = node;
  node = await registry.saveVpnNode(env, admin, edit(node, {name: 'Renamed'}));assert.equal(node.configurationSha256, original.configurationSha256);assert.equal(node.configurationRevision, 1);
  await denied(() => registry.saveVpnNode(env, admin, edit(original, {name: 'Stale overwrite'})), 409);
  const races = await Promise.allSettled([registry.saveVpnNode(env, admin, edit(node, {name: 'Winner A'})), registry.saveVpnNode(env, admin, edit(node, {name: 'Winner B'}))]);
  assert.equal(races.filter(r => r.status === 'fulfilled').length, 1);assert.equal(races.find(r => r.status === 'rejected').reason.status, 409);node = await registry.loadVpnNodePublic(env, admin, node.id);
  sql.exec("CREATE TRIGGER synthetic_audit_failure BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'offline audit failure'); END;");
  await denied(() => registry.saveVpnNode(env, admin, fixture(3)), 503);assert.equal(count('vpn_nodes'), 1);sql.exec('DROP TRIGGER synthetic_audit_failure');
  // A row from another tenant can never be loaded even by a current super admin.
  const foreignId = crypto.randomUUID();sql.prepare('INSERT INTO vpn_nodes SELECT ?,?,config_json,host_id,public_address,lifecycle,revision,configuration_revision,configuration_sha256,enrollment_json,health_json,secrets_ciphertext,change_id,created_at_ms,updated_at_ms,updated_by FROM vpn_nodes WHERE id=?').run('foreign-tenant', foreignId, node.id);
  await denied(() => registry.loadVpnNodePublic(env, {...admin, staffId: 3, role: 'super_admin'}, foreignId), 404);
  await denied(() => registry.loadVpnNodePrivate(env, 'foreign-tenant', foreignId), 403);
  assert((await registry.listVpnNodes(env, admin)).nodes.every(n => n.tenantId === 'fixture-tenant'));
  const sealed = await registry.sealVpnSecret(env, node.tenantId, node.id, 'fixture-purpose', 'PRIVATE_FIXTURE_বাংলা');
  assert(!sealed.includes('PRIVATE_FIXTURE'));assert.equal(await registry.openVpnSecret(env, node.tenantId, node.id, 'fixture-purpose', sealed), 'PRIVATE_FIXTURE_বাংলা');
  await denied(() => registry.openVpnSecret(env, node.tenantId, crypto.randomUUID(), 'fixture-purpose', sealed), 503);
  await denied(() => registry.openVpnSecret(env, node.tenantId, node.id, 'different-purpose', sealed), 503);
  await denied(() => registry.openVpnSecret(env, 'foreign-tenant', node.id, 'fixture-purpose', sealed), 403);
  await denied(() => registry.openVpnSecret({...env, NID_ENCRYPTION_KEY: 'cd'.repeat(32)}, node.tenantId, node.id, 'fixture-purpose', sealed), 503);
  const grantA = await registry.issueVpnNodeEnrollmentGrant(env, admin, node.id, node.revision);
  const storedA = sql.prepare('SELECT * FROM vpn_node_enrollment_grants WHERE id=?').get(grantA.grantId);assert.equal(storedA.token_hash, sha(grantA.token));assert.equal(storedA.expires_at_ms - storedA.created_at_ms, 900000);
  assert(!JSON.stringify(storedA).includes(grantA.token));assert(!JSON.stringify(grantA.node).includes(grantA.token));
  await denied(() => registry.readVpnNodeEnrollmentGrant(env, node.id, grantA.token, node.revision), 409);
  await denied(() => registry.readVpnNodeEnrollmentGrant({...env, PAYMENT_POLICY_TENANT_ID: 'foreign-tenant'}, node.id, grantA.token, grantA.revision), 403);
  const grantB = await registry.issueVpnNodeEnrollmentGrant(env, admin, node.id, grantA.revision);
  await denied(() => registry.readVpnNodeEnrollmentGrant(env, node.id, grantA.token, grantA.revision), 409);
  sql.prepare('UPDATE vpn_node_enrollment_grants SET expires_at_ms=? WHERE id=?').run(Date.now() - 1, grantB.grantId);
  await denied(() => registry.readVpnNodeEnrollmentGrant(env, node.id, grantB.token, grantB.revision), 409);
  const grant = await registry.issueVpnNodeEnrollmentGrant(env, admin, node.id, grantB.revision);
  const first = await material(), other = await material();
  for(const mutation of ["UPDATE staff SET is_active=0 WHERE id=1", "UPDATE staff SET role='staff' WHERE id=1", 'INSERT INTO enterprise_staff_scopes VALUES(1)', 'INSERT INTO staff_branch_scopes VALUES(1)']) {
    sql.exec(mutation);await denied(() => registry.readVpnNodeEnrollmentGrant(env,node.id,grant.token,grant.revision),409);
    sql.exec("UPDATE staff SET is_active=1,role='admin' WHERE id=1;DELETE FROM enterprise_staff_scopes;DELETE FROM staff_branch_scopes;");
  }
  beforeBatch = () => sql.exec('INSERT INTO enterprise_staff_scopes VALUES(1)');
  await denied(() => registry.completeVpnNodeEnrollment(env,node.id,grant.token,grant.revision,first.enrollment,first.secrets),409);
  assert.equal(sql.prepare('SELECT consumed_at_ms FROM vpn_node_enrollment_grants WHERE id=?').get(grant.grantId).consumed_at_ms,null);
  assert.equal(sql.prepare('SELECT enrollment_json FROM vpn_nodes WHERE id=?').get(node.id).enrollment_json,null);
  sql.exec('DELETE FROM enterprise_staff_scopes');
  await denied(() => registry.completeVpnNodeEnrollment(env, node.id, grant.token, grant.revision, {...first.enrollment, certificateSha256: 'f'.repeat(64)}, first.secrets), 400);
  await denied(() => registry.completeVpnNodeEnrollment(env, node.id, grant.token, grant.revision, first.enrollment, {...first.secrets, requestPrivateKeyPkcs8: other.secrets.requestPrivateKeyPkcs8}), 400);
  assert.equal(sql.prepare('SELECT consumed_at_ms FROM vpn_node_enrollment_grants WHERE id=?').get(grant.grantId).consumed_at_ms, null);
  const enrollRaces = await Promise.allSettled([registry.completeVpnNodeEnrollment(env, node.id, grant.token, grant.revision, first.enrollment, first.secrets), registry.completeVpnNodeEnrollment(env, node.id, grant.token, grant.revision, other.enrollment, other.secrets)]);
  assert.equal(enrollRaces.filter(r => r.status === 'fulfilled').length, 1);assert.equal(enrollRaces.find(r => r.status === 'rejected').reason.status, 409);
  node = await registry.loadVpnNodePublic(env, admin, node.id);assert.equal(node.revision, grant.revision + 1);assert.equal(node.lifecycle, 'enrolling');
  await denied(() => registry.completeVpnNodeEnrollment(env, node.id, grant.token, grant.revision, first.enrollment, first.secrets), 409);
  const privateNode = await registry.loadVpnNodePrivate(env, node.tenantId, node.id);
  assert.equal(privateNode.secrets.requestKeyId, node.enrollment.requestKeyId);
  const ciphertext = sql.prepare('SELECT secrets_ciphertext FROM vpn_nodes WHERE id=?').get(node.id).secrets_ciphertext;
  for (const output of [JSON.stringify(node), ciphertext, JSON.stringify(sql.prepare('SELECT * FROM erp_audit_logs').all())])
    for (const hidden of [grant.token, first.secrets.requestPrivateKeyPkcs8, other.secrets.requestPrivateKeyPkcs8, env.NID_ENCRYPTION_KEY]) assert(!output.includes(hidden));
  await denied(() => registry.activateVpnNode(env, admin, node.id, node.revision), 409);
  const healthy = () => ({checkedAt: new Date().toISOString(), configurationRevision: node.configurationRevision, configurationSha256: node.configurationSha256, hostId: node.hostId, version: 'fixture-1', signatureVerified: true, tlsVerified: true, hostReady: true, externalIngressVerified: false, ingressEvidenceSha256: null});
  for (const invalid of [{configurationRevision: 9000}, {configurationSha256: 'a'.repeat(64)}, {hostId: 'another-host'}, {externalIngressVerified: true}, {checkedAt: new Date(Date.now() - 180000).toISOString()}, {checkedAt: new Date(Date.now() + 60000).toISOString()}])
    await denied(() => registry.recordVpnNodeHealth(env, admin, node.id, node.revision, {...healthy(), ...invalid}), 400);
  node = await registry.recordVpnNodeHealth(env, admin, node.id, node.revision, {...healthy(), tlsVerified: false});assert.equal(node.lifecycle, 'enrolling');
  await denied(() => registry.activateVpnNode(env, admin, node.id, node.revision), 409);
  node = await registry.recordVpnNodeHealth(env, admin, node.id, node.revision, healthy());assert.equal(node.lifecycle, 'verified');
  node = await registry.activateVpnNode(env, admin, node.id, node.revision);assert.equal(node.lifecycle, 'active');assert.equal(node.health.externalIngressVerified, false);
  await denied(() => registry.issueVpnNodeEnrollmentGrant(env, admin, node.id, node.revision), 409);
  await denied(() => registry.saveVpnNode(env, admin, edit(node, {subnetCidr: '10.40.2.0/24', gateway: '10.40.2.1'})), 409);
  node = await registry.disableVpnNode(env, admin, node.id, node.revision);assert.equal(node.lifecycle, 'disabled');
  await denied(() => registry.recordVpnNodeHealth(env, admin, node.id, node.revision, healthy()), 409);
  const disabledClaims = count('vpn_node_port_claims');node = await registry.saveVpnNode(env, admin, edit(node, {subnetCidr: '10.40.2.0/24', gateway: '10.40.2.1'}));
  assert.equal(node.configurationRevision, 2);assert.equal(node.lifecycle, 'draft');assert.equal(node.enrollment, null);assert.equal(node.health, null);assert.equal((await registry.loadVpnNodePrivate(env, node.tenantId, node.id)).secrets, null);
  assert.equal(count('vpn_node_port_claims'), disabledClaims);assert.equal(count('vpn_node_network_claims'), 4, 'Earlier networks remain reserved');
  const revoke = await registry.issueVpnNodeEnrollmentGrant(env, admin, node.id, node.revision);node = await registry.disableVpnNode(env, admin, node.id, revoke.revision);
  await denied(() => registry.readVpnNodeEnrollmentGrant(env, node.id, revoke.token, revoke.revision), 409);
  // More than 32 records, keyset pagination, no cross-tenant rows or total cap.
  for (let i = 2; i <= 39; i++) await registry.saveVpnNode(env, admin, fixture(i));
  let cursor = null, seen = [];do {const page = await registry.listVpnNodes(env, admin, {cursor, limit: 7});assert(page.nodes.length <= 7);seen.push(...page.nodes.map(n => n.id));cursor = page.nextCursor;} while (cursor);
  assert.equal(seen.length, 39);assert.equal(new Set(seen).size, 39);assert(!seen.includes(foreignId));
  await denied(() => registry.listVpnNodes(env, admin, {limit: 101}), 400);
  await denied(() => registry.listVpnNodes(env, admin, {cursor: 'bad-sql-cursor'}), 400);
  assert.equal(sql.prepare('PRAGMA foreign_key_check').all().length, 0);
  console.log(`PASS VPN node registry: actual SQLite migration/rollback/CAS, tenant authority and active RBAC, both host/address listener/network claims, scoped HKDF/AES-GCM, one-time enrollment/replay/expiry/concurrent completion, signed-key binding, fresh configuration health, truthful activation, retained reservations and pagination (${assertions} negative boundary checks).`);
}
main().catch(error => {console.error(error);process.exitCode = 1;}).finally(() => {sql.close();fs.rmSync(temporary, {recursive: true, force: true});});
