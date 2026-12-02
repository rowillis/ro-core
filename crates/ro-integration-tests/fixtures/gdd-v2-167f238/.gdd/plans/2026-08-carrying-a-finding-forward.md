Plan: Carrying-a-finding-forward
===============================================================================

> Status: Converted
> Goal: GOAL-2026-08-carrying-a-finding-forward
> Goals: GOAL-2026-08-carrying-a-finding-forward
> Preserves: B-9ad43a09, B-64917d8c, B-47475e64, B-6fd11c5f, B-1de3f85c, B-fbaab17b
> Idea: IDEA-2026-08-findings-carried-forward
> Created: 2026-08-24

## Concept

The finding status set has no word for the commonest disposition. A finding that is real, out of scope for the goal that found it, and now another goal's job is not waived, because waive means a person decided not to act and takes an approver for that reason. It is not resolved either, because resolved means the statement was corrected. Forcing it into one of those puts a false sentence in the record. GOAL-2026-08-source-change-recording is satisfied today with two such findings sitting pending, and a reader cannot tell them from findings nobody has looked at yet. Separately, a goal that reads plain satisfied or accepted while carrying open findings overstates itself: findings bear on exactly one decision, whether to accept, and nothing shows them at the moment that decision is made.

## Workflows

### Who is involved

- **The worker who raises the finding** — an agent or a person working a goal, who finds something real that this goal is not going to fix. Today they write "left alone deliberately" into the finding text and move on, because there is no verb for it.
- **The person accepting the receiving goal** — the one human decision in the chain. Their acceptance is what turns the carried finding into a resolved one.
- **The reader of the queue** — anyone running `gdd goals` and deciding what to look at next, who currently cannot tell a goal with unfinished business from a clean one.

### Carrying a finding

`finding carry --node FIND-NNNN --to GOAL-X --reason R` moves the finding from `pending` to `carried` and records which goal now owns it. The receiving goal must exist and must not be terminal — carrying to a goal that has already finished would be handing work to something that cannot do it. Both ends of the link are visible: the source goal's projection names where the finding went, and the receiving goal's projection names what it inherited and from where.

Carrying is not a human-authority action and takes no `--approved-by`. It asserts a scope judgement, not a decision to abandon something — that is `waive`, which keeps its approver for exactly that reason.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> pending
    pending --> carried: carry --to GOAL-X
    carried --> resolved: GOAL-X accepted
    carried --> pending: uncarry, or GOAL-X cancelled
    pending --> resolved: corrected here
    pending --> waived: decided against
    pending --> blocked
    pending --> superseded
```

### When the receiving goal is accepted

Accepting `GOAL-X` closes every finding carried to it, wherever those findings live. This is the one place the controller writes across goal boundaries, so the order is fixed and stated rather than left to chance:

1. `goal accept` finds every goal holding a `carried` finding pointing at `GOAL-X`.
2. Each source goal is written **first**, one transaction per goal, in identifier order.
3. `GOAL-X` moves to `accepted` **last**, and its acceptance event names every finding it closed and the goal each came from.
4. If any source write fails, every source already written is rolled back and `GOAL-X` stays `satisfied`. The acceptance refuses, names the goal it could not write, and changes nothing.

Ordering the sources first is what makes the failure recoverable: if acceptance is the last write, a failure leaves the receiving goal exactly as it was, and re-running the command is the whole retry. Accepting first and fanning out afterwards would leave `GOAL-X` accepted with findings still open against it, which is the state this plan exists to abolish.

A source goal that is `cancelled` is skipped, not written: its completion predicates are already inapplicable, and reopening its ledger to close a finding would be writing to a goal nobody is standing behind.

```mermaid
sequenceDiagram
    participant P as Person
    participant C as Controller
    participant S as Source goals
    participant X as GOAL-X
    P->>C: goal accept --goal GOAL-X --approved-by
    C->>C: find findings carried to GOAL-X
    C->>P: report them, and any still open on GOAL-X
    C->>S: close each, one transaction per goal
    S-->>C: all committed
    C->>X: satisfied → accepted, naming what closed
    Note over C,S: any source write fails →<br/>roll back the sources, GOAL-X stays satisfied
