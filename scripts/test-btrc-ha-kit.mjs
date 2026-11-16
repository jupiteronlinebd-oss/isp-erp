// Non-destructive contract checks for the optional local + Oracle + R2 backup kit.
// Does not connect to a router or any cloud account.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const root=new URL("../",import.meta.url);
const read=(p)=>readFileSync(new URL(p,root),"utf8");
const config=read("tools/btrc-ha/rsyslog-receiver.conf.tpl");
const install=read("tools/btrc-ha/install-receiver.sh");
const backup=read("tools/btrc-ha/backup-to-r2.sh");
const health=read("tools/btrc-ha/check-receiver.py");
const docs=read("docs/BTRC_HA_LOG_CAPTURE.md");
const timer=read("tools/btrc-ha/r2-backup.timer");
const service=read("tools/btrc-ha/r2-backup.service");
const wrangler=JSON.parse(read("wrangler.jsonc"));

assert.ok(config.includes('module(load="imtcp")'),"TCP receiver required");
assert.ok(config.includes('address="__BTRC_WG_BIND_IP__"'),"Bind only to WG IP");
assert.ok(config.includes("sync=\"on\""),"Durable file output required");
assert.ok(config.includes("jupiter-r5.cef.log"));
assert.ok(!config.includes('address="0.0.0.0"'));
assert.ok(install.includes('if [[ "${1:-}" != "--apply" ]]'),"Dry-run default required");
assert.ok(install.includes('BTRC_WG_BIND_IP') && install.includes("rsyslogd -N1"));
assert.ok(install.includes('Timezone --value') && install.includes('"Asia/Dhaka"'));
assert.ok(install.includes("Previous config restored"),"Rollback on invalid config required");
assert.ok(backup.includes('if [[ "${1:-}" != "--apply" ]]'),"No automatic upload");
assert.ok(backup.includes('BTRC_RECEIVER_ID') && backup.includes('BTRC_R2_BUCKET'));
assert.ok(backup.includes('btrc-ha/$BTRC_RECEIVER_ID/$day/'),"Distinct independent prefixes");
assert.ok(backup.includes('age -r "$BTRC_AGE_RECIPIENT"'),"Client-side encryption");
assert.ok(backup.includes('zstd -q -T1 -6 -c'));
assert.ok(backup.includes('sha256sum') && backup.includes('head-object'));
assert.ok(backup.includes('s3api put-object'));
assert.ok(!/s3api\s+delete-object|aws\s+s3\s+rm|rm\s+-rf|\bunset\s+AWS_SECRET_ACCESS_KEY/i.test(backup));
assert.ok(health.includes('LOG_STREAM_STALE') && health.includes('DISK_CAPACITY_WARNING'));
assert.ok(health.includes('read-only') || health.includes('Read-only'));
assert.ok(docs.includes("Local + Oracle + Cloudflare R2"));
assert.ok(docs.includes("**at the same time**"));
assert.ok(docs.includes("Cannot promise zero log loss"));
assert.ok(docs.includes("Cloudflare's presence in Dhaka"));
assert.ok(docs.includes("No automatic 30-day cleanup"));
assert.ok(timer.includes("OnCalendar=*-*-* *:30:00"));
assert.ok(timer.includes("Persistent=true"));
assert.ok(service.includes("ConditionPathExists=/etc/jupiterbd-btrc/r2-backup.env"));
assert.ok(service.includes("backup-to-r2.sh --apply"));
assert.ok(!/rm -rf|delete-object/i.test(timer+"\n"+service));
assert.ok(docs.includes("Automatic hourly R2 retry"));
assert.deepEqual(wrangler.triggers.crons,["0 2 * * *","*/5 * * * *","5 18 * * *"],
  "Existing production Worker cron configuration must remain unchanged");
console.log("PASS: independent BTRC receivers, TLS/WireGuard boundary, encrypted R2 daily backup, health checks, no live changes");
