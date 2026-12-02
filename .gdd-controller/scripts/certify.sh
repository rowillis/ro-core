#!/bin/bash
# Process designer: Rodney Willis
#
# The bundled certifier. `gdd certify run` invokes this with the brief path
# and the workspace root; it asks the controller for the certifier ladder
# (`gdd models resolve --role certifier`), then tries each rung in order with
# the provider's read-only single-turn invocation and the certifier prompt.
#
# A rung is passed over only when it is unreachable: its CLI does not resolve
# (`models resolve` reports it unreachable and names no command; a copilot
# rung resolves through `copilot` on PATH, the `gh copilot` download under
# HOME, or `gh` on PATH), it exits non-zero -- Copilot answering `Error:
# Model … is not available` is this case, nothing special-cases it -- or it
# outlives GDD_CERTIFY_RUNG_TIMEOUT (seconds) when that is set -- and in
# every case only when it printed no attempted answer. There is no default rung
# timeout: unset or empty, a rung runs until it exits, because a watchdog
# nobody asked for kills a reviewer mid-review and throws away every token it
# spent. Set to anything else that is not a positive integer, the script
# exits 2 before trying a rung. A rung that
# answers -- a whole-line GDD_REPORT_BEGIN for a goal report, or
# VERDICT: PASS or VERDICT: FAIL for a sweep batch -- ends
# the search even if it then exits non-zero or is killed by the watchdog: a
# report start or sweep verdict is never a reason to try the next rung. The answering
# rung is announced on stderr as `certify.sh: answered by <provider> <model>
# <reasoning>`, which `certify run` records on the receipt as `rung`. When no
# rung answers, every attempt is listed on stderr and the exit is 1. A
# described rung whose run changed the working tree, ignored files, refs, git
# config or hooks fails the round with exit 4, each difference named on
# stderr and its stdout withheld; a workspace git cannot describe is refused
# with exit 125 before such a rung runs.
#
# A served rung (provider served, or its alias local) is named
# `<provider> <model> @ <endpoint>` in
# every one of those lines. `models resolve` reports it reachable only when
# its harness resolves and its endpoint lists the model, and hands over its
# harness and the harness fields already resolved (base_url, context_length),
# so no URL is parsed here. It runs read-only through the harness it names,
# never one its format implies, with the user's own CLI configuration
# ignored: harness codex as `codex exec --ignore-user-config` under the
# review profile with the provider given in `-c` overrides, harness claude as
# `claude --print --permission-mode plan` with ANTHROPIC_BASE_URL,
# ANTHROPIC_API_KEY (from the rung's api_key_env, else the placeholder
# `gdd-local`, never the caller's own key or ANTHROPIC_AUTH_TOKEN),
# CLAUDE_CODE_MAX_CONTEXT_TOKENS when the server reported a context length,
# and CLAUDE_CONFIG_DIR a fresh directory removed after the rung; harness
# codex with CODEX_HOME likewise; harness copilot read-only as a hosted
# copilot rung is, with model `gdd/<model>` and COPILOT_PROVIDERS_CONFIG a
# 0600 providers.json in that fresh directory holding the endpoint, the
# rung's format as its type and the api_key_env value (rung.sh).
# An unreachable local rung, or a described one whose api_key_env is unset,
# is skipped with its unreachable_reason and no process is started for it.
#
# The brief's kind is read off its first line before any of that, and a brief
# whose first line names neither kind exits 3 without invoking a rung.
#
# When GDD_CERTIFY_ROUND is set (`certify run` sets it to the subject's
# round), it is passed to `models resolve --round`, which returns the ladder
# already reordered to start on the rung the certifier rotation names for
# that round; the rest of the ladder follows, so fall-through is unchanged.
# A rotated start is announced on stderr as `certify.sh: round N starts on
# <provider> <model> <reasoning>`.
#
# No model is named here: the ladder lives in .gdd/models.json and is
# written only by `gdd models set --approved-by`.
# governs: B-6f8ed47f
set -uo pipefail

BRIEF="${1:?brief path required}"
WS="${2:?workspace root required}"
RUNG_TIMEOUT="${GDD_CERTIFY_RUNG_TIMEOUT:-}"
if [ -n "$RUNG_TIMEOUT" ] && ! [[ "$RUNG_TIMEOUT" =~ ^[1-9][0-9]*$ ]]; then
  printf 'certify.sh: GDD_CERTIFY_RUNG_TIMEOUT must be a positive integer number of seconds, or unset or empty for no rung timeout; got %s\n' "$RUNG_TIMEOUT" >&2
  exit 2
fi

