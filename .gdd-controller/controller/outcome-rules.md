<!-- Process designer: Rodney Willis -->
# Outcome Rules

An **outcome** is a present-tense statement of what the product does for its users, filed under a person-confirmed **area**. Behaviors are the technical rules that support outcomes (constitution articles 11 and 13). This sheet lists what each outcome, area and link command writes and what it refuses.

## Records

- `.gdd/outcomes/O-<8 hex>.json` (`schemas/outcome.schema.json`). The id is `hashId("O", statement, created_at, actor)` — the trimmed statement as first given, the instant the controller stamped, and `--actor` — so two branches never collide and the id survives every amendment. Statement 10–400 characters. `status`: `proposed` | `confirmed` | `retired`; `kind`: `delivered` | `standing`.
- `.gdd/areas/AREA-<slug>.json` (`schemas/area.schema.json`). The slug comes from `--slug` or the name, at most 40 characters, and never changes. Name 3–80 characters, unique among non-merged areas; description up to 400. `status`: `proposed` | `confirmed` | `merged` (with `merged_into`).
- Each record keeps `approvals` (`{ action, approved_by, at }`) and an append-only `history`. No event log; git is the rest of the history. Records are never deleted and ids are never freed.
- A behavior carries exactly one of `supports` (non-empty `O-` ids) or `plumbing` (`{ protects, reason ≥ 20 }`), plus an append-only `reclassified`. `group` is deprecated: never written, never shown, preserved on disk as found.
- **Outcome-enabled**: `.gdd/outcomes/` holds at least one `confirmed` outcome. Before that, links are accepted but not required.

## Commands

| Command | Writes | Approval |
| --- | --- | --- |
| `area propose --name N [--slug S] [--description D]` | a `proposed` area | actor |
| `area confirm --area A` | → `confirmed` | person |
| `area rename --area A --name N [--description D]` | name/description; id unchanged | person |
| `area merge --area A --into B` | every outcome in A moves to B (`area_merged` history row); A → `merged` | person |
| `areas [--history]` | read: areas with outcome counts per status; merged ones only with `--history` | — |
| `outcome propose --statement S --area A [--standing] [--goal G] [--source-goal G]… [--source-idea I]… [--source-plan P]…` | a `proposed` outcome; `--goal` sets `proposed_by.goal_id` and joins `source.goal_ids` | actor |
| `outcome confirm --outcome O [--statement S]` | → `confirmed`; `--statement` restates it (id kept, old wording in history as `from`) | person |
| `outcome reject --outcome O --reason R` | a proposal → `retired` with a `reject` row; every behavior linking it loses the link and is listed in `retired.unlinked_behaviors` (`now_unlinked` names those left with none) | person |
| `outcome amend --outcome O [--statement S] [--area A] [--goal G]` | statement and/or area; `--goal` joins `amended_by` | actor while proposed; person once confirmed |
| `outcome retire --outcome O --reason R [--superseded-by O2] [--reassign-to O2]` | → `retired`; `--reassign-to` relinks every supporting and plumbing behavior in the same transaction | person; an agent may withdraw its own unlinked proposal |
| `outcome show --outcome O` / `outcomes [--area A] [--goal G] [--status S] [--history]` | read | — |
| `outcome seed --from F [--dry-run]` | every area and outcome `confirmed` with a `seed` approval, every link; retirements only proposed | person (dry run: none) |
| `behavior capture` / `amend` `--supports O…` or `--plumbing-protects O --plumbing-reason R` | the link; amend replaces the other form and appends `reclassified` on a switch | actor |
| `behaviors --outcome O`; `behaviors --applies-to P` | read: supporters and protectors of O; `by_outcome`, `plumbing`, `unlinked` beside `anchored` / `reaching` | — |

## Goals, plans and ideas

- `goal start`, `plan to-goal`, `plan emit`, `idea to-goal` take `--outcome-id O…` or `--technical R` (R ≥ 20). Outcome-enabled, a new goal needs one (`--legacy-source` excepted). From a plan with neither flag, the goal inherits the `### Outcome delta`'s Deliver ∪ Change ∪ Propose ids (see `plan-rules.md`). Each outcome named gets the goal in `source.goal_ids`.
- `goal amend --outcome-id O…` adds (actor only) and replaces a technical declaration; `--withdraw-outcome-id O…` and `--technical R` need the amendment's approval.
- `goal close --unaffected-outcome 'O|why'` answers every overlapping behavior supporting or protecting O, except one also supporting an outcome the goal names; it is weighed after every other disposition, recorded as `unaffected_outcomes: [{ outcome_id, why, behavior_ids }]` on `goal.satisfied`; one that answered nothing is reported as `unaffected_outcomes_unused`.
- `goal close` returns `outcomes` (proposed first: statement, area, status `proposed`/`confirmed`/`restated`/`rejected`, `delivered` or `changed`, supporting behaviors) and, for a goal with outcomes or a technical declaration, prints them as text unless `--json`; `goal.md`, `status` and `next` show the same.
- `goal accept` requires every outcome the goal proposed or names to be reviewed.
- `idea refine --outcome-id O…` replaces `outcome_ids`; `--clear-outcome-ids` empties it; either bumps the revision. `--clear-outcomes` replaces `desired_outcomes` with the `--outcome` values in the same command, and `--clear-constraints` replaces `constraints` the same way; a clear that leaves the list unchanged is no change, and a clear that changes it bumps the revision. `idea to-plan` pre-fills Deliver from `outcome_ids` and Propose from `desired_outcomes`.

