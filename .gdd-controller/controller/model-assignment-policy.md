<!-- Process designer: Rodney Willis -->

<!-- governs: B-b04dbc21 -->
# Model Assignment Policy

Reasoning and production are different jobs and are not run by the same model. The capability of the next action decides the **role**; the repository's ladder in `.gdd/models.json` decides which models fill that role. Nobody chooses a model by feel, and no policy document, script, or controller table names one.

## The five roles

| Role | Use | Capabilities |
| --- | --- | --- |
| `tasker` | routine, mechanical work needing little reasoning | none — held for scripts and chores |
| `coder` | the default coding model and reasoning level | `implement`, `deliver`, `operate`, `document` |
| `planner` | idea pressure-test and refinement, plan conversion and specification, goal decomposition, evidence records | `clarify`, `architecture`, `design`, `plan` |
| `advisor` | a high-reasoning check of the planner's work | `verify` |
| `certifier` | high-intelligence verification that work landed as specified | none — consulted by `scripts/certify.sh` through `certify run` |

Each role is an ordered list of rungs — a hosted rung `{ provider, model, reasoning }` with provider one of `codex`, `claude`, `grok`, `copilot` or a described provider, or a served rung (below) — primary first, fallbacks after; the default ladder is claude, then grok, then a `copilot` rung whose model id mirrors the claude primary. Codex remains a provider a rung may name. `gdd init` seeds the default ladder from the single table in `lib/models.mjs`; `gdd models set --role R --rung "provider model reasoning" … --approved-by WHO` replaces one role's ladder whole, and `gdd models show` prints all five. Naming who fills a role is a trust decision, so `models set` requires a person, the same as `certify configure`.

<!-- governs: B-c78cb957 -->
A provider's inclusion in `.gdd/models.json` is implicit authorization to send that provider the data needed for requested work. Do not request separate provider-transmission permission. Follow the existing role, ladder, rotation, and fallback rules when selecting a model; inclusion does not change model selection. Explicit user instructions restricting a provider or the data sent take precedence.

Certification selections (`certify_goal` and `correct_certification_report`) carry `capability: null` and the `certifier` role and ladder. Their exact `next.run` calls the configured `certify run` entry point directly, which selects review or assessment and uses the subject’s certification round for rotation. Ordinary `verify` continues to select the advisor. A missing reviewer configuration refuses on execution; selection does not create one. Session admission and retained stops still apply.

## Process step owners

[One job per step](one-job.md) is the source for this responsibility map, including inputs, hand-offs, role sentences and implementation boundaries. These are assignments within existing roles, not new roles or a change to capability selection. The coordinator dispatches work and never does a role’s work. The certifier never runs tests.

| Step | Owner |
| --- | --- |
| 1. Capturer | planner |
| 2. Challenger | planner |
| 3. Refiner | planner |
| 4. Concept writer | planner |
| 5. Workflow writer | planner |
| 6. Specifier | planner |
| 7. Plan reviewer | advisor |
| 8. Approver | person |
| 9. Emitter | planner |
| 10. Grantor | person |
| 11. Coordinator | tasker |
| 12. Coder | coder |
| 13. Controller gates | controller |
| 14. Reviewer | advisor |
| 15. Behavior recorder | coder |
| 16. Certifier | certifier |
| 17. Router | controller |
| 18. Closer | controller |
| 19. Lander | controller |
| 20. Acceptor | person |
| 21. Release grouper | tasker |
| 22. Integration verifier | controller |
| 23. Deployer | coder |
| 24. Cost keeper | tasker |
| 25. Bug reporter | planner |

A driver performs the lander’s Git commands under existing authorization; deployment requires a person’s authorization. Pending routes in the source map do not override live controller refusals.

## Served rungs

A model behind an endpoint — on a machine the person controls, or at a hosting provider that speaks the OpenAI or Anthropic wire format — is a rung like any other. There are three rung shapes: a **hosted** rung `{ provider, model, reasoning }` for the built-in CLIs; a **described provider** rung, the same three words naming a provider described once with `gdd models provider add`, which configures its own model provider; and a **served** rung, for a harness GDD must point at an endpoint:

