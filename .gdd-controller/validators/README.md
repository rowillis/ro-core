<!-- Process designer: Rodney Willis -->
# Validators

Validators are deterministic predicates, not phase gates. Run the dependency-free Node.js validator from the repository root:

```bash
node .gdd-controller/validators/validate.mjs --workspace . --goal GOAL-2026-08-ship-the-rate-limiter
```

`--goal` takes any fragment that matches a single goal, so `--goal rate-limiter` selects the same one.

Use `--all` to audit all goals, `--ci --all --allow-empty` for repository CI, or `--fingerprint NODE-ID` with one selected goal to compute the canonical subject fingerprint used by evidence.

Use `--idea IDEA` to validate an idea snapshot and event stream, or `--ideas` to produce the read-only idea portfolio used by the `/ideas` command.

`catalog.json` defines machine-readable applicability for all 15 implemented predicates: `graph_integrity`, `work_terminal`, `criterion_evidence`, `constraint_evidence`, `blocking_findings`, `pending_decisions`, `invalidation_closure`, `preserved_behavior_defects`, `preserved_behavior_conflicts`, `retry_exhaustion`, `independent_review`, `trust_boundary`, `recovery`, `accessibility`, and `deployment`. Graph integrity and terminal work are separate predicates on purpose: a goal with work still in flight is incomplete, not malformed, so `--ci` does not fail a repository for having work in progress.

The same predicates back `node .gdd-controller/gdd.mjs audit`, which `goal close` runs before it will close anything.

Validator outcomes are durable:

- pass: run `gdd evidence record` to append admissible evidence linked to its subject;
- fail: run `gdd finding add` to append a finding linked to its subject;
- stale: run `gdd invalidate` to retire the evidence and mark dependent claims;
- unavailable: record the reason and keep the claim unsatisfied.

This runner never mutates `.gdd` state. `gdd.mjs` owns every mutation; the runner decides whether the resulting evidence is admissible and whether the completion predicates pass.

## Test fixtures

Every `.js`, `.cjs`, and `.mjs` file under this directory and under `.gdd-app/test/`, including a nested file, loads `fixture-temp.mjs` and creates its temp fixtures with `fixtureDir(prefix)`. `fixture-temp.mjs` and `validate.mjs` are not test files. Each test file loads the helper before anything from `node:fs`, and `fixture-temp.test.mjs` fails when one does not. When it loads, the helper replaces `fs.mkdtempSync`, `fs.mkdtemp` and `fs/promises` `mkdtemp`: a call made from a file under either test tree, or from code with no file (`eval`, `new Function`), throws `direct_mkdtemp`, however the function was reached, so the test that makes it fails. Controller and app code a test runs in-process keeps the real function, inside the run directory. Each test process keeps its fixtures in `$TMPDIR/gdd-test-run-<pid>-<startMs>/`, writes a marker file the helper recognizes, points `TMPDIR` at the run directory for everything it spawns, and removes the run directory when the file finishes, pass or fail, unless a nested helper run inside it still belongs to a live pid. A run killed first leaves its directory; the next process that loads the helper removes only those marked run directories whose pid is dead and that do not contain a live nested helper run. A matching name with no marker, a file, a symlink, a run whose pid is alive, and a dead parent that still holds a live nested run are left in place.
