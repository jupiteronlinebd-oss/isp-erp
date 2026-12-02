"use strict";

// Isolated protocol/ownership fixtures only. No Docker, live MongoDB, ERP,
// customer routers, root operations, or external network are used.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");
const { EventEmitter } = require("node:events");
const { spawnSync } = require("node:child_process");
const { X509Certificate, generateKeyPairSync } = require("node:crypto");
const runtime = require("../packages/genieacs-server/runtime.cjs");
const auth = require("../packages/genieacs-server/device-auth.cjs");

const APP_SECRET = "a".repeat(64);
const ROOT_SECRET = "b".repeat(64);
const DEVICE_SECRET = "c".repeat(64);
const DEVICE_ID = "AABBCC-Archer%20C6-SERIAL001";
const env = { JUPITER_ACS_DEPLOYMENT_ID: "fixture-installation-0123456789" };
const config = runtime.settings(env);

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "jupiter-genieacs-runtime-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function enrollments(password = DEVICE_SECRET) {
  return { schema: 1, devices: { [DEVICE_ID]: { password } } };
}

function callbackValue(get, args) {
  let calls = 0;
  let value;
  get(args, (error, result) => {
    calls += 1;
    assert.equal(error, null);
    value = result;
  });
  assert.equal(calls, 1);
  return value;
}

function fixture(options = {}) {
  const state = {
    collections: new Map(), users: new Map(), writes: [], connected: 0, closed: 0,
    supervised: [], tlsChecks: 0, listeners: [],
    failRoot: options.failRoot, failApp: options.failApp,
  };
  const document = (name, id) => state.collections.get(name)?.get(id);
  const put = (name, value) => {
    if (!state.collections.has(name)) state.collections.set(name, new Map());
    state.collections.get(name).set(value._id, structuredClone(value));
  };
  class MongoClient {
    constructor(uri, opts) {
      this.url = new URL(uri);
      this.options = opts;
      this.root = this.url.username === "root";
      assert.equal(opts.serverSelectionTimeoutMS, 5000);
      assert.equal(opts.maxPoolSize, 2);
    }
    async connect() {
      state.connected += 1;
      const expected = this.root ? ROOT_SECRET : state.users.get(config.username)?.password;
      if ((this.root && state.failRoot) || (!this.root && state.failApp) || this.url.password !== expected) {
        throw new Error("synthetic database rejection with a secret that must not be logged");
      }
      return this;
    }
    db(name) {
      assert.equal(name, config.database);
      const root = this.root;
      return {
        async command(input) {
          if (input.ping === 1) return { ok: 1 };
          assert.equal(root, true, "bootstrap commands require root authentication");
          if (input.usersInfo) {
            const existing = state.users.get(input.usersInfo);
            return { users: existing ? [{ user: input.usersInfo, db: name, roles: structuredClone(existing.roles) }] : [] };
          }
          if (input.createUser) {
            assert.equal(state.users.has(input.createUser), false, "must never reset an existing user");
            state.users.set(input.createUser, { password: input.pwd, roles: structuredClone(input.roles) });
            state.writes.push({ type: "createUser", user: input.createUser });
            return { ok: 1 };
          }
          throw new Error("unexpected MongoDB command");
        },
        listCollections() {
          return { toArray: async () => [...state.collections.keys()].map((name) => ({ name })) };
        },
        collection(name) {
          return {
            async findOne(query) { return structuredClone(document(name, query._id) || null); },
            async insertOne(value) {
              assert.equal(root, true);
              assert.equal(document(name, value._id), undefined);
              put(name, value);
              state.writes.push({ type: "insert", name, id: value._id });
            },
            async updateOne(query, update, opts) {
              assert.equal(root, true);
              assert.deepEqual(opts, { upsert: true });
              assert.deepEqual(Object.keys(update), ["$setOnInsert"]);
              if (!document(name, query._id)) put(name, { _id: query._id, ...update.$setOnInsert });
              state.writes.push({ type: "upsert", name, id: query._id });
            },
            async deleteMany(query) {
              assert.equal(root, true);
              assert.equal(name, "cache");
              assert.deepEqual(query, { _id: { $in: ["cwmp-local-cache-hash", "ui-local-cache-hash"] } });
              for (const id of query._id.$in) state.collections.get(name)?.delete(id);
              state.writes.push({ type: "invalidate-cache", name });
            },
          };
        },
      };
    }
    async close() { state.closed += 1; }
  }
  const deps = {
    MongoClient,
    readSecret: (filename) => filename === config.rootPasswordFile ? ROOT_SECRET : APP_SECRET,
    readFile: () => JSON.stringify({ name: "genieacs", version: "1.2.16+fixture" }),
    readEnrollments: () => auth.validateEnrollments({ schema: 1, devices: {} }),
    verifyTls: () => { state.tlsChecks += 1; },
    checkListener: async (role) => { state.listeners.push(role); },
    supervise: async (role, cfg, secret) => { state.supervised.push({ role, cfg, secret }); return 0; },
  };
  function initialized() {
    put(runtime.OWNER_COLLECTION, runtime.ownerDocument(config));
    put("config", { _id: "cwmp.auth", value: runtime.AUTH });
    state.users.set(config.username, { password: APP_SECRET, roles: [{ role: "readWrite", db: config.database }] });
  }
  return { state, deps, put, document, initialized };
}

