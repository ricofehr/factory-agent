// Shared by the model-free jobs of the factory agent (authorize, publish).
'use strict';

const LABELS = {
  plan: 'factory',
  auto: 'factory:auto',
  claude: 'factory:claude',
  needsInfo: 'factory:needs-info',
  awaiting: 'factory:awaiting-approval',
  approved: 'factory:approved',
  inReview: 'factory:in-review',
  failed: 'factory:failed',
};

function issueNumber(context) {
  return context.payload.issue.number;
}

async function addLabels(github, context, labels) {
  await github.rest.issues.addLabels({ ...context.repo, issue_number: issueNumber(context), labels });
}

// The event's own label list may be stale by the time a queued run starts, so
// every label is tried, and an absent one is fine.
async function removeLabels(github, context, labels) {
  for (const name of labels) {
    try {
      await github.rest.issues.removeLabel({ ...context.repo, issue_number: issueNumber(context), name });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
}

async function comment(github, context, body) {
  await github.rest.issues.createComment({ ...context.repo, issue_number: issueNumber(context), body });
}

// Whether a user holds write access or more. `permission` is GitHub's
// normalised level (maintain reads as write, triage as read); an account the
// API does not know, such as a deleted one, holds nothing.
function writeAccess(github, context) {
  const cache = new Map();
  return async (login) => {
    if (!cache.has(login)) {
      try {
        const { data } = await github.rest.repos.getCollaboratorPermissionLevel({ ...context.repo, username: login });
        cache.set(login, ['admin', 'write'].includes(data.permission));
      } catch (error) {
        if (error.status !== 404) throw error;
        cache.set(login, false);
      }
    }
    return cache.get(login);
  };
}

// Model-written text posted on GitHub: no mention pings anyone, and no closing
// keyword closes another issue when the pull request merges.
function neutral(text) {
  return text
    .replace(/@(?=[A-Za-z0-9])/g, '@\u200b')
    .replace(/\b(close[sd]?|fix(e[sd])?|resolve[sd]?)(\s*:?\s+)(?=[\w.-]*\/?[\w.-]*#\d)/gi, '$1\u200b$3');
}

module.exports = { LABELS, issueNumber, addLabels, removeLabels, comment, writeAccess, neutral };
