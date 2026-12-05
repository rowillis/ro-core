#!/bin/bash
# Process designer: Rodney Willis
#
# One rung's invocation and its process-group kill, shared by the bundled
# certifier (certify.sh) and `gdd run` (run-rung.sh). Sourced, never run: it
# defines functions and reads the caller's globals --
#   WS            the workspace root
#   PROMPT        the prompt the rung is handed
#   RUNG_SANDBOX  read-only (every role but coder) or workspace-write (coder)
#   RUNG_TIMEOUT  seconds before the watchdog kills the rung; empty for none
#   RUNG_STDOUT, RUNG_STDERR  files the rung's output is written to
#   RUNG_CONFIG   a scratch directory a served rung's harness home, or its
#                 copilot providers.json, is made in
#   R_HARNESS, R_FORMAT, R_BASE_URL, R_KEY_ENV, R_CONTEXT  a served rung's
#                 fields, by index; R_HARNESS picks what runs it
#   RUNG_DRY_RUN  1 to print the rung's command line instead of running it
#   RUNG_CONTROLLER  1 when the rung is a role's agent (`gdd run`), which
#                 must run the controller's commands -- its own work start,
#                 evidence record, work done -- whatever its sandbox; empty
#                 for the certifier, whose receipt the controller records
#
# The certifier's Codex invocations use a scratch-only review profile;
# other read-only invocations use codex -s read-only,
# claude --permission-mode plan, grok --sandbox read-only, and
# copilot with write and edit denied and only read-only shell prefixes
# allowed; workspace-write is codex -s workspace-write, claude
# --permission-mode acceptEdits, grok --sandbox workspace-write, and copilot
# with no tool denied (--allow-all-tools, so a headless coder can run the
# controller's commands). gemini runs agy acp --sandbox via scripts/acp-rung.mjs
# with an ephemeral --cli_dir_name settings.json so the user's own ~/.gemini
# settings are neither read for permissions nor written, while keeping login
# intact: mode plan + reject-all permission policy for certify.sh (RUNG_CONTROLLER
# unset), mode default + controller/read-only command allow-list and all 8
# file-write tools denied for read-only roles under gdd run (RUNG_CONTROLLER=1),
# and mode accept-edits + proceed-in-sandbox when workspace-write.
# A local rung changes only where the model is served.
#
# Under RUNG_CONTROLLER=1 (`gdd run`) every role can run ./gdd, since a
# role that cannot record its own work or evidence cannot do its role.
# claude, which has an allow-list: the coder is acceptEdits with the
# controller, node, git status and git diff allowed; a read-only role is
# --permission-mode default with Edit, Write and NotebookEdit denied and only
# Read, Grep, Glob and the controller allowed (plan mode denies every
# shell command). copilot's read-only role also allows ./gdd and
# node .gdd-controller/gdd.mjs. codex and grok have no command allow-list,
# and their read-only sandbox denies the writes ./gdd makes under .gdd/, so
# a read-only role there runs workspace-write; the read-only boundary is
# the brief's, and its claims are checked as every rung's are. Only bash builtins, the provider CLIs and node are used, so a
# caller whose PATH holds nothing else still runs a rung.

# `models resolve` judges a rung reachable from the caller's directory, and
# the claude and copilot rungs run after `cd "$WS"`. So, before the cd, each
# such rung's CLI is resolved to an absolute path from the caller's
# directory (resolve_here), and the rung's PATH is the caller's as it reads
# from there (rung_path): the directory of the node found the same way
# first, or, when that directory's absolute name holds a colon, a private
# directory whose name holds none and that holds a node link to it
# (link_node, RUNG_NODE_DIR), so a launcher whose `#!/usr/bin/env node` line
# looks node up still finds it, then every caller entry with each relative,
# `.` or empty one made absolute from the caller's directory, so an
# interpreter or helper the launcher looks up through such an entry is found
# where it resolved before the cd rather than under the workspace. When the
# caller's directory's absolute name holds a colon, a relative entry is left
# as given, since that name cannot be put on PATH.
# governs: B-6f8ed47f, B-243b80b1, B-9f5ce946, B-09631020
resolve_here() {
  case "$1" in
    /*|[A-Za-z]:[\\/]*) RESOLVED="$1" ;;
    */*|*\\*) RESOLVED="$PWD/$1" ;;
    *)
      RESOLVED="$(type -P -- "$1")" || RESOLVED=""
      [ -n "$RESOLVED" ] || RESOLVED="$1"
      case "$RESOLVED" in /*|[A-Za-z]:[\\/]*) ;; *) RESOLVED="$PWD/$RESOLVED" ;; esac
      ;;
  esac
}
resolve_here node
NODE_BIN="$RESOLVED"
case "$RESOLVED" in
  */*) NODE_DIR="${RESOLVED%/*}" ;;
  *\\*) NODE_DIR="${RESOLVED%\\*}" ;;
  *) NODE_DIR="." ;;
esac
case "${BASH_SOURCE[0]}" in
  */*) RUNG_SCRIPT_DIR="${BASH_SOURCE[0]%/*}" ;;
  *\\*) RUNG_SCRIPT_DIR="${BASH_SOURCE[0]%\\*}" ;;
  *) RUNG_SCRIPT_DIR="." ;;
esac
case "$RUNG_SCRIPT_DIR" in
  /*|[A-Za-z]:[\\/]*) ;;
  *) RUNG_SCRIPT_DIR="$PWD/$RUNG_SCRIPT_DIR" ;;
esac
NODE_ACP_RUNG="${RUNG_SCRIPT_DIR%/}/acp-rung.mjs"
if [ -n "${MSYS2_ARG_CONV_EXCL:-}" ] && NODE_RUNG_DIR="$(cd "$RUNG_SCRIPT_DIR" 2>/dev/null && pwd -W 2>/dev/null)" && [ -n "$NODE_RUNG_DIR" ]; then
  NODE_ACP_RUNG="${NODE_RUNG_DIR%/}/acp-rung.mjs"
fi

# Convert a POSIX path to a Windows-native path for native Node when running under MSYS.
# governs: B-09631020
node_fs_path() {
  local raw="$1" outvar="$2" cand dir base parent
  if [ -n "${MSYS2_ARG_CONV_EXCL:-}" ]; then
    case "$raw" in
      /*)
        if [ -d "$raw" ] && cand="$(cd "$raw" 2>/dev/null && pwd -W 2>/dev/null)" && [ -n "$cand" ]; then
          printf -v "$outvar" '%s' "$cand"
          return 0
        fi
        case "$raw" in
          */*)
            dir="${raw%/*}"; [ -n "$dir" ] || dir="/"
            base="${raw##*/}"
            if [ -d "$dir" ] && parent="$(cd "$dir" 2>/dev/null && pwd -W 2>/dev/null)" && [ -n "$parent" ]; then
              printf -v "$outvar" '%s/%s' "${parent%/}" "$base"
              return 0
            fi
            ;;
        esac
        if command -v cygpath >/dev/null 2>&1 && cand="$(cygpath -m "$raw" 2>/dev/null)" && [ -n "$cand" ]; then
          printf -v "$outvar" '%s' "$cand"
          return 0
        fi
        ;;
    esac
  fi
  printf -v "$outvar" '%s' "$raw"
}

