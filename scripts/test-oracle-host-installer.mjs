#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modules = new Map();

// Match Vite's ?raw semantics while exercising the real TypeScript helper.
async function moduleUrl(filename) {
  if (modules.has(filename)) return modules.get(filename);
  let source = await readFile(filename, "utf8");
  for (const match of [...source.matchAll(/import (\w+) from "([^"]+\?raw)";/g)]) {
    const raw = await readFile(path.resolve(path.dirname(filename), match[2].slice(0, -4)), "utf8");
    source = source.replace(match[0], `const ${match[1]} = ${JSON.stringify(raw)};`);
  }
  for (const match of [...source.matchAll(/import \{ ([^}]+) \} from "(\.\/[^"]+)";/g)]) {
    const imported = await moduleUrl(path.resolve(path.dirname(filename), match[2] + ".ts"));
    source = source.replace(match[0], `import { ${match[1]} } from ${JSON.stringify(imported)};`);
  }
  const result = ts.transpileModule(source, { reportDiagnostics: true, compilerOptions: {
    module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022, strict: true,
  }});
  assert.equal(result.diagnostics?.length ?? 0, 0, "TypeScript helper transpilation diagnostics");
  const url = "data:text/javascript;base64," + Buffer.from(result.outputText).toString("base64");
  modules.set(filename, url);
  return url;
}

const { default: build } = await import(await moduleUrl(path.join(root, "app/lib/oracle-host-installer.ts")));
const key = "a".repeat(64);
const input = { origin: "https://erp.example.net:8443", payload: { oracle_key: key, key_from_existing_host_required: false } };
const result = await build(input);
assert.equal(result.filename, "jupiterbd-oracle-host-install.sh");
assert.match(result.script, /^#!\/usr\/bin\/env bash\nset -euo pipefail\numask 077\n/);
assert(!result.script.includes(key), "Raw key must not become shell syntax or output text");
const encoded = result.script.match(/^INSTALL_PAYLOAD = '([A-Za-z0-9+/=]+)'$/m)?.[1];
assert(encoded);
const payload = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
assert.equal(payload.oracle_key, key);
assert.equal(payload.origin, input.origin);
assert.equal(payload.policy.allow_public_api_ssl, true);
assert.equal(payload.policy.allow_public_plain_api, undefined, "Legacy/default setup does not enable plaintext");
const authorized = await build({ ...input, allow_public_plain_api: true });
const authorizedPayload = JSON.parse(Buffer.from(authorized.script.match(/^INSTALL_PAYLOAD = '([A-Za-z0-9+/=]+)'$/m)[1], "base64").toString("utf8"));
assert.equal(authorizedPayload.policy.allow_public_plain_api, true);
await assert.rejects(build({ ...input, allow_public_plain_api: "true" }));
assert.equal(payload.policy.allow_router_collection, undefined, "Default setup does not opt in to protected collection");
for (const flag of [true,false]) {
  const selected = await build({...input,allow_router_collection:flag});
  const parsed = JSON.parse(Buffer.from(selected.script.match(/^INSTALL_PAYLOAD = '([A-Za-z0-9+/=]+)'$/m)[1],"base64").toString("utf8"));
  assert.equal(parsed.policy.allow_router_collection,flag);
  assert.equal(parsed.policy.allow_public_plain_api,undefined,"Collection cannot enable public plain API");
}
await assert.rejects(build({...input,allow_router_collection:"true"}));
assert.deepEqual(payload.policy.private_networks, ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10"]);
assert.deepEqual(payload.bundle.capabilities, ["router-api-test"]);
for (const file of payload.bundle.files) {
  assert.equal(createHash("sha256").update(file.content).digest("hex"), file.sha256);
  assert.equal(file.content, await readFile(path.join(root, "scripts/mikrotik", file.name), "utf8"));
}
const fingerprint = [...payload.bundle.files].sort((a, b) => a.name.localeCompare(b.name)).map((file) => `${file.name}:${file.sha256}\n`).join("");
assert.equal(createHash("sha256").update(fingerprint).digest("hex"), payload.bundle.version);
assert(!payload.launcher.includes("shell=True"));
assert(!("router_id" in payload));
assert(!("routers" in payload));

for (const origin of ["http://erp.example.net", "https://user:pass@erp.example.net", "https://erp.example.net/path", "https://erp.example.net\n$(touch /tmp/should-not-exist)", "https://erp.example.net/?x=`id`", "https://erp.example.net#fragment"]) {
  await assert.rejects(build({ ...input, origin }));
}
for (const keyValue of ["`id`", "$(id)", key + "\n", "a".repeat(63), "A".repeat(64), 1, undefined]) {
  await assert.rejects(build({ ...input, payload: { oracle_key: keyValue, key_from_existing_host_required: false } }));
}
await assert.rejects(build({ ...input, payload: { oracle_key: null, key_from_existing_host_required: false } }));
await assert.rejects(build({ ...input, payload: { oracle_key: key, key_from_existing_host_required: true } }));
for (const private_networks of [["0.0.0.0/0"], ["10.1.2.3/8"], ["10.0.0.0/8;id"], ["010.0.0.0/8"], ["10.0.0.0/33"], [], Array(33).fill("10.0.0.0/8")]) {
  await assert.rejects(build({ ...input, private_networks }));
}
const legacy = await build({ ...input, payload: { oracle_key: null, key_from_existing_host_required: true }, private_networks: ["10.2.0.0/16"], allow_public_api_ssl: false });
assert(legacy.script.includes("Existing Oracle configuration key (hidden):"));

// Validate generated shell/Python syntax without sudo, network, keys on argv,
// installation, or invoking the generated program.
const temporary = await mkdtemp(path.join(tmpdir(), "oracle-host-helper-test-"));
try {
  const shell = path.join(temporary, "install.sh");
  const python = path.join(temporary, "install.py");
  await writeFile(shell, result.script, { mode: 0o600 });
  const pythonBody = result.script.split("python3 -I - <<'JUPITER_ORACLE_INSTALL_PY'\n")[1].split("\nJUPITER_ORACLE_INSTALL_PY\n")[0];
  await writeFile(python, pythonBody, { mode: 0o600 });
  assert.equal(spawnSync("bash", ["-n", shell], { encoding: "utf8" }).status, 0);
  const checked = spawnSync("python3", ["-c", "import ast,pathlib,sys; ast.parse(pathlib.Path(sys.argv[1]).read_text())", python], { encoding: "utf8" });
  assert.equal(checked.status, 0, "Generated embedded Python must parse");
  assert(!checked.stdout.includes(key) && !checked.stderr.includes(key));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
console.log("Oracle central installer raw-source hashes, policies, secrets and injection checks passed");
