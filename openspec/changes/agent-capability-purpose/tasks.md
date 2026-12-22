## 1. Plan prompt

- [x] 1.1 In `prompts/plan.md` step 4, add the rule: a delta spec for a capability with no spec
  under `openspec/specs/` starts with `## Purpose` and a sentence or two on what it is for, no
  placeholder. Verify: `grep -n "## Purpose" prompts/plan.md` shows the rule inside step 4.
- [x] 1.2 Add the check before the result file is written (with `openspec validate`). Verify:
  the step lists both the validate run and the Purpose check.

## 2. Checks

- [x] 2.1 `openspec validate agent-capability-purpose --strict` passes, and `node --test
  tests/*.test.js` still passes. Verify: both exit 0.
- [ ] 2.2 After merge and release, a pilot issue that adds a capability gets a Purpose without a
  hand fix. Verify: the pilot's archive PR after that merge goes through untouched. Stays open on purpose
  until such an issue runs, so this change archives only after that live check.
