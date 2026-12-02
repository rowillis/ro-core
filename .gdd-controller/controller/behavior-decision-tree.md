<!-- Process designer: Rodney Willis -->
# Behavior Decision Tree

`behavior-policy.md` states the rules. This document is the routing: at each moment where a person or an agent has a decision to make about a behavior, which branch applies and what it costs.

Every branch is marked with what actually exists today:

| Mark | Meaning |
| --- | --- |
| **built** | in the controller now |
| **in flight** | specified and being built |
| **withdrawn** | designed, attempted, and cancelled — the branch does not exist |

A branch marked **withdrawn** is documented deliberately. Leaving it out would make the tree read as complete when the mechanism has a known hole in it.

## Where behaviors enter and leave

```
IDEA ──► PLAN ──► GOAL(s) ──► CODE ──► CATALOG ──► PLAN CLOSE
          ▲                                             │
          └───────────────── remainder ─────────────────┘
```

The catalog follows the code and never leads it. There is no window in which a behavior asserts something the running system does not do — that is the whole reason it can be trusted, and every branch below preserves it.

## 1. Before changing code

Run `gdd behaviors --applies-to <path>`. For each behavior returned:

```
behavior has no `defect`
  → BINDING. Breaking it is a regression, whether or not a test covers it.

behavior has a `defect`
  → a DESCRIPTION, not a requirement. It records what the application does
    and an open bug saying it should not. Changing it is the point, and
    leaving it alone is not the safe default.
    The fix corrects the statement: behavior amend --resolves-defect
```

**built** — `gdd status` and `gdd next` carry `governing_behaviors` for the goal's recorded and in-scope paths, and `goal.md` renders the same rows, so this list arrives before the edit rather than at close. Computed live on every call, so it reaches a goal that was already active before the field existed. A recorded `source_change` path narrows exactly the way Gate 0 narrows it at close, through the same function; a path that only appears in `scope.in` stays at file grain, because before any change there is nothing yet to narrow onto.

## 2. Something is wrong — where does the report go?

The question is always: **is this a claim that a recorded behavior is false?**

```
YES — a behavior covers it
  ├─ you are on a goal and the finding is NON-BLOCKING
  │     → finding carry --to-behavior B-…
  │       the observation outlives the goal that raised it
  └─ otherwise
        → behavior report-defect --behavior B-… --report "…"

YES in substance — but no behavior covers the area yet
  → behavior capture --statement "<true and undesired>" --defect "…"
    capture the fact first, then file against it

NO — the application never claimed this capability
  → NOT A BUG. This is new functionality: idea → plan → goal
```

A **blocking** finding cannot be carried. It stays on the goal that raised it, to be resolved or waived there: letting a goal's completion wait on somebody else's timeline, or silently downgrading severity on carry, would lose the signal blocking exists to carry.

Orthogonally, and only for counting:

```
the finding is a regression against a documented rule
  → finding add --classification behavior_regression --behavior B-…
```

**built** — this buys a number, not a control. Nothing is gated, no status changes. A **retired** behavior is a legal subject: a regression against a rule the application has since dropped still happened, and excluding it would quietly delete the cases where the catalog most visibly failed to hold.

## 3. The record is wrong, or the code is wrong?

The blast-radius pass comes first and decides which of two things this is.

```
the SENTENCE is wrong, the code is right
  → behavior amend
    cheap, frequent, no --approved-by, on purpose — gating it would push
    people toward leaving the record wrong

the CODE must change
  → start a goal
    the catalog follows; capture or retire once the change has landed
```

## 4. `plan specify` — the forecast

Run `behaviors --applies-to` over every path the stream will touch, then partition the result into four buckets, written into the plan's `### Behavior delta` subsection.

**built** — `plan new` writes the stub; `plan specify` reports `behavior_delta: "stub" | "authored"` and never refuses on it.

