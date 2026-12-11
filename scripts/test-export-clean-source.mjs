import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {exportReviewedSource,permittedExportPath} from "./export-clean-source.mjs";
const temp=mkdtempSync(join(tmpdir(),"erp-export-test-"));
try{
 const repo=join(temp,"repo");mkdirSync(repo);mkdirSync(join(repo,"app"));
 const good="export const fixture = 1;\n",bad="-----BEGIN "+"PRIVATE KEY-----\nfixture\n";
 writeFileSync(join(repo,"app/good.ts"),good);
 writeFileSync(join(repo,"app/leak.ts"),bad);
 writeFileSync(join(repo,".env"),"SYNTHETIC=not-a-real-secret\n");
 writeFileSync(join(repo,"app/customer.sqlite"),"synthetic");
 const git=(...args)=>execFileSync("git",["-C",repo,...args],{stdio:["ignore","pipe","pipe"]}).toString().trim();
 git("init");git("-c","core.autocrlf=false","add",".");
 // The exporter reads the committed tree. Stage a real Git symlink even on
 // hosts that do not permit the test process to create filesystem symlinks.
 const target=execFileSync("git",["-C",repo,"hash-object","-w","--stdin"],{input:"../.env",encoding:"utf8"}).trim();
 git("update-index","--add","--cacheinfo","120000,"+target+",app/link.ts");
 git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-m","Synthetic export fixture");
 const sha=git("rev-parse","HEAD");
 const row=(path,content)=>({path,sha256:createHash("sha256").update(content).digest("hex")});
 const manifest=files=>({schema_version:1,commit_sha:sha,files});
 const run=(files,name)=>exportReviewedSource({repo,manifest:manifest(files),output:join(temp,name)});
 // Working-tree secrets or edits cannot enter the output.
 writeFileSync(join(repo,"app/good.ts"),"unreviewed working-tree mutation");
 const result=run([row("app/good.ts",good)],"ok");
 assert.equal(result.files,1);
 assert.equal(readFileSync(join(temp,"ok/app/good.ts"),"utf8"),good);
 assert.equal(existsSync(join(temp,"ok/.env")),false);
 assert.equal(existsSync(join(temp,"ok/EXPORT_INCOMPLETE")),false);
 assert.throws(()=>run([row("app/good.ts",good)],"ok"));
 for(const path of [".env","app/../.env","app/customer.sqlite","app/.hidden.ts","wrangler.json","app/data/record.json","app/secrets.json","app/private/key.ts"]){
  assert.equal(permittedExportPath(path),false,path);
  assert.throws(()=>run([row(path,good)],"bad"),path);
  assert.equal(existsSync(join(temp,"bad")),false);
 }
 assert.throws(()=>run([row("app/leak.ts",bad)],"bad"));
 assert.throws(()=>run([row("app/link.ts","../.env")],"bad"));
 assert.throws(()=>run([row("app/good.ts","wrong hash")],"bad"));
 assert.throws(()=>run([row("app/good.ts",good),row("app/good.ts",good)],"bad"));
 assert.throws(()=>exportReviewedSource({repo,manifest:manifest([row("app/good.ts",good)]),output:join(repo,"output")}));
 console.log("PASS reviewed source export: exact tracked blobs, hash verification, secret/path/symlink denial, no overwrite or working-tree leakage");
}finally{rmSync(temp,{recursive:true,force:true});}