# The rung invocation, the watchdog and the process-group kill are shared
# with `gdd run` in rung.sh, beside this script; the certifier runs every
# rung read-only.
# governs: B-6f8ed47f
case "${BASH_SOURCE[0]}" in
  */*) SCRIPT_DIR="${BASH_SOURCE[0]%/*}" ;;
  *\\*) SCRIPT_DIR="${BASH_SOURCE[0]%\\*}" ;;
  *) SCRIPT_DIR=. ;;
esac
source "$SCRIPT_DIR/rung.sh" || exit 1
RUNG_SANDBOX=read-only
RUNG_ROLE=certifier
RUNG_CONTROLLER=""
# governs: B-f5280d54
RUNG_REVIEW_PERMISSIONS=""
# governs: B-f5280d54
REVIEW_SCRATCH=""
# The scratch directory for this run's files, absolute so a relative TMPDIR
# names the same directory before and after a rung's cd.
# governs: B-6f8ed47f
SCRATCH="${TMPDIR:-/tmp}"
case "$SCRATCH" in /*|[A-Za-z]:[\\/]*) ;; *) SCRATCH="$PWD/$SCRATCH" ;; esac
SCRATCH="${SCRATCH%/}"
NODE_SCRATCH="$SCRATCH"
case "$SCRATCH" in
  /*|[A-Za-z]:[\\/]*)
    if NODE_SCRATCH_CAND="$(cd "$SCRATCH" 2>/dev/null && pwd -W 2>/dev/null)" && [ -n "$NODE_SCRATCH_CAND" ]; then
      NODE_SCRATCH="$NODE_SCRATCH_CAND"
    fi
    ;;
esac
NODE_SCRIPT_DIR="$SCRIPT_DIR"
case "$SCRIPT_DIR" in
  /*|[A-Za-z]:[\\/]*)
    if NODE_SCRIPT_CAND="$(cd "$SCRIPT_DIR" 2>/dev/null && pwd -W 2>/dev/null)" && [ -n "$NODE_SCRIPT_CAND" ]; then
      NODE_SCRIPT_DIR="$NODE_SCRIPT_CAND"
    fi
    ;;
esac

# Which KIND of brief this is is decided here, from the brief's own first
# line, and only that kind's instructions reach the reviewer. The controller
# writes "Certification brief: <goal>" for a goal or work item and
# "Consistency sweep brief: <goal>[ (work item <id>)], batch k of n" for one
# sweep batch, so the first line is unambiguous.
#
# Asking the reviewer to infer the kind is what this replaces, and it failed
# in markado on 2026-09-19. The prose it was given named the sweep's markers
# as "groups of behaviors sharing a declaration and a What to hunt block, not
# success criteria" -- but a goal brief carries a "Behaviors this goal wrote,
# and their neighbours" listing and a What to hunt block too, and once that
# listing grew large enough to dominate the brief the reviewer read a goal
# certification as a sweep batch and returned a verdict scoring no criterion
# at all, consuming the round's single-use receipt. Hardening the sentence
# that asks it to decide would be the same bet again; this removes the
# decision from the reviewer.
#
# An unrecognised first line exits before any rung is invoked, so a brief
# nobody can classify costs no reviewer tokens and is never answered by a
# guess.
#
# `read` is bash's builtin, so the classification needs nothing on PATH: a
# brief is classified even where the environment the reviewer would run in is
# not yet usable. An unreadable or empty brief leaves the line empty, which
# is unrecognised.
# governs: B-8af370aa, B-a6849def
FIRST_LINE=""
IFS= read -r FIRST_LINE < "$BRIEF" || true
case "$FIRST_LINE" in
  "Certification brief:"*)
    HUNT="Hunt for input a user of this repository would plausibly supply, inside the scope the brief's Input forms state, that the implementation handles wrongly."
    SCOPE="The brief's Input forms state what is in scope and what happens otherwise. Inside the stated scope, a wrong result is NOT MET. Outside it, check one thing: that the implementation refuses or falls back safely. A refusal or a safe fallback on out-of-scope input is MET and is not reported. A silent wrong answer on out-of-scope input is NOT MET: report it once, as the class of input the default branch lets through, with one reproducing command, and do not list further members of that class. If the stated scope leaves out input an ordinary user of this repository would supply, say so under a heading reading exactly 'Scope gaps (for decision)', one line each. Name where that input comes from: a file in this repository or an adopter's, or a usage the goal's outcome describes. Input you constructed to fall outside the scope is not a scope gap and is not reported. A scope gap never changes an item's verdict or the final verdict. When the brief states no input forms, judge by the reasonable reading and list the missing scope as one scope gap."
    TASK="This brief is a GOAL certification. It is not a consistency sweep, whatever else it carries: the 'Behaviors this goal wrote, and their neighbours' listing and the 'What to hunt' block are context for the hunt and are never a reason to leave a criterion unscored. Decide whether EVERY success criterion and EVERY constraint the brief lists is actually met by its reasonable reading, and account for each one in the requested check coverage. Read each one as a competent engineer would, including the bounds it obviously implies: a platform integer limit such as Number.MAX_SAFE_INTEGER on 'any positive integer', the repository's supported runtime, the paths the goal names. Judge every preservation constraint against the changed code and the controller's gate results. A failure in a behavior this goal preserves or changes is this goal's to fix, whether or not the goal's diff caused it; score it as you would any other and say that it predates the goal when it does. A failure in anything else — another goal's records, code this goal's changes cannot reach — is not this goal's: list it under 'Minor findings (non-blocking)', naming the path. FIRST ROUND -- the brief carries no 'Previous round' section: read the implementation in the changed paths and judge each claim against the controller's gate results and the tests that cover it. FOLLOW-UP ROUND -- the brief carries 'Diff since last certification', 'Previous round' and 'Gates at HEAD': read the brief and the diff first. Re-examine every criterion and constraint the previous round marked NOT MET, and every one that the diff's changed paths and changed declarations can reach. Carry each criterion and constraint the previous round marked MET forward with its citation unless the diff gives you a concrete reason to doubt it, and say which; you may still read anything. For each root cause the previous round named, hunt for its siblings across the whole tree, not only the diff: a fix that patched one instance leaves the next one standing. Inspect the tests the diff names or that verify an affected declaration, and treat the Gates at HEAD section as the test result. Do not run git diff base_commit..HEAD on a follow-up round; the brief's diff is the diff. This scopes where you start, not what you may conclude: no requested check is excused from coverage. Inspect the supplied gate results; do not rerun controller gates. OUTCOMES -- the brief's 'Outcomes' section names what this change is for: judge the change against what each listed outcome promises a user, and report a change that makes an outcome's statement false as a failure even when every behavior sentence still reads true. PLUMBING -- For every row under 'Plumbing this goal recorded', ask whether a user of the product would notice if this rule broke. If they would, the rule is not plumbing: report it as a failure naming the behavior and the outcome it should support. A plumbing misclassification is a substantive defect, not an out-of-envelope note."
    ;;
  "Consistency sweep brief:"*)
    # A sweep batch states no input forms, so it gets no scope paragraph: told
    # to list the missing scope, a reviewer would raise a scope gap every batch.
    HUNT="Hunt for a statement the batch's declarations do not actually bear out."
    SCOPE=""
    TASK="This brief is ONE BATCH of a consistency sweep. It carries no success criteria and no constraints; do not look for any, and leave the goal's own criteria and constraints to the goal-level certification. Judge only this batch: read each group's declaration and every statement filed against it, and report every contradiction, duplicate, misplaced anchor and over-claiming statement the batch carries. Read the declaration the batch names and assess the controller's gate results and recorded test evidence independently. The batch passes when it carries none of those faults."
    ;;
  *)
    printf 'certify.sh: unrecognised brief at %s\n' "$BRIEF" >&2
    printf '  first line: %s\n' "$FIRST_LINE" >&2
    printf "  expected it to begin 'Certification brief:' or 'Consistency sweep brief:'\\n" >&2
    exit 3
    ;;
esac

# What earns a FAIL, shared by both kinds. A reviewer scoring the literal
# wording failed goals on meaning-preserving nits -- 'any positive integer'
# against code bounded at Number.MAX_SAFE_INTEGER -- and each such FAIL cost a
# whole recertification round. Substance fails; wording goes under Notes.
# A reviewer that stopped at one repro per criterion left that failure's
# siblings for later rounds -- six of ten findings after round 1 of one goal
# were visible in round 1 -- so every failure, its root cause and its siblings
# are asked for here. The brief's Input forms bound the hunt: inside them a
# wrong result fails, outside them only a silent wrong answer does, and a
# scope the forms leave out goes to a person as a scope gap.
# Only a blocking failure -- ordinary use of the outcome, lost data, a security
# hole, a silent wrong answer -- fails a round; any other real defect is a minor
# finding, recorded non-blocking, because every failed round spends the budget.
# governs: B-8af370aa
JUDGEMENT="Reserve NOT MET, and VERDICT: FAIL, for substantive defects only: behavior that is missing or incorrect, a required test that is missing, a constraint actually violated, or a claim that is false. A wording or precision issue that does not change what the item means -- an obviously implied bound left unstated, loose phrasing, a synonym, a citation slightly off -- is not a defect: score the item MET and list the issue under a heading reading exactly 'Notes (non-blocking)'. Notes never change an item's verdict or the final verdict; a reply whose only issues are notes ends VERDICT: PASS. Mark a failure blocking only when it is an ordinary-use failure of the outcome, a loss of data, a security hole, or a silent wrong answer. Score that item NOT MET. Any other real defect is minor: score the item MET and list the defect under a heading reading exactly 'Minor findings (non-blocking)', one line each, naming the criterion, constraint or path, what is wrong, and one reproducing command. End VERDICT: FAIL only when at least one item is NOT MET. Report EVERY distinct failure you find, each with its own exact reproducing command; do not stop at the first failure. After finding one, keep hunting for siblings that share its root cause -- the same mistake in another input, branch, caller or file -- and name that root cause. A NOT MET lists every failing case you know of, not a representative one. Judge only inside the Operating envelope the brief lists. Do not construct an environment, input, or output condition that an envelope entry excludes. A failure you can reproduce only outside the envelope is not a NOT MET: list it under **Out of envelope (non-blocking)**, one line each, starting with the ENV id it falls outside. A failure inside the envelope is judged exactly as before, and the envelope never excuses one. Judge the code and the tests at HEAD. Evidence summaries, finding resolutions, and the text of earlier rounds are history: they record what was observed at the commit they name. Do not report a line number, a count, a quotation, or a phrase in them as a failure, and do not score an item NOT MET because a record describing it is imprecise. A missing or misplaced \`governs:\` or \`verifies:\` comment is NOT MET only when it changes which behaviors goal close asks about; name the behavior that would be skipped. Otherwise list it under 'Notes (non-blocking)'. Judge a comment, a behavior statement, or a policy paragraph only when the brief names it as something this goal wrote, and then ask whether it would mislead a competent reader about what the code does. A quantifier you can find one exception to is a note, not a failure. List anything else you notice in prose under 'Notes (non-blocking)'. When the implementation does what a criterion, a constraint or the outcome is for, and the wording is what is wrong — a count that is off, a mechanism misdescribed, a clause that contradicts a recorded behavior — score the item MET and list the correction under a heading reading exactly 'Wording corrections', one line each, in this form: the item's id or the word Outcome, then 'same meaning' or 'changes meaning', then the wording you propose in double quotes. Mark it 'same meaning' only when every observable result the present wording requires, by its reasonable reading, is still required by your wording, and nothing new is. A correction that removes a case, adds a bound, or names an exception is 'changes meaning'. A wording correction never changes an item's verdict or the final verdict."

# The certifier prompt: a shared frame around the one kind's instructions.
PROMPT="You are an adversarial certifier for the Goal-Driven Development repository at $WS. Read the certification brief at $BRIEF using cat. Do NOT run gdd certify brief, and do NOT load any skill; the brief is already written for you. Decide, independently and against the code at HEAD, whether what that brief claims is actually true by its reasonable reading. Do not trust the brief or any claim in it. $HUNT $TASK $JUDGEMENT${SCOPE:+ $SCOPE} For each thing you judge report MET or NOT MET, citing file and line, and for NOT MET give an exact reproducing command for each failing case. End your reply with a single final line reading exactly VERDICT: PASS or VERDICT: FAIL."

# The goal report retains the envelope and auxiliary-heading rules.
# governs: B-8af370aa, B-da0626f8
REPORT_CONTEXT="Report EVERY distinct failure you find, each with its own exact reproducing command; do not stop at the first failure. After finding one, keep hunting for siblings that share its root cause -- the same mistake in another input, branch, caller or file -- and name that root cause. A NOT MET lists every failing case you know of, not a representative one. Judge only inside the Operating envelope the brief lists. Do not construct an environment, input, or output condition that an envelope entry excludes. A failure you can reproduce only outside the envelope is not a NOT MET: list it under **Out of envelope (non-blocking)**, one line each, starting with the ENV id it falls outside. A failure inside the envelope is judged exactly as before, and the envelope never excuses one. Judge the code and the tests at HEAD. Evidence summaries, finding resolutions, and the text of earlier rounds are history: they record what was observed at the commit they name. Do not report a line number, a count, a quotation, or a phrase in them as a failure, and do not score an item NOT MET because a record describing it is imprecise. A missing or misplaced \`governs:\` or \`verifies:\` comment is NOT MET only when it changes which behaviors goal close asks about; name the behavior that would be skipped. Otherwise list it under 'Notes (non-blocking)'. Judge a comment, a behavior statement, or a policy paragraph only when the brief names it as something this goal wrote, and then ask whether it would mislead a competent reader about what the code does. A quantifier you can find one exception to is a note, not a failure. List anything else you notice in prose under 'Notes (non-blocking)'. When the implementation does what a criterion, a constraint or the outcome is for, and the wording is what is wrong — a count that is off, a mechanism misdescribed, a clause that contradicts a recorded behavior — score the item MET and list the correction under a heading reading exactly 'Wording corrections', one line each, in this form: the item's id or the word Outcome, then 'same meaning' or 'changes meaning', then the wording you propose in double quotes. Mark it 'same meaning' only when every observable result the present wording requires, by its reasonable reading, is still required by your wording, and nothing new is. A correction that removes a case, adds a bound, or names an exception is 'changes meaning'. A wording correction never changes an item's verdict or the final verdict List precision issues under a heading reading exactly 'Notes (non-blocking)'. Notes never change an item's verdict or the final verdict. List minor defects under 'Minor findings (non-blocking)', naming the criterion, constraint or path, what is wrong, and one reproducing command. When the implementation does what a criterion, a constraint or the outcome is for, and the wording is what is wrong — a count that is off, a mechanism misdescribed, a clause that contradicts a recorded behavior — score the item MET and list the correction under a heading reading exactly 'Wording corrections', one line each, in this form: the item's id or the word Outcome, then 'same meaning' or 'changes meaning', then the wording you propose in double quotes. Mark it 'same meaning' only when every observable result the present wording requires, by its reasonable reading, is still required by your wording, and nothing new is. A correction that removes a case, adds a bound, or names an exception is 'changes meaning'. A wording correction never changes an item's verdict or the final verdict."

# Sweep transport remains unchanged; goal reports use the request's closed JSON contract.
# governs: B-da0626f8, B-0cca830e
case "$FIRST_LINE" in
  "Certification brief:"*)
    PROMPT="You are the independent reviewer for the repository at $WS. Read the supplied brief at $BRIEF using cat; do not rebuild it or load skills. Follow its Report request phase and structured report contract. $HUNT $TASK $SCOPE $REPORT_CONTEXT Judge substantive behavior by its reasonable reading inside the Operating envelope, including obviously implied bounds. Behavior missing or incorrect, a required test missing, a constraint violated or a false claim must satisfy both bars to block. Evidence summaries and prior resolutions are observations at their recorded commits; imprecise historical counts or citations are notes. Judge authored prose only when it would mislead a competent reader about the implementation. A misplaced governs or verifies anchor blocks only when it changes which behavior goal close checks; name that behavior. Wording corrections, notes and out-of-envelope observations stay non-blocking commentary outside the JSON frame. For each structured finding cite file and line and give an exact reproducing command for each failing case. Complete every requested check, continue after discovering a defect, hunt related cases, and report all discovered findings together without a numeric cap. A missing explanation or reproduction is unresolved, never proof that a bar is missed. Judge realistic use and causal outcome impact independently; path spelling, a test registry entry, a phrase or a bare outcome ID is not proof of either bar. Return exactly one GDD_REPORT_BEGIN / GDD_REPORT_END frame containing the complete gdd-certification/1 response requested by the brief. A review phase has no verdict and no assessments; a certify phase assesses every supplied finding and coder adjudication, including linked required repairs. For each finding, explain both bars with evidence: whether a real run of the configured tool or normal product use produces the failure, and whether it directly affects a named outcome or violates a technical goal's stated purpose or constraints. Equivalent relative paths, absolute paths, temporary files, product interactions and commands absent from .gdd/tests.json receive the same substantive judgment. Address the coder's rationale explicitly. An established missed bar yields missed_bar, an acceptable ignore yields ignore_accepted, and a supported rejected ignore yields ignore_rejected for a person to decide. An unsupported or missing assessment is unresolved. New findings require complete coverage first, then DEFER and coder adjudication together; DEFER never excuses unfinished checks. Propose FAIL only for still_failing findings with both bars met, DEFER for rejected ignores alone, or PASS when every obligation is settled. The controller aggregates the effective verdict; never settle a human disagreement yourself. For a correction request, retain completed checks and valid assessments, address the supplied pointer diagnostics, copy the new request ID and corrects exactly, and return one complete replacement report rather than a patch. If interrupted, retain partial observations, mark complete false and identify unfinished checks. Do not invent completed coverage. Keep reviewer permissions read-only."
    ;;
esac

# governs: B-8af370aa
# governs: B-c04ae6e6
PROMPT="$PROMPT When a list you were asked for has no entries, write exactly 'None.' alone on its line under that heading, and put any explanation under 'Notes (non-blocking)': any other text under a heading is read as an entry. Never execute tests or rerun controller gates. Never run tests or a test runner, including targeted probes or reproductions. Judge against the controller's gate results; producer test runs are claims. Check each criterion is covered by a test. The order in which tests and code were written cannot be shown from controller evidence and is never a finding, a gap, NOT MET or a FAIL. Report three sections with headings exactly 'Process followed', 'Evidence traced' and 'Gaps routed back'. Under 'Process followed', judge whether each criterion is covered by a test, reviewer evidence is present and preservation promises are honored. Under 'Evidence traced', trace every result relied on to controller-produced evidence at the reviewed state; producer assertions and a previous stage's report alone are insufficient. Under 'Gaps routed back', report each evidence gap as a finding routed to its owning stage; never fill it yourself. Start each gap line with exactly one case-sensitive owner prefix: gates: for missing or failing controller gate results, coder: for a criterion no test covers or an implementation repair, reviewer: for missing or unsupported independent review. Include the affected check or path and the evidence needed. If there are no gaps, leave that section empty. Keep these three prose sections outside the JSON frame for a goal report and preserve its structured coverage, findings and assessments; a sweep retains its final VERDICT line. Preserve the existing auxiliary headings for notes and other observations. Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better."

# Native node on Windows MSYS cannot open /c/... paths when MSYS2_ARG_CONV_EXCL=*,
# and normalizing Windows paths through pwd -W also expands 8.3 short components.
NODE_WS="$WS"
case "$WS" in
  /*|[A-Za-z]:[\\/]*)
    if NODE_WS_CAND="$(cd "$WS" 2>/dev/null && pwd -W 2>/dev/null)" && [ -n "$NODE_WS_CAND" ]; then
      NODE_WS="$NODE_WS_CAND"
    fi
    ;;
esac

# `${VAR:+word}` rather than an array: bash 3.2 under `set -u` refuses to
# expand an empty one.
ROUND="${GDD_CERTIFY_ROUND:-}"
LADDER="$(node "$NODE_WS/.gdd-controller/gdd.mjs" models resolve --role certifier ${ROUND:+--round} ${ROUND:+"$ROUND"} --workspace "$NODE_WS")" || {
  printf 'certify.sh: gdd models resolve --role certifier failed:\n%s\n' "$LADDER" >&2
  exit 1
}

# Correction preference can only reorder the currently authorized ladder.
# Sweep and ordinary rotation keep their existing order.
# governs: B-5257b547
if [[ "$FIRST_LINE" == "Certification brief:"* ]] && { [ -n "${GDD_CERTIFY_PREFERRED_RUNG:-}" ] || [ -n "${GDD_CERTIFY_OMIT_RUNGS:-}" ]; }; then
  LADDER="$(node --input-type=module -e '
    import { pathToFileURL } from "node:url";
    const { preferRecordedRung, omitRecordedRungs } = await import(pathToFileURL(process.argv[1]));
    const ladder = JSON.parse(process.argv[2]);
    const indexed = ladder.rungs.map((rung, idx) => ({ resolved_index: idx, ...rung }));
    ladder.rungs = preferRecordedRung(omitRecordedRungs(indexed, process.env.GDD_CERTIFY_OMIT_RUNGS || "[]"), process.env.GDD_CERTIFY_PREFERRED_RUNG || "null");
    console.log(JSON.stringify(ladder, null, 2));
  ' "$NODE_WS/.gdd-controller/lib/models.mjs" "$LADDER")" || exit 1
fi

# One array entry per rung field, indexed by rung. The controller prints one
# rung field per line as a JSON string, so bash's own regex matching reads it
# and json_string decodes it; nothing outside bash, the controller and the
# provider CLIs runs here. A field is decoded rather than taken between the
# first pair of quotes: a copilot download path under a HOME holding a quote,
# a backslash, a tab or a newline is escaped in the JSON, and the raw text
# names a file that does not exist. Arrays rather than a line per rung, so a
# decoded newline cannot split a rung. `command` is `-` for an unreachable
# rung (JSON null), and may hold spaces (`gh copilot`) or a full path.
case "$LADDER" in
  *'"ok": true'*) ;;
  *) printf 'certify.sh: gdd models resolve --role certifier refused:\n%s\n' "$LADDER" >&2; exit 1 ;;
esac

# Decode one JSON string body (the text between its quotes) into DECODED.
# The controller writes JSON.stringify output, which escapes only ", \, and
# control characters (\b \f \n \r \t, else \u00XX); a \u above 00FF is left
# for printf to encode.
# governs: B-6f8ed47f
json_string() {
  local rest="$1" c hex
  DECODED=""
  while [ -n "$rest" ]; do
    c="${rest:0:1}"; rest="${rest:1}"
    if [ "$c" != '\' ]; then DECODED="$DECODED$c"; continue; fi
    c="${rest:0:1}"; rest="${rest:1}"
    case "$c" in
      n) DECODED="$DECODED"$'\n' ;;
      t) DECODED="$DECODED"$'\t' ;;
      r) DECODED="$DECODED"$'\r' ;;
      b) DECODED="$DECODED"$'\b' ;;
      f) DECODED="$DECODED"$'\f' ;;
      u)
        hex="${rest:0:4}"; rest="${rest:4}"
        # A glob, not =~: a regex here would overwrite the caller's
        # BASH_REMATCH while it still reads the field name from it.
        if [[ "$hex" == 00[0-9a-fA-F][0-9a-fA-F] ]]; then printf -v c "\\x${hex:2}"; else printf -v c "\\u$hex"; fi
        DECODED="$DECODED$c"
        ;;
      *) DECODED="$DECODED$c" ;;
    esac
  done
}

RUNG_COUNT=0
R_PROVIDER=(); R_MODEL=(); R_EFFORT=(); R_REACHABLE=(); R_COMMAND=()
# A served rung's own fields, empty for a hosted rung. R_LABEL is how every
# line below names a rung: `provider model reasoning`, or `<provider> <model>
# @ <endpoint>` for a served rung, whose first word is the one it was stored
# under: a local rung prints as provider served with alias local.
R_HARNESS=(); R_FORMAT=(); R_BASE_URL=(); R_KEY_ENV=(); R_CONTEXT=(); R_PROTOCOL=(); R_WHY=(); R_LABEL=(); R_RESOLVED_INDEX=()
JSON_FIELD='"(provider|alias|protocol|model|reasoning|command|harness|format|endpoint|base_url|api_key_env|unreachable_reason)": *"(([^"\\]|\\.)*)"'
provider=""; model=""; effort=""; reachable=""; command=""
harness=""; format=""; endpoint=""; base_url=""; key_env=""; context=""; protocol=""; why=""; alias=""; resolved_index=""
while IFS= read -r line; do
  if [[ "$line" =~ $JSON_FIELD ]]; then
    field="${BASH_REMATCH[1]}"
    json_string "${BASH_REMATCH[2]}"
    case "$field" in
      provider) provider="$DECODED" ;;
      alias) alias="$DECODED" ;;
      protocol) protocol="$DECODED" ;;
      model) model="$DECODED" ;;
      reasoning) effort="$DECODED" ;;
      command) if [ -n "$provider" ]; then command="$DECODED"; fi ;;
      harness) harness="$DECODED" ;;
      format) format="$DECODED" ;;
      endpoint) endpoint="$DECODED" ;;
      base_url) base_url="$DECODED" ;;
      api_key_env) key_env="$DECODED" ;;
      unreachable_reason) why="$DECODED" ;;
    esac
  fi
  if [[ "$line" =~ \"reachable\":\ *(true|false) ]]; then reachable="${BASH_REMATCH[1]}"; fi
  if [[ "$line" =~ \"context_length\":\ *([1-9][0-9]*)[,]?$ ]]; then context="${BASH_REMATCH[1]}"; fi
  if [[ "$line" =~ \"resolved_index\":\ *([0-9]+)[,]?$ ]]; then resolved_index="${BASH_REMATCH[1]}"; fi
  # The controller's own top-level `"command": "models resolve"` precedes the
  # rungs; only a line reached after a rung's provider closes a rung.
  if [ -n "$provider" ] && [[ "$line" =~ \"command\":\ *(\"|null) ]]; then
    [ -n "$command" ] || command="-"
    R_PROVIDER[RUNG_COUNT]="$provider"; R_MODEL[RUNG_COUNT]="$model"; R_EFFORT[RUNG_COUNT]="$effort"
    R_REACHABLE[RUNG_COUNT]="$reachable"; R_COMMAND[RUNG_COUNT]="$command"
    R_HARNESS[RUNG_COUNT]="$harness"; R_FORMAT[RUNG_COUNT]="$format"; R_BASE_URL[RUNG_COUNT]="$base_url"; R_KEY_ENV[RUNG_COUNT]="$key_env"
    R_CONTEXT[RUNG_COUNT]="$context"; R_PROTOCOL[RUNG_COUNT]="$protocol"; R_WHY[RUNG_COUNT]="$why"
    R_RESOLVED_INDEX[RUNG_COUNT]="${resolved_index:-$RUNG_COUNT}"
    if [ "$provider" = local ] || [ "$provider" = served ]; then R_LABEL[RUNG_COUNT]="${alias:-$provider} $model @ $endpoint"; else R_LABEL[RUNG_COUNT]="$provider $model $effort"; fi
    RUNG_COUNT=$((RUNG_COUNT + 1))
    provider=""; model=""; effort=""; reachable=""; command=""
    harness=""; format=""; endpoint=""; base_url=""; key_env=""; context=""; protocol=""; why=""; alias=""; resolved_index=""
  fi
# Process substitution supplies a pipe on Bash 3.2, whose here-documents
# use shared /tmp even with TMPDIR set. Keep the loop in this shell so its
# arrays and count survive.
done < <(printf '%s\n' "$LADDER")
if [ "$RUNG_COUNT" -eq 0 ]; then
  printf 'certify.sh: no certifier rungs in the ladder:\n%s\n' "$LADDER" >&2
  exit 1
fi
# A rotation's rungs arrive in rotated order, so the round's start is rung 0.
# governs: B-4aebd342
if [ -n "$ROUND" ] && [[ "$LADDER" == *'"rotation": {'* ]]; then
  printf 'certify.sh: round %s starts on %s\n' "$ROUND" "${R_LABEL[0]}" >&2
fi

# Each rung writes its stdout to RUNG_STDOUT and its stderr to RUNG_STDERR
# (rung.sh run_rung), replayed once the rung's whole process group is gone.
# RUNG_STDERR also lets the trailing `tokens used` block Codex prints be
# repeated after the script's own announcement: `certify run` reads tokens
# from a *trailing* such block. RUNG_STDOUT is where a verdict printed before
# a non-zero exit or a watchdog kill is found.
RUNG_SCRATCH_DIR="$(make_private_scratch_dir "$SCRATCH" "gdd-certify-rung-")" || exit 125
RUNG_STDERR="$RUNG_SCRATCH_DIR/stderr"
RUNG_STDOUT="$RUNG_SCRATCH_DIR/stdout"

# A local rung's harness home -- CLAUDE_CONFIG_DIR for anthropic, CODEX_HOME
# for openai: fresh for the run, so the user's own is never read or written,
# and removed with the rest.
RUNG_CONFIG="$RUNG_SCRATCH_DIR/claude-rung-0"
# governs: B-f5280d54, B-6f8ed47f, B-2ec16d12
_CERTIFY_CLEANED=""
cleanup_certify() {
  [ -z "$_CERTIFY_CLEANED" ] || return 0
  _CERTIFY_CLEANED=1
  reap_rung
  rm -rf "$RUNG_SCRATCH_DIR"
  if [ -n "$REVIEW_SCRATCH" ]; then rm -rf "$REVIEW_SCRATCH"; fi
}
trap 'cleanup_certify' EXIT
trap 'cleanup_certify; trap - INT; kill -INT $$' INT
trap 'cleanup_certify; trap - TERM; kill -TERM $$' TERM

# Whether a file holds a verdict line: a whole line reading VERDICT: PASS or
# VERDICT: FAIL, the last line counting with no trailing newline. A line
# read with bash's newline-delimited read would lose a NUL inside it, so the
# file is read NUL chunk by NUL chunk (`read -d ''`) and each chunk split on
# newlines: a line that touches a NUL -- the last line of a chunk a NUL
# ended, or the first line after one -- is not a whole line and never
# counts, so 'VERDICT: PASS<NUL>extra' is no answer.
# governs: B-92c801c6
has_verdict() {
  local chunk ended_nul after_nul=false token first_line rest last_line mid nl=$'\n'
  local verdict_mid_re=$'\n''[ '$'\t'']*VERDICT:[ '$'\t'']*(PASS|FAIL)[ '$'\t'$'\r'']*'$'\n'
  case "$FIRST_LINE" in
    "Certification brief:"*) token="GDD_REPORT_BEGIN" ;;
    *) token="VERDICT:" ;;
  esac
  while :; do
    chunk=""
    if IFS= read -r -d '' chunk; then ended_nul=true; else ended_nul=false; fi
    if [ "$ended_nul" = false ] && [ -z "$chunk" ]; then return 1; fi
    case "$chunk" in
      *"$token"*) ;;
      *) [ "$ended_nul" = true ] || return 1; after_nul=true; continue ;;
    esac
    case "$chunk" in
      *$nl*)
        first_line="${chunk%%$nl*}"
        case "$first_line" in
          *"$token"*) if verdict_line "$first_line" true false "$after_nul" "$ended_nul"; then return 0; fi ;;
        esac
        rest="${chunk#*$nl}"
        case "$rest" in
          *$nl*)
            last_line="${rest##*$nl}"
            case "$last_line" in
              *"$token"*) if verdict_line "$last_line" false true "$after_nul" "$ended_nul"; then return 0; fi ;;
            esac
            mid="$nl${rest%$nl*}$nl"
            case "$FIRST_LINE" in
              "Certification brief:"*)
                case "$mid" in
                  *$nl*GDD_REPORT_BEGIN$nl* | *$nl*GDD_REPORT_BEGIN$'\r'$nl*) return 0 ;;
                esac
                ;;
              *)
                if [[ "$mid" =~ $verdict_mid_re ]]; then return 0; fi
                ;;
            esac
            ;;
          *)
            case "$rest" in
              *"$token"*) if verdict_line "$rest" false true "$after_nul" "$ended_nul"; then return 0; fi ;;
            esac
            ;;
        esac
        ;;
      *)
        if verdict_line "$chunk" true true "$after_nul" "$ended_nul"; then return 0; fi
        ;;
    esac
    [ "$ended_nul" = true ] || return 1
    after_nul=true
  done < "$1"
}

# Whether one line of a chunk is a whole verdict line: not the first line
# after a NUL, not the last line before one, and reading exactly VERDICT:
# PASS or VERDICT: FAIL. Arguments: line, first, last, after_nul, ended_nul.
# governs: B-92c801c6, B-0cca830e
verdict_line() {
  if [ "$2" = true ] && [ "$4" = true ]; then return 1; fi
  if [ "$3" = true ] && [ "$5" = true ]; then return 1; fi
  case "$FIRST_LINE" in
    "Certification brief:"*)
      case "$1" in
        # The line may end with the marker after narration, as the importer allows.
        *GDD_REPORT_BEGIN) return 0 ;;
        # Only a newline-terminated segment can end with a CRLF terminator.
        *GDD_REPORT_BEGIN$'\r') [ "$3" = false ]; return $? ;;
        *) return 1 ;;
      esac
      ;;
  esac
  [[ "$1" =~ ^[[:space:]]*VERDICT:[[:space:]]*(PASS|FAIL)[[:space:]]*$ ]]
}


# What a described rung could change in the repository, recorded before it
# runs and compared after: no sandbox flag GDD passes makes an arbitrary
# command read-only, so the repository is checked rather than trusted. One
# JSON line per item: every path `git status --porcelain --ignored
# --untracked-files=all` lists, with its status and its lstat (mode, size,
# inode, mtime and ctime, a symlink's target), so a further write to a file
# already modified, or a new file inside an ignored directory, shows; every
# ref and HEAD; the bytes of the git config and worktree config; and every
# file under the hooks directory. `--no-optional-locks` keeps git's own
# status from rewriting the index. `snapshot` prints the lines; `compare`
# reads them on stdin, prints one line per difference and exits 1 when there
# is any, and exits 2 when git cannot describe the workspace.
# governs: B-6f8ed47f, B-c6d58b95
REPO_STATE_JS='
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
const [mode, ws] = process.argv.slice(1);
const git = (...args) => execFileSync("git", ["--no-optional-locks", "-C", ws, ...args], { maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "pipe"] }).toString("utf8");
const line = (...args) => git(...args).replace(/\n$/, "");
const digest = (path) => existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "missing";
const stat = (path) => {
  let s;
  try { s = lstatSync(path, { bigint: true }); } catch (error) { if (error.code === "ENOENT") return "missing"; throw error; }
  return [s.mode, s.size, s.ino, s.mtimeNs, s.ctimeNs, s.isSymbolicLink() ? readlinkSync(path) : ""].join(" ");
};
function state() {
  const canon = (p) => (typeof realpathSync.native === "function" ? realpathSync.native(p) : realpathSync(p));
  const items = new Map();
  const put = (kind, key, value) => items.set(JSON.stringify([kind, key]), value);
  const top = canon(line("rev-parse", "--show-toplevel"));
  const fields = git("status", "--porcelain=v1", "-z", "--ignored", "--untracked-files=all").split("\0");
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (!field) continue;
    const code = field.slice(0, 2), path = field.slice(3);
    if (/[RC]/.test(code)) i++;
    put(code === "!!" ? "ignored file" : "working tree", path, `${code} ${stat(join(top, path))}`);
  }
  for (const ref of line("for-each-ref", "--format=%(objectname) %(refname)").split("\n").filter(Boolean)) {
    const at = ref.indexOf(" ");
    put("ref", ref.slice(at + 1), ref.slice(0, at));
  }
  // Real paths on both sides, so a config file is named relative to the top
  // level even where one of them was reported through a symlink (/var on macOS).
  const gitDir = canon(line("rev-parse", "--absolute-git-dir"));
  const common = canon(resolve(ws, line("rev-parse", "--git-common-dir")));
  put("ref", "HEAD", readFileSync(join(gitDir, "HEAD"), "utf8"));
  for (const path of [join(common, "config"), join(gitDir, "config.worktree")]) put("git config", relative(top, path).replace(/\\/g, "/"), digest(path));
  const hooks = resolve(ws, line("rev-parse", "--git-path", "hooks"));
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), s = lstatSync(path);
      if (s.isDirectory()) walk(path);
      else put("hook", relative(hooks, path).replace(/\\/g, "/"), `${s.mode} ${s.isSymbolicLink() ? readlinkSync(path) : digest(path)}`);
    }
  };
  walk(hooks);
  return items;
}
try {
  const after = state();
  if (mode === "snapshot") {
    for (const [key, value] of after) console.log(JSON.stringify([...JSON.parse(key), value]));
  } else {
    const before = new Map(readFileSync(0, "utf8").split("\n").filter(Boolean).map((text) => {
      const [kind, key, value] = JSON.parse(text);
      return [JSON.stringify([kind, key]), value];
    }));
    const changes = [];
    for (const [key, value] of before) {
      const [kind, name] = JSON.parse(key);
      if (!after.has(key)) changes.push(`  ${kind}: ${name} (removed)`);
      else if (after.get(key) !== value) changes.push(`  ${kind}: ${name} (changed)`);
    }
    for (const key of after.keys()) {
      const [kind, name] = JSON.parse(key);
      if (!before.has(key)) changes.push(`  ${kind}: ${name} (added)`);
    }
    if (changes.length) { console.log(changes.join("\n")); process.exitCode = 1; }
  }
} catch (error) {
  console.error(`certify.sh: git cannot describe the repository at ${ws}: ${String(error.stderr || error.message).trim()}`);
  process.exitCode = 2;
}
'
# governs: B-6f8ed47f, B-c6d58b95
repo_state() { node --input-type=module -e "$REPO_STATE_JS" "$@"; }

ATTEMPTS=""
# The rungs after the one that answers, by position -- two identical rungs
# are legal, so the answering one is named by its index, not its value --
# so a run records where the ladder stopped: on a machine where the primary
# answers, the rungs below it -- copilot among them -- are reported as
# skipped rather than left unmentioned.
remaining_rungs() {
  local after_index="$1" index out=""
  for ((index = after_index; index < RUNG_COUNT; index++)); do
    out="${out:+$out, }${R_LABEL[index]}"
  done
  printf '%s' "$out"
}
# Every rung gets the prompt as is; ACP rungs record direct sessionId metadata
# into GDD_ACP_META_FILE under GDD_CERTIFY_ACP_META_DIR when provided.
# governs: B-6f8ed47f, B-92c801c6, B-f5280d54, B-c6d58b95, B-351761cb
BASE_PROMPT="$PROMPT"
for ((rung_index = 1; rung_index <= RUNG_COUNT; rung_index++)); do
  provider="${R_PROVIDER[rung_index - 1]}"; model="${R_MODEL[rung_index - 1]}"; effort="${R_EFFORT[rung_index - 1]}"
  PROMPT="$BASE_PROMPT"
  reachable="${R_REACHABLE[rung_index - 1]}"; command="${R_COMMAND[rung_index - 1]}"
  label="${R_LABEL[rung_index - 1]}"
  if [ "$reachable" != "true" ] || [ "$command" = "-" ]; then
    # A described provider whose api_key_env is unset names that reason too.
    if [ "$provider" = local ] || [ "$provider" = served ] || [ -n "${R_WHY[rung_index - 1]}" ]; then
      printf 'certify.sh: skipping %s: unreachable (%s)\n' "$label" "${R_WHY[rung_index - 1]:-unreachable}" >&2
    else
      printf 'certify.sh: skipping %s: unreachable (no %s CLI resolves)\n' "$label" "$provider" >&2
    fi
    ATTEMPTS="${ATTEMPTS}  ${label}: unreachable\n"
    continue
  fi
  # A new grant for each Codex invocation; other providers keep their forms.
  RUNG_REVIEW_PERMISSIONS=""
  if [ "$provider" = codex ] || { { [ "$provider" = local ] || [ "$provider" = served ]; } && [ "${R_HARNESS[rung_index - 1]}" = codex ]; }; then
    # Exit 3 is a platform the review profile cannot express (native
    # Windows): that rung is unreachable here, so the next rung is tried.
    # Every other refusal stops the round with 125.
    permission_output="$(node "$NODE_SCRIPT_DIR/certify-permissions.mjs" "$NODE_WS" "$NODE_SCRATCH")"
    permission_status=$?
    if [ "$permission_status" -eq 3 ]; then
      printf 'certify.sh: skipping %s: unreachable (certifier_permissions_unsupported: the Codex review profile does not support this platform)\n' "$label" >&2
      ATTEMPTS="${ATTEMPTS}  ${label}: unreachable (certifier_permissions_unsupported)\n"
      continue
    fi
    [ "$permission_status" -eq 0 ] || exit 125
    REVIEW_SCRATCH="${permission_output%%$'\n'*}"
    RUNG_REVIEW_PERMISSIONS="${permission_output#*$'\n'}"
  fi
  printf 'certify.sh: trying %s (%s)\n' "$label" "$command" >&2
  # A described provider (any first word that is not built in or served)
  # runs its description's launch words with its read_only permission words,
  # substituted by `models resolve --launch-words` for this rung of this
  # round's order and printed one word per line, read with a while-read loop
  # since bash 3.2 has no mapfile; the prompt reaches it as a file, written
  # without a trailing newline. It keeps HOME, where the model provider it
  # configures lives, and gets only a fresh scratch directory as TMPDIR, made
  # and checked outside the repository as the Codex review scratch is, and
  # removed after the rung. No Codex profile applies to it.
  # governs: B-6f8ed47f, B-c6d58b95, B-09631020
  RUNG_DESCRIBED=""; RUNG_ARGV=(); GDD_ACP_DESC_JSON=""
  rung_protocol="${R_PROTOCOL[rung_index - 1]:-}"
  is_acp_rung=""
  if [ "$provider" = gemini ] || [ "$provider" = grok ] || [ "$rung_protocol" = acp ]; then is_acp_rung=1; fi
  case "$provider" in
    codex|claude|grok|copilot|gemini|local|served) ;;
    *)
      permission_output="$(node "$NODE_SCRIPT_DIR/certify-permissions.mjs" "$NODE_WS" "$NODE_SCRATCH")"
      permission_status=$?
      if [ "$permission_status" -eq 0 ]; then
        REVIEW_SCRATCH="${permission_output%%$'\n'*}"
      elif [ "$permission_status" -eq 3 ]; then
        REVIEW_SCRATCH="$(node --input-type=module -e '
          import { mkdtempSync, realpathSync, rmSync } from "node:fs";
          import { isAbsolute, join, relative } from "node:path";
          const [ws, base] = process.argv.slice(1);
          if (!ws || !base || /[\x00-\x1f\x7f]/.test(ws + base)) process.exit(125);
          const canon = (p) => (typeof realpathSync.native === "function" ? realpathSync.native(p) : realpathSync(p));
          const reviewed = canon(ws);
          const root = canon(base);
          const contains = (p, c) => {
            const rel = relative(p, c).replace(/\\/g, "/");
            return rel === "" || (!rel.startsWith("../") && rel !== ".." && !isAbsolute(rel));
          };
          if (contains(reviewed, root)) process.exit(125);
          const scratch = canon(mkdtempSync(join(root, "gdd-certify-scratch-")));
          if (contains(scratch, reviewed) || contains(reviewed, scratch)) {
            rmSync(scratch, { recursive: true, force: true });
            process.exit(125);
          }
          console.log(scratch);
        ' "$NODE_WS" "$NODE_SCRATCH")" || exit 125
      else
        exit 125
      fi
      if [ "$rung_protocol" = acp ]; then
        desc_json="$(node "$NODE_WS/.gdd-controller/gdd.mjs" models resolve --role certifier --acp-description --rung-index "${R_RESOLVED_INDEX[rung_index - 1]}" ${ROUND:+--round} ${ROUND:+"$ROUND"} --workspace "$NODE_WS")" || {
          printf 'certify.sh: gdd models resolve --acp-description refused for %s\n' "$label" >&2
          exit 125
        }
        RUNG_DESCRIBED=1
        export GDD_ACP_DESC_JSON="$desc_json"
      else
        printf '%s' "$PROMPT" > "$REVIEW_SCRATCH/prompt" || exit 125
        launch_words="$(node "$NODE_WS/.gdd-controller/gdd.mjs" models resolve --role certifier --launch-words --rung-index "${R_RESOLVED_INDEX[rung_index - 1]}" ${ROUND:+--round} ${ROUND:+"$ROUND"} --prompt-file "$REVIEW_SCRATCH/prompt" --workspace "$NODE_WS")" || {
          printf 'certify.sh: gdd models resolve --launch-words refused for %s\n' "$label" >&2
          exit 125
        }
        RUNG_DESCRIBED=1
        while IFS= read -r word; do RUNG_ARGV[${#RUNG_ARGV[@]}]="$word"; done < <(printf '%s\n' "$launch_words")
      fi
      ;;
  esac
  # A described or ACP rung's repository is recorded first; a workspace git
  # cannot describe is refused rather than run unchecked.
  # governs: B-6f8ed47f, B-c6d58b95, B-dbffe079
  RUNG_ACP_META_FILE=""
  if [ -n "$is_acp_rung" ]; then
    if [ -n "${GDD_CERTIFY_ACP_META_DIR:-}" ]; then
      RUNG_ACP_META_FILE="${GDD_CERTIFY_ACP_META_DIR%/}/${rung_index}-${provider}.acp.json"
    else
      RUNG_ACP_META_FILE="${RUNG_STDOUT}.acp.json"
    fi
  fi
  if [ -n "$RUNG_DESCRIBED" ] || [ -n "$is_acp_rung" ]; then
    REPO_BEFORE="$(repo_state snapshot "$NODE_WS")" || {
      printf 'certify.sh: %s not run: its changes to the repository could not be checked\n' "$label" >&2
      exit 125
    }
  fi
  RUNG_CONFIG="$RUNG_SCRATCH_DIR/claude-rung-$rung_index"
  run_rung "$provider" "$model" "$effort" "$command" "$((rung_index - 1))" < /dev/null
  status=$?
  RUNG_ACP_META_FILE=""
  GDD_ACP_DESC_JSON=""
  if [ -n "$REVIEW_SCRATCH" ]; then rm -rf "$REVIEW_SCRATCH"; REVIEW_SCRATCH=""; fi
  rm -rf "$RUNG_CONFIG"
  # A described or ACP rung that changed the repository fails the round: its
  # stdout is withheld so no answer it gave reaches `certify run`, and no later
  # rung reviews a tree it changed. Its stderr is replayed, then each difference.
  # governs: B-6f8ed47f, B-c6d58b95
  if [ -n "$RUNG_DESCRIBED" ] || [ -n "$is_acp_rung" ]; then
    repo_changes="$(printf '%s' "$REPO_BEFORE" | repo_state compare "$NODE_WS")"
    changed=$?
    if [ "$changed" -ne 0 ]; then
      replay "$RUNG_STDERR" >&2
      if [ "$changed" -eq 1 ]; then
        printf 'certify.sh: %s changed the repository, so the round fails and its answer is discarded:\n%s\n' "$label" "$repo_changes" >&2
      else
        printf 'certify.sh: %s ran but its changes to the repository could not be checked, so the round fails and its answer is discarded\n' "$label" >&2
      fi
      exit 4
    fi
  fi
  # A rung that repointed the workspace at another repository fails the
  # round whatever it printed. rung.sh put the original .git back and named
  # the change on the rung's stderr, but a verdict from a rung that spent
  # part of its run answering about a different repository is not an answer,
  # so its stdout is withheld as a repository change's is and no later rung
  # reviews what it left.
  # governs: B-3ff5bb89, B-6f8ed47f
  if [ "$status" -eq "$RUNG_REPOINTED" ]; then
    replay "$RUNG_STDERR" >&2
    printf 'certify.sh: %s repointed the repository, so the round fails and its answer is discarded\n' "$label" >&2
    exit 4
  fi
  # A verdict line (or GDD_REPORT_BEGIN) on stdout is checked BEFORE replaying
  # stdout: when an ACP rung exits 0 with empty stdout or stray prose lacking a
  # verdict/report start, withhold its stdout and fall straight through.
  # governs: B-6f8ed47f, B-92c801c6, B-0cca830e
  answered=false
  if has_verdict "$RUNG_STDOUT"; then answered=true; fi
  if [ -n "$is_acp_rung" ] && [ "$answered" != true ]; then
    replay "$RUNG_STDERR" >&2
    if [ "$status" -eq 124 ] && [ -n "$RUNG_TIMEOUT" ]; then
      printf 'certify.sh: %s timed out after %ss\n' "$label" "$RUNG_TIMEOUT" >&2
      ATTEMPTS="${ATTEMPTS}  ${label}: timed out after ${RUNG_TIMEOUT}s\n"
    else
      printf 'certify.sh: %s exited %s without answer\n' "$label" "$status" >&2
      ATTEMPTS="${ATTEMPTS}  ${label}: exited ${status}\n"
    fi
    continue
  fi
  replay "$RUNG_STDOUT"
  replay "$RUNG_STDERR" >&2
  if [ "$status" -eq 0 ] || [ "$answered" = true ]; then
    printf 'certify.sh: answered by %s\n' "$label" >&2
    # Exact identity includes local format, reasoning and credential source.
    # governs: B-5257b547
    if [[ "$FIRST_LINE" == "Certification brief:"* ]]; then
      node --input-type=module -e '
      import { pathToFileURL } from "node:url";
      const { recordedRung } = await import(pathToFileURL(process.argv[1]));
      const rung = JSON.parse(process.argv[2]).rungs[Number(process.argv[3]) - 1];
      console.error("certify.sh: answering rung identity: " + JSON.stringify(recordedRung(rung)));
      ' "$NODE_WS/.gdd-controller/lib/models.mjs" "$LADDER" "$rung_index"
    fi

    remaining="$(remaining_rungs "$rung_index")"
    if [ -n "$remaining" ]; then printf 'certify.sh: not tried: %s (skipped: an earlier rung answered)\n' "$remaining" >&2; fi
    # Keep a Codex-style trailing usage block last, where `certify run` reads it.
    tokens_line=""; tokens_count=""
    while IFS= read -r line; do
      if [ -n "$tokens_line" ] && [ -z "$tokens_count" ] && [[ "$line" =~ ^[[:space:]]*([0-9]{1,3}(,[0-9]{3})+|[0-9]+)[[:space:]]*$ ]]; then
        tokens_count="${BASH_REMATCH[1]}"
      elif [[ "$line" =~ ^[[:space:]]*tokens\ used[[:space:]]*$ ]]; then
        tokens_line="$line"; tokens_count=""
      elif [ -n "$tokens_count" ] && [ -n "$line" ]; then
        tokens_line=""; tokens_count=""
      fi
    done < "$RUNG_STDERR"
    if [ -n "$tokens_line" ] && [ -n "$tokens_count" ]; then printf 'tokens used\n%s\n' "$tokens_count" >&2; fi
    exit 0
  fi
  if [ "$status" -eq 124 ] && [ -n "$RUNG_TIMEOUT" ]; then
    printf 'certify.sh: %s timed out after %ss\n' "$label" "$RUNG_TIMEOUT" >&2
    ATTEMPTS="${ATTEMPTS}  ${label}: timed out after ${RUNG_TIMEOUT}s\n"
  else
    printf 'certify.sh: %s exited %s\n' "$label" "$status" >&2
    ATTEMPTS="${ATTEMPTS}  ${label}: exited ${status}\n"
  fi
done

printf 'certify.sh: no certifier rung answered:\n%b' "$ATTEMPTS" >&2
exit 1
