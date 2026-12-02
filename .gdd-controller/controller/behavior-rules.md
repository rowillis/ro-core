<!-- Process designer: Rodney Willis -->
<!-- governs: B-3c9a6315 -->
# Behavior Rules

Author note: keep this sheet under 10,000 bytes. Put rationale in `behavior-policy.md`, not here.

Rationale: `behavior-policy.md`; anchors: `file-grain-behaviors.md`; routing: `behavior-decision-tree.md`.

## Refusals

| Code | Refused when |
|---|---|
| `missing_argument` | `behavior report-conflict` without `--goal` |
| `invalid_value` | a conflict `--report` under twenty characters |
| `applies_to_unresolved` | capture `--applies-to` matches no file, or `<path>:<name>` no declaration |
| `same_behavior` | `report-conflict --behavior A --with A` |
| `behavior_retired` | either side of a reported conflict is retired |
| `already_in_conflict` | the pair already carries an open conflict |
| `conflict_write_incomplete` | second conflict write failed; first restored, or message names the sole entry's file |
| `conflict_unresolved` | `goal close` on a conflict's recording goal while the pair is open |
| `preserved_by_open_goal` | `goal cancel` on a refused goal would retire a behavior an in-flight goal preserves |
| `preserve_and_retire` | `goal start`/`goal amend` names one behavior under both `--preserves` and `--retires` |
| `already_preserved` | `goal amend --preserves` repeats a preservation promise |
| `already_retired` | `goal amend --retires` repeats a retirement promise |
| `goal_state_unreadable` | `goal accept`/`cancel`, `behavior remove`/`amend` or `behaviors --behavior` cannot read `goal.json`/`graph.json`, or constraints are not a record list |
| `behavior_state_unreadable` | `goal close` with changed paths finds unparseable `.gdd/behaviors/*.json` |
| `anchor_malformed` | a `governs:`/`verifies:` comment in a changed file breaks the grammar |
| `anchor_unknown_behavior` | an anchor names a nonexistent behavior id |
| `anchor_retired_behavior` | an anchor in a changed file or a retired behavior's `applies_to` file names a retired behavior |
| `governs_in_test_file` | a changed test file carries a `governs:` comment |
| `declaration_unclassified` | changed declaration lacks `governs:` ids, `governs: none`, or `verifies:` |
| `behavior_unanchored` | goal-captured/amended behavior lacks both anchor and `file_grain` reason on a path |
| `behavior_subject_lost` | active behavior `governs:`-anchored outside tests in a changed path at base, nowhere now |
| `unaffected_unjustified` | `--unaffected '<ref>|<why>'` has a trimmed reason under twenty characters |
| `no_behavior_delta` | `goal close` with changed paths and no `--goal` capture or amendment or kept retirement; `--unaffected` is not a delta |
| `plan_divergence_unstated` | plan forecast differs from goal's work or is unreadable, without `--deviation` |

Close also refuses `behavior_overlap_unaddressed`: each overlapping behavior must be preserved with passing evidence, retired, established or amended by this goal, or waived.

`goal close` order: readable catalog → anchors (seven refusals) → `conflict_unresolved` → retires → overlap → `statement_unread` → delta → plan forecast. No anchor, overlap or delta refusal accepts `--approved-by`.

## What each command writes