test("per-device credentials use exact IDs and never inherited object properties", () => {
  const get = auth.makeGetPassword(() => auth.validateEnrollments(enrollments()));
  assert.equal(callbackValue(get, [DEVICE_ID]), DEVICE_SECRET);
  for (const id of ["constructor", "toString", "__proto__", DEVICE_ID.toLowerCase(), "unknown"]) {
    assert.equal(callbackValue(get, [id]), null);
  }
  for (const args of [[], [DEVICE_ID, DEVICE_SECRET], null, DEVICE_ID, ["bad%escape"], ["x".repeat(513)]]) {
    assert.equal(callbackValue(get, args), null);
  }
});

test("atomic enrollment replacement revokes credentials without a process cache", (t) => {
  const directory = temporary(t);
  const filename = path.join(directory, "enrollments.json");
  fs.writeFileSync(filename, JSON.stringify(enrollments()), { mode: 0o600 });
  const get = auth.makeGetPassword(() => auth.readEnrollments(filename));
  assert.equal(callbackValue(get, [DEVICE_ID]), DEVICE_SECRET);
  const replacement = path.join(directory, "next.json");
  fs.writeFileSync(replacement, JSON.stringify({ schema: 1, devices: {} }), { mode: 0o600 });
  fs.renameSync(replacement, filename);
  assert.equal(callbackValue(get, [DEVICE_ID]), null);
  fs.writeFileSync(filename, '{"password":"secret-malformed-json"');
  assert.equal(callbackValue(get, [DEVICE_ID]), null);
  fs.unlinkSync(filename);
  assert.equal(callbackValue(get, [DEVICE_ID]), null);
});

test("malformed, weak, extra, and cross-schema enrollment data all fail closed", () => {
  for (const value of [null, [], { schema: 2, devices: {} }, { schema: 1, devices: [] },
    { ...enrollments(), extra: true }, enrollments("short"), enrollments("x".repeat(129)),
    { schema: 1, devices: { [DEVICE_ID]: { password: DEVICE_SECRET, username: "other" } } }]) {
    const get = auth.makeGetPassword(() => auth.validateEnrollments(value));
    assert.equal(callbackValue(get, [DEVICE_ID]), null);
  }
});

test("enrollment bound accepts 10000 records and rejects 10001", () => {
  const devices = Object.fromEntries(Array.from({ length: 10000 }, (_, n) => [`AABBCC-C6-${n}`, { password: DEVICE_SECRET }]));
  assert.equal(Object.keys(auth.validateEnrollments({ schema: 1, devices }).devices).length, 10000);
  devices["AABBCC-C6-overflow"] = { password: DEVICE_SECRET };
  assert.throws(() => auth.validateEnrollments({ schema: 1, devices }), /enrollment_limit_exceeded/);
});

test("enrollment and secret readers reject symlinks and oversized files", (t) => {
  const directory = temporary(t);
  const target = path.join(directory, "target.json");
  const link = path.join(directory, "link.json");
  fs.writeFileSync(target, JSON.stringify(enrollments()), { mode: 0o600 });
  fs.symlinkSync(target, link);
  assert.throws(() => auth.readEnrollments(link));
  const huge = path.join(directory, "huge.json");
  fs.writeFileSync(huge, "");
  fs.truncateSync(huge, auth.MAX_BYTES + 1);
  assert.throws(() => auth.readEnrollments(huge), /invalid_protected_file/);
  const secret = path.join(directory, "secret");
  fs.writeFileSync(secret, APP_SECRET + "\n", { mode: 0o600 });
  assert.equal(runtime.readSecret(secret), APP_SECRET);
  fs.writeFileSync(secret, "x".repeat(131));
  assert.throws(() => runtime.readSecret(secret), /protected_secret_unavailable/);
  assert.throws(() => runtime.readSecret(link), /protected_secret_unavailable/);
});

