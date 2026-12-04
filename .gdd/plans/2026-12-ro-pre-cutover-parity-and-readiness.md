Plan: Ro-pre-cutover-parity-and-readiness
===============================================================================

> Status: Specifying
> Idea: IDEA-2026-12-ro-pre-cutover-parity-and-readiness
> Created: 2026-12-04
> Preserves: B-06ae8a8c, B-0d3e225c, B-21d2e70d, B-25f0e11d, B-33d7a639, B-362d9391, B-45b20b40, B-4c6f9b78, B-50a547a2, B-5347bd4e, B-557b9ed2, B-5a9151e0, B-637ecd5f, B-69609a91, B-6e2d990a, B-76792827, B-7ea9906e, B-821ddea9, B-8c960fe6, B-8f4e16b5, B-8f569804, B-96fac8f1, B-974d9aa0, B-a1d585a4, B-acf1cf27, B-af9be405, B-b36e6199, B-b89ea4ef, B-c022dbe9, B-c9e94d51, B-d348840a, B-dd4146d7, B-f561e319, B-f8c74d39, B-f9757c72

## Concept

Bring the standalone Rust `ro` binary and workspace crates (`ro-store`, `ro-core`, `ro-cli`, `ro-mcp`, `ro-surfaces`, `ro-integration-tests`) to full daily-driver `gdd 32.1.3` workflow parity and cutover readiness before retiring GDD in this repository. This plan closes all 24 remaining Verdict `4` blockers from the 196-command parity audit, completes the remaining daily-driver idea/plan/goal/work/area/outcome/behavior/bugs/test/run/hooks/surfaces/migration commands, resolves `FIND-0004` (`ETXTBSY`-resilient spawned test retries in `parity_32_1_3`), incorporates `Effort to fix` estimates from `IDEA-2026-12-effort-to-fix-finding-reviews` (with `Q-0001` and `Q-0002` defaults explicitly marked as proposed pending Rodney Willis's confirmation), and fulfills standing confirmed outcomes `O-a58c4099` (standing bug-to-property and implicit-invariant verification rules in surfaces and briefs) and `O-8f089489` (clean-room adopter CI self-containment).

All changes preserve GDD supervision in `ro-core` until Slice 6's offline dogfood dry-run passes; legacy GDD artifacts (`.gdd-controller/`, `.gdd/`, `.gdd-app/`, root `gdd`/`gdd.cmd`, legacy `gdd-ui-prototyper` files, and `.github/workflows/gdd.yml`) are retired only during the post-Slice-6 cutover step while preserving required `gdd-process` CI check continuity.

```mermaid
flowchart TD
  subgraph Batch2B["Batch 2B: Pre-Cutover Parity & Readiness (6 Slices)"]
    S1["Slice 1: Decisions, Close-Check, Status/Next & Goal Lifecycle<br/>Verdict 4 #1-#7 | Outcome O-bab8093f"]
    S2["Slice 2: Write Guards, Findings/Effort, Work & Maintenance Views<br/>Verdict 4 #8-#14 | Outcome O-c69e92fb"]
    S3["Slice 3: Durable Idea & Three-Level Plan Lifecycle<br/>Verdict 4 #15-#16 | Outcome O-560e9004"]
    S4["Slice 4: Test Registry, Rotated ro run, Hooks & ETXTBSY<br/>Verdict 4 #17-#20 + FIND-0004 | Outcome O-de55f027"]
    S5["Slice 5: Surfaces, Skills Packaging & Adopter Clean-Room CI<br/>Verdict 4 #21-#23 + O-a58c4099 + O-8f089489 | Outcome O-cc11664f"]
    S6["Slice 6: Lossless migrate-from-gdd & Offline Dogfood Cutover<br/>Verdict 4 #24 | Outcome O-69e18148"]
  end
  S1 --> S2 --> S3 --> S4 --> S5 --> S6
  R1["Standing Rule 1:<br/>Every bug fixed -> deterministic offline property test"] -. governs .-> Batch2B
  R2["Standing Rule 2:<br/>All implicit invariants -> formal proof or counterexample + test"] -. governs .-> Batch2B
```

### Journey coverage

- **Originating ideas:** `IDEA-2026-12-ro-pre-cutover-parity-and-readiness` (primary pre-cutover batch spanning all 24 Verdict `4` blockers and full daily-driver GDD workflows) and `IDEA-2026-12-effort-to-fix-finding-reviews` (`Q-0001` and `Q-0002` carried with proposed defaults for human confirmation at plan approval).
- **Actors & triggers:**
  - *Coordinating or Coding Agent:* drives daily discovery and delivery (`ro idea`, `ro plan`, `ro goal`, `ro work`, `ro evidence`, `ro finding`, `ro behavior`, `ro test`, `ro run`, `ro status`, `ro next`), submits outcome-preserving decision proposals (`ro decide propose`, `ro proposal assess`, `ro decide resolve`, `ro decide reassess`), installs and triggers pre-push checks (`ro hooks install|run`), syncs agent surfaces (`ro surfaces sync|check`), and executes lossless migration (`ro migrate-from-gdd`).
  - *Independent Advisor / Certifier Rung:* evaluates outcome-preserving decision proposals via framed `ro-adversarial/1` assessment (`ro proposal assess`) and produces `ro-adversarial/1` findings that include structured `effort_to_fix` estimates (`effort` + optional `scope_note`).
  - *Human Authority (`CON-01` proof):* confirms outcomes (`ro outcome confirm`), approves plans/slices (`ro plan approve|ready|slice`), answers `requires_human` decisions (`ro decide answer`), authorizes blocking waivers and behavior retirements (`ro behavior retire`), accepts satisfied goals (`ro goal accept`), and cancels in-flight goals (`ro goal cancel`).
- **Explicit Stream 2 deferrals (out of scope here):** Interactive `ro plan prototype` UI scaffolding command generation (the `ro-prototype` skill covers manual standalone HTML/React prototyping cleanly and notes `ro plan prototype` deferral without broken links) and multi-goal release batch orchestration (`SDEC-09`) beyond existing single-goal delivery.

## Workflows

```mermaid
flowchart LR
  ID["Idea Lifecycle<br/>capture / refine / evaluate / to-plan / to-goal"] --> PL["Plan Lifecycle<br/>new / specify / ready / slice / emit / close"]
  PL --> EX["Execution & Verification<br/>work / test registry+run / run ladder / close-check"]
  EX --> DEC["Decision & Finding Loop<br/>decide propose -> proposal assess -> resolve or CON-01 answer<br/>finding add with effort_to_fix"]
  DEC --> EX
  EX --> SUR["Surfaces & Clean-Room CI<br/>surfaces sync --replace-gdd-surfaces / surfaces check"]
  SUR --> MIG["Cutover Dry-Run<br/>migrate-from-gdd -> ro close-check --goal -> ro audit --all"]
  MIG --> CUT["Post-Slice-6 Cutover<br/>Retire .gdd* / gdd wrappers / preserve CI check"]
```

```mermaid
sequenceDiagram
  actor Agent
  actor Human
  participant CLI as ro CLI / Store
  participant Adv as ro-adversarial/1 Assessor

  Agent->>CLI: ro decide request --goal G --question ... --options ... [--requires-human]
  CLI-->>Agent: Created DEC-NNNN (Active or AwaitingHuman if requires_human)

  alt Outcome-preserving decision (requires_human == false)
    Agent->>CLI: ro decide propose --goal G --decision DEC-NNNN --recommend OPT --rationale ...
    CLI-->>Agent: Immutable proposal PROP-NNNN recorded
    Agent->>CLI: ro proposal assess --goal G --proposal PROP-NNNN
    CLI->>Adv: Dispatch framed ro-adversarial/1 assessment
    Adv-->>CLI: verdict=pass, recommended_option=OPT, outcome_preserving=true
    CLI-->>Agent: Single-use assessment receipt PASS-NNNN (consumed=false)
    Agent->>CLI: ro decide resolve --goal G --id DEC-NNNN --choice OPT --proposal PROP-NNNN --assessment PASS-NNNN
    CLI-->>Agent: Receipt marked consumed=true; DEC-NNNN Resolved; AwaitingHuman -> Active iff 0 human decisions remain
  else Human-gated or Blocked decision (requires_human == true)
    Agent->>CLI: ro decide resolve (without CON-01 proof)
    CLI-->>Agent: Refused (human_approval_required)
    Human->>CLI: ro decide answer --goal G --id DEC-NNNN --choice OPT --approver ... --proof ...
    CLI-->>Human: DEC-NNNN Resolved; AwaitingHuman -> Active iff 0 requires_human remain; Blocked unchanged
  end
```

1. **Slice 1 — Decision Gating, Close-Check Discovery, Status/Next & Goal Lifecycle (`O-bab8093f`):**
   - Full outcome-preserving control pipeline (`decide request`, `decide propose`, `proposal assess`, `decide resolve`, `decide answer`, `decide reassess`, `goal amend --decision --proposal`), commit-HEAD & criterion/constraint evidence checks on `close`/`close-check` plus git branch & `Ro-Goal` trailer discovery, non-swallowing `ro status`, audit-aware `ro next`, and `goal pause`/`block`/`resume`/`cancel` + `goal accept` carried-finding fan-out.
2. **Slice 2 — Write Guards, `Effort to fix`, Behavior/Finding/Work Parity & Maintenance Views (`O-c69e92fb`):**
   - Closed referential & terminal-goal guards on `outcome add`, `goal create`/`start`, `evidence record`, `finding add`, `behavior add`; `ro-adversarial/1` prompt/example + parser updates in `crates/ro-core/src/adversarial.rs` adding `effort_to_fix` (`invalid_finding_effort`); `CON-01` `behavior retire`, standalone `bug` reporting/resolution, justified `work done`/`waive`, `area rename`/`merge`, `outcome amend`/`reject`/`retire`, `--history` flags, and `bugs [--stranded]`.
3. **Slice 3 — Durable Idea & Three-Level Markdown Plan Lifecycle (`O-560e9004`):**
   - Complete idea lifecycle (`capture`, `refine`, `evaluate`, `rename`, `reopen`, `park`, `discard`, `to-plan`, `to-goal`/`promote`) and three-level plan lifecycle (`new`/`create`, `specify`, `ready`, `unready`, `slice`, `emit`, `to-goal`, `drop`, `close`) with SHA-256 content-digest staleness gating and confirmed-outcome validation.
4. **Slice 4 — Test Registry, Rotated `ro run` Ladder, Git Hooks & `ETXTBSY` Fix (`O-de55f027`):**
   - Targeted per-goal test registry & multi-pattern test suites (`test registry`, `test configure|all|prune`, `test run`, `test-paths`, `test-inputs`), `ro run` extending `crates/ro-cli/src/acp.rs`'s rotated pinned ladder & `WorkspaceSnapshot` guard, `ro hooks install|run`, ergonomic model/envelope commands, and `ETXTBSY` retry hardening in `parity_32_1_3`.
5. **Slice 5 — Agent Surfaces Packaging, Standing Rules & Clean-Room Adopter CI (`O-cc11664f`, `O-a58c4099`, `O-8f089489`):**
   - Package all seven multi-agent skills (including properly scoped `ro-prototype`), `AGENTS.md`/`CLAUDE.md`, `agents list|eject`, legacy GDD marker replacement with `.ro/surface-backups/<timestamp>/` preservation under `--replace-gdd-surfaces`, standing rules guidance (`O-a58c4099`), fail-closed `surfaces check`, and offline single-commit clean-room CI verification (`O-8f089489`).
6. **Slice 6 — Lossless `migrate-from-gdd` & Offline Dogfood Cutover Dry-Run (`O-69e18148`):**
   - Extend `ro migrate-from-gdd` to map 100% of `.gdd/` records into `.ro/` or an explicit `accounted_deferred` ledger (`unmapped_items: []`), run a full offline dogfood cutover dry-run on `ro-core` (`migrate-from-gdd`, `ro close-check --goal <ID>`, `ro audit --all`, static clean-room scan), and validate the post-Slice-6 legacy cleanup checklist.

## Specifications

```mermaid
stateDiagram-v2
  [*] --> Active: goal create / start / plan emit
  Active --> Paused: goal pause
  Active --> Blocked: goal block
  Active --> AwaitingHuman: decide request (--requires-human)
  Paused --> Paused: decide request (--requires-human)
  Blocked --> Blocked: decide request (--requires-human)
  Paused --> Active: goal resume (0 pending requires_human)
  Paused --> AwaitingHuman: goal resume (>=1 pending requires_human)
  Blocked --> Active: goal resume (0 pending requires_human)
  Blocked --> AwaitingHuman: goal resume (>=1 pending requires_human)
  AwaitingHuman --> Active: decide answer / resolve (0 pending requires_human remain)
  AwaitingHuman --> AwaitingHuman: decide answer / resolve (>=1 pending requires_human remain)
  Active --> Satisfied: goal close
  Satisfied --> Accepted: goal accept (CON-01 + carried resolution fan-out)
  Active --> Cancelled: goal cancel (CON-01 + carried reopen)
  Paused --> Cancelled: goal cancel (CON-01 + carried reopen)
  Blocked --> Cancelled: goal cancel (CON-01 + carried reopen)
  AwaitingHuman --> Cancelled: goal cancel (CON-01 + carried reopen)
  Accepted --> [*]
  Cancelled --> [*]
```

### Verdict 4 Blocker Coverage (24/24)

| # | Blocker Command / Feature | Slice | Acceptance Criterion |
| --- | --- | --- | --- |
| 1 | `ro status` (fail-closed diagnostics, non-swallowing errors) | Slice 1 | Slice 1 AC 3 |
| 2 | `ro next` (audit-aware next action, decision/gate priority) | Slice 1 | Slice 1 AC 3 |
| 3 | `ro goal resume` (Paused/Blocked transition parity) | Slice 1 | Slice 1 AC 4 |
| 4 | `ro goal close` (HEAD commit match, criterion/constraint evidence) | Slice 1 | Slice 1 AC 2 |
| 5 | `ro close-check` (branch/`Ro-Goal` discovery, criterion/constraint checks) | Slice 1 | Slice 1 AC 2 |
| 6 | `ro decide request` (`--requires-human` flag, options list, goal state) | Slice 1 | Slice 1 AC 1 |
| 7 | `ro decide resolve` (option validation, proposal+assessment / human gating) | Slice 1 | Slice 1 AC 1 |
| 8 | `ro outcome add` (referential & area validation guards) | Slice 2 | Slice 2 AC 1 |
| 9 | `ro goal create` / `ro goal start` (outcome/criterion referential parity) | Slice 2 | Slice 2 AC 1 |
| 10 | `ro work done` (justified completion, cumulative paths, terminal guard) | Slice 2 | Slice 2 AC 3 |
| 11 | `ro evidence record` (subject/goal/admissibility validation guards) | Slice 2 | Slice 2 AC 1 |
| 12 | `ro finding add` (consequence, severity, `effort_to_fix`, goal guard) | Slice 2 | Slice 2 AC 1 |
| 13 | `ro behavior add` (outcome/glob confinement validation guards) | Slice 2 | Slice 2 AC 1 |
| 14 | `ro behavior retire` (`CON-01` proof, non-terminal dependency guard) | Slice 2 | Slice 2 AC 2 |
| 15 | `ro idea promote` (`to-goal` defect-rooted alias & open remainder) | Slice 3 | Slice 3 AC 1 |
| 16 | `ro plan create` (`new` alias & three-level markdown scaffolding) | Slice 3 | Slice 3 AC 2 |
| 17 | `ro test registry` (`show`/`configure`/per-goal targeted mapping) | Slice 4 | Slice 4 AC 1 |
| 18 | `ro test run` (targeted registry execution & stale/dirty commit checks) | Slice 4 | Slice 4 AC 1 |
| 19 | `ro test-paths` (file-to-test-target resolution & migration) | Slice 4 & Slice 6 | Slice 4 AC 1 & Slice 6 AC 1 |
| 20 | `ro run` (rotated ladder dispatch, role/step/goal/head parity, write guard) | Slice 4 | Slice 4 AC 2 |
| 21 | `ro surfaces sync` / `surfaces build` (full templates, skills, markers) | Slice 5 | Slice 5 AC 1 |
| 22 | `ro surfaces check` (drift/orphan/nested/manifest verification) | Slice 5 | Slice 5 AC 2 |
| 23 | Missing surface manifest & skill template packaging parity | Slice 5 | Slice 5 AC 1 & AC 2 |
| 24 | `ro migrate-from-gdd` (lossless `.gdd/` import & dogfood parity) | Slice 6 | Slice 6 AC 1 & AC 2 |

### Acceptance criteria

**Slice 1: Decision Option/Assessment/Human Gating, Close-Check Discovery, Status/Next & Goal Lifecycle**
Outcome: `O-bab8093f`
1. `ro decide request --goal <G> --question <TEXT> --options <OPT>... [--requires-human]` creates a pending decision with closed non-empty options (`invalid_argument` if empty or duplicated); `ro decide propose --goal <G> --decision <DEC-ID> --recommend <OPT> --rationale <TEXT>` records an immutable proposal against a pending decision (`invalid_argument` if `<OPT>` is not among the decision's allowed options, `invalid_state_transition` if already resolved); `ro proposal assess --goal <G> --proposal <PROP-NNNN>` runs a framed advisory assessment verifying a passing outcome-preserving verdict matching the recommended option and issues a single-use unconsumed assessment receipt; `ro decide resolve --goal <G> --id <DEC-ID> --choice <OPT>` enforces choice membership, refuses with `human_approval_required` whenever the decision requires human approval, and otherwise requires either a matching unconsumed passing assessment receipt (`--proposal` + `--assessment`, atomically consuming the receipt) or live `CON-01` human proof; `ro decide answer` resolves human-gated decisions with `CON-01` proof; `ro decide reassess [--goal <G>]` invalidates stale proposals when goal criteria change; and `ro goal amend --goal <G> [--outcome <TEXT> | --criteria <TEXT>... | --decision <DEC-ID> --proposal <PROP-NNNN>]` restricts outcome/scope changes without human `CON-01` proof unless backed by a resolved outcome-preserving proposal+assessment.
2. `ro close-check [--goal <G>] [--head <REV>] [--json]` and `ro goal close --goal <G>` discover the target goal when omitted from either the current git branch matching `^goal/(GOAL-[A-Za-z0-9._-]+)$` or the `Ro-Goal: <GOAL-ID>` trailer on `HEAD` (failing closed if ambiguous or absent), verify that targeted test runs and certification receipts match current `HEAD` commit SHA, verify that every goal criterion and active constraint has admissible supporting evidence (`close_gate_refused` on missing/inadmissible/stale checks), and leave workspace/git/`ro` store state bit-for-bit untouched during `close-check`.
3. `ro status [--goal <G>] [--json]` refuses cleanly with diagnostic context instead of silently swallowing corrupt/locked/unreadable canonical state; `ro next [--goal <G>] [--json]` incorporates live close-gate, audit, pending-decision, open-work, and open-finding blockers to recommend the exact highest-priority next command (`decide answer`, `decide resolve`, `work start|done`, `test run`, `certify run`, `goal close`, or `goal accept`) rather than static heuristics.
4. `ro goal pause --goal <G> --why <TEXT>` and `ro goal block --goal <G> --why <TEXT>` transition `Active` goals cleanly (`invalid_state_transition` otherwise); `ro goal resume --goal <G>` resumes `Paused` or `Blocked` goals to `AwaitingHuman` if any pending human-required decision exists and to `Active` otherwise; resolving or answering a pending human-required decision transitions `AwaitingHuman` to `Active` only when zero pending human-required decisions remain while never leaving `Blocked` or `Paused` (and requesting a human-required decision while `Paused` or `Blocked` preserves `Paused`/`Blocked`); `ro goal cancel --goal <G> --why <TEXT> --approver ... --proof ...` cancels non-terminal (`Active`/`Paused`/`Blocked`/`AwaitingHuman`) goals with `CON-01` proof and returns any non-resolved findings carried *into* that goal back to `Open` on their originating source goals; `ro goal accept --goal <G> --reviewed <DIGEST> --approver ... --proof ...` transitions any `Carried` findings on source goals whose linked target finding on `<G>` is `Resolved` to `Resolved`.
5. Deterministic offline property tests (Slice 1) cover multi-decision goal state transitions, single-use assessment receipt consumption, human-gating refusals, carried-finding fan-out/reopen on accept/cancel, commit-SHA close-gate checks, and verify Slice 1's documented implicit-invariant proofs with zero counterexamples.

**Slice 2: Referential Write Guards, `Effort to fix` Estimates, Behavior Retirement, Work Parity & Maintenance Views**
Outcome: `O-c69e92fb`
1. `ro outcome add`, `ro goal create`, `ro goal start`, `ro evidence record`, `ro finding add`, and `ro behavior add` validate referenced areas, confirmed outcomes, non-terminal goals, workspace-relative globs, and non-empty rationales fail-closed before mutating canonical state (`not_found`, `invalid_state_transition`, `path_outside_workspace`, `invalid_argument`); adversarial review/certification brief generation includes `effort_to_fix` instructions and JSON schema example, strict adversarial report parsing validates `effort_to_fix` on all reported findings under the proposed `Q-0001`/`Q-0002` design (`trivial|small|medium|large` enum plus optional scope note; refusing missing/invalid values on new reports with `invalid_finding_effort`), `ro finding add|list|show` accepts optional legacy omissions while supporting `--effort` and `--effort-note`, and acceptance reports render `Effort to fix` alongside each finding's description and consequence without disturbing digests when omitted on legacy records.
2. `ro behavior retire --id <B-ID> --why <TEXT> --approver ... --proof ...` requires `CON-01` human proof, verifies no active non-terminal goal criterion or unaddressed conflict depends on `<B-ID>` (`invalid_state_transition` otherwise), and preserves historical references; standalone `ro bug report` and `ro bug resolve` create/resolve defect reports and link them cleanly to defect behaviors or defect-rooted goals.
3. `ro work done --goal <G> --node <W-ID> [--changed-paths ...] [--why <TEXT>]` requires non-empty work summary or recorded workspace changes, merges changed file paths cumulatively across repeated calls without duplicate entries, and refuses terminal or missing work items (`invalid_state_transition`, `not_found`); `ro work waive --goal <G> --node <W-ID> --why <TEXT> --approver ... --proof ...` enforces human `CON-01` approval and valid non-terminal source state.
4. `ro area add|list|rename|merge` supports deterministic listing, atomic cross-entity area renaming (`--from <A1> --to <A2>`, failing on missing source or existing target), and area merging (`--from <A1> --into <A2>`, moving outcomes cleanly and refusing self-merge); `ro outcome amend|reject|retire` handles proposed wording edits (`CON-01` required for confirmed amendments/retirements, refusing retirements with active dependent goals); list commands (`goals`, `ideas`, `plans`, `outcomes`, `behaviors`, `findings`) omit terminal/archived entries by default and include them deterministically when `--history` is passed; `ro bugs [--stranded]` lists defect behaviors and defect-rooted goals (`--stranded` filtering to open unlinked defects with no active remediation goal).
5. Deterministic offline property tests (Slice 2) cover write-guard rejection invariance, `effort_to_fix` parsing/legacy compatibility, area rename/merge conservation, behavior retirement dependency checks, cumulative work paths, and verify Slice 2's documented implicit-invariant proofs with zero counterexamples.

**Slice 3: Durable Open-Remainder Idea & Three-Level Markdown Plan Lifecycle**
Outcome: `O-560e9004`
1. `ro idea capture`, `refine` (updating need, assumptions, questions, answers, constraints, options, and outcomes while preserving prior evaluations), `evaluate` (recording structured pressure-test evaluations), `rename` (before any plan/goal links exist, else `invalid_state_transition`), `park`, `reopen`, `discard`, `to-plan` (peeling a markdown plan while keeping the idea open), and `to-goal` / `promote` (defect-rooted conversion preserving open idea remainder) maintain valid sequences, revisions, and referential integrity across `.ro/ideas/`.
2. `ro plan new` / `ro plan create` scaffolds three-level markdown plans (`Concept`, `Workflows`, `Specifications`) linked to an idea or defect; `ro plan specify` binds `--preserves` and `--retires` behavior sets with zero overlap (`invalid_argument` on overlap); `ro plan approve` and `ro plan ready --plan <P> --slice <N>` record human `CON-01` approvals bound to canonical slice+plan SHA-256 content digests; `ro plan unready` clears readiness without rewriting markdown; `ro plan slice --action defer|drop|undrop` updates unemitted slice disposition; `ro plan emit [--slice <N> | --all]` refuses with `approval_stale` if plan markdown changed after approval/ready digest and refuses if target outcomes are unconfirmed (`invalid_state_transition`), otherwise creates active goals atomically and records emitted IDs idempotently; `ro plan to-goal` converts finished single-goal plans 1:1; `ro plan drop --why` abandons unconverted plans with zero active emitted goals; `ro plan close` closes a stream plan only when zero pending unemitted slices remain (`invalid_state_transition` otherwise).
3. Deterministic offline property tests (Slice 3) cover digest staleness detection, non-overlapping Keep/Retire enforcement, idempotent slice emission, open-remainder invariants across peel/park/reopen/promote, and verify Slice 3's documented implicit-invariant proofs with zero counterexamples.

**Slice 4: Test Registry, Rotated `ro run` Dispatch, Git Close Hooks & `ETXTBSY` Fix**
Outcome: `O-de55f027`
1. `ro test registry show|configure`, `ro test configure|all|prune`, `ro test run`, `ro test-paths`, and `ro test-inputs` resolve changed workspace files via targeted multi-pattern suite mappings (with coarse-only fallback triggers cleanly distinguished from per-crate targets), execute targeted tests offline via shell-free command specs with per-goal commit-bound pass/fail receipts, and fail closed with non-zero exit when any suite fails or unrecognized suite options are passed.
2. `ro run --role <ROLE> [--step <N>] [--plan <P>] [--goal <G>] [--head <REV>] [--max-steps <N>]` extends the existing rotated pinned model ladder and read-only workspace snapshot guard to dispatch single-shot or bounded multi-step role runs cleanly, failing closed if a read-only role mutates any tracked or untracked workspace file outside allowed output channels.
3. `ro hooks install` installs managed pre-push hook scripts safely; `ro hooks run` discovers referenced in-flight goals via branch or `Ro-Goal` trailer, exits `0` cleanly with `skipped: no_inflight_goal` when zero in-flight goals apply (including direct pushes on `main` or already terminal goals), and exits non-zero whenever an in-flight goal fails read-only `close-check`; ergonomic model/envelope configuration commands (`ro models set|resolve|list`, `ro config`) validate pinned providers without weakening digest/loopback constraints; integration test spawns retry `ETXTBSY` with bounded backoff so temporary executable-busy errors no longer flake multi-process test runs.
4. Deterministic offline property tests (Slice 4) cover path-to-suite resolution determinism, read-only rung mutation detection, hook skip/refusal classification, `ETXTBSY` bounded retry termination, and verify Slice 4's documented implicit-invariant proofs with zero counterexamples.

**Slice 5: Agent Surfaces Packaging, Standing Rules Templates & Clean-Room Adopter CI**
Outcome: `O-cc11664f`, `O-a58c4099`, `O-8f089489`
1. `ro surfaces sync [--replace-gdd-surfaces] [--json]` and `ro surfaces build` install and maintain all seven packaged multi-agent workflow skills (`ro`, `ro-idea`, `ro-plan`, `ro-prototype` — explicitly scoped to standalone HTML/React browser prototyping with Stream 2 note for `ro plan prototype` and zero broken links — `ro-goal`, `ro-run`, `ro-bug`), `AGENTS.md`/`CLAUDE.md` managed blocks, and `ro agents list|eject`; managed templates embed both standing verification rules (`O-a58c4099`: every bug fix adds a deterministic offline property test, and every implementation ships an implicit-invariants proof/counterexample matrix); when `--replace-gdd-surfaces` is passed, files carrying exact legacy GDD markers (`<!-- Process designer: Rodney Willis -->`, `<!-- constitution: sha256:... -->`, or line-1 YAML `# Process designer: Rodney Willis`) are copied verbatim to `.ro/surface-backups/<timestamp>/` prior to replacement and listed in command output, while unmanaged files without either `ro` or legacy markers fail closed with `unmanaged_surface_conflict`.
2. `ro surfaces check [--json]` verifies manifest presence (`surfaces.json` required), SHA-256 content hashes, zero unmanaged drift, zero orphaned surface directories, and zero nested managed markers across all configured agent harnesses, exiting non-zero with exact drift diagnostics on any mismatch.
3. Clean-room adopter CI verification (`O-8f089489`) demonstrates in an isolated single-commit checkout with zero `.gdd*` directories and a pre-populated offline Cargo cache (for pinned `suite-contracts` and workspace dependencies) that initializing `ro`, syncing surfaces, running a sample goal lifecycle, running `ro surfaces check`, and running offline workspace tests all succeed with zero references to `ro-core`-only git history or files; a static scan over production library/binary crates confirms zero hardcoded `ro-core` goal/idea/outcome IDs and zero live `.gdd*` reads outside migration and legacy-marker modules; CI workflow replacement plans preserve required `gdd-process` branch-check continuity.
4. Deterministic offline property tests (Slice 5) cover legacy marker detection, backup preservation under `--replace-gdd-surfaces`, drift detection accuracy, manifest round-trip integrity, and verify Slice 5's documented implicit-invariant proofs with zero counterexamples.

**Slice 6: Lossless `migrate-from-gdd` & Offline Dogfood Cutover Dry-Run**
Outcome: `O-69e18148`
1. `ro migrate-from-gdd [--source <PATH>] [--dry-run] [--json]` atomically and losslessly imports `.gdd/` state into `.ro/`, mapping test registries, dependency edges, test-paths, commit/provenance metadata, behavior acknowledgements, behavior conflicts & defects, full work-item statuses/retries/changed-paths, finding consequences/effort estimates/waivers/carries, evidence admissibility metadata, directory plans & slice metadata, all idea remainder fields (`need`, `assumptions`, `open_questions`, `evaluations`, `tags`, `next_sequences`, `revision`, `plan_ids`, `goal_ids`), legacy proposal/assessment records, and migrated/terminal goals so that every source record/field appears either in a documented `.ro/` field or in the migration report's explicit `accounted_deferred` list (`releases/`, `sessions/`, `usage/`, `prices.json`, `test-runs/`, `runs/`, `reviews/`) with zero silent drops (`unmapped_items: []`).
2. Full offline dogfood cutover dry-run on a snapshot of `ro-core` runs `ro migrate-from-gdd`, executes explicit `ro close-check --goal <G>` and `ro audit --all` cleanly with zero spurious blockers, passes clean-room static scan and cross-CLI parity comparisons on every active goal/idea/plan/behavior/outcome/finding, and validates readiness for the post-Slice-6 cutover checklist retiring `.gdd-controller/`, `.gdd/`, `.gdd-app/`, root `gdd`/`gdd.cmd`, legacy `gdd-ui-prototyper` files, and replacing `.github/workflows/gdd.yml`.
3. Deterministic offline property tests (Slice 6) verify idempotent dry-run vs commit migration counts, zero unmapped items across fixture matrices covering all legacy `.gdd/` entity variants, and verify Slice 6's documented implicit-invariant proofs with zero counterexamples.

### Input forms

- **Decision & proposal flags (`--goal`, `--decision`, `--id`, `--question`, `--options`, `--requires-human`, `--recommend`, `--choice`, `--rationale`, `--proposal`, `--assessment`)** — CLI arguments & canonical IDs — accepts: closed non-empty option lists, `PROP-NNNN` / `PASS-NNNN` / `DEC-NNNN` / `GOAL-*` IDs, trimmed non-empty rationales, and valid `CON-01` proof flags when `requires_human` is true or human override is used — because: free-form choices or bypassed human/advisor gates compromise `CON-01` and outcome preservation — otherwise: `invalid_argument`, `invalid_state_transition`, `human_approval_required`, `not_found`, or `approval_*`.
- **Close-check & git discovery (`--goal`, `--head`, `HEAD` branch / `Ro-Goal` trailer)** — CLI arguments & git metadata — accepts: explicit existing goal ID or zero/one unambiguous goal ID extracted from `^goal/(GOAL-[A-Za-z0-9._-]+)$` or `Ro-Goal: <GOAL-ID>` trailer, non-`-`-prefixed `--head` commit revision — because: ambiguous or flag-injected refs break read-only audit integrity — otherwise: `invalid_argument`, `not_found`, or `close_gate_refused`.
- **`effort_to_fix` & maintenance view flags (`--effort`, `--effort-note`, `--from`, `--to`, `--into`, `--history`, `--stranded`)** — CLI options & `ro-adversarial/1` JSON fields — accepts: closed enum `trivial|small|medium|large`, optional trimmed non-empty `scope_note` (proposed `Q-0001`/`Q-0002` defaults awaiting Rodney Willis's confirmation), unique safe area/entity IDs — because: unbounded effort strings or colliding renames corrupt prioritization and area links — otherwise: `invalid_finding_effort`, `invalid_argument`, `invalid_state_transition`, or `not_found`.
- **Idea & plan lifecycle inputs (`--id`, `--plan`, `--slice`, `--action`, `--preserves`, `--retires`, `--reviewed`, `--why`)** — CLI options & plan markdown headers — accepts: non-overlapping `--preserves` and `--retires` behavior sets, exact SHA-256 slice/plan approval digest matching current markdown bytes, closed slice actions `defer|drop|undrop` — because: overlapping behavior promises or stale plan edits invalidate emitted goal scope — otherwise: `invalid_argument`, `approval_stale`, `invalid_state_transition`, or `not_found`.
- **Surface sync & legacy marker inputs (`--replace-gdd-surfaces`, managed headers, `--dry-run`)** — filesystem markers & CLI flags — accepts: exact legacy GDD headers (`<!-- Process designer: Rodney Willis -->`, `<!-- constitution: sha256:[0-9a-f]{64} -->`, or line-1 YAML `# Process designer: Rodney Willis`) with automatic backup to `.ro/surface-backups/<timestamp>/` — because: silent overwrites of unmanaged or customized user files risk losing user edits — otherwise: `unmanaged_surface_conflict` or `invalid_argument`.

**Departs from the obvious**
- Resolving a decision on a `Paused` or `Blocked` goal *never* flips the goal to `Active`; only `ro goal resume` leaves `Paused`/`Blocked` (entering `AwaitingHuman` if human decisions remain pending).
- `ro hooks run` treats zero referenced in-flight goals (such as `main` branch pushes) as a clean pass (`exit 0`, `skipped: no_inflight_goal`), rather than failing outside `goal/*` branches.
- Legacy unestimated findings loaded from disk degrade gracefully with omitted `Effort to fix` rendering, whereas *new* `ro-adversarial/1` reports enforce `effort_to_fix` (`invalid_finding_effort`).

### Work

- **Implement Slice 1 outcome-preserving decision pipeline (`decide propose`, `proposal assess`, `decide resolve`, `decide reassess`, `goal amend`), goal discovery (`Ro-Goal` trailer + branch), close-check commit/criterion gates, `status`/`next`, and goal lifecycle transitions (`pause`/`block`/`resume`/`cancel`/`accept` fan-out)** — implement — `crates/ro-store/src/contracts.rs`, `crates/ro-store/src/store.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/error.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-core/src/acceptance.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2b-slice-1.md`
- **Verify Slice 1 decision gating, multi-decision state machine properties, carried-finding accept/cancel fan-out, and implicit-invariant proof matrix** — verify — `crates/ro-core/tests/ro_core_engine.rs`, `crates/ro-cli/tests/ro_cli_e2e.rs`, `crates/ro-core/tests/batch_2b_slice_1_properties.rs`
- **Implement Slice 2 write-time referential guards, `effort_to_fix` schema/prompt (`adversarial.rs`)/rendering, `CON-01` behavior retire, standalone bugs, justified work done/waive, area rename/merge, outcome amend/reject/retire, `--history`, and `bugs --stranded`** — implement — `crates/ro-core/src/types.rs`, `crates/ro-core/src/error.rs`, `crates/ro-core/src/adversarial.rs`, `crates/ro-core/src/acceptance.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-store/src/store.rs`, `crates/ro-store/src/index.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2b-slice-2.md`
- **Verify Slice 2 referential guards, `effort_to_fix` property tests, area conservation, behavior retire, and implicit-invariant proof matrix** — verify — `crates/ro-core/tests/ro_core_engine.rs`, `crates/ro-cli/tests/ro_cli_e2e.rs`, `crates/ro-core/tests/batch_2b_slice_2_properties.rs`
- **Implement Slice 3 full idea lifecycle (`refine`/`evaluate`/`rename`/`reopen`/`park`/`discard`/`to-plan`/`to-goal`) and three-level markdown plan lifecycle (`new`/`create`/`specify`/`ready`/`unready`/`slice`/`emit`/`to-goal`/`drop`/`close`) with digest staleness checks** — implement — `crates/ro-store/src/store.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2b-slice-3.md`
- **Verify Slice 3 digest staleness, slice emission idempotency, idea open-remainder properties, and implicit-invariant proof matrix** — verify — `crates/ro-core/tests/ro_core_engine.rs`, `crates/ro-cli/tests/ro_cli_e2e.rs`, `crates/ro-core/tests/batch_2b_slice_3_properties.rs`
- **Implement Slice 4 targeted test registry/configure/all/prune/run, `test-paths`/`test-inputs`, `ro run` extending `acp.rs` ladder & `WorkspaceSnapshot` guard, `ro hooks install|run`, ergonomic model/envelope config, and `ETXTBSY` retry in `parity_32_1_3`** — implement — `crates/ro-exec/src/runner.rs`, `crates/ro-exec/src/workspace_guard.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-cli/src/acp.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `crates/ro-integration-tests/tests/parity_32_1_3.rs`, `docs/invariants/batch-2b-slice-4.md`
- **Verify Slice 4 targeted registry dispatch, read-only rung write confinement, hook skip/fail behavior, `ETXTBSY` backoff regressions, and implicit-invariant proof matrix** — verify — `crates/ro-exec/tests/con03_exec.rs`, `crates/ro-cli/tests/ro_cli_e2e.rs`, `crates/ro-integration-tests/tests/adversarial_runner.rs`, `crates/ro-integration-tests/tests/parity_32_1_3.rs`, `crates/ro-core/tests/batch_2b_slice_4_properties.rs`
- **Implement Slice 5 complete 7-skill template packaging (including scoped `ro-prototype`), standing rules guidance (`O-a58c4099`), `AGENTS.md`/`CLAUDE.md`/`agents list|eject`, legacy marker backup & replacement (`--replace-gdd-surfaces`), and fail-closed `surfaces check`** — implement — `crates/ro-surfaces/src/templates.rs`, `crates/ro-surfaces/src/manifest.rs`, `crates/ro-surfaces/src/manager.rs`, `crates/ro-surfaces/src/error.rs`, `crates/ro-surfaces/templates/**`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2b-slice-5.md`
- **Verify Slice 5 clean-room adopter CI self-containment (`O-8f089489`) using pre-populated offline Cargo cache, static source scan (zero hardcoded `ro-core` IDs or live `.gdd*` reads), legacy backup/marker properties, and implicit-invariant proof matrix** — verify — `crates/ro-surfaces/tests/surface_manager.rs`, `crates/ro-integration-tests/tests/parity_32_1_3.rs`
- **Implement Slice 6 lossless `migrate-from-gdd` mapping all remaining `.gdd/` state (registries, edges, test-paths, provenance, acknowledgements, conflicts/defects, full work/finding/evidence/idea/proposal fields, directory plans) plus explicit `accounted_deferred` ledger** — implement — `crates/ro-core/src/migrate.rs`, `crates/ro-store/src/store.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2b-slice-6.md`
- **Verify Slice 6 lossless migration property tests (`unmapped_items: []` across legacy fixtures) and execute full offline `ro-core` dogfood cutover dry-run (`migrate-from-gdd`, explicit `close-check --goal`, `audit --all`, clean-room scan)** — verify — `crates/ro-core/tests/ro_core_engine.rs`, `crates/ro-integration-tests/tests/parity_32_1_3.rs`, `crates/ro-core/tests/batch_2b_slice_6_properties.rs`
- **Document Batch 2B behavior anchors (`governs:` / `verifies:`) and capture/amend the 18 amended + new slice behaviors across Slices 1–6** — document — `.gdd/behaviors/**`, `docs/invariants/batch-2b-slice-*.md`
- **Update CI cutover workflow template preserving `gdd-process` branch check continuity and verify post-Slice-6 retirement checklist** — document — `.github/workflows/gdd.yml`, `docs/invariants/batch-2b-slice-6.md`
- **Final cross-crate verification of `parity_32_1_3`, `ro_cli_e2e`, `surface_manager`, and `.gdd/tests.json` targeted test registry after Slice 6** — verify — `crates/ro-cli/tests/**`, `crates/ro-integration-tests/tests/**`, `crates/ro-surfaces/tests/**`

### Outcome delta

**Deliver** — Confirmed standing outcomes `O-a58c4099` (`AREA-surfaces-mcp-ci`: standing bug-to-property and implicit-invariant rules in agent surfaces and adversarial briefs) and `O-8f089489` (`AREA-surfaces-mcp-ci`: clean-room adopter CI self-containment), plus the six proposed slice outcomes below once confirmed.

**Change** — _None yet._ No existing confirmed outcomes change wording.

**Propose**
- `O-bab8093f` (`AREA-delivery-engine`, Slice 1): ro enforces decision option validation and human/advisor gating, commit-HEAD and criterion/constraint evidence checks on close/close-check, non-swallowing status and audit-aware next, and full goal lifecycle transitions (pause, block, resume, cancel, amend).
- `O-c69e92fb` (`AREA-delivery-engine`, Slice 2): ro enforces write-time referential and terminal-goal guards, CON-01 behavior retirement and standalone defect reporting/resolution, justified work done/waive, Effort to fix estimates in findings and acceptance reports, and area/outcome/bugs maintenance views.
- `O-560e9004` (`AREA-delivery-engine`, Slice 3): ro supports durable open-remainder ideas (refine, evaluate, rename, reopen, to-plan, to-goal) and the three-level markdown plan lifecycle (create, specify, slice, content-digest approve, ready/unready, emit, to-goal, drop, remainder-checked close).
- `O-de55f027` (`AREA-authority-and-execution`, Slice 4): ro executes targeted per-goal test registries, multi-pattern test suites, test-paths/test-inputs, rotated workspace-guarded ro run ladders, git close-check hooks, ergonomic model/envelope configuration, and ETXTBSY-resilient parity_32_1_3 test spawns.
- `O-cc11664f` (`AREA-surfaces-mcp-ci`, Slice 5): ro surfaces sync and fail-closed surfaces check package all seven multi-agent skills, AGENTS.md/CLAUDE.md, agents list/eject, standing verification rules (O-a58c4099), and clean-room adopter CI self-containment (O-8f089489).
- `O-69e18148` (`AREA-durable-storage`, Slice 6): ro migrate-from-gdd losslessly imports all legacy GDD state (registries, edges, test-paths, provenance, acknowledgements, work/finding/evidence metadata, directory plans, and migrated goals) and passes a full offline dogfood cutover dry-run of ro-core.

### Behavior delta

**Keep** — `B-06ae8a8c`, `B-0d3e225c`, `B-21d2e70d`, `B-25f0e11d`, `B-33d7a639`, `B-362d9391`, `B-45b20b40`, `B-4c6f9b78`, `B-50a547a2`, `B-5347bd4e`, `B-557b9ed2`, `B-5a9151e0`, `B-637ecd5f`, `B-69609a91`, `B-6e2d990a`, `B-76792827`, `B-7ea9906e`, `B-821ddea9`, `B-8c960fe6`, `B-8f4e16b5`, `B-8f569804`, `B-96fac8f1`, `B-974d9aa0`, `B-a1d585a4`, `B-acf1cf27`, `B-af9be405`, `B-b36e6199`, `B-b89ea4ef`, `B-c022dbe9`, `B-c9e94d51`, `B-d348840a`, `B-dd4146d7`, `B-f561e319`, `B-f8c74d39`, `B-f9757c72`.

**Replace** — _None._

**Amend**
- **Slice 1** amends `B-29645faa` (close-gate criterion/constraint evidence & commit-HEAD enforcement), `B-65bcbba4` (`ro close-check` git branch / `Ro-Goal` trailer discovery while keeping read-only invariance), `B-21f4df25` (decision proposal/assessment/goal lifecycle methods on `RoEngine`), and `B-0bf8e637` (closed CLI flags for `decide propose`/`reassess`, `proposal assess`, `goal amend`/`pause`/`block`/`resume`/`cancel`, non-swallowing `status`, and audit-aware `next`).
- **Slice 2** amends `B-7e012129` (justified `work done`, terminal-goal guards, cumulative `changed_paths`), `B-945b55cd` (referential write guards on outcome/goal/evidence/finding/behavior), `B-1c3cce70` (`FindingRecord` `effort_to_fix` optional field alongside `consequence`), `B-e329adf1` (`BeforeYouAcceptReport` deterministic `Effort to fix` rendering preserving legacy unestimated digests), `B-a0f76f7c` (`ro-adversarial/1` parser validating `effort_to_fix` -> `invalid_finding_effort`), `B-bc9951a2` (`assemble_adversarial_brief` prompt/JSON example updated for `effort_to_fix`), `B-4dbe8dfe` (MCP read-only surface awareness of `effort_to_fix`), `B-21f4df25` (`RoEngine` area/outcome/bug/behavior-retire/work-waive APIs), and `B-0bf8e637` (closed CLI flags for `area rename|merge`, `outcome amend|reject|retire`, `behavior retire`, `bug`, `bugs --stranded`, `--history`).
- **Slice 3** amends `B-7e012129` (idea & slice unique IDs and transition state guards), `B-21f4df25` (`RoEngine` idea & three-level plan/slice/digest APIs), and `B-0bf8e637` (closed CLI flags for `idea refine|evaluate|rename|reopen|park|discard|to-plan|to-goal|promote` and `plan new|create|specify|ready|unready|slice|emit|to-goal|drop|close`).
- **Slice 4** amends `B-e4708bec` (`parity_32_1_3` bounded `ETXTBSY` retry handling fixing `FIND-0004`), `B-c85c32f6` (`ro run` ACP rotated ladder dispatch extending `acp.rs`), `B-19179964` (rotated model ladder & `WorkspaceSnapshot` write-confinement reuse under `ro run` + test registry execution), and `B-0bf8e637` (closed CLI flags for `ro test registry|configure|all|prune|run`, `test-paths`, `test-inputs`, `ro run`, `ro hooks`, `ro models`).
- **Slice 5** amends `B-f84248fd` (`SurfaceManager`/`SurfaceManifest` 7-skill templates, `--replace-gdd-surfaces` marker matching & `.ro/surface-backups/`, fail-closed `surfaces check`), `B-c4f986cd` (managed instruction templates embedding `O-a58c4099` standing rules & scoped `ro-prototype`), `B-bc9951a2` (`assemble_adversarial_brief` standing rules `O-a58c4099` verification checklist consistency), and `B-0bf8e637` (closed CLI flags for `ro surfaces sync|build|check` and `ro agents list|eject`).
- **Slice 6** amends `B-51caa3af` (lossless `migrate_from_gdd` covering registries, edges, test-paths, provenance, acknowledgements, conflicts/defects, ideas, plans, proposals, and `accounted_deferred` reporting) and `B-74ab0d91` (`ro migrate-from-gdd` full offline `ro-core` dogfood cutover parity).

**Establish** — Narrow behaviors captured per slice (one or more per slice outcome `O-bab8093f`, `O-c69e92fb`, `O-560e9004`, `O-de55f027`, `O-cc11664f`, `O-69e18148`), verified by `verifies:` property and integration tests.

### Technical requirements

- **Authority, Confinement & Pinning (`CON-01`..`CON-06`) & Rule 17:** All new mutating human gates require live `CON-01` proof; all subprocesses (including `ro test run`, `ro run`, `ro hooks`, and `parity_32_1_3` retries) use argv-only `Command::new` with `env_clear()` allowlists (`CON-03`); all unrecognized flags, options, statuses, and non-matching inputs fail closed with structured `CoreErrorCode`/`ApprovalErrorCode` values and explicit default-branch tests (Rule 17).
- **Proposed Defaults Pending Human Confirmation (`IDEA-2026-12-effort-to-fix-finding-reviews`):** `Q-0001` (closed enum `trivial|small|medium|large` plus optional trimmed `scope_note`, degrading cleanly on legacy unestimated records) and `Q-0002` (require `effort_to_fix` on every finding, blocking and advisory, in new `ro-adversarial/1` reports) are incorporated as **proposed defaults awaiting Rodney Willis's explicit confirmation** via `idea refine --answer` at plan approval.
- **Standing Process Rules 1 & 2 (`IDEA-2026-12-property-tests-and-invariant-proofs`):** Every bug discovered and fixed becomes a deterministic offline property test in Rust (`rand` already in `Cargo.lock`, zero new dependencies), and every slice ships `docs/invariants/batch-2b-slice-{1..6}.md` proving all implicit invariants or presenting and eliminating counterexamples.
- **Offline Cache & Clean-Room Adopter CI (`O-8f089489`):** Clean-room adopter builds targeting pinned `suite-contracts` run `--offline` against pre-populated Cargo cache / root `Cargo.lock` with zero network access and zero hardcoded `ro-core` IDs or live `.gdd*` reads in production code.
- **Post-Slice-6 Cutover & Branch-Check Continuity:** GDD supervision stays active throughout Slices 1–6; only after Slice 6 passes offline dogfood verification does cutover retire `.gdd-controller/`, `.gdd/`, `.gdd-app/`, root `gdd`/`gdd.cmd`, legacy `gdd-ui-prototyper` wrappers, and replace `.github/workflows/gdd.yml` while keeping the required `gdd-process` CI check name active (or updating branch ruleset atomically).
