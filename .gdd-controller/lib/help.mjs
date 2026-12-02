// Process designer: Rodney Willis
// Structured CLI help registry and deterministic formatter for `gdd`.
// Dependency-free ES module; never imports gdd.mjs (B-ad1270ed, B-8cc01a0e, B-fa344808).

// governs: none
const MAX_COL = 100;

// governs: B-782a46ed
export const HELP_SHORTCUT_LINE = "Shortcut: ./gdd <command> from the repository root (gdd.cmd on Windows).";

// governs: B-cded3c78
const HELP_HEADER_LINES = Object.freeze([
  HELP_SHORTCUT_LINE,
  "gdd — the Goal-Driven Development controller",
  "Process designer: Rodney Willis",
  "",
  "Usage: node gdd.mjs <command> [flags]",
]);

// governs: none
const EVERYDAY_READS = Object.freeze([
  ["status", "Active goal, criteria, open work, findings, and decisions"],
  ["next", "Next bounded action from the selection policy (JSON default)"],
  ["dashboard", "Peel tree of open ideas into plans, goals, and work items"],
  ["goals", "In-flight goals and those awaiting human judgement"],
  ["ideas", "Open pre-goal discovery ideas with lifecycle and confidence"],
  ["plans", "In-flight plan documents and how far each is drafted"],
  ["bugs", "Open and recently closed findings across every goal"],
  ["queue", "Next runnable goal or granted plan without starting work"],
]);

// governs: B-fa2ad83d
export const HELP_PREFIX_ALIASES = Object.freeze({
  area: "outcome",
  bug: "admin",
  surfaces: "admin",
  hooks: "admin",
  agents: "admin",
  migrate: "admin",
  node: "goal",
  edge: "goal",
  evidence: "goal",
  merge: "goal",
  envelope: "certify",
  proposal: "decide",
  checkpoint: "session",
  anchors: "behavior",
  reuse: "behavior",
});

// governs: none
const STANDALONE_PLURAL_GROUPS = Object.freeze({
  goals: "goal",
  ideas: "idea",
  plans: "plan",
  behaviors: "behavior",
  outcomes: "outcome",
  areas: "outcome",
  releases: "release",
});

// governs: none
const GLOBAL_FLAG_NOTES = Object.freeze({
  workspace: "DIR — repository root holding .gdd (default: .)",
  "process-root": "DIR — path to .gdd-controller directory",
  actor: "NAME — who is performing the operation",
  now: "TIMESTAMP — pin the RFC 3339 timestamp (used by tests)",
  "dry-run": "print the planned change without writing",
  "operation-id": "ID — override the content-derived idempotency key",
  json: "force machine-readable JSON output",
  text: "force human-readable text output",
});

// governs: none
const GLOBAL_FLAG_ORDER = Object.freeze([
  "workspace",
  "process-root",
  "actor",
  "now",
  "dry-run",
  "operation-id",
  "json",
  "text",
]);

// governs: none
const IDENTIFIERS_PROSE = [
  "A goal, idea, or release is named GOAL-2026-08-ship-the-rate-limiter: the month it was created",
  "and what it is about. No counter is read to mint one, so two branches never collide unless they",
  "genuinely named the same thing in the same month, and the identifier is never renamed afterwards.",
  "--slug names it when the title would read badly. Anywhere one is passed, any fragment that matches",
  "a single identifier will do: --goal rate-limiter.",
].join(" ");

/**
 * Helper to define a command metadata record concisely.
 */
// governs: none
function cmd(name, synopsis, summary, extra = {}) {
  return Object.freeze({
    name,
    synopsis,
    summary,
    details: extra.details ?? null,
    flagNotes: extra.flagNotes ?? null,
    subActions: extra.subActions ?? null,
    extraForms: extra.extraForms ?? null,
    maintenance: Boolean(extra.maintenance),
  });
}

