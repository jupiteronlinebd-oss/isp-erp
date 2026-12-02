import { digestHex, isSameOrigin, readSessionToken, type StaffSession } from "./auth.server";
import { requireCollectorOperator, type CatalogEnv } from "./collector-profiles.server";
import { installationTenant } from "./installation-identity.server";
import {
  configuredPasskeyScope,
  loadStaffPasskey,
  verifyNativeAssertion,
  toBase64Url,
  type AssertionWire,
} from "./staff-webauthn.server";
import { readNmsIngestBody } from "./nms-ingest-body.server.mjs";
import { cpeOperations, instanceProfiles, nodeCapabilities, nodeServices, validAction } from "./collector-operations";
import { readMetrics } from "./nms-snmp-secret.server";
import { parseCollection, collectionKeyPrefix } from "./mikrotik-collection.server";
import nodeSource from "../../scripts/mikrotik/collector-node.py?raw";
import healthSource from "../../scripts/mikrotik/oracle-host-health.py?raw";
const agentSource = nodeSource.replace("# INSERT_SHARED_HOST_SENSORS", () => healthSource);

type Env = CatalogEnv & {
  STAFF_WEBAUTHN_ORIGIN?: string;
  BACKUPS?: R2Bucket;
  COLLECTOR_VAULT_DATABASE_ID?: string;
};
const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
const fail = (status: number, message: string): never => {
  throw reply({ error: message }, status);
};
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{64}$/;
const diagnosticDevice =
  "lower(coalesce(status,'')) NOT IN ('inactive','disabled','archived','retired','decommissioned')";