test("configuration has bounded ports/workers and no implicit installation identity", () => {
  assert.throws(() => runtime.settings({}), /deployment_identity_required/);
  assert.equal(config.cwmpWorkers, 1);
  for (const patch of [{ GENIEACS_CWMP_PORT: "0" }, { GENIEACS_NBI_PORT: "65536" },
    { GENIEACS_CWMP_WORKER_PROCESSES: "0" }, { GENIEACS_NBI_WORKER_PROCESSES: "9" },
    { JUPITER_ACS_MONGO_HOST: "mongo@other" }, { JUPITER_ACS_MONGO_DATABASE: "admin" },
    { JUPITER_ACS_MONGO_APP_USER: "root" }, { JUPITER_ACS_MONGO_APP_PASSWORD_FILE: "relative" }]) {
    assert.throws(() => runtime.settings({ ...env, ...patch }), /invalid_runtime_configuration/);
  }
});

test("first seed claims only empty storage, creates a restricted user and authenticated CWMP config", async () => {
  const f = fixture();
  const result = await runtime.run("seed", undefined, config, f.deps);
  assert.equal(result.state, "seeded");
  assert.deepEqual(f.document(runtime.OWNER_COLLECTION, "deployment"), runtime.ownerDocument(config));
  assert.equal(f.document("config", "cwmp.auth").value, runtime.AUTH);
  assert.deepEqual(f.state.users.get(config.username).roles, [{ role: "readWrite", db: "genieacs" }]);
  assert.equal(f.state.supervised.length, 0);
  assert.equal(f.state.connected, f.state.closed);
});

test("repeat seed preserves device records, other settings and existing credentials", async () => {
  const f = fixture();
  f.initialized();
  f.put("devices", { _id: DEVICE_ID, preserved: true });
  f.put("config", { _id: "unrelated", value: "preserve" });
  await runtime.seed(config, f.deps);
  assert.equal(f.document("devices", DEVICE_ID).preserved, true);
  assert.equal(f.document("config", "unrelated").value, "preserve");
  assert.equal(f.state.writes.filter((write) => write.type === "createUser").length, 0);
  assert.equal(f.state.users.get(config.username).password, APP_SECRET);
  assert.equal(f.state.connected, f.state.closed);
});

test("partial owned bootstrap resumes without adopting unowned data", async () => {
  const f = fixture();
  f.put(runtime.OWNER_COLLECTION, runtime.ownerDocument(config));
  await runtime.seed(config, f.deps);
  assert.equal(f.document("config", "cwmp.auth").value, runtime.AUTH);
  assert.equal(f.state.users.get(config.username).password, APP_SECRET);
});

test("unowned databases and a different installation fail before any mutation", async () => {
  for (const scenario of ["unowned-records", "unowned-user", "other-owner", "owner-extra-field"]) {
    const f = fixture();
    if (scenario === "unowned-records") f.put("devices", { _id: DEVICE_ID });
    if (scenario === "unowned-user") f.state.users.set(config.username, { password: APP_SECRET, roles: [] });
    if (scenario === "other-owner") f.put(runtime.OWNER_COLLECTION, { ...runtime.ownerDocument(config), deployment_id: "different-installation-0123456789" });
    if (scenario === "owner-extra-field") f.put(runtime.OWNER_COLLECTION, { ...runtime.ownerDocument(config), unmanaged: true });
    await assert.rejects(runtime.seed(config, f.deps), /unowned_database/);
    assert.deepEqual(f.state.writes, []);
    assert.equal(f.state.connected, f.state.closed);
  }
});

test("an existing permissive or conflicting CWMP auth expression is never overwritten", async () => {
  for (const value of ["true", "false", 'AUTH("shared", "password")']) {
    const f = fixture();
    f.initialized();
    f.put("config", { _id: "cwmp.auth", value });
    await assert.rejects(runtime.seed(config, f.deps), /cwmp_auth_conflict/);
    assert.equal(f.document("config", "cwmp.auth").value, value);
    assert.deepEqual(f.state.writes, []);
    assert.equal(f.state.connected, f.state.closed);
  }
});

