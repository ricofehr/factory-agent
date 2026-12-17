// The merge gate: merges the agent's pull requests once every check on them is
// green. Reads GitHub's API only; nothing from a pull request is checked out or run.
// `reader` is the run's own read-only token (checks and statuses, which the App
// is not granted); `writer` is the App's, used only to merge and clear labels.
'use strict';

const HOLD = 'factory:hold';
const IN_REVIEW = 'factory:in-review';
const PROPOSAL_TITLE = '[factory proposal]';
const BRANCH = /^factory\/issue-(\d+)-/;
const GREEN = new Set(['success', 'neutral', 'skipped']);

// Why a pull request is not a candidate, or null. `pr` is a pulls.get payload.
function candidateProblem(pr, { bot, defaultBranch, commits, issueLabels }) {
  if (pr.state !== 'open') return 'not open';
  if (pr.user.login !== bot) return `opened by ${pr.user.login}, not ${bot}`;
  if (pr.head.repo?.full_name !== pr.base.repo.full_name) return 'from a fork';
  if (!BRANCH.test(pr.head.ref)) return `branch ${pr.head.ref} is not factory/issue-<n>-*`;
  if (pr.base.ref !== defaultBranch) return `targets ${pr.base.ref}, not ${defaultBranch}`;
  if (pr.draft || pr.title.startsWith(PROPOSAL_TITLE)) return 'still a proposal';
  if (!issueLabels.includes(IN_REVIEW)) return `the issue is not ${IN_REVIEW}`;
  const foreign = commits.filter((c) => c.author?.login !== bot).map((c) => c.sha.slice(0, 7));
  if (foreign.length) return `commits not authored by ${bot}: ${foreign.join(', ')} (a person merges it)`;
  if ([...pr.labels.map((l) => l.name), ...issueLabels].includes(HOLD)) return `${HOLD} is set`;
  return null;
}

// Why the head commit's checks do not allow a merge, or null. The gate's own
// runs (names starting with `selfPrefix`) are left out. Each `required` check
// must exist and have succeeded: a job that has not started yet has no check
// run, and a skipped one proves nothing.
function checksProblem({ checkRuns, statuses, selfPrefix, required = [] }) {
  const runs = checkRuns.filter((r) => !r.name.startsWith(selfPrefix));
  const missing = required.filter((name) => !runs.some((r) => r.name === name && r.conclusion === 'success'));
  if (missing.length) return `required checks not successful yet: ${missing.join(', ')}`;
  // The combined status lists the latest status per context.
  if (runs.length + statuses.length === 0) return 'no check on the head commit';
  const pending = runs.filter((r) => r.status !== 'completed').map((r) => r.name);
  if (pending.length) return `waiting for ${pending.join(', ')}`;
  const red = runs.filter((r) => !GREEN.has(r.conclusion)).map((r) => `${r.name} (${r.conclusion})`);
  red.push(...statuses.filter((s) => s.state !== 'success').map((s) => `${s.context} (${s.state})`));
  if (red.length) return `not green: ${red.join(', ')}`;
  return null;
}

async function labelsOf(github, repo, number) {
  const labels = await github.paginate(github.rest.issues.listLabelsOnIssue, { ...repo, issue_number: number });
  return labels.map((l) => l.name);
}

async function headChecks(github, repo, sha) {
  const checkRuns = await github.paginate(github.rest.checks.listForRef, { ...repo, ref: sha, filter: 'latest' });
  const { data } = await github.rest.repos.getCombinedStatusForRef({ ...repo, ref: sha });
  return { checkRuns, statuses: data.statuses };
}

// GitHub computes mergeability lazily: null until it has, so ask a few times.
async function mergeable(github, repo, number) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { data } = await github.rest.pulls.get({ ...repo, pull_number: number });
    if (data.mergeable !== null) return data;
    await new Promise((resolve) => { setTimeout(resolve, 3000); });
  }
  return null;
}

async function clearIssueLabels(github, repo, number, labels) {
  for (const name of labels.filter((l) => l === 'factory' || l.startsWith('factory:'))) {
    try {
      await github.rest.issues.removeLabel({ ...repo, issue_number: number, name });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
}

async function evaluate({ reader, writer }, repo, { bot, defaultBranch, selfPrefix, required }, number) {
  const pr = await mergeable(reader, repo, number);
  if (!pr) return `#${number}: mergeability not computed yet`;
  const issue = Number(BRANCH.exec(pr.head.ref)?.[1]);
  const commits = await reader.paginate(reader.rest.pulls.listCommits, { ...repo, pull_number: number });
  const issueLabels = issue ? await labelsOf(reader, repo, issue) : [];
  const problem = candidateProblem(pr, { bot, defaultBranch, commits, issueLabels })
    || (pr.mergeable ? null : 'not mergeable')
    || checksProblem({ ...(await headChecks(reader, repo, pr.head.sha)), selfPrefix, required });
  if (problem) return `#${number}: ${problem}`;
  // Fails if the branch moved since the checks were read.
  await writer.rest.pulls.merge({ ...repo, pull_number: number, sha: pr.head.sha, merge_method: 'squash' });
  await clearIssueLabels(writer, repo, issue, issueLabels);
  return `#${number}: merged ${pr.head.sha.slice(0, 7)} (issue #${issue})`;
}

async function mergeGate({ reader, writer, context, core, appSlug, selfPrefix, required }) {
  const { data: repoInfo } = await reader.rest.repos.get(context.repo);
  const options = { bot: `${appSlug}[bot]`, defaultBranch: repoInfo.default_branch, selfPrefix, required };
  const open = await reader.paginate(reader.rest.pulls.list, { ...context.repo, state: 'open', base: options.defaultBranch });
  for (const pr of open.filter((p) => BRANCH.test(p.head.ref))) {
    core.info(await evaluate({ reader, writer }, context.repo, options, pr.number));
  }
}

module.exports = mergeGate;
module.exports.candidateProblem = candidateProblem;
module.exports.checksProblem = checksProblem;
module.exports.evaluate = evaluate;
