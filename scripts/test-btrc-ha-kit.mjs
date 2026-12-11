// Non-destructive contract checks for the optional local + Oracle + R2 backup kit.
// Does not connect to a router or any cloud account.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import ts from "typescript";
const root=new URL("../",import.meta.url);
const read=(p)=>readFileSync(new URL(p,root),"utf8");
const config=read("tools/btrc-ha/rsyslog-receiver.conf.tpl");
const install=read("tools/btrc-ha/install-receiver.sh");
const backup=read("tools/btrc-ha/backup-to-r2.sh");
const health=read("tools/btrc-ha/check-receiver.py");
const restore=read("tools/btrc-ha/verify-r2-restore.sh");
const docs=read("docs/BTRC_HA_LOG_CAPTURE.md");
const draftApi=read("app/routes/api.btrc-ha-config.tsx");
const existingBtrcPage=read("app/routes/btrc-settings.tsx");
const routeConfig=read("app/routes.ts");
const receiverExample=read("tools/btrc-ha/receiver.env.example");
const receiverPreflight=read("tools/btrc-ha/preflight.sh");
const timer=read("tools/btrc-ha/r2-backup.timer");
const service=read("tools/btrc-ha/r2-backup.service");
const healthService=read("tools/btrc-ha/receiver-health.service");
const healthTimer=read("tools/btrc-ha/receiver-health.timer");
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
assert.ok(backup.includes('source-sha256=$source_sha'),"Store plaintext digest for restore");
assert.ok(restore.includes('get-object'),"Download encrypted archive for independent test");
assert.ok(restore.includes('age -d -i "$AGE_IDENTITY_FILE"'),"Only authorized restore host decrypts");
assert.ok(restore.includes('actual_source') && restore.includes('raw_sha'),
  "Check decrypted original log digest");
