const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const ts = require("typescript"),
  React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter, matchRoutes } = require("react-router");

const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file);
  const compiled = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  const exports = {};
  modules.set(file, exports);
  const resolve = (id) => {
    if (!id.startsWith(".")) return require(id);
    if (id.endsWith("/auth.server"))
      return {
        getStaffSession: async (env) => env.actor,
        hasPermission: (s, p) =>
          s.permissions.includes("*") || s.permissions.includes(p),
        isSameOrigin: () => true,
      };
    const base = path.resolve(path.dirname(file), id);
    for (const name of [
      base,
      base + ".ts",
      base + ".tsx",
      base + "/index.ts",
    ]) {
      if (!fs.existsSync(name) || !fs.statSync(name).isFile()) continue;
      if (name.endsWith(".json") || name.endsWith(".js")) return require(name);
      return load(name);
    }
    throw Error("Missing fixture dependency " + id);
  };
  Function("exports", "require", compiled)(exports, resolve);
  return exports;
}
const app = (file) => load(path.resolve("app", file));
const { defaultMenu, defaultUi, destinations, capability, supportMasterMenu, supportMenuAliases } =
  app("lib/ui-catalog.ts");
const { canonicalMenu, menuNodes } = app("lib/sidebar-menu.ts");
const { PublishedMenu } = app("components/PublishedUi.tsx");
const { UiEditor } = app("components/UiEditor.tsx");
const { sidebarPublication, editPage, persist, staffProjection } = app(
  "lib/ui-settings.server.ts",
);
const route = "settings-payments";
const item = (key, routeKey, children = [], visible = true) => ({
  key,
  routeKey,
  label: { en: key, bn: key },
  icon: "menu",
  children,
  visible,
});
const group = (children) => item("Settings", "modules-settings", children);
const one = item("one", route),
  two = item("two", route);