```
Keep       still true when this lands
           → --preserves → the > Preserves: callout
           → copied onto each emitted goal as a constraint, so
             constraint_evidence refuses that goal's close without evidence
           ⚠ a per-slice --preserves override REPLACES rather than adds.
             Every override is a chance to drop a promise.

Replace    this work is FOR making these false
           → --retires → a promise on each emitted goal
           → close refuses while any named behavior is still active
           Do not retire at specify time. The catalog follows the code.

Amend      still about the same subject, no longer accurate as written
           → binds to NOTHING, and that is the point: Replace ends a
             behavior's life, Amend keeps it and corrects it. No callout
             exists for the second, so it lives in the subsection prose
             and is settled by the goal that breaks the statement.

Establish  new facts this work will make true
           → prose only, captured after the code lands, never before
```

The subsection is a **forecast, not a contract**. It may be revised as the work is understood; what may not happen is an unstated revision. The value is the difference between forecast and outcome, which requires the forecast to be allowed to move and the move to be stated.

## 5. `goal close` — the gate stack

The gates run in this order. Each names what it refuses.

### Gate 0 — narrow the overlap set · **built**

The line-oriented scanner this gate was first designed around is withdrawn — see below — and rebuilt on a character-level lexer instead. For a changed path with a JS/TS extension (`.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`), `lib/declarations.mjs` splits both the base-commit text and the working-tree text into top-level declarations, never evaluating either — every piece must compile under V8 (`node:vm`) or the whole file falls back to file grain, and TypeScript goes through `node:module`'s `stripTypeScriptTypes` first. A `.jsx`/`.tsx` file, a missing or unreachable base commit, an added or deleted file, a split failure on either version, a changed header, or a nameless declaration the text match cannot align at all (a head-side piece the splitter listed with no text to normalize — a nameless piece whose text merely differs narrows, and is named in `changed_nameless`) each fall back to file grain too, with the reason recorded — and so do two more reasons, checked in this order right after nameless:

```
declarations_reordered  EVERY top-level piece common to both versions -- named
                         by name, nameless by its own text, compared together
                         as one interleaved sequence, ignoring any added or
                         removed -- runs in a different relative order. A named
                         declaration and a nameless statement trading places
                         (a `var mode = "a"` moving to after a nameless
                         `mode = "b"`) changes evaluation order without
                         changing either piece's own text, so named-only or
                         nameless-only comparisons alone would miss it; this
                         compares the whole sequence together instead. Order is
                         observable even when no piece's own text changed --
                         temporal dead zone on a const/let read before its own
                         statement, a side effect that fires at module-load
                         time, or one side-effecting import that must run
                         before another -- so a reorder anywhere in that shared
                         sequence is never narrowed, only sent to file grain.
declarations_hidden     a declaration on either version may hide a top-level
                         binding the splitter could not fully list in its own
                         binds -- a multi-statement piece, an import/reexport/
                         exports line with trailing tokens, or a nameless piece
                         containing var/let/const/function/class tokens. Reach
                         cannot be trusted for a name it never learns exists, so
                         this is the same fallback an unsplittable file gets.
```

Where it narrows:

```
changed  = declarations whose text (leading comments included) differs
           between the two versions, or that exist in only one
affected = changed
           ∪ every nameless top-level piece, unconditionally (it has no name
             to change, but its own refs and writes are still nodes in this
             graph, same as any named declaration's -- see below)
           ∪ every declaration that uses a changed one (transitively),
             EXCEPT a `call` declaration -- `define(name, handler)`, the
             splitter's name for a top-level call whose first argument is a
             string literal -- which this closure never adds as a user of
             what it calls (GOAL-2026-09-close-asks-only-about-the-
             declarations-a / WORK-0028; see below)
           ∪ every declaration a changed one directly calls
           ∪ every module-level data binding (a let/var, or a const not
             initialized to a function/class/arrow) that some OTHER already-
             affected declaration WRITES -- directly, or by calling
             (transitively, over the same call edges) something that does --
             and every declaration that in turn uses THAT binding -- closed to
             a fixed point, since a mutator and a reader of the same binding
             are a channel between declarations that never calls or is called
kept     = behaviors with no anchor anywhere in the file
           ∪ behaviors anchored on an affected declaration
           ∪ behaviors with a file_grain reason for this path
         + every id a changed test's // verifies: comment names
           (an addition, never part of the narrowing)
```

