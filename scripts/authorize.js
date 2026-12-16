// Decides, without a model, what a label event starts, and renders the issue
// the agent will read. Only people with write access can start a run, open an
// issue the agent works on, steer it with factory:auto or factory:claude, or
// have their comments read. A queued run may start long after its event, so
// labels are read live, never from the event.
'use strict';

const fs = require('fs');
const path = require('path');
const { LABELS, issueNumber, removeLabels, comment, writeAccess } = require('./lib.js');

const TRIGGERS = { [LABELS.plan]: 'plan', [LABELS.approved]: 'apply' };
const SLUG_WORDS = 5;
const QUESTIONS_HEADER = 'Before I can propose a change, I need answers to these questions:';

function slugify(title) {
  const words = title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/);
  return words.filter(Boolean).slice(0, SLUG_WORDS).join('-') || 'change';
}

// What a reader of the issue on GitHub sees, and nothing more: no HTML
// comments, no Markdown link-reference definitions, no invisible characters.
function visible(text) {
  return (text || '')
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/^ {0,3}\[[^\]\n]+\]:[^\n]*$/gm, '')
    .replace(/[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '');
}

// From the engine's own comments, only the questions it asked: its summaries
// are model text, which must not become trusted input of the next run.
function questionsOnly(body) {
  const index = (body || '').indexOf(QUESTIONS_HEADER);
  if (index < 0) return '';
  return body.slice(index).split('\n').filter((line) => line.startsWith('- ')).join('\n');
}

function render(issue, comments, appSlug) {
  const parts = [`# #${issue.number} ${visible(issue.title)}`, '', visible(issue.body) || '(no description)', ''];
  for (const c of comments) {
    const own = c.user.login === `${appSlug}[bot]`;
    const body = own ? questionsOnly(c.body) : visible(c.body);
    if (body.trim() === '') continue;
    parts.push(`## ${own ? 'Questions asked earlier by the factory agent' : `Comment by ${c.user.login}`} (${c.created_at})`,
      '', body, '');
  }
  return parts.join('\n');
}

async function issueEvents(github, context) {
  return github.paginate(github.rest.issues.listEvents, {
    ...context.repo, issue_number: issueNumber(context), per_page: 100,
  });
}

function lastLabelled(events, label) {
  return events.filter((e) => e.event === 'labeled' && e.label?.name === label).pop();
}

// Whether the label is on the issue now and its latest addition was by a user
// with write access.
async function steered(events, labels, canWrite, label) {
  const last = lastLabelled(events, label);
  return labels.includes(label) && Boolean(last && last.actor?.type === 'User' && await canWrite(last.actor.login));
}

async function trustedComments(github, context, canWrite, appSlug) {
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...context.repo, issue_number: issueNumber(context), per_page: 100,
  });
  const trusted = [];
  for (const c of comments) {
    if (c.user.type === 'Bot' ? c.user.login === `${appSlug}[bot]` : await canWrite(c.user.login)) {
      trusted.push(c);
    }
  }
  return trusted;
}

// The issue's branch, and the commit the agent starts from: the branch's tip,
// or the default branch's tip for a first plan.
async function startPoint(github, context, defaultBranch) {
  const number = issueNumber(context);
  // A later run reuses the branch the first plan made, whatever the title became.
  const { data } = await github.rest.git.listMatchingRefs({ ...context.repo, ref: `heads/factory/issue-${number}-` });
  if (data.length > 1) {
    throw new Error(`several branches match factory/issue-${number}-*: delete all but one`);
  }
  if (data.length === 1) {
    return { branch: data[0].ref.replace('refs/heads/', ''), exists: true, sha: data[0].object.sha };
  }
  const { data: base } = await github.rest.repos.getBranch({ ...context.repo, branch: defaultBranch });
  return { branch: `factory/issue-${number}-${slugify(context.payload.issue.title)}`, exists: false, sha: base.commit.sha };
}

async function refuse(github, context, label, why) {
  await comment(github, context, why);
  await removeLabels(github, context, [label]);
}

