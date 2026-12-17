// Publishes one phase of an agent run, without a model, with a token minted in
// this job. The agent's diff is untrusted: it is applied on the start commit
// authorize chose, and what git actually staged is validated before anything is
// committed (with hooks disabled) and pushed to the issue's branch only.
'use strict';

const fs = require('fs');
const path = require('path');
const { LABELS, issueNumber, addLabels, removeLabels, comment, neutral } = require('./lib.js');

const OUTPUT = () => path.join(process.env.GITHUB_WORKSPACE, 'output');
const REPO = () => path.join(process.env.GITHUB_WORKSPACE, 'repo');
const PROPOSAL_TITLE = '[factory proposal]';
const READY_FOR_REVIEW = `mutation($id: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } }
}`;
const REGULAR_MODES = new Set(['100644', '100755', '000000']);
const SECRET_FILE = new RegExp('(^|/)(\\.env(\\..*)?|\\.npmrc|\\.netrc|\\.pypirc|\\.git-credentials|'
  + 'credentials(\\.json)?|kubeconfig|id_(rsa|dsa|ecdsa|ed25519)|.*\\.(pem|key|p12|pfx|jks|keystore))$');
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];

class Stop extends Error {}

function readOutput(name) {
  const file = path.join(OUTPUT(), name);
  return fs.existsSync(file) && fs.lstatSync(file).isFile() ? fs.readFileSync(file, 'utf8') : undefined;
}

function agentFailure() {
  const reason = readOutput('failure.txt');
  if (reason) return reason.trim().slice(0, 500);
  return process.env.AGENT_RESULT === 'cancelled'
    ? `the job's time limit, or the run was cancelled`
    : 'the agent job failed before the agent finished (see the run log)';
}

function readResult() {
  let result;
  try {
    result = JSON.parse(readOutput('result.json'));
  } catch {
    throw new Stop('the agent left no readable result file');
  }
  if (typeof result.summary !== 'string' || result.summary.trim() === '') {
    throw new Stop('the agent result has no summary');
  }
  return result;
}

// Entries of `git diff --cached --raw -z --no-renames`:
// ":<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0".
function parseRaw(raw) {
  const fields = raw.split('\0');
  const entries = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] === '') break;
    const [, newMode] = fields[i].slice(1).split(' ');
    entries.push({ mode: newMode, path: fields[i + 1] });
  }
  return entries;
}

// Why the staged change is refused, or [] when it may be published. A plan
// writes its own OpenSpec change only; an apply may not touch .github/ or
// rewrite the approved proposal, specs and design.
function refusals(entries, phase, change) {
  const own = `openspec/changes/${change}/`;
  const approved = [`${own}proposal.md`, `${own}design.md`];
  const reasons = [];
  for (const { mode, path: p } of entries) {
    if (!REGULAR_MODES.has(mode)) reasons.push(`${p}: mode ${mode} (symlinks and submodules are refused)`);
    else if (p === '.git' || p.startsWith('.git/') || p.includes('/.git/')) reasons.push(`${p}: a .git path`);
    else if (SECRET_FILE.test(p)) reasons.push(`${p}: looks like a secret`);
    else if (phase === 'plan' && !p.startsWith(own)) reasons.push(`${p}: a plan may change ${own} only`);
    else if (phase === 'apply' && p.startsWith('.github/')) reasons.push(`${p}: an apply may not change .github/`);
    else if (phase === 'apply' && (approved.includes(p) || p.startsWith(`${own}specs/`))) {
      reasons.push(`${p}: the approved proposal, specs and design are not the agent's to change`);
    }
  }
  return reasons;
}

async function git(exec, args) {
  const { exitCode, stdout, stderr } = await exec.getExecOutput('git', [...NO_HOOKS, ...args], {
    cwd: REPO(), ignoreReturnCode: true, silent: true,
  });
  if (exitCode !== 0) throw new Stop(`git ${args[0]} failed: ${stderr.trim().split('\n').slice(-3).join(' ')}`);
  return stdout;
}