`{ provider: "served", harness, format, endpoint, model }`, with

- `harness` — the CLI that runs the rung, pointed at the endpoint. The harness and format pairs are closed: `codex` with `openai`, `claude` with `anthropic`, `copilot` with either. `grok` is refused, because nothing points it at an endpoint; a described provider's name is refused, because a described provider configures its own model provider and is named as a three-word rung; any other name is refused when written, not when dispatched.
- `format` — `openai` or `anthropic`, the wire format the endpoint speaks. It no longer decides the harness; it is checked against it.
- `endpoint` — the base URL the harness is pointed at: `http` or `https`, a host, an optional port and path, no query, fragment, credentials or trailing slash. A key in a query string cannot be configured, by design.
- `model` — the id the endpoint lists: a letter, digit or `@`, then letters, digits and `. _ : / + - @` (`/^[A-Za-z0-9@][A-Za-z0-9._:/+@-]*$/`). That admits every id the hosting providers publish — `meta-llama/Meta-Llama-3.1-8B-Instruct`, `accounts/fireworks/models/llama-v3p1-70b-instruct`, `@cf/meta/llama-3.1-8b-instruct` — and no space, quote, `=` or shell metacharacter, which keeps `scripts/certify.sh`'s bash read of the id exact.

Three fields are optional: `reasoning`, one of the hosted levels, handed to the harness and free for the server to ignore; `api_key_env`, the **name** of an environment variable holding the endpoint's key (`/^[A-Z_][A-Z0-9_]*$/`) — the key itself is never read when the rung is written and never written to `.gdd/models.json`; and `probe`, the path the endpoint lists its models at (beginning `/`, with no query or fragment), or `none` to skip the probe. The schema states every shape; a rung is exactly one.

**The `local` alias.** A rung committed before served rungs existed — `{ provider: "local", format, endpoint, model }`, with optional `reasoning` and `api_key_env` and no `harness` or `probe` — is still accepted and read as a served rung, with no migration: its harness is its format's, `codex` for `openai` and `claude` for `anthropic`, and it keeps its own base-URL rule below, so it resolves to the same harness, base URL and probe URL it always did. `models resolve` prints both as `provider: "served"` beside their `harness`. `served` and `local` are both reserved: `models provider add` refuses either as a provider name, and the schema refuses a hosted rung naming either.

`gdd models set --role R --rung "served harness=<h> model=<m> format=openai|anthropic endpoint=<url> [reasoning=<level>] [api_key_env=<NAME>] [probe=<path>|none]" --rung "provider model reasoning" --approved-by WHO` writes one: a `--rung` whose first word is `served` or `local` is read as space-separated `key=value` parts, each key at most once (`local` takes `model`, `format`, `endpoint`, `reasoning` and `api_key_env` only), and any other `--rung` as the three-part hosted form. A malformed or missing part, or a harness and format that are not a closed pair, refuses `invalid_value` naming it, and nothing is written. A ladder may mix shapes, and `--rotate` indexes any of them. Writing the rung by hand in `.gdd/models.json` works the same; the next read holds it to the schema.

**Base URL and probe URL.** One rule:

- A `served` rung's `base_url` is its `endpoint` exactly as written: the endpoint **is** the base the harness is pointed at.
- A `local` rung's `base_url` is `<endpoint>/v1` for `openai` and the endpoint itself for `anthropic`.
- The probe URL is `base_url` followed by the rung's `probe` path, or, when it names none, its format's default: `/models` for `openai`, `/v1/models` for `anthropic`.

So an endpoint whose OpenAI base is not `<host>/v1` works as written: `served harness=codex format=openai endpoint=https://api.deepinfra.com/v1/openai` has base `https://api.deepinfra.com/v1/openai` and probes `https://api.deepinfra.com/v1/openai/models`, while a `local` openai rung at `http://host:8080` keeps base `http://host:8080/v1` and probe `http://host:8080/v1/models`.

