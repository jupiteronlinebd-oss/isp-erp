import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { openBridge } from "./mikrotik/collector-notification-bridge.mjs";
const dir = mkdtempSync(join(tmpdir(), "collector-bridge-test-")),
  dbfile = join(dir, "bridge.sqlite");
const key = () => randomBytes(32).toString("hex"),
  sms = "android_sim_gateway",
  wa = "whatsapp_qr_api";
const cfg = {
  tenant: "fixture",
  port: 10443,
  storage_key: key(),
  erp_token: key(),
  channels: { [sms]: key(), [wa]: key() },
};
const body = { provider: sms, to: "8801000000000", message: "Synthetic private fixture", sender: "test" };
let bridge = openBridge(cfg, dbfile);
try {
  const post = (b, k, id) => bridge.act("/queue", k, b, id);
  assert.throws(() => post(body, cfg.channels[sms]), /Authentication/);
  const first = post(body, cfg.erp_token, "bill-fixture-1");
  assert.deepEqual(post(body, cfg.erp_token, "bill-fixture-1"), first);
  assert.throws(
    () => post({ ...body, message: "different" }, cfg.erp_token, "bill-fixture-1"),
    /Conflicting/,
  );
  bridge.close();
  assert.ok(!readFileSync(dbfile).includes(Buffer.from(body.message)));
  bridge = openBridge(cfg, dbfile);
  const poll = (p) => bridge.act("/device/poll", cfg.channels[p], { provider: p }).job;
  assert.equal(poll(wa), null);
  const job = poll(sms);
  assert.equal(job.message, body.message);
  assert.equal(poll(sms), null);
  const ack = { id: job.id, lease: job.lease, status: "accepted", provider: sms };
  assert.throws(() => bridge.act("/device/ack", cfg.channels[wa], ack), /credential/);
  for (let i = 0; i < 2; i++)
    assert.deepEqual(bridge.act("/device/ack", cfg.channels[sms], ack), { ok: true });
  const uncertain = post(body, cfg.erp_token, "second");
  assert.equal(poll(sms).id, uncertain.message_id);
  const db = new DatabaseSync(dbfile);
  db.prepare("UPDATE queue SET expires=0 WHERE id=?").run(uncertain.message_id);
  assert.equal(poll(sms), null);
  assert.equal(db.prepare("SELECT status FROM queue WHERE id=?").get(uncertain.message_id).status, "unknown");
  assert.equal(db.prepare("SELECT count(*) AS n FROM queue WHERE sealed IS NOT NULL").get().n, 0);
  db.close();
  console.log(
    "PASS encrypted relay queue, provider credentials, retry deduplication, durable restart, device ACK and ambiguous handoff.",
  );
} finally {
  bridge.close();
  rmSync(dir, { recursive: true, force: true });
}
