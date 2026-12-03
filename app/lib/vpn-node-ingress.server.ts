import type {VpnNode, VpnNodePort} from "./vpn-nodes";
import type {VpnNodeCloudRuleReview, VpnNodeIngressCheck, VpnNodeIngressReport, VpnNodeIngressTemplates} from "./vpn-node-ingress";
import {vpnNodeHostname, vpnNodePublicIpv4} from "./vpn-node-ingress";

const MAX_IMPORT = 131072;
const MAX_AGE = 10 * 60 * 1000;
const PROBE_TIMEOUT = 3000;
type ProbeSocket = {
  readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array>;
  opened: Promise<unknown>; closed: Promise<unknown>; close(): Promise<unknown>;
  startTls(options: {expectedServerHostname: string}): ProbeSocket;
};
type ProbeOptions = {
  fetch?: typeof fetch; now?: () => number; timeoutMs?: number;
  connect?: (address: {hostname: string; port: number}, options: {secureTransport: "off"|"starttls"; allowHalfOpen: boolean}) => ProbeSocket;
};
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const nowIso = (now: () => number) => new Date(now()).toISOString();
function fail(message: string): never { throw new Error(message); }
function checkNode(node: VpnNode) {
  if (!vpnNodeHostname(node.vpnEndpoint) || !vpnNodePublicIpv4(node.publicAddress) ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(node.id) || !/^[a-f0-9]{64}$/.test(node.configurationSha256) ||
      !Number.isSafeInteger(node.configurationRevision) || node.configurationRevision < 1 ||
      node.allowedPorts.length > 6 || node.allowedPorts.some(p => !Number.isInteger(p.port) || p.port < 1 || p.port > 65535)) {
    fail("Save a valid public VPN node configuration before checking ingress.");
  }
}
function boundedDocument(input: unknown): Record<string, unknown> {
  const text = typeof input === "string" ? input : JSON.stringify(input);
  if (typeof text !== "string" || new TextEncoder().encode(text).length > MAX_IMPORT) fail("The diagnostic JSON exceeds 128 KiB.");
  let result: unknown;
  try { result = JSON.parse(text); } catch { fail("The diagnostic document must be valid JSON."); }
  let count = 0;
  function walk(item: unknown, depth: number) {
    if (depth > 20 || ++count > 10000) fail("The diagnostic JSON is too deeply nested or contains too many values.");
    if (Array.isArray(item)) item.forEach(value => walk(value, depth + 1));
    else if (record(item)) for (const [key, value] of Object.entries(item)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) fail("Unsupported diagnostic JSON key.");
      walk(value, depth + 1);
    }
  }
  walk(result, 0);
  if (!record(result)) fail("The diagnostic JSON must be an object.");
  return result;
}
function boundImport(node: VpnNode, value: Record<string, unknown>, now: number) {
  checkNode(node);
  if (value.schemaVersion !== 1 || value.nodeId !== node.id || value.configurationRevision !== node.configurationRevision ||
      value.configurationSha256 !== node.configurationSha256 || value.publicAddress !== node.publicAddress || value.vpnEndpoint !== node.vpnEndpoint) {
    fail("The imported evidence belongs to another node or configuration. Generate a new report for this saved node.");
  }
  if (typeof value.observedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value.observedAt) ||
      !Number.isFinite(Date.parse(value.observedAt)) || now - Date.parse(value.observedAt) > MAX_AGE || Date.parse(value.observedAt) - now > 5000) {
    fail("Imported evidence must be from the last ten minutes and cannot be future dated.");
  }
}

