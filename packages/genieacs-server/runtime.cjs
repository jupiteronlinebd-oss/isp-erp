"use strict";

const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");
const tls = require("node:tls");
const { X509Certificate } = require("node:crypto");
const { spawn } = require("node:child_process");
const { constants: osConstants } = require("node:os");
const { readEnrollments, readBoundedFile } = require("./device-auth.cjs");

const VERSION = "1.2.16";
const AUTH = 'AUTH(DeviceID.ID, EXT("device-auth", "getPassword", DeviceID.ID))';
const OWNER_COLLECTION = "jupiter_acs_metadata";
const OWNER_KEY = "deployment";
const COMMANDS = new Set(["seed", "cwmp", "nbi", "health"]);

class RuntimeError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function requireCondition(condition, code) {
  if (!condition) throw new RuntimeError(code);
}

function boundedNumber(value, fallback, low, high) {
  const candidate = value === undefined ? String(fallback) : value;
  requireCondition(typeof candidate === "string" && /^[1-9][0-9]*$/.test(candidate), "invalid_runtime_configuration");
  const result = Number(candidate);
  requireCondition(Number.isSafeInteger(result) && result >= low && result <= high, "invalid_runtime_configuration");
  return result;
}

function settings(env = process.env) {
  const deploymentId = env.JUPITER_ACS_DEPLOYMENT_ID;
  requireCondition(typeof deploymentId === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{15,127}$/.test(deploymentId), "deployment_identity_required");
  const root = env.JUPITER_ACS_ROOT || "/opt/genieacs";
  const host = env.JUPITER_ACS_MONGO_HOST || "mongo";
  const database = env.JUPITER_ACS_MONGO_DATABASE || "genieacs";
  const username = env.JUPITER_ACS_MONGO_APP_USER || "genieacs";
  requireCondition(path.isAbsolute(root) && !/[\x00-\x1f\x7f]/.test(root), "invalid_runtime_configuration");
  requireCondition(/^[a-z0-9][a-z0-9-]{0,62}$/.test(host), "invalid_runtime_configuration");
  for (const item of [database, username]) {
    requireCondition(/^[a-z][a-z0-9_]{0,62}$/.test(item) && !["admin", "local", "config", "root"].includes(item), "invalid_runtime_configuration");
  }
  const appPasswordFile = env.JUPITER_ACS_MONGO_APP_PASSWORD_FILE || "/run/secrets/mongo-app-password";
  const rootPasswordFile = env.JUPITER_ACS_MONGO_ROOT_PASSWORD_FILE || "/run/secrets/mongo-root-password";
  const enrollmentFile = env.JUPITER_ACS_ENROLLMENTS_FILE || "/run/jupiter/enrollments.json";
  const cwmpCertificateFile = env.GENIEACS_CWMP_SSL_CERT || "";
  const cwmpKeyFile = env.GENIEACS_CWMP_SSL_KEY || "";
  for (const filename of [appPasswordFile, rootPasswordFile, enrollmentFile]) {
    requireCondition(path.isAbsolute(filename) && !/[\x00-\x1f\x7f]/.test(filename), "invalid_runtime_configuration");
  }
  return {
    deploymentId, root, host, database, username, appPasswordFile, rootPasswordFile, enrollmentFile,
    cwmpCertificateFile, cwmpKeyFile,
    mongoPort: boundedNumber(env.JUPITER_ACS_MONGO_PORT, 27017, 1024, 65535),
    cwmpPort: boundedNumber(env.GENIEACS_CWMP_PORT, 7547, 1024, 65535),
    nbiPort: boundedNumber(env.GENIEACS_NBI_PORT, 7557, 1024, 65535),
    cwmpWorkers: boundedNumber(env.GENIEACS_CWMP_WORKER_PROCESSES, 1, 1, 8),
    nbiWorkers: boundedNumber(env.GENIEACS_NBI_WORKER_PROCESSES, 1, 1, 8),
  };
}