Every write takes `--dry-run`, which never needs an approver and writes nothing. Every id accepts an unambiguous fragment. An autonomous grant never stands in for `--approved-by` here.

## Refusals

| Code | Refused when |
| --- | --- |
| `human_authorization_required` | a person-approved command above without `--approved-by` (and not `--dry-run`) |
| `no_such_outcome` / `no_such_area` / `ambiguous_id` | an id matches no record, or several |
| `invalid_value` | a statement, name, description, slug, `--reason`, `--plumbing-reason` or `--reclassify-reason` out of bounds |
| `duplicate_area` / `duplicate_area_name` | the slug's file exists / a non-merged area has that name |
| `duplicate_outcome` | the same statement, instant and actor already minted that id |
| `area_unconfirmed` | filing, confirming or moving an outcome under an area that is not `confirmed`; merging into one |
| `area_merged` | confirming, renaming or merging a merged area |
| `same_area` | `area merge --into` itself |
| `already_in_status` | confirming what is confirmed, retiring what is retired |
| `no_change` | `area rename` / `outcome amend` that changes nothing |
| `standing_with_sources` | `outcome propose --standing` with `--goal` or `--source-goal` |
| `outcome_retired` | linking, confirming or amending a retired outcome |
| `outcome_has_support` | `outcome retire` while an active behavior links it and no `--reassign-to` |
| `outcome_linked_by_open_goal` | `outcome retire` while an in-flight goal names it |
| `outcome_state_unreadable` | a write that resolves an outcome or area finds a file that will not parse; readers report `unreadable_outcomes` / `unreadable_areas` instead |
| `catalog_write_incomplete` | a multi-file write failed; files already written are restored, or the refusal names those that could not be |
| `outcome_link_required` | `behavior capture` with no link in an outcome-enabled repository |
| `supports_and_plumbing` | both link forms at once |
| `plumbing_incomplete` | one plumbing flag without the other |
| `reclassify_reason_required` | `behavior amend` moving a supporting behavior to plumbing without `--reclassify-reason` |
| `group_deprecated` | `--group` on `behavior capture`, `behavior amend` or `behaviors` |
| `outcome_or_technical_required` | an outcome-enabled goal start or conversion with neither, or a withdrawal leaving a goal naming nothing |
| `outcome_and_technical` | `--outcome-id` with `--technical` |
| `outcome_not_named` | `goal amend --withdraw-outcome-id` naming an outcome the goal does not name |
| `outcome_waived_but_delivered` | `--unaffected-outcome` naming an outcome in the goal's `outcomes` |
| `unaffected_unjustified` | `--unaffected-outcome` with no `|` or a reason under 20 characters |
| `behavior_outcome_unlinked` | `goal close`, outcome-enabled, after the anchor checks: a behavior the goal captured or amended has no link |
| `outcome_unreviewed` | `goal accept` while an outcome the goal proposed or names is `proposed`; the details carry the confirm, restate and reject commands |
| `outcome_unlinked_behaviors` | `goal accept` while any behavior in a rejected outcome's `unlinked_behaviors` (the goal proposed or names it) now supports no confirmed outcome and is not plumbing, however many rejections it took |
| `outcome_not_proposed` | `outcome reject` of an outcome that is not `proposed` |
| `seed_invalid` | the seed file will not parse, fails `outcome-seed.schema.json`, or breaks a file rule (duplicate key or label, link forms, standing sources) |
| `seed_label_unknown` | a link names a label the file does not define |
| `seed_unknown_behavior` / `seed_behavior_retired` | a link names a missing or retired behavior |
| `seed_incomplete` | applying while an active behavior is not mentioned (the dry run reports these as `unassigned`) |
| `seed_already_applied` | an outcome already carries a seed from the same `repository` and `study` |

## Seeding

The dry run is the review document: `areas`, `outcomes` (label → minted id), `links` per class, `unassigned`, `proposed_retirements`, and `plumbing_share` per area. Ids are minted from the seed file's own `created_at` and `actor`, so the same file mints the same ids on every branch. Each proposed retirement is then run as `behavior remove --approved-by`, so a person approves it by name.
