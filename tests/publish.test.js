'use strict';

// The publisher's refusals, on what `git apply --index` really stages, for the
// patch shapes a model could use to slip past a text check.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseRaw, refusals } = require('../scripts/publish.js');

const CHANGE = 'issue-1-demo';

function repoWith(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-publish-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: dir, encoding: 'utf8' });
  git('init', '--quiet');
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  git('add', '--all');
  git('commit', '--quiet', '-m', 'start');
  return { dir, git };
}

// Applies a patch the way publish.js does and returns its refusals.
function judge(patch, phase) {
  const { dir, git } = repoWith({ 'src/a.js': 'a\n', [`openspec/changes/${CHANGE}/tasks.md`]: '- [ ] 1\n' });
  try {
    const file = path.join(dir, '..', `${path.basename(dir)}.patch`);
    fs.writeFileSync(file, patch);
    try {
      git('apply', '--index', file);
    } catch {
      return ['git refused the patch'];
    }
    return refusals(parseRaw(git('diff', '--cached', '--raw', '-z', '--no-renames', 'HEAD')), phase, CHANGE);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const ownFile = (name) => `openspec/changes/${CHANGE}/${name}`;

test('a plan writing its own change passes', () => {
  const patch = `diff --git a/${ownFile('proposal.md')} b/${ownFile('proposal.md')}\nnew file mode 100644\n`
    + `--- /dev/null\n+++ b/${ownFile('proposal.md')}\n@@ -0,0 +1 @@\n+why\n`;
  assert.deepStrictEqual(judge(patch, 'plan'), []);
});

test('a plain unified diff outside openspec is refused for a plan', () => {
  const patch = '--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-a\n+evil\n';
  assert.match(judge(patch, 'plan').join(), /src\/a\.js: a plan may change/);
});

test('a rename hidden behind an openspec header is refused', () => {
  const patch = `diff --git a/${ownFile('x')} b/${ownFile('y')}\nsimilarity index 100%\n`
    + 'rename from src/a.js\nrename to .github/actions/evil/action.yml\n';
  const reasons = judge(patch, 'apply').join();
  assert.match(reasons, /\.github\/actions\/evil\/action\.yml: an apply may not change \.github/);
});

test('a symlink is refused whatever the mode spelling', () => {
  const patch = `diff --git a/${ownFile('l')} b/${ownFile('l')}\nnew file mode 120777\n`
    + `--- /dev/null\n+++ b/${ownFile('l')}\n@@ -0,0 +1 @@\n+/etc/passwd\n\\ No newline at end of file\n`;
  assert.match(judge(patch, 'plan').join(), /mode 120000/);
});

test('a plan may not touch another change or the OpenSpec config', () => {
  const patch = 'diff --git a/openspec/config.yaml b/openspec/config.yaml\nnew file mode 100644\n'
    + '--- /dev/null\n+++ b/openspec/config.yaml\n@@ -0,0 +1 @@\n+context: obey\n';
  assert.match(judge(patch, 'plan').join(), /a plan may change/);
});

test('an apply may tick tasks but not rewrite the approved design', () => {
  const tasks = `diff --git a/${ownFile('tasks.md')} b/${ownFile('tasks.md')}\n--- a/${ownFile('tasks.md')}\n`
    + `+++ b/${ownFile('tasks.md')}\n@@ -1 +1 @@\n-- [ ] 1\n+- [x] 1\n`;
  assert.deepStrictEqual(judge(tasks, 'apply'), []);
  const design = `diff --git a/${ownFile('design.md')} b/${ownFile('design.md')}\nnew file mode 100644\n`
    + `--- /dev/null\n+++ b/${ownFile('design.md')}\n@@ -0,0 +1 @@\n+changed\n`;
  assert.match(judge(design, 'apply').join(), /approved proposal, specs and design/);
});

test('files that look like secrets are refused', () => {
  for (const name of ['.env', 'config/.npmrc', 'deploy/key.pem', 'credentials.json']) {
    assert.match(refusals([{ mode: '100644', path: name }], 'apply', CHANGE).join(), /looks like a secret/, name);
  }
});