assert.ok(restore.includes('if [[ "${1:-}" != "--apply" ]]'),"Default restore dry-run required");
assert.ok(!/delete-object|rm -rf|\/var\/log\/jupiterbd-btrc\/.*>/i.test(restore));
assert.ok(backup.includes('--if-none-match "*"'),"Atomic R2 create-once guard required");
assert.ok(backup.includes('Another BTRC backup attempt is active'),"Concurrent uploads must serialize");
assert.ok(backup.includes("not a verified 404"),"Auth/network errors cannot be treated as missing objects");
assert.ok(backup.includes("R2 existing object SHA-256 metadata mismatch"),"Existing object must not be overwritten");
assert.ok(backup.includes("flock -n 9"),"Concurrent hourly and manual retries must not overwrite spool");
assert.ok(!/s3api\s+delete-object|aws\s+s3\s+rm|rm\s+-rf|\bunset\s+AWS_SECRET_ACCESS_KEY/i.test(backup));
assert.ok(health.includes('LOG_STREAM_STALE') && health.includes('DISK_CAPACITY_WARNING'));
assert.ok(routeConfig.includes('route("api/btrc-ha-config", "routes/api.btrc-ha-config.tsx")'));
assert.ok(draftApi.includes('getStaffSession') && draftApi.includes('isSameOrigin'));
assert.ok(draftApi.includes('admin(staff)') && draftApi.includes('btrc.ha.draft.update'));
assert.ok(draftApi.includes('Unsupported field. Never submit passwords'));
assert.ok(draftApi.includes('mode:"draft_only"') && draftApi.includes('activated:false'));
assert.ok(!/BACKUP_ENCRYPTION_KEY|AWS_SECRET_ACCESS_KEY|CF_API_TOKEN|WIREGUARD_PRIVATE_KEY/.test(draftApi));
assert.ok(existingBtrcPage.includes('HaBackupConfiguration'));
assert.ok(existingBtrcPage.includes('Save BTRC HA Draft'));
assert.ok(existingBtrcPage.includes('Local receiver · WireGuard IPv4'));
assert.ok(existingBtrcPage.includes('Oracle receiver · WireGuard IPv4'));
assert.ok(existingBtrcPage.includes('Private R2 BTRC bucket name'));
assert.ok(/\{haAdmin\s*&&\s*<(?:HaBackupConfiguration\s*\/|>\s*<DNSBCollectorDraft\s*\/\s*>\s*<HaBackupConfiguration\s*\/)/.test(existingBtrcPage),"Restricted to admin UI");
assert.ok(receiverExample.includes('REPLACE_LOCALLY')&&receiverExample.includes('NEVER commit'));
assert.ok(receiverPreflight.includes('zero configuration changes'));
assert.ok(!/\/tool fetch|\/ppp secret|\/ip firewall nat add/i.test(draftApi+existingBtrcPage+receiverPreflight));
assert.ok(health.includes('read-only') || health.includes('Read-only'));
assert.ok(docs.includes("Local + Oracle + Cloudflare R2"));
assert.ok(docs.includes("**at the same time**"));
assert.ok(docs.includes("Cannot promise zero log loss"));
assert.ok(docs.includes("Cloudflare's presence in Dhaka"));
assert.ok(docs.includes("No automatic 30-day cleanup"));
assert.ok(timer.includes("OnCalendar=*-*-* *:30:00"));
assert.ok(timer.includes("Persistent=true"));
assert.ok(healthTimer.includes("OnCalendar=*-*-* *:*:00"),"Health check must run every minute");
assert.ok(healthService.includes("check-receiver.py") && healthService.includes("--max-disk-percent 80"));
assert.ok(!/delete-object|rm -rf|shutdown|reboot/i.test(healthTimer+"\n"+healthService));
assert.ok(docs.includes("out-of-band alert delivery"));
assert.ok(service.includes("ConditionPathExists=/etc/jupiterbd-btrc/r2-backup.env"));
assert.ok(service.includes("backup-to-r2.sh --apply"));
assert.ok(!/rm -rf|delete-object/i.test(timer+"\n"+service));
assert.ok(docs.includes("Automatic hourly R2 retry"));
assert.deepEqual(wrangler.triggers.crons,["0 2 * * *","*/5 * * * *","5 18 * * *","* * * * *"],
  "Preserve existing BTRC, billing and collector schedules and the dedicated minute router wakeup");
// The additional minute wakeup must not run the existing five-minute collector,
// billing or retention workflows. Pin its narrow dispatch and early return.
const worker=read("workers/app.ts").replace(/\r\n/g,"\n");
const minuteWakeup=worker.match(/if \(event\.cron === "\* \* \* \* \*"\) \{([\s\S]*?)\n    \}/);
assert.ok(minuteWakeup,"Dedicated minute router wakeup is required");
assert.equal(minuteWakeup[1].split("\n").map(line=>line.trim())
  .filter(line=>line&&!line.startsWith("//")).join("\n"),
  'ctx.waitUntil(runDueDiscovery(env).catch(()=>console.warn("Scheduled MikroTik discovery unavailable")));\nreturn;',
  "Minute cron must only wake router discovery and return without invoking BTRC, billing or retention");
// The repository CI runs on a Windows self-hosted runner, while receivers run
// on Ubuntu. Always run static contracts in CI. Execute bash/python syntax
// and safe default dry-runs ONLY on a Linux test host (never modify hosts).
if (process.platform === "linux") {
  for (const file of ["tools/btrc-ha/install-receiver.sh","tools/btrc-ha/backup-to-r2.sh","tools/btrc-ha/verify-r2-restore.sh"]) {
    execFileSync("bash",["-n",new URL(file,root).pathname],{stdio:"pipe"});
    const dryRun=execFileSync("bash",[new URL(file,root).pathname],{encoding:"utf8",timeout:5000});
    assert.match(dryRun,/Dry-run/,"Default execution must not change any server");
  }
  execFileSync("bash",["-n",new URL("tools/btrc-ha/preflight.sh",root).pathname],{stdio:"pipe"});
  execFileSync("python3",["-c",
    "import ast,sys; ast.parse(open(sys.argv[1],encoding='utf-8').read())",
    new URL("tools/btrc-ha/check-receiver.py",root).pathname
  ],{stdio:"pipe"});
} else {
  assert.equal(process.platform,"win32","Unexpected unsupported validation host");
  console.log("Windows CI: verified code contracts; Ubuntu-only bash and python syntax checks run on receiver host");
}
const compiledDraft=ts.transpileModule(draftApi,{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
}).outputText;
const draftExports={};
new Function("exports","require",compiledDraft)(draftExports,name=>{
  assert.equal(name,"../lib/auth.server");
  return {getStaffSession:env=>env.staff};
});
const savedDraft={
  local_wireguard_ip:"10.99.99.1",oracle_wireguard_ip:"10.99.99.3",receiver_port:6514,
  oracle_region:"",r2_bucket:"",r2_endpoint:"",alert_email:"",
};
const download=async (config,role="admin")=>draftExports.loader({
  request:new Request("https://erp.example.test/api/btrc-ha-config?download=routeros"),
  context:{cloudflare:{env:{staff:{role},DB:{prepare:()=>({bind:()=>({first:async()=>({value:JSON.stringify(config)})})})}}}},
});
const configDownload=await download(savedDraft);
assert.equal(configDownload.status,200);
assert.match(configDownload.headers.get("Content-Disposition"),/jupiter-btrc-syslog\.rsc/);
const syslog=await configDownload.text();
for(const ip of ["10.99.99.1","10.99.99.3"]){
  assert.ok(syslog.includes(`remote=${ip} remote-port=6514 remote-protocol=tcp remote-log-format=cef`));
}
assert.equal(syslog.match(/topics=account\n/g).length,2);
assert.doesNotMatch(syslog,/\bremove\b|firewall/);
assert.equal((await download({...savedDraft,oracle_wireguard_ip:"10.99.99.1"})).status,400);
assert.equal((await download({...savedDraft,oracle_wireguard_ip:"8.8.8.8"})).status,400);
assert.equal((await download(savedDraft,"staff")).status,403);
console.log("PASS: independent BTRC receivers, encrypted immutable R2 backup, host-appropriate checks, no live changes");
