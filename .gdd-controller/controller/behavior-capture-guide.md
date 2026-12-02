<!-- Process designer: Rodney Willis -->
<!-- governs: B-ffdf0ae3 -->
# Behavior Capture, Amendment, and Relocation Guide

Inspect the implementation and author the exact behavior statement yourself. The user need not supply catalog-ready wording.

Read `.gdd-controller/controller/behavior-rules.md` if this is the first behavior in the session — what refuses, what each command writes, the four buckets, and the anchor forms. `.gdd-controller/controller/behavior-policy.md` beside it is the rationale; open it when a rule needs a why.

A behavior states what the application **does**, in the present tense, as an accomplished fact — testable, not aspirational. "A button that initiates an async operation displays a notification indicating what is happening, and is disabled until hand-off completes" is a behavior. "Buttons should feel responsive" is not. Neither is "the button will disable once we ship this" — that is a goal, not a behavior.

## Capture as part of implementation

This is the normal case, and it is yours to do rather than the user's. `gdd next` returns `capture_behavior` once implementation work is terminal and the goal has recorded no behavior delta — no capture with `--goal`, no amendment with `--goal`, and no retirement it promised and kept, the same three records `goal close` counts — so the loop reaches this on its own — do not wait to be asked, and do not leave it for the user to remember.

The statements are usually already written down. A plan's Workflows and Specifications sections say what the thing does, and the goal's success criteria say how anyone would know. Restate those as present-tense facts about the running application, one rule per statement.

When work under a goal establishes a rule, and the code that establishes it has landed, record it and name the goal:

```bash
./gdd behavior capture \
  --statement "<exact, testable, present-tense statement>" \
  --supports <outcome-id> \
  --applies-to "src/checkout/**" --applies-to "src/api/cart.ts" \
  --goal <goal-id> --actor "<who>"
```

**Always pass `--applies-to`** with the paths or globs the behavior governs. This is what lets a future reader ask `behaviors --applies-to src/checkout/cart.ts` and find this rule before changing that file. A behavior with no paths is far less useful than one with them.

**Every `--applies-to` entry must match a file in the tree now.** A path, directory, or glob that matches no file refuses `applies_to_unresolved`, naming each such entry, and nothing is written — so capture after the code lands, never before. To point at one declaration, write `<path>:<name>` (for example `src/api/cart.ts:addItem`): the file must exist and hold that declaration, and only the path is stored. The capture records a `creation` block — the commit, whether the tree was dirty, a declarations digest, and the `<path>:<name>` entries it checked.

**Link it to the outcome it supports.** An outcome states what the product does for its users; a behavior is the technical rule that delivers it. Read `gdd behaviors --applies-to <path>` (its `by_outcome` list) and `gdd outcomes`, and name every outcome the rule serves with `--supports <outcome-id>` (repeatable; any unambiguous fragment). Once the repository is outcome-enabled a capture with neither link refuses `outcome_link_required`, and `--group` refuses `group_deprecated`.

A rule no user would notice if it broke — layering, a cache, an internal invariant — is **plumbing**: `--plumbing-protects <outcome-id> --plumbing-reason "<why, at least twenty characters>"` names the outcome it protects indirectly, instead of `--supports`. Apply one test before choosing it: would a user of the product notice if this rule broke? If they would, it is not plumbing — the certifier is asked the same question of every plumbing record the goal made. Plumbing is never a way to avoid tracing an outcome.

When the rule serves no outcome in the catalog, propose one rather than stretching an unrelated link: `gdd outcome propose --statement "<what the product does for its users, present tense>" --area <area-id> --goal <goal-id>`, name it on the goal with `goal amend --outcome-id`, and capture with `--supports` it. A proposed outcome counts only once a person confirms it; `goal accept` refuses `outcome_unreviewed` until they do. See `./gdd outcome propose --help` and `.gdd-controller/controller/outcome-rules.md`.

## Anchor it before the goal closes

A behavior's id does not exist until this command mints it, so anchoring happens after capture, not before. Put `// governs: <this id>` above every declaration that decides the rule — the check, the refusal, the computation, not a caller or a helper every rule happens to pass through. `goal close` refuses `behavior_unanchored` for any behavior this goal captured that has no anchor over one of its `--applies-to` paths.

Some rules genuinely have no single owning declaration — one that binds every function in a module, or an `applies_to` entry that is a directory, a glob, `.json`, or a language none of the anchor forms cover. For those, record why instead of anchoring: `--file-grain '<path>|<why>'`, with `why` at least twenty characters and specific enough for a reader to check against the code. "I could not decide which function" is not that reason. See `.gdd-controller/controller/file-grain-behaviors.md` for the full grammar and every language's comment form.

