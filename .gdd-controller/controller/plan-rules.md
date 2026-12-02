<!-- Process designer: Rodney Willis -->
<!-- governs: B-3c9a6315 -->
# Plan Rules

Author note: keep this sheet under 10,000 bytes. Put rationale in `plan-policy.md`, not here.

Rules for `plan-policy.md`. Slices: `release-rules.md`.

## Refusals

| Code | Refused when |
| --- | --- |
| `both_roots_given` | both `> Idea:` and `> Resolves:` are present; specify, emit, convert, and goal start refuse; drop and close accept |
| `no_such_behavior` | `--defect` or `--resolves` names a behavior id that does not exist |
| `behavior_not_active` | `--defect` names a retired one |
| `no_defect` | `--defect` names one carrying no `.defect` |
| `invalid_value` | one behavior id given twice on a command |
| `no_such_defect` | `plan emit --resolves B-…` names an id not on the plan's own `> Resolves:` callout |
| `duplicate_prototype` | `plan prototype` runs twice |
| `plan_has_no_goals` | `plan close` before a goal was emitted |
| `input_forms_unreadable` | conversion finds an `### Input forms` item above **Departs from the obvious** not in the form `- **<input>** — <usage> — accepts: <forms> — because: <reason> — otherwise: <outcome>`, or a second subsection; names each line |
| `input_forms_unauthored` | conversion (no `--input-form`) while `### Input forms` is the stub. Write rows, or **Departs from the obvious** and `_None: every input follows its type's convention._` (`input_forms_none`, the first departure its reason) |
| `input_forms_required` | `goal start --from-defect` (or `idea to-goal`) with no `--input-form` |
| `input_forms_unjustified` | `--input-form 'none\|<why>'` with a reason under twenty characters |
| `plan_divergence_unstated` | `goal close` finds a Behavior delta difference, unreadable forecast, or Change outcome lacking `amended_by` (`outcome_forecast_unmet`), without `--deviation` |
| `outcome_delta_unproposed` | conversion while an Outcome delta Propose item names no id |
| `outcome_delta_unreadable` | conversion while the Outcome delta is unreadable; names the lines |
| `plan_closed` / `plan_not_alive` / `plan_status_unknown` | conversion, `plan emit`, `plan specify`, `plan close` on a Closed plan (`plan_closed`); those and `plan approve` on a Parked or Dropped (`plan_not_alive`) or other-status plan (`plan_status_unknown`). `plan approve` accepts Closed |
| `plan_not_approved` | `goal start --autonomous --from-plan` or `goal grant` while approval is `none`/`stale` |

Also refused: `plan specify` while Workflows is undrafted, the idea is not `open`, or the plan is Parked or Dropped; `plan to-goal` and `plan emit` while any level is undrafted.

## What each command writes

| Command | Writes |
| --- | --- |
| `plan new` | the document under `.gdd/plans/`: title, `> Status: Planning`, the root callout (`> Idea:` or `> Resolves:`), the three section headings; in the third, `### Input forms`, `### Work`, `### Outcome delta` (pre-filled from an idea) and `### Behavior delta` stubs |
| `plan prototype` | `<plan-slug>.prototype.html` beside the plan, once |
| `plan specify` | `> Status: Specifying`, `> Preserves:` from `--preserves`, `> Retires:` from `--retires`; reports `behavior_delta`, `input_forms` and `outcome_delta` state and problems; never refuses on them |
| `plan emit` | one goal per call, `> Goals:` and `> Slice N:` appended; live Preserves/Retires narrowed to the slice's Work paths unless overridden; on a defect plan `--resolves` (default: live set), `dropped_callouts`, `not_inherited` |
| `plan to-goal` | one goal, `> Status: Converted`, whole live `> Resolves:` set |
| `plan close` | `> Status: Closed`; reports `unkept_forecast`, `deferred_behavior_work`, `dropped_promises`, `unreadable_behavior_delta`, `unresolved_defects` |
| `plan drop --reason` | `> Disposition: Dropped` |
| `plan approve --approved-by` | `> Approved-by:` and `> Approved: <time> v1 sha256:<digest>`, Converted and Closed included |
| `idea park` / `idea discard` | `> Disposition: Parked` / `Dropped` on every in-flight plan whose `> Idea:` names the idea |