```

### When the receiving goal is refused

A refused goal did not do the work. Every finding carried to it returns to `pending`, and the source goal's projection says why — the finding is open again and nobody is holding it. That is the case the `satisfied` gate exists for: closing a carried finding when `GOAL-X` merely *satisfied* would settle it on evidence a person then rejects.

A worker who carried a finding to the wrong goal uses `finding carry --node FIND-NNNN --to GOAL-Y` again to move it, or `finding uncarry` to put it back to `pending` and think again.

### Reading the queue

Two surfaces change, and both answer the same question — what is unfinished here?

- **`gdd goals`** shows an open-findings count beside the existing `awaiting_judgement` flag. A satisfied goal with two open findings reads differently from a satisfied goal with none, before anybody opens either.
- **`goal accept`** prints the goal's own open findings before it does anything, and records on the acceptance event how many were open at that moment. The record then shows not merely that a person accepted, but that they accepted having been shown what was outstanding.

Acceptance is never refused for having open findings. That would be a phase gate, and it would let a low-severity finding hold a good goal hostage. The point is that the person sees the footnote, not that the system decides for them.

### Findings already stranded, here and in every adopter

This repository has nine findings sitting `pending`, seven of them on goals that are `satisfied` or `accepted`. Every repository that installed GDD has its own, and will keep making more: each goal that closes with a real out-of-scope finding leaves another behind. An adopter cannot build the way out themselves, because `.gdd-controller/` is replaced wholesale by the next distribution bundle — so whatever handles this has to ship.

It is not a migration. A migration rewrites data whose shape changed, which is what `idea migrate-shape` and `idea migrate-storage` do and why they are recorded in the migration ledger. Nothing's shape changed here: `pending` remains legal and meaningful, and no existing field records a carry. A migration would have nothing to read and would have to invent the receiving goal, which is the single thing it must not do — a carry is a scope judgement somebody made, and manufacturing one puts a claim in the ledger no person made.

What ships instead is a repeatable surface, because the condition recurs rather than being a one-time artefact of this change:

- **`gdd bugs --stranded`** lists every open finding whose goal is terminal — the findings nobody can reach through the ordinary loop, because the goal that owns them is finished. It reads across all goals, names the goal and its status beside each finding, and writes nothing. This is the command an adopter runs after upgrading, and again whenever they want to know what is outstanding.
- **Disposition stays one finding at a time**, through the verbs that already exist plus the new one: `finding carry --to`, `finding waive`, `finding resolve`. Each is a judgement a person makes about one finding, and none of them is safe to make in bulk.

The nine here are worked the same way, through the same command, with no bespoke path — if the surface is not good enough to handle this repository's own backlog, it is not good enough to ship.

Five of the nine sit on goals that are already `accepted`, where carrying cannot follow the normal route because the receiving goal may not exist yet. Those are carried to a goal created for them, or left `pending`, whichever the user says — and the same is true for an adopter, which is why `--stranded` reports the goal's status rather than only the finding.

### What refuses

- Carrying to a goal that does not exist, or to one that is `cancelled`, `migrated`, `satisfied` or `accepted`.
- Carrying a finding that is already `resolved`, `waived` or `superseded`.
- Carrying a finding to the goal it was raised against.
- Accepting a receiving goal when any source goal's ledger cannot be written.

## Specifications

### The status and its table

`carried` joins the finding statuses. The transition table gains one route in and two out:

```
FINDING_TRANSITIONS = {
  pending:    ["resolved", "waived", "blocked", "superseded", "carried"],
  carried:    ["resolved", "pending", "superseded"],
  blocked:    ["resolved", "waived", "superseded"],
  resolved:   ["blocked", "pending"],
  waived:     [],
  superseded: [],
}
```

`carried → resolved` is written by the controller when the receiving goal is accepted. `carried → pending` is `finding uncarry`, and is also what a refused receiving goal produces. `carried → superseded` keeps the existing escape for a finding replaced by another.

**`carried` is not added to `FINDING_CLOSED`.** That constant has six call sites and every one of them means *this finding is holding nothing up*: the `blocking_findings` completion predicate (`audit.mjs:609`), `isBlocked` (`audit.mjs:291`), `selectNextAction` (`audit.mjs:699`), the goal-level open-blocking check (`gdd.mjs:328`), the `upstream_invalidation` sweep (`gdd.mjs:2735`), and the finding sort rank (`audit.mjs:496`). A carried finding is open — the work moved, it did not finish — so it must keep counting as open in all six.

### Data contract

A finding node gains two controller-owned attributes, set only by `finding carry`:

| Attribute | Type | Written by | Meaning |
| --- | --- | --- | --- |
| `carried_to` | goal id | `finding carry` | the goal that now owns this finding |
| `carried_at` | ISO-8601 UTC | `finding carry` | when the carry was recorded |

Both are controller-owned, so `finding add --attr carried_to=…` is refused by the existing rule that reserves controller keys (**B-fbaab17b**). `finding uncarry` clears both. Neither is ever written by hand.

The receiving goal stores nothing. The link is held once, on the finding, and the receiving goal's view of what it inherited is computed by scanning for findings whose `carried_to` names it — the same shape `goalsPreservingBehavior` already uses to answer the mirror question for behaviours.

### Commands

```bash
gdd finding carry   --node FIND-NNNN --to GOAL-X [--reason R]
gdd finding uncarry --node FIND-NNNN [--reason R]
gdd bugs --stranded
```

`finding carry` takes no `--approved-by`. It records a scope judgement, not a decision to stop — that is `waive`, which keeps its approver (**B-1de3f85c**).

**Refusals, each naming the condition:**

| Code | When |
| --- | --- |
| `no_such_goal` | `--to` names a goal that does not exist |
| `goal_not_open` | `--to` names a goal that is `satisfied`, `accepted`, `cancelled` or `migrated` — a finished goal cannot take on work |
| `invalid_value` | `--to` names the goal the finding was raised against |
| `finding_closed` | the finding is `resolved`, `waived` or `superseded` |
| `finding_blocking` | the finding is `blocking` — carry never applies to a blocking finding; it stays on the goal that raised it until resolved or waived there |
| `not_carried` | `uncarry` on a finding that is not `carried` |

### Accepting the receiving goal

`goal accept --goal GOAL-X --approved-by WHO` keeps everything **B-9ad43a09** requires — the approver is still mandatory and still recorded — and gains a fan-out. The order is fixed:

1. Scan every goal for findings in `carried` whose `carried_to` is `GOAL-X`. Skip any whose goal is `cancelled` or `migrated`: those refuse graph mutations with `goal_immutable` (**B-6fd11c5f**), and reopening a struck goal's ledger to close a finding would be writing to a goal nobody stands behind.
2. Write each remaining source goal, **one transaction per goal, in goal-id order**, moving the finding `carried → resolved` with a resolution naming `GOAL-X`.
3. Move `GOAL-X` to `accepted` **last**. Its `goal.accepted` event records `approved_by`, `open_findings_at_acceptance`, and `closed_carried: [{goal_id, finding_id}]`.
4. If any source write fails, roll back every source already written, leave `GOAL-X` `satisfied`, and refuse `carried_close_failed` naming the goal that could not be written.

Sources first is what makes a failure recoverable: the receiving goal is untouched, so re-running the command is the entire retry. Accepting first and fanning out afterwards would leave `GOAL-X` accepted with findings still open against it — the exact state this stream exists to abolish.

```mermaid
sequenceDiagram
    participant P as Person
    participant C as Controller
    participant S as Source goals
    participant X as GOAL-X
    P->>C: goal accept --goal GOAL-X --approved-by
    C->>C: scan for carried_to = GOAL-X
    C->>P: report GOAL-X's own open findings
    loop each source, goal-id order
        C->>S: carried → resolved
    end
    S-->>C: all committed
    C->>X: satisfied → accepted
    Note over C,S: any source fails → roll back sources,<br/>GOAL-X stays satisfied, refuse
