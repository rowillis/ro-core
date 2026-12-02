Plan: Adversarial-certification
===============================================================================

> Status: Converted
> Goal: GOAL-2026-08-adversarial-certification
> Goals: GOAL-2026-08-adversarial-certification
> Preserves: B-d673d935, B-412ff7b7, B-fbaab17b, B-b9d90901, B-47475e64, B-03dc88cd, B-ce723ee9
> Idea: IDEA-2026-08-adversarial-certification
> Created: 2026-08-25

## Concept

Evidence in this process is overwhelmingly self-certification, and one goal proved what that is worth. As of 2026-08-25, of 433 evidence records, 367 are kind test, written by the agent that did the work and accepted by the same agent that closed the goal; independent_review is 54 and specialist_review is 2 — roughly 85% self-certified, a ratio that will keep shifting as more goals close and is dated here rather than asserted as fixed. Against that, GOAL-2026-08-refusal-reverses-the-work took eight review rounds and produced 49 findings, several of them unrecoverable data loss including files destroyed outside the repository and a delete unlinking through a parent symlink, and the test suite was green at every single round: 205, 220, 226, 230, 232, 234, 236, 238 passing. Green had no correlation with correct. What worked was adversarial review by something that had not written the code, and the class that six same-family rounds missed was found by a different vendor entirely. Two of the regression tests written during that goal passed against the commit the defect was found in, which is manufactured evidence proving nothing; the check that caught it was extracting the pre-fix controller and confirming each test failed there. Separately, the gate that would force a promise to be reasoned through can be bypassed today by starting a goal with no plan, or by peeling one straight off an idea.

Constraints:
- The controller never performs a certification. It is dependency-free with no daemon and no network, so it emits the brief and stores the verdict, exactly as it already decides identifiers and transitions while judgement stays with the worker
- Certifier identity is recorded rather than verified, like approved-by, so the diversity actually achieved is visible instead of assumed: a goal certified same-vendor and same-tier must read differently from one certified across families
- A certification whose findings cannot be reproduced by a third party is not a certification
- A passing verdict carries a basis of verified or unfalsified, both admissible, so that attacked it and failed is recorded as the weaker thing it is rather than laundered into a clean pass
- The root of a goal is checkable, never self-declared: either it comes from a plan, or it names a behaviour carrying an open defect. New work has no behaviour to falsify, so the bug-fix exemption cannot be claimed for it
- Certification is mandatory, not best-effort: a goal cannot close without it — unlike independent_review, which today only gates medium/high-risk goals and two specific triggers, certification applies to every stamped goal regardless of risk level
- A certifier is a single configured identity per checkout, not a ranked list to degrade through: named once by the adopter, reused until they switch it or it stops responding. When it stops responding, the failure is named and surfaced, not silently absorbed by falling back to a lesser choice - the same distrust of automatic self-repair the rest of this idea starts from
- idea to-goal is refused outright until behaviour-defect origin tracking exists: every idea converts through a plan for now. This is deliberately more restrictive than the eventual design - once a goal can name the open defect it fixes, idea to-goal reopens for that case - but until that tracking is built, allowing it on trust would let exactly the unauthorized-new-work case this idea exists to close back in through the one door still open
- A preferred cross-vendor reviewer, once named, is durable per adopter checkout: asked once, stored, and reused without re-asking until the adopter says switch or the stored reviewer stops working. This is operational preference, not canonical process state - closer to context.json or storage.json, which already hold per-checkout choices the controller reads but does not reason over, than to a goal or a behaviour
- Invoking the stored reviewer and recording its verdict are two separate steps, never one. The controller may run the invocation and hand back what it produced; only a worker's explicit evidence record turns that into a certification. An external tool's output must never reach canonical state without something human-legible between the two, or the invoking side becomes a second, unaudited way to write .gdd state
- A failing certification raises a blocking finding classified certification_failure and moves the goal to blocked through the same pathway every other contradicted claim already uses; it introduces no new goal status and no bespoke close-time behaviour

## Workflows

### Who is involved

- **The worker** — an agent or a person driving the goal loop, who now has two new obligations: name a root when starting a goal, and turn a certifier's raw output into an evidence record rather than letting the controller do either.
- **The certifier** — whatever the adopter has named: a cross-vendor CLI, a fresh same-family agent, or a person. It never touches `.gdd` state directly and is never assumed honest; its identity and reach are recorded, not verified, exactly as `--approved-by` already is.
- **The adopter** — names the preferred certifier once per checkout, and is the one who sees a loud failure when the stored certifier stops working and decides what to do about it.
- **The controller** — decides identifiers, transitions, and whether an invocation happened; it never decides whether the work is good, and its one new external action — running the stored certifier — hands back what it heard rather than acting on it.

### Naming a root

`goal start` gains a check it does not have today: it already reads `--from-plan` and `--from-idea` and records neither as a requirement. Now it requires one of two things, or refuses:

- `--from-plan PATH`, no longer accepted exactly as recorded today: the path must name a plan that exists, is alive — not `Converted`, not `Closed`, and carrying no disposition (`Dropped` or `Parked`), the same liveness `refuseDeadPlan` already enforces for `plan specify`, `plan close`, and the internal plan-funnel — and has every section (`Concept`, `Workflows`, `Specifications`) actually drafted, the identical check `emitGoalFromPlan` already runs before it will create anything. That three-part test is extracted as one shared predicate rather than duplicated, so every caller shares one definition of a valid plan. A self-declared string naming nothing, naming a plan already spent, or naming a two-line stub nobody has actually written a Workflows section for, is exactly the unchecked root the Concept's "checkable, never self-declared" constraint rules out, or
- `--from-defect B-…`, a new flag naming a behaviour whose record currently carries a `.defect` block. A behaviour named without one refuses — claiming bug-fix status for a behaviour that is not currently false is exactly the bypass this closes.