/** Exact saved ports; output is a reviewable suggestion, never an execution path. */
export function vpnNodeIngressTemplates(node: VpnNode): VpnNodeIngressTemplates {
  checkNode(node);
  const ports = node.allowedPorts;
  const rules = ports.map(item => ({description: `${node.name.slice(0, 50)} ${item.protocol}`, source: "0.0.0.0/0", sourceType: "CIDR_BLOCK",
    protocol: item.transport === "tcp" ? "6" : "17", isStateless: false,
    [item.transport === "tcp" ? "tcpOptions" : "udpOptions"]: {destinationPortRange: {min: item.port, max: item.port}}}));
  return {
    ociJson: JSON.stringify({ingressSecurityRules: rules}, null, 2),
    ufw: ports.map(item => `ufw allow ${item.port}/${item.transport} comment 'VPN ${node.id} ${item.protocol}'`).join("\n"),
    nftables: ["# Insert these expressions into the existing public-ingress chain before its final reject/drop.",
      "# Namespace DNAT traffic traverses FORWARD; host controller traffic traverses INPUT.",
      ...ports.map(item => `${item.transport} dport ${item.port} counter accept comment \"VPN ${node.id} ${item.protocol}\"`)].join("\n"),
    notes: [
      "Apply OCI entries to the security list or NSG actually attached to this node's VNIC. Preserve its existing rules.",
      "Public clients can have dynamic source addresses. The suggestions use 0.0.0.0/0; narrow sources only when the installation requires it.",
      "UFW commands apply to host listeners. For isolated VPN namespaces, use the installer's scoped DNAT/forward rules instead of copying INPUT rules.",
      "The nftables text contains rule expressions, not a new base chain: an accept in a separate base chain cannot override a later reject.",
      "Do not flush firewall tables or overwrite Docker, SSH, collector or existing tenant rules. A matching rule alone does not prove external reachability.",
      "WireGuard and L2TP use UDP. A successful send or a local listener is not proof that the public UDP ingress works.",
    ],
  };
}