// Applies the agent's diff on the start commit, validates what was staged, then
// commits and pushes it. Returns the pushed commit, or undefined when there was
// nothing to publish.
async function pushChanges({ github, exec, core, message }) {
  const start = process.env.FACTORY_START_SHA;
  const branch = process.env.FACTORY_BRANCH;
  await git(exec, ['checkout', '--quiet', '-B', branch, start]);
  const patch = path.join(OUTPUT(), 'changes.patch');
  if ((readOutput('changes.patch') || '').trim() === '') return undefined;
  await git(exec, ['apply', '--index', patch]);
  const entries = parseRaw(await git(exec, ['diff', '--cached', '--raw', '-z', '--no-renames', start]));
  if (entries.length === 0) return undefined;
  const refused = refusals(entries, process.env.FACTORY_PHASE, process.env.FACTORY_CHANGE);
  if (refused.length > 0) throw new Stop(`the diff was refused: ${refused.join('; ')}`);

  const slug = process.env.APP_SLUG;
  const { data: bot } = await github.rest.users.getByUsername({ username: `${slug}[bot]` });
  await git(exec, ['-c', `user.name=${slug}[bot]`, '-c', `user.email=${bot.id}+${slug}[bot]@users.noreply.github.com`,
    'commit', '--quiet', '--no-verify', '-m', message]);

  const token = process.env.FACTORY_TOKEN;
  const auth = Buffer.from(`x-access-token:${token}`).toString('base64');
  core.setSecret(token);
  core.setSecret(auth);
  // The branch must still be where the agent started, or absent on a first plan.
  const expected = process.env.FACTORY_BRANCH_EXISTED === 'true' ? start : '';
  await git(exec, ['-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${auth}`,
    'push', '--quiet', `--force-with-lease=refs/heads/${branch}:${expected}`, 'origin', `HEAD:refs/heads/${branch}`]);
  return (await git(exec, ['rev-parse', 'HEAD'])).trim();
}

// The label that started this run, unless someone added it again while the
// run was going: that is a new request for a run waiting behind this one.
async function removeTrigger(github, context) {
  const events = await github.paginate(github.rest.issues.listEvents, {
    ...context.repo, issue_number: issueNumber(context), per_page: 100,
  });
  const last = events.filter((e) => e.event === 'labeled' && e.label?.name === process.env.TRIGGER_LABEL).pop();
  if (last && new Date(last.created_at) > new Date(process.env.TRIGGER_AT)) return;
  await removeLabels(github, context, [process.env.TRIGGER_LABEL]);
}

async function findPullRequest(github, context) {
  const { data } = await github.rest.pulls.list({
    ...context.repo, state: 'open', head: `${context.repo.owner}:${process.env.FACTORY_BRANCH}`,
  });
  return data[0];
}

function isDraftRefusal(error) {
  const details = JSON.stringify(error.response?.data ?? {});
  return error.status === 422 && /draft/i.test(`${error.message} ${details}`);
}

// A draft when the plan allows it. Private repositories on a free personal
// plan refuse drafts; the title then carries the state instead.
async function openProposal(github, context, body) {
  const request = {
    ...context.repo, head: process.env.FACTORY_BRANCH, base: process.env.FACTORY_DEFAULT_BRANCH, body,
  };
  try {
    const { data } = await github.rest.pulls.create({ ...request, draft: true, title: `[factory] ${context.payload.issue.title}` });
    return data;
  } catch (error) {
    if (!isDraftRefusal(error)) throw error;
    const { data } = await github.rest.pulls.create({ ...request, title: `${PROPOSAL_TITLE} ${context.payload.issue.title}` });
    return data;
  }
}

async function branchAhead(github, context) {
  try {
    const { data } = await github.rest.repos.compareCommits({
      ...context.repo, base: process.env.FACTORY_DEFAULT_BRANCH, head: process.env.FACTORY_BRANCH,
    });
    return data.ahead_by > 0;
  } catch (error) {
    if (error.status === 404) return false;
    throw error;
  }
}

