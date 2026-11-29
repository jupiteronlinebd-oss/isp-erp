import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const project = fileURLToPath(new URL("../", import.meta.url));
const load = rel => readFileSync(join(project,rel),"utf8");
const context = vm.createContext({ TextEncoder, Response, Error });
const zip = new vm.SourceTextModule(stripTypeScriptTypes(load("app/lib/log-agent-zip.ts")), {context});
const route = new vm.SourceTextModule(stripTypeScriptTypes(load("app/routes/log-agent-download.ts")), {context});
const auth = new vm.SyntheticModule(["getStaffSession"],function() {
  this.setExport("getStaffSession", async (_env, request) => request.headers.has("fixture-role") ? {role:request.headers.get("fixture-role")} : null);
},{context});

await route.link(specifier=>{
  if(specifier === "../lib/auth.server") return auth;
  if(specifier === "../lib/log-agent-zip") return zip;
  if(!specifier.startsWith("../../tools/oracle-receiver/") || !specifier.endsWith("?raw"))
    throw new Error("Unexpected production import: "+specifier);
  const path = resolve(project, dirname("app/routes/log-agent-download.ts"),specifier.slice(0,-4));
  return new vm.SyntheticModule(["default"],function(){ this.setExport("default",readFileSync(path,"utf8")); },{context});
});
await route.evaluate();

const invoke = (method,role)=>{
  const request = new Request("https://test.example/downloads/log-agent",{method,headers:role?{"fixture-role":role}:{}});
  return route.namespace.loader({request,context:{cloudflare:{env:{}}}});
};
assert.equal((await invoke("GET")).status,401);
assert.equal((await invoke("GET","staff")).status,403);
assert.equal((await invoke("POST","admin")).status,405);
const answer = await invoke("GET","admin");
assert.equal(answer.status,200);
assert.equal(answer.headers.get("Content-Type"),"application/zip");
assert.equal(answer.headers.get("Cache-Control"),"private, no-store");
assert.match(answer.headers.get("Content-Disposition"),/attachment/);
const body = new Uint8Array(await answer.arrayBuffer());
assert.equal(answer.headers.get("Content-Length"),String(body.byteLength));
const head = await invoke("HEAD","super_admin");
assert.equal(head.status,200);
assert.equal((await head.arrayBuffer()).byteLength,0);
assert.equal(head.headers.get("Content-Length"),String(body.byteLength));
for(const invalid of ["../a","a/../b","/etc/passwd","a\\b","a//b"]){
  assert.throws(()=>zip.namespace.buildLogAgentZip([[invalid,"data"]]),/path/);
}
assert.throws(()=>zip.namespace.buildLogAgentZip([["a","data"],["a","other"]]),/path/);
const scratch=mkdtempSync(join(tmpdir(),"jupiter-log-kit-"));
try {
  const out=join(scratch,"kit.zip");
  writeFileSync(out,body);
  execFileSync("python3",["-c",`
import pathlib, sys, zipfile
kit, root = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
expected = {"app/receiver.py": "app/receiver.py"}
expected.update({f: "portable/"+f for f in ("README.md","compose.yaml","start-ubuntu.sh","start-windows.ps1")})
with zipfile.ZipFile(kit) as archive:
    assert archive.testzip() is None
    assert set(archive.namelist()) == set(expected)
    for name, source in expected.items():
        assert archive.read(name) == (root / "tools/oracle-receiver" / source).read_bytes()
`,out,project]);
} finally {
  rmSync(scratch,{recursive:true,force:true});
}
console.log("Log agent package: auth, content, method, traversal, CRC and exact source tests passed.");
