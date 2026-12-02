<!-- Process designer: Rodney Willis -->
# Behavior anchors

A behavior filed against a declaration `goal close` can narrow onto carries a
`// governs: B-…` comment above that declaration, so close can ask about the
behaviors on the functions a goal actually changed rather than every behavior
filed against the whole file. This document is the anchor convention: the
grammar, where an anchor goes, what every changed declaration owes, and what
`goal close` does with all of it. See
`.gdd/plans/2026-09-every-behavior-anchored-and-consistent-and-close.md` for
the design; this file states the convention as built.

## The grammar

One line comment, immediately above the declaration it classifies (blank lines
and further comment lines in between still belong to it):

```js
// governs: none
function helperNoRuleDecides() { … }

// governs: B-32f943f0, B-e580ded2
function enforceBehaviorOverlap(context, tx, changed) { … }

// verifies: B-32f943f0
test("goal close asks about a changed declaration's behaviors", () => { … });
```

- `// governs: none` — this declaration decides no behavior.
- `// governs: B-…[, B-…]` — this declaration decides the named behaviors, one
  or more, comma-separated.
- `// verifies: B-…[, …]` — this is a test, and it checks the named behaviors
  rather than deciding them. In a test file it is the only annotation there
  is (see "Test files carry `verifies:` only" below).

The ids must match `B-[0-9a-f]{8}`. A `governs:` or `verifies:` comment whose
value is not `none` or a clean id list is malformed and reported with its
line and text — never silently ignored — and `none` alongside an id is
malformed too, because the two claims contradict each other. A declaration's
`governs` is the union of every `governs:` comment above it, and its
`verifies` the union of every `verifies:` comment.

## What binds an anchor to a declaration

Only a line comment the splitter recorded as belonging to that declaration's
own leading comments — the comment and blank lines directly above its start
line, back to the previous declaration or the file header. Text shaped like
`// governs: B-…` inside a string, a template literal, or a block comment is
never an anchor, because the splitter never records those as line comments in
the first place. This is what makes the convention safe against the failure
that ended the earlier, line-oriented attempt at narrowing: nothing here reads
a diff or a line's raw text to decide what it belongs to.

## What counts as a declaration

Only a top-level statement. Everything inside it belongs to it:

- **A class is one declaration.** Its methods, constructor and fields are not
  declarations of their own, so a `// governs:` comment above a member is one
  more comment on the class. The class's `governs` is the union of all of
  them, and a `// governs: none` on one member beside `// governs: B-…` on
  another is the `none`-beside-ids conflict, reported as malformed. Classify
  the class once, above it, with every id its members decide — or
  `// governs: none` when none does — and leave the members unannotated.
- **A TypeScript type-only statement is its own declaration.** In a `.ts`,
  `.mts` or `.cts` file, a top-level `interface X`, `type X = …` or `declare …`
  that starts in column 0 (optionally after `export`) is a declaration of kind
  `type`, named `interface X`, `type X`, `declare const x` (or just `declare`),
  with a repeated name — interface merging, `declare function` overloads —
  taking an ordinal suffix (`interface X #2`). A comment directly above it
  anchors it rather than the code after it, the file header, or the
  declaration before it. Type syntax erases before the code runs, so a type
  declaration decides no rule at run time and, like an import, is exempt
  from `declaration_unclassified`; an anchor on it is still read and still
  checked.

## Where anchors go

At every declaration whose code decides the rule — the check, the refusal, the
computation. A helper every rule passes through (`fail`, `one`) is covered by
reach, not by an anchor of its own: `goal close` widens the question to a
changed declaration's users and direct callees before asking, so a shared
helper does not need its own copy of every id that passes through it.

**Exception: a `call` declaration is never a user of what it calls.** `define
(name, handler)` — the splitter's name for a top-level call whose first
argument is a string literal, e.g. `call define goal close` — is excluded
from that widening (GOAL-2026-09-close-asks-only-about-the-declarations-a /
WORK-0028): a changed helper does not make the command handlers that merely
call it affected. In a monolithic file every command is written this way and
calls whatever shared helpers it needs, so without the exception nearly every
handler counted as a user of nearly every helper. A rule anchored on a `call`
declaration therefore needs to be asked about the ordinary way — anchored at
that call declaration itself, which is still affected when it changes — not
by relying on reach through a helper it happens to call. What this gives up:
when the helper changes, the command's own rules are not re-asked purely on
that basis.