A bare `goal start` with neither refuses, naming both legitimate roots in the message. This is the one place the "bug fixes don't need a plan" carve-out lives: a real defect fix names the behaviour it falsifies and skips the plan; everything else goes through one. Both given at once is left to Specifications to settle — refuse the combination, or define which one wins the close-time obligation `--from-defect` carries and `--from-plan` does not.

**The plan check is not enough on its own when an idea is also in play, and an idea is in play far more often than the flag name suggests.** `goal start` already accepts `--from-idea` alongside `--from-plan` today, with no relationship required between them — verified directly: it validates the idea (open, schema-valid); the plan side gets no validation at all today, not even liveness, since `refuseDeadPlan` is never called from `goal start`'s own `--from-plan` handling — the liveness-and-drafted test above is itself new — and both are stored in `goal.origin` with nothing ever checking one against the other. `idea to-goal` always sets `--from-idea` internally before its own call into `goal start`, whether invoked directly by a person or funneled by `emitGoalFromPlan` — so this is not a rare combination, it is every idea-linked goal. Naming a live, fully-drafted plan proves reasoning happened somewhere; it does not prove that reasoning was for *this* idea. Left unchecked, `goal start --from-idea X --from-plan P` for any live, drafted `P` — someone else's plan, an unrelated one — produces canonical state indistinguishable from a genuine conversion: `goal.origin` records both, and `X`'s own `goal_ids` gains this goal, exactly as a real `idea to-goal --from-plan` conversion would. That is precisely the unauthorized-new-work door the Concept's own constraint says stays closed.

So: whenever `--from-idea` is given alongside `--from-plan` — which is always, for `idea to-goal`, direct or funneled — the named plan must actually belong to that idea, checked against the idea's own `plan_ids`: a controller-written, schema-required array, populated in ordinary operation only by `plan new` and `idea to-plan` (a one-time legacy-shape migration, `idea migrate-shape`, is the sole other writer, and only for an idea neither command has touched yet). The plan document's own `> Idea:` line is deliberately not the check: that line is exactly the kind of thing this process's own design has "you and the user edit directly," so trusting it would mean trusting a hand-editable string to prove a relationship — the identical mistake as trusting `--from-plan`'s mere presence, corrected here the same way. `plan_ids` is not literally tamper-proof in every storage mode — an adopter on filesystem-mode idea storage keeps snapshots as ordinary working-tree files, committed or gitignored at the adopter's own choice (this repository gitignores them; INSTALL.md recommends committing them for shared durable state), where hand-editing is an uncontrolled file write either way; ref-backed storage (this repository's own mode for ideas, storage.json aside) writes every change as a chained, compare-and-swap commit, which is harder to forge silently, not easier. Either way it is the strongest signal this process has: written by the controller under normal operation, and governed by the same "never hand-edit `.gdd` files" discipline every other canonical record already depends on, not a technical guarantee this plan invents.

This one rule, sitting inside `goal start` itself, needs no separate carve-out for `idea to-goal`. `idea to-goal` copies every flag its caller supplies (`goalFlags = new Map(context.flags)`) and always adds `--from-idea` before calling `goal start` — it has no root-check logic of its own to get wrong. A direct `idea to-goal --from-plan P` call is refused unless `P` is genuinely on that idea's `plan_ids`. The internal plan-funnel is not specially trusted either, and should not be: `emitGoalFromPlan` sources the idea it hands to `idea to-goal` from the plan document's own `> Idea:` line — the same hand-editable field the check above already refuses to trust — so the funnel is checked exactly as hard as a direct call, never exempted from it. A `plan emit`/`plan to-goal` whose `> Idea:` line was hand-repointed or forged is refused by this same rule, same as a direct call would be; one whose `> Idea:` line genuinely matches what `plan new`/`idea to-plan` recorded passes, because `plan_ids` genuinely lists it. No caller — direct, funneled, or otherwise — gets a pass; the funnel goes through by being honest, not by being the funnel, and Specifications must not read "the funnel already qualifies" as license to skip the check for it.

Left open, by design rather than oversight: a person could draft a real, fully-sectioned plan under an idea (`plan new --idea X`, so `plan_ids` genuinely lists it), write its Concept/Workflows/Specifications content by hand as this process expects, and call `idea to-goal --from-plan` directly instead of `plan to-goal` — skipping `emitGoalFromPlan`'s Preserves/Retires binding and the plan document's own Goals/Status bookkeeping. That is a bookkeeping loss, not a reasoning-gate bypass: the plan is genuinely `X`'s own, genuinely drafted, before the goal existed. Named here as accepted, not solved — unifying the two paths completely would mean routing every `--from-plan` root through `emitGoalFromPlan` itself, a larger restructuring than this plan takes on. The opposite edit has an opposite, equally unsolved effect: hand-removing a plan's `> Idea:` line makes `emitGoalFromPlan` route through bare `goal start` instead of `idea to-goal`, silently producing an idea-less goal from what was meant to be an idea's own plan. Nothing refuses this — an idea-less `--from-plan` goal is exactly as legitimate as any other — but a plan's idea link is only ever as durable as its own front matter, editable by the same hand that drafted the rest of it. Same class of accepted limitation, not a new one.

Also considered, not missed: nothing marks a plan "spent" except `Converted` status, which only `plan to-goal` sets, so a stream plan stays citable by `--from-plan` for as long as it is alive. That is not a bypass; it is what a stream plan is for — `plan emit` is meant to justify more than one goal over its lifetime, and every goal citing it still drafts its own outcome and success criteria fresh. What the checks above rule out is citing a plan that was never genuinely drafted, or was never genuinely this idea's own — not reuse of a real one.