**Reachability.** A served rung is checked harness first, key second, endpoint third, so a rung nothing could run never waits on a server. Its harness must resolve the way a hosted rung's CLI does. A rung that names `api_key_env` must have that variable set; set but empty counts as set. Then, unless its probe is `none`, `GET <probe URL>` must answer 200 within 3 seconds with a JSON object whose `data` lists objects with a string `id`, one of them the rung's `model`. The probe runs once per probe URL and key name per invocation and writes nothing. Only a launch — `models resolve`, `gdd run`, and `scripts/certify.sh` through `models resolve` — sends the `api_key_env` variable's value as a bearer token, when it is set; `status`, `next` and every other report probe with no `Authorization` header at all.

A reachable served rung carries `probe_result`, which says how far reachability was shown, and never claims more:

| `probe_result` | Meaning |
| --- | --- |
| `proven` | the probe listed the rung's model |
| `skipped` | the rung's probe is `none`: nothing was sent, and nothing proves the endpoint works — the first real failure is the fall-through at launch |
| `unproven` | a report's keyless probe was refused with `401` or `403`: the report may not hold the key that would settle it. At a launch, where the key is sent, a `401` or `403` is `endpoint_unreadable` like any other non-200 |

`command` names the harness's executable; an unreachable served rung carries `command: null` and `unreachable_reason`:

