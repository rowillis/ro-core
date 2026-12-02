<!-- Process designer: Rodney Willis -->
# Interface Policy

Four clients read this process, across five surfaces — Claude Code discovers both skills and slash commands. They read different paths in different formats, but they must be told the same thing. Hand-maintaining five copies of every command guarantees they diverge, and a divergent instruction is worse than a missing one: the client obeys it.

So there is one source and a generator.

## Source

- `interfaces/instructions.md` — the context file every client loads at startup. `{{COMMAND_SURFACE}}` is replaced with the path that client actually discovers commands in.
- `interfaces/commands/<name>.md` — one file per command. Frontmatter carries every field any surface needs: `name`, `description` (the long discovery text skill formats use), `summary` (the one line prompt formats use), and optionally `requires`, `argument_hint`, `display_name`, `short_description`, `default_prompt`. The body is the instruction itself, and every surface gets it verbatim.

`requires` is a `;`-separated list of what the command cannot run without. The generator renders it as a `## Required input` section on every surface. These are command requirements, not necessarily inputs from the person. The agent resolves targets from context, inspects available evidence, and authors the skill's outputs, including criteria, classifications, summaries, and recommendations. It asks only for unresolved intent, an ambiguous target, an unobtainable necessary fact, or required human authority. Requirements apply to the selected operation; a later approval never blocks preparation or read-only checks. Evaluations and drafts expose uncertainty while completing supported work; factual records never invent observations. The controller's `missing_argument` refusal catches an omission, not a duty for the person to supply the argument.

## Surfaces

| Client | Instructions | Commands | Format |
| --- | --- | --- | --- |
| Claude Code | `CLAUDE.md` | `.claude/skills/<name>/SKILL.md` | skill |
| Claude Code | `CLAUDE.md` | `.claude/commands/<name>.md` | slash command |
| Codex | `AGENTS.md` | `.codex/skills/<name>/SKILL.md` | skill |
| pi | `AGENTS.md` | `.pi/skills/<name>/SKILL.md` | skill |
| GitHub Copilot | `.github/copilot-instructions.md` | `.github/prompts/<name>.prompt.md` | prompt |

Codex and pi read the same `AGENTS.md`, so it is written once, and Claude Code's two surfaces share `CLAUDE.md` the same way.

The slash-command copy exists so a person can type `/goal-status` and have the controller run, rather than composing a `node` invocation by hand. It is the same instruction as the skill, with the typed arguments appended as `$ARGUMENTS`; the skill remains what the model selects on its own when a request matches. Neither writes `.gdd` itself — both run `gdd.mjs`.

Surfaces that support an interface descriptor also get `agents/openai.yaml` beside the skill, for the commands that declare a `display_name`.

The table above is stated twice on purpose — as `SURFACES` in `lib/surfaces.mjs`, which the generator uses, and as `manifests/variants.json`, which the packaging manifest and human readers use. The audit compares them and fails if they differ.

## Commands

```bash
node .gdd-controller/gdd.mjs surfaces build     # write every surface
node .gdd-controller/gdd.mjs surfaces check     # report drift, write nothing
```

`--install-root <path>` points at the tree the client files live in; it defaults to the workspace, which is the repository root in a normal install. `--dry-run` on `build` reports what would change.

## Enforcement

The process audit fails when a generated file is missing, differs from what the source renders, or exists with no interface source behind it. There is no "edit the surface, remember to backport" path: editing `CLAUDE.md` or a `SKILL.md` directly breaks the audit, and the fix is to move the edit into `interfaces/` and rebuild.
