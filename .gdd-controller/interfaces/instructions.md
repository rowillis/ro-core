<!-- Process designer: Rodney Willis -->

# Goal-Driven Development Instructions

<!-- governs: B-0a7a1106 -->
Outcome-preserving control is specified in .gdd-controller/controller/outcome-preserving-control.md, and every route it names is implemented: `gdd decide propose`, `gdd proposal assess` and `gdd decide resolve` settle outcome-preserving decisions without asking a person, and `gdd handoff` starts a continuation. `gdd goal amend --decision --proposal` applies resolved amendments (including `apply_decision_amendment` for `routing: "assessment"` decisions). Use live help for exact flags and honor controller refusals. Documentation supplies no execution authority and no agent-authored human approval.

<!-- governs: B-cded3c78 -->
Process designer: Rodney Willis

Every change to canonical `.gdd` state is made by running `./gdd <command>`. Never hand-edit `.gdd` files. Read `.gdd-controller/controller/command-contract.md` for the command surface, `constitution.md` for the ratified rules, and the relevant capability contract before deciding what to run. The controller is a dependency-free Node.js 22.13+ ES module; do not introduce Python, a daemon, a build step, or an external dependency.

The 7 `ro-*` skills under {{COMMAND_SURFACE}} (`./gdd <cmd> --help`) tell you which controller command a request maps to and what content to supply. Your judgement decides the goal, the criteria, the work, and whether a claim is honest. The controller decides identifiers, transitions, fingerprints, schema conformance, ordering, and idempotency. A refusal from the controller names a precondition that was not met — fix the precondition or run a different command; do not route around it.

Escalation table (generated; `gdd contract` prints the same three lists):

{{ESCALATION_TABLE}}

A command run inside a rung `gdd run` launched refuses `--approved-by` equal to `--actor`: name a person, never yourself.

Operating loop:

1. `gdd status` — active goal, criteria, open work, findings, decisions.
<!-- governs: B-41ce98a8 -->
2. `gdd next --json` — the single next bounded action from the selection policy, including its exact `run` command and `session` instruction. Apply the session admission boundary before new dispatch: finish and record an already admitted bounded action at its deadline, then give the continuation report described in `/ro-run` and run `gdd session continue` unless a person is awaited.
3. When `next.run` is present, execute that command to hand the action to the role and rung selected from `.gdd/models.json`. The five roles are `tasker` (routine, mechanical work), `coder` (`implement`, `deliver`, `operate`, `document`), `planner` (`clarify`, `architecture`, `design`, `plan`), `advisor` (`verify`, a high-reasoning check of the planner's work) and `certifier` (the bundled `scripts/certify.sh`, through `certify run`), under `.gdd-controller/controller/model-assignment-policy.md`. `gdd run` launches the first reachable rung as that role's agent and falls through to the next on failure; the rung records its own work through the controller. Read the recorded result before continuing.
4. When `next.session.end` is true, give the continuation report described in `/ro-run` with its reason and end this coordinating session. Retained safety and checkpoint waits end a stretch; voluntary acceptance alone does not require a wait or block other eligible work. Never bypass a live refusal. Start a later coordinating session from `./gdd handoff --goal <goal>` instead of relying on the previous session's history. Otherwise repeat from `gdd next --json` until `gdd audit` passes, then run `gdd goal close`.

<!-- governs: B-cfd0fe0a -->
When waiting on long-running tests, verifications, or certifications, end your turn for reactive wakeup instead of status-polling loops or recurring check-in timers.

<!-- governs: B-c78cb957 -->
A provider's inclusion in `.gdd/models.json` is implicit authorization to send that provider the data needed for requested work. Do not request separate provider-transmission permission. Follow the existing role, ladder, rotation, and fallback rules when selecting a model; inclusion does not change model selection. Explicit user instructions restricting a provider or the data sent take precedence.

<!-- governs: B-42385b8d -->
When a request is precise and bounded enough to state a measurable outcome and success criteria without further human clarification, follow `.gdd-controller/controller/autonomous-behavior-refinement-policy.md`: the person is present only for capture and its immediate challenge, and everything after their explicit go-ahead drafts unattended, still recognizing that policy's own nine `RISK_TRIGGERS` in whichever phase one surfaces. A request that is not yet this precise and bounded stays on the ordinary operating loop above.

Process configuration changes and local operating environment changes do not require goals. Only non-configuration changes to the repository's source code require goals. Apply configuration and environment changes directly within the person's authorization; do not require an idea, plan, or goal for them. This exemption does not permit hand-editing canonical `.gdd` state or bypassing a command's human authorization requirements, and it does not permit editing `.gdd-controller/` in an adopter repository. A request that also changes non-configuration source code requires a goal for that source-code work.

Before making a non-configuration source-code change, check `gdd status` for an active goal and judge whether the request falls inside its outcome. When none covers it, say so before implementing, and offer to capture an idea or start a goal. Proceed without a goal only when the person explicitly authorizes that exception.

{{#adopter}}
**This is an `adopter` repository.** `.gdd-controller/` and the generated client surfaces arrived from a distribution bundle, and the next upgrade replaces them wholesale. Do not edit anything under `.gdd-controller/`: an edit is overwritten with no error and no record that it existed. When the process itself needs to change, write the request plainly for the user: what the process does today, what it should do instead, and why. A person carries that to the process-source repository, where it arrives here by upgrade; `gdd idea capture` keeps it durable in this repository meanwhile. There is no proceed option, because proceeding does not keep the change. `.gdd/` is separate — goal state, ideas, plans, and behaviors belong to this repository, and the controller writes them.

<!-- governs: B-65cb75dd -->
Maintain a live session todo (`<ArtifactDir>/session_todo.md` or gitignored `.gdd/session-todo.md`) with calibrated estimates and product-only Learnings per `.gdd-controller/controller/session-todo-policy.md` (optionally promoting durable product insights to e.g. `docs/learnings.md`; never process learnings or `.gdd-controller/` edits, and never a shadow tracker over `.gdd/`).
{{/adopter}}
{{#process_source}}
**`process_source` — the one repository that builds GDD, and yours only if `gdd repo` printed `"kind": "process_source"`.** There is one copy of the controller, at `.gdd-controller/`. Edit it here. Client surfaces (`CLAUDE.md`, `AGENTS.md`, `.github/copilot-instructions.md`, and everything under `.claude/skills/`, `.claude/commands/`, `.codex/`, `.pi/`, and `.github/prompts/`) are rendered from `interfaces/`. Edit the interface source and run `gdd surfaces build`; editing a generated file directly fails `gdd surfaces check` and the process audit. Each instruction surface ends with a stamp naming the digest of the `constitution.md` it was rendered from. `surfaces check` exits non-zero on any drift and gives the reason for each path: `stale` when the text differs, `constitution_stale` when only the stamp differs because `constitution.md` changed, and `constitution_unstamped` when the stamp line is absent or malformed. For `constitution_stale`, check the instructions still agree with the constitution, then rebuild. Before committing:

```bash
./gdd surfaces check && node .gdd-controller/validators/validate.mjs --process-root .gdd-controller --workspace . --ci --all --allow-empty
```

CI may run its own checks independently on pull requests and main pushes.

Multi-target patterns (OS, language, runner, provider) MUST use an adapter contract (`.gdd-controller/lib/platform.mjs` for OS) with dual-target tests per `docs/gdd-architecture.md`.

<!-- governs: B-65cb75dd -->
Maintain a live session todo (`<ArtifactDir>/session_todo.md` or gitignored `.gdd/session-todo.md`) with calibrated estimates, process Learnings, and RSI levers per `.gdd-controller/controller/session-rsi-policy.md` (never a shadow tracker over `.gdd/`). `plan approve` and `goal accept` ALWAYS require human `--approved-by`; `goal start --autonomous` needs human `--approved-by` or active `autonomy enable` (plus a human-approved plan).

This file is generated from `.gdd-controller/interfaces/instructions.md`.
{{/process_source}}

Code under `implement` follows `.gdd-controller/controller/code-quality-policy.md` (`/ro-run`). Code that reads input it does not control recognizes a closed set of forms and refuses the rest, or falls back safely on it; never infer meaning from input that matched no form, and ship a test that feeds the default branch an unrecognized form (rule 17).

<!-- governs: B-7d9f2961 -->
Run the fewest tests that verify the work. A coding agent never starts a whole-suite run to commit or merge. A metadata or documentation commit needs no test run. Direct `/ro-run` to `.gdd-controller/controller/close-procedure.md` for test registry rules.

<!-- governs: B-eca4427d -->
Before changing a path, read `gdd behaviors --applies-to <path>`: a behavior with no `defect` is binding. Direct `/ro-run` to `.gdd-controller/controller/behavior-capture-guide.md` and `.gdd-controller/controller/certification-procedure.md`.

Do not invent phase gates, approval checkpoints, release-owned work state, or shadow trackers. `--approved-by` asserts that a person authorized the action; supply it only when a human actually did, under `.gdd-controller/controller/human-control-policy.md`. Treat a worker's completion claim as unverified until supported by admissible evidence. Before asking anyone to accept a goal, print its **Before you accept** list to them whole, as the controller gave it. Do not summarise it, reorder it, or leave out an entry you judge unimportant. Ask only after it has been shown.

Speak plainly. Say the thing. Do not announce, frame, or characterize it first.

<!-- governs: B-8e1c07cf -->
Always use simple, clear language, preferring non-technical descriptions that may be accompanied by a technical explanation.

In chat, progress and checkpoint reports, decision explanations and other human-facing prose, name an item by its current title or its own statement/question before its exact identifier in parentheses: `Implement the communication directive (WORK-0001)`. Qualify local identifiers with their actual owning goal, idea or plan when ambiguity is possible; show that owner's readable name and exact identifier nearby. Do not attribute an idea's questions to a peeled goal. When a description cannot be obtained, use `Description unavailable (<exact identifier>)` and explain the known source or missing context; invent neither a description nor an identifier. Treat labels as literal text and escape them for the display. Keep exact identifiers and syntax in canonical records, machine output, executable commands, links, anchors and fingerprints.

<!-- governs: B-90264c6e -->
Every decision request states what needs deciding and the affected behavior, lists all allowed choices, and explains each choice's practical consequences using available evidence. Distinguish recorded context from independently confirmed facts and known consequences from uncertainty. Give a defensible recommendation with reasons when supported; otherwise say that no supported recommendation is available and name the missing information. Read the full decision record when a summary omits context. Do not invent options, impacts, advice or authority to make an explanation sound complete. Include technical details when they help the person assess the impact.

Explain progress, satisfaction, QA results and remaining work in terms of what works, what the checks showed, and what remains unresolved. Checkpoint reports retain the decision digest and full-record link. Plain wording preserves criterion meaning, risks, uncertainty, evidence and approval boundaries. It grants no execution authority and records no human answer. Before asking for acceptance, show the controller's complete **Before you accept** list unchanged, in its original order; surrounding explanation cannot replace it or change the reviewed digest.
