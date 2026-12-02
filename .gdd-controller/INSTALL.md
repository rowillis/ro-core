<!-- Process designer: Rodney Willis -->
# Installation

## Requirements

- Claude Code, Codex, pi, or GitHub Copilot with repository file access.
- Node.js 22.13 or newer for deterministic validation.
- Git only when branch-aware behavior is desired — except for a workspace that opts into ref-backed idea storage (see below), where a reachable, writable git remote is required for every idea command.

## Distribution package

From the process-source repository — the one whose `.gdd-source.json` names `process_source` — build one zip:

```bash
node .gdd-controller/gdd.mjs package --version MAJOR.MINOR.PATCH
```

That writes `dist/GDD.zip` and records the release in `dist/release.json`. The version must bump at least as far as the contract changed since the last release (major for anything removed or changed, minor for additions, patch otherwise), or `package` refuses `version_understated`. Run `gdd contract --write` first when the code changed the contract. The bundle carries its identity in `.gdd-controller/manifests/bundle.json` and its contract in `.gdd-controller/manifests/contract.json`; in any installed repository `gdd version` and `gdd contract` print them. The archive is the process tree under `.gdd-controller/`, the generated client surfaces, and `.github/workflows/gdd.yml`. It never contains `.gdd-source.json` or anyone's `.gdd/` state; if the marker would be included, `package` refuses.

Install into another repository from the live tree:

```bash
node .gdd-controller/gdd.mjs install --target /path/to/repo
```

Or unzip the archive and initialize state:

```bash
unzip dist/GDD.zip -d /path/to/repo
cd /path/to/repo
node .gdd-controller/gdd.mjs init
```

`install` is the safer of the two for a repo that already has tooling. It overwrites `.gdd-controller/` and the generated surfaces (those belong to the process), leaves existing CI, `CODEOWNERS`, Dependabot, and actionlint alone, and never writes the process-source marker or the source repository's `.gdd/` state. If the target already has a workflow that is not the shipped `gdd.yml`, that file is skipped — add the two validator steps to a job you already require, as described below. A previous install's own `gdd.yml` is refreshed so an upgrade does not leave a stale workflow next to a new controller.

Open `.gdd-controller/docs/using-gdd.html` for the teaching deck.

`package` and `install` only run as described above. `package` refuses in an adopter workspace. `install` without `--from` does too; pass `--from dist/GDD.zip` to install from an archive anywhere. `install` refuses to write over the process-source repository itself.

## Install into a project by hand

Copy `.gdd-controller/` into the project root, then from that project run `node .gdd-controller/gdd.mjs surfaces build`. Only the client discovery paths live at the root — `CLAUDE.md`, `AGENTS.md`, `.claude/`, `.codex/`, `.pi/`, and `.github/`. In Claude Code every command is also a slash command: type `/goal-status`, `/goal-start a rate limiter`, or `/plan-emit` and the command runs `gdd.mjs` for you. All process documentation, contracts, schemas, and examples live under `.gdd-controller/`. Every interface operates directly on the same `.gdd` state, and all of them are generated from `.gdd-controller/interfaces/`; see `controller/interface-policy.md`. The zip already contains those generated surfaces, so an unzipped install does not need `surfaces build` unless you later edit `interfaces/`.

## Continuous integration

The bundle carries one workflow, `.github/workflows/gdd.yml`, for repositories that have no CI yet. **If the project already has CI, delete that file** and add its two steps to an existing job:

```yaml
      - name: Validate process and goal state
        run: node .gdd-controller/validators/validate.mjs --process-root .gdd-controller --workspace . --ci --all --allow-empty
      - name: Surfaces must match the interface source
        run: node .gdd-controller/gdd.mjs surfaces check
      - name: Exercise the controller and validator predicates
        run: node --test .gdd-controller/validators/*.test.mjs
```

Those three commands are the contract; the workflow around them is a convenience. Adopting a new workflow does not satisfy required status checks named after the project's own jobs, and removing a job a branch ruleset requires blocks every pull request until someone edits the ruleset. Merge into what is already required instead.

The shipped workflow is `GDD Process`, its job id is `gdd-process`, and that job id is the check name a ruleset requires — it is held stable for that reason. Its actions are pinned to commit SHAs with the version in a trailing comment, it declares `permissions: contents: read`, and it cancels superseded pull-request runs. The job runs on `ubuntu-latest`. When the repository variable `GDD_RUNS_ON` is a JSON runs-on value, the job runs on that runner. An upgrade refreshes a previous install's own `gdd.yml` in place, so local edits to that file are replaced: harden or extend it in a workflow of your own, which the install then leaves alone, or send the change back to the process-source repository.

For the same reason the bundle ships no `CODEOWNERS`, no `dependabot.yml`, and no `actionlint.yaml`. Those paths belong to the adopting repository, and overwriting them changes review routing and dependency policy that the process has no business deciding.

## Existing repository tooling

An adopting repository's own tooling was not written with GDD's paths in mind, and three kinds of tooling break silently rather than with an error:

- **`.gitignore`.** A blanket `.claude/` (or `.codex/`, `.pi/`) entry ignores the generated client surfaces along with any local scratch files already excluded there. The install works for whoever ran it and is invisible to everyone else and to CI, and `gdd audit` on a fresh clone reports every one of those surfaces as missing. Narrow the pattern instead of removing it — for example `.claude/*` with `!.claude/commands/` and `!.claude/skills/` re-included — so personal files like `.claude/settings.local.json` stay ignored while the generated surface is committed.
- **Test runners that auto-discover by glob** (vitest, jest, and similar). `.gdd-controller/validators/*.test.mjs` are `node --test` suites; a runner that globs `**/*.test.mjs` into its own collector will try to load them and fail immediately, not skip them. Exclude `.gdd-controller/` from the adopting repository's test runner config; those suites already run from the CI step above.
- **Build and deploy bundlers that ship the working tree by default** (serverless function bundlers are the common case). `.gdd-controller/` is process documentation and a dependency-free controller meant to run from a developer's or CI checkout, not runtime application code, and none of it is needed inside a deployed artifact. Exclude it from whatever manifest or config controls what a deploy packages.