A `--from-defect` goal owes the defect something at close, not only at start. Naming an open defect satisfied the root check on its own terms once; it does not satisfy it forever. `goal close` for a goal with a `--from-defect` origin refuses unless the named behaviour's defect has been addressed one of two ways: resolved while the behaviour stays active (`behavior amend --resolves-defect`, which clears `.defect` — the field is simply gone from the record), or the behaviour retired outright (`behavior remove`, for a defect fixed by removing the capability rather than correcting it). The check has to recognize both: `behavior remove` does not clear `.defect` on its way to `retired`, and `behavior amend --resolves-defect` refuses a retired behaviour outright, so treating only "the field is gone" as satisfying the obligation would deadlock exactly the removal path this process's own behavior lifecycle already expects. A retired behaviour satisfies the obligation regardless of whether `.defect` was ever formally cleared first — there is nothing left for the field to be true or false about. Naming an unrelated open defect and never touching it still closes nothing: the check that mattered was never "does an open defect exist somewhere," it was "did this goal address the one it named." The same requirement covers `idea to-goal --from-defect`, since it writes the identical origin shape and this predicate reads the origin, not which command wrote it.

This check is coarser than "did this goal fix the specific defect it named" — it only asks whether the named behaviour is now retired, or currently carries no defect. Two goals naming the same active behaviour both read as satisfied once either one resolves it; a goal naming a defect that unrelated work happens to fix also reads as satisfied. The same coarseness cuts the other way too: `behavior report-defect` is ungated except against a behaviour already carrying one, so an unrelated new defect filed against the same behaviour after this goal resolved its own re-blocks the close indefinitely, for a defect this goal never claimed and cannot itself resolve. Fingerprinting the defect text at goal-start and checking that exact text is what disappeared would fix both directions at once; this plan builds neither. Known and accepted for now, not a gap this plan closes.

**A scope call worth flagging rather than deciding quietly:** the idea's own wording leaves `idea to-goal` "refused outright... for now," reopening "once a goal can name the open defect it fixes" — as a later step. Since this plan is where that naming mechanism gets built for `goal start`, giving `idea to-goal` the identical `--from-defect` flag costs nothing beyond what this plan already builds, and avoids manufacturing a second goal just to reopen a door this one closes on the same idea's own terms. This widens the plan's literal scope by one flag reuse — flagged here for review rather than assumed.

```mermaid
stateDiagram-v2
    direction LR
    state "goal start" as gs
    [*] --> gs
    gs --> active: --legacy-source given
    gs --> refused: no --legacy-source, and neither --from-plan nor --from-defect
    gs --> refused: --from-defect names a behaviour with no defect
    gs --> refused: --from-plan is dead, or not fully drafted
    gs --> refused: --from-idea is given and the plan is not on that idea's plan_ids
    gs --> active: --from-plan qualifies
    gs --> active: --from-defect names a behaviour that currently carries one
    active --> [*]
```
`idea to-goal` is not a second decision: it always sets `--from-idea` and forwards whatever else its caller gave it, then reaches this exact check inside `goal start`. A direct `idea to-goal --from-plan P` call and the internal plan-funnel's call are subject to the identical rule, with no exemption for either — see the note on the funnel above.

`--legacy-source PATH`, shown above bypassing every other branch, imports already-finished external work and receives no certification stamp — it is a historical record entering the process, not new work this feature exists to gate. This is the same kind of trust the idea already extends elsewhere, not a new hole: nothing here verifies that a `--legacy-source` claim is honest, the same way `--approved-by` and `--certifier` are recorded rather than verified. A worker could misuse it to dodge both the root check and the stamp on genuinely new work; this plan does not close that, and does not claim to.

### Naming a certifier, once per checkout

Nothing is asked until a certification is actually needed. The first time `gdd certify run` is invoked and `.gdd/certification.json` does not exist, the command refuses `certifier_not_configured`, naming what is missing: a reviewer identity and how to reach it. The worker asks the adopter directly — this is a synchronous CLI with no daemon, so the controller cannot prompt anyone itself — and records the answer, naming who chose it:

```bash
gdd certify configure --reviewer "grok" --invoke "grok -p {brief} --cwd . --always-approve" --approved-by "<adopter>"
```

`--approved-by` is required here, refusing without it, as it is anywhere a person rather than the controller is the reason something happened: recording a reviewer choice with no name attached would make the manual-override exception below — an `--approved-by` record sitting next to a configured reviewer — indistinguishable from a reviewer nobody ever actually chose.

`{brief}` is a placeholder the invocation substitutes with the brief file's path at run time. The stored record — reviewer name and invocation template only, never a credential — lives in `.gdd/certification.json`, joining `context.json` and `storage.json` in the set of files true of one checkout and not committed.

That placement carries the same limitation `context.json` and `storage.json` already have, and this plan does not lift it. This process already has two event shapes — goal-scoped (`event.schema.json`, requiring `goal_id`) and idea-scoped (`idea-event.schema.json`, requiring `idea_id`) — and `certify configure` fits neither: it is checkout-scoped, running with no goal or idea necessarily in play. Durability specifically means *committed*, not merely "has an event": an event living only in an uncommitted, per-checkout file is exactly as erasable as `.gdd/certification.json` itself, so the fix is not "add a third event shape" but "add a new category of committed, checkout-level canonical state" — bigger than reusing an existing pattern, and more machinery than this plan takes on. Deleting `.gdd/certification.json` therefore erases the record of who configured what as completely as deleting `context.json` erases a stored preference today. A `--manual` record appearing where a reviewer was once configured is not detectable from canonical state alone; catching it is an audit-of-behaviour question, the same class of problem a dishonest `--approved-by` or `--legacy-source` already is, not one a checkout-local file can answer for itself.