const duplicates = [
  group([one]),
  two,
  group([item("another", "settings-customizer")]),
];
function unique(items) {
  const nodes = menuNodes(items),
    routes = nodes.map((n) => n.routeKey).filter(Boolean);
  assert.equal(routes.length, new Set(routes).size);
  assert.equal(nodes.length, new Set(nodes.map((n) => n.key)).size);
}
const defaults = defaultMenu();
unique(defaults);
const supportMaster = defaults.find((n) => n.key === "smart-noc.master");
assert.ok(supportMaster, "Support has one top-level master menu");
assert.equal(supportMaster.routeKey, null, "The master must not add a generic Overview link");
for (const key of ["support-noc", "support-noc-view-assistant", "support-noc-view-reports", "support-noc-view-customers", "support-noc-view-diagnostics", "support", "settings-network-connectors"]) {
  assert.equal(menuNodes(supportMaster.children).filter((n) => n.routeKey === key).length, 1, key);
}
const oldSupportMenu = [
  item("before", "customers"),
  {...item("old-support", "support", [
    {...item("old-noc", "support-noc"), label:{en:"Our support desk",bn:"আমাদের সাপোর্ট"}},
    item("old-task", "modules-tasks"),
  ]), label:{en:"Support & Ticketing",bn:"Support & Ticketing"}},
  group([item("old-connectors", "settings-network-connectors"), item("keep-settings", "settings")]),
  item("after", "billing-list"),
];
const adoptedSupport = supportMasterMenu(oldSupportMenu);
unique(adoptedSupport);
assert.deepEqual(adoptedSupport.map((n) => n.key), ["before", "smart-noc.master", "Settings", "after"]);
const adoptedMaster = adoptedSupport.find((n) => n.key === "smart-noc.master");
assert.equal(adoptedMaster.routeKey,null);
assert.equal(menuNodes(adoptedMaster.children).find((n) => n.routeKey === "support-noc").label.en, "Our support desk");
assert.deepEqual(adoptedMaster.children.slice(0,4).map((n) => n.key), ["old-support", "old-noc", "old-task", "old-connectors"]);
assert.deepEqual(supportMasterMenu(adoptedSupport),adoptedSupport,"A saved master preserves its children and order");
const savedHiddenSupport=structuredClone(adoptedSupport);
const savedHiddenMaster=savedHiddenSupport.find(n=>n.key==="smart-noc.master");
savedHiddenMaster.children.find(n=>n.routeKey==="support-noc-view-reports").visible=false;
savedHiddenMaster.children=savedHiddenMaster.children.filter(n=>n.routeKey!=="support-noc-view-diagnostics");
assert.deepEqual(supportMasterMenu(savedHiddenSupport),savedHiddenSupport,"A saved master preserves intentionally hidden and removed children");
const legacyShortcut=[{...item("smart-noc","support-noc"),label:{en:"Legacy NOC",bn:"পুরোনো এনওসি"}}];
const legacyShortcutSnapshot=structuredClone(legacyShortcut);
const adoptedShortcut=supportMasterMenu(legacyShortcut);
unique(adoptedShortcut);
assert.equal(adoptedShortcut[0].key,"smart-noc.master","The old shortcut key must not collide with the new group");
assert.equal(adoptedShortcut[0].children.find(n=>n.routeKey==="support-noc").key,"smart-noc");
assert.equal(adoptedShortcut[0].children.find(n=>n.routeKey==="support-noc").label.bn,"পুরোনো এনওসি");
assert.deepEqual(legacyShortcut,legacyShortcutSnapshot,"Adoption must not mutate a cached menu");
const oldHidden = structuredClone(oldSupportMenu);
oldHidden[1].visible=false;
const hiddenAdopted=menuNodes(supportMasterMenu(oldHidden));
for(const key of ["support", "support-noc", "support-noc-view-assistant", "support-noc-view-reports", "support-noc-view-customers", "support-noc-view-diagnostics"]){
  assert.equal(hiddenAdopted.find(n=>n.routeKey===key).visible,false,"Hidden ancestor must remain effective for "+key);
}
const supportAliases=supportMenuAliases(oldSupportMenu);
assert.ok(supportAliases["support-noc-view-reports"].includes("old-support"));
assert.ok(supportAliases["support-noc-view-reports"].includes("old-noc"));
assert.ok(supportAliases["settings-network-connectors"].includes("Settings"));
const registeredRoutes = app("routes.ts").default.filter((entry) => entry.path !== "*");
for (const { path: href } of Object.values(destinations)) {
  assert.ok(matchRoutes(registeredRoutes, href), "Unregistered menu destination: " + href);
}
console.log("Registered sidebar and customizer destinations:", Object.keys(destinations).length);
const normalized = canonicalMenu(duplicates);
unique(normalized);
assert.deepEqual(
  normalized[0].children.map((n) => n.key),
  ["one", "another"],
);
assert.deepEqual(canonicalMenu(normalized), normalized);
const disabled = canonicalMenu([
  one,
  item("removed-group", null, [two], false),
]);
assert.equal(disabled[0].visible, false);
assert.equal(
  canonicalMenu([item("temporary", null, [one], false)])[0].children[0].visible,
  true,
);
const html = renderToStaticMarkup(
  React.createElement(
    MemoryRouter,
    null,
    React.createElement(PublishedMenu, { items: defaults, lang: "en" }),
  ),
);
const hrefs = Array.from(html.matchAll(/href="([^"]+)"/g), (m) => m[1]);
assert.equal(hrefs.length, new Set(hrefs).size);
assert.match(html,/<a\b[^>]*href="\/customers"[^>]*>Client List<\/a>/);
assert.match(html,/<a\b[^>]*href="\/billing\/list"[^>]*>Billing List<\/a>/);
for(const target of ["/settings/list-layout/clients","/settings/list-layout/billing"]){
  assert.equal(hrefs.filter(h=>h===target).length,1);
}
assert.equal(hrefs.filter((h) => h === destinations[route].path).length, 1);
assert.equal((html.match(/>Settings</g) || []).length, 1);
assert.equal(hrefs.filter((href) => href === "/reports/btrc-dis").length, 1);
const supportHtml=renderToStaticMarkup(React.createElement(MemoryRouter,{initialEntries:["/support/noc?view=customers"]},
  React.createElement(PublishedMenu,{items:[supportMaster],lang:"en"})));