// governs: B-79f99dc2, B-f959e8e7, B-e998c944, B-a13b5c99, B-fa2ad83d, B-473384e9, B-beadb5aa, B-4a415a3b, B-6ea99994, B-2c90608e, B-683645eb
export const HELP_GROUPS = Object.freeze([
  Object.freeze({
    id: "reads",
    title: "Reads",
    summary: "Status, next action, portfolio views, audits, and reports",
    seeAlso: "goals (gdd help goal), ideas (gdd help idea), plans (gdd help plan), releases (gdd help release), behaviors (gdd help behavior), outcomes (gdd help outcome), cost/prices (gdd help usage)",
    commands: Object.freeze([
      cmd("status", "[--goal G] [--full] [--json]", "Active goal, criteria, open work, findings, and decisions"),
      cmd("next", "[--goal G] [--full] [--text]", "Next bounded action from the selection policy (JSON default)"),
      cmd("handoff", "[--goal G] [--json]", "Short hand-off of a goal's state and next action for a fresh session"),
      cmd("dashboard", "[--json]", "Peel tree of open ideas into plans, goals, and work items"),
      cmd("bugs", "[--goal ID] [--stranded]", "Open and recently closed findings across every goal"),
      cmd("queue", "[--json]", "Next runnable goal or granted plan without fetching, emitting, or starting defects"),
      cmd("preflight", "[--goal G [--mode close|certify] | --release R [--with-fast-gate [--no-wait]]] [--json]", "Check deterministic close, session, surface, contract and release gates before certification or verify", {
        extraForms: [
          "preflight --goal G --mode certify",
          "preflight --release R --with-fast-gate [--no-wait] [--dry-run]",
        ],
        details: "Read-only deterministic preflight reporting blocking failures under blockers and non-blocking advisories under warnings in one pass without reading .gdd/tests.json or starting any test runner or reviewer; exits 1 when blockers is non-empty. On --goal G, --mode defaults to close (checking session, dirty tree, failing_before, test registry, completion audit, behavior gates, certification head standing via checks.certification, process_source, and anchor_delta); --mode certify skips completion_audit, certification, and anchor_delta while blocking dirty_working_tree on uncommitted non-.gdd/ or unclassifiable changes (keeping .gdd/ bookkeeping dirtiness warnings-only). On --release R, --mode certify is refused and checks.fast_gate is skipped by default; passing --with-fast-gate runs configured pre_verify checks under $GDD_HOME/suite.lock (honoring --no-wait) when deterministic blockers are empty, setting checks.fast_gate to not_configured, pass, or fail (without writing RUN-*.json or composition_evidence).",
      }),
      cmd("audit", "[--goal G] [--all] [--ci] [--behavior-evidence] [--outcomes] [--anchors] [--base REV] [--path P]...", "Validate goal graph, behavior evidence, outcomes, or anchors (read-only)", {
        extraForms: [
          "audit --behavior-evidence [--goal GOAL]",
          "audit --outcomes",
          "audit --anchors [--base REV] [--path P]...",
        ],
        details: "audit --behavior-evidence reports the evidence kind satisfying each preserved behavior; audit --outcomes reports plumbing share per area and per goal, unlinked behaviors, and thin outcomes; audit --anchors reports unclassified declarations, unanchored behaviors, malformed/dangling anchors, and unsplittable files (adding --base REV computes a count-preserving multiset base_delta between REV and the working tree while keeping full-repository counts intact). All three are read-only and always return ok:true.",
      }),
      cmd("close-attempts", "[--goal ID] [--since T]", "One row per goal close attempt under .gdd/close-attempts (read-only)", {
        details: "Lists attempts oldest first: outcome, refusal code, head commit, dirty flag, overlap size, each undisposed behavior's reason, and test counts.",
      }),
      cmd("report", "--goal G | --release R | --since T [--until T] [--all-events] [--out DIR] [--stdout] [--force]", "Write one Markdown audit report and nine CSVs from committed records", {
        details: "Covers a goal, a release's goals, or the goals satisfied in a period (--all-events includes any event in the period). Writes to the current directory or DIR; read-only for .gdd and never reads the sessions log; refuses report_exists without --force; --stdout prints only the Markdown.",
      }),
    ]),
    maintenance: Object.freeze([]),
  }),

  Object.freeze({
    id: "idea",
    title: "Ideas",
    summary: "Capture, evaluate, refine, and peel pre-goal discovery ideas",
    commands: Object.freeze([
      cmd("ideas", "[--idea ID] [--history]", "List open pre-goal ideas with lifecycle, confidence, and next action"),
      cmd("idea capture", "--title T --need N [--slug S] [--signal 's|ref|strength']... [--question Q]...", "Capture an ambiguous need or opportunity as durable pre-goal state"),
      cmd("idea evaluate", "--idea IDEA --focus F --dimension 'name|assessment|rationale' --recommendation R --summary S [--question Q]...", "Record an adversarial pressure-test evaluation on a captured idea"),
      cmd("idea refine", "--idea IDEA [--title TEXT] [--need TEXT] [--priority now|next|later] [--outcome TEXT]... [--constraint TEXT]... [--answer 'Q-0001|text']...", "Revise a captured idea's need, outcomes, constraints, options, or answers", {
        flagNotes: {
          "clear-outcomes": "clear existing outcomes before adding replacements",
          "clear-constraints": "clear existing constraints before adding replacements",
          "clear-outcome-ids": "clear linked catalog outcome ids",
        },
      }),
      cmd("idea rename", "--idea IDEA --slug WORDS", "Give an idea a new identifier before any plan or goal points at it"),
      cmd("idea to-plan", "--idea IDEA [--name N]", "Peel a stream plan document from an idea; the idea stays open"),
      cmd("idea to-goal", "--idea IDEA --success S...", "Peel a goal directly from an idea (requires --from-defect); the idea stays open"),
      cmd("idea park", "--idea IDEA [--reason R]", "Park an idea remainder; linked in-flight plans get Disposition: Parked"),
      cmd("idea reopen", "--idea IDEA [--reason R]", "Reopen a parked or discarded idea"),
      cmd("idea discard", "--idea IDEA [--reason R]", "Discard an idea remainder while preserving evaluations and history"),
    ]),
    maintenance: Object.freeze([
      cmd("idea migrate-shape", "", "Rewrite dlc-era ideas to the v2 remainder shape", { maintenance: true }),
      cmd("idea migrate-storage", "[--remote R]", "Move every idea to ref-backed storage once so it survives its branch", { maintenance: true }),
      cmd("idea specify", "", "Retired: write specifications on the plan with `plan specify`", {
        maintenance: true,
        details: "idea specify is retired; write specifications on the plan with `plan specify`.",
      }),
      cmd("idea promote", "", "Renamed: use `idea to-goal` instead", {
        maintenance: true,
        details: "idea promote was renamed to `idea to-goal`.",
      }),
    ]),
  }),

  Object.freeze({
    id: "plan",
    title: "Plans",
    summary: "Draft, prototype, specify, approve, emit, and convert plans",
    commands: Object.freeze([
      cmd("plans", "[--history]", "List in-flight plan documents and how far each is drafted"),
      cmd("plan new", "--name N --concept C | --defect B... [--diagnosis T]", "Start a plan document under .gdd/plans/, idea- or defect-rooted"),
      cmd("plan prototype", "--plan PATH", "Scaffold the interactive prototype the plan is specified from"),
      cmd("plan specify", "--plan PATH [--preserves B]... [--retires B]...", "Advance a plan from Planning to Specifying and bind Keep/Replace promises"),
      cmd("plan approve", "--plan PATH --approved-by WHO", "Record a person's go-ahead (Converted plans included) for autonomous runs"),
      cmd("plan ready", "--plan PATH --outcome O --success S... --approved-by WHO", "Grant a ready-to-emit slice snapshot on a specified plan"),
      cmd("plan unready", "--plan PATH", "Withdraw a ready-to-emit grant without editing the markdown"),
      cmd("plan slice", "--plan PATH (--defer N | --drop N | --undrop N) --reason R", "Record a person's decision to defer, drop, or undrop one slice"),
      cmd("plan emit", "--plan PATH [--slice N] --outcome O --success S... [--title T] [--resolves B]... [--outcome-id O-ID]... | [--technical WHY]", "Peel one goal or all remaining slices into a release; the plan stays alive", {
        extraForms: [
          "plan emit --plan PATH --all (--release REL | --new-release NAME | --new-batch NAME) [--outcome N=O] [--success N=S]... [--title N=T]",
        ],
        details: "With --all, emits every remaining slice into one ordered release, or a new batch with --new-batch; without --all, peels one goal and leaves the plan alive.",
      }),
      cmd("plan to-goal", "--plan PATH --outcome O --success S... [--outcome-id O-ID]... | [--technical WHY]", "Convert a finished plan 1:1 into an active goal", {
        details: "Outcome ids come from the plan's ### Outcome delta unless overridden with --outcome-id or --technical.",
      }),
      cmd("plan close", "--plan PATH", "Mark a stream plan finished when its remainder is empty"),
      cmd("plan drop", "--plan PATH --reason R", "Abandon an unconverted plan"),
    ]),
    maintenance: Object.freeze([
      cmd("plan convert", "", "Renamed: use `plan to-goal` instead", {
        maintenance: true,
        details: "plan convert was renamed to `plan to-goal`.",
      }),
    ]),
  }),

  Object.freeze({
    id: "goal",
    title: "Goals & graph",
    summary: "Goal lifecycle, graph nodes/edges, evidence, and autonomy",
    commands: Object.freeze([
      cmd("goals", "[--idea ID] [--history]", "List in-flight goals and those awaiting human judgement"),
      cmd("goal start", "--title T --outcome O --success S... [--outcome-id O-ID]... | [--technical WHY] [--constraint C]... [--preserves B]... [--retires B]... [--from-plan PATH | --from-defect B | --legacy-source PATH --approved-by WHO]", "Create and activate a new goal", {
        extraForms: [
          "goal start --from-plan P | --from-defect B --autonomous [--approved-by WHO]",
          "goal start --from-defect B --input-form 'input|usage|accepts|because|otherwise'... | --input-form 'none|why'",
          "goal start --legacy-source PATH --approved-by WHO [--legacy-status active|paused|cancelled|migrated] [--legacy-info k=v]...",
        ],
        details: "Envelope flags (--envelope-narrow, --envelope-widen, --envelope-remove) require --approved-by. --from-defect requires --input-form (refuses input_forms_required otherwise). --autonomous requires an approved plan or repository autonomy grant. --legacy-source requires non-empty --approved-by WHO distinct from --actor (refuses approval_required / self_approval_refused; --dry-run excuses omitted --approved-by while still validating supplied names).",
      }),
      cmd("goal amend", "[--approved-by WHO] [--title T] [--success S] [--constraint C] [--preserves B]... [--retires B]... [--outcome O] [--risk L] [--trigger T]...", "Amend an existing goal's criteria, constraints, promises, outcomes, or envelope", {
        extraForms: [
          "goal amend --input-form 'input|usage|accepts|because|otherwise'... [--clear-input-forms] --approved-by WHO",
          "goal amend [--clear-input-forms] [--input-form 'none|why'] --approved-by WHO",
          "goal amend --decision DEC-NNNN --proposal PROP-NNNN",
          "goal amend --correct SC-NNNN|CON-NNNN --statement S --from-round EVIDENCE",
        ],
        details: "--input-form appends rows to existing input_forms rather than replacing them; pass --clear-input-forms to reset existing input_forms/input_forms_none (alone to drop all, or with --input-form to replace). --input-form 'none|<why>' refuses invalid_value when input_forms is non-empty unless --clear-input-forms is given. Envelope flags require --approved-by. --decision + --proposal applies the exact supported amendment. --correct applies a same-meaning wording correction listed in that certification round with no approver and no other flag.",
        flagNotes: {
          "input-form": "append '<input>|<usage>|<accepts>|<because>|<otherwise>' rows to existing input_forms, or set 'none|<why>' (requires empty input_forms or --clear-input-forms)",
          "clear-input-forms": "clear existing input_forms and input_forms_none (alone to drop all, or before applying --input-form replacements)",
        },
      }),
      cmd("goal restate", "[--goal G]", "Restate preservation constraints from landed or co-member amendments", {
        details: "Updates differing active preservation constraints whose catalog statement was amended by a satisfied or accepted goal landed in HEAD ancestry or by an open release co-member, without --approved-by. Refuses already_closed on terminal goals and constraint_wording_stale on missing, inactive, unlanded, or unattributed mismatches.",
      }),
      cmd("goal close", "[--changed PATH]... [--unaffected 'B|why']... [--unaffected-outcome 'O|why']... [--statement-read 'B|judgement']... [--deviation WHY]... [--waive-test-run WHY --approved-by WHO]", "Audit and close an active goal from canonical evidence", {
        extraForms: [
          "goal close --statement-read 'B|judgement'...",
          "goal close ... --waive-test-run WHY --approved-by WHO",
        ],
        details: "Overlap on changed paths must be addressed; a waiver states its reason; --deviation states a difference from the plan's forecast delta. --statement-read 'B|judgement' is owed for each behavior whose governed declaration the goal changed, else refused statement_unread: 20+ characters that its statement still holds; behaviors the goal captured, amended or retires are exempt; gdd next lists those still owed as statement_reads_owed; work done also takes --statement-read, honored at close. --waive-test-run WHY (20+ characters) with --approved-by WHO waives only an unmet goal test requirement at this close (recorded on goal.satisfied and in Before you accept; never a pass, never release verification). On a paused or blocked goal, goal close refuses goal_not_closable before its gates, naming goal resume.",
      }),
      cmd("goal accept", "--approved-by WHO [--reviewed sha256:...] [--should-have-blocked FRAGMENT]...", "Record human acceptance of a satisfied goal", {
        flagNotes: {
          reviewed: "optional digest of Before you accept; refuses review_stale if it no longer matches",
          "should-have-blocked": "mark the one note holding FRAGMENT",
        },
      }),
      cmd("goal cancel", "--approved-by WHO [--reason R]", "Cancel a goal permanently while preserving its history"),
      cmd("goal pause", "[--reason R]", "Pause an active goal while preserving durable state"),
      cmd("goal resume", "[--reason R]", "Return a paused or goal-blocked goal to active", {
        details: "Returns to awaiting_human while a person's decision is pending; an open blocking finding refuses blocking_finding_open, and finding resolve lifts that block.",
      }),
      cmd("goal block", "--reason R", "Mark an active goal blocked"),
      cmd("goal switch", "--goal GOAL", "Switch the workspace's active goal context"),
      cmd("goal checkout", "--goal GOAL [--root DIR]", "Create the goal's worktree at DIR/<branch slug> and fetch its session journal"),
      cmd("goal claim", "--goal GOAL [--remote R] [--take-over --stale-after SECONDS]", "Claim the goal for this machine on refs/gdd/claims/<goal>", {
        details: "Uses GDD_CLAIM_HOST or the hostname; refuses claim_taken naming the current holder.",
      }),
      cmd("goal grant", "--goal G --approved-by WHO", "Grant AUT-0001 on an active goal from its origin plan's current approval"),
      cmd("goal land", "--goal GOAL", "Verify the completed merge and checkout cleanup for a goal"),
      cmd("goal preauthorize", "--action A --environment E --limit L... --recovery R --observability O --approved-by WHO", "Grant a bounded pre-authorization for a repeated action"),
      cmd("goal revoke-authorization", "--authorization PAU-NNNN --reason R", "Revoke an active pre-authorization"),
      cmd("authorizations", "[--action A]", "List active pre-authorizations; --action answers yes or no"),
      cmd("close-check", "--head REV [--branch goal/<id>] [--source cli|hook|ci]", "Check whether a goal branch would be refused at close; exits 1 on refusal"),
      cmd("merge next", "--release REL [--push] [--remote R] [--summary S]", "Land the next closed release member in order; verify after the last"),
      cmd("node add", "--type T --title T [--status S] [--attr k=v]... [--link 'relation|NODE']...", "Add a node directly to the active goal's graph", {
        details: "Refuses gated types (evidence, goal, decision) and gated statuses (waived, ignored, work_item done, finding resolved) with wrong_command.",
      }),
      cmd("node status", "--node NODE --to STATUS", "Transition a graph node's status", {
        details: "Refuses gated transitions (work_item -> done via work done, finding -> resolved via finding resolve, waived via work/finding waive, ignored via finding ignore, and evidence/decision/criterion/constraint/goal) with wrong_command.",
      }),
      cmd("edge add", "--source A --target B --relation R", "Add a directed relation edge between two graph nodes"),
      cmd("edge remove", "--source A --target B --relation R", "Remove a directed relation edge between two graph nodes", {
        details: "Refuses --relation depends_on with wrong_command because work dependency rules govern work_item dependencies.",
      }),
      cmd("evidence record", "(--subject NODE... | --refresh-preservation) --kind K [--verdict pass|fail] --summary S [--reference R]...", "Record pass or fail evidence, or refresh stale preservation constraints", {
        details: "Repeatable --subject validates every target before writing and commits once; --refresh-preservation (with --verdict pass and non-certification --kind) refreshes only stale preservation constraints in one atomic commit, or returns applied: false with empty lists when none are stale. --kind certification and --title require a single --subject.",
      }),
      cmd("evidence inadmissible", "--node EVD-NNNN --reason R", "Mark a recorded evidence node inadmissible"),
      cmd("invalidate", "--node NODE --reason R", "Invalidate stale claims and their dependents"),
      cmd("revalidate", "--justification J [--node NODE]...", "Revalidate invalidated nodes with a justification"),
      cmd("autonomy", "[--goal GOAL | --release REL]", "Show the repository's grants for autonomous runs and merging, or effective target authority"),
      cmd("autonomy enable", "--approved-by WHO [--limit L]...", "Enable the repository grant for autonomous goal runs"),
      cmd("autonomy disable", "--approved-by WHO", "Revoke the repository autonomy grant; started goals keep their own grant"),
      cmd("autonomy merge", "<enable|disable|grant|revoke|complete-push> [...]", "Manage repository and scoped merge/push grants", {
        subActions: [
          ["enable --approved-by WHO", "Let agents land satisfied goals into the integration branch locally; push and deploy stay separate"],
          ["disable --approved-by WHO", "Revoke local landing by agents; landing waits for a person again"],
          ["grant (--goal GOAL | --release REL) --tier T [--remote R] --approved-by WHO", "Grant bounded merge/push authority for one goal or batch (manual, integration_only, local_main, push_main)"],
          ["revoke --grant SMG-NNNN [--reason R]", "Revoke an active scoped merge/push grant into history"],
          ["complete-push --grant SMG-NNNN [--commit SHA]", "Expire an active push_main grant after its non-force main push finishes"],
        ],
      }),
    ]),
    maintenance: Object.freeze([
      cmd("goal compact", "--goal ID [--dry-run]", "Reduce legacy proposal.assessed records in events.jsonl to fingerprinted form", { maintenance: true }),
      cmd("goal reconcile", "--goal ID [--select-from ours|theirs|LABEL] [--approved-by WHO] [--dry-run]", "Reconcile a merge-forked events.jsonl and rebuild goal snapshots", {
        maintenance: true,
        details: "Keeps the selected side's ids, renumbers the other side's after them, and rebuilds goal.json, graph.json, and goal.md; refuses goal_history_forked when only a person can choose. With --select-from and non-self --approved-by WHO, overrides divergent histories or conflicting constraint restatements by keeping the chosen side's journal and snapshots and recording dropped unselected tail events with approved_by and override: true.",
      }),
      cmd("goal repair-authority", "--approved-by WHO", "Repair authority records on a goal", { maintenance: true }),
      cmd("goal repair-event-ids", "--goal ID", "Repair unreferenced duplicate event IDs on a goal", { maintenance: true }),
    ]),
  }),

  Object.freeze({
    id: "work",
    title: "Work items",
    summary: "Add, start, finish, block, fail, retry, or waive work items",
    commands: Object.freeze([
      cmd("work add", "--title T [--kind K] [--satisfies SC-NNNN]... [--depends-on WORK-NNNN]... [--priority N] [--capability C] [--retry-limit N]", "Add a bounded work item to the active goal"),
      cmd("work start", "--node WORK-NNNN", "Mark a work item active"),
      cmd("work done", "--node WORK-NNNN [--changed PATH]... (--claim TEXT | --out-of-scope TEXT) [--reused SPEC]... [--unaffected 'B|why']... [--deviation WHY]...", "Complete a work item, recording changed paths, criterion claim, and reuse"),
      cmd("work block", "--node WORK-NNNN [--reason R]", "Mark a work item blocked"),
      cmd("work unblock", "--node WORK-NNNN", "Return a blocked work item to ready/active"),
      cmd("work fail", "--node WORK-NNNN [--reason R]", "Record a work item failure"),
      cmd("work retry", "--node WORK-NNNN", "Retry a failed work item within its retry limit"),
      cmd("work waive", "--node WORK-NNNN --reason R [--approved-by WHO]", "Waive a work item that is no longer needed"),
      cmd("work supersede", "--node WORK-NNNN [--by WORK-MMMM]", "Supersede a work item with replacement work"),
    ]),
    maintenance: Object.freeze([]),
  }),

  Object.freeze({
    id: "finding",
    title: "Findings",
    summary: "Record, resolve, ignore, waive, carry, or recover findings",
    commands: Object.freeze([
      cmd("finding add", "--classification C --summary S --why W [--subject NODE] [--affects NODE]... [--blocking | --non-blocking] [--behavior B-xxxx]", "Record a defect, risk, or policy finding on the active goal", {
        details: "--why requires at least 20 characters explaining why it blocks or does not; --non-blocking requires an --affects criterion; --classification behavior_regression requires --behavior B-xxxx.",
      }),
      cmd("finding resolve", "--node FIND-NNNN --resolution R [--evidence E]...", "Resolve an open finding with its resolution and supporting evidence"),
      cmd("finding ignore", "--node FIND-NNNN --rationale R --evidence E [--bar not_reasonable|not_outcome]", "Ignore a finding with documented rationale and evidence"),
      cmd("finding waive", "--node FIND-NNNN --decision DEC-NNNN --approved-by WHO", "Waive a finding under an authorized human decision"),
      cmd("finding carry", "--node FIND-NNNN (--to GOAL | --to-behavior B-xxxx [--report R]) [--reason R]", "Carry a finding to another goal or file a defect against a behavior"),
      cmd("finding uncarry", "--node FIND-NNNN [--reason R]", "Undo a finding carry"),
      cmd("finding recover", "--node FIND-NNNN", "Recover a historical review carry or authorized waiver from recorded events"),
    ]),
    maintenance: Object.freeze([]),
  }),

  Object.freeze({
    id: "decide",
    title: "Decisions & proposals",
    summary: "Request, propose, assess, resolve, answer, or reassess decisions",
    commands: Object.freeze([
      cmd("decide request", "--question Q --trigger T --option A --option B [--blocks NODE]...", "Open a pending decision (or contest a FAIL certification round item)", {
        extraForms: [
          "decide request --contest-round N --contest-item ID [--contest-subject WORK-NNNN]",
        ],
        details: "--contest-round contests one NOT MET item of an answered FAIL certification round as minor.",
      }),
      cmd("decide propose", "--node DEC-NNNN --proposal JSON|--proposal-file FILE|-|--proposal-base64 BASE64 | --withdraw PROP-NNNN", "Record an immutable proposal (planner role; - reads stdin, --proposal-base64 decodes strict base64 UTF-8 JSON) or withdraw an unattributed one"),
      cmd("proposal assess", "--proposal PROP-NNNN [--round N] [--timeout SECONDS]", "Dispatch independent advisor assessment for a decision proposal"),
      cmd("decide resolve", "--node DEC-NNNN --proposal PROP-NNNN --chose TEXT --rejected 'option|reason'... --reason TEXT --assessment EVD-NNNN", "Settle an outcome-preserving decision using independent assessment"),
      cmd("decide answer", "--node DEC-NNNN --choice C --rationale R --approved-by WHO [--restart-interval] [--interval-seconds N]", "Record a person's authoritative answer to a pending decision", {
        extraForms: [
          "decide answer ... --rounds N [--amend-success SC=T]... [--defect 'B|report']... [--withdraw-preserves B]...",
        ],
        details: "Can also answer a 3x round-cap (`round_cap_reached`) or historical round-budget decision with --rounds N (1..10), criterion amendments, defects, or withdrawn preservation promises.",
      }),
      cmd("decide reassess", "[--goal G]", "Reassess pending decision requests individually"),
    ]),
    maintenance: Object.freeze([]),
  }),

  Object.freeze({
    id: "behavior",
    title: "Behaviors & anchors",
    summary: "Inspect, capture, amend, retire, and anchor application rules",
    commands: Object.freeze([
      cmd("behaviors", "[--outcome O] [--applies-to PATH] [--status S] [--behavior B] [--goal GOAL] [--full]", "Show recorded application behaviors (--applies-to also groups by outcome/plumbing/unlinked)"),
      cmd("behavior capture", "--statement S (--supports O... | --plumbing-protects O --plumbing-reason R) [--applies-to PATH]... [--goal GOAL] [--backfill] [--defect R] [--file-grain 'PATH|WHY']...", "Record an established application behavior after implementation", {
        details: "An outcome link is required once the repository is outcome-enabled; --group is deprecated.",
      }),
      cmd("behavior amend", "--behavior B [--statement S] [--supports O]... [--plumbing-protects O --plumbing-reason R [--reclassify-reason R]] [--applies-to PATH]... [--goal GOAL] [--resolves-defect] [--defect-report R] [--file-grain 'PATH|WHY']... [--clear-file-grain PATH]...", "Amend a recorded behavior's statement, links, paths, or defect status"),
      cmd("behavior relocate", "--from OLD --to NEW... [--why R] [--dry-run] | --stdin-json [--why R] [--dry-run]", "Atomically update applies_to and matching file_grain paths across active behaviors without attaching a goal", {
        details: "--goal is intentionally unsupported so pre-existing unanchored behaviors stay unattached to refactoring goals. --stdin-json accepts { mappings: [{ from, to, behavior_ids? }] }.",
        flagNotes: {
          from: "literal workspace-relative source path (may already be deleted)",
          to: "repeatable literal destination path (must exist on disk as a regular file)",
          "stdin-json": "read strict JSON { mappings: [{ from, to, behavior_ids? }] } from stdin",
          why: "optional reason (>= 20 chars) echoed only in the JSON response",
        },
      }),
      cmd("behavior acknowledge", "--behavior B", "Human re-anchor confirming a stale behavior sentence still holds"),
      cmd("behavior remove", "--behavior B --reason R --approved-by WHO [--superseded-by B2] [--goal GOAL]", "Retire a behavior the application no longer has", {
        details: "--goal is required when B has an open conflict; retiring resolves it.",
      }),
      cmd("behavior report-defect", "--behavior B --report R [--goal GOAL] [--resolves-conflict B2]", "File a bug claiming a recorded behavior is false", {
        details: "--resolves-conflict resolves an open conflict with B2 (requires --goal).",
      }),
      cmd("behavior report-conflict", "--behavior A --with B --kind contradiction|duplicate --report R --goal GOAL", "Record that two behaviors contradict or duplicate each other, holding GOAL open"),
      cmd("behavior reconcile", "--behavior B [--select-from ours|theirs|LABEL] [--approved-by WHO] [--dry-run]", "Reconcile git conflict markers in a behavior JSON file"),
      cmd("anchors propose", "[--path P]...", "Rank anchor candidates for unclassified declarations and unanchored behaviors (read-only)"),
      cmd("reuse propose", "--for TEXT | --diff", "Suggest reusable declarations before writing or for new declarations (advisory, read-only)"),
    ]),
    maintenance: Object.freeze([]),
  }),

  Object.freeze({
    id: "outcome",
    title: "Outcomes & areas",
    summary: "Manage product outcomes and confirmed functional areas",
    commands: Object.freeze([
      cmd("outcomes", "[--area A] [--goal GOAL] [--status S] [--history]", "Show product outcomes grouped by functional area"),
      cmd("outcome propose", "--statement S --area A [--standing] [--goal GOAL] [--source-goal G]... [--source-idea I]... [--source-plan P]...", "Propose a new present-tense product outcome under a functional area"),
      cmd("outcome confirm", "--outcome O [--statement S] --approved-by WHO", "Confirm a proposed outcome (--statement restates it as confirmed)"),
      cmd("outcome amend", "--outcome O [--statement S] [--area A] [--goal GOAL] [--approved-by WHO]", "Amend an outcome (confirmed outcomes require --approved-by)"),
      cmd("outcome reject", "--outcome O --reason R --approved-by WHO", "Reject a proposed outcome; its behaviors lose the link"),
      cmd("outcome retire", "--outcome O --reason R [--superseded-by O2] [--reassign-to O2] --approved-by WHO", "Retire an outcome no longer delivered"),
      cmd("outcome show", "--outcome O", "Show an outcome's record, area, supporting/plumbing behaviors, and goals"),
      cmd("outcome seed", "--from FILE --approved-by WHO [--dry-run]", "Seed areas, outcomes, and behavior links from a reviewed traceability study"),
      cmd("outcome reconcile", "--outcome O [--select-from ours|theirs|LABEL] [--approved-by WHO] [--dry-run]", "Reconcile git conflict markers in an outcome JSON file"),
      cmd("areas", "[--history]", "List functional areas with outcome counts per status"),
      cmd("area propose", "--name N [--slug S] [--description D]", "Propose a new functional area"),
      cmd("area confirm", "--area A --approved-by WHO", "Confirm a proposed functional area"),
      cmd("area rename", "--area A --name N [--description D] --approved-by WHO", "Rename a functional area"),
      cmd("area merge", "--area A --into B --approved-by WHO", "Merge area A into B; all outcomes move to B and A is left merged"),
    ]),
    maintenance: Object.freeze([]),
  }),

  Object.freeze({
    id: "certify",
    title: "Certification & envelope",
    summary: "Configure and run adversarial certification and operating envelopes",
    commands: Object.freeze([
      cmd("certify configure", "--approved-by WHO [--reviewer R] [--invoke CMD] [--timeout-ms MS] [--sweep-batch-chars N]", "Register the adversarial certifier invoked by certify run", {
        details: "With no --invoke, uses the bundled scripts/certify.sh {brief} {workspace} and reviewer models.json#certifier. CMD must contain {brief}. Stored checkout-local, not canonical state. --sweep-batch-chars caps one sweep batch.",
      }),
      cmd("certify brief", "--goal GOAL [--work WORK-NNNN] [--sweep [--sweep-batch K]]", "Print the certification brief handed to a reviewer", {
        details: "--sweep reports the sweep's batches; --sweep-batch K renders one batch.",
      }),
      cmd("certify run", "--goal GOAL [--work WORK-NNNN] [--sweep --sweep-batch K]", "Invoke the configured certifier and record a receipt", {
        details: "Waits until exit or configured --timeout-ms; requires an agreed session; clean zero-finding initial reviews promote single-pass to PASS; once the base 2/3/5 budget is spent, non-criterion findings naming no goal-answered behavior file .defect or defer non-blocking without failing the round; criteria/answered failures count toward the 3x hard cap (round_cap_reached) requiring human resolution via decide answer --rounds N; spent FAIL budgets remain history and timed continuation requires current independent PASS.",
      }),
      cmd("certify receipt", "--goal GOAL [--subject SUBJECT]", "Print the transcript fingerprint the live receipt evidence record would accept (read-only)", {
        details: "SUBJECT defaults to the goal; refuses receipt_not_found.",
      }),
      cmd("certify trial", "", "Report the prose trial metrics for the first 15 goals against baselines"),
      cmd("envelope show", "[--goal G]", "Show the repository operating envelope (or default) and a goal's effective envelope"),
      cmd("envelope set", "--entry 'ENV-id|area|statement'... [--remove ENV-id]... --approved-by WHO", "Upsert or remove repository operating envelope entries"),
    ]),
    maintenance: Object.freeze([]),
  }),

  Object.freeze({
    id: "test",
    title: "Tests & registry",
    summary: "Configure runners, manage goal test registries, and execute tests",
    commands: Object.freeze([
      cmd("test configure", "[--pattern GLOB [--preset pytest|vitest|playwright] [--command TEMPLATE] [--coarse-command TEMPLATE] [--results node|tap|junit|exit] [--list-command TEMPLATE --list-format pytest-collect|vitest-json|playwright-json|gdd-list --comment '#'|//|--] | --pattern GLOB --remove | --pre-verify-name N --pre-verify-command CMD [--pre-verify-timeout-ms MS] | --remove-pre-verify N] --approved-by WHO", "Configure .gdd/tests.json or list scanned test files with no flags", {
        extraForms: [
          "test configure --pre-verify-name N --pre-verify-command CMD [--pre-verify-timeout-ms MS] --approved-by WHO",
          "test configure --remove-pre-verify N --approved-by WHO",
        ],
        details: "With no flags, writes nothing and lists scanned test files alongside configured entries and pre_verify. --pre-verify-* upserts or removes fast exit-code smoke checks (timeout_ms 1000..1800000, default 300000; suite placeholders like {files}/{junit} are refused).",
      }),
      cmd("test run", "--goal G [--mode targeted|coarse] [--rerun-failed] [--no-wait] [--dry-run]", "Run a goal's required tests (PENDING/FAIL entries for registry goals)", {
        details: "For a goal with a test registry, runs only its PENDING and FAIL entries and takes neither --mode nor --rerun-failed. For legacy pre-registry goals, coarse runs the whole configured suite.",
      }),
      cmd("test all", "[--goal G] [--path PREFIX]... [--rerun-failed] [--no-wait]", "Run the full test suite, log results, and update the goal's test registry", {
        details: "Clean runs automatically record input snapshots; --rerun-failed narrows a clean checkout to failed/affected tests from the newest whole-suite run (refusing --path). Queues on the machine's suite lock, or refuses suite_busy with --no-wait; updates the named goal's test registry, or that of the goal both active and checked out.",
      }),
      cmd("test registry", "<init|add|pending|remove|show> --goal G [...]", "Manage the required test registry for a goal", {
        subActions: [
          ["init --goal G (--test FILE::TITLE | --listed ID | --group PATTERN)... | --empty --reason R", "First fill of required tests; in-flight goals import what their newest run vouches for"],
          ["add --goal G (--test FILE::TITLE | --listed ID | --group PATTERN)...", "Require additional tests; each starts PENDING"],
          ["pending --goal G (--entry T-ID | --test FILE::TITLE)... --reason R", "Return a recorded passing result to PENDING"],
          ["remove --goal G (--entry T-ID | --test FILE::TITLE)... --reason R", "Remove a test from the requirement while keeping history"],
          ["show --goal G [--json]", "List required tests with status, source, last cause, reason, and cited run"],
        ],
        details: "--test takes FILE::TITLE for a literal source title, or FILE::#LINE and FILE::#LINE:COLUMN for a test whose own file computes its title.",
      }),
      cmd("test prune", "[--goal G] [--include-tracked] [--dry-run]", "Delete superseded test run records from disk; newest run and parents stay"),
      cmd("test-inputs", "", "Show built-in and repository runner cache folder patterns excluded from input snapshots"),
      cmd("test-inputs set", "[--add P]... [--remove P]... --approved-by WHO", "Add or remove repository test runner cache folder patterns"),
      cmd("test-paths", "", "Show built-in and repository test-file patterns (test files carry verifies:, never governs:)"),
      cmd("test-paths set", "[--add P]... [--remove P]... --approved-by WHO", "Add or remove repository test-file patterns"),
    ]),
    maintenance: Object.freeze([]),
  }),

  Object.freeze({
    id: "release",
    title: "Releases",
    summary: "Group goals, order dependencies, verify, deploy, and land releases",
    commands: Object.freeze([
      cmd("releases", "[--history] [--release REL]", "List in-flight releases with status, members, and suite verdict"),
      cmd("release create", "--name N --goal GOAL... [--slug S]", "Create a new release grouping of goals"),
      cmd("release add-goal", "--release REL --goal GOAL...", "Add goals to a planned release"),
      cmd("release order", "--release REL --goal B --after A [--remove]", "Order goal B after goal A within a release (written to B's stream alone)"),
      cmd("release status", "--release REL [--remote R] [--text]", "Show per-member status, claimant, checkout, next action, locks, and latest suite"),
      cmd("release verify", "--release REL --summary S [--reference R]... [--rerun-failed]", "Run pre_verify and the full suite at integration HEAD (--rerun-failed re-runs only failed tests)", {
        details: "Evaluates deterministic release preflight first. Unless --rerun-failed is given, runs configured pre_verify checks fail-fast under $GDD_HOME/suite.lock as Phase 1 before constraint restatements or full-suite entries, refusing pre_verify_failed on failure/timeout or full_run_wrong_commit if HEAD/working tree changed.",
      }),
      cmd("release ready", "--release REL", "Mark a verified release ready for deployment"),
      cmd("release deploy", "--release REL --approved-by WHO --record-deployment --reference R", "Deploy a ready release and record deployment evidence", {
        details: "release deploy --release --approved-by --record-deployment --reference is the form that deploys: --record-deployment records a deployment pass citing R on each grouped goal lacking current deployment evidence, and without it deploy refuses deployment_evidence_missing.",
      }),
      cmd("release land", "--release REL", "Verify member landing, integration, and checkout cleanup"),
      cmd("release accept", "--release REL [--approved-by WHO --reviewed sha256:… [--member-reviewed GOAL=sha256:…]...]", "Accept every unaccepted member of a deployed release", {
        details: "Without --approved-by prints every unaccepted member's Before you accept list and one digest and writes nothing; with it accepts every unaccepted member, refusing review_stale or outcome_unreviewed with none accepted.",
      }),
      cmd("release cancel", "--release REL", "Cancel a release grouping"),
    ]),
    maintenance: Object.freeze([]),
  }),

  Object.freeze({
    id: "models",
    title: "Models & worker runs",
    summary: "Configure role model ladders, providers, and dispatch agent rungs",
    commands: Object.freeze([
      cmd("models show", "", "Print .gdd/models.json"),
      cmd("models set", "--role R --rung RUNG... [--rotate I]... --approved-by WHO", "Replace a role's model ladder whole (tasker, coder, planner, advisor, certifier)", {
        details: "Each --rung takes 'provider model reasoning', 'served harness=codex|claude|copilot model=M format=openai|anthropic endpoint=URL [reasoning=L] [api_key_env=NAME] [probe=PATH|none]', or 'local model=M format=openai|anthropic endpoint=URL [reasoning=L] [api_key_env=NAME]'. A served rung points its harness at endpoint (closed pairs: codex+openai, claude+anthropic, copilot+either; endpoint is the base URL as written); local is the older form whose harness matches its format. --rotate names the rung index each round starts on in turn; omitting --rotate clears rotation.",
      }),
      cmd("models resolve", "--role R [--round N]", "Resolve a role's rungs in rotation order with reachability and command/probe details", {
        extraForms: [
          "models resolve --role R --launch-words --rung-index I [--round N] --prompt-file F [--workspace D]",
          "models resolve --role R --acp-description --rung-index I [--round N] [--workspace D]",
        ],
        details: "Reports each rung with reachable and command (resolved CLI on PATH, or gh copilot; protocol: \"acp\" on ACP-described rungs before command; for a served rung, local ones included and printed as provider served, its harness, reachable only when the harness resolves, its api_key_env variable is set, and GET of its probe URL lists the model — the probe URL is base_url plus probe, or /models for openai and /v1/models for anthropic, and probe=none sends nothing — else unreachable_reason; a reachable one carries harness, base_url, and probe_result). With --launch-words, prints the substituted launch words for CLI described rung index I one per line (refusing protocol: \"acp\" rungs with invalid_value). With --acp-description, prints the stored ACP provider JSON for protocol: \"acp\" rung index I. Writes nothing.",
      }),
      cmd("models provider", "<add|remove|show> [...]", "Manage described external model providers in .gdd/models.json", {
        subActions: [
          ["add --file F --approved-by WHO", "Store or replace the provider description in JSON file F under providers in .gdd/models.json"],
          ["remove --name N --approved-by WHO", "Drop described provider N; refuses invalid_value while a rung names it"],
          ["show", "List built-in providers and described providers"],
        ],
        details: "models provider add reads JSON file F in either discriminated form: CLI (protocol omitted or \"cli\": command, launch words holding {model}, {prompt}, {permissions}, {reasoning}, {workspace} and optional {api_key_env}, permissions { read_only, workspace_write }, reasoning 7-level map, usage in claude|codex|grok|none, optional api_key_env) or ACP (protocol: \"acp\", command, optional args, permissions { read_only: \"plan\"|\"deny-all\"|null, workspace_write: \"accept-edits\"|\"allow-all\" }, optional config_options { model, reasoning, mode }, usage in acp|claude|codex|grok|gemini|none, optional api_key_env). read_only null refuses read-only and certifier placement; unknown or mismatched protocol fields refuse invalid_value.",
      }),
      cmd("run", "--role R [--goal G] [--node N] [--round K] [--timeout S] [--dry-run]", "Launch the first reachable rung of role R's ladder for a goal node or plan review", {
        extraForms: [
          "run --role advisor --plan P [--recheck FILE] [--round K] [--timeout S] [--dry-run]",
        ],
        details: "Hands the rung the role's instructions, status, next, and node; Codex runs workspace-write in gdd run while non-coder Claude, Gemini (agy acp), Grok (grok agent --no-leader stdio), Copilot, and described protocol: \"acp\" providers use read-only modes/allow-lists. Falls through to the next rung on non-zero exit or timeout, killing the process group; writes output under .gdd/runs/ and appends run.started/run.finished. --dry-run prints the rung and command line without writing. With --role advisor --plan P, runs an independent plan review with a closed report (no goal events or certification); --recheck FILE carries prior findings.",
      }),
      cmd("run recover", "--goal G --start-event EVT-NNNNNN --run-dir PATH (--dry-run | --approved-by WHO)", "Archive an interrupted goal worker's output and record the interruption", {
        details: "Preview (--dry-run) writes nothing; retrying the same goal, start event, and path finishes an interrupted recovery; never seals output, finishes the run, or credits a test.",
      }),
    ]),
    maintenance: Object.freeze([]),
  }),

  Object.freeze({
    id: "session",
    title: "Sessions & checkpoints",
    summary: "Manage durable human-agreed coordinating stretches and checkpoints",
    commands: Object.freeze([
      cmd("checkpoint configure", "[--interval-seconds N] --approved-by WHO", "Set repository checkpoint interval in positive whole seconds (default 4 hours)"),
      cmd("session start", "[--goal G] [--interval-seconds N] --approved-by WHO", "Start a durable human-agreed repository stretch, including before the first goal"),
      cmd("session status", "--session S", "Read elapsed wall time minus human waits, remaining time, and deadline"),
      cmd("session report", "--session S [--full]", "Print checkpoint digest and full-record links; due report waits without continuation"),
      cmd("session resume", "--session S [--interval-seconds N] --approved-by WHO", "Extend a running stretch or continue a due/recovery stretch (replay does not restart time)"),
      cmd("session reconcile", "--select S --from REF... [--select-from REF] [--approved-by WHO]", "Keep merged session histories and continue under the chosen session (grants no time)", {
        details: "One session whose branches differ only by replayable events or verified autonomous continuations replays with no person under the clock-conservative base; different sessions or human/conflicting forks continue under the side a person names with --approved-by.",
      }),
      cmd("session continue", "--session S --actor A", "Start the next stretch after the continuation report when nothing waits on a person"),
      cmd("session compact", "[--dry-run]", "Reduce stored session report results in .gdd/sessions/events.jsonl to bounded form"),
    ]),
    maintenance: Object.freeze([]),
  }),

  Object.freeze({
    id: "usage",
    title: "Usage, prices & cost",
    summary: "Record token usage, manage model prices, and inspect goal cost sheets",
    commands: Object.freeze([
      cmd("usage record", "--goal G|--plan P|--idea I --provider P --model M --started T --ended T --tokens 'type=count'... [--role R] [--reasoning L] [--subject NODE] [--round N] [--turns N] [--tool-uses N]", "Record one content-addressed token usage entry (source reported)"),
      cmd("usage read", "--provider claude|codex|grok|gemini --transcript FILE [--goal G|--plan P|--idea I] [--role R] [--subject NODE] [--round N]", "Read and record usage from a provider's finished session file (no text, no path)"),
      cmd("usage backfill", "--since YYYY-MM-DD [--goal G] [--session-root DIR] [--codex-root DIR] [--grok-root DIR] [--dry-run]", "Backfill repository token usage or repair only goal G", {
        details: "Reports scope and exact mutations; --dry-run previews without writing.",
      }),
      cmd("prices", "", "Show the token price table and any unpriced provider/model/type in the usage ledger"),
      cmd("prices set", "--provider P --model M --type T --per-million N --currency CUR --effective YYYY-MM-DD --approved-by WHO", "Append a dated token price entry (built-in or custom described provider name)"),
      cmd("cost", "[--goal ID | --release R | --all] [--text]", "Show time, tokens, and dollars for a goal, release, or all goals", {
        details: "Records this repository's newer session files first and appends no goal event; --release and --all show one row per goal plus totals; marks unknown where there is no source.",
      }),
    ]),
    maintenance: Object.freeze([]),
  }),

  Object.freeze({
    id: "admin",
    title: "Admin, surfaces & distribution",
    summary: "Initialize, install, package, verify surfaces/hooks/quality, and serve MCP",
    commands: Object.freeze([
      cmd("init", "", "Create .gdd directories, context.json, and the default models.json ladder"),
      cmd("install", "--target DIR [--from ZIP]", "Copy the GDD bundle into another repository", {
        details: "With no .gdd/tests.json, writes one results:exit entry per stack detected at the target root, approved by the actor.",
      }),
      cmd("package", "[--output PATH] [--version MAJOR.MINOR.PATCH]", "Write dist/GDD.zip from this process-source repository", {
        details: "Runs pre-package static lexical-scope and relative ESM export integrity checks on bundled .mjs modules (refusing bundle_integrity_failed before version checks or output writes); --version is refused when it under-states the contract change since dist/release.json.",
      }),
      cmd("version", "", "Show this bundle's identity: version, source commit, and content digest (read-only)"),
      cmd("repo", "", "Report process_source or adopter from the root .gdd-source.json marker"),
      cmd("contract", "[--write]", "Print the machine-readable contract (--write updates manifests/contract.json)"),
      cmd("surfaces build", "[--install-root DIR]", "Render every client surface from interfaces/"),
      cmd("surfaces check", "[--install-root DIR]", "Report client surfaces that drifted from interfaces/"),
      cmd("agents list", "", "List the agents this process ships"),
      cmd("agents eject", "--agent NAME", "Copy a shipped agent to agents/ to customize it"),
      cmd("hooks install", "", "Install pre-merge-commit, pre-commit, and pre-push hooks running close-check", {
        details: "Chains a pre-push hook gdd did not write; refuses hook_exists over any other existing hook.",
      }),
      cmd("hooks run", "--hook pre-merge-commit|pre-commit|pre-push [--remote R]", "Run close-check on each goal branch a merge into main or push of main brings in"),
      cmd("quality", "[--range A..B]", "Run one ripwire --quality-delta comparison", {
        details: "Controller goal files and frozen review evidence are printed and marked outside the gate and do not exit 2; a product row exits 2; when ripwire is absent the comparison did not run and the command exits 0.",
      }),
      cmd("mcp", "", "Serve commands as Model Context Protocol tools over stdio", {
        details: "One tool per command except those requiring --approved-by; each call runs the command with --json in this workspace and returns its result or refusal unchanged; no tool accepts --approved-by or --manual.",
      }),
      cmd("survey", "--workspace DIR... [--json]", "Read other GDD workspaces on this machine (read-only)"),
      cmd("cleanup", "", "Read-only branch, worktree, and stash ownership, merge, and 14-day staleness report"),
      cmd("reconcile", "--all [--dry-run] [--json] [--text]", "Auto-merge additive .gdd conflicts across goals, behaviors, outcomes, and sessions", {
        details: "Sweeps goals, behaviors, outcomes, and sessions in controller-safe order without --approved-by; refuses reconcile_needs_selection with exact per-file recovery commands on substantive divergence.",
      }),
      cmd("bug report", "--title T --description D [--repro R] [--evidence-file F] [--include-status] [--severity S] [--reporter R] [--idempotency-key K] | --stdin-json", "Submit a locally secret-scrubbed GDD process defect report to the intake API", {
        details: "Works out of the box with zero key setup (anonymous rate-limited intake), or set optional GDD_BUG_API_KEY / ~/.config/gdd/config.json for customer-attributed tracking. Auto-collects gdd_version and environment (os, node, git_dirty), scrubs secrets locally before egress, and supports --dry-run inspection (fallback: gdd-bugs@agentmail.to).",
      }),
    ]),
    maintenance: Object.freeze([
      cmd("render", "", "Rewrite every goal.md and idea.md projection from canonical state", { maintenance: true }),
      cmd("fingerprint", "--subject NODE", "Compute the content fingerprint of a graph node", { maintenance: true }),
      cmd("migrate digests", "[--goal G] [--dry-run]", "Inspect stored declarations_digest values against HEAD (read-only)", { maintenance: true }),
      cmd("migrate seal", "[--source-root PATH]", "Seal legacy migration records", { maintenance: true }),
    ]),
  }),
]);