function readSecret(filename) {
  try {
    const text = readBoundedFile(filename, 130).toString("utf8").replace(/\r?\n$/, "");
    requireCondition(/^[A-Za-z0-9_-]{32,128}$/.test(text), "invalid_protected_secret");
    return text;
  } catch (error) {
    if (error instanceof RuntimeError) throw error;
    throw new RuntimeError("protected_secret_unavailable");
  }
}

function verifyTls(config, now = Date.now()) {
  try {
    requireCondition(path.isAbsolute(config.cwmpCertificateFile) && path.isAbsolute(config.cwmpKeyFile), "cwmp_tls_required");
    const cert = readBoundedFile(config.cwmpCertificateFile, 65536);
    const key = readBoundedFile(config.cwmpKeyFile, 16384);
    const parsed = new X509Certificate(cert);
    requireCondition(Date.parse(parsed.validFrom) <= now && Date.parse(parsed.validTo) > now, "cwmp_certificate_expired");
    tls.createSecureContext({ cert, key, minVersion: "TLSv1.2" });
  } catch (error) {
    if (error instanceof RuntimeError) throw error;
    throw new RuntimeError("cwmp_tls_unavailable");
  }
}

function mongoUri(config, password, root = false) {
  const user = root ? "root" : config.username;
  const authSource = root ? "admin" : config.database;
  return `mongodb://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${config.host}:${config.mongoPort}/${config.database}?authSource=${encodeURIComponent(authSource)}`;
}

function ownerDocument(config) {
  return { _id: OWNER_KEY, schema: 1, deployment_id: config.deploymentId, genieacs_version: VERSION };
}

function ownedBy(document, config) {
  const expected = ownerDocument(config);
  return document && Object.keys(expected).every((key) => document[key] === expected[key])
    && Object.keys(document).sort().join(",") === Object.keys(expected).sort().join(",");
}

async function connected(config, password, isRoot, MongoClient, fn) {
  const client = new MongoClient(mongoUri(config, password, isRoot), {
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
    socketTimeoutMS: 5000,
    maxPoolSize: 2,
  });
  try {
    await client.connect();
    const database = client.db(config.database);
    await database.command({ ping: 1 });
    return await fn(database);
  } finally {
    await client.close();
  }
}

async function verifyDatabase(database, config) {
  const owner = await database.collection(OWNER_COLLECTION).findOne({ _id: OWNER_KEY });
  requireCondition(ownedBy(owner, config), "unowned_database");
  const auth = await database.collection("config").findOne({ _id: "cwmp.auth" });
  requireCondition(auth?.value === AUTH, "cwmp_auth_conflict");
}

async function verifyApplication(config, dependencies) {
  const appSecret = dependencies.readSecret(config.appPasswordFile);
  await connected(config, appSecret, false, dependencies.MongoClient, async (database) => {
    await verifyDatabase(database, config);
  });
  return appSecret;
}

function validAppUser(user, config) {
  return user?.user === config.username && user.db === config.database
    && Array.isArray(user.roles) && user.roles.length === 1
    && user.roles[0].role === "readWrite" && user.roles[0].db === config.database;
}

async function seed(config, dependencies) {
  const rootSecret = dependencies.readSecret(config.rootPasswordFile);
  const appSecret = dependencies.readSecret(config.appPasswordFile);
  requireCondition(rootSecret !== appSecret, "separate_database_credentials_required");
  await connected(config, rootSecret, true, dependencies.MongoClient, async (database) => {
    const owners = database.collection(OWNER_COLLECTION);
    let owner = await owners.findOne({ _id: OWNER_KEY });
    let users = await database.command({ usersInfo: config.username, showCredentials: false });
    requireCondition(Array.isArray(users.users) && users.users.length <= 1, "application_user_conflict");
    if (!owner) {
      const existing = await database.listCollections({}, { nameOnly: true }).toArray();
      // Claim only a genuinely empty database, not an unrelated ACS deployment.
      requireCondition(existing.length === 0 && users.users.length === 0, "unowned_database");
      await owners.insertOne(ownerDocument(config));
      owner = await owners.findOne({ _id: OWNER_KEY });
    }
    requireCondition(ownedBy(owner, config), "unowned_database");

    const configs = database.collection("config");
    const auth = await configs.findOne({ _id: "cwmp.auth" });
    requireCondition(!auth || auth.value === AUTH, "cwmp_auth_conflict");
    await configs.updateOne({ _id: "cwmp.auth" }, { $setOnInsert: { value: AUTH } }, { upsert: true });

    if (!users.users.length) {
      await database.command({ createUser: config.username, pwd: appSecret,
        roles: [{ role: "readWrite", db: config.database }] });
      users = await database.command({ usersInfo: config.username, showCredentials: false });
    }
    requireCondition(users.users.length === 1 && validAppUser(users.users[0], config), "application_user_conflict");
    await verifyDatabase(database, config);
    // Scoped invalidation only; never clear unrelated config, device or task data.
    await database.collection("cache").deleteMany({ _id: { $in: ["cwmp-local-cache-hash", "ui-local-cache-hash"] } });
  });
  // Authenticate with the existing app password instead of resetting an existing
  // user. A stale or mismatched mounted secret must fail the deployment gate.
  await verifyApplication(config, dependencies);
}