test("elevated users, stale app passwords and equal bootstrap passwords fail without rotation", async () => {
  const elevated = fixture();
  elevated.initialized();
  elevated.state.users.get(config.username).roles.push({ role: "root", db: "admin" });
  await assert.rejects(runtime.seed(config, elevated.deps), /application_user_conflict/);
  assert.equal(elevated.state.writes.some((item) => item.type === "createUser"), false);

  const stale = fixture();
  stale.initialized();
  stale.state.users.get(config.username).password = "d".repeat(64);
  await assert.rejects(runtime.seed(config, stale.deps), /synthetic database rejection/);
  assert.equal(stale.state.users.get(config.username).password, "d".repeat(64));
  assert.equal(stale.state.writes.some((item) => item.type === "createUser"), false);
  assert.equal(stale.state.connected, stale.state.closed);

  const equal = fixture();
  equal.deps.readSecret = () => ROOT_SECRET;
  await assert.rejects(runtime.seed(config, equal.deps), /separate_database_credentials_required/);
  assert.equal(equal.state.connected, 0);
});

test("DB/auth/enrollment/TLS failures prevent service spawn", async () => {
  for (const scenario of ["database", "auth", "enrollment", "tls"]) {
    const f = fixture();
    f.initialized();
    if (scenario === "database") f.state.failApp = true;
    if (scenario === "auth") f.put("config", { _id: "cwmp.auth", value: "true" });
    if (scenario === "enrollment") f.deps.readEnrollments = () => { throw new Error("invalid fixture"); };
    if (scenario === "tls") f.deps.verifyTls = () => { throw new Error("invalid certificate fixture"); };
    await assert.rejects(runtime.run("cwmp", undefined, config, f.deps));
    assert.equal(f.state.supervised.length, 0);
    assert.equal(f.state.connected, f.state.closed);
  }
});

test("health performs read-only DB verification and the exact requested internal listener check", async () => {
  const f = fixture();
  f.initialized();
  for (const role of [undefined, "cwmp", "nbi"]) {
    assert.equal((await runtime.run("health", role, config, f.deps)).state, "ready");
  }
  assert.deepEqual(f.state.listeners, ["cwmp", "nbi"]);
  assert.equal(f.state.tlsChecks, 1);
  assert.deepEqual(f.state.writes, []);
  assert.deepEqual(f.state.supervised, []);
});

test("runtime rejects other GenieACS services and mismatched builds", async () => {
  const f = fixture();
  for (const [command, role] of [["ui"], ["fs"], ["seed", "cwmp"], ["health", "unknown"]]) {
    await assert.rejects(runtime.run(command, role, config, f.deps), /invalid_runtime_command/);
  }
  assert.equal(f.state.connected, 0);
  f.deps.readFile = () => JSON.stringify({ name: "genieacs", version: "1.3.0" });
  await assert.rejects(runtime.run("seed", undefined, config, f.deps), /genieacs_build_mismatch/);
  assert.equal(f.state.connected, 0);
});

test("service launch preserves TLS, bounds workers and removes bootstrap/debug injection", async () => {
  const processApi = new EventEmitter();
  processApi.execPath = process.execPath;
  const child = new EventEmitter();
  const signals = [];
  child.kill = (signal) => signals.push(signal);
  let invocation;
  const promise = runtime.supervise("cwmp", config, APP_SECRET, {
    GENIEACS_CWMP_SSL_CERT: "/run/secrets/cwmp-cert.pem",
    GENIEACS_CWMP_SSL_KEY: "/run/secrets/cwmp-key.pem",
    GENIEACS_DEBUG: "true", GENIEACS_DEBUG_FILE: "/unsafe/debug",
    JUPITER_ACS_MONGO_ROOT_PASSWORD_FILE: "/root-secret",
    NODE_OPTIONS: "--inspect=0.0.0.0", NODE_PATH: "/untrusted",
  }, processApi, (executable, args, opts) => {
    invocation = { executable, args, opts };
    return child;
  });
  processApi.emit("SIGTERM");
  child.emit("exit", null, "SIGTERM");
  assert.equal(await promise, 143);
  assert.deepEqual(signals, ["SIGTERM"]);
  assert.deepEqual(invocation.args, ["/opt/genieacs/bin/genieacs-cwmp"]);
  assert.equal(invocation.opts.shell, false);
  assert.equal(invocation.opts.env.GENIEACS_CWMP_WORKER_PROCESSES, "1");
  assert.equal(invocation.opts.env.GENIEACS_CWMP_SSL_CERT, "/run/secrets/cwmp-cert.pem");
  assert.equal(invocation.opts.env.GENIEACS_CWMP_SSL_KEY, "/run/secrets/cwmp-key.pem");
  assert.equal(invocation.opts.env.GENIEACS_DEBUG, "false");
  assert.equal(invocation.opts.env.GENIEACS_DEBUG_FILE, "");
  assert.equal(invocation.opts.env.JUPITER_ACS_MONGO_ROOT_PASSWORD_FILE, undefined);
  assert.equal(invocation.opts.env.NODE_OPTIONS, undefined);
  assert.equal(invocation.opts.env.NODE_PATH, undefined);
  assert.equal(JSON.stringify(invocation.args).includes(APP_SECRET), false);
  assert.equal(processApi.listenerCount("SIGTERM"), 0);
});