Section prose is the author's; the plan and its prototype are the only hand-edited files under `.gdd/`. Nothing reads a plan to decide completion.

<!-- governs: B-d1a9ab15 -->
## Diagrams

Expected, not gated. Each level carries substantial Mermaid diagrams: architecture at Concept; workflow and sequence at Workflows; state, data-flow, and entity at Specifications; any other kind that helps. A section with none says why in one line. No command reads a diagram and nothing refuses for one missing.

`> Status:` tracks drafting (Planning, Specifying, Converted, Closed); `> Disposition:` tracks whether work is alive (absent, Parked, Dropped). `> Idea:` uses Concept, Workflows, Specifications; `> Resolves:` uses Diagnosis, Fix, Verification.

## The Outcome delta

Above Behavior delta: `**Deliver**` lists existing outcomes; `**Change**` forecasts `outcome amend --goal`; `**Propose**` lists new outcomes. Conversion carries all three unless `--outcome-id` or `--technical` replaces them.

## The four buckets (`### Behavior delta`)

| Bucket | Meaning | Bound by |
| --- | --- | --- |
| **Keep** | must still be true | `--preserves` → `> Preserves:`; narrowed per slice; a goal constraint |
| **Replace** | this work makes these false | `--retires` → `> Retires:`; narrowed per slice; `goal close` refuses until retired |
| **Amend** | same subject, no longer accurate as written | no callout; `behavior amend --goal <goal>` after the code lands; on a stream plan name the owning goal id whole on the entry line |
| **Establish** | new facts this work will make true | nothing; `behavior capture --goal <goal>` after the code lands |

House form for a bucket lead, at the head of a line: `**Keep** — …`, `**Keep**: …`, `**Keep** (note) — …`, or bare `**Keep**` over a list. Any other spelling (`**Amend:**`, `#### Amend`, a table cell) is refused by name and line; no sentence in the subsection may open with a direction word.

`plan emit` uses unstamped `### Work` rows for the slice and shared rows. A behavior reaches the slice when its `applies_to` overlaps a Work path either way, directories and globs included. Others go to `not_inherited` as `{ callout: "preserves" | "retires", behavior_id, reason: "outside slice paths" }`, with a change line. With no Work paths, all inherit and `narrowing` reports `{ state: "skipped", reason: "no work paths" }`. Explicit `--preserves` or `--retires` replaces only its callout; `plan to-goal` inherits all. Retired entries go to `dropped_callouts`.

How a bucket is read at `goal close`:
- `_None yet._` or an emptiness word (`none`, `nothing`, `n/a`, `no <x>`) in four words or fewer forecasts zero; every capture is then a `--deviation`.
- Prose naming no id is loose: any capture satisfies it.
- Ids only: measured against those ids. Mixed id and prose: loose.
- Nested items and wrapped lines belong to the list item above; labels, notes, blockquotes and comments are chrome; samples are dropped.
- Unreadable (open fence or comment, second `### Behavior delta`, non-house-form lead, stranded bucket, raw HTML, bare rule line, table cell naming a direction): forecasts zero and is itself a difference.
- A `####` heading inside the subsection ends the bucket above it; ids under it are `noted_not_forecast`, reported by `gdd plans`.

Directions measured at close: `unforecast_established`, `unforecast_amended`, `unforecast_retired`, `forecast_unmet`. Any difference is `plan_divergence_unstated` until `--deviation "<why>"` (≥ 20 chars, repeatable) names it.

## Callouts

Only commands write `> Status:`, `> Disposition:`, `> Idea:` or `> Resolves:`, `> Goal:` (simple) or `> Goals:` (stream), `> Preserves:`, `> Retires:`, `> Prototype:`, `> Approved-by:`, and `> Approved:`.

## Lifecycle

| Status | Moves on |
| --- | --- |
| Planning | `plan specify` |
| Specifying | `plan emit`, `plan to-goal`, `plan close` |
| Converted | `plan approve`, then `goal grant` on its goal |
| Closed | `plan approve` |

A plan is not a phase gate, evidence, or a parent.
