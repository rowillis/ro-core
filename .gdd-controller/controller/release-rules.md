<!-- Process designer: Rodney Willis -->
<!-- governs: B-3c9a6315 -->
# Release and Slice Rules

Author note: keep this sheet under 10,000 bytes. Put rationale in `plan-policy.md`, not here.

Reasoning in `plan-policy.md`; plan lifecycle in `plan-rules.md`.

## The slice ledger

One callout line per slice with a recorded state, under the plan title:

```
> Slice <n>: emitted <GOAL-id>
> Slice <n>: emitted <GOAL-id> (cancelled)
> Slice <n>: deferred — <reason>
> Slice <n>: deferred — <reason> (undropped by <actor> on <YYYY-MM-DD>)
> Slice <n>: dropped — <reason>
```

`<n>` is positive, no leading zeros; `<reason>` is one line of twenty or more characters, and ` -- ` means ` — `. Only `plan emit` and `plan slice` write these; the first write backfills `emitted` for `> Goals:`.

| State | When |
| --- | --- |
| emitted | an `emitted` line (or, with no `> Slice` line, a `> Goals:` position) whose goal is not cancelled |
| deferred | a `deferred` line |
| dropped | a `dropped` line |
| unemitted | a slice a Work row or line names and nothing above covers, including one whose goal is cancelled (`cancelled_goal`) |

Pending = unemitted + deferred, reported only for alive plans with a readable ledger and an emitted goal or `> Slice` line.

## Refusals

| Code | Refused when |
| --- | --- |
| `slice_ledger_unreadable` | invalid `> Slice` form, duplicate slice or goal, or live `> Goals:` entry without `emitted`; the command names it |
| `slice_reason_unjustified` | `plan slice --reason` under twenty characters trimmed; carries `given` and `minimum: 20` |
| `slice_not_dropped` | `plan slice --undrop N` on a slice that is not dropped |
| `slice_unknown` | `--slice N`, `--defer N`, `--drop N` or `--undrop N` names a number in no Work row and no `> Slice` line |
| `slice_emitted` | the slice is emitted and its goal is not cancelled; names it |
| `slice_dropped` | `plan emit --slice N`, `--defer N` or `--drop N` on a dropped slice; `--undrop` first |
| `slice_contract_missing` | `plan emit --slice N` with no `--outcome`/`--success` and no group, `Outcome:` line or criterion for N |
| `slice_contract_unreadable` | a line of `### Acceptance criteria` outside the slice-group forms; names plan and line |
| `no_such_constraint` | `Constraint:` matches no linked idea constraint, or no idea is linked; names plan, slice, line, fragment |
| `ambiguous_constraint` | a `Constraint:` line matches several linked idea constraints; lists `matched` |
| `plan_not_alive` | `plan slice` on a Parked or Dropped plan |
| `plan_terminal` | `plan slice` on a Converted or Closed plan |
| `invalid_value` | valued `release order --remove`, B after B, multiple slice verbs, a nonpositive or noninteger slice, a multiline `--reason` |
| `missing_argument` | `plan slice` without `--plan`, a verb or `--reason` |
| `unknown_release` | a release command names no release |
| `release_not_planned` | `release add-goal` on a release past `planned` |
| `already_grouped` | `release add-goal` names a goal the release already holds |
| `batch_not_complete` | `release add-goal --from-batch B` while B is not `complete` |
| `batch_already_joined` | `release add-goal --from-batch B` after B joined a release; names it as `joined_release` |
| `batch_members_partial` | `--from-batch` with `--goal` not naming exactly B's members, or a plain `--goal` naming a member of a complete batch |
| `release_finished` | `release order` on a deployed/cancelled release |
| `schema_violation` | `release order` reads a record off its schema |
| `nothing_to_emit` | `plan emit --all` with every slice emitted, deferred, dropped |
| `not_a_member` | `release order --goal` or `--after` is not in `goal_ids` |
| `already_ordered` | `release order` repeats an existing edge |
| `no_such_order` | `release order --remove` names an absent edge |
| `release_order_cycle` | the edge closes a cycle; `details.cycle` gives the shortest path from `after` |

## Slice-group form (`### Acceptance criteria`)

```
**Slice <n>: <label>**

Outcome: <one line>

Constraint: <fragment>    optional, repeatable: this slice owns the idea constraint it matches

<k>. <criterion>
   <continuation>          joined after one space
   - <sub-bullet>          joined after "; ", marker dropped, any depth
```

Only blanks, group headings, one `Outcome:` per group, `Constraint:` lines, numbered criteria and indented continuations. Title: `<plan title>: <label>` unless `--title` overrides. A slice inherits the constraints it claims and the unclaimed ones, not other groups' claims.