A nameless piece (an IIFE, a bare top-level call, a plain expression statement such as `handlers.push(helper)`) has no name to key reach on, but it is still a real node: a stable synthetic key by its position among nameless pieces (S2 already guarantees the two versions carry the same nameless pieces, in the same order, before reach ever runs) lets its own refs count as uses and a write inside it count as a write, exactly like a named declaration's. Before this, ordinary top-level registration code with no name of its own (`handlers.push(helper)`, not `register(helper)`) was invisible to reach entirely — changing `helper` never made `handlers`' readers affected, because nothing was checking that statement's text at all.

A reference, throughout the above, is an identifier the lexer recorded OR a string literal in computed member access — `["helper"]` / `['helper']`, whitespace allowed inside the brackets — whose content exactly spells another declaration's bind name (`handlers["helper"]()`). A bare string argument that merely spells a bind name (`register("helper", helper)`, a log message, a command name such as `"status"`) is not a reference on its own; only an identifier or a bracketed lookup counts. A "write" to a data binding is an assignment (`X = …`, any compound-assignment operator, but never `==`, `===`, or `=>`), `X++`/`--X` (bare or on a member chain: `X.a++`), a member or chained-member assignment at any depth (`X.a = …`, `X[k] += …`, `X.a.b.c = …`, and through a computed key that itself contains brackets, `X[keys[0]] = …` — the chain is walked over balanced brackets, never matched by a regex that stops at the first `]`), optional chaining allowed anywhere in the chain (`X?.a = …`), a mutating method call anywhere on a member chain off X (`push`, `pop`, `shift`, `unshift`, `splice`, `sort`, `reverse`, `fill`, `copyWithin`, `set`, `add`, `delete`, `clear`; `X.push(`, `X.items.push(`, `X?.push(`, and the same method named by a string literal in brackets, `X["push"](`), a destructuring ASSIGNMENT with X as a target at any depth (`[X] = …`, `({ X } = …)`, `({ x: { X } } = …)`, `[[X]] = …` — judged in binding position, so a property KEY named X is not a target; not a `const`/`let`/`var` DECLARATION of the same shape, which is excluded), a bare `for (X of …)`/`for (X in …)` (again not the declared form), `delete X.…`/`delete X[…]`, or `Object.assign(X, …)`/`Reflect.set(X, …)`/`Object.defineProperty(X, …)`. Reading a data binding is not a write and, on its own, never pulls in the binding's other readers. This is deliberately narrower than "referenced by an affected declaration": a data binding is often a constant read from many unrelated declarations, and following every read there turned narrowing into a near-whole-file answer wherever such a constant existed — a 40-goal replay found the median close jump from 57 to 169 behaviors asked before this was scoped to writes and to bracketed strings.

A write is not only a declaration's own text: an affected declaration that CALLS something that writes X (directly, or through a chain of calls, over the same refs-to-binds edges the rest of reach already walks) is treated as writing X too. `install()` that only calls `register(helper)`, itself the one that does `handlers.push(f)`, must still make `handlers`' readers affected when `helper` changes — a write hidden one or more calls away is exactly as real as one written inline.

**Call declarations are not users.** A `call` declaration — the splitter's name for a top-level call whose first argument is a string literal, e.g. `call define goal close` for `define("goal close", (context) => …)` — is never added to the users closure on the strength of referencing an affected declaration's bind (GOAL-2026-09-close-asks-only-about-the-declarations-a / WORK-0028). In a monolithic file written this way, every command handler is a `call` declaration that references whatever shared helpers it needs, so counting one as a user of what it calls made nearly every handler in the file a user of nearly every helper — a 40-goal replay found the median behaviors asked per close barely move (63 → 62.5) while the fully-anchored projection dropped from 29.5 to 25, the difference this one rule accounts for. **What this gives up, plainly stated:** when a helper changes, the rules of every command whose only connection to it is calling it are no longer asked about. A `call` declaration is still affected when it is itself changed, and still reached as a direct callee if a changed declaration's own text references one of its binds (moot in practice: a call declaration's own `binds` is always empty) — only the "calls a changed helper" path into the users closure is removed. One instance found in the replayed goals: `B-4ae4d9f3` ("goal resume refuses any goal that is not paused", anchored on `call define goal resume` in `.gdd-controller/gdd.mjs`) was previously asked about whenever `class GoalTx` changed, purely because `call define goal resume` references `GoalTx`; under this rule it no longer is.

