# factory-agent

A reusable GitHub Actions workflow that turns a labelled GitHub issue into a pull request written
by an agent: Claude Code, headless, on self-hosted runners labelled `yakir`. It plans with
OpenSpec, waits for approval unless told not to, implements, verifies, lints, reviews, and opens a
pull request. **It never merges.**

The repository holds no secret. Enrolled repositories pass their own.

## The flow

| Label | Set by | What happens |
|---|---|---|
| `factory` | someone with write access | **Plan**: the agent reads the issue, then either asks questions (`factory:needs-info`) or writes an OpenSpec change on `factory/issue-<n>-<slug>` behind a pull request, a draft where the plan allows it (`factory:awaiting-approval`). |
| `factory:approved` | someone with write access | **Apply**, only on an issue awaiting approval: implement, verify, lint, review; the pull request becomes ready (`factory:in-review`). |
| `factory:auto` | someone with write access | No wait: the plan run goes straight on to apply. |
| `factory:claude` | someone with write access | Use the Claude subscription instead of the local model. |
| `factory:failed` | the engine | The run stopped; the reason and the run log are in a comment. |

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

Plus the eight `factory*` labels, and the `factory-author` GitHub App installed on the repository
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

## Layout

| Path | What |
|---|---|
| `.github/workflows/agent.yml` | The reusable workflow: authorize, plan, apply, and their publish jobs |
| `.github/actions/setup/` | Toolchain, repository setup, branch and start point |
| `toolchain/` | The agent's CLI tools, locked |
| `scripts/run-agent.sh` | Runs `claude -p` on one phase with the chosen backend and limits |
| `scripts/stop-reason.js` | Why the agent stopped, read from its transcript, in a shape safe for a comment |
| `scripts/handoff.sh` | The diff, result and redacted transcript handed to the publish job |
| `scripts/authorize.js`, `scripts/publish.js` | The model-free decisions and every GitHub side effect |
| `prompts/` | The plan and apply instructions given to the agent |

Releases are tags (`v0.1.0`, …); callers pin the tag's commit SHA.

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
| `.github/workflows/` | `lint` (required check) and `openspec-archive` (archives merged changes). |

Start a task with `/new-task <what you want>` (Claude Code) or by asking the agent to run the
`new-task` skill. Prerequisites: `git`, `gh` (authenticated), and the `openspec` CLI.

The `openspec-archive` workflow needs the `OPENSPEC_ARCHIVE_TOKEN` repository secret: a
fine-grained token with *Contents* and *Pull requests* read/write on this repository, stored
with `gh secret set OPENSPEC_ARCHIVE_TOKEN` (it prompts for the value).
