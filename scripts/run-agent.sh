#!/bin/bash
#
# Runs Claude Code headless on one phase of the issue flow, from the repository's
# checkout, and fails unless the run ended normally and left its result file.
#
# Usage: run-agent.sh <plan|apply> <max-turns> <time-limit-minutes>
#
# Environment:
#   FACTORY_BACKEND          qwen (LiteLLM) or claude (subscription)
#   FACTORY_LLM_URL          LiteLLM endpoint (qwen)
#   FACTORY_LLM_MODEL        the one model asked for (qwen)
#   FACTORY_LLM_KEY          the repository's LiteLLM key (qwen)
#   CLAUDE_CODE_OAUTH_TOKEN  the subscription token (claude)
#   FACTORY_CHANGE, FACTORY_BRANCH, FACTORY_DEFAULT_BRANCH
#                            run parameters handed to the prompt
#
# The agent runs as the unprivileged `agent` user, with only the variables it
# needs: the runner's own variables never reach it.

set -euo pipefail

# The agent keeps the step's PATH (the setup command's tools); root resolves
# its own commands through system directories only.
readonly AGENT_PATH="${PATH}"
export PATH="/opt/factory-toolchain/node_modules/.bin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

# Written by the agent: its input and its result, in the checkout it owns.
readonly AGENT_DIR=".factory"
readonly RESULT_FILE="${AGENT_DIR}/result.json"
# Written by this script as root, where the agent user cannot reach.
readonly STATE_DIR="${RUNNER_TEMP}/factory-state"
# Root-owned copy made by the setup action.
readonly ENGINE_DIR="/opt/factory-engine"
readonly LOG_FILE="${STATE_DIR}/agent.jsonl"
# The job pod is ephemeral, holds no GitHub write token and only the chosen
# backend's credential, and the agent runs as an unprivileged user, so it gets
# a broad tool allowlist instead of interactive approval. It never needs to
# bypass it.
# Agent and Task are the subagent tool's current and former names.
readonly ALLOWED_TOOLS="Bash,Read,Edit,Write,Glob,Grep,Agent,Task,TodoWrite,Skill,WebFetch"

err() {
  echo "run-agent: $*" >&2
}

configure_backend() {
  case "${FACTORY_BACKEND}" in
    qwen)
      if [[ -z "${FACTORY_LLM_KEY:-}" ]]; then
        err "the local backend needs the llm-key secret"
        return 1
      fi
      export ANTHROPIC_BASE_URL="${FACTORY_LLM_URL}"
      export ANTHROPIC_AUTH_TOKEN="${FACTORY_LLM_KEY}"
      # Every model name Claude Code may ask for maps to the one model the
      # gateway serves, so no request names a model it would refuse.
      local var
      for var in ANTHROPIC_MODEL ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL \
        ANTHROPIC_DEFAULT_HAIKU_MODEL ANTHROPIC_SMALL_FAST_MODEL CLAUDE_CODE_SUBAGENT_MODEL; do
        export "${var}=${FACTORY_LLM_MODEL}"
      done
      export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
      unset CLAUDE_CODE_OAUTH_TOKEN
      ;;
    claude)
      if [[ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]]; then
        err "factory:claude needs the claude-oauth-token secret"
        return 1
      fi
      unset ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN
      ;;
    *)
      err "unknown backend '${FACTORY_BACKEND}'"
      return 1
      ;;
  esac
  unset FACTORY_LLM_KEY ANTHROPIC_API_KEY
}

build_prompt() {
  local phase="$1"
  cat <<EOF
Run parameters:
- issue file: ${AGENT_DIR}/issue.md
- result file: ${RESULT_FILE}
- OpenSpec change name: ${FACTORY_CHANGE}
- branch (already checked out): ${FACTORY_BRANCH}
- default branch: ${FACTORY_DEFAULT_BRANCH}

EOF
  cat "${ENGINE_DIR}/prompts/${phase}.md"
}

fail_with() {
  echo "$1" > "${STATE_DIR}/failure.txt"
  return 1
}

# Prints the stop reason of the run's final result event, or "none".
stop_reason() {
  [[ -f "${LOG_FILE}" ]] || { echo none; return 0; }
  node -e '
    const lines = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n");
    let reason = "none";
    for (const line of lines) {
      try {
        const event = JSON.parse(line);
        if (event.type === "result") reason = event.subtype;
      } catch (e) { /* a partial line from a killed run */ }
    }
    console.log(reason);
  ' "${LOG_FILE}"
}

main() {
  local phase="$1" max_turns="$2" minutes="$3"
  if [[ "${phase}" != "plan" && "${phase}" != "apply" ]]; then
    err "phase must be plan or apply, not '${phase}'"
    return 2
  fi
  rm -f "${RESULT_FILE}"
  configure_backend || fail_with "the ${FACTORY_BACKEND} backend is not configured (missing secret)"
  # Set on its own line: a failure inside an argument's substitution would not
  # stop the script, and the agent would start without its instructions.
  local prompt
  prompt="$(build_prompt "${phase}")"

  local -a agent_env=("PATH=${AGENT_PATH}" "HOME=/home/agent" "USER=agent" "LANG=C.UTF-8")
  local var
  for var in "${!ANTHROPIC_@}" "${!CLAUDE_CODE_@}"; do
    agent_env+=("${var}=${!var}")
  done

  local status=0 started="${SECONDS}"
  timeout --kill-after=1m "${minutes}m" \
    setpriv --reuid=agent --regid=agent --init-groups --no-new-privs --inh-caps=-all \
    env -i "${agent_env[@]}" claude -p "${prompt}" \
    --max-turns "${max_turns}" \
    --permission-mode acceptEdits \
    --allowedTools "${ALLOWED_TOOLS}" \
    --output-format stream-json --verbose \
    < /dev/null > "${LOG_FILE}" || status=$?
  # Nothing the agent started may keep writing while the runner copies the
  # workspace after this step; the handoff checks again.
  setpriv --reuid=agent --regid=agent --init-groups kill -KILL -1 2> /dev/null || true

  # 137 is also what an out-of-memory kill returns: only the clock tells.
  if [[ "${status}" -eq 124 ]] || (( status == 137 && SECONDS - started >= minutes * 60 )); then
    fail_with "the time limit (${minutes} minutes)"
  fi
  if [[ "${status}" -eq 137 ]]; then
    fail_with "the agent was killed (exit 137), most likely out of memory"
  fi
  local reason
  reason="$(stop_reason)"
  echo "run-agent: ${phase} ended with '${reason}' (exit ${status})"
  if [[ "${reason}" == "error_max_turns" ]]; then
    fail_with "the turn limit (${max_turns})"
  fi
  if [[ "${status}" -ne 0 || "${reason}" != "success" ]]; then
    fail_with "the agent stopped with '${reason}' (exit ${status})"
  fi
  if [[ ! -f "${RESULT_FILE}" || -L "${RESULT_FILE}" || ! -s "${RESULT_FILE}" ]]; then
    fail_with "the agent ended without writing its result"
  fi
}

main "$@"
