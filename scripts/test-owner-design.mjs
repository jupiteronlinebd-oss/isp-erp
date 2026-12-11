import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const tmp=mkdtempSync(path.join(os.tmpdir(),'jupiter-design-'));
const bash=process.platform==='win32'?path.join(process.env.ProgramFiles,'Git','bin','bash.exe'):'bash';
const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_NO_REPLACE_OBJECTS:'1'};
const git=(...args)=>execFileSync('git',['-c','user.name=Test','-c','user.email=fixture@invalid.test','-c','commit.gpgsign=false',...args],{cwd:tmp,env,encoding:'utf8'}).trim();
const slash=s=>s.replaceAll('\\','/');
const guard=slash(path.join(root,'scripts/oracle-deploy/repository.sh'));
const sh=(code,...args)=>spawnSync(bash,['-c','set -eu -o pipefail; . "$1"; shift; '+code,'owner-design',guard,...args],{cwd:tmp,env,encoding:'utf8'});
const commit=()=>{git('add','-A');git('commit','-qm','fixture');return git('rev-parse','HEAD')};
try{
 git('init','-q');mkdirSync(path.join(tmp,'app','styles'),{recursive:true});writeFileSync(path.join(tmp,'app','styles','staff.css'),'a{color:navy}');const a=commit();
 const anchor=slash(path.join(tmp,'approval'));const check=sha=>sh('verify_owner_design "$1" "$PWD" "$2"',anchor,sha);
 assert.notEqual(check(a).status,0);
 const f=sh('owner_design_fingerprint "$PWD" "$1"',a);assert.equal(f.status,0,f.stderr);assert.match(f.stdout.trim(),/^[a-f0-9]{64}$/);writeFileSync(anchor,f.stdout);
 assert.equal(check(a).status,0);writeFileSync(path.join(tmp,'notes.txt'),'unrelated change');const b=commit();assert.equal(check(b).status,0);
 writeFileSync(path.join(tmp,'app','styles','staff.css'),'a{color:red}');const c=commit();assert.notEqual(check(c).status,0);assert.equal(check(a).status,0);
 rmSync(path.join(tmp,'app','styles','staff.css'));assert.notEqual(check(commit()).status,0);
 writeFileSync(anchor,'invalid\n');assert.notEqual(check(a).status,0);
 const sup=readFileSync(path.join(root,'scripts/oracle-auto-deploy.sh'),'utf8'),install=readFileSync(path.join(root,'scripts/oracle-deploy/install.sh'),'utf8');
 const qa=readFileSync(path.join(root,"scripts/oracle-deploy/jupiter-oracle-qa.service"),"utf8"),pre=readFileSync(path.join(root,"scripts/oracle-deploy/preflight.py"),"utf8");assert.match(qa,/^ExecStartPre=.*design-gate\.sh qa$/m);assert.match(pre,/design-gate\.sh", "publish", sys\.argv\[3\]/);assert.ok(sup.indexOf("--before-migrations")<sup.indexOf("stage=migrations"));assert.match(install,/ln -- "\$temp" "\$design_anchor"/);assert.match(install,/0:0:444/);
 console.log('PASS owner design fingerprint permits unrelated changes and rejects altered or missing design files, absent approval and malformed approval');
}finally{rmSync(tmp,{recursive:true,force:true})}