## What each command writes

| Command | Writes |
| --- | --- |
| `plan emit --all (--release R \| --new-release NAME \| --new-batch NAME)` | a goal per remaining slice (`--slice N`), the release (kind `batch` with `--new-batch`), consecutive `release order` edges; a later refusal lists `emitted`; exactly one of the three flags, else `missing_argument` |
| `plan emit [--slice N]` | the goal, `> Goals:` appended, `> Slice N: emitted <goal>`; returns `slice`, `plan_slices_pending`, and `constraints_not_inherited` for constraints only other slices claim |
| `plan slice --defer/--drop/--undrop N --reason R` | one `> Slice N:` line, no goal and no event; a repeat with the same reason is a replay |
| `goal cancel` | ` (cancelled)` on the goal's `emitted` line in a live plan |

## Release order

`order: [{ goal, after, recorded_by, recorded_at }]`, sorted by goal then after, removed when empty (`--remove` restores bytes). Allowed in `planned` or `ready`; `release.ordered` reaches only the waiting goal's stream. `gdd queue` excludes members as `{ id, reason: "ordered_after", after: [...] }` until predecessors are satisfied or accepted. Merges follow topological order, ties by `goal_ids`.

<!-- governs: B-399112e4 -->
## Full-suite composition verification

`release verify --release R --summary S` executes `test all` at clean integration HEAD, plus surfaces check and the CI validator in the process source, the observation names run, commit, counts, failing names and gate results. Exit-only runners mark counts unavailable. Supplied `--verdict`, `--full-run`, CI-source flags and partial `--path` scopes refuse `invalid_value`.

Member closing observations and code commits must be committed ancestors of HEAD, else `member_not_merged`. A dirty tree refuses `full_run_unreadable`; changing HEAD or application inputs mid-run refuses `full_run_wrong_commit`. Replay at the same HEAD executes nothing. Member audits are rechecked under write locks without recertification.

Merge main and land every member first, then verify and ready. Ready and deploy need a current passing full-run claim, even for one member; legacy claims need reverification. New failure replaces pass; membership or member events stale claims (`composition_stale`). Commits after the run may touch only `.gdd/`, else `full_run_wrong_commit` names commit and path. Failures block readiness (`composition_unverified`).

A batch (a release of kind `batch`) ships nothing. The passing `release verify` that finds every member satisfied or accepted and landed stores the batch's status `complete`, once: a later run, passing or failing, does not change it, and `gdd releases` and `release status` read `complete`. A failing run leaves it `planned`. Verify on a `joined` or `cancelled` batch refuses `illegal_transition`. `release ready` and `release deploy` on a batch refuse `batch_ships_nothing` and name `release add-goal` on a deployable release as the route; `gdd next` offers no ready or deploy action, and its goals are accepted with `goal accept` as goals in no release are. A record with no `kind` is a release. `release add-goal --release R --from-batch B` moves every member of the complete batch B to the planned release R in one write: each member's integration branch becomes R's, B's status becomes `joined` and its `joined_release` names R, and `gdd releases` hides B unless `--history`. R being a batch refuses `batch_ships_nothing`.

`--rerun-failed` re-runs only the newest composition run's failed tests, carrying its other results forward against the snapshot every run records; a first run needs no flag. That entry must be a controller failure (`composition_not_failed`) still readable as recorded (`full_run_unreadable`); an undrivable runner or changed environment or input refuses `test_rerun_stale`. It carries `narrowed: { parent_run, reran, carried_forward }` and merged `counts`, judged a full pass.

Bound failed behaviors reopen reached satisfied members with repair work, file defects on accepted members without reopening them, and list unrelated ones; unknown or retired ones stay visible as `defects_unfiled`. Failed tests create blocking coder findings on members reached by bound paths or closing behaviors; unattributed ones create person-owned release findings. A passing run resolves release findings, keeping history; repair, findings, defects and the observation roll back together on write failure.

## Who reports pending slices

| Read | Carries |
| --- | --- |
| `gdd next` | `plan_slices_pending` beside every answer; `emit_plan_slice` (`human_authorization_required`) when no goal is selected, or the goal's action is `none` and a slice is unemitted; a deferred slice is never the action |
| `goal close`, `goal accept` | `reminder` and the goal's plan element |
| Before you accept | `Plans with slices not emitted`, inside the digest |
| `gdd plans` | `slices: { pending, emitted, dropped, problems, reminder, commands }` |
| unreadable ledger | `plan_slices_unreadable: [{ plan, problems }]`; readers never refuse on it |