assert.match(supportHtml,/<details[^>]*open=""/);
assert.doesNotMatch(supportHtml,/>Overview</);
assert.equal((supportHtml.match(/aria-current="page"/g)||[]).length,1,"Query views must not all appear active");
assert.match(supportHtml,/<a[^>]*href="\/support\/noc\?view=customers"[^>]*aria-current="page"|<a[^>]*aria-current="page"[^>]*href="\/support\/noc\?view=customers"/);
const settingsPage = renderToStaticMarkup(
  React.createElement(MemoryRouter, { initialEntries: ["/settings/payments"] },
    React.createElement(PublishedMenu, { items: defaults, lang: "en" })),
);
assert.match(settingsPage, /<details[^>]* open=""[^>]*><summary[^>]*>[^<]*(?:<span[^>]*>[^<]*<\/span>)Settings<\/summary>/);
assert.doesNotMatch(settingsPage, /<summary[^>]*>(?:(?!<\/summary>)[\s\S])*?<a\b/);
for (const [path,groupName] of [["/staff-permissions","Settings"],["/modules/reports","Report"]]) {
  const markup=renderToStaticMarkup(React.createElement(MemoryRouter,{initialEntries:[path]},React.createElement(PublishedMenu,{items:defaults,lang:"en"})));
  assert.ok(markup.includes(groupName+"</summary>"));
  assert.match(markup,new RegExp('<details[^>]* open=""[^>]*><summary[^>]*><span[^>]*>[^<]*</span>'+groupName+'</summary>'));
}
const settingsAtGeneral = renderToStaticMarkup(
  React.createElement(MemoryRouter, { initialEntries: ["/settings"] },
    React.createElement(PublishedMenu, { items: defaults, lang: "en" }))
);
assert.ok(!/<summary\b[^>]*>(?:(?!<\/summary>)[\s\S])*?<a\b/.test(settingsAtGeneral), "The disclosure label and arrow must have one click target");
assert.match(settingsAtGeneral, /<details[^>]*open=""[^>]*><summary[^>]*>(?:(?!<\/summary>)[\s\S])*?>Settings</);
assert.equal((settingsAtGeneral.match(/href="\/settings"/g) || []).length, 1);
assert.equal((settingsAtGeneral.match(/href="\/modules\/settings"/g) || []).length, 1);
const config = defaultUi();
config.navigation.items = duplicates;
const organizer = renderToStaticMarkup(
  React.createElement(UiEditor, {
    section: "navigation",
    config,
    bn: false,
    canUpload: false,
    onChange() {},
  }),
);
assert.equal(
  (organizer.match(/<option[^>]*value="settings-payments"[^>]*selected/g) || [])
    .length,
  1,
);
assert.match(
  organizer,
  /<option[^>]*disabled[^>]*value="settings-payments"|<option[^>]*value="settings-payments"[^>]*disabled/,
);

