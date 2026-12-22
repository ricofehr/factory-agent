## Why

When the agent's plan run adds a capability that `openspec/specs/` does not have yet, OpenSpec's
specs instructions ask for a `## Purpose` of 50 characters or more at the top of its delta spec,
but the headless run skipped it twice. `openspec validate --strict` does not check a delta's
Purpose, so the gap stays hidden until the change is archived after merge:
`openspec archive` then creates the capability's spec with a placeholder Purpose, and the
target repository's archive workflow fails on it. Twice already a person had to add the Purpose
by hand before the archive could go through.

## What Changes

- The plan prompt (`prompts/plan.md`) requires that the delta spec of every capability not yet
  under `openspec/specs/` starts with a `## Purpose` section: one or two sentences saying what
  the capability is for, at least 50 characters, no placeholder, and never touches the Purpose
  of an existing spec (the run may not write outside its change folder).
- The agent checks the Purpose and its length itself before writing the result file, next to
  `openspec validate`.

## Capabilities

### New Capabilities

- `plan-run`: what the engine's plan run asks of the OpenSpec change it proposes.

### Modified Capabilities

None.

## Impact

- `prompts/plan.md` only. No script, workflow or input changes; callers pick it up with the
  next engine release they pin.
- Branch: `fix/agent-capability-purpose`.