**Shadowing.** A write is counted only against the MODULE-level binding, never a same-named local, and a local shadows by block, not by declaration: a `const`/`let`/`var` or a `catch` parameter declared inside the affected declaration shadows only the writes that sit in the same `{ … }` block or one nested inside it, so `function f() { state.push(1); { let state = []; } }` still writes the module's `state` — the block-local one never contained that write — while `function f() { let state = []; state.push(1); }` does not. A destructuring local binds the same way a destructuring parameter does: only what sits in BINDING position binds anything, never a property key, so `const { state: alias } = source` shadows only `alias`, never `state`. A function/arrow parameter (bare, defaulted, destructured, or rest, a default containing its own parentheses included) shadows the whole body it belongs to, and only that body — a parameter list binds the one function/arrow body it immediately opens, never an enclosing function, never a sibling one, and never the declaration as a whole, so `function outer() { state.push(1); function inner(state) { … } }` still writes the module's `state` from the write in `outer`'s own body even though `inner`, nested inside the same declaration, takes a parameter of the same name. A `const`/`let`/`var` declared in a `for` or `for await` header (`for (const state of items) { … }`, `for (let state = 0; …; state++) { … }`, `for (const state in obj) { … }`) scopes to the LOOP it heads rather than to whatever block merely encloses the header text — the header sits before the loop's own `{` opens, so a write after the loop still reaches the module binding, while a write inside the loop's own header (its update clause) or body is shadowed the same as any other loop-local; a `for` header with no braced body (`for (const state of items) use(state);`) binds nothing at all, the safe side, since there is no block to scope the declarator to. A declaration counts as shadowed only when every write it contains is covered; one uncovered write keeps the whole declaration visible, and a declaration whose text cannot be lexed is treated as not shadowed. Whether something is a genuine parameter is judged only against a real function/arrow parameter list (`function f(...)`, `(...) =>`) — never against a plain function CALL's argument list, which looks identical at the text level (`Reflect.set(store, k, v)` passes `store` as an argument; it does not declare a parameter named `store`). An object-literal key or shorthand (`{ count: 1 }`) was never mistaken for a write in the first place, since neither has the shape any write pattern above matches. The rule is containment, not order: a write textually before a same-block `let` of the same name — a temporal-dead-zone error in real JavaScript — is treated as shadowed. Two parameter forms are never recognized, and both err in the safe direction: a method shorthand (`{ m(state) { … } }`) cannot be told from a call followed by an unrelated block in the lexer's punctuation stream, and a brace-less arrow (`state => state.push(1)`) opens no body span to bind through, so a write through either parameter is counted against the module binding — asking about more behaviors rather than dropping a write. That holds when the method's NAME is the keyword itself: `{ function(state) { … } }` and `{ catch(state) { … } }` are valid, and the header scans tell them from a real header by syntax context, not spelling — an anonymous `function (` is never recognized after `{`, `}`, or `;`, nor after a comma that sits directly inside `{ … }` (a member key's positions), while a comma inside `( … )` or `[ … ]` separates arguments or elements and the callback after it is a real header whose parameter shadows; `catch (` is recognized only after the `}` that closes a `try` block. Text sitting inside a string, a template literal's own text, a comment, or a regex literal never declares, binds, or writes anything: every scan above runs over a copy of the declaration's text with exactly those ranges blanked, by the lexer's own boundaries rather than a second regex guess at them, so `const note = "let state;"; state.push(1)` never reads as a local declaration of `state`, and the write that follows it still reaches the module binding. For a TypeScript declaration, every scan above runs over the TYPE-STRIPPED text, never the original annotated source: a raw annotation (`function f(state: string[])`) is not the bare identifier or pattern the binding-position rules expect, so reading the original text would leave a real parameter or local unrecognized as shadowing anything, silently widening reach rather than narrowing it. Every name match above is Unicode-aware: a bind name matches only between non-identifier characters (no `\p{ID_Continue}` character immediately before or after it), not the ASCII-only `\b` word boundary, so a Unicode binding name (`π`, `état`, `変数`) is written, shadowed, and referenced exactly as an ASCII one is — matching the splitter's own acceptance of such a name as a real identifier in the first place. The keyword anchors those scans start from (`function`, `catch`, `for`, `const`/`let`/`var`, `delete`, `Object.assign`, `Reflect.set`) carry the same boundary, so an identifier that merely begins or ends with a keyword — a method named `πfunction`, a variable named `constπ` — is never read as the keyword; under `\b` the `function` suffix of `πfunction(state) { … }` was a function header, its parameter shadowed the module binding, and a real write was dropped.

**Known residual.** A write through an alias — `const c = registry; c.push(x)` — is invisible to this rule: nothing in `c`'s own text spells `registry`, so reach silently narrows past that write. Certification should check for aliased mutation by hand until it is closed. Every parameter form and block-scoped local above is recognized, and `validators/reachsoundness.test.mjs` locks each against a control that does reach the binding.

The keyword a `binding`-kind declaration starts with (`const`/`let`/`var`, deciding whether it is even eligible to be a "data binding" at all) is read from the declaration's own CODE, with every leading blank line and `//`/`/* … */` comment stripped first — never from the raw text including those comments. A block comment reading "const-correctness: handler is replaced at runtime" directly above a real `let handler = …` must never make the declaration read as if it began with `const` (which would wrongly treat a callable-only initializer's exemption as applying to state it does not apply to, and silently remove reach the plan forbids removing).