# Create a private 0700 scratch directory via Node fs.mkdtempSync when node is
# executable, or an atomic umask-077 mkdir loop under stripped PATHs without
# external mktemp.
# governs: B-6f8ed47f, B-09631020, B-2ec16d12
make_private_scratch_dir() {
  local base="$1" prefix="$2" node_base created
  if [ -n "${NODE_BIN:-}" ] && [ -x "$NODE_BIN" ]; then
    node_fs_path "$base" node_base
    created="$("$NODE_BIN" -e '
      const fs = require("fs"), path = require("path");
      fs.mkdirSync(process.argv[1], { recursive: true });
      const dir = fs.mkdtempSync(path.join(process.argv[1], process.argv[2]));
      try { fs.chmodSync(dir, 0o700); } catch {}
      process.stdout.write(path.basename(dir));
    ' "$node_base" "$prefix")" || return 1
    [ -n "$created" ] || return 1
    printf '%s/%s' "${base%/}" "$created"
    return 0
  fi
  (umask 077 && mkdir -p -- "$base") 2>/dev/null || return 1
  local attempt=0 cand=""
  while [ "$attempt" -lt 32 ]; do
    cand="${base%/}/${prefix}$$-${RANDOM:-0}-${attempt}"
    if (umask 077 && mkdir -- "$cand") 2>/dev/null; then
      chmod 700 -- "$cand" 2>/dev/null || true
      printf '%s' "$cand"
      return 0
    fi
    attempt=$((attempt + 1))
  done
  return 1
}

# PATH has no escape for a colon, so a node directory whose absolute name
# holds one would split into entries that name no directory. For that node,
# run_rung makes a private directory whose absolute name holds no colon --
# under TMPDIR when its absolute name holds none, otherwise /tmp -- with a
# `node` link to the resolved node in it, and the rung puts that directory
# first on PATH instead (RUNG_NODE_DIR); reap_rung removes it. node itself
# makes and removes it, as nothing else on the caller's PATH is assumed. A
# directory that cannot be made leaves NODE_DIR in its place, as before.
# governs: B-9f5ce946
RUNG_NODE_DIR=""
link_node() {
  local base node_base win_dir
  RUNG_NODE_DIR=""
  case "$NODE_DIR" in *:*) ;; *) return 0 ;; esac
  base="${TMPDIR:-/tmp}"
  case "$base" in /*|[A-Za-z]:[\\/]*) ;; *) base="$PWD/$base" ;; esac
  case "$base" in
    [A-Za-z]:[\\/]*) case "${base#?:}" in *:*) base=/tmp ;; esac ;;
    *:*) base=/tmp ;;
  esac
  if node_base="$(cd "$base" 2>/dev/null && pwd -W 2>/dev/null)" && [ -n "$node_base" ]; then
    :
  elif command -v cygpath >/dev/null 2>&1; then
    node_base="$(cygpath -m "$base" 2>/dev/null || printf '%s' "$base")"
  else
    node_base="$base"
  fi
  win_dir="$("$NODE_BIN" -e 'const fs = require("fs"), path = require("path");
const dir = fs.mkdtempSync(path.join(process.argv[1], "gdd-rung-node-"));
const dest = path.join(dir, "node");
try { fs.symlinkSync(process.argv[2], dest); }
catch {
  fs.writeFileSync(dest, "#!/bin/sh\nexec " + JSON.stringify(process.argv[2]) + " \"$@\"\n", { mode: 0o755 });
}
process.stdout.write(dir);' "$node_base" "$NODE_BIN" 2>/dev/null)" || win_dir=""
  if [ -n "$win_dir" ]; then
    case "$win_dir" in
      /*) RUNG_NODE_DIR="$win_dir" ;;
      [A-Za-z]:[\\/]*)
        if command -v cygpath >/dev/null 2>&1; then
          RUNG_NODE_DIR="$(cygpath -u "$win_dir" 2>/dev/null || printf '%s' "$win_dir")"
        else
          local rest="${win_dir#?:}"
          RUNG_NODE_DIR="/${win_dir%%:*}${rest//\\//}"
        fi
        ;;
      *) RUNG_NODE_DIR="" ;;
    esac
  fi
  case "$RUNG_NODE_DIR" in /*) ;; *) RUNG_NODE_DIR="" ;; esac
}
# governs: B-9f5ce946
unlink_node() {
  [ -n "$RUNG_NODE_DIR" ] || return 0
  local target="$RUNG_NODE_DIR"
  case "$target" in
    /*|[A-Za-z]:[\\/]*)
      if CAND="$(cd "$target" 2>/dev/null && pwd -W 2>/dev/null)" && [ -n "$CAND" ]; then
        target="$CAND"
      fi
      ;;
  esac
  "$NODE_BIN" -e 'require("fs").rmSync(process.argv[1], { recursive: true, force: true });' "$target" 2>/dev/null
  RUNG_NODE_DIR=""
}

# The PATH a rung that changes into the workspace runs with, read from the
# caller's directory (see above): the colon-free node link directory when
# link_node made one, otherwise NODE_DIR, then the caller's PATH with every
# relative, `.` or empty entry made absolute from $PWD, in order. Only
# parameter expansion is used, so an empty entry at either end or between
# two colons is kept as the entry it is. An unset PATH adds nothing. When
# $PWD's absolute name holds a colon, a relative entry is left as given.
# governs: B-243b80b1, B-9f5ce946
rung_path() {
  RUNG_PATH="${RUNG_NODE_DIR:-$NODE_DIR}"
  [ -n "${PATH+set}" ] || return 0
  local rest="$PATH" entry
  while :; do
    entry="${rest%%:*}"
    case "$PWD" in
      *:*) ;;
      *)
        case "$entry" in
          /*|[A-Za-z]:[\\/]*) ;;
          "" | .) entry="$PWD" ;;
          *) entry="$PWD/$entry" ;;
        esac
        ;;
    esac
    RUNG_PATH="$RUNG_PATH:$entry"
    case "$rest" in *:*) rest="${rest#*:}" ;; *) break ;; esac
  done
}

# Copy a file to stdout byte for byte with bash builtins only (no cat on the
# PATH a rung is given is assumed). `read -d ''` reads up to each NUL, which
# is written back, so output holding a NUL is copied whole.
# governs: B-6f8ed47f
replay() {
  local chunk=""
  while IFS= read -r -d '' chunk; do printf '%s\0' "$chunk"; done < "$1"
  printf '%s' "$chunk"
}

# The rung's process group, and the watchdog when one is running. Job control
# puts the rung in its own group, so a TERM to the caller does not reach a
# grandchild that ignores TERM. The caller's EXIT trap reaps that group --
# including when the caller itself is interrupted -- or the grandchild
# outlives the run.
RUNG_PID=""
WATCHDOG_PID=""
RUNG_ACP_PROMPT_DIR=""
RUNG_ACP_PROMPT_SCRATCH=""
RUNG_BRIEF_SCRATCH_DIR=""
# governs: B-6f8ed47f, B-26ab1999, B-9f5ce946, B-2ec16d12
reap_rung() {
  if [ -n "$RUNG_PID" ]; then
    kill -TERM -- "-$RUNG_PID" 2>/dev/null
    kill -KILL -- "-$RUNG_PID" 2>/dev/null
    RUNG_PID=""
  fi
  if [ -n "$WATCHDOG_PID" ]; then
    kill -TERM -- "$WATCHDOG_PID" 2>/dev/null
    kill -KILL -- "$WATCHDOG_PID" 2>/dev/null
    WATCHDOG_PID=""
  fi
  if [ -n "${RUNG_ACP_PROMPT_DIR:-}" ]; then
    rm -rf "$RUNG_ACP_PROMPT_DIR" 2>/dev/null || true
    RUNG_ACP_PROMPT_DIR=""
    RUNG_ACP_PROMPT_SCRATCH=""
  elif [ -n "${RUNG_ACP_PROMPT_SCRATCH:-}" ]; then
    rm -f "$RUNG_ACP_PROMPT_SCRATCH" 2>/dev/null || true
    RUNG_ACP_PROMPT_SCRATCH=""
  fi
  if [ -n "${RUNG_BRIEF_SCRATCH_DIR:-}" ]; then
    rm -rf "$RUNG_BRIEF_SCRATCH_DIR" 2>/dev/null || true
    RUNG_BRIEF_SCRATCH_DIR=""
  fi
  unlink_node
}

# Run the command line given, or under RUNG_DRY_RUN=1 print it, one
# shell-quoted word after another, and run nothing.
# governs: B-6f8ed47f, B-aa788c33, B-26ab1999, B-09631020
launch() {
  if [ "${RUNG_DRY_RUN:-}" = 1 ]; then
    local word line=""
    for word in "$@"; do printf -v word '%q' "$word"; line="${line:+$line }$word"; done
    if [ -n "${RUNG_STDIN_FILE:-}" ]; then
      local stdin_word
      printf -v stdin_word '%q' "$RUNG_STDIN_FILE"
      line="$line < $stdin_word"
    fi
    printf '%s\n' "$line"
    return 0
  fi
  local cmd="$1"; shift
  if [ -n "${MSYS2_ARG_CONV_EXCL:-}" ]; then
    local resolved_cmd="$cmd"
    case "$resolved_cmd" in
      /*|[A-Za-z]:[\\/]*) ;;
      */*|*\\*) resolved_cmd="$PWD/$resolved_cmd" ;;
      *) resolved_cmd="$(type -P -- "$resolved_cmd" 2>/dev/null || printf '%s' "$resolved_cmd")" ;;
    esac
    case "$resolved_cmd" in
      /*)
        local first_line="" cmd_dir cmd_base win_dir
        if [ -f "$resolved_cmd" ] && IFS= read -r first_line < "$resolved_cmd" 2>/dev/null; then
          case "$first_line" in
            "#!"*)
              cmd_dir="${resolved_cmd%/*}"; [ -n "$cmd_dir" ] || cmd_dir="/"
              cmd_base="${resolved_cmd##*/}"
              if win_dir="$(cd "$cmd_dir" 2>/dev/null && pwd -W 2>/dev/null)" && [ -n "$win_dir" ]; then
                cmd="${win_dir%/}/${cmd_base}"
              fi
              ;;
          esac
        fi
        ;;
    esac
  fi
  if [ -n "${RUNG_STDIN_FILE:-}" ]; then
    "$cmd" "$@" < "$RUNG_STDIN_FILE"
  else
    "$cmd" "$@"
  fi
}

