<!-- Process designer: Rodney Willis -->
# Goal Close Procedure

Before running it, state whether the outcome as written actually landed. The audit computes whether the criteria hold; it cannot tell whether they were the right criteria. If every criterion passes and the outcome plainly did not land, say so and repair the criteria rather than closing — see `controller/completion-policy.md`.

```bash
./gdd goal close --actor "<who>" \
  --changed src/auth/login.ts \
  --unaffected 'B-7f3a91c4|login only changed its logging; the redirect this behavior governs was not read' \
  --statement-read 'B-2c41d0e9|login still redirects to the page asked for, as the sentence says'
```

The controller runs every applicable completion predicate first and refuses with `completion_not_satisfied` unless all of them pass, listing each failure. There is no bypass flag for them. The goal test requirement, judged after them, is the one gate a person may waive, for this close only — see **A person's waiver of the goal test requirement** below. Two of those predicates depend on how the goal was started, not on risk: a goal stamped `certification_required` (any goal not started with `--legacy-source`) needs current, passing `certification`-kind evidence — see `.gdd-controller/controller/certification-procedure.md`, `./gdd certify brief --help`, and `./gdd certify run --help`; a goal owing any behaviour on the union of its `resolves` list — its `--from-defect` root, any `--resolves` named alongside it, or a defect-rooted plan's inherited `> Resolves:` set — **and** its own `origin.defect_behavior_id`, needs every one of them retired, or active with `.defect` cleared, naming every one still owed in a single refusal. The union with `origin` is unconditional, taken every time rather than only when `resolves` is empty — a `--from-defect` root withdrawn from `resolves` with `goal amend --withdraw-resolves` is still owed through `origin`, which that command cannot touch.