// governs: none
export const HELP_GROUP_IDS = Object.freeze(HELP_GROUPS.map((g) => g.id));

// governs: none
const HELP_GROUPS_BY_ID = Object.freeze(Object.fromEntries(HELP_GROUPS.map((g) => [g.id, g])));

// governs: none
const HELP_COMMANDS_BY_NAME = Object.freeze(Object.fromEntries(
  HELP_GROUPS.flatMap((g) => [...g.commands, ...g.maintenance].map((c) => [c.name, { ...c, group: g.id, groupTitle: g.title }])),
));

/**
 * Deterministic word wrap to at most `width` columns.
 * Long unbroken tokens are placed on their own indented line rather than broken mid-token.
 */
// governs: none
function wrapText(text, width = MAX_COL, firstIndent = "", nextIndent = firstIndent) {
  const words = String(text ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let indent = firstIndent;
  let line = "";
  for (const word of words) {
    if (!line) {
      line = indent + word;
      continue;
    }
    if (line.length + 1 + word.length <= width) {
      line += ` ${word}`;
    } else {
      lines.push(line);
      indent = nextIndent;
      line = indent + word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Render an aligned two-column list where every summary starts at `maxLabel + 2`,
 * wrapping continuation lines to `MAX_COL` at that same summary column.
 */
// governs: none
function renderAlignedList(rows, indent = "  ", maxWidth = MAX_COL) {
  if (!rows.length) return [];
  const maxLabel = Math.max(...rows.map(([label]) => label.length));
  const summaryCol = Math.min(indent.length + maxLabel + 2, Math.floor(maxWidth / 2));
  const contIndent = " ".repeat(summaryCol);
  const lines = [];
  for (const [label, desc] of rows) {
    const prefix = `${indent}${label}`;
    const gap = Math.max(2, summaryCol - prefix.length);
    const first = `${prefix}${" ".repeat(gap)}`;
    if (!desc) {
      lines.push(prefix);
      continue;
    }
    if (first.length + desc.length <= maxWidth) {
      lines.push(`${first}${desc}`);
    } else if (first.length >= maxWidth - 16) {
      lines.push(prefix);
      lines.push(...wrapText(desc, maxWidth, `${indent}  `, `${indent}  `));
    } else {
      lines.push(...wrapText(desc, maxWidth, first, contIndent));
    }
  }
  return lines;
}

/**
 * Levenshtein edit distance for unknown-topic suggestions.
 */
// governs: none
function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

/**
 * Return up to 3 closest valid help topics (groups, aliases, global, or registered commands).
 */
// governs: B-fa2ad83d
export function closestHelpTopics(topic, commandSet, limit = 3) {
  const query = String(topic ?? "").trim().toLowerCase();
  const candidates = new Set(["global", ...HELP_GROUP_IDS, ...Object.keys(HELP_PREFIX_ALIASES), ...commandSet]);
  const scored = [...candidates].map((cand) => {
    const lc = cand.toLowerCase();
    let score = editDistance(query, lc);
    if (lc.startsWith(query) || query.startsWith(lc)) score -= 1.5;
    else if (lc.includes(query) || query.includes(lc)) score -= 0.75;
    return { cand, score };
  });
  scored.sort((a, b) => a.score - b.score || a.cand.localeCompare(b.cand));
  return scored.slice(0, limit).map((s) => s.cand);
}

/**
 * Closed-form topic resolution for help operands (after stripping --help/-h and flags).
 */
// governs: B-fa2ad83d
export function resolveHelpTopic(positional, commandSet) {
  const tokens = Array.isArray(positional) ? positional : [];
  if (!tokens.length) return { kind: "overview" };
  if (tokens.length === 1 && tokens[0] === "global") return { kind: "global" };
  const twoWord = tokens.slice(0, 2).join(" ");
  if (tokens.length >= 2 && commandSet.has(twoWord)) return { kind: "command", target: twoWord };
  if (commandSet.has(tokens[0])) return { kind: "command", target: tokens[0] };
  if (tokens.length === 1) {
    if (Object.hasOwn(HELP_GROUPS_BY_ID, tokens[0])) return { kind: "group", target: tokens[0] };
    if (Object.hasOwn(HELP_PREFIX_ALIASES, tokens[0])) return { kind: "group", target: HELP_PREFIX_ALIASES[tokens[0]] };
  }
  const topic = tokens.join(" ");
  return {
    kind: "unknown",
    topic,
    suggestions: closestHelpTopics(topic, commandSet),
    groups: [...HELP_GROUP_IDS],
  };
}

/**
 * Render the concise overview printed by bare `gdd`, `gdd help`, `gdd --help`, and `gdd -h`.
 * Strictly <=42 lines and <=100 columns per line.
 */
// governs: B-782a46ed, B-cded3c78, B-fa2ad83d, B-a13b5c99
export function renderHelpOverview() {
  const groupRows = HELP_GROUPS.map((g) => [g.id, g.summary]);
  const lines = [
    ...HELP_HEADER_LINES,
    "",
    "Everyday reads",
    ...renderAlignedList(EVERYDAY_READS),
    "",
    "Command groups",
    ...renderAlignedList(groupRows),
    "",
    "Drill down: gdd help <group> | gdd help <command> (or gdd <command> --help)",
    "Global flags & identifiers: gdd help global",
    "Full reference: gdd help --all | Machine-readable registry: gdd help --json",
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * Render aligned command summaries for a single domain group, with Maintenance / legacy separated.
 */
// governs: B-fa2ad83d, B-a13b5c99
export function renderHelpGroup(groupId) {
  const group = HELP_GROUPS_BY_ID[groupId];
  if (!group) return null;
  const lines = [
    ...wrapText(`gdd ${group.id} — ${group.title}: ${group.summary}`, MAX_COL, "", "  "),
    "",
    ...renderAlignedList(group.commands.map((c) => [c.name, c.summary])),
  ];
  if (group.maintenance.length) {
    lines.push("", "Maintenance / legacy");
    lines.push(...renderAlignedList(group.maintenance.map((c) => [c.name, c.summary])));
  }
  if (group.seeAlso) {
    lines.push("");
    lines.push(...wrapText(`See also: ${group.seeAlso}`, MAX_COL, "", "  "));
  }
  lines.push("", "Run 'gdd help <command>' for flags and full usage.");
  return `${lines.join("\n")}\n`;
}

/**
 * Render structured, <=100-column wrapped help for a single registered command.
 * Line 1 is literally `Usage: gdd <command>` (B-fa2ad83d / help-flags.test.mjs).
 */
// governs: B-fa2ad83d, B-79f99dc2, B-f959e8e7, B-a13b5c99
export function renderHelpCommand(name, contract) {
  const entry = HELP_COMMANDS_BY_NAME[name];
  const flagsObj = contract?.commands?.[name]?.flags ?? {};
  const flagNames = Object.keys(flagsObj).sort();
  const lines = [`Usage: gdd ${name}`, ""];
  const primary = entry?.synopsis ? `${name} ${entry.synopsis}` : name;
  lines.push(...wrapText(primary, MAX_COL, "  ", "    "));
  if (entry?.extraForms?.length) {
    for (const form of entry.extraForms) {
      lines.push(...wrapText(form, MAX_COL, "  ", "    "));
    }
  }
  if (entry?.summary) {
    lines.push("", ...wrapText(`Summary: ${entry.summary}`, MAX_COL, "", "  "));
  }
  if (entry?.details) {
    lines.push("", ...wrapText(`Details: ${entry.details}`, MAX_COL, "", "  "));
  }
  if (entry?.subActions?.length) {
    lines.push("", "Sub-actions:");
    for (const [syntax, desc] of entry.subActions) {
      lines.push(...wrapText(`${syntax} — ${desc}`, MAX_COL, "  ", "    "));
    }
  }
  if (flagNames.length) {
    lines.push("", "Flags:");
    for (const flag of flagNames) {
      const note = entry?.flagNotes?.[flag];
      const text = note ? `--${flag}  ${note}` : `--${flag}`;
      lines.push(...wrapText(text, MAX_COL, "  ", "    "));
    }
  }
  const seeAlso = [];
  if (Object.hasOwn(STANDALONE_PLURAL_GROUPS, name)) {
    seeAlso.push(`gdd help ${STANDALONE_PLURAL_GROUPS[name]}`);
  } else if (entry?.group) {
    seeAlso.push(`gdd help ${entry.group}`);
  }
  seeAlso.push("gdd help global");
  lines.push("", `See also: ${seeAlso.join(" | ")}`);
  return `${lines.join("\n")}\n`;
}

/**
 * Render `gdd help global` directly from the live contract's `global_flags` plus identifier rules.
 */
// governs: B-fa2ad83d, B-a13b5c99
export function renderHelpGlobal(contract) {
  const globalFlags = contract?.global_flags ?? {};
  const ordered = [
    ...GLOBAL_FLAG_ORDER.filter((f) => Object.hasOwn(globalFlags, f)),
    ...Object.keys(globalFlags).filter((f) => !GLOBAL_FLAG_ORDER.includes(f)).sort(),
  ];
  const rows = ordered.map((f) => [`--${f}`, GLOBAL_FLAG_NOTES[f] ?? `${globalFlags[f]?.kind ?? "flag"} flag`]);
  const lines = [
    "Global flags",
    ...renderAlignedList(rows),
    "",
    "Identifiers",
    ...wrapText(IDENTIFIERS_PROSE, MAX_COL, "  ", "  "),
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * Render `gdd help --all`: full formatted grouped catalog covering every registered command once.
 * Continuation lines use 4-space indentation so line-level table parsers (`^  [a-z]...`) read only command entries.
 */
// governs: B-782a46ed, B-cded3c78, B-e998c944, B-fa2ad83d
export function renderHelpAll(contract) {
  const lines = [
    ...HELP_HEADER_LINES,
    "       node gdd.mjs help --json          every command name, from the live registry",
    "",
  ];
  for (const group of HELP_GROUPS) {
    lines.push(`${group.title} (${group.id})`);
    for (const c of group.commands) {
      const head = c.synopsis ? `${c.name} ${c.synopsis}` : c.name;
      lines.push(...wrapText(`${head} — ${c.summary}`, MAX_COL, "  ", "    "));
    }
    if (group.maintenance.length) {
      lines.push(`  Maintenance / legacy (${group.id})`);
      for (const c of group.maintenance) {
        const head = c.synopsis ? `${c.name} ${c.synopsis}` : c.name;
        lines.push(...wrapText(`${head} — ${c.summary}`, MAX_COL, "  ", "    "));
      }
    }
    lines.push("");
  }
  lines.push(renderHelpGlobal(contract).trimEnd());
  return `${lines.join("\n")}\n`;
}

/**
 * Read `--json` and `--all` boolean flags from `parseArgs(...).flags`, matching
 * controller `bool()` semantics (`--flag`, `--flag=true`, `--flag --flag=false`)
 * without exposing help-only `--all` as a global flag in contract derivation.
 */
// governs: B-fa2ad83d
export function helpModeFlags(flags) {
  let json = false;
  let all = false;
  for (const [key, values] of flags) {
    const last = Array.isArray(values) ? values[values.length - 1] : values;
    const on = last !== "false";
    if (key === "json") json = on;
    else if (key === "all") all = on;
  }
  return { json, all };
}

/**
 * Render one unbroken line per registered command for `mcpTools()` descriptions
 * so `helpLine()` never truncates a wrapped synopsis mid-line.
 */
// governs: B-42eaa03c
export function renderHelpLinesForMcp() {
  const lines = [];
  for (const group of HELP_GROUPS) {
    for (const c of [...group.commands, ...group.maintenance]) {
      const head = c.synopsis ? `${c.name} ${c.synopsis}` : c.name;
      lines.push(`  ${head}   ${c.summary}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