const cacheMap = new Map();
const CACHE = {
  get: async (k) => (cacheMap.has(k) ? JSON.parse(cacheMap.get(k)) : null),
  put: async (k, v) => cacheMap.set(k, v),
};
function installation(tenant) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE tenant_installation_state(tenant_id TEXT);
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT);
    CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
    CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json);
    CREATE TABLE customers(id INTEGER PRIMARY KEY);
    CREATE TABLE invoices(id INTEGER PRIMARY KEY);
    CREATE TABLE payments(id INTEGER PRIMARY KEY);
    INSERT INTO staff VALUES(1,'Menu owner');`);
  sql.exec(fs.readFileSync("migrations/0153_erp_ui_customizer.sql", "utf8"));
  sql.prepare("INSERT INTO tenant_installation_state VALUES(?)").run(tenant);
  function prepare(statement, args = []) {
    const query = () => sql.prepare(statement);
    return {
      bind: (...v) => prepare(statement, v),
      async first(key) {
        const r = query().get(...args);
        return key ? (r?.[key] ?? null) : (r ?? null);
      },
      async all() {
        return { results: query().all(...args) };
      },
      async run() {
        const q = query();
        if (q.columns().length)
          return {
            results: q.all(...args),
            meta: { changes: sql.prepare("SELECT changes() n").get().n },
          };
        const r = q.run(...args);
        return { results: [], meta: r };
      },
    };
  }
  const DB = {
    prepare,
    async batch(stmts) {
      sql.exec("BEGIN");
      try {
        const results = [];
        for (const stmt of stmts) results.push(await stmt.run());
        sql.exec("COMMIT");
        return results;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
  };
  return {
    sql,
    DB,
    CACHE,
    PAYMENT_POLICY_MODE: "central_managed",
    PAYMENT_POLICY_DB: {},
    PAYMENT_POLICY_TENANT_ID: tenant,
    actor: { staffId: 1, role: "admin", permissions: ["*"] },
  };
}
const request = (env, op, config, base = null, version = 0, extra = {}) =>
  persist(
    env,
    new Request("https://example.test/api/ui-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        op,
        config,
        base,
        version,
        requestId: crypto.randomUUID(),
        ...extra,
      }),
    }),
  );
async function main() {
  const a = installation("isp-a"),
    b = installation("isp-b");
  const supportSnapshot={revision:0,config:{...defaultUi(),navigation:{...defaultUi().navigation,items:oldSupportMenu}}};
  // These page paths have no single permission in the Worker map. Tickets and
  // task management retain their existing administrator-only page boundary.
  const supportPermission=()=>null;
  const supportProject=(actor,snapshot=supportSnapshot,controls={},hidden=new Set())=>staffProjection(a.DB,actor,snapshot,supportPermission,controls,hidden);
  const admin={role:"admin",permissions:["*"]};
  const supportOn=await supportProject(admin);
  unique(supportOn.navigation.items);
  assert.equal(supportOn.navigation.items.filter(n=>n.key==="smart-noc.master").length,1);
  assert.ok(menuNodes(supportOn.navigation.items).some(n=>n.routeKey==="support-noc"));
  const engineOff=await supportProject(admin,supportSnapshot,{},new Set(["/support/noc"]));
  assert.ok(!menuNodes(engineOff.navigation.items).some(n=>n.routeKey?.startsWith("support-noc")));
  assert.ok(menuNodes(engineOff.navigation.items).some(n=>n.routeKey==="settings-network-connectors"),"Admin controls must remain reachable with engine OFF");
  const reportsOff=await supportProject(admin,supportSnapshot,{},new Set(["/support/noc?view=reports"]));
  assert.ok(!menuNodes(reportsOff.navigation.items).some(n=>n.routeKey==="support-noc-view-reports"));
  assert.ok(menuNodes(reportsOff.navigation.items).some(n=>n.routeKey==="support-noc-view-customers"));
  const hiddenGroup=await supportProject(admin,{...supportSnapshot,config:{...supportSnapshot.config,navigation:{...supportSnapshot.config.navigation,items:oldHidden}}});
  assert.ok(!menuNodes(hiddenGroup.navigation.items).some(n=>n.routeKey?.startsWith("support-noc")));
  const lockedAncestor=await supportProject(admin,supportSnapshot,{"menu.old-support":"locked"});
  assert.ok(!menuNodes(lockedAncestor.navigation.items).some(n=>n.routeKey?.startsWith("support-noc")));
  const lockedSection=await supportProject(admin,supportSnapshot,{"menu.group.support":"locked"});
  assert.ok(!menuNodes(lockedSection.navigation.items).some(n=>n.key==="smart-noc.master"));
  const defaultSupportSnapshot={revision:0,config:defaultUi()};
  const legacyDefaultLock=await supportProject(admin,defaultSupportSnapshot,{"menu.nav0.6":"locked"});
  assert.ok(!menuNodes(legacyDefaultLock.navigation.items).some(n=>n.routeKey?.startsWith("support-noc")),"The old default Support parent lock still covers new NOC views");
  const legacySettingsLock=await supportProject(admin,defaultSupportSnapshot,{"menu.nav0.11":"locked"});
  assert.ok(!menuNodes(legacySettingsLock.navigation.items).some(n=>n.routeKey==="settings-network-connectors"),"Relocated controls retain the old Settings parent lock");
  const reader=await supportProject({role:"staff",permissions:["tickets.view"]});
  assert.ok(!menuNodes(reader.navigation.items).some(n=>n.routeKey?.startsWith("support-noc")));
  assert.ok(!menuNodes(reader.navigation.items).some(n=>n.routeKey==="support"),"Ticket views retain the existing administrator-only page boundary");
  const technician=await supportProject({role:"technician",permissions:["tickets.view"]});
  assert.ok(menuNodes(technician.navigation.items).some(n=>n.routeKey==="support-noc"));
  assert.ok(!menuNodes(technician.navigation.items).some(n=>n.routeKey==="settings-network-connectors"));
  const ticketManager=await supportProject({role:"staff",permissions:["tickets.manage"]});
  assert.ok(menuNodes(ticketManager.navigation.items).some(n=>n.routeKey==="support-noc"));
  assert.ok(!menuNodes(ticketManager.navigation.items).some(n=>n.routeKey==="support"));
  const cfg = defaultUi();
  cfg.navigation.items = duplicates;
  const other = defaultUi();
  other.navigation.items = [item("only-b", "settings", [], false)];
  await request(a, "draft", cfg);
  await request(b, "draft", other);
  const edit = await editPage(a, a.actor);
  unique(edit.config.navigation.items);
  assert.equal(edit.version, 1);
  // A stale draft must not overwrite the winning organizer settings.
  await assert.rejects(request(a, "draft", other), (e) => e.status === 409);
  assert.deepEqual(
    (await editPage(a, a.actor)).config.navigation,
    edit.config.navigation,
  );
  await request(a, "publish", edit.config, null, 1);
  await request(b, "publish", other, null, 1);
  const oneA = await sidebarPublication(a),
    oneB = await sidebarPublication(b);
  assert.ok(oneA.aliases[route].includes("two"));
  assert.equal(oneA.revision, 1);
  assert.equal(oneB.revision, 1);
  assert.deepEqual(
    (await sidebarPublication(a)).config.navigation.items,
    supportMasterMenu(normalized),
  );
  assert.equal(oneB.config.navigation.items[0].key, "only-b");
  assert.deepEqual([...cacheMap.keys()].sort(), [
    "ui:sidebar:v2:isp-a:r:1",
    "ui:sidebar:v2:isp-b:r:1",
  ]);
  await assert.rejects(
    sidebarPublication({ ...a, PAYMENT_POLICY_TENANT_ID: "isp-b" }),
    (e) => e.status === 403,
  );
  await assert.rejects(
    sidebarPublication({
      ...a,
      PAYMENT_POLICY_MODE: "owner_standalone",
      PAYMENT_POLICY_TENANT_ID: undefined,
      PAYMENT_POLICY_DB: undefined,
    }),
    (e) => e.status === 403,
  );
  const layout = structuredClone(edit.config);
  layout.navigation.items = [item("moved", null, [{ ...one, visible: false }])];
  await request(a, "publish", layout, 1);
  for (const role of ["admin", "branch", "pop", "staff"]) {
    const actor = {
      role,
      permissions: role === "admin" ? ["*"] : ["payments.settlement.view"],
    };
    const project = (s, controls = {}) =>
      staffProjection(
        a.DB,
        actor,
        s,
        (p) =>
          p === destinations[route].path
            ? "payments.settlement.view"
            : "settings.manage",
        controls,
      );
    const off = await project(await sidebarPublication(a));
    assert.ok(
      !menuNodes(off.navigation.items).some((n) => n.routeKey === route),
    );
    const on = await project(oneA);
    assert.equal(
      menuNodes(on.navigation.items).filter((n) => n.routeKey === route).length,
      1,
    );
    const locked = await project(oneA, { "menu.nav0.11.14": "locked" });
    assert.ok(
      !menuNodes(locked.navigation.items).some((n) => n.routeKey === route),
    );
  }
  await request(a, "restore", layout, 2, 0, { restore: 1 });
  assert.deepEqual(
    (await sidebarPublication(a)).config.navigation.items,
    supportMasterMenu(normalized),
  );
  const restricted = capability("menu", "nav0.11.14");
  a.sql
    .prepare("INSERT INTO permissions(id,permission_key) VALUES(710,?)")
    .run(restricted);
  a.sql.exec(
    "INSERT INTO erp_ui_capabilities VALUES('menu','nav0.11.14','view',710)",
  );
  const blocked = await staffProjection(
    a.DB,
    { role: "staff", permissions: ["payments.settlement.view"] },
    oneA,
    () => "payments.settlement.view",
  );
  assert.ok(
    !menuNodes(blocked.navigation.items).some((n) => n.routeKey === route),
  );
  const oldSupportPermission=capability("menu","old-support");
  a.sql.prepare("INSERT INTO permissions(id,permission_key) VALUES(711,?)").run(oldSupportPermission);
  a.sql.exec("INSERT INTO erp_ui_capabilities VALUES('menu','old-support','view',711)");
  const deniedPromotion=await supportProject({role:"technician",permissions:["tickets.manage"]});
  assert.ok(!menuNodes(deniedPromotion.navigation.items).some(n=>n.routeKey?.startsWith("support-noc")),"Promotion cannot bypass ancestor capability denial");
  const persistedAliases=supportMenuAliases(oldSupportMenu);
  const adoptedSnapshot={...supportSnapshot,aliases:persistedAliases,config:{...supportSnapshot.config,navigation:{...supportSnapshot.config.navigation,items:adoptedSupport}}};
  const deniedSaved=await supportProject({role:"technician",permissions:["tickets.manage"]},adoptedSnapshot);
  assert.ok(!menuNodes(deniedSaved.navigation.items).some(n=>n.routeKey?.startsWith("support-noc")),"Published promotion keeps inherited capabilities");
  console.log(
    "PASS sidebar seed, master support menu, query selection, legacy adoption, inherited OFF/capability locks, settings while OFF, role gates, route preservation, rendered links, organizer choices, subgroup merge, isolated drafts, publication, cache and restore.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