```

A refused receiving goal is the mirror: `goal cancel` on `GOAL-X` from `satisfied` or `accepted` (**B-1b0a366b**) moves every finding carried to it back to `pending`, under the same ordering and the same rollback.

### What the reader sees

**`gdd goals`** keeps every column and flag it has today (**B-64917d8c**) and adds one field per row, `open_findings`, counting findings not in `FINDING_CLOSED`. A row with none omits the field rather than printing zero, so existing output is unchanged wherever there is nothing to say.

**`goal accept`** prints the goal's own open findings before it writes anything, and records the count on the event as `open_findings_at_acceptance`. Acceptance is never refused for having open findings — that would be a phase gate, and a low-severity finding could hold a good goal hostage.

**`gdd bugs --stranded`** lists every open finding whose goal is terminal, with the goal id, the goal's status, the finding's classification and blocking flag, and `carried_to` where set. It writes nothing. This is what an adopter runs after upgrading, and whenever they want to know what is outstanding.

### Acceptance criteria

These become the goal's success criteria:

1. A finding carried to a live goal moves to `carried`, records `carried_to` and `carried_at`, and is visible from both ends — the source goal's projection names where it went, the receiving goal's names what it inherited.
2. Accepting the receiving goal moves every finding carried to it to `resolved`, in one command, and the acceptance event names each finding and the goal it came from.
3. A source write that fails leaves every source as it was and the receiving goal `satisfied`, and refuses naming the goal it could not write.
4. Refusing the receiving goal returns every finding carried to it to `pending`.
5. A carried finding still counts as open everywhere `FINDING_CLOSED` is consulted, including the `blocking_findings` completion predicate.
6. `gdd goals` reports an open-findings count and `goal accept` reports and records one, with every existing field and flag unchanged.
7. `gdd bugs --stranded` lists every open finding on a terminal goal and writes nothing.
8. Carrying refuses, naming the condition, for a goal that does not exist, a finished goal, the finding's own goal, and a closed finding.

### Keep / Replace / Establish

**Keep** — bound on this plan's `> Preserves:` callout:

- `B-9ad43a09` — `goal accept` requires `--approved-by` and records the person. This stream adds a fan-out to that command and must not loosen it.
- `B-64917d8c` — the `gdd goals` listing and its `awaiting_judgement` flag. A count is added beside them, nothing is moved.
- `B-47475e64` — a blocking finding moves a goal to `blocked`. Adding a status must not change which findings block.
- `B-6fd11c5f` — `goal_immutable` on cancelled and migrated goals, and an accepted goal still accepting findings. Both are load-bearing for the fan-out: the first is why cancelled sources are skipped, the second is why accepted sources can be written at all.
- `B-1de3f85c` — `finding waive` requires `--approved-by`. `carry` deliberately does not, and waive must keep its approver.
- `B-fbaab17b` — controller-owned `--attr` keys are refused. `carried_to` and `carried_at` join them.

**Replace** — none. This stream adds a status, two attributes, two commands and a flag; it makes no recorded behaviour false. The `> Retires:` callout is deliberately empty rather than filled to look complete.

**Establish** — captured after the code lands, not now:

- `finding carry` moves a pending finding to `carried`, records the receiving goal and the time, takes no approver, and refuses a finished goal, the finding's own goal, and a closed finding.
- Accepting a goal resolves every finding carried to it, sources first and the goal last, rolling the sources back and leaving the goal satisfied if any source cannot be written.
- Refusing a goal returns every finding carried to it to `pending`.
- `carried` is an open status: it is absent from `FINDING_CLOSED` and counts as open in the completion audit.
- `gdd goals` and `goal accept` report a goal's open findings, and the acceptance event records how many were open.
- `gdd bugs --stranded` reports every open finding on a terminal goal.

### Open questions — resolved

1. **Can a blocking finding be carried?** Resolved: no. `finding carry` refuses a blocking finding outright — the two concepts (blocking a goal's own close, and transferring scope to another goal) stay separate, with no deadlock risk and no downgrade that would quietly lose the severity signal. A blocking finding must be resolved or waived on the goal that raised it; it is never handed off. This adds `finding_blocking` to the refusal table below.
2. **What does `gdd next` return for a satisfied goal carrying open findings?** Resolved: `next`'s `accept_or_refuse` response gains an `open_findings` field (id, statement excerpt, blocking, carried_to when set) for the acting goal, so a reader sees them without running `goal accept` first. `goal accept`'s own pre-write report is unchanged; this only widens what `next` already reports for this action.
3. **Five of the nine stranded findings sit on goals already `accepted`.** Resolved: yes, create a receiving goal where one is actually warranted, then carry the finding to it the normal way — proving the shipped mechanism end-to-end against this repository's own backlog rather than leaving it for a separate, later decision. Each of the nine is still judged individually per the plan's own "disposition stays one finding at a time" rule; not every stranded finding needs a new goal, only the ones that genuinely warrant one.