// An approval counts only for the proposal currently awaiting it: added after
// the latest `awaiting-approval`, while that label is still on the issue.
function approvesCurrentProposal(events, labels) {
  const awaiting = lastLabelled(events, LABELS.awaiting);
  const approved = lastLabelled(events, LABELS.approved);
  return labels.includes(LABELS.awaiting) && awaiting && approved
    && new Date(approved.created_at) >= new Date(awaiting.created_at);
}

async function decide({ github, context, canWrite, issue, labels, events }) {
  const { label, sender } = context.payload;
  const action = TRIGGERS[label?.name];
  if (!action) return { action: 'none', why: `label ${label?.name} starts nothing` };
  if (sender.type !== 'User' || !await canWrite(sender.login)) {
    return { action: 'none', why: `${sender.login} cannot start a run` };
  }
  if (issue.state !== 'open') return { action: 'none', why: 'the issue is closed' };
  if (!labels.includes(label.name)) return { action: 'none', why: `${label.name} was removed before the run started` };
  if (issue.user.type !== 'User' || !await canWrite(issue.user.login)) {
    await refuse(github, context, label.name,
      'The factory agent only works on issues opened by someone with write access to this repository.');
    return { action: 'none', why: `issue opened by ${issue.user.login}` };
  }
  if (action === 'apply' && !approvesCurrentProposal(events, labels)) {
    await refuse(github, context, label.name,
      `There is no proposal waiting for approval: add \`${LABELS.plan}\` first, then \`${LABELS.approved}\` once it is proposed.`);
    return { action: 'none', why: 'no proposal awaiting approval' };
  }
  return { action, why: `${sender.login} has write access` };
}

async function authorize({ github, context, core, appSlug }) {
  const canWrite = writeAccess(github, context);
  const { data: issue } = await github.rest.issues.get({ ...context.repo, issue_number: issueNumber(context) });
  const labels = issue.labels.map((l) => l.name);
  const events = await issueEvents(github, context);
  const decision = await decide({ github, context, canWrite, issue, labels, events });
  core.notice(`factory-agent: ${decision.action} (${decision.why})`);
  if (decision.action === 'none') {
    core.setOutput('action', 'none');
    return;
  }
  if (decision.action === 'plan') {
    // A new plan supersedes any proposal awaiting approval, and its approval.
    await removeLabels(github, context, [LABELS.awaiting, LABELS.approved]);
  }

  const { data: repo } = await github.rest.repos.get(context.repo);
  const start = await startPoint(github, context, repo.default_branch);
  const comments = await trustedComments(github, context, canWrite, appSlug);
  const input = path.join(process.env.GITHUB_WORKSPACE, 'input');
  fs.mkdirSync(input, { recursive: true });
  fs.writeFileSync(path.join(input, 'issue.md'), render(issue, comments, appSlug));
  core.info(`branch ${start.branch} (${start.exists ? 'exists' : 'new'}) from ${start.sha}`);

  core.setOutput('backend', await steered(events, labels, canWrite, LABELS.claude) ? 'claude' : 'qwen');
  core.setOutput('auto', String(await steered(events, labels, canWrite, LABELS.auto)));
  core.setOutput('branch', start.branch);
  core.setOutput('change', start.branch.replace(/^factory\//, ''));
  core.setOutput('branch-exists', String(start.exists));
  core.setOutput('default-branch', repo.default_branch);
  core.setOutput('start-sha', start.sha);
  core.setOutput('trigger', context.payload.label.name);
  // The later of the event list and the issue's update time: the events API
  // may not list this very labelling yet.
  const times = [lastLabelled(events, context.payload.label.name)?.created_at, context.payload.issue.updated_at]
    .filter(Boolean).map((t) => new Date(t).getTime());
  core.setOutput('trigger-at', new Date(Math.max(...times, 0)).toISOString());
  // Last: a failure above leaves no action for later jobs to act on.
  core.setOutput('action', decision.action);
}

module.exports = authorize;
module.exports.visible = visible;
module.exports.questionsOnly = questionsOnly;
module.exports.approvesCurrentProposal = approvesCurrentProposal;