function publicSource(rule: Record<string, unknown>): boolean {
  const source = rule.source;
  if (rule.sourceType !== undefined && rule.sourceType !== "CIDR_BLOCK" || typeof source !== "string") return false;
  // This lane compares rules open to arbitrary NAT/dynamic-address clients.
  return source === "0.0.0.0/0";
}
/** OCI CLI security-list or NSG JSON. It is owner-supplied context, not an authenticated cloud readback. */
export function importOciIngressRules(node: VpnNode, input: unknown, now = Date.now()): VpnNodeCloudRuleReview {
  const value = boundedDocument(input); boundImport(node, value, now);
  if (!record(value.document)) fail("Include the OCI result in the document field.");
  const document = record(value.document.data) ? value.document.data : value.document;
  let rules: unknown = document["ingress-security-rules"] ?? document.ingressSecurityRules;
  if (Array.isArray(value.document.data)) rules = value.document.data;
  if (!Array.isArray(rules) || rules.length > 1000) fail("Expected at most 1000 OCI ingress rules.");
  const matches = node.allowedPorts.map(port => ({...port, matchingRules: rules.filter(rule => {
    if (!record(rule) || rule.direction !== undefined && rule.direction !== "INGRESS" || !publicSource({...rule, sourceType: rule["source-type"] ?? rule.sourceType})) return false;
    if (rule.protocol === "all") return true;
    if (String(rule.protocol) !== (port.transport === "tcp" ? "6" : "17")) return false;
    const options = rule[port.transport + "-options"] ?? rule[port.transport + "Options"];
    if (options === null || options === undefined) return true;
    if (!record(options)) return false;
    const sourceRange = options["source-port-range"] ?? options.sourcePortRange;
    if (sourceRange !== null && sourceRange !== undefined && (!record(sourceRange) || sourceRange.min !== 1 || sourceRange.max !== 65535)) return false;
    const range = options["destination-port-range"] ?? options.destinationPortRange;
    if (range === null || range === undefined) return true;
    return record(range) && Number.isInteger(range.min) && Number.isInteger(range.max) &&
      Number(range.min) >= 1 && Number(range.max) <= 65535 && Number(range.min) <= port.port && Number(range.max) >= port.port;
  }).length}));
  return {source: "oci-json-import", observedAt: value.observedAt as string, assurance: "unverified-import", matches,
    reason: "Owner-supplied OCI rules are matched to this node's configured ports and unrestricted IPv4 sources. VNIC attachment, rule freshness and actual ingress are not independently verified."};
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array { const result = new Uint8Array(a.length + b.length); result.set(a); result.set(b, a.length); return result; }
export function openVpnProbePacket(session: Uint8Array): Uint8Array {
  if (session.length !== 8) fail("An eight-byte probe session is required.");
  const result = new Uint8Array(16); result[1] = 14; result[2] = 7 << 3; result.set(session, 3); return result;
}
export function validOpenVpnProbeReply(bytes: Uint8Array, session: Uint8Array): boolean {
  if (bytes.length < 2 || session.length !== 8) return false;
  const length = bytes[0] * 256 + bytes[1]; if (length < 26 || length > 4096 || bytes.length < length + 2) return false;
  const body = bytes.subarray(2, 2 + length), count = body[9], remote = 10 + count * 4;
  if (body[0] !== 8 << 3 || count < 1 || count > 8 || remote + 12 > body.length || !body.subarray(1, 9).some(Boolean)) return false;
  let ackZero = false;
  for (let index = 0; index < count; index++) if (!body.subarray(10 + index * 4, 14 + index * 4).some(Boolean)) ackZero = true;
  return ackZero && session.every((value, index) => body[remote + index] === value) && !body.subarray(remote + 8, remote + 12).some(Boolean);
}
async function readBounded(socket: ProbeSocket, complete: (data: Uint8Array) => boolean): Promise<Uint8Array> {
  const reader = socket.readable.getReader(); let bytes: Uint8Array = new Uint8Array();
  try {
    while (!complete(bytes)) {
      const result = await reader.read(); if (result.done) break;
      if (bytes.length + result.value.length > 8192) fail("probe_response_limit");
      bytes = concat(bytes, result.value);
    }
    return bytes;
  } finally { reader.releaseLock(); }
}
async function writePacket(socket: ProbeSocket, bytes: Uint8Array) { const writer = socket.writable.getWriter(); try { await writer.write(bytes); } finally { writer.releaseLock(); } }
async function checkTcp(node: VpnNode, port: VpnNodePort, options: ProbeOptions, now: () => number): Promise<VpnNodeIngressCheck> {
  const started = now(), check: VpnNodeIngressCheck = {...port, status: "UNVERIFIED", assurance: "none", latencyMs: null, reason: "", checkedAt: nowIso(now)};
  let socket: ProbeSocket|undefined, connected = false, timer: ReturnType<typeof setTimeout>|undefined;
  const timeout = Math.min(PROBE_TIMEOUT, Math.max(100, options.timeoutMs ?? PROBE_TIMEOUT));
  try {
    const connect = options.connect ?? (await import("cloudflare:sockets")).connect;
    const operation = async () => {
      socket = connect({hostname: node.publicAddress, port: port.port}, {secureTransport: port.protocol === "sstp" ? "starttls" : "off", allowHalfOpen: false});
      void socket.closed.catch(() => {});
      await socket.opened; connected = true; check.latencyMs = Math.max(0, Math.round(now() - started));
      check.status = "OPEN"; check.assurance = "tcp-connect";
      check.reason = "The public IP accepted a TCP connection. Protocol identity is not verified by a TCP connection alone.";
      if (port.protocol === "openvpn") {
        const session = crypto.getRandomValues(new Uint8Array(8)); await writePacket(socket, openVpnProbePacket(session));
        const bytes = await readBounded(socket, data => data.length >= 2 && data.length >= data[0] * 256 + data[1] + 2);
        if (validOpenVpnProbeReply(bytes, session)) { check.assurance = "protocol-response"; check.reason = "An OpenVPN hard-reset reply echoed this probe's random session ID. Tunnel authentication is not tested."; }
        else check.reason = "TCP is reachable, but no matching OpenVPN reset reply was received. Check the listener protocol and tls-auth/tls-crypt policy.";
      } else if (port.protocol === "sstp") {
        socket = socket.startTls({expectedServerHostname: node.vpnEndpoint}); void socket.closed.catch(() => {}); await socket.opened;
        const request = `SSTP_DUPLEX_POST /sra_{BA195980-CD49-458B-9E23-C84EE0ADCD75}/ HTTP/1.1\r\nHost: ${node.vpnEndpoint}:${port.port}\r\nContent-Length: 18446744073709551615\r\nSSTPCORRELATIONID: {${crypto.randomUUID()}}\r\n\r\n`;
        await writePacket(socket, new TextEncoder().encode(request));
        const bytes = await readBounded(socket, data => new TextDecoder().decode(data).includes("\r\n\r\n"));
        const response = new TextDecoder().decode(bytes);
        if (/^HTTP\/1\.[01] 200(?: |\r\n)/.test(response)) { check.assurance = "protocol-response"; check.reason = "Validated TLS and received HTTP 200 for the SSTP duplex request. PPP credentials and a full tunnel are not tested."; }
        else check.reason = "TCP and public TLS are reachable, but the listener did not accept the SSTP duplex request.";
      }
    };
    await Promise.race([operation(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("probe_timeout")), timeout); })]);
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (connected) {
      check.status = "OPEN"; check.assurance = "tcp-connect";
      check.reason = port.protocol === "sstp" ? "TCP is reachable, but SSTP TLS/protocol validation did not complete. A private VPN CA needs the external probe with its trusted CA; TCP reachability does not verify that certificate." :
        "TCP is reachable, but the protocol response did not complete within the bounded check. This does not establish tunnel readiness.";
    } else if (/refused|econnrefused/.test(message)) { check.status = "CLOSED"; check.reason = "The connection was refused. The port may have no listener or an explicit reject rule."; }
    else if (message === "probe_timeout" || /timed out|timeout/.test(message)) { check.status = "FILTERED_OR_BLOCKED"; check.reason = "No TCP connection completed within three seconds. Cloud rules, host rules, routing and service state cannot be distinguished by this timeout."; }
    else { check.status = "UNVERIFIED"; check.reason = "The Worker could not complete this public-IP connection. Its egress restrictions or network path may prevent the probe; inspect the signed node health and external probe."; }
  } finally { if (timer) clearTimeout(timer); if (socket) void socket.close().catch(() => {}); }
  return check;
}