`kept` is always a subset of the file's own overlap set; the `verifies:` addition is the only thing that can put a behavior back in that narrowing alone would have dropped.

A changed `import`, `reexport`, or `export {...}` declaration seeds "every declaration that uses a changed one" more narrowly than any other changed declaration does. Most such a declaration's own names are unaffected — a user of a name the import still offers, unchanged, runs the same code it always did — so only the names that were added or removed between the two versions seed the users expansion; a name the declaration exposed on only one side (an outright add or removal, or the two sides of a changed module specifier — the splitter names these declarations `import <specifier>` / `reexport <specifier>`, so a changed specifier already surfaces as one name removed and one added) contributes all of its own binds, same as any other declaration that exists in only one version. Once a user is reached this way it is fully affected, and everything it in turn exposes seeds the next hop in full — only the first hop out of a changed import-like declaration is narrowed. Every other changed declaration — a function, a class, a binding — still seeds with all of its own names, exactly as before.

An anchor is read only from a line comment the lexer itself recorded as belonging to a declaration's own leading comments — never from a diff, never from a scan of raw text — so text shaped like `// governs: B-…` inside a string, a template literal, or a block comment is never mistaken for one. This is what fixes the failure below: nothing here decides what a changed line belongs to by reading its text.

Before the question is asked, an anchor gate (Gate 1a, below) refuses a changed declaration that states nothing about what it governs, and a captured or amended behavior with no anchor anywhere it applies. See `file-grain-behaviors.md` for the full grammar and where an anchor belongs.

**The withdrawn design, and why.** The first attempt anchored every behavior the same way but mapped a *changed line* onto its enclosing declaration by reading line text — indentation, leading punctuation. Cancelled after nine independent verifications, each finding the same failure: the line-oriented scanner answers confidently and wrongly about which declaration a changed line belongs to, and the wrong answer silently drops an anchored behavior from the overlap set. The final reproduction was structural rather than incidental — a nested template literal opened on one line defeats per-line parity, so declaration-shaped text inside a string is narrowed onto as a phantom declaration. That is exactly what the character-level lexer above never does: it always knows whether it is inside a string, template, comment, or regex, so nothing it reports depends on how a line looks.

### Gate 1 — a readable catalog · **built**

With a non-empty changed set, every behavior record must parse. One that does not refuses `behavior_state_unreadable`, naming the file. Whether an unaddressed behavior governs those paths cannot be answered over a record that will not parse.