Every later `gdd certify run` reuses this without asking again. `gdd certify configure --reviewer … --invoke … --approved-by …` run again is how an adopter deliberately switches. Nothing else changes it.

### Running a certification

Two commands, because a brief has value even where no automatic invocation exists:

- **`gdd certify brief --goal G [--work WORK-ID]`** always works, configured reviewer or not. It assembles the contract — outcome, success criteria, constraints, and the paths the goal recorded as changed — and prints it. Deliberately excluded, per the idea's own settled answer: prior evidence verdicts and any summary of what the author already believes was proven. An adopter with no automatable second vendor can still paste this into a person or a manual session and get a real review; this command is what makes certification possible without ever configuring `certify run` at all.
- **`gdd certify run --goal G [--work WORK-ID]`** assembles the same brief, invokes the stored reviewer's command with it, and prints exactly what came back — stdout, stderr, and the exit code — with **no interpretation**. It does not parse a verdict out of the transcript and does not call `evidence record` itself. Refuses `certifier_not_configured` if nothing is stored, and refuses `certifier_unreachable` — naming the exit code or the timeout — if the invocation fails, with no automatic fallback to a different reviewer: the adopter reconfigures deliberately, or a human authorizes the manual override below. The controller never silently substitutes one for the other.

`certify run` leaves a receipt behind whenever it actually invokes the stored reviewer — the goal id, a fingerprint of the brief, **a fingerprint of the transcript it printed back**, and when it ran. This receipt is deliberately not canonical `.gdd` state: it lives only long enough to be matched by one evidence record or to expire unused, the same ephemeral, checkout-local role `.gdd/certification.json` and `context.json` already play — read by the controller, never reasoned over as goal or behaviour state. This is the enforcement the idea's own Q-0010 was raised to get and the first draft of this plan dropped: without it, a worker can type a certification into existence without the controller ever having run anything, which is exactly the presence-without-verification failure the Concept's own evidence indicts. Fingerprinting the brief alone would still leave a gap: it proves *some* invocation happened, not which transcript the recorded verdict is actually about, so a worker could see a failing transcript and record a `pass` anyway with nothing on file to disagree. Fingerprinting the transcript too closes that — it ties the record to the specific answer that came back, and gives a later auditor something to check the transcript against if it's ever produced. It still cannot verify the verdict's honesty; that stays the worker's judgement, as the Concept says it must.

The receipt is also single-use and short-lived: the first evidence record that cites it consumes it — a second attempt against the same receipt finds it already spent and refuses, the same as a stale one would — and an uncited receipt expires after a short fixed window regardless, so a `pass` recorded well after a `fail` was found (whether or not the code was fixed in between) always requires a fresh `certify run` rather than reuse of stale evidence. The exact window is a Specifications-level number, not a Workflows-level rule. So is the interaction with the controller's own replay safety, which lets an interrupted command be re-issued as a no-op: Specifications must decide "receipt consumed" by the operation that consumed it, not by receipt state alone, or a legitimately repeated `evidence record` after an interruption stops being safe to retry.

The receipt also does not bind the work item `certify run --work WORK-ID` briefed as described so far: nothing stated yet stops a record naming a different `--subject` from consuming a receipt whose brief and transcript were never about that subject. This is the write-side twin of the read-side scoping question below; Specifications closes this one by keying the receipt lookup itself to `--subject`, and leaves the read-side question open.

Nothing here stops a different kind of gaming, either: running `certify run` more than once and only ever recording the attempt that came back favorable, letting every unfavorable receipt expire unused. Every check this plan builds still passes when that happens — the recorded transcript is real, its fingerprint matches, the receipt was live and unconsumed — because the gap is selection, not misrepresentation. Closing it would mean making every invocation durably visible whether or not a worker ever acts on it, which runs into the same committed-canonical-state question `certify configure`'s own audit trail already ran into above. Named here as an open gap, not solved by this plan.

One more temporal gap, inherited rather than introduced: nothing requires the certification to postdate the work it certifies. Evidence currency is a fingerprint of the subject's own attributes — for a certification recorded against the goal itself, the goal node's `outcome`, which stays fixed unless a later `goal amend --outcome` changes it (and an amended outcome deliberately stales evidence fingerprinted against the old one, so that specific escape route mitigates rather than widens this) — so, in the ordinary case where the outcome is never amended, certifying on day one and doing the actual work afterward leaves the record exactly as current at close as one written the day the goal actually finished. This is inherited parity with `independent_review`'s existing shape, which has the identical property today and which this plan claims no more than; named here rather than left implicit, the same as the other gaps already named in this section.

`evidence record --kind certification` now asks for proof in one of two ways, and which one is required depends on whether a reviewer is configured at all:

- **A reviewer is configured.** The record must supply `--transcript-fingerprint`, matching the transcript fingerprint on a live, unconsumed receipt from a `certify run` against this goal. Matching a receipt without matching its transcript would prove only that some invocation happened, not which one — exactly the gap the receipt exists to close. No matching, unconsumed receipt, no record.
- **No reviewer is configured.** `--manual` is required instead, naming that this certification came from `certify brief` pasted to a person or a session outside this tool. `--manual` is refused when a reviewer *is* configured — if `certify run` was available, using it is not optional — with one exception below.

The one exception is a human-authorized fallback: `--manual` alongside `--approved-by NAME` is accepted even when a reviewer is configured, for exactly the case `certifier_unreachable` describes — a configured reviewer that will not respond, and a person, not the worker, deciding to proceed without it for this one certification. Recorded this way the exception is never silent: a `--manual` record with `--approved-by` sitting next to a configured, working reviewer is a visible anomaly in the goal's evidence, auditable the same way any other `--approved-by` override already is, rather than a gap a worker walks through unnoticed.