State threaded through a module-level binding is covered the same way. When
some OTHER already-affected declaration WRITES a top-level `let`/`var`, or a
`const` not itself initialized to a function, class, or arrow function (a
"data binding") — an assignment, a compound assignment (never `==`, `===`, or
`=>`), `++`/`--` (bare or on a member chain: `X.a++`), a member or
chained-member assignment at any depth (`X.a = …`, `X.a.b.c += …`, and through a computed key that itself contains brackets, `X[keys[0]] = …` — the chain is walked over balanced brackets, never matched by a regex that stops at the first `]`), optional
chaining allowed anywhere in it (`X?.a = …`), a mutating method call anywhere
on a member chain off X (`push`, `pop`, `shift`, `unshift`, `splice`, `sort`,
`reverse`, `fill`, `copyWithin`, `set`, `add`, `delete`, `clear` — `X.push(`,
`X.items.push(`, `X?.push(`, and the same method named by a string literal in
brackets, `X["push"](`), a destructuring ASSIGNMENT with X as a target
at any depth (`[X] = …`, `({ X } = …)`, `({ x: { X } } = …)`, `[[X]] = …` —
judged in binding position, so a property KEY named X is not a target, and not
the `const`/`let`/`var` DECLARATION of the same shape), a bare `for (X of …)`/`for (X in …)`, `delete X.…`/`delete X[…]`,
or `Object.assign(X, …)`/`Reflect.set(X, …)`/`Object.defineProperty(X, …)` —
that binding becomes affected too, and reach continues through everything
else that reads or writes it, closed to a fixed point, since a mutator and a
reader of the same binding otherwise never call or reference each other
directly. A counter one function increments and another reads, or a dispatch
table one function installs into and another calls through, needs no anchor
of its own on either side of that binding for this reason. Calling something
that writes X — directly, or through a chain of calls, over the same
refs-to-binds edges reach already walks elsewhere — counts as writing X too: a
wrapper that only calls a registration helper still needs no anchor of its
own, the same as if it wrote the state inline.

