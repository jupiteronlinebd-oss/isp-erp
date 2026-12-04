import "reflect-metadata/lite";
import {
  AuthorityKeyIdentifierExtension, BasicConstraintsExtension, ExtendedKeyUsage,
  ExtendedKeyUsageExtension, KeyUsageFlags, KeyUsagesExtension, Pkcs10CertificateRequest,
  SubjectAlternativeNameExtension, SubjectKeyIdentifierExtension, X509Certificate, X509CertificateGenerator,
} from "@peculiar/x509";
import {installationTenant} from "./installation-identity.server";
import {openVpnSecret, sealVpnSecret, type VpnNodeEnv} from "./vpn-nodes.server";
import type {VpnNode} from "./vpn-nodes";

const encoder = new TextEncoder();
const fail = (status:number, error:string):never => {throw Response.json({ok:false,error},{status,headers:{"Cache-Control":"private, no-store"}});};
const hex = (value:ArrayBuffer) => Array.from(new Uint8Array(value),byte=>byte.toString(16).padStart(2,"0")).join("");
const digest = async (value:ArrayBuffer) => hex(await crypto.subtle.digest("SHA-256",value));
export const encodeVpnKey = (value:ArrayBuffer) => btoa(Array.from(new Uint8Array(value),byte=>String.fromCharCode(byte)).join("")).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
function decode(value:string) {
  if(!/^[A-Za-z0-9_-]+$/.test(value)||value.length>8192) return fail(503,"Tenant certificate authority could not be verified.");
  return Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-value.length%4)%4)),v=>v.charCodeAt(0));
}
function serial() {
  const value=crypto.getRandomValues(new Uint8Array(20)); value[0]=(value[0]&0x7f)||1;
  return hex(value.buffer);
}
type AuthorityRow = {certificate_pem:string;certificate_sha256:string;private_key_ciphertext:string;not_after_ms:number};

/** A separate CA for each authenticated installation. The private key is
 * encrypted with tenant/resource/purpose AAD and never leaves server code.
 * Public transport TLS is separately verified by fetch(); this private CA is
 * not represented as a browser/publicly trusted certificate authority. */
async function tenantAuthority(env:VpnNodeEnv,tenantId:string) {
  if(await installationTenant(env)!==tenantId) return fail(403,"Certificate tenant mismatch.");
  const load=()=>env.DB.prepare("SELECT certificate_pem,certificate_sha256,private_key_ciphertext,not_after_ms FROM vpn_node_authorities WHERE tenant_id=?").bind(tenantId).first<AuthorityRow>();
  let row=await load();
  if(!row) {
    const keys=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
    const tenantDigest=await digest(encoder.encode(tenantId).buffer);
    const now=Date.now();
    const certificate=await X509CertificateGenerator.createSelfSigned({
      name:[{CN:["ERP VPN tenant "+tenantDigest.slice(0,24)]}],keys,serialNumber:serial(),
      notBefore:new Date(now-300000),notAfter:new Date(now+5*365*86400000),
      signingAlgorithm:{name:"ECDSA",hash:"SHA-256"},
      extensions:[new BasicConstraintsExtension(true,0,true),
        new KeyUsagesExtension(KeyUsageFlags.keyCertSign|KeyUsageFlags.cRLSign,true),
        await SubjectKeyIdentifierExtension.create(keys.publicKey,false,crypto)],
    },crypto);
    const privateKey=encodeVpnKey(await crypto.subtle.exportKey("pkcs8",keys.privateKey));
    const ciphertext=await sealVpnSecret(env,tenantId,"authority","tenant-ca",privateKey);
    // A racing initializer must load the winning authority; it must never
    // overwrite a CA that has already signed another node's enrollment.
    await env.DB.prepare("INSERT OR IGNORE INTO vpn_node_authorities(tenant_id,certificate_pem,certificate_sha256,private_key_ciphertext,not_after_ms,created_at_ms) VALUES(?,?,?,?,?,?)")
      .bind(tenantId,certificate.toString("pem"),await digest(certificate.rawData),ciphertext,certificate.notAfter.getTime(),now).run();
    row=await load();
  }
  if(!row) return fail(503,"Tenant certificate authority could not be stored.");
  try {
    const certificate=new X509Certificate(row.certificate_pem);
    const constraints=certificate.getExtension(BasicConstraintsExtension);
    if(await digest(certificate.rawData)!==row.certificate_sha256||!constraints?.ca||constraints.pathLength!==0||
      certificate.notBefore.getTime()>Date.now()||certificate.notAfter.getTime()<Date.now()+86400000||
      certificate.notAfter.getTime()!==row.not_after_ms||!await certificate.verify({publicKey:certificate.publicKey},crypto)) throw Error();
    const key=await crypto.subtle.importKey("pkcs8",decode(await openVpnSecret(env,tenantId,"authority","tenant-ca",row.private_key_ciphertext)),
      {name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
    const proof=crypto.getRandomValues(new Uint8Array(32));
    const signature=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,proof);
    if(!await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},await certificate.publicKey.export(crypto),signature,proof)) throw Error();
    return {certificate,key};
  } catch(error) {if(error instanceof Response)throw error;return fail(503,"Tenant certificate authority could not be verified. Restore its enrolled key before continuing.");}
}

