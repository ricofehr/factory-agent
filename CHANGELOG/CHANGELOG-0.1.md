# v0.1.1

## Changes by Kind

### Bug Fix

- Keep the local backend's subagents within the gateway key's parallel limit: no background or forked subagents, and at most `llm-max-parallel` (new input, default 2) at a time
- Report a run the model API ended as `api-error <status> <type>`, and a bad backend setting as "not configured", instead of a misleading stop reason

# v0.1.0

## Changes by Kind

### Improvement

- Add the issue agent engine, a reusable workflow that turns a labelled issue into a pull request written by Claude Code, headless, on self-hosted runners; it never merges
- Drive it with labels: `factory` plans (questions or an OpenSpec proposal), `factory:approved` applies the proposal, `factory:auto` does both, `factory:claude` picks the Claude subscription over the local model
- Keep GitHub write tokens away from the model: plan and apply run as an unprivileged user with a read-only checkout, and model-free publish jobs validate the diff before pushing it
