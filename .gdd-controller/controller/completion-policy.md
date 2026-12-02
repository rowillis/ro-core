<!-- Process designer: Rodney Willis -->
# Completion Policy

A goal is `satisfied` only when the independent audit confirms:

```text
every success criterion has current passing evidence
AND every constraint has current passing evidence
AND every blocking risk is mitigated or explicitly accepted
AND no supporting node is invalidated
AND no blocking finding remains open
AND every required external effect is verified
AND graph and schema integrity pass
```

Evidence is current when it is not invalidated, its recorded subject fingerprint matches the current subject fingerprint when one is required, and no later current observation of the same subject contradicts it. The latest fingerprint-current verdict is the current belief: a later fail withdraws an earlier pass, the same way a later composition observation retracts a prior one. A criterion whose status is `failed` is not covered.

Risk profiles add predicates without adding lifecycle stages:

- medium and high risk require independent review evidence;
- high risk requires specialist review evidence;
- destructive or irreversible actions require rollback or recovery evidence;
- trust-boundary or regulated-data changes require security or privacy review evidence;
- breaking contracts or high-blast-radius migrations require compatibility or migration-rehearsal evidence.
- user-facing interaction changes require accessibility evidence;
- a deployed release requires deployment evidence for every grouped goal.

Origin adds predicates of its own, independent of risk:

- every goal stamped `certification_required` (every goal created by `goal start` or `idea to-goal`, unless `--legacy-source` was given) requires current, passing `certification`-kind evidence — see `.gdd-controller/controller/certification-procedure.md`;
- a live goal whose log holds `run.finished` must have at least one usage record for that goal. The check is inapplicable once the goal is satisfied, accepted, cancelled or migrated, so a historical run does not reopen a finished goal. Copilot has no session reader; a live goal whose only runs are copilot stays refused until some reader records usage.
- close requires every behaviour on the union of `goal.resolves` and `origin.defect_behavior_id` to be retired, or active with its `.defect` cleared. The union is taken unconditionally, every time, not only when `resolves` is empty: this is what keeps a `--from-defect` root owed even after `goal amend --withdraw-resolves` removes it from the promise list, since withdrawing edits `resolves` and cannot touch `origin`. `resolves` itself is written by `--from-defect` implicitly, by `--resolves` explicitly, and by inheriting a defect-rooted plan's live `> Resolves:` set at `--from-plan`. One close attempt reports every behaviour still owed, not only the first — the fix the goal claimed to make must actually have landed on the behaviour record, not only in code. As a consequence of the union rather than a special case of it, a goal snapshot written before `resolves` existed — carrying only `origin.defect_behavior_id`, as the nine pre-existing goals of that shape do — audits exactly as it always did.

A release carries two preconditions of its own, checked by the controller rather than by this audit. `release ready` refuses a grouping of more than one goal until `release verify` records what the goals proved *together* on one baseline — each proved its own criteria on its own branch, and nothing until then asserts they compose. Grouping itself establishes nothing about a member's own completion: `release create` and `release add-goal` refuse only a goal that is `cancelled` or `migrated`, so a release can hold goals still in flight, not yet satisfied, from the moment it is created. Member satisfaction is established later, by re-running every grouped goal's completion audit at `release verify`, at `release ready`, and again at `release deploy` immediately before the irreversible moment; each refuses `release_no_longer_satisfied` unless every member is `satisfied` or `accepted` and still passes. None of these is a second check of something confirmed at assembly, because assembly confirmed nothing.

`satisfied` is objective. `accepted` is a separate transition and always requires a named person: `goal accept` refuses without `--approved-by`. No goal-level setting removes that. `satisfied` is computed from criterion and constraint evidence, so it is exactly as good as the criteria were, and whether the outcome is actually wanted is a judgement no predicate can make — which is why the person is not optional. An autonomous run reaches `satisfied` and stops there. Before acceptance the person is shown **Before you accept** — every decision answered, deviation, minor finding and note the goal carries — and `goal accept` takes an optional `--reviewed <digest>` of that list as it now reads, refusing `review_stale` when the list changed since; without one (Rodney Willis's decision) it accepts, returns the list whole, and records `reviewed: null`.

<!-- governs: B-ea2306b3 -->
A certified subject's risk budget is 2 lightweight, 3 medium, or 5 high rounds, counted from `certification.answered` events and fixed at the lowest risk level the goal has held, with a hard circuit-breaker cap at three times that budget (6 lightweight, 9 medium, 15 high) plus any rounds granted by a person. Below the hard cap, certification does not stop for a person when rounds fail, and clean zero-finding reviews promote to PASS in a single pass. Once a subject's counted FAIL rounds have spent its initial risk budget (at least 2 lightweight, 3 medium, or 5 high rounds plus any human-granted rounds), any new finding or `still_failing` assessment that affects no `SC-*` success criterion and names no behavior the goal answered for (preserved, resolved, retired, captured, amended, waived, or marked unaffected) is filed as a defect on the named active catalog behavior(s) — preserving any already open `.defect` without error — and recorded as a non-blocking deferred defect on the goal without failing the round, while findings affecting any `SC-*` criterion or any behavior the goal answered for still fail up to the hard cap. Once counted FAIL rounds on a subject (excluding unreadable-report correction retries and minor-agreed contests) reach its hard cap, `certify run` refuses `round_cap_reached` and raises or reuses a person-only decision granting further rounds, narrowing the criterion, or filing the remainder as defects; narrowing or filing still requires a passing certification round answered after the person's answer before close.

A goal that was given up on is not audited for completion. Once it is `cancelled` or `migrated`, every predicate above becomes inapplicable, because nobody is claiming the goal met them — a goal abandoned in flight never finished, and a goal refused after completing has had its claims withdrawn. `graph_integrity` is the exception and applies in every status: corrupt state is corrupt whatever the goal's status, and every other predicate reads the same nodes.

## The audit proves the criteria, not the outcome

`satisfied` is computed from criterion and constraint evidence, so it is exactly as good as the criteria were. Before closing, say whether the outcome as written actually landed — not only whether each criterion passed. When every criterion has passing evidence and the outcome plainly did not land, the defect is upstream in the criteria: raise a finding, or amend them and produce the evidence the amended claim now needs. Closing anyway records a satisfied goal that asserts something untrue, which no later audit will catch, because every predicate it runs already passed.

This is a judgement, not a predicate. It cannot be computed — a validator that could tell whether the criteria captured the outcome would not need the criteria — and making it a gate would recreate the approval checkpoint the process does not have. It is stated here because it is the one question the audit structurally cannot ask itself.

Legacy migration may preserve a released goal as `migrated` with historical completion evidence. It is not silently re-certified under current validators.