## Capture outside a goal

When a user asks to document an existing rule directly, omit `--goal`. Before running anything, confirm the application actually does this today. If it does, capture it. If it does not, **do not capture it** — a behavior that is not true of the running system corrupts the record for everyone who reads it later. Say so, and offer `/ro-goal` (`./gdd goal start`) instead, so the rule becomes tracked work and gets captured when it lands.

## Do not capture

- Anything not yet true of the running application. That is a goal.
- Secrets, credentials, internal hostnames, customer names, or personal data. A behavior is committed and reaches every clone of trunk; there is no supported way to unpublish one.
- A duplicate. Check `behaviors --applies-to <path>` first; if a behavior already says this, amend it rather than adding a second.

The result carries `also_governing`: the other live behaviors over the same paths. Read them. If one contradicts what you just captured, say so and resolve it — usually the older rule needs amending or retiring, not a second rule beside it. If they simply coexist, say nothing.

## State what you captured, for the user to check

Capturing is not the end of it. Show the user every behavior you recorded under the goal — the ID, the statement, the outcome it supports (or protects, for plumbing), and its paths — as plain sentences rather than JSON, and say plainly that these are now the durable record of what the application does. A statement that is subtly wrong is worse than none, and the user is the one who can tell.

Correcting the wording is deliberately cheap: `behavior amend` needs no goal and no approval, because the application did not change, only the sentence describing it. Offer it rather than defending a phrasing.

Report the behavior ID, its outcome link, its paths, and any contradiction you found.

## Behaviors

`.gdd/behaviors/` is the durable record of the technical rules the application follows — one identified statement per rule, each supporting an outcome (`--supports O-…`) or marked plumbing that names the outcome it protects (`--plumbing-protects O-… --plumbing-reason …`). A rule a user would notice if it broke is not plumbing, and plumbing is never a way to avoid tracing an outcome. It is an input to your work, not an archive of it:
<!-- governs: B-eca4427d, B-79f99dc2 -->
- **Before changing code, and before specifying a stream, read the behaviors that govern the area** — `gdd behaviors --applies-to <path>`. A behavior with no `defect` is binding: breaking it is a regression whether or not a test covers it. At `plan specify`, write the plan's `### Behavior delta` subsection — partitioning that result into Keep, Replace, Amend, and Establish — then name Keep with `--preserves` and Replace with `--retires`. Those become promises on each emitted goal. `goal close --changed <path>` refuses if an overlapping active behavior was neither preserved (with evidence), retired, waived with `--unaffected '<behavior-ref>|<why>'` — a waiver names its reason, and one shorter than twenty characters refuses — nor established or amended by the closing goal. `work done` runs the same overlap check, the anchor check and the plan-delta checks first and writes nothing when one refuses; answer a `statement_unread` refusal (a behavior the goal captured, amended or retires is exempt from it) with `--statement-read '<behavior-ref>|<judgement>'`, give the waiver as `--unaffected` and an unforecast change as `--deviation` on that `work done`, where they are recorded and hold at close.
- **A behavior carrying a `defect` is a description, not a requirement.** It records what the application does today and an open bug saying it should not. Changing it is the point, and leaving it alone is not the safe default. The fix corrects the statement with `behavior amend --statement "…" --resolves-defect`; a goal preserving it cannot close until that happens.
- **A bug is a claim that a recorded behavior is false.** File it against the behavior it falsifies with `gdd behavior report-defect --behavior B-… --report "…"`, never against whichever goal is active. Where no behavior covers the area yet, capture the true and undesired statement first — `behavior capture --statement "…" --defect "…"` — and file against that. A capability the application never claimed falsifies nothing and is not a bug: that is new functionality, through idea, plan, and goal. Two recorded behaviors that cannot both be true, or that say the same thing, are a **conflict**, recorded on both records with `gdd behavior report-conflict --behavior B-… --with B-… --kind contradiction|duplicate --report "…" --goal <goal-id>`; it holds that goal open until the pair is resolved by amending the wrong record, reporting a defect against the code, or retiring the duplicate, each naming the counterpart and the goal — and a disagreement about intent goes through `decide request`, never `--approved-by`.
- **After implementation lands, record what it established** — `gdd behavior capture --statement "…" --applies-to "…" --supports <outcome-id> --goal <goal-id>` — while the rule is still in front of you. A behavior states what the application *does*, in the present tense, as a fact. Never record something that is not true yet: changing what the application does is a goal, and the catalog follows the code rather than leading it.
- **Classify every declaration you add or change.** A `// governs: B-…[, B-…]` comment above it, or `// governs: none` when nothing there decides a rule. A test file carries `// verifies: B-…` on each test case that checks a behavior, nothing on its helpers, and never `governs:`. `goal close` refuses a changed declaration that states neither. Anchor each behavior you capture at every declaration that decides it — not its caller, not the file as a whole — before the goal closes; `goal close` refuses one you captured or amended with no anchor over a path it applies to. See `.gdd-controller/controller/file-grain-behaviors.md`.
- **Read the statement of every behavior whose declaration you changed.** `goal close` refuses `statement_unread` until it gets `--statement-read '<behavior-ref>|<judgement>'` for each behavior whose own `governs:` anchor sits on a declaration outside test files that the goal changed: at least twenty characters saying why the sentence still describes the code as changed. Behaviors the goal captured, amended or retires are exempt. `work done` also takes `--statement-read`, and a judgement recorded there is honored at close; `gdd next` names the behaviors still owed under `statement_reads_owed` beside `close_goal`, so pass them on the first close.