const token = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) => x.toString(16).padStart(2, "0")).join("");
async function payload(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) return fail(415, "JSON required");
  const parsed = await readNmsIngestBody(request, 8192);
  if (!parsed.ok) return fail(parsed.reason === "too_large" ? 413 : 400, "Invalid request body");
  if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body))
    return fail(400, "Object required");
  return parsed.body as Record<string, unknown>;
}
type Intent = { op: string; node: string; target: string; pop: number };
function intent(input: Record<string, unknown>): Intent {
  const { op, node, target, pop } = input;
  if (typeof op !== "string" || typeof target !== "string" || typeof node !== "string")
    return fail(400, "Invalid host action");
  if (
    ((op === "enroll" && node === "") ||
      (op === "pair" &&
        typeof node === "string" &&
        node.length === 101 &&
        uuid.test(node.slice(0, 36)) &&
        node[36] === "." &&
        hex.test(node.slice(37)))) &&
    /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(target) &&
    typeof pop === "number" &&
    Number.isSafeInteger(pop) &&
    pop > 0
  )
    return { op, node, target, pop };
  if (op === "vault-download" && node === "" && /^\d{4}-\d{2}-\d{2}$/.test(target))
    return { op, node, target, pop: 0 };
  if (uuid.test(node) && ((op === "revoke" && target === "host") || validAction(op, target)))
    return { op, node, target, pop: 0 };
  return fail(400, "Unknown action or target");
}
async function allowed(env: Env, tenant: string, a: Intent) {
  if (tenant!=="owner_standalone"&&["deploy-now","vault-sync","vault-restore-drill","vault-download","pair"].includes(a.op))return fail(403,"Installation owner required");
  if (a.op === "vault-download") {
    if (!env.BACKUPS || !uuid.test(env.COLLECTOR_VAULT_DATABASE_ID ?? "") || tenant !== "owner_standalone")
      return fail(403, "Offline vault download is unavailable");
    return;
  }
  if (a.op === "enroll" || a.op === "pair") {
    if (a.op === "pair" && tenant !== "owner_standalone") return fail(403, "Installation owner required");
    const row = await env.DB.prepare("SELECT id FROM pops WHERE id=? AND status='active'")
      .bind(a.pop)
      .first();
    if (!row) return fail(404, "POP unavailable");
    return;
  }
  const node = await env.DB.prepare(
    "SELECT pop_id,capabilities,targets,last_seen_at>=datetime('now','-3 minutes') AS fresh FROM collector_hosts WHERE tenant_id=? AND id=? AND enabled=1",
  )
    .bind(tenant, a.node)
    .first<{ pop_id: number; capabilities: string; targets: string; fresh: number }>();
  if (!node) return fail(404, "Node unavailable");
  if (a.op === "revoke") return;
  if (!node.fresh || !JSON.parse(node.capabilities).includes(a.op))
    return fail(409, "The node must be online and support this action");
  if (
    (nodeServices.some((s) => s === a.target) || a.op.startsWith("instance-")) &&
    !JSON.parse(node.targets).includes(a.target)
  )
    return fail(409, "Service or container template unavailable on this host");
  if (a.op === "deploy-now" && tenant !== "owner_standalone") return fail(403, "Installation owner required");
  if (["ping", "traceroute", "port-check"].includes(a.op)) {
    const device = await env.DB.prepare(
      `SELECT id FROM network_devices WHERE id=? AND pop_id=? AND ${diagnosticDevice}`,
    )
      .bind(Number(a.target), node.pop_id)
      .first();
    if (!device) return fail(404, "Device outside node POP");
  }
}
async function adminAction(
  env: Env,
  request: Request,
  staff: StaffSession,
  tenant: string,
  b: Record<string, unknown>,
) {
  const a = intent(b);
  await allowed(env, tenant, a);
  const session = readSessionToken(request),
    scope = configuredPasskeyScope(env, staff.staffId, request);
  if (!scope || scope.tenantId !== tenant || !session)
    return fail(403, "Configure staff passkeys and sign in to this installation");
  const credential = await loadStaffPasskey(env.DB, scope);
  const auth = await env.DB.prepare(
    "SELECT a.password_hash FROM staff_auth a JOIN hrm_staff_account_controls c ON c.staff_id=a.staff_id WHERE a.staff_id=? AND c.staff_passkey_required=1",
  )
    .bind(staff.staffId)
    .first<{ password_hash: string }>();
  if (!credential || credential.origin !== scope.origin || !auth)
    return fail(403, "Enroll a staff passkey before managing hosts");
  const bound = await digestHex(JSON.stringify([scope.origin, a])),
    sessionBinding = await digestHex(session),
    fence = await digestHex("collector-action|" + auth.password_hash);
  const now = Date.now(),
    db = env.DB;
  if (b.phase === "challenge") {
    const challenge = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const [, r] = await db.batch([
      db
        .prepare(
          "DELETE FROM collector_maintenance_challenges WHERE expires_ms<=? OR (tenant_id=? AND staff_id=? AND session_binding=?)",
        )
        .bind(now, tenant, staff.staffId, sessionBinding),
      db
        .prepare("INSERT INTO collector_maintenance_challenges VALUES(?,?,?,?,?,?,?)")
        .bind(await digestHex(challenge), tenant, staff.staffId, sessionBinding, bound, fence, now + 120000),
    ]);
    if (!r.meta.changes) return fail(409, "Request a new challenge");
    return reply({ challenge, rpId: scope.rpId, credentialId: credential.credential_id });
  }
  if (b.phase !== "confirm" || typeof b.challenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(b.challenge))
    return fail(400, "Valid challenge required");
  let count: number;
  try {
    count = await verifyNativeAssertion(
      scope,
      b.challenge,
      {
        credentialId: credential.credential_id,
        x: credential.public_key_x,
        y: credential.public_key_y,
        signCount: credential.sign_count,
      },
      b.assertion as AssertionWire,
    );
  } catch {
    return fail(403, "Passkey verification failed");
  }
  const consume = db
    .prepare(
      `DELETE FROM collector_maintenance_challenges WHERE challenge_hash=? AND tenant_id=? AND staff_id=? AND session_binding=? AND action_binding=? AND account_fence=? AND expires_ms>?
    AND EXISTS(SELECT 1 FROM staff_auth WHERE staff_id=? AND password_hash=?)
    AND EXISTS(SELECT 1 FROM staff_passkey_credentials WHERE tenant_id=? AND staff_id=? AND credential_id=? AND sign_count=?)
    AND EXISTS(SELECT 1 FROM staff_auth_session_records WHERE tenant_id=? AND staff_id=? AND session_digest=? AND revoked_at_ms IS NULL AND expires_at_ms>?)`,
    )
    .bind(
      await digestHex(b.challenge),
      tenant,
      staff.staffId,
      sessionBinding,
      bound,
      fence,
      now,
      staff.staffId,
      auth.password_hash,
      tenant,
      staff.staffId,
      credential.credential_id,
      credential.sign_count,
      tenant,
      staff.staffId,
      sessionBinding,
      now,
    );
  const advance = db
    .prepare(
      "UPDATE staff_passkey_credentials SET sign_count=? WHERE changes()=1 AND tenant_id=? AND staff_id=? AND credential_id=?",
    )
    .bind(count, tenant, staff.staffId, credential.credential_id);
  const id = crypto.randomUUID(),
    secret = ["enroll", "vault-download"].includes(a.op) ? token() : "";
  const write =
    a.op === "vault-download"
      ? db
          .prepare("INSERT INTO collector_vault_downloads SELECT ?,?,?,?,?,? WHERE changes()=1")
          .bind(await digestHex(secret), tenant, staff.staffId, sessionBinding, a.target, now + 60000)
      : a.op === "pair"
        ? db
            .prepare(
              `INSERT INTO collector_hosts(tenant_id,id,name,pop_id,token_hash,enrollment_until,created_by)
            SELECT ?,?,?,id,?,0,? FROM pops WHERE id=? AND status='active' AND changes()=1
            ON CONFLICT DO NOTHING`,
            )
            .bind(tenant, a.node.slice(0, 36), a.target, a.node.slice(37), staff.staffId, a.pop)
        : a.op === "enroll"
          ? db
              .prepare(
                `INSERT INTO collector_hosts(tenant_id,id,name,pop_id,enrollment_hash,enrollment_until,created_by)
      SELECT ?,?,?,id,?,?,? FROM pops WHERE id=? AND status='active' AND changes()=1
      ON CONFLICT(tenant_id,name) DO UPDATE SET enrollment_hash=excluded.enrollment_hash,
        enrollment_until=excluded.enrollment_until,created_by=excluded.created_by
      WHERE collector_hosts.enabled=1 AND collector_hosts.token_hash IS NULL
        AND collector_hosts.pop_id=excluded.pop_id AND collector_hosts.enrollment_until<=?
      RETURNING id`,
              )
              .bind(tenant, id, a.target, await digestHex(secret), now + 600000, staff.staffId, a.pop, now)
          : a.op === "revoke"
            ? db
                .prepare(
                  "UPDATE collector_hosts SET enabled=0,token_hash=NULL,enrollment_hash=NULL WHERE tenant_id=? AND id=? AND enabled=1 AND changes()=1",
                )
                .bind(tenant, a.node)
            : db
                .prepare(
                  `INSERT INTO collector_host_actions(tenant_id,id,node_id,operation,target,staff_id,created_ms,expires_ms)
      SELECT tenant_id,?,id,?,?,?,?,? FROM collector_hosts WHERE tenant_id=? AND id=? AND enabled=1 AND changes()=1
      AND NOT EXISTS(SELECT 1 FROM collector_host_actions WHERE tenant_id=? AND node_id=? AND status IN ('pending','claimed') AND operation NOT LIKE 'cpe-%' AND expires_ms>?)`,
                )
                .bind(
                  id,
                  a.op,
                  a.target,
                  staff.staffId,
                  now,
                  // ACS restart includes stop + cold startup health gates and heartbeat/ACK overhead.
                  now + (a.op.startsWith("vault-") ? 7500000
                    : a.target === "genieacs" && ["start", "stop", "restart"].includes(a.op) ? 750000
                    : 120000),
                  tenant,
                  a.node,
                  tenant,
                  a.node,
                  now,
                );
  const ops = [consume, advance, write];
  if (a.op === "enroll")
    ops.push(
      db
        .prepare(
          `INSERT INTO collector_host_audit(tenant_id,node_id,actor_id,event)
    SELECT tenant_id,id,?,CASE WHEN id=? THEN 'enrollment.issued' ELSE 'enrollment.renewed' END
    FROM collector_hosts WHERE tenant_id=? AND name=? AND changes()=1`,
        )
        .bind(staff.staffId, id, tenant, a.target),
    );
  if (a.op === "vault-download")
    ops.push(
      db
        .prepare(
          "INSERT INTO collector_host_audit(tenant_id,node_id,actor_id,event) SELECT ?,?,?,? WHERE changes()=1",
        )
        .bind(tenant, "vault", staff.staffId, "download.authorized." + a.target),
    );
  if (a.op === "revoke")
    ops.push(
      db
        .prepare(
          "INSERT INTO collector_host_audit(tenant_id,node_id,actor_id,event) SELECT ?,?,?,'host.revoked' WHERE changes()=1",
        )
        .bind(tenant, a.node, staff.staffId),
    );
  const outcome = await db.batch(ops);
  if (!outcome.every((row) => Number(row.meta.changes) > 0))
    return fail(409, "Action expired, already used, or another action is pending");
  if (a.op === "enroll")
    return reply({
      id: (outcome[2].results[0] as { id: string }).id,
      enrollment: secret,
      installer_sha256: await digestHex(agentSource),
    });
  if (a.op === "vault-download") return reply({ download: secret });
  return reply({
    id: a.op === "pair" ? a.node.slice(0, 36) : id,
    state: a.op === "pair" ? "paired" : a.op === "revoke" ? "revoked" : "pending",
  });
}
export async function hostAdmin(request: Request, env: Env) {
  const staff = await requireCollectorOperator(env, request),
    tenant = await installationTenant(env);
  if (request.method === "POST") {
    if (!isSameOrigin(request)) return fail(403, "Origin mismatch");
    if (request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
      if (!request.body || Number(request.headers.get("Content-Length")) > 100)
        return fail(400, "Invalid download");
      const reader = request.body.getReader();
      let input = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (input.length + value.byteLength > 100) {
            await reader.cancel();
            return fail(400, "Invalid download");
          }
          input += new TextDecoder().decode(value);
        }
      } finally {
        reader.releaseLock();
      }
      const key = new URLSearchParams(input).get("ticket") ?? "";
      const session = readSessionToken(request);
      if (
        !hex.test(key) ||
        !session ||
        !env.BACKUPS ||
        tenant !== "owner_standalone" ||
        !uuid.test(env.COLLECTOR_VAULT_DATABASE_ID ?? "")
      )
        return fail(403, "Vault unavailable");
      const row = await env.DB.prepare(
        "DELETE FROM collector_vault_downloads WHERE token_hash=? AND tenant_id=? AND staff_id=? AND session_binding=? AND expires_ms>? RETURNING archive_day",
      )
        .bind(await digestHex(key), tenant, staff.staffId, await digestHex(session), Date.now())
        .first<{ archive_day: string }>();
      if (!row) return fail(403, "Download expired");
      const prefix = "host-vault-v1/" + env.COLLECTOR_VAULT_DATABASE_ID + "/" + row.archive_day + "/";
      const [manifest, seal] = await Promise.all([
        env.BACKUPS.get(prefix + "receipt.json"),
        env.BACKUPS.get(prefix + "verified.sha256"),
      ]);
      if (!manifest || manifest.size > 4194304 || !seal || seal.size > 65)
        return fail(404, "No verified snapshot for this day");
      const raw = await manifest.text();
      if ((await digestHex(raw)) !== (await seal.text()).trim())
        return fail(409, "Snapshot receipt mismatch");
      const receipt = JSON.parse(raw) as {
        format: string;
        database: string;
        day: string;
        ciphertext_sha256: string;
      };
      if (
        receipt.format !== "host-vault-v1" ||
        receipt.database !== env.COLLECTOR_VAULT_DATABASE_ID ||
        receipt.day !== row.archive_day ||
        !hex.test(receipt.ciphertext_sha256)
      )
        return fail(409, "Invalid vault receipt");
      const object = await env.BACKUPS.get(prefix + "database.sql.age");
      if (!object) return fail(404, "Encrypted archive unavailable");
      return new Response(object.body, {
        headers: {
          "Cache-Control": "private, no-store",
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="erp-' + row.archive_day + '.sql.age"',
          "X-Content-SHA256": receipt.ciphertext_sha256,
        },
      });
    }
    return adminAction(env, request, staff, tenant, await payload(request));
  }
  if (request.method !== "GET") return fail(405, "Unsupported method");
  const db = env.DB;
  const [nodes, jobs, pops, devices, releases] = await db.batch([
    db
      .prepare(
        "SELECT id,name,pop_id,enabled,last_seen_at,json_extract(metrics,'$.agent_version') AS version,capabilities,targets,CASE WHEN last_seen_at>=datetime('now','-3 minutes') THEN metrics END AS metrics,last_seen_at>=datetime('now','-3 minutes') AS online FROM collector_hosts WHERE tenant_id=? ORDER BY name",
      )
      .bind(tenant),
    db
      .prepare(
        "SELECT id,node_id,operation,target,CASE WHEN status IN ('pending','claimed') AND expires_ms<? THEN 'expired' ELSE status END AS status,result FROM collector_host_actions WHERE tenant_id=? AND operation NOT LIKE 'cpe-%' ORDER BY created_ms DESC LIMIT 30",
      )
      .bind(Date.now(), tenant),
    db.prepare("SELECT id,name FROM pops WHERE status='active' ORDER BY name"),
    db.prepare(
      `SELECT id,name,pop_id FROM network_devices WHERE pop_id IS NOT NULL AND ${diagnosticDevice} ORDER BY name`,
    ),
    db
      .prepare(
        "SELECT node_id,event FROM collector_host_audit WHERE tenant_id=? AND event LIKE 'deploy %' ORDER BY substr(event,8,20) DESC, seq DESC LIMIT 100",
      )
      .bind(tenant),
  ]);
  return reply({
    nodes: nodes.results,
    actions: jobs.results,
    releases: releases.results,
    pops: pops.results,
    devices: devices.results,
    vaultDownloads:
      tenant === "owner_standalone" && !!env.BACKUPS && uuid.test(env.COLLECTOR_VAULT_DATABASE_ID ?? ""),
  });
}
export async function collectionEvidence(request: Request, env: Env) {
  await requireCollectorOperator(env, request);
  const samples = [
    "network_ingest_events",
    "network_router_ping_samples",
    "network_traffic_samples",
    "network_router_link_events",
    "network_accounting_events",
  ];
  const latest = samples
    .map(
      (table) =>
        `coalesce((SELECT received_at FROM ${table} WHERE router_id=t.id ORDER BY received_at DESC LIMIT 1),'')`,
    )
    .join(",");
  const [routers, agents] = await env.DB.batch<{
    id: number;
    name: string;
    kind: string;
    enabled: number;
    policy: string | null;
    collection_active: number;
    last_ingest_at: string | null;
  }>([
    env.DB.prepare(
      `SELECT t.id,t.name,'router' AS kind,t.is_active AND coalesce(m.is_active,1) AS enabled,COALESCE(si.value,st.value) AS policy,
      NULLIF(max(coalesce(rt.received_at,''),${latest}),'') AS last_ingest_at
      FROM network_ingest_routers t LEFT JOIN erp_mikrotik_routers m ON m.id=t.mikrotik_router_id
      LEFT JOIN network_router_telemetry rt ON rt.router_id=t.id LEFT JOIN settings si ON si.key=?||m.id LEFT JOIN settings st ON st.key=?||t.id
      UNION ALL SELECT m.id,m.name,'inventory',m.is_active,si.value,NULL FROM erp_mikrotik_routers m LEFT JOIN settings si ON si.key=?||m.id
      WHERE NOT EXISTS(SELECT 1 FROM network_ingest_routers t WHERE t.mikrotik_router_id=m.id) ORDER BY 2,1`,
    ).bind(
      collectionKeyPrefix + "inventory.",
      collectionKeyPrefix + "telemetry.",
      collectionKeyPrefix + "inventory.",
    ),
    env.DB.prepare(`SELECT a.id,a.agent_name AS name,a.is_active AS collection_active,
      (SELECT e.received_at FROM nms_ingest_events e WHERE e.agent_id=a.id AND e.rejected_reason IS NULL ORDER BY e.received_at DESC LIMIT 1) AS last_ingest_at
      FROM nms_agent_registrations a ORDER BY a.agent_name,a.id`),
  ]);
  return reply({
    profiles: [
      ...routers.results.map((r) => ({
        kind: r.kind,
        id: r.id,
        name: r.name,
        collection_active: !!r.enabled && Object.values(parseCollection(r.policy)).some(Boolean),
        last_ingest_at: r.last_ingest_at,
      })),
      ...agents.results.map((r) => ({ ...r, kind: "collector", collection_active: !!r.collection_active })),
    ],
  });
}
export function hostInstaller() {
  return new Response(agentSource, {
    headers: {
      "Content-Type": "text/plain; charset=UTF-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
function nodeMetrics(metrics:unknown,version:unknown){
  const sensors=readMetrics(metrics);
  return typeof version==="string"&&/^[a-f0-9]{64}$/.test(version)?{...sensors,agent_version:version}:sensors;
}
export async function hostMachine(request: Request, env: Env) {
  const tenant = await installationTenant(env),
    db = env.DB,
    raw = request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!raw) return fail(401, "Node credential required");
  const digest = await digestHex(raw),
    b = await payload(request),
    now = Date.now();
  if (typeof b.node !== "string" || !uuid.test(b.node)) return fail(400, "Invalid node");
  if (b.op === "activate") {
    if (typeof b.key_hash !== "string" || !hex.test(b.key_hash) || b.key_hash === digest)
      return fail(400, "Invalid node key");
    const result = await db
      .prepare(
        `UPDATE collector_hosts SET token_hash=?,enrollment_hash=NULL WHERE tenant_id=? AND id=? AND enabled=1 AND token_hash IS NULL AND enrollment_hash=? AND enrollment_until>?`,
      )
      .bind(b.key_hash, tenant, b.node, digest, now)
      .run();
    return result.meta.changes ? reply({ active: true }) : fail(403, "Expired or consumed enrollment");
  }
  const node = await db
    .prepare("SELECT pop_id FROM collector_hosts WHERE tenant_id=? AND id=? AND token_hash=? AND enabled=1")
    .bind(tenant, b.node, digest)
    .first<{ pop_id: number }>();
  if (!node) return fail(401, "Invalid node credential");
  if (["cpe-poll", "cpe-authorize", "cpe-ack"].includes(String(b.op))) {
    const support = await import("./customer-router-support.server");
    const scope = { tenant, nodeId: b.node, popId: node.pop_id, tokenHash: digest };
    if (b.op === "cpe-poll") return support.claimCpeSupportJob(env, scope, b);
    if (b.op === "cpe-authorize") return support.authorizeCpeSupportJob(env, scope, b);
    return support.ackCpeSupportJob(env, scope, b);
  }
  if (b.op === "deploy-event") {
    if (tenant !== "owner_standalone") return fail(403, "Installation owner required");
    if (
      typeof b.id !== "string" ||
      !uuid.test(b.id) ||
      typeof b.event !== "string" ||
      !/^deploy [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z (?:[a-f0-9]{40}|unknown) [a-z-]{1,32} (?:started|passed|failed|held)(?: [a-zA-Z0-9_./-]{1,120})?$/.test(
        b.event,
      )
    )
      return fail(400, "Invalid release event");
    await db
      .prepare(
        `INSERT INTO collector_host_audit(tenant_id,node_id,action_id,event)
      SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM collector_hosts WHERE tenant_id=? AND id=? AND enabled=1 AND token_hash=?)
      AND NOT EXISTS(SELECT 1 FROM collector_host_audit WHERE tenant_id=? AND node_id=? AND action_id=? AND event LIKE 'deploy %')`,
      )
      .bind(tenant, b.node, b.id, b.event, tenant, b.node, digest, tenant, b.node, b.id)
      .run();
    return reply({ accepted: true });
  }
  if (b.op === "identify") return reply({ active: true });
  if (b.op === "heartbeat") {
    await db
      .prepare(
        `UPDATE collector_hosts SET metrics=?,last_seen_at=CURRENT_TIMESTAMP
      WHERE tenant_id=? AND id=? AND token_hash=? AND enabled=1
      AND (last_seen_at IS NULL OR last_seen_at<=datetime('now','-1 minute'))`,
      )
      .bind(JSON.stringify(nodeMetrics(b.metrics,b.version)), tenant, b.node, digest)
      .run();
    return reply({ accepted: true });
  }
  const fence =
    "EXISTS(SELECT 1 FROM collector_hosts WHERE tenant_id=? AND id=? AND token_hash=? AND enabled=1)";
  if (b.op === "ack") {
    if (
      typeof b.id !== "string" ||
      !uuid.test(b.id) ||
      typeof b.lease !== "string" ||
      !uuid.test(b.lease) ||
      typeof b.ok !== "boolean" ||
      typeof b.result !== "string" ||
      b.result.length > 2048 ||
      /[^\x20-\x7e\n]/.test(b.result)
    )
      return fail(400, "Invalid receipt");
    const state = b.ok ? "passed" : "failed";
    const r = await db
      .prepare(
        `UPDATE collector_host_actions SET status=?,result=? WHERE tenant_id=? AND node_id=? AND id=? AND status='claimed' AND lease=? AND expires_ms>? AND operation NOT LIKE 'cpe-%' AND ${fence}`,
      )
      .bind(state, b.result, tenant, b.node, b.id, b.lease, now, tenant, b.node, digest)
      .run();
    if (!r.meta.changes) {
      const exact = await db
        .prepare(
          "SELECT 1 FROM collector_host_actions WHERE tenant_id=? AND node_id=? AND id=? AND lease=? AND status=? AND result=? AND operation NOT LIKE 'cpe-%'",
        )
        .bind(tenant, b.node, b.id, b.lease, state, b.result)
        .first();
      if (!exact) return fail(409, "Lease expired or superseded");
    }
    return reply({ accepted: true });
  }
  if (
    b.op !== "poll" ||
    !Array.isArray(b.capabilities) ||
    b.capabilities.length > nodeCapabilities.length ||
    !b.capabilities.every((v) => nodeCapabilities.some((op) => v === op))
  )
    return fail(400, "Invalid capability set");
  const caps = JSON.stringify([...new Set(b.capabilities)].sort()),
    lease = crypto.randomUUID();
  const offered = b.targets ?? [];
  if (
    !Array.isArray(offered) ||
    offered.length > instanceProfiles.length + nodeServices.length ||
    !offered.every((v) => [...instanceProfiles, ...nodeServices].some((s) => s === v))
  )
    return fail(400, "Invalid host targets");
  const targets = JSON.stringify([...new Set(offered)].sort());
  const [, , claims] = await db.batch<{ id: string; operation: string; target: string; expires_ms: number }>([
    db
      .prepare(
        "UPDATE collector_hosts SET capabilities=?,targets=?,metrics=?,last_seen_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=? AND enabled=1 AND token_hash=? AND (last_seen_at IS NULL OR last_seen_at<datetime('now','-1 minute') OR capabilities<>? OR targets<>?)",
      )
      .bind(caps, targets, JSON.stringify(nodeMetrics(b.metrics,b.version)), tenant, b.node, digest, caps, targets),
    db
      .prepare(
        "UPDATE collector_host_actions SET status='expired' WHERE tenant_id=? AND node_id=? AND status IN ('pending','claimed') AND operation NOT LIKE 'cpe-%' AND expires_ms<=?",
      )
      .bind(tenant, b.node, now),
    db
      .prepare(
        `UPDATE collector_host_actions SET status='claimed',lease=? WHERE tenant_id=? AND node_id=? AND id=(SELECT id FROM collector_host_actions WHERE tenant_id=? AND node_id=? AND status='pending' AND operation IN (SELECT value FROM json_each(?)) AND expires_ms>? ORDER BY created_ms LIMIT 1) AND ${fence} RETURNING id,operation,target,expires_ms`,
      )
      .bind(lease, tenant, b.node, tenant, b.node, JSON.stringify(JSON.parse(caps).filter((op: string) => !cpeOperations.some((cpe) => cpe === op))), now, tenant, b.node, digest),
  ]);
  const job = claims.results[0];
  if (!job) return reply({ job: null });
  if (["ping", "traceroute", "port-check"].includes(job.operation)) {
    const device = await db
      .prepare(
        `SELECT coalesce(management_host,ip_address) AS address${job.operation === "port-check" ? ",management_port AS port" : ""} FROM network_devices WHERE id=? AND pop_id=? AND ${diagnosticDevice}`,
      )
      .bind(Number(job.target), node.pop_id)
      .first<{ address: string; port?: number }>();
    return reply({ job: { ...job, lease, address: device?.address ?? null, port: device?.port } });
  }
  return reply({ job: { ...job, lease } });
}