Projections degrade instead: `status`, `next`, `goal.md`, `behaviors`, `bugs` and `behavior capture` skip an unreadable record and report `unreadable_behaviors`. Silence would be wrong — a shorter list is otherwise indistinguishable from a path nothing governs.

### Gate 1a — anchors and classification · **built**

Runs right after Gate 1, before retirement, so a dangling or unclassified anchor is refused with the file to fix rather than folded into a later gate's question. Every refusal here clears by editing source or recording information — a classification, an anchor, a `file_grain` entry — never by `--approved-by`:

```
governs_in_test_file      a changed test file carries a governs: comment of any form
anchor_malformed          a recorded governs:/verifies: comment doesn't match the grammar
anchor_unknown_behavior   an anchor names an id that does not exist
anchor_retired_behavior   an anchor (changed file, or a file a retired behavior
                          still applies_to) names a retired behavior
declaration_unclassified  a changed declaration outside a test file states neither
                          governs nor verifies
behavior_unanchored       a behavior this goal captured or amended has no anchor,
                          and no file_grain reason, over one of its applies_to paths
```

The first four and `declaration_unclassified` are scoped to the changed set, the same exemption every other changed-set gate takes — a goal that recorded no diff asks the catalog nothing. `behavior_unanchored` is not scoped that way: a behavior this goal wrote needs anchoring whether or not its path is on `--changed`.

### Gate 2 — retirement promises · **built**

Every behavior on `goal.retires` must actually be retired. Otherwise `retire_not_completed`.

### Gate 3 — overlap disposition · **built**

Every active, defect-free behavior Gate 0 kept for a changed path — narrowed where the path split, the whole file's overlap where it fell back — must be:

```
├─ preserved, with current passing constraint evidence
├─ retired
├─ established by this goal      (behavior capture --goal)
├─ amended by this goal          (behavior amend --goal)
├─ waived                        (--unaffected '<behavior-ref>|<why>')
└─ else → behavior_overlap_unaddressed
```

A waiver carries its reason: the reference half matches a fragment like any identifier, and the reason after the `|` must be at least twenty characters after trimming, or close refuses `unaffected_unjustified`. The bar is deliberately low — it stops an empty string and an "n/a", and no character count can tell a real reason from a padded one.

Each waiver reaches the `goal.satisfied` event as `{ behavior_id, why }`. Events written before the reason was required keep their bare-string entries, and nothing rewrites them.

### Gate 4 — the delta · **built**

Overlap asks what a change did to behaviors that already exist. It has nothing to say when the catalog has no entry for the area at all, which is how the catalog fell behind the application.

```
changed set is non-empty
  ⇒ the goal must have captured a behavior with --goal,
    amended one with --goal, or retired one it promised to
  └─ none of the three → no_behavior_delta, naming the changed paths

changed set is empty
  ⇒ exempt. A goal that recorded no diff made no claim to check.
```

`--unaffected` is **not** a delta. A waiver asserts a behavior was not involved, which is the absence of a statement about what changed; counting it would let a goal satisfy the rule by disclaiming everything it touched.

No predicate can tell a real sentence from a vacuous one, and this rule does not pretend to. What it buys is that a sentence exists, short and specific enough for the person accepting the goal to read.

### Gate 5 — divergence from the plan · **in flight**

Applies **only** when `goal.origin.plan` names a readable plan whose `### Behavior delta` subsection is authored. A goal from `goal start` or `idea to-goal` with no plan origin computes nothing and is refused for nothing — a plan is a default, not a gate. What becomes binding is a plan's accuracy about itself, never a plan's presence.

```
unforecast_established   captured, not named under Establish
unforecast_amended       amended, not named under Amend
unforecast_retired       retired, not named under Replace
forecast_unmet           named under Amend or Replace, untouched
  └─ any of these non-empty → plan_divergence_unstated
     until --deviation "<why>" is given, recorded on the event
```

A divergence is not an error — the implementing agent may well have been right. What the refusal buys is that a mid-implementation decision the plan did not anticipate is stated once, concisely, at the moment it is known, instead of living in a decision record on one goal that never travels back to the plan a reviewer read.