Turning a transcript into a certification is otherwise an ordinary evidence record, carrying attributes new to `evidence record` and owned by the controller once set, the same protection `kind` and `verdict` already have:

```bash
gdd evidence record --goal G --subject WORK-ID --kind certification --verdict pass \
  --producer "opus/reasoning" --certifier "grok" --transcript-fingerprint "sha256:…" \
  --basis unfalsified \
  --summary "…"

gdd evidence record --goal G --subject WORK-ID --kind certification --verdict fail \
  --producer "opus/reasoning" --certifier "grok" --transcript-fingerprint "sha256:…" \
  --repro-command "node .gdd-controller/gdd.mjs survey --workspace ../markado --json" \
  --summary "…"

gdd evidence record --goal G --subject WORK-ID --kind certification --verdict pass \
  --producer "opus/reasoning" --certifier "a person, by name" --manual \
  --basis verified \
  --summary "…"

gdd evidence record --goal G --subject WORK-ID --kind certification --verdict pass \
  --producer "opus/reasoning" --certifier "a person, by name" --manual --approved-by "<adopter>" \
  --basis verified \
  --summary "reviewer configured but unreachable; adopter authorized proceeding without it"
```

- `--producer` names what did the work being certified, and `--certifier` names who actually answered — not who was asked. Both are recorded rather than verified, exactly as `--approved-by` already is; that closes whether the comparison happened, not whether either name is honest, which no string field can close. The controller compares the two and stores whether they matched — `diversity: "same"` or `"different"` — because that is the granularity a free-text identity actually supports. Telling a same-vendor-higher-tier certification apart from a genuinely cross-vendor one would need a vendor and tier taxonomy this plan does not build, and is named here as a known limit rather than guessed at.
- `--basis` applies to a **passing** verdict, and is required there: `verified` or `unfalsified`, the Concept's own distinction between "I confirmed this holds" and "I attacked it and it survived." A pass with no attempt to falsify it is not the same strength of pass as one that was attacked and held, and recording which one happened is what stops the weaker case from being laundered into an undifferentiated clean pass.
- `--repro-command` applies to a **failing** verdict, and is required there: the exact command a third party runs to check the finding a failure names, the concrete form of the Concept's "a certification whose findings cannot be reproduced by a third party is not a certification." Neither flag means anything on the other verdict — there is no finding to reproduce on a pass, and nothing to weigh as verified against unfalsified when a fail found something rather than surviving an attempt to find it.

```mermaid
sequenceDiagram
    participant W as Worker
    participant C as Controller
    participant R as Stored certifier
    participant A as Adopter
    W->>C: certify run --goal G
    alt no reviewer configured
        C->>W: refuse certifier_not_configured
        W->>A: which reviewer, and how to reach it?
        A->>W: names one, and how to invoke it
        W->>C: certify configure --reviewer --invoke --approved-by
        Note over C: checkout-local record only, same as context.json — deleting it erases this too
        W->>C: certify run --goal G (retry)
    end
    alt stored reviewer fails to respond
        C->>R: the assembled brief
        R--xC: no response, or a non-zero exit
        C->>W: refuse certifier_unreachable, naming the failure
        Note over W: no automatic fallback — reconfigure, or a human authorizes manual below
        W->>A: authorize proceeding without the configured reviewer?
        A->>W: --approved-by NAME
        W->>C: evidence record --manual --approved-by NAME --verdict … --producer … --certifier … [--basis … | --repro-command …]
    else reviewer responds
        C->>R: the assembled brief
        R-->>C: raw transcript
        C->>W: transcript, unparsed
        Note over C: receipt held — goal id, brief fingerprint, transcript fingerprint, timestamp; single-use, short-lived
        W->>W: read it, decide pass or fail
        W->>C: evidence record --kind certification --verdict … --producer … --certifier … --transcript-fingerprint … [--basis … | --repro-command …]
        Note over C: receipt consumed on first matching record
    end
```
The worker runs `certify configure`, not the adopter directly — the adopter is asked outside the tool and names an answer; nothing in this process lets an adopter invoke a controller command on the worker's behalf.

### When a certification fails

No new goal status and no bespoke close-time behaviour. `evidence record --kind certification --verdict fail` is an ordinary failing evidence record, and this codebase already has exactly one pathway for that: the subject work item moves to `failed`, a blocking finding is raised, and a blocking finding already moves the goal from `active`, `paused`, or `awaiting_human` to `blocked`. The only addition is a name for the finding the controller raises here — `certification_failure`, joining the existing `FINDING_CLASSIFICATIONS` list alongside `verification_failure` and `upstream_invalidation`. All three are classifications the controller can assign automatically when it raises a finding itself, but — like every member of that list — none is reserved: a person can hand-raise a `certification_failure` finding through `finding add --classification` the same way they can any other classification today. Joining the list is what lets a reader of the goal's findings tell which check produced which failure; it does not make the classification tamper-proof, and this plan does not claim it does.

A `certification_failure` finding resolves or waives exactly like any other: fix what the certifier found, or waive it under a resolved decision raised for that purpose. `gdd certify run` again, once the goal is unblocked, is how the next attempt happens.

### The completion audit

`goal close` gains one more admissible-evidence requirement, in the same shape `independent_review` already has: at least one current, passing, `certification`-kind evidence record is required before the goal can close. Evidence conventionally names the goal or a work item under it as `--subject`, but the predicate itself, like `independent_review`'s own completion check, reads by kind alone — current, passing, right kind — not by which subject a record names; any live node would technically satisfy it. Whether certification should scope tighter than that existing predicate is a Specifications-level decision, not assumed here; this plan does not claim tighter subject-scoping than `independent_review` already gets away with today. A goal with no certification evidence, or only a failed one, is not closable — the audit says so by naming the missing predicate, exactly as it already does for every other unmet completion requirement.

