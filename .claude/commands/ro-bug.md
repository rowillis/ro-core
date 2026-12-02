---
description: "Report an application or GDD process bug, or triage open bugs into a batch."
argument-hint: "<what is broken, or 'bash' to triage open bugs>"
---

<!-- Process designer: Rodney Willis -->
<!-- governs: B-683645eb -->
# Report a bug or run a bug bash

## Part A — File a single bug report

A bug is a claim that a recorded behavior is false. It is never filed against whichever goal happens to be active, and a goal fix never mutates the goal that originally established it. Pick the matching case:

1. **A recorded behavior covers this area and is falsified** (`./gdd behaviors --applies-to <path>`):
   ```bash
   ./gdd behavior report-defect --behavior <B-id> --report "<what is wrong>" --actor "<who>"
   ```
2. **Nothing recorded covers this area, yet the application behaves this way today**: capture the true, undesired present-tense statement first with `--defect`:
   ```bash
   ./gdd behavior capture --statement "<what it actually does, present tense>" --applies-to <path> --defect "<what is wrong>" --actor "<who>"
   ```
   (Use `./gdd behavior backfill` separately when bulk-recording an uncaptured area.)
3. **The application never claimed this capability**: it is new functionality, not a bug. Capture it via `/ro-idea`:
   ```bash
   ./gdd idea capture --title "<short title>" --need "<what is wanted>" --signal "<observation>|<reference>|strong" --actor "<who>"
   ```
4. **A non-blocking finding already open on a goal falsifies a behavior**:
   ```bash
   ./gdd finding carry --node FIND-NNNN --to-behavior <B-id> --actor "<who>"
   ```
   (Blocking findings cannot be carried; resolve or waive them on the goal.)

Ask when unclear which case applies. A fix goal resolves the defect using `./gdd behavior amend --statement "…" --resolves-defect` before closing. Use `./gdd bugs` to list all open defects and findings.

### Reporting a bug in the GDD process itself

To report a bug in the GDD process itself — the controller, its commands, policies, skills or generated instructions, not the application this repository builds — prefer running `./gdd bug report --title "…" --description "…" --repro "…" --dry-run` to inspect the locally secret-scrubbed payload, then re-run without `--dry-run` to submit it directly with zero key setup (anonymous rate-limited intake). Run `./gdd help bug report` to discover all parameters (`--severity`, `--evidence`, `--evidence-file`, `--include-status`, `--stdin-json`, `--reporter`, `--idempotency-key`) and optional `GDD_BUG_API_KEY` or `~/.config/gdd/config.json` setup for customer-attributed tracking. If you cannot run `./gdd bug report` (or if public rate limits are exhausted), you may email `gdd-bugs@agentmail.to` with the same details (what you ran, what GDD did, what it should have done and why, and the GDD version `./gdd version` prints). Send only what the report needs: never secrets or credentials, and no repository content beyond the smallest excerpt that shows the problem. A bug in the application is not a process bug; file it against the behavior it falsifies with `gdd behavior report-defect`.

## Part B — Run a bug bash

Work through a backlog of open defects cleanly in four steps:

1. **Gather**: Run `./gdd bugs`. Gather only entries with `claimed: false` (`claimed: true` or `claimed: null` means already owned or unreadable, so do not duplicate). Confirm the target defect set with the user before drafting.
2. **Diagnose**: Create a defect-rooted plan (`Diagnosis` / `Fix` / `Verification` sections under `/ro-plan`):
   ```bash
   ./gdd plan new --name "<batch name>" --defect <B-id> [--defect <B-id> ...] --actor "<who>"
   ```
3. **Slice & specify**: Draft `Fix` and `Verification` (including `### Input forms`, `### Outcome delta`, `### Behavior delta`, and `--preserves`/`--retires` via `./gdd plan specify`). Group defects into one goal **only** when its outcome can be stated without enumerating defects; otherwise emit one goal per shared root cause or surface:
   ```bash
   ./gdd plan emit --plan <plan> --title "<slice title>" --outcome "<observable outcome>" --success "<criterion>" --resolves <B-id> --actor "<who>"
   ```
   Run `./gdd plan close --plan <plan>` when slices are claimed.
4. **Group & hand off to `/ro-run`**:
   ```bash
   ./gdd release create --name "<batch name>" --kind batch --goal <goal-id> [--goal <goal-id> ...] --actor "<who>"
   ```
   Resolved defects are grouped in a batch — a release of kind `batch`, which ships nothing — not a release, which ships. A batch is a grouping that ships nothing (`release ready` and `release deploy` refuse `batch_ships_nothing`). Hand the batch off to `/ro-run` once `release create --kind batch` has run to drive worktrees, verification, and landing (to ship fixes later, move the finished batch's members into a planned release via `./gdd release add-goal --release <release> --from-batch <batch>`).

## Required input

- what is broken, observed behavior, or 'bash' to gather open defects

These are command requirements, not a questionnaire for the user. Invoking the skill assigns its work to you.
Use the request, conversation, existing records, and evidence you can inspect to resolve the target and produce
the required outputs yourself: wording, titles, criteria, classifications, assessments, summaries, recommendations,
and technical justifications. Investigate before asking; do not ask the user to perform that work or restate available information.
Ask only for an unresolved intent choice, an ambiguous target, a necessary fact you cannot obtain, or human authorization
the action actually requires. Apply requirements only to the operation being performed; approval for a later step does not block preparation or read-only checks.
Do not invent facts, observations, decisions, or approval. For an evaluation or draft, report missing evidence as uncertainty
and open questions while completing the supported work. If a required factual record cannot be supported, complete independent work
and explain the specific missing observation. Never write placeholders or run a command merely to discover which inputs it requires.

## Arguments

The user typed this after the command, and it may be empty: $ARGUMENTS

Treat it as the request, and interrogate the user for whatever it leaves out, as above.
