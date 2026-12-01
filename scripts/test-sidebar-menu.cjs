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
const { defaultMenu, defaultUi, destinations, capability } =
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
assert.match(html,/<a\b[^>]*href="\/customers"[^>]*><span class="j-nav-icon" aria-hidden="true">[^<]+<\/span>Client List<\/a>/);
assert.match(html,/<a\b[^>]*href="\/billing\/list"[^>]*><span class="j-nav-icon" aria-hidden="true">[^<]+<\/span>Billing List<\/a>/);
for(const target of ["/settings/list-layout/clients","/settings/list-layout/billing"]){
  assert.equal(hrefs.filter(h=>h===target).length,1);
}
assert.equal(hrefs.filter((h) => h === destinations[route].path).length, 1);
assert.equal((html.match(/>Settings</g) || []).length, 1);
assert.equal(hrefs.filter((href) => href === "/reports/btrc-dis").length, 1);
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
    normalized,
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
    normalized,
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
  console.log(
    "PASS sidebar seed, rendered links, organizer choices, subgroup merge, OFF/ON and retired-key RBAC across four roles, isolated drafts, publication, cache and restore.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