# Copilot's invocation, hosted or served, into COPILOT_ARGV; invoke_rung's
# read_only is read through bash's dynamic scope. $command is what `models
# resolve` found: `copilot`, the absolute download path, or `gh copilot`
# (run as `gh copilot -- <args>`). Headless. Read-only: write/edit denied,
# only read-only shell tools allowed, the workspace both the cwd and an
# allowed dir. Copilot matches shell(prefix:*) on the command's stem and has
# no sandbox, so a prefix is allowed only when no option under it writes or
# runs a command: cat, ls, nl, head, tail and grep have none, and the
# controller's read commands take no node option because the script path
# precedes them. Excluded on purpose: bare node and sed (-e writeFileSync,
# -i; `sed -n` still takes -i), `node --test` (--import runs any module), git
# diff and git log (--output=), rg (--pre runs a command); a copilot
# certifier reads the suite result from the brief's Gates at HEAD. Shell
# redirections are writes Copilot denies on its own. Copilot's effort scale
# (none|minimal|low|medium|high|xhigh|max) is a superset of the ladder's, so
# the value passes through; a served rung naming no reasoning passes none.
# The CLI is resolved from the caller's directory, where models resolve
# found it, before the cd (see resolve_here), and PATH is set to the rung's.
# governs: B-6f8ed47f, B-9eb0f797
copilot_argv() {
  local command="$1" model="$2" effort="$3"
  if [ "$command" = "gh copilot" ]; then resolve_here gh; COPILOT_ARGV=("$RESOLVED" copilot --); else resolve_here "$command"; COPILOT_ARGV=("$RESOLVED"); fi
  rung_path; PATH="$RUNG_PATH"
  COPILOT_ARGV+=(-p "$PROMPT" -s --model "$model")
  if [ -n "$effort" ]; then COPILOT_ARGV+=(--reasoning-effort "$effort"); fi
  COPILOT_ARGV+=(--no-ask-user --no-auto-update --no-custom-instructions)
  if [ -n "$read_only" ]; then
    COPILOT_ARGV+=(--deny-tool write --deny-tool edit \
      --allow-tool 'shell(cat:*)' \
      --allow-tool 'shell(node .gdd-controller/gdd.mjs status:*)' --allow-tool 'shell(node .gdd-controller/gdd.mjs next:*)' \
      --allow-tool 'shell(node .gdd-controller/gdd.mjs audit:*)' --allow-tool 'shell(node .gdd-controller/gdd.mjs behaviors:*)' \
      --allow-tool 'shell(node .gdd-controller/gdd.mjs models show:*)' --allow-tool 'shell(node .gdd-controller/gdd.mjs models resolve:*)' \
      --allow-tool 'shell(grep:*)' --allow-tool 'shell(ls:*)' \
      --allow-tool 'shell(nl:*)' --allow-tool 'shell(head:*)' --allow-tool 'shell(tail:*)')
    if [ "${RUNG_CONTROLLER:-}" = 1 ]; then
      COPILOT_ARGV+=(--allow-tool 'shell(./gdd:*)' --allow-tool 'shell(node .gdd-controller/gdd.mjs:*)')
    fi
  else
    COPILOT_ARGV+=(--allow-all-tools)
  fi
}

