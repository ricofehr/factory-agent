#!/bin/bash
#
# Hands the agent's work to the publish job, which holds the write token: the
# binary diff from the start commit to the agent's working tree, the result
# file, the failure reason, and the transcript with the model credential
# redacted. Everything here is untrusted input to the publish job, which
# validates what git stages before publishing anything.
#
# Run as root from the repository's checkout, after the agent, whatever its
# outcome. It first ends every process of the agent user, then reads the
# agent's files with root's own copy of the repository (taken by setup before
# the agent ran), never with the agent's .git.
#
# Exits non-zero when an agent process survives: the upload after this step
# holds the run's own tokens, so it is skipped, and the publish job reports a
# generic failure. Other problems are recorded in failure.txt instead.
#
# Environment: RUNNER_TEMP, GITHUB_WORKSPACE, FACTORY_START_SHA; FACTORY_LLM_KEY or
# CLAUDE_CODE_OAUTH_TOKEN, to redact it.

set -euo pipefail

# Root never resolves a command through a directory the agent could write.
export PATH="/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

readonly AGENT_USER="agent"
readonly AGENT_DIR=".factory"
readonly STATE_DIR="${RUNNER_TEMP}/factory-state"
# In the workspace, root-owned: the upload reads it with a relative path,
# which needs no translation from the runner's paths to the container's.
readonly OUT_DIR="${GITHUB_WORKSPACE}/factory-output"

err() {
  echo "handoff: $*" >&2
}

as_agent() {
  setpriv --reuid="${AGENT_USER}" --regid="${AGENT_USER}" --init-groups --no-new-privs --inh-caps=-all "$@"
}

# git on root's copy of the repository, with no configuration able to run a
# command: no hooks, no fsmonitor, no global or system config, no external
# diff or text conversion. The work tree is the agent's checkout.
root_git() {
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_LITERAL_PATHSPECS=1 git \
    --git-dir="${STATE_DIR}/git" --work-tree=. \
    -c core.hooksPath=/dev/null -c core.fsmonitor=false -c safe.directory="${PWD}" "$@"
}

# A repository nested in the checkout (a gitlink directory, say) would make
# git start a child git there, with the agent's own configuration. Its
# processes are all gone by now, so removing them races with nothing.
remove_nested_repositories() {
  find . -mindepth 2 -name .git -prune -exec rm -rf -- {} +
}

# FIFOs and devices would block git; links to files the agent does not own
# would let it read them through root's git.
remove_special_files() {
  find . \( -type p -o -type s -o -type b -o -type c \) -delete
  local linked
  linked="$(find . -path ./.git -prune -o -type f -links +1 -print -quit)"
  if [[ -n "${linked}" ]]; then
    echo "the agent left a hard-linked file (${linked})" > "${OUT_DIR}/failure.txt"
    return 1
  fi
}

# kill(-1) as the agent signals all of its processes at once; a few passes
# catch anything forked during the previous one.
stop_agent_processes() {
  local pass
  for pass in 1 2 3 4 5 6 7 8 9 10; do
    as_agent kill -KILL -1 2> /dev/null || true
    # Zombies (the pod's PID 1 never reaps them) cannot act.
    local live
    # shellcheck disable=SC2009 # pgrep cannot leave out zombies
    live="$(ps -u "${AGENT_USER}" -o stat= | grep -v '^Z' || true)"
    if [[ -z "${live}" ]]; then
      return 0
    fi
    sleep 0.2
  done
  err "processes of ${AGENT_USER} survived ${pass} passes"
  return 1
}

# The agent's result, read with the agent's rights (a symlink it planted can
# only point at what it could read anyway), bounded in time and size: it may be
# a FIFO, or a link to an endless device.
copy_result() {
  timeout 10 setpriv --reuid="${AGENT_USER}" --regid="${AGENT_USER}" --init-groups --no-new-privs \
    --inh-caps=-all head -c 1048576 "${AGENT_DIR}/result.json" > "${OUT_DIR}/result.json" 2> /dev/null \
    || rm -f "${OUT_DIR}/result.json"
}

redact_transcript() {
  local log="${STATE_DIR}/agent.jsonl"
  [[ -f "${log}" ]] || return 0
  node -e '
    const fs = require("fs");
    const secrets = [process.env.FACTORY_LLM_KEY, process.env.CLAUDE_CODE_OAUTH_TOKEN].filter(Boolean);
    let text = fs.readFileSync(process.argv[1], "utf8");
    for (const secret of secrets) text = text.split(secret).join("***");
    // Token shapes the job may have seen in tool output.
    text = text.replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/g, "***");
    fs.writeFileSync(process.argv[2], text);
  ' "${log}" "${OUT_DIR}/agent.jsonl"
}

# Called as a condition, where errexit does not apply: every step checks itself.
write_patch() {
  remove_nested_repositories || return 1
  remove_special_files || return 1
  timeout 5m env GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_LITERAL_PATHSPECS=1 git \
    --git-dir="${STATE_DIR}/git" --work-tree=. \
    -c core.hooksPath=/dev/null -c core.fsmonitor=false -c safe.directory="${PWD}" add --all || return 1
  # .factory/ is the run's own state, whatever a .gitignore in the tree says.
  root_git reset --quiet "${FACTORY_START_SHA}" -- .factory || return 1
  # What setup left behind (a virtualenv, a tool cache) is not the agent's work.
  if [[ -s "${STATE_DIR}/setup-untracked" ]]; then
    root_git reset --quiet --pathspec-from-file="${STATE_DIR}/setup-untracked" --pathspec-file-nul \
      "${FACTORY_START_SHA}" || return 1
  fi
  root_git diff --cached --binary --no-ext-diff --no-textconv "${FACTORY_START_SHA}" > "${OUT_DIR}/changes.patch"
}

main() {
  rm -rf "${OUT_DIR}"
  mkdir -p "${OUT_DIR}"
  stop_agent_processes
  if [[ -f "${STATE_DIR}/failure.txt" ]]; then
    cp "${STATE_DIR}/failure.txt" "${OUT_DIR}/failure.txt"
  fi
  copy_result
  redact_transcript || err "the transcript could not be redacted, so it is not uploaded"
  if ! write_patch; then
    err "could not build the diff"
    rm -f "${OUT_DIR}/changes.patch"
    if [[ ! -f "${OUT_DIR}/failure.txt" ]]; then
      echo "the agent's changes could not be collected" > "${OUT_DIR}/failure.txt"
    fi
  fi
}

main "$@"
