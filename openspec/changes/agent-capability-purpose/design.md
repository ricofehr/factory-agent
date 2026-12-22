## Context

The plan run follows the target repository's committed `openspec-propose` skill and then runs
`openspec validate <change> --strict`. The specs instructions the skill reads already ask a new
capability's delta spec for a Purpose of 50+ characters, but the headless run skipped it twice,
and `validate --strict` does not check a delta's Purpose. `openspec archive` builds a new capability's spec from the
delta and, finding no Purpose, writes a placeholder that the archive workflow then refuses.

## Goals / Non-Goals

**Goals:** proposals from the plan run archive without a hand fix.

**Non-Goals:** enforcing the rule in the publisher (the owner chose the prompt rule only: a
refused plan run costs more than a hand fix); changing the skills committed in target
repositories; the apply run, which may not edit specs.

## Decisions

- **Prompt rule in the plan run's step 4**, where the other differences from the skill are
  listed, plus a check before the result file. Placing it there keeps one list of what the
  headless run does differently from the interactive skill.
- **"Not yet under `openspec/specs/`" as the test**, since that is exactly the case where
  archive creates a new spec file. For a modified capability the existing spec keeps its
  Purpose; the prompt forbids editing it even when it is a placeholder, since the run may not
  write outside its change folder.
- **The 50-character bound is stated**, because the archive workflow's
  `openspec validate --specs --strict` rejects a shorter Purpose.

## Risks / Trade-offs

- [The model may still skip the rule] → it is stated as a requirement and as a final check; the
  archive workflow still fails loudly if it slips, as today.