# Extract the parent directory of a file path supporting POSIX `/`, Windows `\`,
# and mixed separators without stripping drive (`C:\` / `C:/`) or POSIX (`/`) roots.
# governs: B-6f8ed47f
brief_parent_dir() {
  local path="$1"
  [ -n "$path" ] || return 1
  local tail_slash="${path##*/}"
  local tail_back="${path##*\\}"
  local dir="" sep=""
  if [ "$tail_slash" = "$path" ] && [ "$tail_back" = "$path" ]; then
    return 1
  fi
  if [ "${#tail_slash}" -le "${#tail_back}" ]; then
    dir="${path%/*}"
    sep="/"
  else
    dir="${path%\\*}"
    sep="\\"
  fi
  while :; do
    case "$dir" in
      ""|[A-Za-z]:) break ;;
      */) [ "$dir" != "/" ] && dir="${dir%/}" || break ;;
      *\\) dir="${dir%\\}" ;;
      *) break ;;
    esac
  done
  case "$dir" in
    "") dir="/" ;;
    [A-Za-z]:) dir="${dir}${sep}" ;;
  esac
  printf '%s' "$dir"
}

# Shared ACP v1 stdio launch path used by gemini, grok, and protocol: "acp"
# described providers.
# governs: B-6f8ed47f, B-9eb0f797, B-26ab1999, B-351761cb, B-bdadafc5, B-c6d58b95, B-243b80b1, B-9f5ce946, B-dbffe079
launch_acp_rung() {
  local provider="$1" model="$2" effort="$3" command="$4" prompt_mode="$5" active_prompt="$6" active_brief="$7" scratch_brief="$8" desc_json="${9:-}"
  resolve_here "$command"
  rung_path; PATH="$RUNG_PATH"
  local brief_dir="" acp_role acp_prompt_file="" acp_meta_file="" scratch_acp_prompt="" rc=0
  if brief_dir="$(brief_parent_dir "${BRIEF:-}")"; then
    if [ -z "$brief_dir" ] || [ "$brief_dir" = "$WS" ] || [ "$brief_dir" = "${WS%/}" ] || [ "$brief_dir" = "${WS%\\}" ]; then
      brief_dir=""
    fi
  else
    brief_dir=""
  fi
  if [ "${RUNG_CONTROLLER:-}" = 1 ]; then
    acp_role="${RUNG_ROLE:-advisor}"
  else
    acp_role="certifier"
  fi
  acp_meta_file="${RUNG_ACP_META_FILE:-}"
  if [ -z "$acp_meta_file" ] && [ -n "${RUNG_STDOUT:-}" ]; then
    acp_meta_file="${RUNG_STDOUT}.acp.json"
  fi
  if [ "${RUNG_DRY_RUN:-}" = 1 ]; then
    local node_ws="$WS" node_brief_dir="$brief_dir" node_command="$RESOLVED"
    node_fs_path "$WS" node_ws
    if [ -n "$brief_dir" ]; then node_fs_path "$brief_dir" node_brief_dir; fi
    case "$RESOLVED" in */*|*\\*) node_fs_path "$RESOLVED" node_command ;; esac
    GDD_ACP_PROVIDER="$provider" \
    GDD_ACP_COMMAND="$node_command" \
    GDD_ACP_MODEL="$model" \
    GDD_ACP_REASONING="$effort" \
    GDD_ACP_ROLE="$acp_role" \
    GDD_ACP_SANDBOX="$RUNG_SANDBOX" \
    GDD_ACP_CONTROLLER="${RUNG_CONTROLLER:-}" \
    GDD_ACP_WORKSPACE="$node_ws" \
    GDD_ACP_BRIEF_DIR="$node_brief_dir" \
    GDD_ACP_PROMPT_FILE="" \
    GDD_ACP_META_FILE="$acp_meta_file" \
    GDD_ACP_DESC_JSON="$desc_json" \
      "$NODE_BIN" "$NODE_ACP_RUNG" --dry-run || rc=$?
    return "$rc"
  fi
  if [ "$prompt_mode" = "brief-file" ]; then
    acp_prompt_file="$active_brief"
  else
    local prompt_tmp="${SCRATCH:-${TMPDIR:-/tmp}}" node_prompt_tmp node_preset=""
    case "$prompt_tmp" in /*|[A-Za-z]:[\\/]*) ;; *) prompt_tmp="$PWD/$prompt_tmp" ;; esac
    node_fs_path "$prompt_tmp" node_prompt_tmp
    if [ -n "${RUNG_ACP_PROMPT_SCRATCH:-}" ]; then node_fs_path "$RUNG_ACP_PROMPT_SCRATCH" node_preset; fi
    scratch_acp_prompt="$(printf '%s' "$active_prompt" | "$NODE_BIN" -e '
      const fs = require("fs"), path = require("path"), crypto = require("crypto");
      const preset = process.argv[2] || "";
      const file = preset || path.join(process.argv[1], `gdd-acp-prompt-${process.pid}-${crypto.randomBytes(6).toString("hex")}.txt`);
      fs.writeFileSync(file, fs.readFileSync(0), { mode: 0o600, flag: "wx" });
      process.stdout.write(file);
    ' "$node_prompt_tmp" "$node_preset")" || { [ -n "$scratch_brief" ] && rm -f "$scratch_brief"; return 125; }
    acp_prompt_file="$scratch_acp_prompt"
    trap '[ -n "${scratch_acp_prompt:-}" ] && rm -f "$scratch_acp_prompt" 2>/dev/null || true' EXIT
  fi
  local node_ws="$WS" node_brief_dir="$brief_dir" node_prompt_file="$acp_prompt_file" node_meta_file="$acp_meta_file" node_command="$RESOLVED"
  node_fs_path "$WS" node_ws
  if [ -n "$brief_dir" ]; then node_fs_path "$brief_dir" node_brief_dir; fi
  node_fs_path "$acp_prompt_file" node_prompt_file
  if [ -n "$acp_meta_file" ]; then node_fs_path "$acp_meta_file" node_meta_file; fi
  case "$RESOLVED" in */*|*\\*) node_fs_path "$RESOLVED" node_command ;; esac
  cd "$WS" && \
  GDD_ACP_PROVIDER="$provider" \
  GDD_ACP_COMMAND="$node_command" \
  GDD_ACP_MODEL="$model" \
  GDD_ACP_REASONING="$effort" \
  GDD_ACP_ROLE="$acp_role" \
  GDD_ACP_SANDBOX="$RUNG_SANDBOX" \
  GDD_ACP_CONTROLLER="${RUNG_CONTROLLER:-}" \
  GDD_ACP_WORKSPACE="$node_ws" \
  GDD_ACP_BRIEF_DIR="$node_brief_dir" \
  GDD_ACP_PROMPT_FILE="$node_prompt_file" \
  GDD_ACP_META_FILE="$node_meta_file" \
  GDD_ACP_DESC_JSON="$desc_json" \
    "$NODE_BIN" "$NODE_ACP_RUNG" || rc=$?
  if [ -n "$scratch_acp_prompt" ]; then rm -f "$scratch_acp_prompt"; fi
  return "$rc"
}

