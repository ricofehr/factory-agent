'use strict';

// The merge gate's decisions, one per scenario of its spec, on API-shaped payloads.
const test = require('node:test');
const assert = require('node:assert');
const { candidateProblem, checksProblem, evaluate } = require('../scripts/merge-gate.js');

const BOT = 'factory-author[bot]';
const repo = { full_name: 'o/r' };

function pr(overrides = {}) {
  return {
    state: 'open', draft: false, title: '[factory] Add a thing', user: { login: BOT }, labels: [],
    head: { ref: 'factory/issue-7-add-a-thing', repo, sha: 'a'.repeat(40) }, base: { ref: 'main', repo },
    ...overrides,
  };
}

const ctx = (overrides = {}) => ({
  bot: BOT, defaultBranch: 'main', commits: [{ sha: 'b'.repeat(40), author: { login: BOT } }],
  issueLabels: ['factory', 'factory:in-review'], ...overrides,
});

const run = (name, status, conclusion) => ({ name, status, conclusion });

test('a ready agent pull request is a candidate', () => {
  assert.strictEqual(candidateProblem(pr(), ctx()), null);
});

test('a pull request from a person is not', () => {
  assert.match(candidateProblem(pr({ user: { login: 'someone' } }), ctx()), /opened by someone/);
});

test('another bot is not', () => {
  assert.match(candidateProblem(pr({ user: { login: 'dependabot[bot]' } }), ctx()), /opened by/);
});

test('a branch outside factory/issue-<n>-* is not', () => {
  assert.match(candidateProblem(pr({ head: { ref: 'feature/x', repo } }), ctx()), /branch/);
});

test('a fork is not', () => {
  assert.match(candidateProblem(pr({ head: { ref: 'factory/issue-7-x', repo: { full_name: 'x/r' } } }), ctx()), /fork/);
});

test('a pull request into another branch is not', () => {
  assert.match(candidateProblem(pr({ base: { ref: 'dev', repo } }), ctx()), /targets dev/);
});

test('a draft proposal is not', () => {
  assert.match(candidateProblem(pr({ draft: true }), ctx()), /proposal/);
});

test('a proposal titled as such (no drafts on the plan) is not', () => {
  assert.match(candidateProblem(pr({ title: '[factory proposal] Add a thing' }), ctx()), /proposal/);
});

test('an issue not in review is not', () => {
  assert.match(candidateProblem(pr(), ctx({ issueLabels: ['factory:awaiting-approval'] })), /in-review/);
});

test('a commit pushed by a person hands the merge over', () => {
  const commits = [...ctx().commits, { sha: 'c'.repeat(40), author: { login: 'owner' } }];
  assert.match(candidateProblem(pr(), ctx({ commits })), /a person merges it/);
});

test('a commit with no GitHub author hands the merge over too', () => {
  assert.match(candidateProblem(pr(), ctx({ commits: [{ sha: 'd'.repeat(40), author: null }] })), /a person/);
});

test('factory:hold on the issue holds it', () => {
  assert.match(candidateProblem(pr(), ctx({ issueLabels: ['factory:in-review', 'factory:hold'] })), /hold/);
});

test('factory:hold on the pull request holds it', () => {
  assert.match(candidateProblem(pr({ labels: [{ name: 'factory:hold' }] }), ctx()), /hold/);
});

test('all checks green merges', () => {
  const checkRuns = [run('lint', 'completed', 'success'), run('docs', 'completed', 'skipped'),
    run('merge-gate / gate', 'in_progress', null)];
  assert.strictEqual(checksProblem({ checkRuns, statuses: [], selfPrefix: 'merge-gate' }), null);
});

test('a failed check blocks', () => {
  for (const conclusion of ['failure', 'cancelled', 'timed_out', 'action_required']) {
    const checkRuns = [run('lint', 'completed', conclusion)];
    assert.match(checksProblem({ checkRuns, statuses: [], selfPrefix: 'merge-gate' }), /not green/);
  }
});

test('a running check waits', () => {
  const checkRuns = [run('lint', 'in_progress', null)];
  assert.match(checksProblem({ checkRuns, statuses: [], selfPrefix: 'merge-gate' }), /waiting for lint/);
});