See `.gdd-controller/controller/behavior-rules.md` for the refusals, what each command writes, the four buckets, and the anchor forms; `.gdd-controller/controller/behavior-policy.md` holds the rationale.

## Amend a behavior

Determine from the record, implementation, and evidence whether the record or the application is wrong; do not ask the user to perform that diagnosis. Ask only when the intended behavior remains unresolved.

**Run the blast-radius pass first, and let it decide which of two very different things this is.** Read the behavior (`gdd behaviors --behavior B-7f3a91c4`) and establish what implements it, what tests assert it, and what else depends on it holding — the same enumeration `code-quality-policy.md` rule 12 requires for any edit. Then:

### Case 1 — the record is wrong, the application is right

The sentence was inaccurate, incomplete, linked to the wrong outcome, or missing the paths it governs. Nothing about the application changes. Correct it directly; this is cheap on purpose and needs no goal:

```bash
./gdd behavior amend --behavior B-7f3a91c4 \
  --statement "<the accurate statement>" \
  --supports <outcome-id> \
  --applies-to "src/checkout/**" \
  --actor "<who>"
```

Repeat `--supports` for the full new set of outcomes and `--applies-to` for the full new set of paths; each replaces the recorded list rather than adding to it. Omit either to leave it unchanged. The prior statement stays in git — `git log -p .gdd/behaviors/B-7f3a91c4.json`.

The outcome link is corrected the same way. `--supports <outcome-id>` (repeatable) replaces the set and clears any plumbing mark; `--plumbing-protects <outcome-id> --plumbing-reason "<why>"` marks the rule plumbing, protecting that outcome, and clears `supports`. Moving an active behavior from supporting to plumbing also needs `--reclassify-reason "<why>"` (at least twenty characters), or it refuses `reclassify_reason_required`: a rule a user would notice if it broke is not plumbing. Each switch appends one entry to the behavior's `reclassified` history. `--group` refuses `group_deprecated`; an existing `group` array on disk is left exactly as it is.

`--file-grain '<path>|<why>'` adds or replaces the recorded reason one `applies_to` path needs no single-declaration anchor — a directory, a glob, `.json`, or a rule that genuinely binds every declaration in a file rather than one of them; `why` needs the same twenty characters `--unaffected` does. `--clear-file-grain <path>` removes one. Neither is a correction to the statement, so either rides alone without tripping `no_change`. See `.gdd-controller/controller/file-grain-behaviors.md` — "I could not decide which function" is not a reason to reach for this.

Add `--goal <id>` when the correction is happening as part of that goal's own work on a path this behavior governs. It records the goal on the behavior's append-only `amended_by`, so at that goal's own close `enforceBehaviorOverlap` treats this behavior as addressed exactly like one the goal established fresh — no `--unaffected` needed, because the goal plainly did affect it. `--goal` alone, with none of `--statement`, `--supports`, a plumbing flag, `--applies-to`, `--resolves-defect`, or `--defect-report`, still refuses `no_change`: naming a goal is not itself a correction.

<!-- governs: B-204a47aa -->
The defect's own report text is corrected the same cheap way, with `--defect-report`, when a filed report turns out wrong or overstated — without asserting the bug is fixed:

```bash
./gdd behavior amend --behavior B-7f3a91c4 \
  --defect-report "<the accurate account of what is wrong>" --actor "<who>"
```

