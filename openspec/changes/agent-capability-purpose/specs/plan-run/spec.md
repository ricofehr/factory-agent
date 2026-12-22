## Purpose

Sets what the engine's plan run must put in the OpenSpec change it proposes for an issue, so
that the change validates, can be reviewed on its pull request and archives without a hand fix
after merge.

## ADDED Requirements

### Requirement: New capabilities carry a Purpose

The plan prompt SHALL require that, for each capability the proposed change adds and that has
no spec under `openspec/specs/` yet, the delta spec starts with a `## Purpose` section of at
least 50 characters, with no placeholder text, and SHALL ask the agent to check it before it
writes the result file.

#### Scenario: Plan run adds a new capability

- **WHEN** the plan run proposes a change whose delta spec adds a capability absent from
  `openspec/specs/`
- **THEN** the prompt it receives requires a `## Purpose` section of at least 50 characters of
  real text at the top of that delta spec, checked before the result file

### Requirement: Existing Purposes are left alone

The plan prompt SHALL forbid editing the Purpose of a spec under `openspec/specs/`, even a
placeholder, and SHALL ask the agent to mention such a placeholder in its summary instead.

#### Scenario: Plan run only modifies existing capabilities

- **WHEN** every capability of the proposed change already has a spec under `openspec/specs/`
- **THEN** the prompt asks for no Purpose section in the delta specs, and forbids editing an
  existing spec's Purpose even when it is a placeholder