function verifyBuild(config, read = fs.readFileSync) {
  let manifest;
  try {
    manifest = JSON.parse(read(path.join(config.root, "package.json"), "utf8"));
  } catch {
    throw new RuntimeError("genieacs_build_unavailable");
  }
  requireCondition(manifest.name === "genieacs" && typeof manifest.version === "string"
    && (manifest.version === VERSION || manifest.version.startsWith(VERSION + "+")), "genieacs_build_mismatch");
}

function serviceEnvironment(config, appSecret, inherited = process.env) {
  const env = { ...inherited,
    GENIEACS_MONGODB_CONNECTION_URL: mongoUri(config, appSecret),
    GENIEACS_CWMP_INTERFACE: "0.0.0.0",
    GENIEACS_NBI_INTERFACE: "0.0.0.0",
    GENIEACS_CWMP_PORT: String(config.cwmpPort),
    GENIEACS_NBI_PORT: String(config.nbiPort),
    GENIEACS_CWMP_WORKER_PROCESSES: String(config.cwmpWorkers),
    GENIEACS_NBI_WORKER_PROCESSES: String(config.nbiWorkers),
    GENIEACS_EXT_DIR: "/opt/jupiter/ext",
    GENIEACS_DEBUG: "false",
    GENIEACS_DEBUG_FILE: "",
    JUPITER_ACS_ENROLLMENTS_FILE: config.enrollmentFile,
  };
  // Neither process needs root/bootstrap credentials or unrelated app injection.
  delete env.JUPITER_ACS_MONGO_ROOT_PASSWORD_FILE;
  delete env.MONGO_INITDB_ROOT_PASSWORD;
  delete env.MONGO_INITDB_ROOT_PASSWORD_FILE;
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  return env;
}

function supervise(service, config, appSecret, inherited = process.env, processApi = process, spawnFn = spawn) {
  requireCondition(service === "cwmp" || service === "nbi", "unsupported_service");
  return new Promise((resolve, reject) => {
    const child = spawnFn(processApi.execPath, [path.join(config.root, "bin", `genieacs-${service}`)], {
      env: serviceEnvironment(config, appSecret, inherited),
      cwd: config.root,
      stdio: "inherit",
      shell: false,
    });
    const handlers = new Map();
    for (const signal of ["SIGTERM", "SIGINT"]) {
      const handler = () => child.kill(signal);
      handlers.set(signal, handler);
      processApi.on(signal, handler);
    }
    const cleanup = () => {
      for (const [signal, handler] of handlers) processApi.removeListener(signal, handler);
    };
    child.once("error", () => {
      cleanup();
      reject(new RuntimeError("genieacs_start_failed"));
    });
    child.once("exit", (code, signal) => {
      cleanup();
      resolve(Number.isInteger(code) ? code : 128 + (osConstants.signals[signal] || 1));
    });
  });
}