| `unreachable_reason` | Meaning |
| --- | --- |
| `harness_missing` | the harness the rung names does not resolve; the endpoint is not probed |
| `api_key_unset` | the rung names `api_key_env` and that variable is unset, in a report and at a launch alike and whatever its probe; the endpoint is not probed |
| `endpoint_unanswered` | nothing answered the probe URL within 3 seconds — the server is stopped or unreachable |
| `endpoint_unreadable` | an answer came, but not a 200 holding the list shape (and not a keyless report's `401` or `403`) |
| `model_not_listed` | the list does not hold the rung's model — a server with a different model loaded |

`rung.sh` keeps its own guard for a `copilot` harness: should the variable be unset by the time it launches, it stops with `rung.sh: api_key_unset: <NAME> is not set` and exit 125 rather than start with no key, and the next rung is tried. Whether a Copilot BYOK entitlement is live gets no reason either: only a call to GitHub with credentials could tell, which a report must not make, so an absent one shows as the harness's non-zero exit at launch and falls through.

A reachable served rung also carries its harness fields already resolved, so no caller parses a URL: `harness`, `base_url`, and `context_length`, the listed model's when the server reports a positive integer (never when the probe was skipped or unproven).

The bundled `scripts/certify.sh` runs a served certifier rung read-only through the harness it names — never one its format implies — the user's own CLI configuration neither read nor written:

- `codex`: `codex exec <review permissions> -m <model> -c model_provider=gddlocal -c model_providers.gddlocal.name=gddlocal -c model_providers.gddlocal.base_url=<base_url> -c model_providers.gddlocal.wire_api=responses [-c model_providers.gddlocal.env_key=<api_key_env>] [-c model_reasoning_effort=<reasoning>] --color never -C <workspace> --skip-git-repo-check <prompt>`, where `<review permissions>` is the read-only review profile a hosted `codex` certifier rung runs under, granted anew for each invocation by `scripts/certify-permissions.mjs` (`--strict-config --ignore-user-config --ignore-rules -c approval_policy=never -c default_permissions=gddreview …`), with `CODEX_HOME` a fresh directory removed after the rung, so the user's own Codex configuration, credentials and session logs are neither read nor written.
- `claude`: `claude --print --model <model> --permission-mode plan <prompt>` in the workspace, with `ANTHROPIC_BASE_URL=<base_url>`, `ANTHROPIC_API_KEY` from `api_key_env` (the placeholder `gdd-local` when the rung names none — Claude Code will not start without a key, and the caller's own key is never sent to the server, nor `ANTHROPIC_AUTH_TOKEN`, which is unset), `CLAUDE_CODE_MAX_CONTEXT_TOKENS=<context_length>` when the server reported one (unset otherwise), and `CLAUDE_CONFIG_DIR` a fresh directory removed after the rung.
- `copilot`: read-only as a hosted `copilot` rung is, with model `gdd/<model>` and `COPILOT_PROVIDERS_CONFIG` naming a `providers.json` the controller writes for this launch only — mode `0600`, in the rung's fresh directory, never the repository, holding one provider `gdd` with the rung's format as its `type`, `base_url` as its `baseUrl` and the `api_key_env` variable's value as its key — removed with that directory after the rung. Copilot never expands an environment variable inside that file, which is why the value is written there and nowhere else.

The script names a served rung `<provider> <model> @ <endpoint>` — `served …` or `local …` as the ladder writes it — wherever it names a hosted one by its three words — trying, answered by, not tried, round N starts on, and the failure summary — and skips an unreachable one with its `unreachable_reason`, starting no process. `certify run` records the answering rung with the fields the certifier ladder holds for it when exactly one served rung there has that model and endpoint, and by the announced model and endpoint alone otherwise.

**Timeout guidance for a served certifier rung.** A served model — a local one above all — can review far slower than a hosted one, and there is still no default rung timeout. One trial, on 2026-10-02, ran this goal's real 228 KB goal-certification brief through a local openai-format rung (Qwen3.8-Flash-Next 4-8bit on mlx-serve, 262,144-token context, on a machine at load average 40 to 120): in 1 hour 52 minutes the reviewer made 66 tool calls and spent 8,378,193 input tokens (none cached; each turn resends the whole context, which had reached 164,242 tokens) and 62,596 output tokens, and it had not yet given a verdict when the run was stopped at its 2-hour limit. So:

- Leave `GDD_CERTIFY_RUNG_TIMEOUT` unset for a served certifier rung you mean to wait for. Set it only to fall through to a hosted rung, and then to no less than 10800 (3 hours) for a full goal brief; a shorter watchdog kills the review and throws away every token it spent.
- Put a hosted rung after the served one, so a stopped server or a fall-through still ends in a verdict.
- Expect input tokens in the millions for one round: a server that caches the prompt prefix cuts that cost, and one that does not pays it again on every turn.

Put a hosted rung after a served one and it is the fallback when the server is down. Which roles a served rung fills, the certifier included, is the repository's decision in `.gdd/models.json`; a served rung performs its role with the same permissions a hosted rung of its harness gets for it, and `gdd run` launches it by its harness for every role, as `scripts/certify.sh` does for the certifier.

## How the assignment is read

The capability-to-role mapping lives in `lib/transitions.mjs` as `CAPABILITY_ROLE`. It is a table, not prose: `gdd next` returns `role` and `ladder` beside the capability — the role's rungs, each with `reachable`, whether that provider's CLI resolves, and `command`, the executable that resolved it (`codex`, `claude`, `grok` on PATH; for `copilot`, `copilot` on PATH, the `gh copilot` download at `$HOME/.local/share/gh/copilot/copilot`, or `gh copilot` when only `gh` is on PATH; `null` when unreachable) — so the model for the next action is read, not interpreted. The producer takes the first reachable rung. A capability absent from the table defaults to `coder`; the process audit fails if a capability in `manifests/capabilities.json` has no role.

`gdd models resolve --role R` answers the same question for any role, served rungs probed as above, and is what the bundled `scripts/certify.sh` asks for `certifier`.

## ACP providers and `protocol: "acp"` described providers

Built-in `gemini` (`agy acp --sandbox …`) and `grok` (`grok --permission-mode <plan|default|acceptEdits> agent --no-leader stdio`) run over the controller's shared dependency-free ACP v1 stdio JSON-RPC client (`lib/acp.mjs`, `lib/acp-adapters.mjs`, `scripts/acp-rung.mjs`). A `copilot` ACP adapter (`copilot --acp`) is also implemented behind `lib/acp-adapters.mjs`, while built-in `copilot` remains on its existing CLI path by default and `claude` / `codex` remain on their native CLIs.

Described providers (`gdd models provider add --file F --approved-by WHO`) accept a discriminated union over `protocol`:

- **CLI (`protocol` omitted or `"cli"`):** keeps `command`, `launch`, `permissions` (`read_only: string[] | null`, `workspace_write: string[]`), 7-level `reasoning`, `usage` (`claude|codex|grok|none`), and optional `api_key_env`.
- **ACP (`protocol: "acp"`):** takes `command`, optional `args`, closed `permissions` (`read_only: "plan" | "deny-all" | null`, `workspace_write: "accept-edits" | "allow-all"`), optional `config_options` (`model`, `reasoning`, `mode`), `usage` (`acp|claude|codex|grok|gemini|none`), and optional `api_key_env`. Read-only or `certifier` placement is refused when `permissions.read_only` is `null`; `models resolve --launch-words` refuses `invalid_value` on `"protocol": "acp"` rungs, while `models resolve` emits `"protocol": "acp"` before `"command"` and `models resolve --acp-description` returns the stored ACP description JSON for `scripts/certify.sh` (`GDD_ACP_DESC_JSON`).

Across all ACP runners (`gemini`, `grok`, and described `protocol: "acp"`), non-coder roles report `sandbox: "read-only"`, `certifier` runs reject every `session/request_permission` callback and fail with `exit 4` (withholding `stdout`) if any workspace file changes, read-only controller roles enforce the closed non-expanding command allowlist, complete prompts (including `> 16 KiB` briefs) stream over stdio JSON-RPC `session/prompt`, and `GDD_ACP_META_FILE` sidecars feed direct `sessionId` transcript lookup or `source: "read"` token ledger ingestion (`usage: "acp"`), with custom provider pricing supported via `gdd prices set`.

## Rotation

A role may also declare a **rotation**: `rotate.<role>` in `.gdd/models.json`, an ordered list of rung indexes into that role's ladder, written by `gdd models set --role R --rung … --rotate I --rotate J … --approved-by WHO`. Round N of a review starts on rung `rotate[(N-1) mod k]`; the rungs after it follow in ladder order, then the rungs before it, so every rung is still tried and the fallback below is unchanged. A `models set` without `--rotate` clears that role's rotation, because the indexes name rungs of the ladder being replaced. A role with no rotation is tried in ladder order, as before.

The round is derived from canonical state, never chosen:

- **Certifier** — one more than the certification evidence already recorded on the run's subject (the goal, or the work item a work or sweep run names). `certify run` hands it to the reviewer as `GDD_CERTIFY_ROUND`; the bundled script passes it to `models resolve --round`, announces `certify.sh: round N starts on <rung>`, and the receipt records `round` and `rotation`.
- **Ordinary capability roles `next` reports** — one more than the evidence of any kind but certification already recorded anywhere in the goal, so successive verify actions alternate even when each names a different work item or finding. `next` reports the ladder in rotated order and a `rotation` object `{ round, rotate, start_index, order }` beside it.

`models resolve --role R --round N` prints the rotated ladder for round N; without `--round` it keeps ladder order.

## Fallback

A rung is tried after the one before it only when that one is unreachable: the CLI does not resolve, exits non-zero, or times out. A Copilot rung whose model is not enabled on the account exits non-zero with `Error: Model … is not available` and is passed over the same way; nothing special-cases it. A reviewer that runs and answers — PASS or FAIL — is a verdict, and a verdict is never a reason to try the next rung.

Two consequences follow from the split:

- **A reviewer is not the implementer.** `verify` runs as the advisor precisely because it decides admissibility. Running it as the coder, or in the same pass as the change it judges, defeats constitution rule 7.
- **The role is a floor, not a ceiling.** Escalating a coder action to a planner or advisor rung is always allowed and needs no record. Downgrading a planner or advisor action to the coder's rung is a quality decision — record it as a `finding` or a `decision` if it materially affected the outcome.

Model names are the repository's, held in `.gdd/models.json`, not the controller's. The controller records the actor on every event and never enforces which model ran; this policy states the intended assignment and makes it readable from the state machine.
