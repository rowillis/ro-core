<!-- Process designer: Rodney Willis -->
# Reference Scenarios

These scenarios exercise the process shape; they are not mandatory ceremonies.

## Ambiguous need to goal

Capture a need with only a title and problem statement. Pressure-test its evidence and alternatives, refine the need, and optionally specify solution options and major work. Turn it into a plan with `idea to-plan` when the outcome still needs working out, or straight into a goal with `idea to-goal` when an observable outcome and measurable criteria are already derivable. Preserve idea provenance, but do not use discovery evaluation as completion evidence.

## Lightweight documentation correction

Create a lightweight goal with one observable link-check criterion, add documentation work, record validator evidence, audit, and close. No human checkpoint is needed because intent, authority, and risk are unchanged.

## Standard product change

Create a medium-risk goal with behavioral criteria. Add design or architecture nodes only where uncertainty requires them, decompose ready engineering work, implement, independently verify every criterion and constraint, then close. A release may group this goal, before or after it closes, with others being driven to completion together.

## High-assurance trust-boundary change

Create a high-risk goal and request a human decision using `trust_boundary_or_regulated_data_change`. After the decision, represent security and recovery work in the graph and attach independent evidence. Completion remains blocked until the risk-conditioned validators pass.

## Multi-person delivery

Assign independent ready nodes to specialists. Workers return changes and candidate evidence to one canonical writer. A different validator assesses consequential claims. The selection policy chooses from the merged graph; the team does not hand work through phase gates.

## Upstream invalidation

Run `gdd invalidate` on the changed premise. The controller walks the dependency closure, retires the affected evidence as inadmissible, raises a blocking finding, and blocks the goal. After the work is genuinely redone, `gdd revalidate` returns the stale claims to live and resolves the finding; fresh evidence must be recorded, because retired evidence is never revived.

## One-time migration

Review a proposed release-to-goal mapping, import each release once with `gdd goal start --legacy-source`, then run `gdd migrate seal`. Released legacy work becomes a `migrated` goal without current passing evidence; active work resumes in the goal loop. A repeat import is refused, and nothing is dual-written back to the legacy tree.
