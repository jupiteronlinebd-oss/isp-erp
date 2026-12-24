import assert from "node:assert/strict";
import {stripTypeScriptTypes} from "node:module";
import {readFileSync} from "node:fs";
const read=p=>readFileSync(p,"utf8");
const shell=read("app/components/StudioShell.tsx");
const nav=stripTypeScriptTypes(shell.slice(shell.indexOf("const studio="),shell.indexOf("export function StudioShell")).replace("export function","function"));
const visible=Function(nav+";return studioSections")();
const admin={platformOwner:true,canManageTeam:true,sessionPermissions:["*"]};
const labels=visible("brand",admin);
assert.deepEqual(labels.map(row=>row[0]),["brand","menu","card","field","access"]);
assert.ok(labels.every(row=>row[1]&&/[\u0980-\u09ff]/.test(row[2])));
assert.equal(visible("brand",admin,true).length,0);
assert.equal(visible("access",{canManageTeam:true}).length,1);
assert.deepEqual(visible("brand",{...admin,hiddenMenuPaths:["/settings/nocode-studio","/team-access"]}).map(r=>r[0]),["brand"]);
assert.equal(visible("brand",{...admin,canManageTeam:false,sessionPermissions:["ui.customize"]}).length,1);
const payment=read("app/routes/settings-payments.tsx"),css=read("app/styles/studio-shell.css").replaceAll(".pg-page:where(.studio-shell)",".pg-page").replaceAll(":where(.studio-shell) ","").replaceAll(":where(.studio-shell)","");
for(const selector of [".pg-page",".pg-split",".pg-detail",".pg-master",".pg-master-title",".pg-page .pg-list-item",".pg-page .pg-primary"]){
 const at=payment.indexOf(selector+"{");
 assert.ok(at>0&&css.includes(payment.slice(at,payment.indexOf("}",at)+1)),selector);
}
for(const row of labels)assert.match(row[3],/^\/(settings\/(customizer|nocode-studio\?tab=(menu|card|field))|team-access)$/);
const restore=read("app/components/RestoreSectionDefaults.tsx");
assert.ok(restore.includes('type="button"')&&restore.indexOf("window.confirm")<restore.indexOf("await restore()"));
assert.ok(!restore.includes("fetch("));
// Core Studio and the latest isolated Collector/Storage resets compose without
// transplanting older payment or SMS re-auth bypasses into this integration.
for(const file of ["routes/team-access","routes/settings-customizer","routes/settings.nocode-studio","routes/backup-settings","routes/btrc-log-control","components/CollectorHostAlerts","components/StorageProviderRoutingPanel","components/StorageRoutingDraftPanel"])
 assert.ok(read("app/"+file+".tsx").includes("<RestoreSectionDefaults"),file);
console.log("PASS studio navigation, narrow editor, hidden routes, bilingual labels, gateway layout parity and scoped restore bindings");