**Shadowing.** A write only ever counts against the module binding, never a
same-named LOCAL, and a local shadows by block rather than by declaration: a
`const`/`let`/`var` or a `catch` parameter declared inside the affected
declaration shadows only the writes in its own `{ … }` block and the blocks
nested inside it, so `function f() { state.push(1); { let state = []; } }`
still writes the module's `state` while `function f() { let state = [];
state.push(1); }` does not. A destructuring local is judged by the same
binding-position rule as a destructuring parameter: only what sits in
BINDING position binds anything, never a property key, so `const { state:
alias } = source` shadows only `alias`, never `state`, while `const { key:
state } = source` shadows `state`. A real function/arrow parameter (bare, defaulted,
destructured, or rest, a default with its own parentheses included) shadows
the whole body it belongs to, and only that body: a parameter list binds the
one function/arrow body it immediately opens, never an enclosing function,
never a sibling one, and never the declaration as a whole, so `function
outer() { state.push(1); function inner(state) { … } }` still writes the
module's `state` from the write in `outer`'s own body, even though `inner`,
nested inside the same declaration, takes a parameter of the same name. A
`const`/`let`/`var` declared in a `for` or `for await` header (`for (const
state of items) { … }`, `for (let state = 0; …; state++) { … }`, `for (const
state in obj) { … }`) scopes to the LOOP it heads, not to whatever block
merely encloses the header text: the header sits before the loop's own `{`
opens, so a write after the loop still writes the module's `state`, and a
write inside the loop's own header (the update clause's `state++`) or body is
shadowed the same as any other loop-local. A `for` header with no braced body
(`for (const state of items) use(state);`) binds nothing at all — the safe
side, since there is no block to scope the declarator to. A declaration is
shadowed only when every write in it is covered; one
uncovered write keeps it visible, and one whose text cannot be lexed is
treated as not shadowed. Whether something is a genuine
parameter is judged only against a real parameter list (`function f(...)`,
`(...) =>`) — never a plain function CALL's argument list, which is textually
identical (`Reflect.set(store, k, v)` passes `store` as an argument; it does
not declare a parameter named `store`). The rule is containment, not order: a
write textually before a same-block `let` of the same name — a
temporal-dead-zone error in real JavaScript — is treated as shadowed. Two parameter forms are never recognized, and both err
in the safe direction: a method shorthand (`{ m(state) { … } }`) cannot be
told from a call followed by an unrelated block in the lexer's punctuation
stream, and a brace-less arrow (`state => state.push(1)`) opens no body span
to bind through — so a write through either parameter is counted against the
module binding, asking about more behaviors rather than dropping a write. That
holds when the method's NAME is the keyword itself: `{ function(state) { … } }`
and `{ catch(state) { … } }` are valid, and the header scans tell them from a
real header by syntax context, not spelling — an anonymous `function (` is
never recognized after `{`, `}`, or `;`, nor after a comma that sits directly
inside `{ … }` (a member key's positions), while a comma inside `( … )` or
`[ … ]` separates arguments or elements and the callback after it is a real
header whose parameter shadows; `catch (` is recognized only after the `}`
that closes a `try` block. An
object-literal key or shorthand (`{ count: 1 }`) was never mistaken for a
write in the first place — neither has the shape any write pattern above
matches. Text sitting inside a string, a template literal's own text, a
comment, or a regex literal never declares, binds, or writes anything: every
scan above runs over a copy of the declaration's text with exactly those
ranges blanked, by the lexer's own boundaries rather than a second regex
guess at them, so `const note = "let state;"; state.push(1)` never reads as
a local declaration of `state`, and the write that follows it still reaches
the module binding. For a TypeScript declaration, every scan above runs over
the TYPE-STRIPPED text, never the original annotated source: a raw
annotation (`function f(state: string[])`) is not the bare identifier or
pattern the binding-position rules expect, so reading the original text
would leave a real parameter or local unrecognized as shadowing anything,
silently widening reach rather than narrowing it. Every name match above is
Unicode-aware: a bind name matches only between non-identifier characters
(no `\p{ID_Continue}` character immediately before or after it), not by the
ASCII-only `\b` word boundary, so a Unicode binding name (`π`, `état`,
`変数`) — already a real identifier as far as the splitter is concerned — is
written, shadowed, and referenced exactly as an ASCII one is. The keyword
anchors those scans start from (`function`, `catch`, `for`, `const`/`let`/
`var`, `delete`, `Object.assign`, `Reflect.set`) are bounded the same way, so
an identifier that merely ends or begins with a keyword — a method named
`πfunction`, a variable named `constπ` — is never read as the keyword: under
`\b` the `function` suffix of `πfunction(state) { … }` was a function header,
its parameter shadowed the module binding, and a real write was dropped.

A nameless top-level piece (an IIFE, a bare call, an ordinary statement such
as `handlers.push(helper)`) has no name to key reach on, but it is still a
real node in this graph: a stable synthetic key by its position among
nameless pieces lets its own refs and writes count exactly like a named
declaration's. The position keys the graph; it does not decide what changed
— that is a separate multiset match on each piece's own text (S2), so a
piece that moved without its own text changing reads as unchanged there and
a reorder is caught by `declarations_reordered` instead. Before this, `handlers.push
(helper)` — ordinary top-level registration code with no name of its own —
was invisible to reach entirely: changing `helper` never made whatever reads
`handlers` affected, because nothing was checking that statement's text at
all.

Reading a data binding is not a write, and never by itself pulls in the
binding's other readers — only a write does. This is narrower on purpose: a
data binding is often a constant read from most of a file, and treating every
read as the trigger turned narrowing into a near-whole-file answer wherever
such a constant existed (a 40-goal replay of closed goals found the median
close jump from 57 to 169 behaviors asked, against roughly 172 per file,
before this was scoped to writes).

A reference for this purpose, and for the ordinary users/callees reach above,
includes a string literal in computed member access — `["helper"]` /
`['helper']`, whitespace allowed inside the brackets — whose content exactly
spells another declaration's bind name (`handlers["helper"]()`): a
string-keyed lookup reaches its target the same way a plain identifier
reference does. A bare string argument that merely spells a bind name
(`register("helper", helper)`, a log message, a status label) is not a
reference by itself; that same call still reaches `helper` through its
ordinary identifier argument, just not through the string.

**Exception: the goal-write lock, when its use is established as
synchronization only.** In `.gdd-controller/commands/_runtime.mjs`, the lock table
`goalWriteLocks` is written only by `lockGoalWrite` and `unlockGoalWrite`, and
every command that opens a goal transaction takes and releases it. An
affected declaration's write to that table does not make it written shared
state — so the table's readers and their users are not pulled in — only when
all of these hold; otherwise the ordinary rule above applies:

- the table and both helpers are present, complete, and textually identical
  in both versions, and are the table's only direct writers in either version
  (nameless statements included), and no declaration may hide bindings;
- the writing declaration is unchanged (text identical and binds complete in
  both versions), never names the table itself, and calls no transitive
  writer of the table other than the two helpers — reaching the lock through
  an intermediate such as `new GoalTx(...)` keeps the ordinary rule;
- every helper occurrence in it is a call whose arguments are each a plain
  identifier that is an untouched parameter of the outermost function
  enclosing the call (never declared locally, assigned or mutated anywhere in
  the declaration), an untouched module-level data binding that is not itself
  affected and that no affected declaration writes, or — inside a class, in a
  method shorthand declared directly in the class body that is neither
  `static` nor a `function`, reached through arrows only (never a field or
  static-block arrow, whose `this` may be the class, nor an object literal's
  method, whose `this` is that object) — `this.<member>` whose every assignment in the class is
  `this.<member> = <parameter>;` directly in its one constructor body, with
  no compound or destructuring assignment, `delete`, `++`/`--`,
  `Object.assign`/`Object.defineProperty`/`Reflect.set` on `this`, or `this`
  stored in a local, in a class with no `extends` clause whose every `this`
  is a named member access (a bare `this` -- an argument, a literal value, a
  `.call` receiver, an arrow's result -- hands the instance to code that may
  rewrite the member), whose every member called through `this` -- called,
  optionally called, tagged, or called from inside parentheses, each of which
  passes the instance as the callee's `this` -- is an instance method
  declared exactly once directly in the class body, with no other
  class-body member of that name and no `this` access to it other than a call
  (so nothing stores over it), that never reaches `this.constructor` or names
  `prototype`, and whose text declares no accessor (`get`/`set`
  before a property name in any form) and never names `__proto__`,
  `setPrototypeOf`, `defineProperty`/`defineProperties`, or
  `__defineGetter__`/`__defineSetter__` (any of which can make the
  constructor's assignment run code instead of storing the parameter). A
  backslash outside a literal in the declaration -- an identifier escape such
  as `this.goalId`, which names `goalId` -- is unrecognized. Each name is resolved against every scope enclosing
  the call, not only the innermost: a name that may be bound by anything
  else — a parameter of a nested function, of any concise arrow, or of an
  enclosing `catch`, or a nested `function`/`class` declaration — is
  unrecognized. One unrecognized occurrence — another argument form, the
  helper passed as a value — keeps the whole declaration a writer, and so
  does an `eval` or `with` token in it or in any affected declaration (either
  can assign or rebind a name no write edge shows);
- for a parameter origin, a global walk over every transitive caller finds
  none that is changed, has incomplete binds, or references anything a
  changed declaration can influence (other than through the writer itself),
  including data bindings such a declaration writes.

A changed declaration that reaches the lock, directly or through a callee,
still writes the table. The exception is named exactly, never by a
lock-looking name, and timing, ownership and scheduling effects are outside
this structural analysis: certification still judges them. An assignment
through an instance alias outside the class (`tx.goalId = …` elsewhere) is
not followed, the same residual as the alias write below.
`validators/narrowing.test.mjs` locks the positive case and each fallback.

**Known residual.** A write through an alias — `const c = registry;
c.push(x)` — is invisible to this rule: nothing in `c`'s own text spells
`registry`, so reach silently narrows past that write. Certification should
check for aliased mutation by hand until it is closed. Calls dispatched through
a non-literal key, such as `handlers.get(name)(context, helper())`, may also
hide a caller from the dependency walk, so certification must check those
routes by hand. A destructured,
defaulted or rest PARAMETER shadowing a module binding (`function f({ X } =
{})`, `function f(X = [])`, `function f(...X)`) is not a residual: the
shadowing rule above recognizes every one of those forms as local to the one
body its parameter list precedes, and `validators/reachsoundness.test.mjs`
locks each — including a nested function whose own parameter must not
shadow an enclosing write of the same name — against a no-parameter control.

A changed `import`, `reexport`, or `export {...}` line widens the question
more narrowly than that. Its users are only ever reached through the specific
names it binds, so only the names it added or removed between the two
versions count as its "changed" edge into reach — a user of a name the line
still offers unchanged is not reached through it, because that user runs the
same code it always did. A name the line offered on only one version — an
outright add or removal, or the two sides of a changed module specifier
(reported as one name removed and another added, since the specifier is part
of the name itself) — brings all of that version's names with it, on the
reasoning that a different module behind the same names means every user of
them now runs different code.

"I could not decide which function" is not a reason to skip a declaration or
to anchor it somewhere convenient. The anchor belongs on the declaration a
reader would point to if asked "where does the code make this true" — not on
its caller, not on a declaration nearby, not on the file as a whole unless S8
genuinely applies (below).

## Every changed declaration is classified

A goal that changes a declaration in a file the splitter can read owes it a
classification: the behavior ids it decides, or `// governs: none`. `goal
close` refuses `declaration_unclassified`, naming the file, line and
declaration, for any changed declaration carrying neither. A nameless
declaration — an IIFE, a bare `export default {…}`, a top-level call whose
first argument is not a string literal — is just as demandable as a named one;
it is reported as `(nameless)` since it has no name to name.

What counts as "changed" follows the same scope `goal close` narrows by:
every declaration whose text differs between the goal's base commit and the
working tree — a named one by its name, a nameless one by the multiset match
on its own text, so a changed nameless piece in a narrowed file is demanded
exactly as a changed named declaration is — plus (when the file's header
changed, or the base version failed to split, or the file is newly added)
every declaration in the new version, since there is nothing to compare it
to. `import`, `reexport` and
`exports` declarations, and the file's own header, are exempt — nothing in
them decides a rule.

## Tests carry `verifies:`

A test that changed and names a behavior in its `// verifies:` comment is
evidence about that behavior regardless of whether anything else in the file
reaches it, and `goal close` adds every id a changed test verifies to the
question it asks — an addition, never a narrowing: it can only make the
question larger, matching the conservative direction the rest of this
convention takes.

## Test files carry `verifies:` only

A test checks a rule; it never decides one. A file is a test file by its
path alone: a built-in pattern (`**/*.test.*`, `**/*.spec.*`, `**/test/**`,
`**/tests/**`, `**/__tests__/**`, `**/fixtures/**`, `**/*-test-support.*`,
`**/*.test-support.*`) or one the repository added to `.gdd/test-paths.json`
with `gdd test-paths set --add P --approved-by W` — a person's approval,
because a test path is exempt from `governs:`. `gdd test-paths` lists them.

In a test file:

- a test case — a top-level `test(…)`, `it(…)`, `describe(…)` or `suite(…)`
  call, or a top-level loop that registers one per row — carries `// verifies: B-…` when it checks a recorded behavior, and
  nothing otherwise; `gdd audit --anchors` counts a case with none as
  `test_unverified`, which is advisory;
- a helper carries no annotation at all, and `declaration_unclassified` never
  asks for one;
- a `governs:` comment of any form — ids, `none`, or malformed, wherever it
  sits — refuses `governs_in_test_file` at `goal close` for a changed test
  file, and fails `validators/validate.mjs --ci` for any tracked one (in an
  adopter, not for the files the distribution installs). JS, TS, JSX and TSX
  test files are read by `lib/comments.mjs`, a comment tokenizer that never
  strips types and reads strings, templates, regexes and JSX text as text,
  not by the whole-line anchor fallback below; a block comment counts when
  any of its lines, past `*` prefixes, starts `governs:`. The tokenizer
  fails closed: its documented rules (the header of `lib/comments.mjs`)
  decide every token: a `/` or `<` is decided only from the one token before
  it, by a fixed whitelist (rule 3 there), and after anything off it — a
  `}`, `++`, `--`, a postfix `!`, `of`, a closed JSX element, another
  keyword, or a line start after `return` — it refuses `test_file_unscannable` naming
  file, line and construct, at `goal close`, in `validate.mjs --ci` and in
  `gdd audit --anchors`. Rewrite the construct (parenthesize it, split the
  line) rather than guess.

A behavior that `applies_to` a test file is anchored there by a `file_grain`
entry, since no declaration in the file may carry `governs:`; `gdd anchors
propose` offers `verifies:` for test cases and nothing for helpers.

## Anchors outside JavaScript and TypeScript

The splitter reads `.js`, `.mjs`, `.cjs`, `.ts`, `.mts` and `.cts`. `.jsx` and
`.tsx` files, and any JS/TS file the splitter cannot lex or compile, take a
whole-line fallback: a line that, trimmed, is exactly `// governs: B-…[, …]`.
Every other language gets its own comment syntax, checked the same way — a
whole line, trimmed, matching exactly:

| Files | Anchor line |
| --- | --- |
| `.py`, `.sh`, `.rb`, `.yml`, `.yaml`, `.toml` | `# governs: B-…[, B-…]` |
| `.css`, `.scss` | `/* governs: B-…[, B-…] */` |
| `.html`, `.md`, `.xml`, `.svg` | `<!-- governs: B-…[, B-…] -->` |

These whole-line forms are read literally, with no lexer to tell a real
comment from a string that happens to look like one. The cost of a false
positive is bounded: a file none of these languages narrows onto in the first
place, so a false anchor there can only satisfy the anchoring requirement
below, never drop a behavior from `goal close`'s question. The same false
positive cannot happen inside a JS/TS string, because the splitter's anchors
come only from recorded line comments.

## `file_grain`, and its two commands

Some behaviors have no single owning declaration — a rule that binds every
function in a module, say, or an invariant that governs a whole directory, a
glob, a `.json` file, or a file in a language nothing above reads. Anchoring
such a rule to one declaration among many would read as coverage while a
change to any unanchored sibling could break the rule and never be asked
about. `file_grain` records that judgment on the behavior itself, not on the
file: `{ path, why }`, with `why` at least twenty characters, so a `goal
close` question about that path always includes the behavior regardless of
which declaration changed.

```bash
node .gdd-controller/gdd.mjs behavior capture --statement "…" \
  --applies-to lib/survey.mjs --file-grain 'lib/survey.mjs|no reader or renderer owns this alone; it binds all of them' \
  --goal <goal-id> --actor "<who>"

node .gdd-controller/gdd.mjs behavior amend --behavior B-9a0fa516 \
  --file-grain 'lib/survey.mjs|…' --actor "<who>"

node .gdd-controller/gdd.mjs behavior amend --behavior B-9a0fa516 \
  --clear-file-grain lib/survey.mjs --actor "<who>"
```

`file_grain` is required for, and only for, an `applies_to` entry that is a
directory, a glob, `.json`, or an extension none of the tables above name —
none of those ever resolves to one anchorable declaration or line. It is also
allowed on a JS/TS or other coverable file for a rule that genuinely has no
owning declaration.

**This is not an escape hatch.** "I could not decide which function" is not a
reason; the reason has to be that no declaration owns the rule, and it has to
survive a reader checking it against the code. This document used to carry a
table of file-grain-only behaviors for exactly this judgment; `file_grain`
replaced that table; the two entries it listed, B-9a0fa516 and B-12985c56, now
carry their `file_grain` reasons on the behavior records themselves, and the
controller writes that field — not this document.

## What `goal close` does with all of it

For each changed path in a file the splitter can read, `goal close` narrows
the question from every behavior filed against the file to the ones an
affected declaration governs — where affected means the declaration itself
changed, every nameless top-level piece unconditionally — whether or not its
own text changed (a real node in the reach graph now, not only an
always-kept governed id — see "Where anchors go" above), which is what makes
it safe to narrow a path whose nameless piece changed instead of sending the
whole file — everything that uses a changed one (transitively), what it directly
calls, and every module-level data binding some OTHER already-affected
declaration WRITES, directly or by calling something that does (plus
everything that in turn uses that binding, to a fixed point — see "Where
anchors go" above, including the write definition, the shadowing rule, and
the known residuals) — plus any behavior with no anchor anywhere in the file
(nothing to narrow against, so it stays in), plus any behavior with a
`file_grain` entry naming the path. Narrowing only ever removes a behavior
from that set; it never adds one except through `verifies:` on a changed
test, above.

A nameless piece the comparison cannot align at all also falls back to the
whole file: the match keys on the piece's own text, so a head-side piece the
splitter listed with no text to normalize matched no form the comparison
recognizes, and rather than guess, `declarationGrain` keeps the whole-file
answer (`nameless_declaration_changed`, in its existing place in the
decision order, right after `header_changed`). A nameless piece whose text
simply differs is not this case: it narrows, and is named in the
declaration-grain result's `changed_nameless`.

Two conditions skip narrowing entirely and fall back to the whole file, the
same way a `.jsx`/`.tsx` file or an unsplittable one does: EVERY top-level
piece common to both versions — named by name, nameless by its own text,
compared together as one interleaved sequence rather than as two separate
named-only/nameless-only sequences (a named declaration and a nameless
statement trading places changes evaluation order without changing either
one's own text in isolation, so comparing them separately would miss it) —
runs in a different relative order (`declarations_reordered` — a reorder is
observable even when no piece's own text changed, so it is never narrowed),
or a declaration on either version may hide a top-level binding the splitter
could not fully list in its own `binds` (`declarations_hidden`).

Before it asks, seven refusals must clear, none of them accepting
`--approved-by` — every one is cleared by editing source or recording
information:

- `governs_in_test_file` — a changed test file carries a `governs:` comment.
- `anchor_malformed` — a recorded `governs:`/`verifies:` comment in a changed
  file does not match the grammar.
- `anchor_unknown_behavior` — an anchor names a behavior id that does not
  exist.
- `anchor_retired_behavior` — an anchor, in a changed file or in any file a
  behavior this goal retired still `applies_to`, names a behavior that is
  retired.
- `declaration_unclassified` — a changed declaration carries neither `governs`
  ids nor `governs: none` nor `verifies` ids.
- `behavior_unanchored` — a behavior this goal captured or amended has no
  anchor, and no `file_grain` entry, covering one of its `applies_to` paths.
- `behavior_subject_lost` — an active behavior had a `governs:` anchor outside
  tests in a changed path at the goal's `base_commit`, and no `governs:`
  anchor outside tests names it anywhere in the working tree now: only tests
  remain. Re-anchor it on the declaration that now decides it, or retire it.
  A behavior with no such anchor at the base is never asked. `work done` runs
  the same check.

`gdd audit --anchors` reports the same two gaps — unclassified declarations
and unanchored behaviors — across the whole repository, plus malformed and
dangling anchors and every file that does not split, always `ok: true` and
writing nothing. `gdd anchors propose` ranks candidate declarations for an
unclassified declaration or an unanchored behavior, from the tokens a
behavior's statement shares with a declaration's name, binds, and string
literals; it is a proposal for an agent to judge and act on, never a decision,
and it also writes nothing.
