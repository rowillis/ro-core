#!/bin/bash
# Process designer: Rodney Willis
#
# One rung of `gdd run`: the controller resolves the role's ladder, picks
# the rung, and runs this script once per rung it launches, with the rung's
# fields in the environment (GDD_RUN_PROVIDER, GDD_RUN_MODEL,
# GDD_RUN_REASONING, GDD_RUN_COMMAND, and for a served rung GDD_RUN_HARNESS, GDD_RUN_FORMAT,
# GDD_RUN_BASE_URL, GDD_RUN_API_KEY_ENV, GDD_RUN_CONTEXT_LENGTH), the role's
# sandbox (GDD_RUN_SANDBOX), the brief (GDD_RUN_PROMPT), the rung timeout in
# seconds or empty for none (GDD_RUN_TIMEOUT), and the files its output goes
# to (GDD_RUN_STDOUT, GDD_RUN_STDERR). The invocation, the watchdog and the
# process-group kill are rung.sh's, the same ones certify.sh uses. The exit
# status is the rung's, 124 when the watchdog killed it.
#
# With GDD_RUN_DRY_RUN=1 it prints the rung's full command line on stdout
# and runs nothing.
# governs: B-6f8ed47f, B-9eb0f797, B-26ab1999, B-aa788c33, B-351761cb, B-c6d58b95, B-dbffe079
set -uo pipefail

WS="${1:?workspace root required}"
case "${BASH_SOURCE[0]}" in
  */*) SCRIPT_DIR="${BASH_SOURCE[0]%/*}" ;;
  *\\*) SCRIPT_DIR="${BASH_SOURCE[0]%\\*}" ;;
  *) SCRIPT_DIR=. ;;
esac
source "$SCRIPT_DIR/rung.sh" || exit 1

# governs: B-26ab1999, B-6f8ed47f
PROMPT="${GDD_RUN_PROMPT:-}"
BRIEF="${GDD_RUN_BRIEF:-}"
RUNG_PROMPT_MODE="${GDD_RUN_PROMPT_MODE:-inline}"
RUNG_SANDBOX="${GDD_RUN_SANDBOX:-}"
RUNG_ROLE="${GDD_RUN_ROLE:-}"
RUNG_TIMEOUT="${GDD_RUN_TIMEOUT:-}"
RUNG_DRY_RUN="${GDD_RUN_DRY_RUN:-}"
RUNG_CONTROLLER=1
R_HARNESS=("${GDD_RUN_HARNESS:-}"); R_FORMAT=("${GDD_RUN_FORMAT:-}"); R_BASE_URL=("${GDD_RUN_BASE_URL:-}")
R_KEY_ENV=("${GDD_RUN_API_KEY_ENV:-}"); R_CONTEXT=("${GDD_RUN_CONTEXT_LENGTH:-}")
# A described provider's launch words, built by the controller from its
# description: GDD_RUN_ARGC of them, GDD_RUN_ARG_0 onward, or for
# protocol: "acp" descriptions the JSON payload in GDD_ACP_DESC_JSON.
RUNG_DESCRIBED="${GDD_RUN_DESCRIBED:-}"
GDD_ACP_DESC_JSON="${GDD_ACP_DESC_JSON:-}"
RUNG_ARGV=()
if [ "$RUNG_DESCRIBED" = 1 ]; then
  i=0
  while [ "$i" -lt "${GDD_RUN_ARGC:-0}" ]; do
    word="GDD_RUN_ARG_$i"
    RUNG_ARGV[i]="${!word:-}"
    i=$((i + 1))
  done
fi
SCRATCH="${TMPDIR:-/tmp}"
case "$SCRATCH" in /*|[A-Za-z]:[\\/]*) ;; *) SCRATCH="$PWD/$SCRATCH" ;; esac
RUNG_SCRATCH_DIR=""
RUNG_CONFIG=""

set -- "${GDD_RUN_PROVIDER:-}" "${GDD_RUN_MODEL:-}" "${GDD_RUN_REASONING:-}" "${GDD_RUN_COMMAND:-}" 0
if [ "$RUNG_DRY_RUN" = 1 ]; then
  ( invoke_rung "$@" )
  exit $?
fi
RUNG_STDOUT="${GDD_RUN_STDOUT:?stdout path required}"
RUNG_STDERR="${GDD_RUN_STDERR:?stderr path required}"
# A local rung's transcripts live in RUNG_CONFIG, which this trap deletes.
# Copy them beside stdout first so the controller can read them after.
# bash 3.2, which macOS ships, has no globstar, and the test PATH has no
# find or cp, so the copy walks one directory level at a time.
copy_tree() {
  local src="$1" dest="$2" entry base
  for entry in "$src"/*; do
    [ -e "$entry" ] || continue
    base="${entry##*/}"
    if [ -d "$entry" ] && [ ! -L "$entry" ]; then
      mkdir -p "$dest/$base" || return 0
      copy_tree "$entry" "$dest/$base" || return 0
    elif [ -f "$entry" ] && [ ! -L "$entry" ]; then
      case "$base" in
        *.jsonl|usage.json) cat "$entry" > "$dest/$base" || return 0 ;;
      esac
    fi
  done
}
copy_rung_sessions() {
  [ -n "${RUNG_STDOUT:-}" ] || return 0
  [ -d "${RUNG_CONFIG:-}" ] || return 0
  local dest="${RUNG_STDOUT}.sessions"
  mkdir -p "$dest" || return 0
  shopt -s nullglob
  copy_tree "$RUNG_CONFIG" "$dest"
}
# governs: B-2ec16d12
RUNG_SCRATCH_DIR="$(make_private_scratch_dir "$SCRATCH" "gdd-run-rung-")" || exit 125
RUNG_CONFIG="$RUNG_SCRATCH_DIR/home"
_RUN_RUNG_CLEANED=""
cleanup_run_rung() {
  [ -z "$_RUN_RUNG_CLEANED" ] || return 0
  _RUN_RUNG_CLEANED=1
  copy_rung_sessions
  reap_rung
  if [ -n "${RUNG_SCRATCH_DIR:-}" ]; then
    rm -rf "$RUNG_SCRATCH_DIR"
  elif [ -n "${RUNG_CONFIG:-}" ]; then
    rm -rf "$RUNG_CONFIG"
  fi
}
trap 'cleanup_run_rung' EXIT
trap 'cleanup_run_rung; trap - INT; kill -INT $$' INT
trap 'cleanup_run_rung; trap - TERM; kill -TERM $$' TERM
run_rung "$@" < /dev/null
exit $?
