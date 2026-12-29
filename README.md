# factory-agent

A reusable GitHub Actions workflow that turns a labelled GitHub issue into a pull request written
by an agent: Claude Code, headless, on self-hosted runners labelled `yakir`. It plans with
OpenSpec, waits for approval unless told not to, implements, verifies, lints, reviews, and opens a
pull request. **The agent never merges.** Two more reusable workflows carry the pull request the
rest of the way: the [merge gate](#merge-gate) merges it once every check is green, and the
[build](#build) turns the merge into an image pinned by digest in a deployments repository.

The repository holds no secret. Enrolled repositories pass their own.

## The flow

| Label | Set by | What happens |
|---|---|---|
| `factory` | someone with write access | **Plan**: the agent reads the issue, then either asks questions (`factory:needs-info`) or writes an OpenSpec change on `factory/issue-<n>-<slug>` behind a pull request, a draft where the plan allows it (`factory:awaiting-approval`). |
| `factory:approved` | someone with write access | **Apply**, only on an issue awaiting approval: implement, verify, lint, review; the pull request becomes ready (`factory:in-review`). |
| `factory:auto` | someone with write access | No wait: the plan run goes straight on to apply. |
| `factory:claude` | someone with write access | Use the Claude subscription instead of the local model. |
| `factory:failed` | the engine | The run stopped; the reason and the run log are in a comment. |
| `factory:hold` | someone with write access, on the issue or the pull request | The merge gate leaves the pull request alone until the label is removed. |

Only people with write access count: a run starts only on a label they add, only on an issue
they opened, `factory:auto` and `factory:claude` count only if they added them, and only their
comments (and the engine's own) reach the agent. HTML comments, which GitHub does not show, are
removed before the agent reads anything. Bot events never start a run.

## How a run is split

| Job | Model | Holds | Does |
|---|---|---|---|
| `authorize` | no | App token, `id-token` | Decides plan, apply or nothing; renders the issue for the agent |
| `plan` / `apply` | **yes** | the model credential, a read-only checkout | Runs Claude Code in a job container; hands over a diff, a result file and its transcript |
| `plan-publish` / `apply-publish` | no | a freshly minted App token | Validates the diff, commits and pushes it to the issue's branch, comments, labels, pull request |

Anything in the model's job can be read or rewritten by the model, so the GitHub write token
never enters it. The model runs as an unprivileged `agent` user (uid 20001) with a minimal
environment; before it starts, the job checks that this user can write nothing outside the
repository's checkout, and after it, every process of that user is killed before any further
step runs. The engine runs from a root-owned copy, and the diff is taken with root's own copy of
the repository, never with the agent's `.git`. `authorize` picks the commit the agent starts
from. The publish job applies the diff there and validates what git
actually staged, so the agent's own commits are checked too. It refuses: for a plan, anything
outside the plan's own `openspec/changes/<change>/`; for an apply, anything under `.github/` and
any rewrite of the approved proposal, design and specs; always, `.git` paths, symlinks,
submodules and files that look like secrets. Model text posted on GitHub has its mentions and
closing keywords neutralised. **Nothing here merges.**

**What the model can still reach**: the credential of the backend chosen for the run (the
repository's LiteLLM key, or with `factory:claude` the subscription token), because Claude Code
needs it, and the internet. Enrol private repositories whose issues come from people you trust.
The transcript is uploaded with that credential and common token shapes redacted.

**What the model's code can reach once pushed**: the engine pushes as an App so that CI runs on
the pull request, which means the caller's CI runs the agent's code, with the secrets and token
that CI gets, before anyone has reviewed it. Keep secrets out of jobs that run on
`factory/*` branches (environments with required reviewers, or a job condition on
`github.head_ref`).

## Backends

| | Default | `factory:claude` |
|---|---|---|
| Model | `qwen3-coder-next` through LiteLLM's Anthropic-compatible endpoint (`llm-url`, `llm-model` inputs) | The owner's Claude subscription |
| Secret | `llm-key`, a LiteLLM virtual key for the repository | `claude-oauth-token`, from `claude setup-token` |

The agent's jobs run in a job container (pinned `node` image), so on the yakir cluster they land
in the repository's job namespace, the only place allowed to reach the LLM gateway. Claude Code
and OpenSpec come from `toolchain/package-lock.json` (`npm ci`), which Dependabot keeps current.

## Enrolling a repository

The repository needs OpenSpec, committed `openspec-*` skills, a `CLAUDE.md`, and the
`quality-reviewer` and `security-reviewer` agents, then this caller. Pin the engine by the full
commit SHA of a release: every prompt and script follows that commit.

```yaml
# .github/workflows/factory.yml
name: factory
on:
  issues:
    types: [labeled]
permissions:
  contents: read
  id-token: write   # lets the engine locate its own commit (authorize job only)
# One run per issue: a later event waits, and of several waiting only the newest runs.
# Other label events get a group of their own, so they never cancel a waiting run. (Anyone
# who can label can still replace a waiting run; authorize then drops theirs.)
concurrency:
  group: >-
    ${{ (github.event.label.name == 'factory' || github.event.label.name == 'factory:approved')
    && github.event.sender.type == 'User' && format('factory-{0}', github.event.issue.number)
    || github.run_id }}
jobs:
  agent:
    if: >-
      (github.event.label.name == 'factory' || github.event.label.name == 'factory:approved')
      && github.event.sender.type == 'User'
    uses: ricofehr/factory-agent/.github/workflows/agent.yml@<commit sha> # v0.1.0
    with:
      setup-command: ./hack/agent-setup.sh   # optional: installs the repository's linters
    secrets:
      app-client-id: ${{ secrets.FACTORY_APP_CLIENT_ID }}
      app-private-key: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}
      llm-key: ${{ secrets.FACTORY_LLM_KEY }}
      claude-oauth-token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

Plus the nine `factory*` labels, and the `factory-author` GitHub App installed on the repository
with Contents, Issues and Pull requests read and write. Pushes made with the run's own
`GITHUB_TOKEN` would not start CI, which is why the engine writes as the App.

| Input | Default | |
|---|---|---|
| `setup-command` | none | Run as root before the agent, on the default branch's version of the repository, at most 15 minutes. Install tools outside the checkout and system-wide (`/opt`, `/usr/local/bin`): the agent runs as another user with its own `HOME`, and the job refuses to start the agent if `PATH` or a variable set by setup leads into the checkout, or if setup hard-linked files into it |
| `llm-url` | the in-cluster LiteLLM Service | |
| `llm-model` | `qwen3-coder-next` | Every model name Claude Code asks for maps to it |
| `llm-max-parallel` | `2` | This run's share of the key's `max_parallel_requests` (the whole of it when the repository runs one agent at a time), and at least 2 for the two parallel reviews of an apply. On the local backend the agent runs no background or forked subagent, only its main loop spawns subagents, and at most this many run at once. A short burst over the limit (parallel WebFetch calls) gets a 429 that Claude Code retries |

Limits are the engine's: a plan agent stops after 85 minutes or 150 turns, an apply agent after
175 minutes or 400 turns. Either way the issue gets `factory:failed` and a comment naming the
limit. A run the model API ended is reported with the HTTP status and error type.

The redacted transcript is kept as a workflow artifact for 14 days; on a public repository,
artifacts are public.

## Merge gate

`merge-gate.yml` squash-merges, as the App, every open pull request that meets all of these:
- opened by the App from `factory/issue-<n>-*` into the default branch, from the same repository;
- no longer a proposal (not a draft, no `[factory proposal]` title), with the issue at `factory:in-review`;
- every commit authored by the App. A person who pushes to the branch takes the merge over;
- mergeable, every check named in `required-checks` present on the head commit and successful
  (a job that has not started has no check run yet, and a skipped one proves nothing), and every
  other check run and commit status completed green (success, neutral or skipped), the gate's
  own aside;
- no `factory:hold` on the pull request or the issue.

The merge names the head commit it checked, so a push in between makes it fail. Then the issue's
`factory*` labels are removed. The gate reads with the run's own token (checks, statuses) and
writes with the App's (merge, labels). It reads the API only: no pull request is checked out.
Merging as the App is what makes the merge's push start the repository's workflows.

A repository where the App is not installed gets no token, so the gate merges nothing there.
Install the App only on repositories whose agent pull requests may merge unattended.

```yaml
# .github/workflows/merge-gate.yml
name: merge-gate
on:
  workflow_run:
    workflows: [lint]          # every CI workflow that runs on pull requests
    types: [completed]
  pull_request_target:
    types: [ready_for_review, labeled, unlabeled, edited]
  issues:
    types: [labeled, unlabeled]
permissions:
  contents: read
  pull-requests: read
  issues: read
  checks: read
  statuses: read
  id-token: write   # lets the engine locate its own commit
concurrency:
  group: merge-gate
jobs:
  merge-gate:   # the job id is the prefix of the gate's own check runs
    uses: ricofehr/factory-agent/.github/workflows/merge-gate.yml@<commit sha> # v0.2.0
    with:
      required-checks: lint    # every CI job: each must exist on the head commit and succeed
    secrets:
      app-client-id: ${{ secrets.FACTORY_APP_CLIENT_ID }}
      app-private-key: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}
```

Every trigger runs the default branch's copy of the caller, never a pull request's.

## Build

`build.yml` runs on a push to the default branch. It needs:
- a runner labelled `yakir-build` whose job pods may reach a BuildKit daemon;
- a registry the daemon may push to;
- a deployments repository where the App is installed.

| Job | Runs on | What it does |
|---|---|---|
| `image` | `yakir-build`, in a job container | Builds the Dockerfile with `buildctl` (pinned by SHA-256) against the daemon, with `APP_VERSION` = the commit and `SOURCE_DATE_EPOCH` = its time, to an OCI layout directory (what Trivy reads). Trivy (pinned) fails it on a HIGH or CRITICAL finding that has a fix. It then builds again, cached, pushing `<registry>/factory/<app>:<sha>`, and fails unless the pushed digest is the scanned one. |
| `bump` | `yakir` | Sets the one `tag:` line of `apps/<app>/values.yaml` in the deployments repository to `<sha>@sha256:<digest>` (`scripts/bump.js`). It pushes branch `bump/<app>`, always the default branch plus that commit, as the App, and opens a pull request unless one is open. |

The registry credentials reach `buildctl` only; BuildKit passes them to the daemon per session,
so no `RUN` step sees them.

```yaml
# .github/workflows/build.yml
name: build
on:
  push:
    branches: [main]
permissions:
  contents: read
  id-token: write   # lets the engine locate its own commit (bump job)
concurrency:
  group: build
jobs:
  build:
    uses: ricofehr/factory-agent/.github/workflows/build.yml@<commit sha> # v0.2.0
    with:
      registry: ${{ vars.FACTORY_REGISTRY }}   # a variable: the host stays out of git
    secrets:
      registry-user: ${{ secrets.FACTORY_REGISTRY_USER }}
      registry-password: ${{ secrets.FACTORY_REGISTRY_PASSWORD }}
      app-client-id: ${{ secrets.FACTORY_APP_CLIENT_ID }}
      app-private-key: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}
```

| Input | Default | |
|---|---|---|
| `registry` | required | The registry host |
| `app` | the repository's name | The image `factory/<app>` and the directory `apps/<app>` |
| `dockerfile`, `context` | `Dockerfile`, `.` | |
| `buildkit-address` | the in-cluster daemon's Service | |
| `deployments-repository` | `factory-deployments` | Under the same owner |

## Layout

| Path | What |
|---|---|
| `.github/workflows/agent.yml` | The reusable workflow: authorize, plan, apply, and their publish jobs |
| `.github/workflows/merge-gate.yml`, `scripts/merge-gate.js` | The merge gate |
| `.github/workflows/build.yml`, `scripts/bump.js` | The image build and the digest bump |
| `.github/actions/setup/` | Toolchain, repository setup, branch and start point |
| `toolchain/` | The agent's CLI tools, locked |
| `scripts/run-agent.sh` | Runs `claude -p` on one phase with the chosen backend and limits |
| `scripts/stop-reason.js` | Why the agent stopped, read from its transcript, in a shape safe for a comment |
| `scripts/handoff.sh` | The diff, result and redacted transcript handed to the publish job |
| `scripts/authorize.js`, `scripts/publish.js` | The model-free decisions and every GitHub side effect |
| `prompts/` | The plan and apply instructions given to the agent |

## Releases

Every merged `feat` (minor), `fix` (patch) or `<type>!` pull request is tagged and released by
`.github/workflows/release.yml`, from the bullets it adds to `CHANGELOG/unreleased.md`; the notes then
move to `CHANGELOG/CHANGELOG-X.Y.md`. The PR title's conventional type picks the bump; any other type
releases nothing. The history is backfilled from v0.1.0. Callers pin a release's commit SHA, with the
tag as a comment. The project is pre-1.0: the major stays 0, so never use a `<type>!` title until it
is declared stable.

## Development

This repository is set up for agent-driven, spec-driven development with
[OpenSpec](https://github.com/Fission-AI/OpenSpec). It works the same in Claude Code, opencode and
Antigravity (`agy`), with no configuration needed in your home directory:

| Path | Contents |
|---|---|
| `CLAUDE.md`, `AGENTS.md` | Rules for every coding agent (workflow, dev rules, style, no personal data). |
| `.agents/` | Skills shared by every harness (`new-task`, `post-impl-check`, `push-pr`, `openspec-*`), and the agents and rules for `agy`. |
| `.claude/` | Claude Code agents, settings, helper scripts, and links to the shared skills. |
| `.opencode/` | The agents for opencode. |
| `openspec/` | Specs and in-flight changes. |
| `.github/workflows/` | `lint` (required check), `openspec-archive` (archives merged changes), and `release` / `release-notes` (release merged changes, check their notes). |

Start a task with `/new-task <what you want>` (Claude Code) or by asking the agent to run the
`new-task` skill. Prerequisites: `git`, `gh` (authenticated), and the `openspec` CLI.

The `openspec-archive` workflow needs the `OPENSPEC_ARCHIVE_TOKEN` repository secret: a
fine-grained token with *Contents* and *Pull requests* read/write on this repository, stored
with `gh secret set OPENSPEC_ARCHIVE_TOKEN` (it prompts for the value).