test('no check but the gate blocks', () => {
  const checkRuns = [run('merge-gate / gate', 'completed', 'success')];
  assert.match(checksProblem({ checkRuns, statuses: [], selfPrefix: 'merge-gate' }), /no check/);
});

test('a pending or failed commit status blocks', () => {
  for (const state of ['pending', 'failure', 'error']) {
    const statuses = [{ context: 'ext', state }];
    assert.match(checksProblem({ checkRuns: [], statuses, selfPrefix: 'merge-gate' }), /ext/);
  }
});

test('a green commit status alone is enough', () => {
  assert.strictEqual(checksProblem({ checkRuns: [], statuses: [{ context: 'ext', state: 'success' }],
    selfPrefix: 'merge-gate' }), null);
});

test('a required check that is missing waits', () => {
  const checkRuns = [run('docs', 'completed', 'success')];
  assert.match(checksProblem({ checkRuns, statuses: [], selfPrefix: 'merge-gate', required: ['lint'] }),
    /required checks not successful yet: lint/);
});

test('a required check that was skipped blocks', () => {
  const checkRuns = [run('lint', 'completed', 'skipped')];
  assert.match(checksProblem({ checkRuns, statuses: [], selfPrefix: 'merge-gate', required: ['lint'] }),
    /lint/);
});

// The merge path, against stub API clients: one records reads, the other writes.
function clients({ pull = {}, commits, issueLabels = ['factory', 'factory:in-review'], checkRuns, statuses = [] }) {
  const writes = [];
  const data = {
    pr: { ...pr(), number: 3, mergeable: true, ...pull },
    commits: commits ?? ctx().commits,
    labels: issueLabels.map((name) => ({ name })),
    checkRuns: checkRuns ?? [run('lint', 'completed', 'success')],
  };
  const reader = {
    paginate: async (fn, params) => fn(params),
    rest: {
      pulls: { get: async () => ({ data: data.pr }), listCommits: async () => data.commits },
      issues: { listLabelsOnIssue: async () => data.labels },
      checks: { listForRef: async () => data.checkRuns },
      repos: { getCombinedStatusForRef: async () => ({ data: { statuses } }) },
    },
  };
  const writer = {
    rest: {
      pulls: { merge: async (params) => { writes.push(['merge', params]); } },
      issues: {
        removeLabel: async (params) => {
          writes.push(['unlabel', params.name]);
          if (params.name === 'factory') throw Object.assign(new Error('gone'), { status: 404 });
        },
      },
    },
  };
  return { reader, writer, writes };
}

const OPTIONS = { bot: BOT, defaultBranch: 'main', selfPrefix: 'merge-gate', required: ['lint'] };

test('a green candidate is squash-merged at the checked head and its issue unlabelled', async () => {
  const { reader, writer, writes } = clients({});
  const outcome = await evaluate({ reader, writer }, { owner: 'o', repo: 'r' }, OPTIONS, 3);
  assert.match(outcome, /merged/);
  assert.deepStrictEqual(writes[0], ['merge', { owner: 'o', repo: 'r', pull_number: 3, sha: 'a'.repeat(40),
    merge_method: 'squash' }]);
  // A label already gone (404) does not stop the others.
  assert.deepStrictEqual(writes.slice(1), [['unlabel', 'factory'], ['unlabel', 'factory:in-review']]);
});

test('a pull request GitHub calls unmergeable is left alone', async () => {
  const { reader, writer, writes } = clients({ pull: { mergeable: false } });
  assert.match(await evaluate({ reader, writer }, { owner: 'o', repo: 'r' }, OPTIONS, 3), /not mergeable/);
  assert.deepStrictEqual(writes, []);
});

test('a red head commit merges nothing and touches no label', async () => {
  const { reader, writer, writes } = clients({ checkRuns: [run('lint', 'completed', 'failure')] });
  assert.match(await evaluate({ reader, writer }, { owner: 'o', repo: 'r' }, OPTIONS, 3), /lint/);
  assert.deepStrictEqual(writes, []);
});
