// Self-hosted queue endpoint for the existing ERP relay providers. One configuration per installation.
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

const channels = ["android_sim_gateway", "whatsapp_qr_api"];
const sum = (value) => createHash("sha256").update(value).digest();
const same = (a, b) => typeof a === "string" && typeof b === "string" && timingSafeEqual(sum(a), sum(b));
function error(status, message) {
  throw Object.assign(new Error(message), { status });
}
function validate(config) {
  if (
    !/^[a-z0-9_-]{1,64}$/.test(config.tenant) ||
    !/^\d+$/.test(String(config.port)) ||
    Number(config.port) < 1 ||
    Number(config.port) > 65535 ||
    !/^[a-f0-9]{64}$/.test(config.storage_key)
  )
    throw Error("Invalid bridge configuration");
  const keys = [config.storage_key, config.erp_token];
  for (const name of Object.keys(config.channels)) {
    if (!channels.includes(name)) throw Error("Invalid relay channel");
    keys.push(config.channels[name]);
  }
  if (
    keys.length < 3 ||
    keys.some((k) => typeof k !== "string" || !/^[a-f0-9]{64}$/.test(k)) ||
    new Set(keys).size !== keys.length
  )
    throw Error("Distinct credentials required");
}
export function openBridge(config, file) {
  validate(config);
  const db = new DatabaseSync(file),
    key = Buffer.from(config.storage_key, "hex");
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS binding(id INTEGER PRIMARY KEY CHECK(id=1),tag TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS queue(id TEXT PRIMARY KEY,provider TEXT NOT NULL,dedupe TEXT UNIQUE,fingerprint TEXT NOT NULL,
      sealed BLOB,status TEXT NOT NULL CHECK(status IN ('queued','claimed','accepted','failed','unknown')),lease TEXT,created INTEGER NOT NULL,expires INTEGER);
    CREATE INDEX IF NOT EXISTS bridge_poll ON queue(provider,status,created);`);
  const tag = createHmac("sha256", key)
    .update("ERP-relay|" + config.tenant)
    .digest("hex");
  db.prepare("INSERT OR IGNORE INTO binding VALUES(1,?)").run(tag);
  if (db.prepare("SELECT tag FROM binding WHERE id=1").get().tag !== tag) {
    db.close();
    throw Error("Queue storage binding mismatch");
  }
  function wrap(id, provider, data) {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(JSON.stringify([config.tenant, id, provider])));
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  }
  function open(row) {
    const packed = Buffer.from(row.sealed),
      cipher = createDecipheriv("aes-256-gcm", key, packed.subarray(0, 12));
    cipher.setAAD(Buffer.from(JSON.stringify([config.tenant, row.id, row.provider])));
    cipher.setAuthTag(packed.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(packed.subarray(28)), cipher.final()]).toString());
  }
  function act(route, token, b, idempotency) {
    const now = Date.now(),
      provider = b?.provider;
    if (!Object.hasOwn(config.channels, provider)) return error(403, "Channel unavailable");
    if (route === "/queue") {
      if (!same(token, config.erp_token)) return error(401, "Authentication required");
      if (
        typeof b.to !== "string" ||
        !/^\+?[1-9]\d{7,14}$/.test(b.to) ||
        typeof b.message !== "string" ||
        !b.message.trim() ||
        b.message.length > 640 ||
        typeof b.sender !== "string" ||
        b.sender.length > 100
      )
        return error(400, "Invalid notification");
      if (idempotency !== undefined && !/^[a-zA-Z0-9._:-]{1,128}$/.test(idempotency))
        return error(400, "Invalid idempotency key");
      const data = JSON.stringify({ to: b.to, message: b.message, sender: b.sender }),
        id = randomUUID();
      const fingerprint = createHmac("sha256", key).update(data).digest("hex"),
        dedupe = idempotency ? provider + ":" + idempotency : null;
      const existing = dedupe && db.prepare("SELECT id,fingerprint FROM queue WHERE dedupe=?").get(dedupe);
      if (existing) {
        if (existing.fingerprint !== fingerprint) return error(409, "Conflicting notification");
        return { accepted: true, message_id: existing.id };
      }
      if (db.prepare("SELECT count(*) AS n FROM queue WHERE status IN ('queued','claimed')").get().n >= 5000)
        return error(503, "Queue full");
      db.prepare(
        "INSERT INTO queue(id,provider,dedupe,fingerprint,sealed,status,created) VALUES(?,?,?,?,?,'queued',?)",
      ).run(id, provider, dedupe, fingerprint, wrap(id, provider, data), now);
      return { accepted: true, message_id: id };
    }
    if (!same(token, config.channels[provider])) return error(401, "Paired device credential required");
    if (route === "/device/poll") {
      const lease = randomUUID();
      db.prepare(
        "UPDATE queue SET status='unknown',sealed=NULL WHERE provider=? AND status='claimed' AND expires<?",
      ).run(provider, now);
      const row = db
        .prepare(
          "UPDATE queue SET status='claimed',lease=?,expires=? WHERE id=(SELECT id FROM queue WHERE provider=? AND status='queued' ORDER BY created,id LIMIT 1) RETURNING *",
        )
        .get(lease, now + 300000, provider);
      return { job: row ? { id: row.id, lease: row.lease, ...open(row) } : null };
    }
    if (route === "/device/ack") {
      if (
        !["accepted", "failed", "unknown"].includes(b.status) ||
        typeof b.id !== "string" ||
        typeof b.lease !== "string"
      )
        return error(400, "Invalid acknowledgment");
      const row = db
        .prepare("SELECT status,expires FROM queue WHERE id=? AND lease=? AND provider=?")
        .get(b.id, b.lease, provider);
      if (!row) return error(409, "Unknown lease");
      if (row.status === b.status) return { ok: true };
      if (row.status !== "claimed" || row.expires < now) return error(409, "Expired lease");
      db.prepare("UPDATE queue SET status=?,sealed=NULL WHERE id=? AND status='claimed'").run(b.status, b.id);
      return { ok: true };
    }
    return error(404, "Unknown endpoint");
  }
  const server = createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      const route = req.url === "/queue/android_sim_gateway" ? "/queue" : req.url;
      if (req.method !== "POST" || !["/queue", "/device/poll", "/device/ack"].includes(route))
        return reply(404, { error: "Unknown endpoint" });
      if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""))
        return reply(415, { error: "JSON required" });
      if (!/^Bearer [a-f0-9]{64}$/.test(req.headers.authorization ?? ""))
        return reply(401, { error: "Authentication required" });
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8192) return reply(413, { error: "Request too large" });
        chunks.push(chunk);
      }
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString());
      } catch {
        return reply(400, { error: "Invalid JSON" });
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload))
        return reply(400, { error: "Object required" });
      if (req.url === "/queue/android_sim_gateway") {
        if (payload.provider !== undefined && payload.provider !== "android_sim_gateway")
          return reply(400, { error: "Provider mismatch" });
        payload.provider = "android_sim_gateway";
      }
      return reply(
        200,
        act(route, req.headers.authorization.slice(7), payload, req.headers["idempotency-key"]),
      );
    } catch (e) {
      return reply(e.status ?? 500, { error: e.status ? e.message : "Bridge unavailable" });
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  function prune() {
    const now = Date.now();
    db.prepare("DELETE FROM queue WHERE status IN ('accepted','failed','unknown') AND created<?").run(
      now - 30 * 86400000,
    );
    db.prepare("UPDATE queue SET status='failed',sealed=NULL WHERE status='queued' AND created<?").run(
      now - 7 * 86400000,
    );
  }
  return { server, act, prune, close: () => db.close() };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const config = JSON.parse(readFileSync(join(process.env.CREDENTIALS_DIRECTORY, "bridge.json"), "utf8"));
  const bridge = openBridge(config, join(process.env.STATE_DIRECTORY, "bridge.sqlite"));
  bridge.prune();
  setInterval(bridge.prune, 3600000).unref();
  bridge.server.listen(Number(config.port), "127.0.0.1");
}