test("NBI health checks use only a bounded read-only empty-device query", async (t) => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url });
    res.setHeader("GenieACS-Version", "1.2.16");
    res.end("[]");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await runtime.checkListener("nbi", { ...config, nbiPort: server.address().port });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "GET");
  const url = new URL(requests[0].url, "http://127.0.0.1");
  assert.equal(url.pathname, "/devices/");
  assert.deepEqual(JSON.parse(url.searchParams.get("query")), { _id: "__jupiter_health_probe__" });
  assert.equal(url.searchParams.get("projection"), "_id");
});

test("NBI health rejects wrong versions, error status, redirects, malformed and oversized output", async (t) => {
  let scenario;
  const server = http.createServer((_req, res) => {
    res.statusCode = scenario === "error" ? 503 : scenario === "redirect" ? 302 : 200;
    res.setHeader("GenieACS-Version", scenario === "version" ? "1.3.0" : "1.2.16");
    res.end(scenario === "oversized" ? "x".repeat(5000) : scenario === "malformed" ? "{}" : "[]");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  for (scenario of ["version", "error", "redirect", "malformed", "oversized"]) {
    await assert.rejects(runtime.checkListener("nbi", { ...config, nbiPort: server.address().port }));
  }
});

test("CWMP health opens only its local listener and TLS is mandatory for startup", async (t) => {
  let connections = 0;
  const server = net.createServer((socket) => { connections += 1; socket.end(); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await runtime.checkListener("cwmp", { ...config, cwmpPort: server.address().port });
  assert.equal(connections, 1);
  assert.throws(() => runtime.verifyTls(config), /cwmp_tls_required/);
});

test("CWMP TLS gate validates real certificate/key pairs and rejects expiration or mismatches", (t) => {
  const directory = temporary(t);
  const cert = path.join(directory, "certificate.pem");
  const key = path.join(directory, "key.pem");
  const generated = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-days", "1", "-subj", "/CN=acs.example.invalid", "-keyout", key, "-out", cert], {
    stdio: "ignore", timeout: 5000,
  });
  assert.equal(generated.status, 0, "OpenSSL must be provisioned for certificate acceptance tests");
  const tlsConfig = { ...config, cwmpCertificateFile: cert, cwmpKeyFile: key };
  runtime.verifyTls(tlsConfig);
  const parsed = new X509Certificate(fs.readFileSync(cert));
  assert.throws(() => runtime.verifyTls(tlsConfig, Date.parse(parsed.validTo) + 1000), /cwmp_certificate_expired/);
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  fs.writeFileSync(key, other.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  assert.throws(() => runtime.verifyTls(tlsConfig), /cwmp_tls_unavailable/);
});

test("CLI failures reveal no secret or upstream exception details", (t) => {
  const directory = temporary(t);
  const modules = path.join(directory, "node_modules", "mongodb");
  fs.mkdirSync(modules, { recursive: true });
  fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({ name: "genieacs", version: "1.2.16" }));
  fs.writeFileSync(path.join(modules, "index.js"), 'exports.MongoClient = class { async connect() { throw new Error("SENSITIVE_UPSTREAM_DETAIL"); } async close() {} };');
  const secret = path.join(directory, "app-password");
  fs.writeFileSync(secret, APP_SECRET, { mode: 0o600 });
  const result = spawnSync(process.execPath, [path.resolve(__dirname, "../packages/genieacs-server/runtime.cjs"), "health"], {
    encoding: "utf8", timeout: 5000,
    env: { ...process.env, ...env, JUPITER_ACS_ROOT: directory, JUPITER_ACS_MONGO_APP_PASSWORD_FILE: secret },
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.deepEqual(JSON.parse(result.stderr), { ok: false, reason: "acs_runtime_unavailable" });
  assert.equal(result.stderr.includes(APP_SECRET), false);
  assert.equal(result.stderr.includes("SENSITIVE_UPSTREAM_DETAIL"), false);
});
