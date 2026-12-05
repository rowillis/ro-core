# Remaining work: Batch 2B Slice 4: Test Registry, Rotated Run, Hooks & ETXTBSY (GOAL-2026-12-batch-2b-slice-4-test-registry-rotated)

Observed at: 2026-12-05T19:43:10Z
Repository and producing checkout: `/Users/rodneywillis/development/ro-core-b2b-s4` (branch `goal/goal-2026-12-batch-2b-slice-4-test-registry-rotated`)
Source commit: `b440edf3f9bf0c8a66a88200bb6608bb926768b3`
Idea: `IDEA-2026-12-ro-pre-cutover-parity-and-readiness` (revision `1`, status `open`)
Source plans: `.gdd/plans/2026-12-ro-pre-cutover-parity-and-readiness.md` (status `Specifying`, approval `current` by Rodney Willis at `2026-12-05T02:54:11.138Z`, plan digest `sha256:c2f9cc7ae077ab25de3bfb6c24c0bdbe03307aec1b18e300197277e35dda27bf`)

## Source availability
| Source / revision | Availability | Scope affected and limitation |
| --- | --- | --- |
| Selected goal record (`.gdd/goals/GOAL-2026-12-batch-2b-slice-4-test-registry-rotated/goal.json`, `graph.json`, `b440edf`) | Readable | Full Slice 4 criteria (`SC-0001`–`SC-0004`), constraints (`CON-0001`–`CON-0012`), work items (`WORK-0001`, `WORK-0002` verified), resolved findings (`FIND-0001`–`FIND-0006`), minor non-blocking certifier findings (`FIND-0007`, `FIND-0008`), and evidence (`EVD-0001`–`EVD-0033`). |
| Plan & slice ledger (`.gdd/plans/2026-12-ro-pre-cutover-parity-and-readiness.md` via `parsePlan` / `readSliceLedger`) | Readable | All 6 slices mapped to emitted goals with `problems: []`. |
| Idea history (`IDEA-2026-12-ro-pre-cutover-parity-and-readiness`) | Readable | Revision `1`, `open`; links the Batch 2B plan and all 6 emitted goals. |
| Plan portfolio (`./gdd plans --history --json`) | Readable | No unlinked sibling plans under `IDEA-2026-12-ro-pre-cutover-parity-and-readiness`. |
| Batch release manifest (`.gdd/releases/REL-2026-12-ro-pre-cutover-batch-2b.json`) | Readable | Sequential Slices 1–6 targeting `release/rel-2026-12-ro-pre-cutover-batch-2b` (`SMG-0004` `integration_only`). |

## Current originating plan
**Ro Parity Hardening Batch 2B: Pre-Cutover Verdict 4 Blockers, Daily-Driver GDD Workflows & Cutover Readiness** (`.gdd/plans/2026-12-ro-pre-cutover-parity-and-readiness.md`, disposition: `Specifying`, approval: `current`).
1. **Slice 1 (`satisfied`, landed on `release/rel-2026-12-ro-pre-cutover-batch-2b`):** Decisions, close-check, status/audit/next, and goal lifecycle (`O-bab8093f`).
2. **Slice 2 (`satisfied`, landed on `release/rel-2026-12-ro-pre-cutover-batch-2b`):** Write-time referential/closed-goal guards, `effort_to_fix`, dual-route retire/waive, standalone bugs, cumulative `work done`, area rename/merge, outcome transitions, `--history` filters, and `ro bugs --stranded` (`O-c69e92fb`).
3. **Slice 3 (`satisfied`, landed on `release/rel-2026-12-ro-pre-cutover-batch-2b`):** Durable open-remainder ideas & three-level paired markdown/JSON plan lifecycle (`O-560e9004`).
4. **Slice 4 (this goal, `satisfied`):** Dual-form `.ro/tests.json`, targeted suites, `test all|prune|run`, `test-paths`, `test-inputs`, rotated workspace-guarded `ro run`, merge-gate `ro hooks install|run`, `ro models set` & `ro config set`, and bounded `ETXTBSY` retry (`O-de55f027`).
5. **Slice 5 (`active`, unstarted in execution):** Complete 7-skill agent surfaces (`surfaces sync` / `surfaces check`), standing verification rules in briefs (`O-a58c4099`), and clean-room adopter CI self-containment (`O-8f089489`, `O-cc11664f`).
6. **Slice 6 (`active`, unstarted in execution):** Lossless `ro migrate-from-gdd` import and offline dogfood cutover dry-run of `ro-core` (`O-69e18148`).

- Un-emitted: None (`readSliceLedger` reports 0 un-emitted slices).
- Deferred: None.
- Dropped: None.
- Ledger limitations: None (`problems: []`).