**Only a goal created after this ships carries the requirement.** The obvious shortcut — infer "new" from whether the goal has a checkable `--from-plan`/`--from-defect` origin at all — is wrong, and not hypothetically: `GOAL-2026-08-carrying-a-finding-forward` is `active` in this repository right now with `origin.plan` already set, from a plan written before this feature existed. Inferring "new" from origin data would ask it to certify anyway, and every adopter repository has the same shape of goal waiting. The requirement is instead stamped onto a goal at the moment `goal start` or `idea to-goal` creates it — a field on the goal itself, written once, never inferred after the fact. Every goal created once this ships carries it, except a `--legacy-source` import, which never does (see "Naming a root" above). Nothing already open when it lands does, and closes exactly as it does today. The root check and the certification requirement are consequently the same age: neither applies retroactively, and no adopter upgrading needs a migration step for goals already in flight.

`goal start` and `idea to-goal` are the only two commands that create a goal — `plan to-goal` and `plan emit` do not create one themselves; they call one of these two internally, as "Naming a root" above establishes, and `idea to-goal` has no root-check logic of its own besides what it inherits by calling `goal start`. Stamping the requirement inside those two functions therefore covers every path a goal can come into existence by, including a plan-funneled one, with nothing left uncovered outside them.

### What refuses

- `goal start` (and, by inheritance, `idea to-goal`) with neither `--from-plan` nor a validly-defect-carrying `--from-defect`, unless `--legacy-source` is given.
- `--from-plan` naming a plan that does not exist, is `Converted`, `Closed`, carries a disposition, or has any of `Concept`/`Workflows`/`Specifications` still undrafted.
- `--from-plan` given alongside `--from-idea` (always true for `idea to-goal`) naming a plan that is not on that idea's `plan_ids`.
- `--from-defect` naming a behaviour that carries no `.defect`.
- `certify configure` with no `--approved-by`.
- `evidence record --kind certification` missing `--producer` or `--certifier`.
- `evidence record --kind certification --verdict pass` missing `--basis`.
- `evidence record --kind certification --verdict fail` missing `--repro-command`.
- `evidence record --kind certification` with no `--transcript-fingerprint` matching a live, unconsumed `certify run` receipt when a reviewer is configured, or with no `--manual` when one is not — and `--manual` supplied when a reviewer *is* configured, unless accompanied by `--approved-by`.
- `gdd certify run` with no stored reviewer, or with a stored reviewer that fails to respond — named, not silently retried against a different one.
- `goal close`, for a goal stamped with the requirement, with no current, passing `certification` evidence.
- `goal close`, for a `--from-defect` goal, while the behaviour it named is still active and carries a defect — not necessarily the one originally named; see the coarseness note above.

## Specifications

### Data contracts

**`goal.schema.json`** gains two fields, both written once at creation and never amended afterward:

- `certification_required` (boolean, **optional** in the schema — not required). `GoalTx.commit` validates the full goal snapshot against this schema on every mutation, so a required field would refuse the very next `evidence record`/`work start`/`goal amend`/close on every goal already open when this ships, directly contradicting "nothing already open needs a migration step." Absence means exactly what it always meant for such a goal: no certification requirement, the same as today. `goal start` and `idea to-goal` write it `true` unless `--legacy-source` is given, in which case they write it `false` explicitly (so a legacy import is distinguishable from "predates this feature" in the data itself, not only by which goals happen to lack the field). No command ever flips it after creation — there is no `goal amend --certification-required` — since the requirement's whole point is that it is decided once, at the moment only `goal start`/`idea to-goal` can decide it.
- `origin.defect_behavior_id` (string, pattern `^B-[0-9a-f]{8}$`, optional). `goal.origin` today is `{ idea_id?, plan? }` with `additionalProperties: false` — there is nowhere legal for a `--from-defect` goal's behaviour id to live without this addition, and the close-time predicate that "reads the origin" (Workflows, "Naming a root") reads specifically this field. Written once, at creation, by whichever of `goal start`/`idea to-goal` accepted `--from-defect`; never amended, for the same reason `certification_required` never is.

Both additions keep `origin` and the goal document `additionalProperties: false` everywhere else — nothing new is accepted that these two fields don't name.

**`EVIDENCE_KINDS`** (lib/transitions.mjs) gains `"certification"`, joining `test`, `independent_review`, `specialist_review`, and the others already there.

**`OWNED_ATTRIBUTES.evidence`** (gdd.mjs) gains seven controller-owned attribute names, protected by the exact mechanism `kind`/`verdict`/`subject_id` already have (B-fbaab17b, preserved):

| attribute | type | required when | who sets it |
|---|---|---|---|
| `producer` | string | `kind: certification` | worker, via `--producer` |
| `certifier` | string | `kind: certification` | worker, via `--certifier` |
| `diversity` | `"same"` \| `"different"` | always computed when both above are present | controller, from `--producer`/`--certifier` (formula below) |
| `basis` | `"verified"` \| `"unfalsified"` | `kind: certification`, `verdict: pass` | worker, via `--basis` |
| `repro_command` | string | `kind: certification`, `verdict: fail` | worker, via `--repro-command` |
| `transcript_fingerprint` | string (`sha256:` + 64 hex) | `kind: certification`, reviewer configured | worker, via `--transcript-fingerprint` |
| `manual` | boolean | `kind: certification`, no reviewer configured | worker, via `--manual` |

`--attr` cannot set any of these directly, matching how `--attr kind=…` already refuses today.

**`FINDING_CLASSIFICATIONS`** (lib/transitions.mjs) gains `"certification_failure"`, joining `verification_failure` and `upstream_invalidation` in the same unreserved list — selectable by `finding add --classification` exactly as those two already are (Workflows names this plainly; it is not tamper-proof).

