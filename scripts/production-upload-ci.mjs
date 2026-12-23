// Read-only qualification of the exact Main release. No production secrets.
import { pathToFileURL } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;
const ID = /^[1-9][0-9]{0,15}$/;
const RUNNER = 'jupiterbd-oracle';
const ENVIRONMENT = 'production-upload-only';
const BROWSER = 'smart / full / client-roster-browser';
const FULL = [BROWSER, 'smart / full / security-and-billing',
  'smart / full / dashboard-and-billing-regressions', 'smart / full / network-and-mobile'];

function need(value, message) { if (!value) throw new Error(message); }
function success(item) { return item?.status === 'completed' && item?.conclusion === 'success'; }

export async function qualify({ repository, sha, build, preflight, ref, event, workflowSha, runner }, get) {
  need(/^[\w.-]+\/[\w.-]+$/.test(repository), 'Invalid repository');
  need(SHA.test(sha) && sha === workflowSha && ref === 'refs/heads/main' && event === 'workflow_dispatch', 'Only exact Main manual releases are allowed');
  need(runner === RUNNER, 'Canonical Oracle runner required');
  need(ID.test(build) && ID.test(preflight) && build !== preflight, 'Two distinct exact Main run IDs required');
  const root = `/repos/${repository}`;
  const checkHead = async () => need((await get(`${root}/git/ref/heads/main`))?.object?.sha === sha, 'Main moved or is unverified');
  await checkHead();
  // A missing environment or an unprotected environment must never be created by this workflow.
  const env = await get(`${root}/environments/${ENVIRONMENT}`);
  const policy = env?.deployment_branch_policy;
  const reviewers = env?.protection_rules?.filter(r => r.type === 'required_reviewers');
  // The REST environment representation does not always expose admin bypass;
  // the independent root handoff must also attest the actual reviewer approval
  // and no bypass. Reject an explicit enable here whenever exposed.
  need(env?.name === ENVIRONMENT && env.can_admins_bypass !== true && reviewers?.length === 1 && reviewers[0].prevent_self_review === true && reviewers[0].reviewers?.length > 0, 'Production environment requires independent reviewer approval');
  need(policy?.custom_branch_policies === true && policy.protected_branches === false, 'Production environment must allow only Main');
  const branches = await get(`${root}/environments/${ENVIRONMENT}/deployment-branch-policies?per_page=100`);
  need(branches?.total_count === 1 && branches.branch_policies?.length === 1 && branches.branch_policies[0].name === 'main' && branches.branch_policies[0].type === 'branch', 'Production environment branch policy differs');

  async function getJobs(id, path) {
    const workflow = path.slice(path.lastIndexOf('/')+1);
    const query = new URLSearchParams({head_sha:sha,branch:'main',event:'push',per_page:'100'});
    const runs = await get(`${root}/actions/workflows/${workflow}/runs?${query}`);
    need(Array.isArray(runs?.workflow_runs) && runs.total_count === runs.workflow_runs.length && runs.total_count > 0, 'Incomplete exact Main workflow run list');
    const newest = [...runs.workflow_runs].sort((a,b)=>b.run_number-a.run_number)[0];
    need(runs.workflow_runs.every(r=>Number.isSafeInteger(r.run_number) && r.head_sha === sha && r.event === 'push' && r.head_branch === 'main') && String(newest.id) === id, 'Superseded exact Main workflow run');
    const run = await get(`${root}/actions/runs/${id}`);
    need(String(run?.id) === id && run.path === path && run.event === 'push' && run.head_branch === 'main' && run.head_sha === sha && run.repository?.full_name === repository && run.head_repository?.full_name === repository && success(run), 'Exact Main workflow run not successful');
    need(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0, 'Missing current run attempt');
    const page = await get(`${root}/actions/runs/${id}/attempts/${run.run_attempt}/jobs?per_page=100`);
    need(Array.isArray(page?.jobs) && Number.isSafeInteger(page.total_count) && page.total_count > 0 && page.total_count === page.jobs.length, 'Incomplete workflow jobs');
    const current = await get(`${root}/actions/runs/${id}`);
    need(current?.run_attempt === run.run_attempt && current.head_sha === sha && success(current), 'Workflow attempt changed during verification');
    return page.jobs;
  }
  function required(jobs, predicate) {
    const matches = jobs.filter(predicate);
    need(matches.length === 1 && success(matches[0]) && matches[0].runner_name === RUNNER, 'Missing, duplicate or unsuccessful canonical required job');
    return matches[0];
  }
  const buildJobs = await getJobs(build, '.github/workflows/fast-erp-checks.yml');
  required(buildJobs, j => j.name === 'erp-build-only');
  const qa = await getJobs(preflight, '.github/workflows/preflight-check.yml');
  required(qa, j => j.name === 'ERP preflight');
  required(qa, j => j.name.startsWith('smart / selected ('));
  for (const name of FULL) required(qa, j => j.name === name);
  const browser = required(qa, j => j.name === BROWSER);
  const step = name => {
    const found = browser.steps?.filter(s => s.name === name);
    return found?.length === 1 && success(found[0]);
  };
  need(step('Inventory and hash synthetic browser evidence') && step('Enforce screenshot evidence retention') &&
    (step('Save synthetic-data visual review evidence') || step('Preserve visual evidence in separate Actions cache if artifact quota is full')), 'Browser evidence was not retained');
  await checkHead();
}

async function main() {
  const env = process.env;
  need(env.GITHUB_TOKEN && env.GITHUB_API_URL === 'https://api.github.com', 'GitHub read-only API context required');
  const get = async path => {
    const response = await fetch(`https://api.github.com${path}`, {redirect:'error', signal:AbortSignal.timeout(30000), headers:{Authorization:`Bearer ${env.GITHUB_TOKEN}`, Accept:'application/vnd.github+json', 'X-GitHub-Api-Version':'2022-11-28'}});
    need(response.ok, 'GitHub qualification API denied or unavailable');
    return response.json();
  };
  await qualify({repository:env.GITHUB_REPOSITORY, sha:env.RELEASE_SHA, build:env.BUILD_RUN_ID, preflight:env.PREFLIGHT_RUN_ID, ref:env.GITHUB_REF, event:env.GITHUB_EVENT_NAME, workflowSha:env.GITHUB_SHA, runner:env.RUNNER_NAME}, get);
  console.log('Exact Main Build, Preflight, Full QA, browser evidence and protected environment verified. No production access.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('HOLD: exact Main CI or protected production environment could not be verified.'); process.exitCode = 1; });
}
