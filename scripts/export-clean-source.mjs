#!/usr/bin/env node
// Reviewed, exact-commit source export. Never copy the working tree, .git,
// environment files, database contents, uploaded documents or deployed config.
// An explicit reviewed manifest is required; this is not a release signer.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from "node:fs";
import {dirname, join, relative, resolve, sep} from "node:path";
import {pathToFileURL} from "node:url";
const LIMIT_FILE=2*1024*1024, LIMIT_TOTAL=64*1024*1024;
const digest=b=>createHash("sha256").update(b).digest("hex");
const exactKeys=(obj,keys)=>obj&&typeof obj==="object"&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const rootFiles=new Set(["package.json","package-lock.json","tsconfig.json","vite.config.ts","react-router.config.ts","Dockerfile","docker-compose.yml","server.js","README.md"]);
const allowedSuffix=/\.(ts|tsx|js|mjs|cjs|jsx|css|json|sql|md|html|txt|sh|py|yaml|yml)$/i;
// Reviewed, byte-pinned vendored fonts; never permit arbitrary binary uploads.
const reviewedFonts = new Map([
  [
    "public/fonts/appearance/noto-sans-bengali-bengali-wght-normal.woff2",
    {
      "digest": "4ccdc6269af7581727fc3eea491831bda1962c1baaca7f2c0dec054bfddde478",
      "license": "public/fonts/appearance/noto-sans-bengali.OFL.txt"
    }
  ],
  [
    "public/fonts/appearance/plus-jakarta-sans-latin-wght-normal.woff2",
    {
      "digest": "153fc85b70298beeb1d61a5f723331649e7f23bb77302a66e61cb3e2fbdb5e79",
      "license": "public/fonts/appearance/plus-jakarta-sans.OFL.txt"
    }
  ]
]);
const fontLicenses = new Set([...reviewedFonts.values()].map(font=>font.license));
const logAgentSources = new Set([
  "tools/oracle-receiver/app/receiver.py",
  "tools/oracle-receiver/portable/README.md",
  "tools/oracle-receiver/portable/compose.yaml",
  "tools/oracle-receiver/portable/start-ubuntu.sh",
  "tools/oracle-receiver/portable/start-windows.ps1"
]);
const logAgentRoute = "app/routes/log-agent-download.ts";
export function permittedExportPath(path){
 if(typeof path!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,239}$/.test(path))return false;
 const parts=path.split("/");
 if(parts.some(s=>!s||s.startsWith(".")||/^(node_modules|dist|build|artifacts|coverage|data|dumps|uploads|backups|snapshots|private|secrets|credentials|certificates)$/i.test(s)))return false;
 if(/(^|[._/-])(env|secrets?|credentials?|seed|dump|private-key|service-account)([._/-]|$)/i.test(path))return false;
 if(/(^|\/)(wrangler[^/]*|docker-compose\.override[^/]*)(\/|$)/i.test(path))return false;
 return logAgentSources.has(path)||reviewedFonts.has(path)||fontLicenses.has(path)||rootFiles.has(path)||(/^(app|workers|apps|packages|scripts|migrations)\//.test(path)&&allowedSuffix.test(path));
}
// Heuristic defense in depth, not a proof that arbitrary proprietary source is
// safe to distribute. The manifest reviewer must check branding, licensing,
// dependencies, deployment-specific values and all data handling.
function checkContent(bytes){
 const source=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
 if(source.includes("\0")||
 /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/.test(source)||
 /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[A-Z0-9]{16}|ASIA[A-Z0-9]{16}|sk_(?:live|test)_[A-Za-z0-9]{16,})\b/.test(source)||
 /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{20,}\b/.test(source)||
 /\bBearer\s+[A-Za-z0-9_.~-]{32,}/.test(source))throw Error("Potential embedded credential or non-source data; export refused");
}
function inside(parent,child){const r=relative(parent,child);return r===""||(!r.startsWith(".."+sep)&&r!==".."&&!resolve(r).startsWith(sep+sep)&&!r.startsWith(sep));}
export function exportReviewedSource({repo,manifest,output}){
 const root=realpathSync(repo);
 const git=(args,maxBuffer=LIMIT_FILE+65536)=>execFileSync("git",["--no-replace-objects","--literal-pathspecs","-C",root,...args],{maxBuffer,stdio:["ignore","pipe","pipe"]});
 if(!exactKeys(manifest,["schema_version","commit_sha","files"])||manifest.schema_version!==1||
 !/^[a-f0-9]{40}$/.test(manifest.commit_sha)||!Array.isArray(manifest.files)||manifest.files.length<1||manifest.files.length>5000)throw Error("A reviewed exact-commit manifest is required");
 const sha=manifest.commit_sha;
 if(git(["rev-parse","--verify",sha+"^{commit}"]).toString().trim()!==sha)throw Error("Commit identity mismatch");
 const dest=resolve(output),parent=realpathSync(dirname(dest)),target=join(parent,dest.slice(dirname(dest).length+1));
 if(inside(root,target)||existsSync(target))throw Error("Output must be a new directory outside the repository");
 const seen=new Set(),prepared=[];let total=0;
 for(const item of manifest.files){
  if(!exactKeys(item,["path","sha256"])||!permittedExportPath(item.path)||!/^[a-f0-9]{64}$/.test(item.sha256)||seen.has(item.path))throw Error("Unsafe or duplicate manifest entry");
  seen.add(item.path);
  const listing=git(["ls-tree","-z",sha,"--",item.path]).toString("utf8").split("\0").filter(Boolean);
  const record=listing.length===1?listing[0].match(/^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/):null;
  if(!record||record[3]!==item.path)throw Error("Only exact tracked regular source blobs are allowed");
  const bytes=git(["cat-file","blob",record[2]]);
  total+=bytes.length;
  if(bytes.length>LIMIT_FILE||total>LIMIT_TOTAL||digest(bytes)!==item.sha256)throw Error("Reviewed file hash or export size mismatch");
  const font=reviewedFonts.get(item.path);
  if(font){
   if(item.sha256!==font.digest||bytes.subarray(0,4).toString("ascii")!=="wOF2"||!manifest.files.some(entry=>entry?.path===font.license))throw Error("Unreviewed font bytes or missing reviewed font license");
  }else checkContent(bytes);
  prepared.push({path:item.path,bytes,mode:record[1]==="100755"?0o700:0o600});
 }
 if(seen.has(logAgentRoute) && [...logAgentSources].some(path=>!seen.has(path)))throw Error("Missing reviewed log-agent source dependency");
 // Validate all data before creating the exclusive output directory.
 mkdirSync(target,{mode:0o700});
 try{
  writeFileSync(join(target,"EXPORT_INCOMPLETE"),"Export has not finished.\n",{flag:"wx",mode:0o600});
  for(const file of prepared){
   const destFile=join(target,...file.path.split("/"));
   mkdirSync(dirname(destFile),{recursive:true,mode:0o700});
   writeFileSync(destFile,file.bytes,{flag:"wx",mode:file.mode});
  }
  writeFileSync(join(target,"EXPORT-MANIFEST.json"),JSON.stringify(manifest,null,2)+"\n",{flag:"wx",mode:0o600});
  rmSync(join(target,"EXPORT_INCOMPLETE"));
 }catch(error){
  // This directory was exclusively created above; no existing output is removed.
  rmSync(target,{recursive:true,force:true});
  throw error;
 }
 return {commit_sha:sha,files:prepared.length,bytes:total};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  if(process.argv.length!==5)throw Error("Usage: node scripts/export-clean-source.mjs REPO REVIEWED_MANIFEST.json NEW_OUTPUT_DIR");
  const raw=readFileSync(process.argv[3]);
  if(raw.length>2*1024*1024)throw Error("Manifest too large");
  console.log(JSON.stringify(exportReviewedSource({repo:process.argv[2],manifest:JSON.parse(raw.toString("utf8")),output:process.argv[4]})));
 }catch(error){
  console.error("Source export refused. Verify the reviewed manifest, exact commit, paths and credentials scan.");
  process.exitCode=1;
 }
}