A behavior on the wrong side of an open conflict (see `./gdd behavior report-conflict --help`) is corrected the same way, adding `--resolves-conflict <the other behavior>` and `--goal <goal-id>`: the correction must ride with `--statement` or `--applies-to` (alone, or with only an outcome link or a file-grain flag, it refuses `no_change`), `--goal` is required (`missing_argument`), and a pair that is not open refuses `no_conflict`. The entry moves from `conflicts` to `resolved_conflicts` on both records as `amended`, naming the goal, written together or not at all.

Refuses `no_defect` if the behavior carries none. `reported_by` and `at` stay exactly as originally recorded — only `report` changes. The correction is checked against the schema before anything is written; a report the schema rejects (too short, for instance) refuses the whole call — combined with `--resolves-defect` or not — and nothing is persisted, not even the clear. A correction that does pass is not refused as contradictory when `--resolves-defect` rides along, but it still never reaches disk: the whole `defect` field is deleted in memory before the one write to `.gdd/behaviors/<id>.json`, so only the clear is persisted. There is no history to hold the correction in the meantime — a behavior's only history is its JSON file in git. Correct the report on its own, in an earlier call, when the correction itself needs to survive.

### Case 2 — the application must change

Then this is not an amendment. A behavior records what the application does, so rewriting the record first would make it assert something untrue for as long as the work takes. Start a goal instead, and name every behavior the change must not break:

```bash
./gdd goal start \
  --from-plan .gdd/plans/<plan>.md \
  --title "<short title>" \
  --outcome "<what the application will do instead>" \
  --success "<the new behavior holds, verified by...>" \
  --preserves B-000000aa --preserves B-000000bb \
  --actor "<who>"
```

`--preserves` turns each named behavior into a constraint on the goal, so the completion audit refuses to close it until evidence shows those behaviors still hold. Use the blast-radius pass to decide what to name.

When that goal's work lands, capture the new behavior with `./gdd behavior capture` and retire the old one with `./gdd behavior remove --superseded-by <new-id>`.

State plainly which case you concluded this is, and why, before running anything.

## Relocate behaviors across moved or split files

Use `gdd behavior relocate` when a module is moved or split and existing active `.gdd/behaviors/B-*.json` records need their `applies_to` (and matching `file_grain`) paths updated atomically in one process without attaching `amended_by` or `last_amended` to a refactoring goal.

Simple swap or 1-to-many split:

```bash
./gdd behavior relocate \
  --from src/old.mjs \
  --to src/a.mjs --to src/b.mjs \
  --why "Split monolithic module into focused modules" \
  --dry-run --json
```

Batch or multi-mapping relocation (including simultaneous swaps `a.mjs <-> b.mjs` and subset splits via `behavior_ids`):

```bash
./gdd behavior relocate --stdin-json --json <<'EOF'
{
  "mappings": [
    { "from": "src/old.mjs", "to": ["src/a.mjs", "src/b.mjs"], "behavior_ids": ["B-12345678"] },
    { "from": "src/old.mjs", "to": "src/c.mjs", "behavior_ids": ["B-87654321"] }
  ]
}
EOF
```

- **`--goal` is intentionally unsupported** (`unknown_flag`): `behavior relocate` automatically refreshes every affected live `goal.md` projection (both pre- and post-relocation) without modifying `events.jsonl`, `amended_by`, or `last_amended`. Pre-existing unanchored behaviors therefore do not trigger `behavior_unanchored` under the refactor goal, while behaviors newly captured or substantively amended under the goal still enforce anchor gates normally.
- **Closed literal paths**: `--from` and `--to` accept normalized repository-relative literal file paths (Windows backslashes are normalized to `/`; `--from` may already be deleted, while every `--to` destination must exist on disk as a regular file). Absolute, UNC, drive-prefixed, escaping (`..`), glob (`*`, `?`, `[`, `]`, `{`, `}`), colon (`<path>:<name>`), and `.git`/`.gdd` paths are refused with `invalid_value`.
- **Atomic all-or-nothing execution**: catalog readability (`behavior_state_unreadable`), destination existence (`applies_to_unresolved`), `behavior_ids` validity (`unknown_behavior`, `behavior_retired`, `invalid_value`), zero-match checks (`no_change`), and `behavior.schema.json` validation all run before any disk write; mid-batch write failures roll back restored bytes and refuse `relocate_write_incomplete`.
- **`--why` and `--dry-run`**: `--why` (minimum 20 trimmed characters) is echoed only in the JSON result and never written to behavior files. `--dry-run` returns the full preview (`relocated_count`, `relocated`, `missing_anchors_advisory`, `unreadable_goals`, `dry_run: true`) with zero disk mutations.