## Sibling plans
None linked under `IDEA-2026-12-ro-pre-cutover-parity-and-readiness`.

## Emitted and sibling goals
| Goal / originating slice | Live status | Delivered or remaining scope | Source |
| --- | --- | --- | --- |
| Batch 2B Slice 1: Decisions, Close-Check, Status/Next & Goal Lifecycle (`GOAL-2026-12-batch-2b-slice-1-decisions-close-check`, Slice 1) | `satisfied` | Delivered `O-bab8093f`; landed on `release/rel-2026-12-ro-pre-cutover-batch-2b` (`03253d6`), awaiting human acceptance. | `.gdd/goals/GOAL-2026-12-batch-2b-slice-1-decisions-close-check/goal.json` |
| Batch 2B Slice 2: Write Guards, Effort Estimates, Behavior Retire & Views (`GOAL-2026-12-batch-2b-slice-2-write-guards-effort`, Slice 2) | `satisfied` | Delivered `O-c69e92fb`; landed on `release/rel-2026-12-ro-pre-cutover-batch-2b` (`c1a4374`), awaiting human acceptance. | `.gdd/goals/GOAL-2026-12-batch-2b-slice-2-write-guards-effort/goal.json` |
| Batch 2B Slice 3: Durable Idea & Three-Level Plan Lifecycle (`GOAL-2026-12-batch-2b-slice-3-durable-idea-three`, Slice 3) | `satisfied` | Delivered `O-560e9004`; landed on `release/rel-2026-12-ro-pre-cutover-batch-2b` (`d3b1734`), awaiting human acceptance. | `.gdd/goals/GOAL-2026-12-batch-2b-slice-3-durable-idea-three/goal.json` |
| Batch 2B Slice 4: Test Registry, Rotated Run, Hooks & ETXTBSY (`GOAL-2026-12-batch-2b-slice-4-test-registry-rotated`, Slice 4) | `satisfied` | Delivered `O-de55f027` (`B-a5ec6a00`, `B-c759af3d` established; `B-0bf8e637`, `B-19179964`, `B-c85c32f6`, `B-e4708bec` amended); awaiting merge to `release/rel-2026-12-ro-pre-cutover-batch-2b` and human acceptance. Note: 2 minor non-blocking findings (`FIND-0007`, `FIND-0008`) noted in certification (`acp.rs:1750` `acp-v1` spawn without `retry_on_etxtbsy` [Trivial ~10m], `commands.rs:3580-3609` `--from`/`--payload` ignoring `--pattern`/`--fallback-coarse`/`--api-key-env` [Trivial ~10m]). | `.gdd/goals/GOAL-2026-12-batch-2b-slice-4-test-registry-rotated/goal.json` |
| Batch 2B Slice 5: Agent Surfaces, Standing Rules & Clean-Room CI (`GOAL-2026-12-batch-2b-slice-5-agent-surfaces-standing`, Slice 5) | `active` | Remaining in `REL-2026-12-ro-pre-cutover-batch-2b` (`after` Slice 4); delivers `O-8f089489`, `O-a58c4099`, `O-cc11664f`. | `.gdd/goals/GOAL-2026-12-batch-2b-slice-5-agent-surfaces-standing/goal.json` |
| Batch 2B Slice 6: Lossless Migration & Offline Dogfood Cutover (`GOAL-2026-12-batch-2b-slice-6-lossless-migration`, Slice 6) | `active` | Remaining in `REL-2026-12-ro-pre-cutover-batch-2b` (`after` Slice 5); delivers `O-69e18148`. | `.gdd/goals/GOAL-2026-12-batch-2b-slice-6-lossless-migration/goal.json` |

Cancelled owners: None.

## Unspecified idea remainder
No un-emitted or unspecified plan slices remain inside `.gdd/plans/2026-12-ro-pre-cutover-parity-and-readiness.md`, while Slices 5–6 remain active in `REL-2026-12-ro-pre-cutover-batch-2b`. Because `IDEA-2026-12-ro-pre-cutover-parity-and-readiness` remains `open` without a closing human disposition, any post-batch follow-up (including `FIND-0007`/`FIND-0008` or final `ro-core` cutover) is unspecified until the batch completes and a person reviews the release.

## Possible next action
Land `GOAL-2026-12-batch-2b-slice-4-test-registry-rotated` into `release/rel-2026-12-ro-pre-cutover-batch-2b` under `SMG-0004`, verify with `./gdd goal land`, then check out and execute Slice 5 (`GOAL-2026-12-batch-2b-slice-5-agent-surfaces-standing`). This report dispatches no action.