**`.gdd/certification.json`** (new, checkout-local, gitignored — joining `context.json` and `storage.json`):

```json
{
  "reviewer": "grok",
  "invoke": "grok -p {brief} --cwd . --always-approve",
  "approved_by": "rodney",
  "configured_at": "2026-08-26T00:00:00.000Z"
}
```

No credential field exists in this shape, matching the Workflows constraint that only a name and an invocation template are ever stored.

**`.gdd/.certify-receipts.json`** (new, checkout-local, gitignored, ephemeral — never validated against a committed schema, since it is deliberately not canonical `.gdd` state):

```json
{
  "GOAL-2026-08-example:WORK-0007": {
    "goal_id": "GOAL-2026-08-example",
    "work_id": "WORK-0007",
    "brief_fingerprint": "sha256:…",
    "transcript_fingerprint": "sha256:…",
    "created_at": "2026-08-26T00:00:00.000Z",
    "expires_at": "2026-08-26T00:30:00.000Z",
    "consumed_by_operation_id": null
  }
}
```

Keyed by `${goal_id}:${work_id}` when `certify run --work WORK-ID` was given, else by `${goal_id}:${goal_id}` — never by a bare work or goal id alone. `WORK-…` sequences are per-goal (`next_sequences` lives on each goal's own graph), so `WORK-0007` exists in many unrelated goals; a bare-work-id key would let `certify run --goal G2 --work WORK-0007` silently overwrite a live receipt that actually belongs to G1's own `WORK-0007`. The evidence-record lookup below matches on this same compound key — the goal named by `--goal` and the subject named by `--subject` both have to agree with what the receipt was actually minted for, not just the work id in isolation. One live receipt per subject-within-its-goal at a time; a second `certify run` against the same subject overwrites the first, which is correct, since only the most recent invocation should ever be citable.

### Formulas

- **Brief fingerprint** and **transcript fingerprint** both reuse the controller's existing `fingerprint()` (`lib/core.mjs`: a SHA-256 hex digest of `stable()`'s canonical, key-sorted serialization) — the identical function evidence-currency already fingerprints subject attributes with. The brief fingerprint is `fingerprint({ text: <the assembled brief's exact text> })`; the transcript fingerprint is `fingerprint({ stdout, stderr, exit_code })` over exactly what `certify run` printed back, so a transcript fingerprint changes if any of the three pieces the worker actually saw changes.
- **`--transcript-fingerprint`**'s required format is the literal string `sha256:` followed by the 64-character hex digest `fingerprint()` returns, so a malformed value is caught by shape before it is ever compared.
- **`diversity`** is `"same"` when `certifier.trim().toLowerCase() === producer.trim().toLowerCase()`, else `"different"` — the exact string-normalization Workflows' "granularity a free-text identity actually supports" language promises, stated precisely rather than left implicit.
- **Receipt TTL** is 30 minutes from `created_at`, expired past that regardless of use. Long enough for a person or an agent to read a transcript and decide; short enough that a receipt cannot be stockpiled across a work session or carried between days. `certify run` prunes expired entries from `.gdd/.certify-receipts.json` on every invocation, so the file never grows unbounded.
- **Receipt consumption** is keyed to the operation that consumed it, not to a bare boolean, so it composes with the controller's existing replay safety (`replayCheck`) instead of contradicting it — and the order of the two writes matters, because the receipt file and the goal's event stream are not one atomic write. `evidence record --kind certification` computes its own `operation_id` exactly as every other command already does. If the matching receipt's `consumed_by_operation_id` is `null`, the command proceeds through `GoalTx.commit` as normal — and only once that commit has durably appended the evidence event does it then write `consumed_by_operation_id` on the receipt. If a receipt is already marked consumed by a *different* operation, `evidence record` refuses `receipt_consumed`, naming the operation that already spent it. If the caller retries the identical command, `replayCheck` against the goal's own event stream — not the receipt file — is what recognizes the no-op: the receipt's `consumed_by_operation_id` is never itself read as proof a record landed, only ever written after one already has. This ordering leaves one narrow, named gap: a crash between the event committing and the receipt being marked consumed leaves the receipt live even though the certification was recorded, so a second, different operation could still consume it once more before it expires. Building out a single atomic write across two separate files to close that is more machinery than this plan takes on; it is named here rather than left for Specifications to imply away.

### Resolved decisions Workflows left open

- **`--from-plan` and `--from-defect` given together** on `goal start` (or, by inheritance, `idea to-goal`, direct or funneled): refused outright, `both_roots_given`, naming both flags. Neither command has a legitimate reason to receive both — a plan-funneled call never sets `--from-defect` itself, and a direct call gains nothing from supplying both that supplying the intended one alone would not — so refusing is simpler than defining a precedence nobody needs, and catches an almost-certainly-accidental combination as input validation rather than silently picking a winner.
- **Completion-audit subject-scoping**: certification's admissible-evidence check reads by kind alone, exactly matching `independent_review`'s existing predicate (current, passing, right kind, any subject) — deliberately not tighter. Introducing subject enforcement for only this one evidence kind, while every other kind stays kind-only, would be an inconsistency this plan does not introduce; if subject-scoping is ever wanted, it belongs as a change to the shared predicate both kinds go through, not a one-off carried by `certification` alone.
- **Receipt/work-item binding**, which Workflows named as open on the write side: closed, not left open, because the data contract already carries what's needed. A receipt is looked up by the compound key `${goal_id}:${subject}` that `evidence record --goal`/`--subject` names — not by "any live receipt for this goal." A `certify run --goal G --work WORK-A` receipt is consequently unreachable from an `evidence record --goal G --subject WORK-B`, because no receipt is stored under that key at all, and equally unreachable from a different goal's own `WORK-A` for the same reason. This is a lookup-key decision, not a new mechanism, which is why it belongs here rather than among the accepted, permanently-open gaps above it.
- **From-defect close-check**, restated precisely now that "Naming a root" named both directions of its coarseness: `goal close` for a `--from-defect` goal requires the named behaviour to be either retired, or active with no `.defect` block — checked once, at close time, against current state. This plan does not attempt to fingerprint which specific defect text was present at goal-start, in either direction; that stays a named, accepted limitation, not a Specifications-level gap left to guess at.