function checkListener(role, config) {
  if (role === "cwmp") {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host: "127.0.0.1", port: config.cwmpPort });
      socket.setTimeout(2000);
      socket.once("connect", () => { socket.destroy(); resolve(); });
      socket.once("timeout", () => { socket.destroy(); reject(new RuntimeError("cwmp_listener_unavailable")); });
      socket.once("error", () => { socket.destroy(); reject(new RuntimeError("cwmp_listener_unavailable")); });
    });
  }
  requireCondition(role === "nbi", "unsupported_service");
  return new Promise((resolve, reject) => {
    let deadline;
    const finish = (error) => {
      clearTimeout(deadline);
      if (error) reject(error);
      else resolve();
    };
    const request = http.get({ hostname: "127.0.0.1", port: config.nbiPort,
      path: '/devices/?query=%7B%22_id%22%3A%22__jupiter_health_probe__%22%7D&projection=_id&limit=1',
      timeout: 2000,
      agent: false,
    }, (response) => {
      let length = 0;
      const chunks = [];
      response.on("data", (chunk) => {
        length += chunk.length;
        if (length > 4096) request.destroy(new RuntimeError("nbi_health_response_invalid"));
        else chunks.push(chunk);
      });
      response.on("end", () => {
        try {
          const version = response.headers["genieacs-version"];
          requireCondition(response.statusCode === 200 && typeof version === "string"
            && (version === VERSION || version.startsWith(VERSION + "+")), "nbi_health_response_invalid");
          requireCondition(Array.isArray(JSON.parse(Buffer.concat(chunks).toString("utf8"))), "nbi_health_response_invalid");
          finish();
        } catch { finish(new RuntimeError("nbi_health_response_invalid")); }
      });
      response.on("error", () => finish(new RuntimeError("nbi_listener_unavailable")));
    });
    // Socket inactivity alone does not bound a slowly streaming response.
    deadline = setTimeout(() => request.destroy(new RuntimeError("nbi_listener_unavailable")), 2000);
    request.once("timeout", () => request.destroy(new RuntimeError("nbi_listener_unavailable")));
    request.once("error", () => finish(new RuntimeError("nbi_listener_unavailable")));
  });
}

async function run(command, role, config, dependencies) {
  requireCondition(COMMANDS.has(command) && (role === undefined || command === "health" && ["cwmp", "nbi"].includes(role)), "invalid_runtime_command");
  verifyBuild(config, dependencies.readFile || fs.readFileSync);
  if (command === "seed") {
    await seed(config, dependencies);
    return { ok: true, state: "seeded", genieacs_version: VERSION };
  }
  const secret = await verifyApplication(config, dependencies);
  dependencies.readEnrollments(config.enrollmentFile);
  if (command === "cwmp" || command === "health" && role === "cwmp") dependencies.verifyTls(config);
  if (command === "health") {
    if (role) await dependencies.checkListener(role, config);
    return { ok: true, state: "ready", genieacs_version: VERSION };
  }
  return dependencies.supervise(command, config, secret);
}

async function main(argv = process.argv.slice(2), env = process.env) {
  try {
    requireCondition(argv.length >= 1 && argv.length <= 2, "invalid_runtime_command");
    const config = settings(env);
    const { MongoClient } = require(path.join(config.root, "node_modules", "mongodb"));
    const result = await run(argv[0], argv[1], config, {
      MongoClient, readSecret, readEnrollments, checkListener, verifyTls,
      supervise: (service, cfg, password) => supervise(service, cfg, password, env),
    });
    if (typeof result === "number") process.exitCode = result;
    else process.stdout.write(JSON.stringify(result) + "\n");
  } catch (error) {
    const reason = error instanceof RuntimeError ? error.code : "acs_runtime_unavailable";
    process.stderr.write(JSON.stringify({ ok: false, reason }) + "\n");
    process.exitCode = 1;
  }
}

module.exports = {
  VERSION, AUTH, OWNER_COLLECTION, RuntimeError,
  settings, readSecret, verifyTls, mongoUri, ownerDocument, ownedBy,
  verifyDatabase, verifyApplication, validAppUser, seed, verifyBuild,
  serviceEnvironment, supervise, checkListener, run, main,
};

if (require.main === module) void main();
