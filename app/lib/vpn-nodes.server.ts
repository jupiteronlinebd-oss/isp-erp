import {hasPermission, type AuthEnv, type StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {cidrRange} from "./ipam-prefix";
import {validateTunnelPool} from "./mikrotik-tunnel";
import {vpnNodeHostname, vpnNodePublicIpv4} from "./vpn-node-ingress";
import {vpnNodeProtocols, type SaveVpnNodeInput, type VpnNode, type VpnNodeDraft, type VpnNodeEnrollment,
  type VpnNodeHealth, type VpnNodePage, type VpnNodePort} from "./vpn-nodes";

export type VpnNodeEnv = AuthEnv & {NID_ENCRYPTION_KEY?: string};
export type VpnNodeSecrets = {
  requestPrivateKeyPkcs8: string;
  requestKeyId: string;
  responsePublicKey: string;
  responseKeyId: string;
  controlCaCertificatePem?: string;
};
type Row = {
  tenant_id: string; id: string; config_json: string; lifecycle: VpnNode["lifecycle"]; revision: number;
  configuration_revision: number; configuration_sha256: string; enrollment_json: string | null; health_json: string | null;
  secrets_ciphertext: string | null; change_id: string; created_at_ms: number; updated_at_ms: number;
};
type Grant = {id: string; issued_revision: number; configuration_revision: number; expires_at_ms: number; created_by: number; consume_id: string | null};
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();
const grantTtlMs = 15 * 60 * 1000;
const healthTtlMs = 120000;
const unscoped = (alias: string) => `NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes es WHERE es.staff_id=${alias}.id) AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes bs WHERE bs.staff_id=${alias}.id)`;
const actorPredicate = `EXISTS(SELECT 1 FROM staff WHERE id=? AND is_active=1 AND role=? AND ${unscoped("staff")})`;
const deny = (status: number, message: string): never => {throw Response.json({success:false,error:message}, {status,headers:{"Cache-Control":"private, no-store"}});};
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER;
const iso = (value: number) => new Date(value).toISOString();
const validTime = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const hex = (value: Uint8Array) => Array.from(value, byte => byte.toString(16).padStart(2,"0")).join("");
const digest = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(value))));
const encode = (value: Uint8Array) => btoa(Array.from(value, byte => String.fromCharCode(byte)).join("")).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
function decode(value: string, min: number, max = min): Uint8Array<ArrayBuffer> {
  if(typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > max * 2) return deny(400,"Invalid enrollment key.");
  try {
    const raw = Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-value.length%4)%4)), character => character.charCodeAt(0));
    if(raw.length < min || raw.length > max || encode(raw) !== value) throw Error();
    return raw;
  } catch {return deny(400,"Invalid enrollment key.");}
}
function fromHex(value: string): Uint8Array<ArrayBuffer> {
  if(!/^(?:[a-f0-9]{2})+$/.test(value)) return deny(503,"VPN secret storage is unavailable.");
  return Uint8Array.from(value.match(/../g)!, item => parseInt(item,16));
}
async function tenantScope(env: VpnNodeEnv, expected?: string) {
  const tenant = await installationTenant(env);
  if(expected !== undefined && tenant !== expected) return deny(403,"VPN node belongs to another installation.");
  return tenant;
}
export function canManageVpnNodes(actor: StaffSession | null | undefined): actor is StaffSession {
  return !!actor && integer(actor.staffId) && ["admin","super_admin"].includes(actor.role) && hasPermission(actor,"network.manage");
}
async function authority(env: VpnNodeEnv, actor: StaffSession) {
  if(!canManageVpnNodes(actor)) return deny(403,"Administrator and network management permission required.");
  const tenant = await tenantScope(env);
  if(!await env.DB.prepare(`SELECT 1 WHERE ${actorPredicate}`).bind(actor.staffId,actor.role).first())
    return deny(403,"Active installation-wide administrator access required.");
  return tenant;
}
function nodeId(value: unknown): asserts value is string {
  if(typeof value !== "string" || !uuid.test(value)) return deny(400,"Valid VPN node required.");
}
function revision(value: unknown): asserts value is number {
  if(!integer(value)) return deny(400,"Valid VPN node revision required.");
}
async function rowFor(env: VpnNodeEnv, tenant: string, id: string) {
  nodeId(id);
  const row = await env.DB.prepare("SELECT * FROM vpn_nodes WHERE tenant_id=? AND id=?").bind(tenant,id).first<Row>();
  if(!row) return deny(404,"VPN node not found.");
  return row;
}
function publicNode(row: Row): VpnNode {
  return {...JSON.parse(row.config_json) as VpnNodeDraft,id:row.id,tenantId:row.tenant_id,lifecycle:row.lifecycle,revision:row.revision,
    configurationRevision:row.configuration_revision,configurationSha256:row.configuration_sha256,
    enrollment:row.enrollment_json ? JSON.parse(row.enrollment_json) as VpnNodeEnrollment : null,
    health:row.health_json ? JSON.parse(row.health_json) as VpnNodeHealth : null,createdAt:iso(row.created_at_ms),updatedAt:iso(row.updated_at_ms)};
}
function audit(env: VpnNodeEnv, tenant: string, id: string, change: string, actor: number | null, action: string, details: Record<string, unknown> = {}) {
  return env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
    SELECT ?,?,'network','vpn_node',?,? WHERE EXISTS(SELECT 1 FROM vpn_nodes WHERE tenant_id=? AND id=? AND change_id=?)`)
    .bind(actor,action,id,JSON.stringify({tenantId:tenant,...details}),tenant,id,change);
}
async function writeBatch(env: VpnNodeEnv, statements: D1PreparedStatement[], writeIndex = 0) {
  let result: D1Result[];
  try {result = await env.DB.batch(statements);}
  catch(error) {
    if(/vpn_node_(?:port|network)_conflict|UNIQUE constraint failed: vpn_node_(?:port|network)_claims/i.test(String(error)))
      return deny(409,"This host listener, namespace or private network is already reserved by another VPN node.");
    return deny(503,"VPN registry storage could not confirm the change.");
  }
  if(Number(result[writeIndex]?.meta?.changes) !== 1) return deny(409,"VPN node changed. Refresh before continuing.");
}

/** Dedicated HKDF purpose and tenant/resource AAD; existing router/NID formats
 * remain unchanged. Only trusted server code can supply these scope values. */
async function secretKey(env: VpnNodeEnv, tenant: string, resourceId: string, purpose: string, usage: KeyUsage[]) {
  await tenantScope(env,tenant);
  if(!identifier.test(resourceId) || !/^[a-z][a-z0-9_.:-]{1,63}$/.test(purpose) || !/^[a-f0-9]{64}$/i.test(env.NID_ENCRYPTION_KEY || ""))
    return deny(503,"VPN secret storage is unavailable.");
  const scope = JSON.stringify(["vpn-node-secret:v1",tenant,resourceId,purpose]);
  const root = await crypto.subtle.importKey("raw",fromHex(env.NID_ENCRYPTION_KEY!.toLowerCase()),"HKDF",false,["deriveKey"]);
  const key = await crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:encoder.encode("jupiterbd:erp:key-derivation:v1"),info:encoder.encode(scope)},root,{name:"AES-GCM",length:256},false,usage);
  return {key,additionalData:encoder.encode(scope)};
}
export async function sealVpnSecret(env: VpnNodeEnv, tenantId: string, resourceId: string, purpose: string, plaintext: string): Promise<string> {
  if(typeof plaintext !== "string" || encoder.encode(plaintext).length > 65536) return deny(400,"VPN secret value is too large.");
  const {key,additionalData} = await secretKey(env,tenantId,resourceId,purpose,["encrypt"]), iv = crypto.getRandomValues(new Uint8Array(12));
  const value = new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData},key,encoder.encode(plaintext)));
  return "vpn1."+hex(iv)+"."+hex(value);
}
export async function openVpnSecret(env: VpnNodeEnv, tenantId: string, resourceId: string, purpose: string, ciphertext: string): Promise<string> {
  const {key,additionalData} = await secretKey(env,tenantId,resourceId,purpose,["decrypt"]);
  if(typeof ciphertext !== "string" || ciphertext.length > 131200 || !/^vpn1\.[a-f0-9]{24}\.(?:[a-f0-9]{2}){16,}$/.test(ciphertext))
    return deny(503,"VPN secret storage could not be verified.");
  try {
    const [,iv,value] = ciphertext.split(".");
    return new TextDecoder("utf-8",{fatal:true}).decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:fromHex(iv),additionalData},key,fromHex(value)));
  } catch {return deny(503,"VPN secret storage could not be verified.");}
}

export function validateVpnNodeDraft(value: unknown): VpnNodeDraft {
  if(!object(value)) return deny(400,"Enter a VPN node configuration.");
  const names = ["name","vpnEndpoint","publicAddress","controlOrigin","controlPort","allowedPorts","subnetCidr","gateway","hostId","namespace"];
  if(Object.keys(value).some(key => !names.includes(key) && !["id","revision","tenantId"].includes(key))) return deny(400,"Unknown VPN node field.");
  if(typeof value.name !== "string" || !value.name.trim() || value.name.trim().length > 120 || /[\u0000-\u001f\u007f]/.test(value.name) ||
    !vpnNodeHostname(value.vpnEndpoint) || !vpnNodePublicIpv4(value.publicAddress) || typeof value.hostId !== "string" || !identifier.test(value.hostId) ||
    typeof value.namespace !== "string" || !/^jrt-[a-z0-9-]{1,27}$/.test(value.namespace)) return deny(400,"Enter a name, public endpoint, public IPv4 address, host ID and a jrt- namespace.");
  let url: URL;
  try {url = new URL(String(value.controlOrigin));} catch {return deny(400,"Enter a public HTTPS controller origin.");}
  if(url.protocol !== "https:" || url.origin !== value.controlOrigin || url.username || url.password || !vpnNodeHostname(url.hostname) ||
    !integer(value.controlPort) || value.controlPort > 65535 || Number(url.port || 443) !== value.controlPort)
    return deny(400,"Controller HTTPS origin and port must agree.");
  let pool;
  try {pool = validateTunnelPool({cidr:value.subnetCidr,gateway:value.gateway});} catch {return deny(400,"Use an aligned private IPv4 subnet from /16 to /30 and a usable gateway.");}
  if(!Array.isArray(value.allowedPorts) || value.allowedPorts.length < 1 || value.allowedPorts.length > vpnNodeProtocols.length)
    return deny(400,"Select controller HTTPS and the required VPN listener ports.");
  const protocols = new Set<string>(), listeners = new Set<string>();
  const ports: VpnNodePort[] = value.allowedPorts.map(input => {
    if(!object(input) || Object.keys(input).sort().join(",") !== "port,protocol,transport" ||
      !vpnNodeProtocols.includes(input.protocol as VpnNodePort["protocol"]) || !integer(input.port) || input.port > 65535)
      return deny(400,"Invalid VPN listener.");
    const protocol = input.protocol as VpnNodePort["protocol"], transport = ["wireguard","l2tp_ike","l2tp_nat_t"].includes(protocol) ? "udp" : "tcp";
    if(protocol === "l2tp_ike" && input.port !== 500 || protocol === "l2tp_nat_t" && input.port !== 4500)
      return deny(400,"RouterOS L2TP/IPsec requires UDP 500 for IKE and UDP 4500 for NAT-T.");
    const listener = transport+":"+input.port;
    if(input.transport !== transport || protocols.has(protocol) || listeners.has(listener)) return deny(400,"Each VPN protocol and listener must be unique.");
    protocols.add(protocol); listeners.add(listener);
    return {protocol,transport,port:input.port};
  });
  if(!ports.some(port => port.protocol === "controller" && port.port === value.controlPort) || protocols.has("l2tp_ike") !== protocols.has("l2tp_nat_t"))
    return deny(400,"Include the controller port and both L2TP IKE/NAT-T listeners when L2TP is selected.");
  if(protocols.size < 2) return deny(400,"Select at least one VPN protocol for this node.");
  ports.sort((a,b) => vpnNodeProtocols.indexOf(a.protocol)-vpnNodeProtocols.indexOf(b.protocol));
  return {name:value.name.trim(),vpnEndpoint:value.vpnEndpoint as string,publicAddress:value.publicAddress as string,
    controlOrigin:value.controlOrigin as string,controlPort:value.controlPort,allowedPorts:ports,subnetCidr:pool.cidr,gateway:pool.gateway,hostId:value.hostId,namespace:value.namespace};
}
function connectionConfig(config: VpnNodeDraft) {const {name,...connection} = config;return connection;}

export async function listVpnNodes(env: VpnNodeEnv, actor: StaffSession, options: {cursor?: string | null; limit?: number} = {}): Promise<VpnNodePage> {
  const tenant = await authority(env,actor), limit = options.limit ?? 25;
  if(!integer(limit) || limit > 100 || options.cursor && !uuid.test(options.cursor)) return deny(400,"Invalid VPN node page.");
  const rows = await env.DB.prepare("SELECT * FROM vpn_nodes WHERE tenant_id=? AND id>? ORDER BY id LIMIT ?").bind(tenant,options.cursor || "",limit+1).all<Row>();
  const page = rows.results.slice(0,limit);
  return {tenantId:tenant,nodes:page.map(publicNode),nextCursor:rows.results.length > limit ? page[page.length-1].id : null};
}
export async function loadVpnNodePublic(env: VpnNodeEnv, actor: StaffSession, id: string) {
  return publicNode(await rowFor(env,await authority(env,actor),id));
}
export async function loadVpnNodePrivate(env: VpnNodeEnv, tenantId: string, id: string): Promise<{node: VpnNode; secrets: VpnNodeSecrets | null}> {
  const row = await rowFor(env,await tenantScope(env,tenantId),id);
  return {node:publicNode(row),secrets:row.secrets_ciphertext ? JSON.parse(await openVpnSecret(env,tenantId,id,"node-identity",row.secrets_ciphertext)) as VpnNodeSecrets : null};
}
export async function saveVpnNode(env: VpnNodeEnv, actor: StaffSession, input: SaveVpnNodeInput): Promise<VpnNode> {
  const tenant = await authority(env,actor), config = validateVpnNodeDraft(input);
  if(input.tenantId !== undefined && input.tenantId !== tenant) return deny(403,"VPN node belongs to another installation.");
  const creating = input.id === undefined, id = input.id ?? crypto.randomUUID(); nodeId(id);
  const old = creating ? null : await rowFor(env,tenant,id);
  if(creating ? input.revision !== undefined && input.revision !== 0 : !integer(input.revision) || input.revision !== old!.revision)
    return deny(409,"VPN node changed. Refresh before saving.");
  const configHash = await digest(JSON.stringify(connectionConfig(config))), changed = old !== null && old.configuration_sha256 !== configHash;
  if(changed && old!.lifecycle === "active") return deny(409,"Disable this node before changing its host connection configuration.");
  const next = (old?.revision ?? 0)+1, configRevision = (old?.configuration_revision ?? 1)+(changed ? 1 : 0), change = crypto.randomUUID(), now = Date.now();
  const lifecycle = changed ? "draft" : old?.lifecycle ?? "draft";
  const write = creating ? env.DB.prepare(`INSERT INTO vpn_nodes(tenant_id,id,config_json,host_id,public_address,lifecycle,revision,configuration_revision,configuration_sha256,change_id,created_at_ms,updated_at_ms,updated_by)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${actorPredicate}`).bind(tenant,id,JSON.stringify(config),config.hostId,config.publicAddress,lifecycle,next,configRevision,configHash,change,now,now,actor.staffId,actor.staffId,actor.role) :
    env.DB.prepare(`UPDATE vpn_nodes SET config_json=?,host_id=?,public_address=?,lifecycle=?,revision=?,configuration_revision=?,configuration_sha256=?,change_id=?,updated_at_ms=?,updated_by=?,
      enrollment_json=CASE WHEN ? THEN NULL ELSE enrollment_json END,health_json=CASE WHEN ? THEN NULL ELSE health_json END,secrets_ciphertext=CASE WHEN ? THEN NULL ELSE secrets_ciphertext END
      WHERE tenant_id=? AND id=? AND revision=? AND ${actorPredicate}`)
      .bind(JSON.stringify(config),config.hostId,config.publicAddress,lifecycle,next,configRevision,configHash,change,now,actor.staffId,Number(changed),Number(changed),Number(changed),tenant,id,input.revision,actor.staffId,actor.role);
  const owns = "EXISTS(SELECT 1 FROM vpn_nodes WHERE tenant_id=? AND id=? AND change_id=?)";
  const claims: D1PreparedStatement[] = [];
  for(const scope of ["host:"+config.hostId,"public:"+config.publicAddress]) for(const port of config.allowedPorts)
    claims.push(env.DB.prepare(`INSERT INTO vpn_node_port_claims(scope,transport,port,tenant_id,node_id,configuration_revision) SELECT ?,?,?,?,?,? WHERE ${owns}
      ON CONFLICT(scope,transport,port) DO UPDATE SET configuration_revision=excluded.configuration_revision WHERE tenant_id=excluded.tenant_id AND node_id=excluded.node_id`)
      .bind(scope,port.transport,port.port,tenant,id,configRevision,tenant,id,change));
  const range = cidrRange(config.subnetCidr)!;
  for(const scope of ["host:"+config.hostId,"public:"+config.publicAddress]) claims.push(env.DB.prepare(`INSERT INTO vpn_node_network_claims(scope,namespace,tenant_id,node_id,subnet_start,subnet_end,configuration_revision) SELECT ?,?,?,?,?,?,? WHERE ${owns}
    ON CONFLICT(scope,namespace,subnet_start,subnet_end) DO UPDATE SET configuration_revision=excluded.configuration_revision WHERE tenant_id=excluded.tenant_id AND node_id=excluded.node_id`)
    .bind(scope,config.namespace,tenant,id,Number(range.start),Number(range.end),configRevision,tenant,id,change));
  await writeBatch(env,[write,...claims,audit(env,tenant,id,change,actor.staffId,creating ? "vpn.node.create" : "vpn.node.save",{revision:next,configurationRevision:configRevision,lifecycle})]);
  return publicNode(await rowFor(env,tenant,id));
}

export async function disableVpnNode(env: VpnNodeEnv, actor: StaffSession, id: string, expectedRevision: number): Promise<VpnNode> {
  const tenant = await authority(env,actor); nodeId(id); revision(expectedRevision);
  const change = crypto.randomUUID(), now = Date.now();
  await writeBatch(env,[
    env.DB.prepare(`UPDATE vpn_nodes SET lifecycle='disabled',revision=revision+1,change_id=?,updated_by=?,updated_at_ms=? WHERE tenant_id=? AND id=? AND revision=? AND ${actorPredicate}`)
      .bind(change,actor.staffId,now,tenant,id,expectedRevision,actor.staffId,actor.role),
    env.DB.prepare("UPDATE vpn_node_enrollment_grants SET revoked_at_ms=? WHERE tenant_id=? AND node_id=? AND consumed_at_ms IS NULL AND revoked_at_ms IS NULL AND EXISTS(SELECT 1 FROM vpn_nodes WHERE tenant_id=? AND id=? AND change_id=?)")
      .bind(now,tenant,id,tenant,id,change),audit(env,tenant,id,change,actor.staffId,"vpn.node.disable",{revision:expectedRevision+1})
  ]);
  return publicNode(await rowFor(env,tenant,id));
}

export async function issueVpnNodeEnrollmentGrant(env: VpnNodeEnv, actor: StaffSession, id: string, expectedRevision: number) {
  const tenant = await authority(env,actor), row = await rowFor(env,tenant,id); revision(expectedRevision);
  if(row.revision !== expectedRevision || row.lifecycle === "active") return deny(409,"Refresh the node and disable it before issuing a new enrollment grant.");
  const token = encode(crypto.getRandomValues(new Uint8Array(32))), tokenHash = await digest(token), grantId = crypto.randomUUID(), change = crypto.randomUUID(), now = Date.now(), expires = now+grantTtlMs;
  await writeBatch(env,[
    env.DB.prepare(`UPDATE vpn_nodes SET lifecycle='enrolling',health_json=NULL,revision=revision+1,change_id=?,updated_by=?,updated_at_ms=? WHERE tenant_id=? AND id=? AND revision=? AND lifecycle<>'active' AND ${actorPredicate}`)
      .bind(change,actor.staffId,now,tenant,id,expectedRevision,actor.staffId,actor.role),
    env.DB.prepare("UPDATE vpn_node_enrollment_grants SET revoked_at_ms=? WHERE tenant_id=? AND node_id=? AND consumed_at_ms IS NULL AND revoked_at_ms IS NULL AND EXISTS(SELECT 1 FROM vpn_nodes WHERE tenant_id=? AND id=? AND change_id=?)")
      .bind(now,tenant,id,tenant,id,change),
    env.DB.prepare(`INSERT INTO vpn_node_enrollment_grants(tenant_id,node_id,id,token_hash,issued_revision,configuration_revision,expires_at_ms,created_at_ms,created_by)
      SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM vpn_nodes WHERE tenant_id=? AND id=? AND change_id=?)`)
      .bind(tenant,id,grantId,tokenHash,expectedRevision+1,row.configuration_revision,expires,now,actor.staffId,tenant,id,change),
    audit(env,tenant,id,change,actor.staffId,"vpn.node.enrollment.issue",{revision:expectedRevision+1,grantId,expiresAt:iso(expires)})
  ]);
  return {node:publicNode(await rowFor(env,tenant,id)),grantId,token,expiresAt:iso(expires),revision:expectedRevision+1};
}
export async function readVpnNodeEnrollmentGrant(env: VpnNodeEnv, id: string, token: string, expectedRevision: number) {
  const tenant = await tenantScope(env); nodeId(id); revision(expectedRevision); decode(token,32);
  const tokenHash = await digest(token), now = Date.now();
  const grant = await env.DB.prepare(`SELECT g.id,g.issued_revision,g.configuration_revision,g.expires_at_ms,g.created_by,g.consume_id FROM vpn_node_enrollment_grants g
    JOIN vpn_nodes n ON n.tenant_id=g.tenant_id AND n.id=g.node_id WHERE g.tenant_id=? AND g.node_id=? AND g.token_hash=?
    AND g.consumed_at_ms IS NULL AND g.revoked_at_ms IS NULL AND g.expires_at_ms>? AND g.issued_revision=? AND n.revision=g.issued_revision
    AND n.configuration_revision=g.configuration_revision AND n.lifecycle='enrolling'
    AND EXISTS(SELECT 1 FROM staff s WHERE s.id=g.created_by AND s.is_active=1 AND s.role IN ('admin','super_admin') AND ${unscoped("s")})`).bind(tenant,id,tokenHash,now,expectedRevision).first<Grant>();
  if(!grant) return deny(409,"Enrollment grant expired, changed or was already used.");
  return {node:publicNode(await rowFor(env,tenant,id)),grantId:grant.id,expiresAt:iso(grant.expires_at_ms),createdBy:grant.created_by};
}

function pemDer(value: unknown, kind: "CERTIFICATE" | "CERTIFICATE REQUEST"): Uint8Array<ArrayBuffer> {
  if(typeof value !== "string" || value.length > 16384 || value.includes("PRIVATE KEY")) return deny(400,"Invalid public enrollment certificate.");
  const expression = new RegExp("^-----BEGIN "+kind+"-----\\n([A-Za-z0-9+/=\\n]+)-----END "+kind+"-----\\n?$");
  const match = expression.exec(value);
  if(!match) return deny(400,"Invalid public enrollment certificate.");
  try {return Uint8Array.from(atob(match[1].replace(/\n/g,"")), character => character.charCodeAt(0));} catch {return deny(400,"Invalid public enrollment certificate.");}
}
async function enrollmentMaterial(tenant: string, node: VpnNode, enrollment: VpnNodeEnrollment, secrets: VpnNodeSecrets) {
  if(!object(enrollment) || !object(secrets) || Object.keys(secrets).some(key => !["requestPrivateKeyPkcs8","requestKeyId","responsePublicKey","responseKeyId","controlCaCertificatePem"].includes(key)))
    return deny(400,"Invalid node enrollment material.");
  for(const key of ["requestKeyId","responseKeyId"] as const) if(!identifier.test(enrollment[key]) || secrets[key] !== enrollment[key]) return deny(400,"Invalid enrollment key binding.");
  decode(enrollment.requestPublicKey,32); decode(enrollment.responsePublicKey,32);
  if(secrets.responsePublicKey !== enrollment.responsePublicKey || typeof enrollment.wireguardPublicKey !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(enrollment.wireguardPublicKey))
    return deny(400,"Invalid enrollment public key.");
  if(!validTime(enrollment.enrolledAt) || Math.abs(Date.now()-Date.parse(enrollment.enrolledAt)) > 60000 || !validTime(enrollment.certificateExpiresAt) || Date.parse(enrollment.certificateExpiresAt) <= Date.now())
    return deny(400,"Current certificate validity is required.");
  for(const [pemKey,shaKey,kind] of [["csrPem","csrSha256","CERTIFICATE REQUEST"],["certificatePem","certificateSha256","CERTIFICATE"],["caPem","caSha256","CERTIFICATE"]] as const) {
    const bytes = pemDer(enrollment[pemKey],kind), sum = hex(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));
    if(!digestPattern.test(enrollment[shaKey]) || enrollment[shaKey] !== sum) return deny(400,"Public certificate fingerprint mismatch.");
  }
  if(secrets.controlCaCertificatePem !== undefined && secrets.controlCaCertificatePem !== enrollment.caPem) return deny(400,"Controller CA binding mismatch.");
  try {
    const privateKey = await crypto.subtle.importKey("pkcs8",decode(secrets.requestPrivateKeyPkcs8,48,128),{name:"Ed25519"},false,["sign"]);
    const publicKey = await crypto.subtle.importKey("raw",decode(enrollment.requestPublicKey,32),{name:"Ed25519"},false,["verify"]);
    const proof = encoder.encode(JSON.stringify(["vpn-node-enrollment:v1",tenant,node.id,node.configurationSha256]));
    if(!await crypto.subtle.verify("Ed25519",publicKey,await crypto.subtle.sign("Ed25519",privateKey,proof),proof)) throw Error();
  } catch {return deny(400,"Enrollment request keys do not match.");}
  // Explicit projection keeps future/private caller fields out of public rows.
  return Object.fromEntries(["enrolledAt","requestKeyId","requestPublicKey","responseKeyId","responsePublicKey","wireguardPublicKey","csrPem","csrSha256","certificatePem","certificateSha256","caPem","caSha256","certificateExpiresAt"].map(key => [key,enrollment[key as keyof VpnNodeEnrollment]])) as VpnNodeEnrollment;
}
/** Trusted PKI code validates CSR signature/name and certificate trust before
 * this call. The same batch consumes the bearer grant and commits the result,
 * so a raced/replayed browser or host request cannot replace the identity. */
export async function completeVpnNodeEnrollment(env: VpnNodeEnv, id: string, token: string, expectedRevision: number,
  enrollment: VpnNodeEnrollment, secrets: VpnNodeSecrets): Promise<VpnNode> {
  const grant = await readVpnNodeEnrollmentGrant(env,id,token,expectedRevision), tenant = grant.node.tenantId;
  const publicEnrollment = await enrollmentMaterial(tenant,grant.node,enrollment,secrets), encrypted = await sealVpnSecret(env,tenant,id,"node-identity",JSON.stringify(secrets));
  const change = crypto.randomUUID(), claim = crypto.randomUUID(), now = Date.now(), tokenHash = await digest(token);
  await writeBatch(env,[
    env.DB.prepare(`UPDATE vpn_node_enrollment_grants SET consumed_at_ms=?,consume_id=? WHERE tenant_id=? AND node_id=? AND token_hash=? AND consumed_at_ms IS NULL AND revoked_at_ms IS NULL AND expires_at_ms>?
      AND issued_revision=? AND EXISTS(SELECT 1 FROM vpn_nodes n WHERE n.tenant_id=? AND n.id=? AND n.revision=? AND n.lifecycle='enrolling' AND n.configuration_revision=vpn_node_enrollment_grants.configuration_revision)
      AND EXISTS(SELECT 1 FROM staff s WHERE s.id=vpn_node_enrollment_grants.created_by AND s.is_active=1 AND s.role IN ('admin','super_admin') AND ${unscoped("s")})`)
      .bind(now,claim,tenant,id,tokenHash,now,expectedRevision,tenant,id,expectedRevision),
    env.DB.prepare(`UPDATE vpn_nodes SET enrollment_json=?,secrets_ciphertext=?,health_json=NULL,revision=revision+1,change_id=?,updated_at_ms=? WHERE tenant_id=? AND id=? AND revision=?
      AND EXISTS(SELECT 1 FROM vpn_node_enrollment_grants WHERE tenant_id=? AND node_id=? AND consume_id=? AND consumed_at_ms=?)`)
      .bind(JSON.stringify(publicEnrollment),encrypted,change,now,tenant,id,expectedRevision,tenant,id,claim,now),
    audit(env,tenant,id,change,grant.createdBy,"vpn.node.enrollment.complete",{revision:expectedRevision+1,grantId:grant.grantId,certificateSha256:publicEnrollment.certificateSha256})
  ]);
  return publicNode(await rowFor(env,tenant,id));
}

export type VpnNodeIdentityRenewal = Pick<VpnNodeEnrollment,
  "csrPem" | "csrSha256" | "certificatePem" | "certificateSha256" | "caPem" | "caSha256" | "certificateExpiresAt">;

/** Only the server's existing-CSR issuer and signed controller verifier supply
 * this material. Renewal does not replace enrollment keys, native assignments,
 * transport TLS files, stored ciphertext, readiness or lifecycle. */
export async function renewVpnNodeIdentity(env: VpnNodeEnv, actor: StaffSession, id: string, expectedRevision: number,
  material: VpnNodeIdentityRenewal, evidence: VpnNodeHealth): Promise<VpnNode> {
  const tenant = await authority(env,actor), row = await rowFor(env,tenant,id), node = publicNode(row); revision(expectedRevision);
  const enrolled = node.enrollment, now = Date.now();
  if(row.revision !== expectedRevision || !enrolled || !row.secrets_ciphertext || !["enrolling","verified","active"].includes(row.lifecycle) ||
    !validTime(enrolled.certificateExpiresAt) || Date.parse(enrolled.certificateExpiresAt) <= now)
    return deny(409,"Renew the current enrolled identity before it expires, while its controller is reachable.");
  if(!object(evidence) || !validTime(evidence.checkedAt) || now-Date.parse(evidence.checkedAt) > 60000 || Date.parse(evidence.checkedAt)-now > 5000 ||
    evidence.signatureVerified !== true || evidence.tlsVerified !== true || evidence.configurationRevision !== row.configuration_revision ||
    evidence.configurationSha256 !== row.configuration_sha256 || evidence.hostId !== node.hostId)
    return deny(409,"A fresh signed controller response over verified HTTPS is required to renew this identity.");
  const fields = ["csrPem","csrSha256","certificatePem","certificateSha256","caPem","caSha256","certificateExpiresAt"];
  if(!object(material) || Object.keys(material).length !== fields.length || fields.some(key => !Object.hasOwn(material,key)) ||
    material.csrPem !== enrolled.csrPem || material.csrSha256 !== enrolled.csrSha256 || material.caPem !== enrolled.caPem || material.caSha256 !== enrolled.caSha256 ||
    !validTime(material.certificateExpiresAt) || Date.parse(material.certificateExpiresAt) <= now ||
    Date.parse(material.certificateExpiresAt) < Date.parse(enrolled.certificateExpiresAt) || Date.parse(material.certificateExpiresAt) > now+90*86400000 ||
    !digestPattern.test(material.certificateSha256)) return deny(400,"Renewal must preserve the enrolled CSR and certificate authority.");
  const certificateHash = hex(new Uint8Array(await crypto.subtle.digest("SHA-256",pemDer(material.certificatePem,"CERTIFICATE"))));
  if(certificateHash !== material.certificateSha256) return deny(400,"Renewed certificate fingerprint mismatch.");
  const renewed: VpnNodeEnrollment = {...enrolled,certificatePem:material.certificatePem,
    certificateSha256:material.certificateSha256,certificateExpiresAt:material.certificateExpiresAt};
  const change = crypto.randomUUID(), changedAt = Date.now();
  if(Date.parse(enrolled.certificateExpiresAt) <= changedAt || changedAt-Date.parse(evidence.checkedAt) > 60000)
    return deny(409,"The controller proof or enrolled certificate expired during renewal. Refresh and verify the node again.");
  await writeBatch(env,[env.DB.prepare(`UPDATE vpn_nodes SET enrollment_json=?,revision=revision+1,change_id=?,updated_by=?,updated_at_ms=?
    WHERE tenant_id=? AND id=? AND revision=? AND configuration_revision=? AND configuration_sha256=? AND lifecycle=?
      AND enrollment_json=? AND secrets_ciphertext=? AND ${actorPredicate}
      AND NOT EXISTS(SELECT 1 FROM network_workspace_visibility v,json_each(v.disabled_json) hidden
        WHERE v.tenant_id=? AND v.role IN ('*',?) AND hidden.value IN
        ('vpn.workspace','vpn.action.edit','action.edit','vpn.action.renew_identity','vpn.section.enrollment','vpn.section.identity_renewal'))
      AND NOT EXISTS(SELECT 1 FROM settings WHERE key=? AND value<>'on')`)
    .bind(JSON.stringify(renewed),change,actor.staffId,changedAt,tenant,id,expectedRevision,row.configuration_revision,row.configuration_sha256,
      row.lifecycle,row.enrollment_json,row.secrets_ciphertext,actor.staffId,actor.role,tenant,actor.role,"enterprise."+tenant+".network_device_workspace"),
    audit(env,tenant,id,change,actor.staffId,"vpn.node.identity.renew",{revision:expectedRevision+1,
      previousCertificateSha256:enrolled.certificateSha256,certificateSha256:renewed.certificateSha256,
      certificateExpiresAt:renewed.certificateExpiresAt,controllerVerifiedAt:evidence.checkedAt,hostSnapshotUpdated:false})]);
  return publicNode(await rowFor(env,tenant,id));
}

/** This entry point receives only evidence constructed by the server's signed
 * host verifier. Never pass arbitrary browser JSON or imported probe flags. */
export async function recordVpnNodeHealth(env: VpnNodeEnv, actor: StaffSession, id: string, expectedRevision: number, evidence: VpnNodeHealth): Promise<VpnNode> {
  const tenant = await authority(env,actor), row = await rowFor(env,tenant,id), node = publicNode(row); revision(expectedRevision);
  if(!node.enrollment || node.lifecycle === "disabled" || row.revision !== expectedRevision) return deny(409,"Enroll the current node configuration before recording health.");
  if(!object(evidence) || !validTime(evidence.checkedAt) || Date.now()-Date.parse(evidence.checkedAt) > healthTtlMs || Date.parse(evidence.checkedAt)-Date.now() > 5000 ||
    evidence.configurationRevision !== row.configuration_revision || evidence.configurationSha256 !== row.configuration_sha256 || evidence.hostId !== node.hostId ||
    typeof evidence.version !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,127}$/.test(evidence.version) ||
    [evidence.signatureVerified,evidence.tlsVerified,evidence.hostReady,evidence.externalIngressVerified].some(value => typeof value !== "boolean") ||
    !(evidence.ingressEvidenceSha256 === null || typeof evidence.ingressEvidenceSha256 === "string" && digestPattern.test(evidence.ingressEvidenceSha256)) ||
    evidence.externalIngressVerified && evidence.ingressEvidenceSha256 === null) return deny(400,"Fresh evidence matching this VPN node configuration is required.");
  const health: VpnNodeHealth = {checkedAt:evidence.checkedAt,configurationRevision:evidence.configurationRevision,configurationSha256:evidence.configurationSha256,
    hostId:evidence.hostId,version:evidence.version,signatureVerified:evidence.signatureVerified,tlsVerified:evidence.tlsVerified,hostReady:evidence.hostReady,
    externalIngressVerified:evidence.externalIngressVerified,ingressEvidenceSha256:evidence.ingressEvidenceSha256};
  const ready = health.signatureVerified && health.tlsVerified && health.hostReady, lifecycle = row.lifecycle === "active" ? "active" : ready ? "verified" : "enrolling";
  const change = crypto.randomUUID();
  await writeBatch(env,[env.DB.prepare(`UPDATE vpn_nodes SET health_json=?,lifecycle=?,revision=revision+1,change_id=?,updated_by=?,updated_at_ms=? WHERE tenant_id=? AND id=? AND revision=? AND ${actorPredicate}`)
    .bind(JSON.stringify(health),lifecycle,change,actor.staffId,Date.now(),tenant,id,expectedRevision,actor.staffId,actor.role),
    audit(env,tenant,id,change,actor.staffId,"vpn.node.health",{revision:expectedRevision+1,signatureVerified:health.signatureVerified,tlsVerified:health.tlsVerified,hostReady:health.hostReady,externalIngressVerified:health.externalIngressVerified})]);
  return publicNode(await rowFor(env,tenant,id));
}
export async function activateVpnNode(env: VpnNodeEnv, actor: StaffSession, id: string, expectedRevision: number): Promise<VpnNode> {
  const tenant = await authority(env,actor), row = await rowFor(env,tenant,id), node = publicNode(row); revision(expectedRevision);
  const health = node.health, now = Date.now();
  if(row.revision !== expectedRevision || !["verified","active"].includes(row.lifecycle) || !node.enrollment || !health ||
    !health.signatureVerified || !health.tlsVerified || !health.hostReady || health.configurationRevision !== row.configuration_revision ||
    health.configurationSha256 !== row.configuration_sha256 || now-Date.parse(health.checkedAt) > healthTtlMs || Date.parse(health.checkedAt)-now > 5000 || Date.parse(node.enrollment.certificateExpiresAt) <= now)
    return deny(409,"Verify the current controller signature, TLS certificate and host readiness before activation.");
  const change = crypto.randomUUID();
  await writeBatch(env,[env.DB.prepare(`UPDATE vpn_nodes SET lifecycle='active',revision=revision+1,change_id=?,updated_by=?,updated_at_ms=? WHERE tenant_id=? AND id=? AND revision=? AND ${actorPredicate}`)
    .bind(change,actor.staffId,now,tenant,id,expectedRevision,actor.staffId,actor.role),
    audit(env,tenant,id,change,actor.staffId,"vpn.node.activate",{revision:expectedRevision+1,externalIngressVerified:health.externalIngressVerified})]);
  return publicNode(await rowFor(env,tenant,id));
}