None of these are GDD's files to fix — they belong to the adopting repository — but they are worth checking for on every install, because each fails without telling you it failed.

## Clients

Delete the directories for clients the project does not use. `gdd surfaces check` will then report them missing, so either keep them or drop the corresponding entries from `lib/surfaces.mjs` and `manifests/variants.json`.

Verify that `.claude/skills/goal-start/SKILL.md`, `.github/prompts/goal-start.prompt.md`, `.gdd-controller/gdd.mjs`, and `.gdd-controller/schemas/` are present, then run:

```bash
node .gdd-controller/validators/validate.mjs --process-root .gdd-controller --workspace . --ci --all --allow-empty
```

There is nothing to install or build. `gdd.mjs` and the validator are dependency-free ES modules; they run straight from the repository.

Create the state directories with:

```bash
node .gdd-controller/gdd.mjs init
```

Then capture an uncertain need with `idea-capture`, or initialize a clear outcome with `goal-start`. Both run controller commands; no skill writes `.gdd` files itself.

If the repository already has `.gdd/` written by the previous process (gdd-dlc), goals, behaviors, and plans load as they are. Ideas do not: they still carry `promoted` and `promoted_goal_ids`. Rewrite them with:

```bash
node .gdd-controller/gdd.mjs idea migrate-shape --dry-run
node .gdd-controller/gdd.mjs idea migrate-shape
```

## Models and certification

`init` seeds `.gdd/models.json`: five roles (`tasker`, `coder`, `planner`, `advisor`, `certifier`), each an ordered ladder of `provider model reasoning` rungs. The first reachable rung fills the role. `controller/model-assignment-policy.md` explains the roles. The default ladder uses claude, grok, and copilot. Codex remains a supported provider for a rung you add. You need only the CLIs for the rungs you keep:

| Provider | Install | Reachable when |
| --- | --- | --- |
| `codex` | OpenAI Codex CLI, signed in | `codex` is on `PATH` |
| `claude` | Claude Code CLI, signed in | `claude` is on `PATH` |
| `grok` | Grok CLI, signed in | `grok` is on `PATH` |
| `copilot` | GitHub Copilot CLI, or `gh` with Copilot enabled on the account | `copilot` on `PATH`, the `gh copilot` download at `$HOME/.local/share/gh/copilot/copilot`, or `gh` on `PATH` |

Reachable only means the CLI resolves. Sign-in and model access are not checked, so a rung that fails on them exits non-zero and the next rung is tried. That includes a Copilot model that is not enabled on the account.

Check readiness before the first certification:

```bash
./gdd models resolve --role certifier
```

Each rung is listed with `reachable` and the `command` that would run it. At least one rung must be reachable. Then register the bundled certifier, which runs each certifier rung read-only:

```bash
./gdd certify configure --approved-by "<person>"                      # this checkout
./gdd certify configure --scope repository --approved-by "<person>"   # every worktree of this repository
```

To change who fills a role, replace that role's ladder. This requires a person, because it is a trust decision:

```bash
./gdd models show
./gdd models set --role certifier --rung "codex <model> high" --rung "claude <model> high" --rotate 0 --rotate 1 --approved-by "<person>"
```

`--rotate` is optional. It makes successive review rounds start on different rungs. Omitting it clears the role's rotation. Do not edit `lib/models.mjs`; its table only seeds new workspaces.

A certifier rung has no time limit by default. To give up on a slow rung and try the next one, export `GDD_CERTIFY_RUNG_TIMEOUT=<seconds>`. To bound the whole review, use `certify configure --timeout-ms`. `./gdd cost --goal <goal>` shows each certification round's rung, wait and tokens.

Local model rungs (`provider local`, an OpenAI- or Anthropic-format endpoint such as one served on your machine) are planned in the process-source repository (GOAL-2026-10-a-local-model-is-a-rung-in-models-json) and are not in this release; `models set` refuses them today.

## State location

Runtime state lives under `.gdd/` in the adopting project:

```text
.gdd/
  context.json
  ideas/IDEA-2026-08-onboarding-drop-off/
    idea.json
    events.jsonl
    idea.md
  goals/GOAL-2026-08-ship-the-rate-limiter/
    goal.json
    graph.json
    events.jsonl
    goal.md
  plans/2026-08-token-exchange.md
  releases/REL-2026-08-november-hardening.json
  behaviors/B-7f3a91c4.json
  migration-ledger.json
```

A goal, idea, or release is named for the month it was created and what it is about. Nothing is counted, so two branches can create one at the same time without colliding, and merging never renumbers anything.

Commit `.gdd/ideas/`, `.gdd/goals/`, `.gdd/releases/`, and `.gdd/behaviors/` when the team wants shared durable state. Projects may ignore ephemeral adapter caches, but canonical files and events must remain reconstructable.

Committing `.gdd/ideas/` this way ties an idea's survival to whatever branch captured it — fine for a team that always captures from a shared branch, a real loss risk otherwise (an idea captured on a feature branch that never merges is gone with it). `idea migrate-storage` moves idea storage onto a dedicated git ref per idea instead, independent of any branch; see `controller/ref-storage-policy.md`.