### Command surface

New commands:

- `gdd certify configure --reviewer NAME --invoke TEMPLATE --approved-by NAME`
- `gdd certify brief --goal G [--work WORK-ID]`
- `gdd certify run --goal G [--work WORK-ID]`

New flags on existing commands:

- `goal start`, `idea to-goal`: `--from-defect B-…`
- `evidence record`: `--producer`, `--certifier`, `--basis`, `--repro-command`, `--transcript-fingerprint`, `--manual`

No existing flag's meaning changes. `--from-plan` and `--from-idea` keep their names and their positions in `goal.origin`; what changes is which values the controller accepts, not what an accepted value means once stored.

### Retention

The only retained artifact this plan adds is the 30-minute receipt, already specified above; everything else this plan writes (`goal.certification_required`, evidence records, findings, `.gdd/certification.json`) persists exactly as long as the canonical or checkout-local record it joins already does, with no new deletion or archival policy. There are no SLOs to set: every new command is a synchronous, local CLI invocation with no network dependency the controller itself owns, matching the idea's own constraint that the controller never performs a certification.

### Keep / Replace / Establish

**Keep** (bound on this plan via `plan specify --preserves`, and consequently on every goal it emits):

- B-d673d935 — `goal start --from-idea` idea validation and `goal_ids` append; `goal close` records changed/unaffected.
- B-412ff7b7 — `idea to-goal` validates the idea before writing a goal, rolling back the goal if the idea commit then fails.
- B-fbaab17b — `evidence record`/`work add`/`finding add`/`decide request` refuse controller-owned `--attr` keys; controller-computed fields win.
- B-b9d90901 — `evidence record --verdict fail` against done/verified work moves it to `failed` and raises a blocking finding.
- B-47475e64 — a blocking finding moves `active`/`paused`/`awaiting_human` to `blocked`.
- B-03dc88cd — `idea migrate-shape` backfills `plan_ids` from linked plan documents for legacy-shaped ideas only.
- B-ce723ee9 — `plan emit`/`plan to-goal` drop a retired behaviour from an inherited callout rather than refusing, reporting it under `dropped_callouts`.

**Replace**: none. This plan is additive — it introduces a root check, a certification requirement, and new evidence machinery where none existed, rather than changing what any currently-captured behaviour states is true today. Nothing this plan does makes an existing captured statement false.

**Establish** (expected, to be captured with `behavior capture --goal <goal-id>` once implementation lands and each statement is verified true of the shipped code, per this project's own discipline of recording behaviour after code rather than before it):

- `goal start`/`idea to-goal` refuse without a qualifying `--from-plan` or `--from-defect`, unless `--legacy-source` is given.
- `--from-plan`'s validity requires the named plan alive and fully drafted; combined with `--from-idea`, it additionally requires the plan on that idea's `plan_ids`.
- `--from-defect` requires the named behaviour to currently carry a `.defect`; `goal close` for such a goal requires it retired or cleared.
- `--legacy-source` goals carry no certification requirement.
- `certify configure` requires `--approved-by` and is checkout-local, never canonical.
- `certify run` leaves a single-use, 30-minute receipt fingerprinting both the brief and the transcript; consumption is tied to the consuming operation.
- `evidence record --kind certification` requires a matching receipt (reviewer configured) or `--manual` (none configured, or `--approved-by`-authorized override of an unreachable one); `--basis` on pass, `--repro-command` on fail.
- `certification_failure` findings follow the existing blocking-finding pathway with no new goal status.
- `goal close` requires current, passing `certification` evidence for any goal stamped `certification_required: true`.

### Acceptance criteria

- A goal started with neither `--from-plan` nor `--from-defect` nor `--legacy-source` refuses.
- A goal started with `--from-plan` naming a stub plan (undrafted Workflows/Specifications) refuses.
- A goal started with `--from-idea` and `--from-plan` naming a plan absent from that idea's `plan_ids` refuses.
- A goal started with `--from-defect` naming a behaviour with no `.defect` refuses.
- A `--legacy-source` goal closes today's way, with no certification requirement.
- `certify configure` without `--approved-by` refuses; with it, the reviewer is reused by every later `certify run` without re-asking.
- `certify run` against an unreachable reviewer refuses `certifier_unreachable`, naming the failure, with no silent fallback.
- `evidence record --kind certification` citing no live receipt (reviewer configured) refuses; citing an expired one, or one already consumed by a *different* operation, refuses — retrying the identical command that already succeeded is a no-op, not a refusal.
- `evidence record --kind certification --verdict pass` missing `--basis` refuses; `--verdict fail` missing `--repro-command` refuses.
- `--manual` with a reviewer configured and no `--approved-by` refuses; with `--approved-by`, it succeeds and is visible in the goal's evidence as an anomaly.
- A goal stamped `certification_required: true` with no current, passing `certification` evidence cannot close.
- A `--from-defect` goal cannot close while its named behaviour is active and carries a defect (any defect, per the named coarseness) — retiring the behaviour, or clearing `.defect` while active, both satisfy it.
- A goal open before this ships closes exactly as it does today, with no certification requirement retroactively applied.