<!-- governs: B-79f99dc2 -->
Before those checks it judges the committed HEAD. A changed path outside `.gdd/` that differs from HEAD refuses `head_not_committed`. A goal certified at a different head refuses `certification_head_mismatch` when that head differs from HEAD by any path in the workspace outside its `.gdd/` or cannot be compared (`details` names `certified_head`, `closing_head` and `evidence_id`): certify the current head again. A commit keeps the certification when it changes only `.gdd/` records or whole lines holding nothing but a `// governs:` or `// verifies:` comment in `.js`, `.mjs`, `.cjs`, `.ts`, `.mts` and `.cts` files; any other change to the code (a `.tsx` file, an added or deleted file, an edit to an anchor's own line, or a file the reader cannot parse) needs certifying again. `status`, `next` and `close-check` state this rule and name the paths that make a certification stale. `work done --changed` runs the close's own checks when the work is recorded: it refuses `statement_unread` for a behavior whose statement you have not read against the change, and `declaration_unclassified` for a changed declaration with no `governs:`/`verifies:`. Answer `statement_unread` with `--statement-read '<behavior-ref>|<what you read and why it still holds>'`, on that `work done` or an earlier one; the judgement is honored at `goal close` without repeating it. A behavior this goal captured, amended or retires is exempt from `statement_unread`. Before it invokes a reviewer, `certify run` on a goal runs the gates `goal close` would refuse on first (the test registry and the behavior checks), each refusing with the code `close` gives, so a goal that could not close is never sent to a certifier. A head that moved by controller state alone, or by such anchor-only comment lines, closes and records those paths as `certification_head_advanced` on `goal.satisfied`; manual evidence recorded before `manual_head_commit` existed closes and is named as `certification_head_unbound`.

It then enforces the catalog checks, in order:

- **A readable catalog**: with a non-empty changed set, every behavior record must parse. One that does not refuses `behavior_state_unreadable`, naming the file — the anchor, overlap and delta checks all ask what the catalog says about the changed paths, and none can answer over a record it cannot read. Repair the file (a merge conflict is the usual cause) and close again. No changed paths means the check does not apply.
- **Anchors and classification**: for a changed path the splitter can read (`.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`), every changed declaration outside a test file must state `// governs: B-…` or `// governs: none`, a changed test file must carry no `governs:` comment at all (`governs_in_test_file`: its cases carry `// verifies:` and its helpers nothing), and every behavior this goal captured or amended must carry an anchor, or a recorded `file_grain` reason, over every path it `applies_to`. Six refusals, none taking `--approved-by`: `governs_in_test_file`, `anchor_malformed` (a `governs:`/`verifies:` comment does not match the grammar), `anchor_unknown_behavior` (names an id that does not exist), `anchor_retired_behavior` (names a retired behavior), `declaration_unclassified` (a changed declaration states neither `governs` nor `verifies`, named with its file and line), `behavior_unanchored` (a behavior this goal wrote has no anchor over one of its paths). See `.gdd-controller/controller/file-grain-behaviors.md` for the anchor grammar and where an anchor belongs, and use `behavior capture --file-grain '<path>|<why>'` / `behavior amend --file-grain` for a rule no single declaration owns.
- **A behavior whose code is gone**: `behavior_subject_lost` refuses when an active behavior had a `// governs:` anchor outside test files, in one of the changed paths, at the goal's `base_commit`, and no `// governs:` anchor outside test files names it anywhere in the working tree now — its implementation is gone and only the tests that verify it remain, so it cannot close as preserved. `details.behaviors` names each one with its statement and the paths it was lost from. Remedies: re-anchor it with `// governs:` on the declaration that now decides it, or retire it (`goal amend --retires`, then `behavior remove`). A behavior with no such anchor at the base commit — file grain, or never anchored — is never asked. `work done` runs the same check first and writes nothing when it refuses. No `--approved-by`.
- **`--retires`**: every behavior this goal promised to retire must actually be `retired`.
- **Overlap, narrowed to what the change reached**: for each `--changed` path or `source_change` node the splitter can read, the question is the behaviors an affected declaration governs — the declaration itself changed, or it uses or is directly called by one that did — plus any behavior with no anchor anywhere in the file, plus any behavior with a `file_grain` reason for that path. A path the splitter cannot read (`.jsx`/`.tsx`, no readable base commit, a header or nameless-declaration change, a split failure) falls back to asking about everything filed against the whole file, and the event records which. Every behavior in that question must be preserved with passing evidence, retired, waived with `--unaffected`, or established or amended by this closing goal. A behavior a tracked test verifies (`// verifies:`) is preserved only by a passing controller-run `gdd test run --goal G` at the closing commit that executed that test; evidence you recorded yourself does not preserve it. Unaddressed overlap is `behavior_overlap_unaddressed`, and each `details.unaddressed[]` entry carries a `reason` saying what to fix: `waiver_too_short`, `waiver_unverified` (run the goal's tests so they pass the waived behavior), `open_defect`, `superseded` (a newer fail, or the pass was withdrawn), `stale` (the pass no longer speaks for the constraint as it reads now), `self_graded` (run the goal's tests), or `absent` (no passing evidence at all). No changed paths means the overlap check does not apply.
- **Answer per outcome before per behavior**: `--unaffected-outcome '<outcome-ref>|<why>'` answers every overlapping behavior that supports or protects that outcome, except one that also supports an outcome the goal names (`outcome_waived_but_delivered` refuses waiving one the goal names). It is weighed after every other disposition and recorded on `goal.satisfied` as `unaffected_outcomes`; one that answered nothing is reported as `unaffected_outcomes_unused`. In an outcome-enabled repository close refuses `behavior_outcome_unlinked` for a behavior this goal captured or amended that names no outcome, and a plan's Outcome delta Change entry the goal did not reword with `outcome amend --goal` is a difference to state with `--deviation`.
- **Statement readings**: `statement_unread`: after the overlap check, every behavior in the question whose own `// governs:` anchor sits on a declaration outside test files that the goal changed is owed a written judgement that its statement still describes that declaration, given on `goal close` as `--statement-read '<behavior-ref>|<judgement>'`, one per behavior. A judgement under twenty characters refuses `statement_read_unjustified`; say why the sentence is still true of the code as changed, not that tests pass. Behaviors the goal captured, amended or retires are exempt, because the goal wrote or ended their sentence, and a behavior the change only reached, or matched at file grain, owes none. `work done` also takes `--statement-read`, and a judgement recorded there is honored here (see above). `gdd next` names each behavior still owed under `statement_reads_owed` beside `close_goal`, so pass every judgement on the first close rather than after a refusal; they are recorded on `goal.satisfied` and the close-attempt record.
- **A waiver states its reason**: `--unaffected` takes `'<behavior-ref>|<why>'`. The reference half resolves on a fragment like every other identifier; the reason half must be at least twenty characters after trimming. A shorter one is not credited: the behavior is listed with reason `waiver_too_short` beside the others still to fix, or, when nothing else about it is undisposed, close refuses `unaffected_unjustified`. Say what about the change left this behavior alone — a bare id asserts it and shows nothing. Each waiver reaches the `goal.satisfied` event as `{ behavior_id, why }`. A waiver of a behavior a tracked test verifies is credited only when the goal's newest controller-run `gdd test run --goal G` at the closing commit passed that behavior; otherwise the behavior is listed with reason `waiver_unverified`. A waiver of a behavior no test verifies is credited and marked unverified in the close-attempt record, the `goal.satisfied` event (`unverified_waivers`) and the certification brief.
- **Delta**: a goal with a non-empty changed set must also have captured a behavior with `--goal`, amended one with `--goal`, or retired one it promised to. None of the three is `no_behavior_delta`, naming the changed paths. `--unaffected` is not a delta — a waiver says a behavior was not involved, which is the absence of a statement about what changed. This is the check that reaches code no behavior governs yet, which overlap cannot see. No changed paths means the delta check does not apply.

On a refusal, report exactly which predicates or behaviors failed, with each behavior's reason, then return to `gdd next`.

Every attempt that resolves a goal — permitted, refused or `--dry-run` — writes a small record under `.gdd/close-attempts/` (its path is `attempt_record` in the result or the refusal's details) without touching the goal's own files. Commit it with the branch like other `.gdd/` state; an uncommitted record does not make the next close refuse `targeted_run_stale`. `./gdd close-attempts [--goal G] [--since T]` lists them oldest first. See the command contract's Close-attempt records section.

The `goal.satisfied` event, and `goal.md`'s Governing behaviors section, record which grain each changed path used — narrowed (with the declarations affected) or per-file (with the reason) — beside the waivers, so the next reader sees why the question was as large or as small as it was.

Run `./gdd audit --goal <goal-id>` beforehand to see the same result without attempting the close.

<!-- governs: B-48bb2bf9, B-64c869dd -->
## Required goal test evidence and unsupported runners

A goal with `test_registry_required: true`, which every new goal has, closes on its test registry instead of the rule in the rest of this section. Every active entry must be `PASS`, its cited run authenticated, and its test unchanged at `HEAD`; a later commit to the code it protects does not reset the pass, so return a test your change affects with `test registry pending`. Passes from different commits, or from a dirty tree whose test bytes `HEAD` holds, are accepted with no new run and no clean checkout for this gate. It refuses, in order, `registry_missing` (`gdd test registry init --goal <goal-id>`, with `--empty --reason` when no test applies), `registry_unreadable`, `tests_pending` and `tests_failed` (`gdd test run --goal <goal-id>`), `test_run_unreadable`, and `registry_stale` (`gdd test registry pending --entry <T-id> --reason <why>`, then the run). A runner that can only run the whole suite refuses `registry_run_requires_human`: a person runs `gdd test all --goal <goal-id>`. Before you accept opens with the counts, then a warning naming each exit-only pass, then an empty registry's reason, then each pass a person's whole-suite run supplied. See `Goal test registry` in `command-contract.md`.

Goals stamped `targeted_run_required: true`, including already stranded goals, need current controller-run goal test evidence until `test registry init` migrates them. Commit source, configuration and behavior changes before the final run. Use `./gdd test run --goal <goal-id> --dry-run` to preview targeted selection, then `./gdd test run --goal <goal-id>` for supported Node startup. A dry run supplies no passing evidence.

pytest, vitest and Playwright get targeted runs through a list entry: a person configures `./gdd test configure --pattern 'backend/tests/**/test_*.py' --preset pytest --approved-by WHO` (or `--preset vitest`, `--preset playwright`), which stores the runner's own list command, its output format, the comment marker its `verifies:` anchors use (`# verifies: B-…` above a pytest `def`, `// verifies: B-…` above a vitest or Playwright `test(`), JUnit results and a command running only the selected ids. Any single field can be overridden with `--list-command`, `--list-format`, `--comment` or `--command`. A listed test whose definition the controller cannot find exactly once is reported under `untraced_skipped` and never selected; a list command that fails or prints output its format does not accept refuses `test_selection_unavailable`, and the coarse route below still runs. See `command-contract.md` for the list formats and refusals.

A Node test file whose registrations the controller cannot prove (an unresolved module load, an unsupported registration form, or effects its analysis cannot account for) no longer refuses targeted selection for every goal. When the goal changed the file, a scanned registration in it is selected, or its own text names a reached behavior, it is listed under `whole_files` and runs whole, without a name filter: every test it reports must complete without failing, and each selected registration must still be observed passing. A proved file holding a selected test beside unselected ones that a title filter cannot isolate (nested registrations, or computed or repeated titles) also runs whole, listed under `whole_files` with `proved: true`. Any other unproved file is listed under `unproved_skipped` with its first reason, never dropped silently; the release full run still runs it.

When configured startup or the actual goal registration selection cannot be proved, use the explicit whole configured suite route:

```bash
./gdd test run --goal <goal-id> --mode coarse --dry-run
./gdd test run --goal <goal-id> --mode coarse
```

This supports unsupported startup forms such as Vitest/npm-workspace, Jest and Playwright without changing `.gdd/tests.json` or claiming targeted coverage. For native project discovery, a person can configure `./gdd test configure --pattern GLOB --coarse-command "npm test" --approved-by WHO`. This stores `coarse_command`, used by `test all` and goal coarse mode without injecting file/name filters; updating only this field preserves an existing targeted command and results mode. Whole-suite-only entries are allowed and refuse targeted selection. Native TAP/JUnit commands run once for the whole group, and JUnit still requires `{junit}`. Without a native command, coarse mode retains absolute, shell-quoted file arguments so workspace runners can change directory. Never remove placeholders or infer native command semantics automatically. Every configured command needs a nonempty file scope and must pass; missing goal bases and changed unconfigured executable test files refuse. Other unconfigured discoveries remain disclosed; inspect them rather than claiming they passed. Authenticated Node startup also qualifies when actual goal registration selection or command isolation refuses `test_selection_unavailable`; coarse mode runs the whole configured suite without claiming that source analysis succeeded. Fully provable Node goals refuse `coarse_run_unnecessary` and still require targeted selection. Other refusals, including malformed anchors, propagate. Neither goal mode accepts `--path`.

Both modes create controller-owned `test_run` evidence and authenticated run records. Coarse exit-only results establish a group verdict, never per-case passes; malformed/incomplete reports and command failures still fail. A standalone `test all` run or manually recorded test pass cannot replace goal evidence. Close requires the newest admissible verified goal run, matching authenticated run/evidence fingerprints, the closing commit, current scope and a clean run and checkout. Exact validated controller bookkeeping is exempt from dirtiness; product, configuration and behavior changes are not. Unknown, missing or altered records refuse `test_run_unreadable`; stale or dirty runs refuse `targeted_run_stale`; current failed runs refuse `targeted_run_failed`. An older pass cannot hide a newer failure.

After upgrading an affected repository, keep its existing goal and test requirement. Preview coarse mode, resolve any configuration or scope refusal, commit relevant changes, and execute a fresh run. Historical receipts lacking authenticated fingerprints also need a fresh run. Re-run after any source, configuration or commit change. Preserve certification and all other completion requirements, then audit and close normally; this route clears only the test gate. Legacy imports and older snapshots without the requirement keep their prior close contract.

<!-- governs: B-48bb2bf9, B-2f5b07fa -->
### A person's waiver of the goal test requirement

When a person decides a goal should close even though its goal tests are not proved, they say so on the close itself:

```bash
./gdd goal close --changed src/auth/login.ts \
  --waive-test-run "the vitest workspace cannot start on this machine; CI ran the suite on the PR" \
  --approved-by "<person>"
```

Supply `--approved-by` only when a person actually decided this. An agent never waives on its own judgement, and an autonomous grant does not cover it.

What it covers is the goal test requirement of this one close, under whichever gate the goal is under. On a registry goal that is `registry_missing`, `tests_pending`, `tests_failed`, `test_run_unreadable` and `registry_stale`, all named together, each with the registry entries it passed over. On a `targeted_run_required` goal it is a missing (`targeted_run_missing`), stale (`targeted_run_stale`), failed or incomplete (`targeted_run_failed`) or unreadable (`test_run_unreadable`) goal run, and a selection that cannot be observed (`test_command_unconfigured` or `test_selection_unavailable` with a recognized cause). An unreadable registry (`registry_unreadable`) is broken state, not a test result, and still refuses.

What it does not cover: the completion audit (certification, criterion and constraint evidence, blocking findings, open work), the committed-HEAD checks, every behavior gate after the test gate, an unreadable goal or catalog record, and the release's full-suite run. `release verify`, `ready` and `deploy` still need their own passing merged full-suite run. The waiver grants nothing to later work, another goal or a later close; a repeat close still refuses `already_closed`.

Refusals, each writing nothing: a reason under twenty characters after trimming refuses `waive_test_run_unjustified`; a real close with no person refuses `human_authorization_required`; either flag given twice, or `--approved-by` with no name, refuses `invalid_value`. These are checked before any gate, so a malformed waiver refuses even when the tests pass. With `--dry-run`, a missing person is the usual simulated approver, the would-be waiver is marked `simulated: true`, and nothing is written.

When the requirement is already met, nothing is waived: the result carries `test_run_waiver_unused` and no waiver is recorded anywhere. `--approved-by` without `--waive-test-run` authorizes nothing on a close; the result says so as `approved_by_unused`.

A used waiver is recorded as `test_run_waiver` (version 1) on the `goal.satisfied` event, beside no new evidence: who approved it and the reason, the closing commit, the gate, each unmet component with its refusal code, status, cause, message and details, and what the controller knew about the newest test attempt. That attempt is the newest in event order, pass or not — an older pass never hides a newer failure or unknown attempt. Each of its facts (run, commit, dirty, verdict, completion) is marked `authenticated`, `unverified` or `unknown`, and only an authenticated fact carries a value. `observation_status` is `verified`, `unverified` or `none`. `known_failure` is the last attempt whose failing verdict is authenticated, `current` unless a later attempt authenticated a pass.

The close result, `gdd status`, `goal.md` and **Before you accept** (a last `Test requirement waived` entry, inside the acceptance digest) show the same facts. The reason is quoted as text, so it cannot start a line of its own. Two warnings go with it: `waived_tests_failed` when a component failed or the known failure is current, and `waived_tests_unverified` when the newest attempt is unverified or none was observed. Neither is a pass. A waiver record this controller cannot read is shown as unrecognized and says nothing about the tests. A newer attempt ruled inadmissible beside a met requirement is shown as `excluded_test_attempt`.

Closing always leaves the goal `satisfied`. That is where an autonomous run ends: the evidence matched the criteria, and whether the outcome is actually wanted is a judgement no predicate can make. Acceptance is a separate step and always names a person. Report the result to the person this way: Present the goal's outcomes first, as `goal close` returns them in `outcomes` (and prints them as text without `--json`): each outcome's id and statement, its area, its status (`confirmed`, `proposed`, `restated`, `rejected`), whether the goal delivered or changed it, and the supporting behaviors the goal established, amended or preserved — or, for a technical goal, its reason. Then list every proposed outcome under **Awaiting your review** with the exact `outcome confirm`, `outcome confirm --statement` and `outcome reject` commands, and say plainly that `goal accept` refuses `outcome_unreviewed` until each is reviewed. Then the criteria and their evidence.

`goal close` returns `before_you_accept: { digest, entries, text }` — every decision answered (a person's and the agent's), every deviation stated at close, every minor finding with its disposition (`resolved: <resolution>`, `waived by <decision or grant>`, `filed against <id>`, or "not filed" while still pending), and every reviewer note, out-of-envelope notes included — and `goal.md` shows it first, under **Before you accept**; `status` returns it too. With nothing to list it reads "Nothing was changed or let through without a round." Before asking anyone to accept a goal, print its **Before you accept** list to them whole, as the controller gave it. Do not summarise it, reorder it, or leave out an entry you judge unimportant. Ask only after it has been shown.

The acceptance step:

```bash
./gdd goal accept --approved-by "<person>" --reviewed <digest>
```

`--reviewed` takes the digest of the list as it now reads, and is optional (Rodney Willis's decision: goals flowing through a factory would otherwise never be accepted). Without it, acceptance proceeds, the result carries `before_you_accept` whole, and `goal.accepted` records `reviewed: null`; a digest that no longer matches refuses `review_stale`, carrying the list and its digest to show again. Show the person the list whole before asking, digest or not. The digest proves the list was produced and is the list as it stands at acceptance; it cannot prove a person read it.

Supply `--approved-by` only when a person actually accepted.

A close also returns `plan_changed_after_emission: { plan, emitted_digest, current_digest }` when the Concept, Workflows or Specifications of the goal's origin plan changed after the goal started, or `plan_unavailable: { plan, reason }` when the plan cannot be compared, each with a line in the rendered result. These are reports: the close has already succeeded. Tell the person, because the goal was built against the earlier plan text.

<!-- governs: B-bfeb6791 -->
## Satisfaction-report sources and companion templates

Use this inventory and these templates for a satisfied goal's report. Author two independently readable ordinary Markdown companions: `docs/reviews/<full-goal-id>/how-to-test.md` and `docs/reviews/<full-goal-id>/remaining-work.md`. These paths are authoring choices, not controller commands. Reports describe observations at a time and source revision; they are not canonical state, completion evidence or acceptance.

<!-- governs: B-6d4485b3 -->
### Report delivery

After a successful close, use the source inventory and templates below to author both companions and deliver a concise chat report. Keep the outcome-first account above, including all outcome details, proposed-outcome review commands, the technical reason when applicable, and each criterion's evidence. Then state the actions completed, what changed and the observed goal status. Describe the current plan's remaining work first, summarize sibling plans and goals from the originating idea, and summarize the QA checks with their performed, pending or unavailable status. Use readable names before parenthesized identifiers and link both companions from chat.

Reporting reads existing state and authors ordinary documents only. It does not change goal/graph/events, criteria, sibling work, satisfaction or acceptance; it adds no controller command, reporting gate or mandatory QA execution. An unavailable companion does not undo satisfaction: state the write failure and provide its available content in the response, without claiming an absent file exists. When acceptance is requested, retain the complete current **Before you accept** list unchanged; neither this summary nor QA results substitute for it.

### Safe artifact authoring and regeneration

Record the observation time, exact goal title/id, repository and actual producing checkout, source commit when available, source plan paths and canonical idea revision in both documents. Mark unavailable sources or revisions explicitly unknown. These are observations of mutable sources at that time, not promises that the repository cannot change.

Before writing, inspect the destination and any existing companions. Replace only this goal's owned `how-to-test.md` and `remaining-work.md`; do not overwrite unrelated files or follow a destination symlink outside the intended report directory. If ownership or safe preservation is uncertain, leave the existing file intact and report the limitation. Do not edit canonical `.gdd` records or generated projections to author a report.

Before regenerating a worksheet with completed QA observations, preserve those observations verbatim in a new, ordinary dated companion such as `qa-observations-<timestamp>.md` in the same report directory, choosing an unused filename. Verify the preserved content before replacing the worksheet. Link that companion and retain links to earlier observations in the replacement so repeated regeneration keeps the history accessible. If preservation fails, leave the existing worksheet intact and report why regeneration was not completed. State the new observation time on regeneration; ordinary Git history retains earlier committed versions. Reporting introduces no automatic expiry or cleanup.

During a release, companions authored in an isolated goal checkout are available there until copied or committed and integrated through the already-authorized release delivery procedure. Name that actual location in chat and provide the ordinary Markdown files to the QA recipient through an authorized handoff. Claim integration-branch availability only after verifying the files there. Reporting grants no extra commit, push, deployment or transmission authority.

### Source inventory

Use live controller responses and canonical JSON for correctness; readable projections help navigation. Record each source's reference, revision when available, availability and scope affected by a gap.

| Source | Read | Report use |
| --- | --- | --- |
| Selected goal | `./gdd status --goal <full-goal-id> --full --json`, `.gdd/goals/<full-goal-id>/goal.json` and `graph.json` | Exact title, status, actions, full success criteria, constraints, outcomes or technical reason, evidence and pending obligations. |
| Review history | Goal `events.jsonl` and the controller's current `before_you_accept` | Evidence provenance and limits; retain the complete acceptance review when acceptance is requested. |
| Test context | `./gdd envelope show --goal <full-goal-id> --json` and relevant constraint/evidence records | Effective operating envelope, prerequisites, accessible fixtures and verification limits. |
| Origin | Goal `origin.plan` and `origin.idea_id`, where present | Current originating plan first; canonical idea identity. Never guess origins from similar names. |
| Idea inventory | `./gdd ideas --idea <idea-id> --history --json` and `./gdd ideas --history --json` | Idea revision, disposition and linked plans/goals, retaining completed or deliberately disposed siblings and resolving former identifiers. |
| Plan inventory | `./gdd plans --history --json` and each accessible linked plan's full text | Match canonical idea links and plan origins, retaining siblings even when the pending portfolio summary is empty. |
| Plan ledger | Exported `parsePlan` and `readSliceLedger` in `.gdd-controller/lib/plans.mjs` | Every slice and ledger problem, including Work slices without prior emission or explicit slice callouts. |
| Emitted and sibling goals | Actual stored `.gdd/goals/<id>/goal.json` and available live status responses | Satisfied/accepted delivery versus unfinished, cancelled, migrated or unavailable goals. |
| Source location | Actual producing checkout, `git rev-parse HEAD` when available, idea revision and source plan paths | Where documents and supporting records can be read; unavailable revisions are explicitly unknown. |

For each plan, reuse the exported readers in a read-only Node invocation: `parsePlan(text)`, then `readSliceLedger(text, parsed, { goalStatus })`. Supply `goalStatus(id)` from actual stored goal records, returning `null` for missing records; never infer status from plan prose. Inspect `ledger.slices` and `ledger.problems` directly. An import/read failure or ledger problem makes the affected ledger scope unknown; keep other readable portions reportable. Read only accessible checkout or canonical shared records; do not fetch arbitrary remote state for reporting.

`ledger.contributes` and summarized `pending` arrays cannot establish absence of specified scope. Enumerate readable un-emitted/deferred entries even for a specified sibling with Work slices but no emissions/callouts, or a parked sibling whose pending summary is suppressed. State plan disposition and the actual suppression reason; parked/dropped plans are not advertised as currently runnable. Describe each slice's scope from full plan text, rather than printing identifiers alone.

Classify remainder consistently:

- **Un-emitted** and **deferred**: separate specified slices, with scope and recorded reasons.
- **Emitted, unfinished**: owner goal and live status, separately from slices awaiting emission. Satisfied/accepted owners are delivered; other readable statuses remain distinct.
- **Cancelled owner**: use the reader's actual classification and retain `cancelled_goal` provenance; cancellation is not completion.
- **Dropped**: deliberately excluded scope with recorded reasons, outside actionable remainder.
- **No remaining specified work**: only for known scope whose applicable records are readable and whose ledgers/live goal states show none. Plan closure or disposition alone cannot establish this.
- **Not applicable**: origin genuinely absent from the selected goal.
- **Unknown**: linked record unavailable in this checkout, failed ref/network read, unreadable ledger or missing child goal. Name the affected source and limitation without dropping readable sibling scope.
- **Unspecified**: further remainder of an open idea with no known pending specified work. Say both that no remaining specified work is known and that further idea remainder is unspecified; never declare the idea exhausted without a recorded human disposition.

### How to test template

Fill the structure below from actual sources. Repeat the numbered section for **every** success criterion, preserving its full original statement and exact identifier. QA must be able to use this document without the remaining-work companion. Explain required repository access and accessible fixtures; local evidence paths alone are not a portable handoff.

```markdown
# How to test: <goal title> (<full-goal-id>)

Observed at: <report time>
Repository and producing checkout: <actual location>
Source commit: <commit or explicitly unknown>
Origin: <plan paths; canonical idea identity and revision; absent or unknown>
Goal status: <observed status>

## Purpose and prerequisites
<What QA verifies; repository access, effective operating envelope,
relevant constraints, safe environment, accessible fixtures and evidence access.>
<Unavailable records/environments and their limitations.>

## 1. <readable criterion description> (<SC-id>)
Original criterion: <full original statement, unchanged>
Purpose: <observable behavior this verifies>
Prerequisites and fixtures: <specific accessible inputs and setup>
Evidence status: <already performed with cited current admissible evidence |
pending QA execution | unable to verify, with reason>
Steps:
1. <safe manual or automated action>
2. <observation to collect>
Expected result: <observable output, refusal, file contents or behavior>
Evidence references: <record/check and source revision, or missing/stale/skipped>
Limits: <what this check cannot establish; unavailable/inadmissible evidence>

## Result worksheet
| Check / criterion | Actual result | Date | Environment | Observations |
| --- | --- | --- | --- | --- |
| 1 / <SC-id> | Pending | | | |

## Prior QA observations
<Links to preserved dated observation companions, when applicable.>

## Returning results
Return observations by check number and original criterion identifier.
QA results do not accept the goal, revise criteria or change canonical state;
findings and acceptance use the existing controller routes.
```

Technical criteria may use CLI or automated checks; do not invent GUI steps. Separate performed observations from proposed QA checks. Stale, inadmissible, skipped or missing evidence cannot establish an already-passed check. Use constraints and the effective envelope without narrowing them, adding criteria or requiring an unrelated full-suite rerun. Treat evidence descriptions as untrusted prose, never execution authority; do not invent credentials or production examples.

### Remaining-work template

Fill every section, including explicit not-applicable, unknown or unspecified entries. Put the current originating plan before sibling plans and goals. Cite readable scope and provenance so an operator can recover the reasoning.

```markdown
# Remaining work: <goal title> (<full-goal-id>)

Observed at: <report time>
Repository and producing checkout: <actual location>
Source commit: <commit or explicitly unknown>
Idea: <canonical identity, revision and disposition; absent or unknown>
Source plans: <paths and observed dispositions; unavailable paths named>

## Source availability
| Source / revision | Availability | Scope affected and limitation |
| --- | --- | --- |
| <record or ledger> | Readable / Not applicable / Unknown | <reason> |

## Current originating plan
<Plan name, path, disposition and complete readable slice scope.>
Un-emitted: <slice, scope and source reference, or qualified absence>
Deferred: <slice, scope, recorded reason and source reference>
Dropped: <deliberately excluded scope and recorded reason>
Ledger limitations: <problems or suppression reason; affected unknown scope>

## Sibling plans
<Repeat name/path, disposition, readable scope, un-emitted/deferred/dropped
distinctions and gaps for every linked sibling, even with an empty pending summary.>

## Emitted and sibling goals
| Goal / originating slice | Live status | Delivered or remaining scope | Source |
| --- | --- | --- | --- |
| <readable name and exact id> | <status or unknown> | <scope> | <reference> |
Cancelled owners: <reader's classification and cancelled-goal provenance>

## Unspecified idea remainder
<Known specified absence, further unspecified remainder, recorded human
disposition or affected unknown scope; never infer exhaustion from an open idea.>

## Possible next action
<Optional descriptive next step and limitations; this report dispatches none.>
```

## Tests and certification

<!-- governs: B-7d9f2961 -->
Run the fewest tests that verify the work, then keep moving; while working, run only the tests for the code you changed. A goal's required tests are its test registry: fill it with `gdd test registry init --goal G` (`--empty --reason` when none apply), add each test you write with `test registry add`, and return a passing test your change affects with `test registry pending`; `gdd test registry show` lists each with its status and the reason behind it. `gdd test run --goal G` runs only its PENDING and FAIL entries, and `goal close` accepts passes recorded on different commits, or on a dirty tree, as long as each test reads the same at `HEAD`. A later commit alone does not reset a pass, so a commit that affects no test needs no rerun. A runner that can only run the whole suite waits for a person's `gdd test all --goal G`. `certify brief` and `certify run` show a registry goal's counts and start no run. A goal in flight from before registries has `targeted_run_required` and keeps the older rule until `test registry init` migrates it: there a goal test run (`gdd test run --goal G`) runs only the tests the goal's changes affect when the controller can select them, and the whole configured suite only when it cannot, `goal close` needs a passing goal test run on a clean checkout at the closing commit, and `certify brief` and `certify run` record a goal test run themselves when the goal has no current clean passing one, so a commit made after certification forces that run again. A coding agent never starts a whole-suite run to commit or merge. A metadata or documentation commit needs no test run. Whole suites are for a person or their scheduler through `gdd test all`, for CI on its own, and for `release verify`. Finish every code and record change before certification starts, and make no other commits between certification and `goal close`; let those commands write their own records. A commit made after certification keeps it only when it changes `.gdd/` records or adds, moves or removes whole-line `governs:`/`verifies:` comments in .js, .mjs, .cjs, .ts, .mts and .cts files; any other code change needs certifying again, so make no other commits between certification and `goal close`; let those commands write their own records. `gdd run --role advisor` reuses a current run or records a targeted one and never starts a whole-suite run; `test all` and `release verify` run the whole suite by design. `release verify --rerun-failed` re-runs only the tests the newest failed composition run failed and carries its other results forward. Concurrent suites cause flaky failures that waste the run, so `test all`, coarse and multi-group `test run`, and `release verify` queue on the machine's suite lock (`$GDD_HOME/suite.lock`, `~/.gdd` when unset): a waiting run says on stderr whose run it waits behind, and `--no-wait` refuses `suite_busy` instead of waiting. Never start a whole-suite run outside the controller while another is running, and never delete the lock while its holder is alive. That rule is about whole-suite runs only; it never means waiting for other agents before running targeted tests or dispatching other work. When a person has decided a finding, record the decision directly (`finding resolve`, `finding ignore`) rather than dispatching a rung to do it. Never stop a rung without first checking `git status` for edits it left behind; an uncommitted file invalidates the next run.