async function publishPlan({ github, context, core, exec }) {
  const result = readResult();
  const summary = neutral(result.summary);
  if (result.outcome === 'questions') {
    if (!Array.isArray(result.questions) || result.questions.length === 0) {
      throw new Stop('the plan asked for information without listing any question');
    }
    await comment(github, context, [
      summary, '', 'Before I can propose a change, I need answers to these questions:', '',
      result.questions.map((q) => `- ${neutral(String(q)).replace(/\n/g, ' ')}`).join('\n'), '',
      `Answer in a comment, then add the \`${LABELS.plan}\` label again.`,
    ].join('\n'));
    await addLabels(github, context, [LABELS.needsInfo]);
    await removeLabels(github, context, [LABELS.awaiting, LABELS.failed]);
    await removeTrigger(github, context);
    return;
  }
  if (result.outcome !== 'proposal') throw new Stop(`the plan result has an unknown outcome '${result.outcome}'`);

  const number = issueNumber(context);
  const head = await pushChanges({ github, exec, core,
    message: `docs(openspec): propose ${process.env.FACTORY_CHANGE} (#${number})` });
  let pr = await findPullRequest(github, context);
  if (!head && !pr && !await branchAhead(github, context)) {
    throw new Stop('the plan proposed a change but wrote no OpenSpec file');
  }
  const body = [summary, '', `Closes #${number}`].join('\n');
  if (pr) {
    await github.rest.pulls.update({ ...context.repo, pull_number: pr.number, body });
  } else {
    pr = await openProposal(github, context, body);
  }
  core.setOutput('head-sha', head ?? pr.head.sha);

  const auto = process.env.FACTORY_AUTO === 'true';
  await comment(github, context, [
    `Proposed in ${pr.html_url} (OpenSpec change \`${process.env.FACTORY_CHANGE}\`).`, '', summary, '',
    auto
      ? `\`${LABELS.auto}\` is set: implementing it now.`
      : `Add \`${LABELS.approved}\` to implement it, or comment and add \`${LABELS.plan}\` again to revise it.`,
  ].join('\n'));
  await removeLabels(github, context, [LABELS.needsInfo, LABELS.failed]);
  await removeTrigger(github, context);
  if (auto) {
    core.setOutput('next', 'apply');
  } else {
    await addLabels(github, context, [LABELS.awaiting]);
  }
}

async function publishApply({ github, context, core, exec }) {
  const result = readResult();
  if (result.outcome !== 'done') throw new Stop(`the agent could not finish: ${result.summary.slice(0, 500)}`);
  const number = issueNumber(context);
  const head = await pushChanges({ github, exec, core,
    message: `feat: implement ${process.env.FACTORY_CHANGE} (#${number})` });
  if (!head) throw new Stop('the agent reported success but changed nothing');

  const summary = neutral(result.summary);
  const body = [summary, '', `Closes #${number}`].join('\n');
  const title = `[factory] ${context.payload.issue.title}`;
  let pr = await findPullRequest(github, context);
  if (pr) {
    await github.rest.pulls.update({ ...context.repo, pull_number: pr.number, body, title });
    if (pr.draft) await github.graphql(READY_FOR_REVIEW, { id: pr.node_id });
  } else {
    ({ data: pr } = await github.rest.pulls.create({
      ...context.repo, head: process.env.FACTORY_BRANCH, base: process.env.FACTORY_DEFAULT_BRANCH, title, body,
    }));
  }
  await comment(github, context, `Implemented in ${pr.html_url}, ready for review.\n\n${summary}`);
  await addLabels(github, context, [LABELS.inReview]);
  await removeLabels(github, context, [LABELS.awaiting, LABELS.failed]);
  await removeTrigger(github, context);
}

async function reportFailure(github, context, reason) {
  const run = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`;
  await comment(github, context, [
    `The ${process.env.FACTORY_PHASE} run stopped: ${neutral(reason)}.`, '', `Run log: ${run}`, '',
    `Nothing was merged. Fix the cause, then add \`${LABELS.plan}\` or \`${LABELS.approved}\` again.`,
  ].join('\n'));
  // A failed apply leaves its proposal approvable again, auto issues included.
  const labels = process.env.FACTORY_PHASE === 'apply' ? [LABELS.failed, LABELS.awaiting] : [LABELS.failed];
  await addLabels(github, context, labels);
  await removeTrigger(github, context);
}

async function publish({ github, context, core, exec }) {
  try {
    if (process.env.AGENT_RESULT !== 'success' || readOutput('failure.txt')) throw new Stop(agentFailure());
    if (process.env.FACTORY_PHASE === 'plan') {
      await publishPlan({ github, context, core, exec });
    } else {
      await publishApply({ github, context, core, exec });
    }
  } catch (error) {
    await reportFailure(github, context, error.message);
    core.setFailed(error.message);
  }
}

module.exports = publish;
module.exports.parseRaw = parseRaw;
module.exports.refusals = refusals;