# One provider's invocation in the role's sandbox, in the calling shell:
# run_rung puts it in a subshell of its own process group. Arguments:
# provider, model, reasoning, command (what `models resolve` found), and the
# rung's index into the R_* arrays.
# governs: B-6f8ed47f, B-9eb0f797, B-26ab1999, B-9f5ce946, B-f5280d54, B-c6d58b95
invoke_rung() {
  local provider="$1" model="$2" effort="$3" command="$4" index="$5"
  local codex_sandbox claude_mode read_only=""
  local -a claude_tools=()
  local -a codex_permissions=()
  case "$RUNG_SANDBOX" in
    read-only) read_only=1; codex_sandbox=read-only; claude_mode=plan ;;
    workspace-write) codex_sandbox=workspace-write; claude_mode=acceptEdits ;;
    *) printf 'rung.sh: unknown sandbox %s\n' "$RUNG_SANDBOX" >&2; return 125 ;;
  esac
  case "${RUNG_CONTROLLER:-}" in
    "") ;;
    1)
      codex_sandbox=workspace-write
      if [ -n "$read_only" ]; then
        claude_mode=default
        claude_tools=(--allowedTools 'Read,Grep,Glob,Bash(./gdd:*),Bash(node .gdd-controller/gdd.mjs:*)' --disallowedTools 'Edit,Write,NotebookEdit' --)
      else
        claude_tools=(--allowedTools 'Bash(./gdd:*),Bash(node:*),Bash(git status:*),Bash(git diff:*)' --)
      fi
      ;;
    *) printf 'rung.sh: unknown RUNG_CONTROLLER %s\n' "$RUNG_CONTROLLER" >&2; return 125 ;;
  esac
  local prompt_mode="${RUNG_PROMPT_MODE:-inline}"
  local active_prompt="${PROMPT:-}" active_brief="${BRIEF:-}" scratch_brief=""
  case "$prompt_mode" in
    inline) ;;
    brief-file)
      if [ -z "$active_brief" ]; then
        printf 'rung.sh: RUNG_PROMPT_MODE=brief-file requires BRIEF\n' >&2; return 125
      fi
      if [ "${RUNG_DRY_RUN:-}" != 1 ] && [ ! -f "$active_brief" ]; then
        printf 'rung.sh: BRIEF file not found: %s\n' "$active_brief" >&2; return 125
      fi
      ;;
    *)
      printf 'rung.sh: unknown RUNG_PROMPT_MODE %s (expected inline or brief-file)\n' "$prompt_mode" >&2; return 125
      ;;
  esac
  # A described provider (`gdd models provider add`): either a CLI description
  # (RUNG_ARGV built by the controller) or an ACP description (GDD_ACP_DESC_JSON).
  # As the certifier (certify.sh, no RUNG_CONTROLLER) it keeps HOME and its
  # temporary files go to the private scratch certify.sh made; no Codex profile
  # applies.
  if [ "${RUNG_DESCRIBED:-}" = 1 ]; then
    if [ -n "${RUNG_REVIEW_PERMISSIONS:-}" ]; then
      printf 'rung.sh: certifier_permissions_unsupported: a described provider takes no review profile\n' >&2; return 125
    fi
    if [ -z "${RUNG_CONTROLLER:-}" ] && [ -n "${REVIEW_SCRATCH:-}" ]; then
      export TMPDIR="$REVIEW_SCRATCH" TMP="$REVIEW_SCRATCH" TEMP="$REVIEW_SCRATCH" TMPPREFIX="$REVIEW_SCRATCH/zsh"
    fi
    if [ -n "${GDD_ACP_DESC_JSON:-}" ]; then
      local acp_rc=0
      launch_acp_rung "$provider" "$model" "$effort" "$command" "$prompt_mode" "$active_prompt" "$active_brief" "$scratch_brief" "$GDD_ACP_DESC_JSON" || acp_rc=$?
      return "$acp_rc"
    fi
    resolve_here "$command"
    rung_path; PATH="$RUNG_PATH"
    cd "$WS" && launch "$RESOLVED" ${RUNG_ARGV[@]+"${RUNG_ARGV[@]}"}
    return
  fi
  if [ -n "${RUNG_REVIEW_PERMISSIONS:-}" ]; then
    if [ "$RUNG_SANDBOX" != read-only ] || [ -n "${RUNG_CONTROLLER:-}" ]; then
      printf 'rung.sh: certifier_permissions_unsupported: review profile is certification-only\n' >&2; return 125
    fi
    codex_permissions=(--strict-config --ignore-user-config --ignore-rules -c approval_policy=never -c default_permissions=gddreview -c features.network_proxy=true -c "$RUNG_REVIEW_PERMISSIONS")
    export TMPDIR="$REVIEW_SCRATCH"
    export TMP="$REVIEW_SCRATCH" TEMP="$REVIEW_SCRATCH"
    # zsh honors TMPPREFIX for temporary inputs; Bash 3.2 instead needs
    # pipe-backed inputs in certify.sh. Never grant shared /tmp writes.
    export TMPPREFIX="$REVIEW_SCRATCH/zsh"
    active_prompt="$active_prompt The reviewed repository is read-only. Create disposable test fixtures under TMPDIR, which is writable for this invocation, and bind test listeners to loopback. Approval escalation is disabled."
  else
    codex_permissions=(-s "$codex_sandbox")
  fi
  if [ "$prompt_mode" = "inline" ] && [ "$provider" != "gemini" ] && [ "$provider" != "grok" ] && [ -z "${GDD_ACP_DESC_JSON:-}" ]; then
    local prompt_bytes saved_lc_set="" saved_lc=""
    if [ "${LC_ALL+set}" = set ]; then saved_lc_set=1; saved_lc="$LC_ALL"; fi
    LC_ALL=C; prompt_bytes="${#active_prompt}"
    if [ -n "$saved_lc_set" ]; then LC_ALL="$saved_lc"; else unset LC_ALL; fi
    if [ "$prompt_bytes" -gt 16384 ]; then
      if [ -n "$active_brief" ] && [ ! -e "$active_brief" ]; then
        if [ "${RUNG_DRY_RUN:-}" != 1 ]; then
          printf '%s' "$active_prompt" > "$active_brief" || return 125
        fi
      else
        if [ "${RUNG_DRY_RUN:-}" = 1 ]; then
          active_brief="${TMPDIR:-/tmp}/gdd-rung-brief-$$.md"
        else
          local brief_scratch_base="${RUNG_BRIEF_SCRATCH_DIR:-}" own_brief_scratch_dir="" node_scratch_brief=""
          if [ -z "$brief_scratch_base" ]; then
            local brief_tmp_parent="${SCRATCH:-${TMPDIR:-/tmp}}"
            case "$brief_tmp_parent" in /*|[A-Za-z]:[\\/]*) ;; *) brief_tmp_parent="$PWD/$brief_tmp_parent" ;; esac
            brief_scratch_base="$(make_private_scratch_dir "$brief_tmp_parent" "gdd-rung-brief-")" || return 125
            own_brief_scratch_dir="$brief_scratch_base"
          fi
          scratch_brief="${brief_scratch_base%/}/brief.md"
          active_brief="$scratch_brief"
          if [ -n "${NODE_BIN:-}" ] && [ -x "$NODE_BIN" ]; then
            node_fs_path "$scratch_brief" node_scratch_brief
            printf '%s' "$active_prompt" | "$NODE_BIN" -e 'const fs = require("fs"); fs.writeFileSync(process.argv[1], fs.readFileSync(0), { mode: 0o600, flag: "wx" });' "$node_scratch_brief" || {
              [ -n "$own_brief_scratch_dir" ] && rm -rf "$own_brief_scratch_dir" || rm -f "$scratch_brief"
              return 125
            }
          else
            (umask 077 && set -C && printf '%s' "$active_prompt" > "$scratch_brief") || {
              [ -n "$own_brief_scratch_dir" ] && rm -rf "$own_brief_scratch_dir" || rm -f "$scratch_brief"
              return 125
            }
          fi
          if [ -n "$own_brief_scratch_dir" ]; then
            trap '[ -n "'"$own_brief_scratch_dir"'" ] && rm -rf "'"$own_brief_scratch_dir"'" 2>/dev/null || true' EXIT
          fi
        fi
      fi
      local compact_prompt="Read and execute the full instructions in ${active_brief}."
      case "$active_prompt" in
        *$'\nRun marker: '*)
          local marker_line="${active_prompt##*$'\nRun marker: '}"
          marker_line="${marker_line%%$'\n'*}"
          compact_prompt="${compact_prompt}"$'\n\n'"Run marker: ${marker_line}"$'\n'
          ;;
      esac
      active_prompt="$compact_prompt"
      prompt_mode="brief-file"
    fi
  fi
  local PROMPT="$active_prompt" BRIEF="$active_brief"
  local rc=0
  case "$provider" in
    codex)
      if [ "$prompt_mode" = "brief-file" ]; then
        RUNG_STDIN_FILE="$BRIEF" launch codex exec -m "$model" -c model_reasoning_effort="$effort" "${codex_permissions[@]}" --color never -C "$WS" --skip-git-repo-check - || rc=$?
      else
        launch codex exec -m "$model" -c model_reasoning_effort="$effort" "${codex_permissions[@]}" --color never -C "$WS" --skip-git-repo-check "$PROMPT" || rc=$?
      fi
      ;;
    claude)
      resolve_here claude
      rung_path; PATH="$RUNG_PATH"
      if [ "$prompt_mode" = "brief-file" ]; then
        cd "$WS" && RUNG_STDIN_FILE="$BRIEF" launch "$RESOLVED" --print --model "$model" --effort "$effort" --permission-mode "$claude_mode" ${claude_tools[@]+"${claude_tools[@]}"} || rc=$?
      else
        cd "$WS" && launch "$RESOLVED" --print --model "$model" --effort "$effort" --permission-mode "$claude_mode" ${claude_tools[@]+"${claude_tools[@]}"} "$PROMPT" || rc=$?
      fi
      ;;
    copilot)
      copilot_argv "$command" "$model" "$effort"
      cd "$WS" && launch "${COPILOT_ARGV[@]}" --add-dir "$WS" || rc=$?
      ;;
    grok|gemini)
      launch_acp_rung "$provider" "$model" "$effort" "$command" "$prompt_mode" "$active_prompt" "$active_brief" "$scratch_brief" "" || rc=$?
      ;;
    local|served)
      # The harness the rung names (`models resolve` prints it, defaulted
      # from the format for a local rung), found where models resolve found
      # it and resolved from the caller's directory before the cd (see
      # resolve_here). The endpoint and model are given per invocation; the
      # user's own CLI configuration is neither read nor written. The format
      # is what the endpoint speaks, never which harness runs.
      case "${R_HARNESS[index]}" in
        copilot)
          # Copilot takes BYOK from a providers.json file and never expands
          # an environment variable inside it, so the controller writes one
          # for this launch only: in the rung's scratch home, never the
          # repository, mode 0600, one provider `gdd` and one model entry,
          # the key's value read from api_key_env here and nowhere else. A
          # named key that is unset stops the rung rather than send none.
          # The scratch home, file included, is removed after the rung.
          if [ "${RUNG_DRY_RUN:-}" != 1 ]; then
            mkdir -p "$RUNG_CONFIG" || { [ -n "$scratch_brief" ] && rm -f "$scratch_brief"; return 125; }
            local node_cfg="$RUNG_CONFIG"
            if CAND="$(cd "$RUNG_CONFIG" 2>/dev/null && pwd -W 2>/dev/null)" && [ -n "$CAND" ]; then node_cfg="$CAND"; fi
            "$NODE_BIN" -e 'const [path, type, baseUrl, id, keyEnv] = process.argv.slice(1);
const provider = { name: "gdd", type, baseUrl };
if (keyEnv) {
  if (process.env[keyEnv] === undefined) { process.stderr.write(`rung.sh: api_key_unset: ${keyEnv} is not set\n`); process.exit(125); }
  provider.apiKey = process.env[keyEnv];
}
require("fs").writeFileSync(path, JSON.stringify({ providers: [provider], models: [{ id, provider: "gdd" }] }), { mode: 0o600, flag: "wx" });' \
              "$node_cfg/providers.json" "${R_FORMAT[index]}" "${R_BASE_URL[index]}" "$model" "${R_KEY_ENV[index]}" || { [ -n "$scratch_brief" ] && rm -f "$scratch_brief"; return 125; }
            export COPILOT_PROVIDERS_CONFIG="$node_cfg/providers.json"
          else
            export COPILOT_PROVIDERS_CONFIG="$RUNG_CONFIG/providers.json"
          fi
          copilot_argv "$command" "gdd/$model" "$effort"
          cd "$WS" && launch "${COPILOT_ARGV[@]}" --add-dir "$WS" || rc=$?
          if [ -n "$scratch_brief" ]; then rm -f "$scratch_brief"; fi
          return "$rc"
          ;;
        codex|claude) resolve_here "$command"; rung_path; PATH="$RUNG_PATH" ;;
        *)
          printf 'rung.sh: unknown served harness %s\n' "${R_HARNESS[index]}" >&2
          if [ -n "$scratch_brief" ] ; then rm -f "$scratch_brief"; fi
          return 125
          ;;
      esac
      case "${R_HARNESS[index]}" in
        codex)
          # A fresh Codex home: the user's own config, auth and session
          # logs under ~/.codex are neither read nor written.
          # A home that cannot be made stops the rung rather than fall back.
          if [ "${RUNG_DRY_RUN:-}" != 1 ]; then mkdir -p "$RUNG_CONFIG" || { [ -n "$scratch_brief" ] && rm -f "$scratch_brief"; return 125; }; fi
          export CODEX_HOME="$RUNG_CONFIG"
          set -- "$RESOLVED" exec
          if [ -z "${RUNG_REVIEW_PERMISSIONS:-}" ]; then set -- "$@" --ignore-user-config; fi
          set -- "$@" "${codex_permissions[@]}" -m "$model" \
            -c model_provider=gddlocal -c model_providers.gddlocal.name=gddlocal \
            -c "model_providers.gddlocal.base_url=${R_BASE_URL[index]}" -c model_providers.gddlocal.wire_api=responses
          if [ -n "${R_KEY_ENV[index]}" ]; then set -- "$@" -c "model_providers.gddlocal.env_key=${R_KEY_ENV[index]}"; fi
          if [ -n "$effort" ]; then set -- "$@" -c "model_reasoning_effort=$effort"; fi
          if [ "$prompt_mode" = "brief-file" ]; then
            RUNG_STDIN_FILE="$BRIEF" launch "$@" --color never -C "$WS" --skip-git-repo-check - || rc=$?
          else
            launch "$@" --color never -C "$WS" --skip-git-repo-check "$PROMPT" || rc=$?
          fi
          ;;
        claude)
          export ANTHROPIC_BASE_URL="${R_BASE_URL[index]}"
          if [ -n "${R_KEY_ENV[index]}" ]; then export ANTHROPIC_API_KEY="${!R_KEY_ENV[index]:-}"; else export ANTHROPIC_API_KEY=gdd-local; fi
          if [ -n "${R_CONTEXT[index]}" ]; then export CLAUDE_CODE_MAX_CONTEXT_TOKENS="${R_CONTEXT[index]}"; else unset CLAUDE_CODE_MAX_CONTEXT_TOKENS; fi
          export CLAUDE_CONFIG_DIR="$RUNG_CONFIG"
          unset ANTHROPIC_AUTH_TOKEN
          if [ "$prompt_mode" = "brief-file" ]; then
            cd "$WS" && RUNG_STDIN_FILE="$BRIEF" launch "$RESOLVED" --print --model "$model" --permission-mode "$claude_mode" ${claude_tools[@]+"${claude_tools[@]}"} || rc=$?
          else
            cd "$WS" && launch "$RESOLVED" --print --model "$model" --permission-mode "$claude_mode" ${claude_tools[@]+"${claude_tools[@]}"} "$PROMPT" || rc=$?
          fi
          ;;
      esac
      ;;
    *)
      printf 'rung.sh: unknown provider %s\n' "$provider" >&2
      rc=125
      ;;
  esac
  if [ -n "$scratch_brief" ]; then rm -f "$scratch_brief"; fi
  return "$rc"
}

# A rung must never change which repository the workspace belongs to. A
# grok rung once rewrote a linked worktree's .git file to name a private
# repository under ~/.grok, and every commit after it went there instead of
# the project's. run_rung reads $WS/.git before the rung and again once its
# process group is gone; a change is put back when the workspace's .git was a
# file, reported on the rung's stderr as repository_repointed, and the rung
# exits RUNG_REPOINTED so the caller treats it as a failed rung. Builtins only.
# governs: B-3ff5bb89
RUNG_REPOINTED=122
read_git_pointer() {
  local path="$WS/.git"
  GIT_TEXT=""
  if [ -L "$path" ]; then GIT_KIND=link
  elif [ -d "$path" ]; then GIT_KIND=dir
  elif [ -f "$path" ]; then GIT_KIND=file; IFS= read -r -d '' GIT_TEXT < "$path"
  elif [ -e "$path" ]; then GIT_KIND=other
  else GIT_KIND=none
  fi
  return 0
}
# governs: B-3ff5bb89
snapshot_git_pointer() {
  read_git_pointer
  RUNG_GIT_KIND="$GIT_KIND"; RUNG_GIT_TEXT="$GIT_TEXT"
}
# governs: B-3ff5bb89
check_git_pointer() {
  local was now outcome=restored
  read_git_pointer
  [ "$GIT_KIND" = "$RUNG_GIT_KIND" ] && [ "$GIT_TEXT" = "$RUNG_GIT_TEXT" ] && return 0
  was="$RUNG_GIT_KIND"; [ "$was" = file ] && was="${RUNG_GIT_TEXT%$'\n'}"
  now="$GIT_KIND"; [ "$now" = file ] && now="${GIT_TEXT%$'\n'}"
  if [ "$RUNG_GIT_KIND" = file ] && [ "$GIT_KIND" = file ] && printf '%s' "$RUNG_GIT_TEXT" > "$WS/.git"; then :; else outcome="not restored"; fi
  printf 'rung.sh: repository_repointed: the rung changed %s/.git from "%s" to "%s"; %s. Commits it made after the change are in that repository, not this one.\n' "$WS" "$was" "$now" "$outcome" >> "$RUNG_STDERR"
  return 1
}

# Run one provider invocation under a watchdog; the exit status is the
# CLI's, 124 when a configured watchdog killed it, or RUNG_REPOINTED when the
# rung changed the workspace's .git. The rung writes its
# stdout to RUNG_STDOUT and its stderr to RUNG_STDERR -- files, not pipes --
# and the caller reads both once the rung's whole process group is gone.
# A tee in a process substitution was forked by the rung's subshell, so it
# sat in the rung's process group: the group kill after the rung exited could
# kill it before it had copied the verdict, which then read as no answer and
# fell through to the next rung. A file needs no reader to survive the kill.
# Arguments are invoke_rung's.
# governs: B-6f8ed47f, B-26ab1999, B-9f5ce946, B-2ec16d12
run_rung() {
  local pid watchdog status
  : > "$RUNG_STDERR"
  : > "$RUNG_STDOUT"
  snapshot_git_pointer
  # Only the rungs that put node first on PATH need its colon-free link.
  case "$1" in claude|grok|copilot|gemini|local|served) link_node ;; *) if [ "${RUNG_DESCRIBED:-}" = 1 ]; then link_node; fi ;; esac
  if { [ "$1" = "gemini" ] || [ "$1" = "grok" ] || [ -n "${GDD_ACP_DESC_JSON:-}" ]; } && [ "${RUNG_DRY_RUN:-}" != 1 ] && [ "${RUNG_PROMPT_MODE:-}" != "brief-file" ]; then
    local acp_tmp="${SCRATCH:-${TMPDIR:-/tmp}}"
    case "$acp_tmp" in /*|[A-Za-z]:[\\/]*) ;; *) acp_tmp="$PWD/$acp_tmp" ;; esac
    RUNG_ACP_PROMPT_DIR="$(make_private_scratch_dir "$acp_tmp" "gdd-acp-prompt-")" || return 125
    RUNG_ACP_PROMPT_SCRATCH="$RUNG_ACP_PROMPT_DIR/prompt.txt"
  else
    RUNG_ACP_PROMPT_DIR=""
    RUNG_ACP_PROMPT_SCRATCH=""
  fi
  local brief_prompt_bytes=0 saved_lc_set="" saved_lc=""
  if [ "${LC_ALL+set}" = set ]; then saved_lc_set=1; saved_lc="$LC_ALL"; fi
  LC_ALL=C; brief_prompt_bytes="${#PROMPT}"
  if [ -n "$saved_lc_set" ]; then LC_ALL="$saved_lc"; else unset LC_ALL; fi
  if [ "$1" != "gemini" ] && [ "$1" != "grok" ] && [ -z "${GDD_ACP_DESC_JSON:-}" ] && [ "${RUNG_DRY_RUN:-}" != 1 ] && [ "${RUNG_PROMPT_MODE:-inline}" = "inline" ] && [ "$brief_prompt_bytes" -gt 16384 ] && { [ -z "${BRIEF:-}" ] || [ -e "${BRIEF:-}" ]; }; then
    local brief_tmp="${SCRATCH:-${TMPDIR:-/tmp}}"
    case "$brief_tmp" in /*|[A-Za-z]:[\\/]*) ;; *) brief_tmp="$PWD/$brief_tmp" ;; esac
    RUNG_BRIEF_SCRATCH_DIR="$(make_private_scratch_dir "$brief_tmp" "gdd-rung-brief-")" || { reap_rung; return 125; }
  else
    RUNG_BRIEF_SCRATCH_DIR=""
  fi
  # Job control puts each background job in its own process group, so the
  # watchdog can kill the provider and everything it forked -- a grandchild
  # that ignores TERM would otherwise keep our stdout/stderr pipes open and
  # block the caller's spawnSync long past the timeout.
  set -m
  # The provider runs in a subshell that is the leader of its own process
  # group (job control, above). Whatever it leaves behind -- a descendant it
  # forked and abandoned, which would otherwise keep the stdout/stderr pipes
  # open and block the caller's spawnSync long after the rung ended -- is
  # killed by the parent as a group once the leader has exited, below. Its
  # output is in files by then, so the kill cuts nothing it wrote.
  # The forked child can print bash's job-control warning 'child setpgid
  # (N to N): Operation not permitted' before its own redirections apply;
  # the group's stderr is /dev/null so that line never reaches the caller.
  { ( invoke_rung "$@" ) > "$RUNG_STDOUT" 2> "$RUNG_STDERR" & } 2> /dev/null
  pid=$!
  RUNG_PID=$pid
  set +m
  # With no RUNG_TIMEOUT there is no watchdog: wait for the rung.
  if [ -z "$RUNG_TIMEOUT" ]; then
    wait "$pid"
    status=$?
    reap_rung
    check_git_pointer || status=$RUNG_REPOINTED
    return "$status"
  fi
  # The watchdog polls once a second rather than sleeping the whole timeout:
  # `certify run` reads certify.sh through a pipe, and a long sleep holding
  # a copy of that pipe would keep the run open after the rung answered.
  # On expiry it signals the rung's whole process group (-$pid), TERM first
  # and KILL two seconds later for anything that trapped TERM.
  (
    exec >/dev/null 2>&1
    elapsed=0
    while kill -0 "$pid" 2>/dev/null; do
      if [ "$elapsed" -ge "$RUNG_TIMEOUT" ]; then
        kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null
        sleep 2
        kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null
        exit 124
      fi
      sleep 1
      elapsed=$((elapsed + 1))
    done
    exit 0
  ) &
  watchdog=$!
  WATCHDOG_PID=$watchdog
  wait "$pid"
  status=$?
  wait "$watchdog"
  if [ "$?" -eq 124 ]; then status=124; fi
  if [ "$status" -eq 124 ] && [ -n "${RUNG_STDOUT:-}" ] && [ -f "${RUNG_STDOUT}.acp.json" ] && [ -n "${NODE_BIN:-}" ] && [ -x "$NODE_BIN" ]; then
    local node_acp_meta=""
    node_fs_path "${RUNG_STDOUT}.acp.json" node_acp_meta
    "$NODE_BIN" -e '
      const fs = require("fs");
      const file = process.argv[1];
      try {
        const data = JSON.parse(fs.readFileSync(file, "utf8"));
        if (data && typeof data === "object" && !Array.isArray(data) && (data.stopReason === "error" || data.stopReason === null || data.stopReason === undefined)) {
          data.stopReason = "interrupted";
          const tmp = file + ".tmp." + process.pid;
          fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
          fs.renameSync(tmp, file);
        }
      } catch {}
    ' "$node_acp_meta" 2>/dev/null || true
  fi
  # The leader is gone; reap anything still in its group so nothing
  # it abandoned outlives the rung. Nothing that matters can still be writing: the
  # provider itself has exited. (bash 3.2 has no $BASHPID, so the group is
  # named by the leader's pid, which job control made the group id.)
  reap_rung
  check_git_pointer || status=$RUNG_REPOINTED
  return "$status"
}