| Command | Writes |
|---|---|
| `behavior capture` | one `.gdd/behaviors/B-<8 hex>.json`, hashed over statement, time, actor; `--goal` records the establishing goal; `--file-grain '<path>|<why>'` records a rule no declaration owns; `creation` records HEAD and digest; result carries `also_governing` |
| `behavior amend` | the same file: `--statement`, `--supports` or `--plumbing-*`, `--applies-to`, `--file-grain` / `--clear-file-grain`; `--goal` appends to `amended_by`; `--resolves-defect` clears `.defect` and resolves every finding carried there; `--resolves-conflict B --goal G` moves the pair to `resolved_conflicts`. No approval |
| `behavior remove` | `status: retired`, `--reason`, `--superseded-by`; resolves carried findings and every open conflict; requires actual `--approved-by` or an exact independently supported `--decision` with `--goal`; the latter shares session admission and refuses unresolved defects/carries/conflicts. Legacy grants supply no current authority |
| `behavior report-defect` | `.defect` on the record; `--resolves-conflict B --goal G` resolves a conflict where the code is wrong |
| `behavior report-conflict` | identical conflict entries on both records, atomically |
| `behavior acknowledge` | re-anchors the staleness check; sentence unchanged |
| `finding carry --to-behavior` | files `.defect` or reports `defect_already_open`; sets `carried`, `carried_to` and explained review carry; blocking findings refuse |
| `finding uncarry` | restores `pending` and review adjudication owed; defect stays |
| `finding add --classification behavior_regression` | `behavior_id` on the finding; requires `--behavior`; counted by `gdd bugs` |
| `finding add --classification structural_debt` | optional `declaration: {path, name}` and a computed `blocking` with `blocking_reason` (`introduced_by_goal` blocks; `present_at_base`, `not_at_head`, `no_declaration`, `undeterminable` do not); `--blocking`/`--non-blocking` refuse `invalid_value`; `gdd bugs` counts it as `structural_debt` |
| `goal start`/`goal amend --preserves` | a constraint node carrying the behavior's sentence and id, held to `constraint_evidence` |
| `goal start`/`goal amend --retires` | `goal.retires`; close refuses while any is still active |
| `goal close` | `verified: {goal_id, evidence_id, fingerprint, at}` on every preserved behavior; `goal.satisfied` with waivers `{behavior_id, why}`, `grain` per changed path, and `plan_divergence` |
| `goal cancel` from `satisfied`/`accepted` | retires what the goal established; drops its conflicts |

Cancelling a satisfied/accepted goal records behavior-target carries as `carried_resolved` in `closed_carried`: retirement, not local repair. Goal-target carries return to pending in `carried_returned`. Both fan-outs precede retirement, roll back on failure and write nothing in preview.

Outcome links, `group_deprecated` and the outcome-enabled switch: `outcome-rules.md`.

Capture follows code; amend corrects the record; remove follows removal. Behavior changes need a goal. Carried defects record target resolution, not a local fix. `finding recover` needs matching carry or waiver events; unsupported history refuses `invalid_value`.

## The four buckets

A plan's `### Behavior delta` partitions `behaviors --applies-to` on stream paths:

| Bucket | Meaning | At the goal |
|---|---|---|
| **Keep** | still true | `--preserves`; constraint evidence at close |
| **Replace** | made false | `--retires`; retired before close |
| **Amend** | inaccurate as written | `behavior amend --goal` once code lands |
| **Establish** | new facts | `behavior capture --goal` once code lands |

Close reports `unforecast_established`, `unforecast_amended`, `unforecast_retired`, `forecast_unmet` through `--deviation "<why>"`. Establish prose is loose; empty or unreadable forecasts zero. See `plan-rules.md`.

## Callout and anchor forms

```
> Preserves: B-…, B-…  (plan; copied to each goal)
> Retires: B-…, B-…    (likewise)
> Resolves: B-…, B-…   (defect-rooted plan)

// governs: none    // governs: B-…, B-…   // verifies: B-…
# governs: B-…      /* governs: B-… */     <!-- governs: B-… -->
--file-grain '<path>|<why ≥ 20 chars>'
--unaffected 'B-…|<why ≥ 20 chars>'
```

## Dispositions and views

- `governing_behaviors` on `status`, `next` and `goal.md`: `established`, `amended`, `retired`, `preserved`, `unaffected`, or `undisposed`, with `matched_path` and `grain`; `--full` adds the statement.
- Unreadable records: reads report `unreadable_behaviors`, catalog writes' fan-outs `unreadable_goals`; only `goal close` and audit refuse.
- A later commit that adds, moves or removes only whole-line `// governs:` / `// verifies:` comments (`.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`) does not make a goal's certification stale; any other code change does, and `goal close` refuses it as `certification_head_mismatch`.
<!-- governs: B-79f99dc2 -->
- `work done --changed` refuses `statement_unread` and `declaration_unclassified` where `goal close` would; give `--statement-read '<behavior-ref>|<judgement>'` for the first, and the judgement is honored at close. A behavior the goal captured, amended or retires is exempt from `statement_unread`.
- Later commits on a verified behavior's path mark it `stale` on `behaviors` and `bugs`; advisory only.
- `gdd audit --behavior-evidence` reports `meets_bar` per preserved behavior; a worklist, never a gate.
- Status: `active` or `retired`; ids never freed or renamed. History: Git.
