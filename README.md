# factory-agent

Reusable GitHub Actions engine that turns labelled issues into agent-written pull requests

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
