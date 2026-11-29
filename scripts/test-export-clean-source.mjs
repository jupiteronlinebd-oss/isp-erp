import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,symlinkSync} from "node:fs";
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
 symlinkSync("../.env",join(repo,"app/link.ts"));
 const git=(...args)=>execFileSync("git",["-C",repo,...args],{stdio:["ignore","pipe","pipe"]}).toString().trim();
 git("init");git("add",".");git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-m","Synthetic export fixture");
  const fontPaths = [["public/fonts/appearance/noto-sans-bengali-bengali-wght-normal.woff2","public/fonts/appearance/noto-sans-bengali.OFL.txt"],["public/fonts/appearance/plus-jakarta-sans-latin-wght-normal.woff2","public/fonts/appearance/plus-jakarta-sans.OFL.txt"]];
 mkdirSync(join(repo,"public/fonts/appearance"),{recursive:true});
 for(const paths of fontPaths)for(const path of paths)writeFileSync(join(repo,path),readFileSync(new URL("../"+path,import.meta.url)));
 git("add","public");git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-m","Reviewed distributable font fixtures");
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
 const fontRows=fontPaths.flat().map(path=>row(path,readFileSync(join(repo,path))));
 assert.equal(run(fontRows,"fonts").files,4);
 for(const item of fontRows)assert.deepEqual(readFileSync(join(temp,"fonts",item.path)),readFileSync(join(repo,item.path)));
 assert.throws(()=>run([fontRows[0]],"missing-license"));
 assert.equal(permittedExportPath("public/fonts/appearance/other.woff2"),false);
 const newFont=join(repo,fontRows[0].path);
 writeFileSync(newFont,Buffer.from("wOF2 altered bytes"));
 git("add","public");git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-m","Unapproved font change");
 assert.throws(()=>exportReviewedSource({repo,manifest:{...manifest([row(fontRows[0].path,readFileSync(newFont)),fontRows[1]]),commit_sha:git("rev-parse","HEAD")},output:join(temp,"changed-font")}));
 console.log("PASS reviewed source export: exact tracked blobs, hash verification, secret/path/symlink denial, no overwrite or working-tree leakage");
}finally{rmSync(temp,{recursive:true,force:true});}
