import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { qualify } from './production-upload-ci.mjs';

const sha = 'a'.repeat(40), repository = 'fixture/repo';
const request = { repository, sha, build:'101', preflight:'102', ref:'refs/heads/main', event:'workflow_dispatch', workflowSha:sha, runner:'jupiterbd-oracle' };
const prefix = `/repos/${repository}`;
const success = (name, steps=[]) => ({ name, status:'completed', conclusion:'success', runner_name:'jupiterbd-oracle', steps });
const browser = () => success('smart / full / client-roster-browser', [
  success('Inventory and hash synthetic browser evidence'), success('Save synthetic-data visual review evidence'), success('Enforce screenshot evidence retention')]);
function fixture() {
  const run = (id,path) => ({id,path,run_number:1,head_sha:sha,head_branch:'main',event:'push',repository:{full_name:repository},head_repository:{full_name:repository},status:'completed',conclusion:'success',run_attempt:2});
  const qa = [success('ERP preflight'),success('smart / selected (["fixture"])'),browser(),success('smart / full / security-and-billing'),success('smart / full / dashboard-and-billing-regressions'),success('smart / full / network-and-mobile')];
  const entries = {
    '/git/ref/heads/main': {object:{sha}},
    '/environments/production-upload-only': {name:'production-upload-only',protection_rules:[{type:'required_reviewers',prevent_self_review:true,reviewers:[{type:'User'}]}],deployment_branch_policy:{custom_branch_policies:true,protected_branches:false}},
    '/environments/production-upload-only/deployment-branch-policies?per_page=100': {total_count:1,branch_policies:[{name:'main',type:'branch'}]},
    '/actions/runs/101':run(101,'.github/workflows/fast-erp-checks.yml'),
    '/actions/runs/102':run(102,'.github/workflows/preflight-check.yml'),
    '/actions/runs/101/attempts/2/jobs?per_page=100':{total_count:1,jobs:[success('erp-build-only')]},
    '/actions/runs/102/attempts/2/jobs?per_page=100':{total_count:qa.length,jobs:qa}
  };
  const query=new URLSearchParams({head_sha:sha,branch:'main',event:'push',per_page:'100'});
  for (const [id,name] of [[101,'fast-erp-checks.yml'],[102,'preflight-check.yml']]) entries[`/actions/workflows/${name}/runs?${query}`]={total_count:1,workflow_runs:[entries[`/actions/runs/${id}`]]};
  return {entries,qa,get:async path=>{assert.ok(path.startsWith(prefix));const item=entries[path.slice(prefix.length)]; assert.ok(item,'Fixture API path: '+path);return item;}};
}

test('exact Main CI and retained browser artifact qualify without secrets', async () => { await qualify(request, fixture().get); });
test('browser cache fallback also qualifies', async () => {const f=fixture(); f.qa[2].steps[1]={...success('Save synthetic-data visual review evidence'),conclusion:'failure'};f.qa[2].steps.push(success('Preserve visual evidence in separate Actions cache if artifact quota is full')); await qualify(request,f.get);});
for (const [name, change] of [
  ['stale Main',f=>{f.entries['/git/ref/heads/main'].object.sha='b'.repeat(40)}],
  ['missing protected environment reviewer',f=>{f.entries['/environments/production-upload-only'].protection_rules=[]}],
  ['self-review permitted',f=>{f.entries['/environments/production-upload-only'].protection_rules[0].prevent_self_review=false}],
  ['admin bypass explicitly enabled',f=>{f.entries['/environments/production-upload-only'].can_admins_bypass=true}],
  ['wildcard release environment',f=>{f.entries['/environments/production-upload-only/deployment-branch-policies?per_page=100'].branch_policies[0].name='*'}],
  ['wrong workflow',f=>{f.entries['/actions/runs/102'].path='.github/workflows/other.yml'}],
  ['wrong event',f=>{f.entries['/actions/runs/102'].event='pull_request'}],
  ['wrong commit',f=>{f.entries['/actions/runs/101'].head_sha='b'.repeat(40)}],
  ['foreign repository',f=>{f.entries['/actions/runs/101'].head_repository.full_name='other/repo'}],
  ['failed workflow',f=>{f.entries['/actions/runs/102'].conclusion='failure'}],
  ['superseded successful run',f=>{const list=Object.entries(f.entries).find(([key])=>key.startsWith('/actions/workflows/preflight-check.yml/'))[1];list.workflow_runs.push({...list.workflow_runs[0],id:103,run_number:2,conclusion:'failure'});list.total_count++}],
  ['skipped required job',f=>{f.qa[3].conclusion='skipped'}],
  ['wrong runner',f=>{f.qa[3].runner_name='fixture-other'}],
  ['incomplete jobs',f=>{f.qa.pop()}],
  ['duplicate job',f=>{f.qa.push(f.qa[0]);f.entries['/actions/runs/102/attempts/2/jobs?per_page=100'].total_count++}],
  ['missing screenshot evidence',f=>{f.qa[2].steps[2].conclusion='failure'}],
  ['unretained browser evidence',f=>{f.qa[2].steps[1].conclusion='failure'}]
]) test('reject '+name, async () => { const f=fixture(); change(f); await assert.rejects(qualify(request,f.get)); });
test('reject rerun started while inspecting jobs', async () => {const f=fixture();let reads=0;await assert.rejects(qualify(request,async path=>{const obj=await f.get(path);if(path===`${prefix}/actions/runs/101` && ++reads===2)return {...obj,run_attempt:3,status:'in_progress'};return obj;}));});
for (const [name, patch] of [['PR dispatch',{ref:'refs/heads/review'}],['nonmanual event',{event:'push'}],['mismatched workflow SHA',{workflowSha:'b'.repeat(40)}],['invalid SHA',{sha:'bad'}],['same workflow run',{build:'102'}],['wrong release runner',{runner:'fixture-other'}]])
  test('reject '+name, async () => { await assert.rejects(qualify({...request,...patch},fixture().get)); });

test('manual-only workflow keeps production secrets behind the root handoff and has no traffic mutation', () => {
  const yaml=readFileSync(new URL('../.github/workflows/production-upload-only.yml',import.meta.url),'utf8');
  assert.match(yaml,/^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(yaml,/^  (push|pull_request|pull_request_target|schedule|workflow_run):/m);
  const jobs=yaml.slice(yaml.indexOf('jobs:'));
  const [qualifyJob,uploadJob]=jobs.split('\n  upload:\n');
  assert.ok(uploadJob);
  assert.doesNotMatch(qualifyJob,/secrets\.|CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID/);
  assert.match(uploadJob,/needs: qualify\n/);
  assert.match(uploadJob,/environment: production-upload-only/);
  assert.doesNotMatch(uploadJob,/uses: actions\/checkout|npm ci|wrangler deploy|wrangler versions deploy|ssh |d1 execute/);
  assert.ok(uploadJob.indexOf('"$gate" check') < uploadJob.indexOf('secrets.ERP_PRODUCTION_UPLOAD_CLOUDFLARE_API_TOKEN'));
  assert.match(uploadJob,/subprocess\.run\(\[str\(gate\),'upload'\]/);
  assert.match(uploadJob,/need\(active\(\)==previous\)/);
  assert.match(uploadJob,/No activation performed/);
});