export async function validateVpnControllerCsr(node:VpnNode,csrPem:unknown) {
  if(typeof csrPem!=="string"||csrPem.length>16384||!/^-----BEGIN CERTIFICATE REQUEST-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE REQUEST-----\r?\n?$/.test(csrPem))
    return fail(400,"A PEM controller certificate request is required.");
  try {
    const csr=new Pkcs10CertificateRequest(csrPem);
    const expected=new URL(node.controlOrigin).hostname;
    const extensions=csr.extensions;
    if(extensions.length>4||new Set(extensions.map(x=>x.type)).size!==extensions.length||
      extensions.some(x=>!["2.5.29.17","2.5.29.37","2.5.29.19","2.5.29.15"].includes(x.type))) throw Error();
    const names=extensions.find(x=>x.type==="2.5.29.17");
    if(!(names instanceof SubjectAlternativeNameExtension)) throw Error();
    const san=names.names.toJSON();
    if(san.length!==1||san[0].type!=="dns"||san[0].value!==expected||!await csr.verify(crypto)) throw Error();
    const constraints=extensions.find(x=>x.type==="2.5.29.19");
    if(constraints instanceof BasicConstraintsExtension&&constraints.ca) throw Error();
    const key=await csr.publicKey.export(crypto),algorithm=key.algorithm as RsaHashedKeyAlgorithm;
    if(algorithm.name!=="RSASSA-PKCS1-v1_5"||algorithm.modulusLength<3072||algorithm.modulusLength>4096||
      Array.from(algorithm.publicExponent).join(",")!=="1,0,1"||
      csr.signatureAlgorithm.name!=="RSASSA-PKCS1-v1_5"||csr.signatureAlgorithm.hash?.name!=="SHA-256") throw Error();
    return {csr,csrSha256:await digest(csr.rawData),hostname:expected};
  } catch(error) {if(error instanceof Response)throw error;return fail(400,"Controller CSR must have a valid RSA 3072–4096/SHA-256 signature and exactly the configured controller DNS name.");}
}

export async function issueVpnNodeIdentity(env:VpnNodeEnv,node:VpnNode,csrPem:unknown) {
  const {csr,csrSha256,hostname}=await validateVpnControllerCsr(node,csrPem);
  const authority=await tenantAuthority(env,node.tenantId),now=Date.now();
  const certificate=await X509CertificateGenerator.create({
    subject:[{CN:[hostname]},{OU:[node.id]}],issuer:authority.certificate.subjectName,
    publicKey:csr.publicKey,signingKey:authority.key,serialNumber:serial(),
    notBefore:new Date(now-300000),notAfter:new Date(Math.min(now+90*86400000,authority.certificate.notAfter.getTime())),
    signingAlgorithm:{name:"ECDSA",hash:"SHA-256"},
    extensions:[new BasicConstraintsExtension(false,undefined,true),
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature|KeyUsageFlags.keyEncipherment,true),
      new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth,ExtendedKeyUsage.clientAuth]),
      new SubjectAlternativeNameExtension([{type:"dns",value:hostname},
        {type:"url",value:"urn:erp:vpn:"+encodeURIComponent(node.tenantId)+":"+node.id+":"+node.configurationSha256}]),
      await SubjectKeyIdentifierExtension.create(csr.publicKey,false,crypto),
      await AuthorityKeyIdentifierExtension.create(authority.certificate.publicKey,false,crypto)],
  },crypto);
  if(!await certificate.verify({publicKey:authority.certificate.publicKey},crypto)) return fail(503,"Issued controller certificate could not be verified.");
  return {csrPem:csr.toString("pem"),csrSha256,certificatePem:certificate.toString("pem"),certificateSha256:await digest(certificate.rawData),
    caPem:authority.certificate.toString("pem"),caSha256:await digest(authority.certificate.rawData),certificateExpiresAt:certificate.notAfter.toISOString()};
}

export async function createVpnNodeRequestKey() {
  const keys=await crypto.subtle.generateKey({name:"Ed25519"},true,["sign","verify"]);
  const publicKey=encodeVpnKey(await crypto.subtle.exportKey("raw",keys.publicKey));
  return {requestKeyId:"request-"+crypto.randomUUID(),requestPublicKey:publicKey,
    requestPrivateKeyPkcs8:encodeVpnKey(await crypto.subtle.exportKey("pkcs8",keys.privateKey))};
}