A subsection the parser cannot read **with confidence** is a forecast of zero, so a capture against it costs one deviation line rather than being silently forgiven. Markdown always has one more spelling than any scanner has rules, so the reader is built to be safe rather than complete.

### On success

Every preserved behavior is stamped `verified: {goal_id, evidence_id, fingerprint, at}`, taken from the evidence that satisfied the constraint. The fingerprint pins **which wording** was proved, so a later amendment is detectably unverified rather than silently inheriting the old proof.

## 6. `plan close` — the remainder · **in flight**

The question: **what did this plan promise that nothing answered for?**

```
unkept forecast     an id under Replace, Amend or Establish that no
                    emitted goal captured, amended, or retired

deferred work       an id noted inside the subsection but outside every
                    bucket — a #### Follow-up list, a preamble bullet.
                    It names no direction, so it is not a promise; it is
                    a remainder, and this is where it surfaces.

dropped promise     a behavior on the > Preserves: callout that no LIVE
                    emitted goal carries as a constraint. Where a
                    per-slice override drops one, no constraint_evidence
                    demand exists anywhere, nothing overlaps it, and the
                    promise evaporates between plan specify and the goals
                    with nothing saying so.

Keep, unclaimed     NOT REPORTED. The forecast is holding.
                    A Keep a goal broke is already Gate 5's
                    unforecast_amended or unforecast_retired — one
                    mechanism per fact, not two.
```

Informational, in the same shape `plan close` already uses for `unresolved_defects`: omitted when empty, never a refusal, no existing verdict changed.

**This is the answer to "when does the follow-up occur".** Before it, the answer was never.

## 7. Visibility and counting — deliberately not gates

```
gdd status / next / goal.md      governing_behaviors, computed live      built
gdd audit --behavior-evidence    independent vs self-graded evidence     built
finding --classification
  behavior_regression            a countable regression number           built
staleness flag                   advisory; behavior acknowledge clears   pre-existing
```

`gdd audit --behavior-evidence` reports, for every constraint carrying a `behavior_id` and satisfied by passing evidence, that evidence's recorded `kind` and whether it is in `INDEPENDENT_EVIDENCE_KINDS`. It writes nothing, refuses nothing, and invokes no certifier: its output is a worklist, not a verdict. Making independent review mandatory for every preserved behavior would multiply certifier spend, which this process's economics forbid.

Staleness flags a verified behavior whose path has a commit strictly after the commit that wrote `verified`. It never blocks `goal start` or `goal close`, and fails open when git cannot compute the anchor.

## 8. Cancellation — the asymmetry

```
goal cancel from satisfied or accepted
  → RETIRES every active behavior whose source is that goal, naming them
    on the event. The work is being withdrawn, so the sentences it
    established are no longer true.

goal cancel from a live status
  → retires nothing. Abandonment does not attempt to withdraw work either
    way. A person who wants an abandoned goal's behaviors retired removes
    or reverts the code first, then runs behavior remove — which still
    asserts the code is gone.
```

A behavior captured by hand or by backfill belongs to no goal and is never retired this way. If a goal still in flight preserves one of them, the refusal is itself refused with `preserved_by_open_goal` rather than stranding that goal on a constraint the catalog would then deny.

## What this tree does not yet deliver

Consistency between behaviors is not checked. Two active behaviors that contradict each other, or state the same rule twice, are found only by a reader who happens to notice — `behavior capture` returns `also_governing`, the other active behaviors sharing a path, and leaves the comparison to whoever reads it. `B-aedf3af2` and `B-fc5f9022` contradicted each other for weeks before an unrelated certification found it by accident. An independent adversarial review of the behaviors sharing an anchored declaration, and a matching check in each goal's certification, is designed but not built; until it is, a conflict is never recorded on the two behaviors it involves and never blocks anything.

A repository that has not yet run the migration aids (`gdd anchors propose`, `gdd audit --anchors`) still asks about most of what it carries at file grain, because narrowing only removes a behavior that is anchored somewhere in the file — an unanchored behavior stays in every question asked about that file until someone anchors it.