async function dnsCheck(node: VpnNode, options: ProbeOptions): Promise<VpnNodeIngressReport["dns"]> {
  const result = {hostname: node.vpnEndpoint, addresses: [] as string[], matchesPublicAddress: false, reason: "DNS was not verified."};
  const abort = new AbortController(), timer = setTimeout(() => abort.abort(), PROBE_TIMEOUT);
  try {
    const response = await (options.fetch ?? fetch)(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(node.vpnEndpoint)}&type=A`,
      {headers: {accept: "application/dns-json"}, redirect: "error", signal: abort.signal});
    if (!response.ok || Number(response.headers.get("content-length") ?? 0) > 32768) throw new Error();
    const reader = response.body?.getReader(); if (!reader) throw new Error(); let bytes: Uint8Array = new Uint8Array();
    try { while (true) { const part = await reader.read(); if (part.done) break; if (bytes.length + part.value.length > 32768) { await reader.cancel(); throw new Error(); } bytes = concat(bytes, part.value); } } finally { reader.releaseLock(); }
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!record(value) || value.Status !== 0 || !Array.isArray(value.Answer) || value.Answer.length > 32) throw new Error();
    const addresses = value.Answer.filter(item => record(item) && item.type === 1).map(item => (item as Record<string, unknown>).data);
    if (!addresses.length || addresses.some(address => !vpnNodePublicIpv4(address))) { result.reason = "DNS includes a non-public or unsupported address. No probe was sent."; return result; }
    result.addresses = [...new Set(addresses as string[])].sort();
    result.matchesPublicAddress = result.addresses.length === 1 && result.addresses[0] === node.publicAddress;
    result.reason = result.matchesPublicAddress ? "Public DNS matches the saved IPv4 address; probes dial that exact IP." : "DNS does not resolve exclusively to the saved public IP. Save the correct node address before probing.";
  } catch { result.reason = "The fixed DNS-over-HTTPS lookup did not complete. No target connection was attempted."; }
  finally { clearTimeout(timer); }
  return result;
}
export async function probeVpnNodeIngress(node: VpnNode, options: ProbeOptions = {}): Promise<VpnNodeIngressReport> {
  checkNode(node); const now = options.now ?? Date.now, dns = await dnsCheck(node, options);
  const report: VpnNodeIngressReport = {schemaVersion: 1, nodeId: node.id, configurationRevision: node.configurationRevision,
    configurationSha256: node.configurationSha256, checkedAt: nowIso(now), challenge: crypto.randomUUID(), source: "worker",
    externalIngressVerified: false, dns, checks: [], templates: vpnNodeIngressTemplates(node)};
  let next = 0;
  const results: VpnNodeIngressCheck[] = new Array(node.allowedPorts.length);
  await Promise.all(Array.from({length: Math.min(3, node.allowedPorts.length)}, async () => {
    for (;;) { const index = next++; if (index >= node.allowedPorts.length) break; const port = node.allowedPorts[index];
      if (!dns.matchesPublicAddress || port.transport === "udp") results[index] = {...port, status: "UNVERIFIED", assurance: "none", latencyMs: null,
        checkedAt: nowIso(now), reason: !dns.matchesPublicAddress ? dns.reason : "The Worker has no raw UDP socket API. Use a protocol reply from an independent external probe or an actual router handshake; a local listener or sent datagram is insufficient."};
      else results[index] = await checkTcp(node, port, options, now);
    }
  }));
  report.checks = results; return report;
}

/** Imports are scoped, recent and challenge-bound but remain explicitly untrusted.
 * A copied owner JSON document is not a registered observer signature. */
export function importVpnNodeIngress(node: VpnNode, expectedChallenge: string, input: unknown, now = Date.now()): VpnNodeIngressReport {
  const value = boundedDocument(input); boundImport(node, value, now);
  if (value.kind !== "vpn-node-external-ingress" || typeof expectedChallenge !== "string" || !/^[a-zA-Z0-9_-]{16,128}$/.test(expectedChallenge) || value.challenge !== expectedChallenge) fail("The external report does not match the current diagnostic challenge.");
  if (!Array.isArray(value.checks) || value.checks.length !== node.allowedPorts.length) fail("The external report must cover exactly this node's configured ports.");
  const seen = new Set<string>();
  const checks: VpnNodeIngressCheck[] = value.checks.map(item => {
    if (!record(item) || typeof item.protocol !== "string" || seen.has(item.protocol)) fail("Duplicate or invalid protocol evidence.");
    const port = node.allowedPorts.find(port => port.protocol === item.protocol);
    if (!port || item.port !== port.port || item.transport !== port.transport || !["OPEN", "CLOSED", "FILTERED_OR_BLOCKED", "UNVERIFIED"].includes(String(item.status)) ||
        typeof item.reason !== "string" || item.reason.length > 600 || /[\x00-\x08\x0b-\x1f]/.test(item.reason) ||
        item.latencyMs !== null && (typeof item.latencyMs !== "number" || !Number.isFinite(item.latencyMs) || item.latencyMs < 0 || item.latencyMs > 60000)) fail("The external port evidence is invalid.");
    seen.add(item.protocol);
    return {...port, status: "UNVERIFIED", assurance: "unverified-import", latencyMs: item.latencyMs as number|null,
      checkedAt: value.observedAt as string, reason: `External report says ${item.status}: ${item.reason} This imported observation has no registered-vantage signature.`};
  });
  return {schemaVersion: 1, nodeId: node.id, configurationRevision: node.configurationRevision, configurationSha256: node.configurationSha256,
    checkedAt: new Date(now).toISOString(), challenge: expectedChallenge, source: "external-import", externalIngressVerified: false,
    dns: {hostname: node.vpnEndpoint, addresses: [node.publicAddress], matchesPublicAddress: false, reason: "The imported target matches this saved node; its DNS and external vantage are not independently verified."},
    checks, templates: vpnNodeIngressTemplates(node)};
}
