<!-- Process designer: Rodney Willis -->
# Work and Evidence Graph

`graph.json` is a directed graph conforming to `schemas/graph.schema.json`.

## Node types

`goal`, `success_criterion`, `constraint`, `risk`, `decision`, `hypothesis`, `requirement`, `architecture_element`, `specification`, `work_item`, `source_change`, `test`, `review`, `evidence`, and `finding`.

## Edge types

`derived_from`, `satisfies`, `constrained_by`, `depends_on`, `implements`, `implemented_by`, `tested_by`, `verifies`, `reviewed_by`, `blocked_by`, `invalidated_by`, and `supersedes`.

A `source_change` node records the paths one work item touched. `work done --changed <path>` is how implementation work writes one, linking it to the work item with `implements`; the generic `node add --type source_change` can also create one, and must assert its paths — a title is a label, never a claim about what changed. Paths are repository-relative with forward slashes, no `.` or `..` segments, no globs, and nothing that does not render as what it is — tested by `Default_Ignorable_Code_Point` together with the control and separator categories, and by refusing every space but U+0020. Naming categories was still an enumeration: U+034F is Mn and U+3164 is Lo, and both render as nothing. This does refuse a filename containing ZWJ or ZWNJ, which are legitimate in Persian and in emoji sequences — accepted deliberately, because a recorded path is read by a person deciding whether a behaviour was addressed; both writers refuse anything else, and `goal close` refuses again over whatever it reads, so no route puts an unchecked path into the overlap check. A node moved to `superseded` or `invalidated` stops counting, which is how a change recorded in error is taken back — `node status` requires `--reason` for that move and records it, because withdrawing a path from the overlap check is also how a binding behaviour could be made to go unseen. `goal close` reads these to compute which recorded behaviours govern the code a goal changed. The dashboard reads them too, but only for work that has not finished — a node written by `work done` arrives at the moment the item becomes terminal, so it is never the thing that moves a row off `Not Started`.

## Invariants

1. Node IDs are unique and stable.
2. Every edge endpoint exists.
3. A node cannot depend on itself.
4. Evidence identifies its subject, verdict, observation time, and source reference.
5. A passing evidence node is inadmissible when it or any premise it depends on is invalidated.
6. Findings marked `blocking` prevent satisfaction until resolved or explicitly waived by an authorized decision.
7. Work provenance is explicit (`human`, `product`, `engineering`, `defect`, `research`, `operations`, `migration`, or `plan` for an item minted from a plan's `### Work` row).
8. Work items are dashboard-visible by default. Set `attributes.dashboard` to `false` only for an internal step that is not a major development task.

## Invalidation

Changing a node invalidates downstream nodes reached through semantic dependency edges. The controller records an `invalidated_by` edge and an event for every affected node. Historical evidence remains in the graph but no longer satisfies completion.
