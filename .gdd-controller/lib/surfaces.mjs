// Process designer: Rodney Willis
// One canonical interface source, rendered to every client surface.
// Claude Code, Codex, pi, and Copilot read different paths and formats — and
// Claude Code reads two, skills and slash commands — but the same words.
// Rendering is pure: `gdd surfaces build` writes what this returns, and the
// process audit fails when a checked-in surface drifts from it.
import { createHash } from "node:crypto";
import { isAbsolute, join, resolve, sep } from "node:path";
import { lstatSync, readFileSync, realpathSync, rmSync, rmdirSync } from "node:fs";
import { existsSync, fail, fingerprint, lf, posixRelative, readJson, readText, readdirSync, relative, walk, withinRoot } from "./core.mjs";
import { escalationTable } from "./transitions.mjs";
import { repoKind } from "./bundle.mjs";
import { generateContract } from "./contract.mjs";
import { PROCESS_DESIGNER_COMMENT_MD, PROCESS_DESIGNER_COMMENT_YAML, PROCESS_DESIGNER_SLUG } from "./attribution.mjs";

/**
 * A source or surface file as text with LF line endings. Git on Windows checks
 * files out with CRLF by default, and a line ending must not change what a file
 * means: the frontmatter fences match on LF, and drift compares rendered LF text.
 */
// governs: B-76a57add
function readSource(path) {
  return lf(readText(path));
}

// governs: B-cded3c78
function withDesignerSlug(markdown) {
  if (markdown.includes(PROCESS_DESIGNER_SLUG)) return markdown;
  const match = /^---\n[\s\S]*?\n---\n?/.exec(markdown);
  if (match) {
    const rest = markdown.slice(match[0].length).replace(/^\n*/, "");
    return `${match[0]}\n${PROCESS_DESIGNER_COMMENT_MD}\n${rest}`;
  }
  return `${PROCESS_DESIGNER_COMMENT_MD}\n${markdown}`;
}

/**
 * Every client surface. `reads` is the context file the client loads at startup;
 * `instructions` is the one this surface emits, which is null when another
 * surface already emits the same file — Codex and pi share `AGENTS.md`.
 * `commands` is the directory the client discovers per-command files in.
 */
// governs: B-1fb6fe19, B-be873c7f, B-153481e4
export const SURFACES = [
  {
    id: "claude", reads: "CLAUDE.md", instructions: "CLAUDE.md", commands: ".claude/skills",
    format: "skill", assets: true, surfaceText: "`.claude/skills/` and `.claude/commands/`",
  },
  {
    id: "claude-commands", reads: "CLAUDE.md", instructions: null, commands: ".claude/commands",
    format: "command", assets: false, surfaceText: null,
  },
  {
    id: "codex", reads: "AGENTS.md", instructions: "AGENTS.md", commands: ".codex/skills",
    format: "skill", assets: true, surfaceText: "`.codex/skills/`, `.pi/skills/`, or `.agents/skills/`",
  },
  {
    id: "pi", reads: "AGENTS.md", instructions: null, commands: ".pi/skills",
    format: "skill", assets: false, surfaceText: null,
  },
  {
    id: "copilot", reads: ".github/copilot-instructions.md", instructions: ".github/copilot-instructions.md",
    commands: ".github/prompts", format: "prompt", assets: false, surfaceText: "`.github/prompts/`",
  },
  {
    // Grok Build reads the AGENTS.md family for rules, which Codex already
    // emits, and discovers skills under `.grok/skills/` walked up to the repo
    // root. `~/.agents/skills/` looks like a path it shares with pi, but that
    // one is user-scoped and outside any repository.
    id: "grok", reads: "AGENTS.md", instructions: null, commands: ".grok/skills",
    format: "skill", assets: false, surfaceText: null,
  },
  {
    // Antigravity reads AGENTS.md, which Codex already emits, and discovers
    // workspace skills under `.agents/skills/`. The agent skills pi loads are
    // rendered there too; both land in one map keyed by path, so a directory
    // shared by commands and agents is written once per file.
    id: "antigravity", reads: "AGENTS.md", instructions: null, commands: ".agents/skills",
    format: "skill", assets: false, surfaceText: null,
  },
];

/**
 * Where each client looks for a role it can adopt. Claude Code and Copilot call
 * it an agent; Codex takes a custom agent in TOML; pi and Grok Build have no
 * agent type of their own, so a skill is the vehicle each loads a role through.
 * Their project paths differ — pi reads `.agents/skills/`, Grok `.grok/skills/`
 * — and the one path they share is user-scoped, outside any repository.
 */
// governs: B-5e20f106, B-1fb6fe19
export const AGENT_SURFACES = [
  { id: "claude", path: (name) => `.claude/agents/${name}.md`, format: "markdown" },
  { id: "copilot", path: (name) => `.github/agents/${name}.agent.md`, format: "markdown" },
  { id: "codex", path: (name) => `.codex/agents/${name}.toml`, format: "toml" },
  { id: "pi", path: (name) => `.agents/skills/${name}/SKILL.md`, format: "markdown" },
  { id: "grok", path: (name) => `.grok/skills/${name}/SKILL.md`, format: "markdown" },
];

// governs: B-5e20f106, B-77df7704
const AGENTS_DIR = "agents";

// governs: B-5e20f106, B-77df7704
function agentNames(root) {
  const dir = join(root, AGENTS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith(".md")).map((name) => name.slice(0, -3)).sort();
}

/**
 * One agent, resolved. A workspace `agents/<name>.md` replaces the shipped
 * default **whole-file** rather than merging with it: two prompt fragments that
 * contradict each other have no resolution rule, and inventing one is worse
 * than forcing a fork. The override lives outside `.gdd-controller/`, so an
 * upgrade replaces the default and leaves the adopter's copy untouched.
 *
 * `name` is the filename's, not the front matter's: every surface path is built
 * from the filename, so a file whose path and stated name disagree would name
 * two different agents. The front-matter `name` is still required, because a
 * file that states none is an incomplete record rather than one to infer from.
 */
// governs: B-5e20f106, B-76a57add
function readAgent(processRoot, installRoot, name) {
  const override = installRoot ? join(installRoot, AGENTS_DIR, `${name}.md`) : null;
  const source = override && existsSync(override) ? override : join(processRoot, AGENTS_DIR, `${name}.md`);
  const { front, body } = splitFrontmatter(readSource(source));
  for (const required of ["name", "description"]) {
    if (!front[required]) {
      fail("agent_incomplete", `${source} has no ${required} in its frontmatter`, { agent: name, field: required });
    }
  }
  const prompt = body.replace(/^<!--[\s\S]*?-->\s*/, "").trim();
  if (!prompt) fail("agent_incomplete", `${source} has frontmatter but no prompt body`, { agent: name });
  return { ...front, body: prompt, name };
}

/**
 * A TOML multi-line literal string, not a basic one. A prompt containing a
 * backslash — `Ctrl+\` — would have it read as an escape sequence and the whole
 * file would fail to parse. Literal strings have no escape mechanism at all, so
 * the one sequence they cannot carry is refused rather than silently mangled.
 */
// governs: B-3e7c6b33
function tomlLiteral(value, agent) {
  if (value.includes("'''")) {
    fail("agent_untomlable", `${agent} contains ''' and cannot be a TOML literal string`, { agent });
  }
  return `'''\n${value}\n'''`;
}

// governs: B-5e20f106, B-3e7c6b33
function agentFile(agent, surface) {
  if (surface.format === "toml") {
    const lines = [
      `name = ${JSON.stringify(agent.name)}`,
      `description = ${JSON.stringify(agent.description)}`,
    ];
    if (agent.codex_model) lines.push(`model = ${JSON.stringify(agent.codex_model)}`);
    if (agent.codex_reasoning_effort) {
      lines.push(`model_reasoning_effort = ${JSON.stringify(agent.codex_reasoning_effort)}`);
    }
    lines.push(`developer_instructions = ${tomlLiteral(agent.body, agent.name)}`);
    return `${PROCESS_DESIGNER_COMMENT_YAML}\n${lines.join("\n")}\n`;
  }
  const front = [
    `name: ${yamlScalar(agent.name, `${agent.name} name`)}`,
    `description: ${yamlScalar(agent.description, `${agent.name} description`)}`,
  ];
  if (surface.id === "claude") {
    if (agent.model) front.push(`model: ${yamlScalar(agent.model, `${agent.name} model`)}`);
    if (agent.tools) front.push(`tools: ${yamlScalar(agent.tools, `${agent.name} tools`)}`);
  }
  return withDesignerSlug(`---\n${front.join("\n")}\n---\n\n${agent.body}\n`);
}

/** The agents this distribution ships, by name. */
// governs: B-5e20f106, B-77df7704
export function shippedAgents(processRoot) {
  return agentNames(processRoot);
}

/**
 * The adopter's starting copy of a shipped prompt, and the stamp that lets a
 * later upgrade say the default has moved without touching their file.
 *
 * The stamp is a digest of the default's prompt body rather than a release
 * number, because the distribution carries no version string to read. It
 * answers the only question that matters here — is this still what I forked? —
 * and it cannot drift out of step with a release that forgot to bump.
 */
// governs: B-77df7704, B-76a57add
export function ejectAgent(processRoot, installRoot, name) {
  const available = shippedAgents(processRoot);
  if (!available.includes(name)) {
    fail("unknown_agent", `${name} is not an agent this process ships`, { agent: name, available });
  }
  const target = join(installRoot, AGENTS_DIR, `${name}.md`);
  if (existsSync(target)) {
    fail("already_ejected", `${name} is already overridden at ${AGENTS_DIR}/${name}.md`, { agent: name, path: `${AGENTS_DIR}/${name}.md` });
  }
  const source = join(processRoot, AGENTS_DIR, `${name}.md`);
  const text = readSource(source);
  const { body } = splitFrontmatter(text);
  const stamp = fingerprint(body).slice(0, 12);
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  const stamped = `---\n${match[1]}\nejected_from: ${stamp}\n---\n${text.slice(match[0].length)}`;
  return { path: `${AGENTS_DIR}/${name}.md`, target, content: stamped, stamp };
}

/** Every agent file this install implies, as install-root-relative path -> content. */
// governs: B-5e20f106
export function renderAgents(processRoot, installRoot = null) {
  const files = {};
  for (const name of agentNames(processRoot)) {
    const agent = readAgent(processRoot, installRoot, name);
    for (const surface of AGENT_SURFACES) files[surface.path(name)] = agentFile(agent, surface);
  }
  return files;
}

/** The surface table as `manifests/variants.json` states it, for comparison. */
// governs: B-1fb6fe19, B-153481e4
export function surfaceManifest() {
  const manifest = {};
  for (const surface of SURFACES) {
    manifest[surface.id] = {
      instructions: surface.reads,
      [{ skill: "skills", command: "commands", prompt: "prompts" }[surface.format]]: surface.commands,
    };
  }
  return manifest;
}

/**
 * The front matter as a map of key to value, and the body after it.
 *
 * A value the source wrote as a double-quoted scalar is read back as its
 * string, which is the inverse of `yamlScalar`: `argument_hint: ""` states the
 * empty string, and carrying the two quote characters through as data would
 * render them into the client file as if they were the hint.
 */
// governs: B-8c075ca2
function splitFrontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!match) return { front: {}, body: text.trim() };
  const front = {};
  for (const line of match[1].split("\n")) {
    const pair = /^([a-z_-]+):\s*(.*)$/.exec(line);
    if (pair) front[pair[1]] = unquoteScalar(pair[2].trim());
  }
  return { front, body: text.slice(match[0].length).trim() };
}

/** Read the canonical command sources, sorted by name. */
// governs: B-be873c7f, B-76a57add
export function readCommands(processRoot) {
  const root = join(processRoot, "interfaces/commands");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => {
      const { front, body } = splitFrontmatter(readSource(join(root, name)));
      return { ...front, body, file: name };
    });
}

/**
 * Command requirements, distinguishing agent-authored work from human intent
 * and authority. Missing flags alone do not imply missing user input.
 */
// governs: B-be873c7f
function requirementBlock(command) {
  if (!command.requires) return "";
  const items = command.requires.split(";").map((item) => item.trim()).filter(Boolean);
  return [
    "",
    "## Required input",
    "",
    ...items.map((item) => `- ${item}`),
    "",
    "These are command requirements, not a questionnaire for the user. Invoking the skill assigns its work to you.",
    "Use the request, conversation, existing records, and evidence you can inspect to resolve the target and produce",
    "the required outputs yourself: wording, titles, criteria, classifications, assessments, summaries, recommendations,",
    "and technical justifications. Investigate before asking; do not ask the user to perform that work or restate available information.",
    "Ask only for an unresolved intent choice, an ambiguous target, a necessary fact you cannot obtain, or human authorization",
    "the action actually requires. Apply requirements only to the operation being performed; approval for a later step does not block preparation or read-only checks.",
    "Do not invent facts, observations, decisions, or approval. For an evaluation or draft, report missing evidence as uncertainty",
    "and open questions while completing the supported work. If a required factual record cannot be supported, complete independent work",
    "and explain the specific missing observation. Never write placeholders or run a command merely to discover which inputs it requires.",
  ].join("\n");
}

// governs: B-be873c7f
function body(command) {
  return `${`${command.body}\n${requirementBlock(command)}`.trimEnd()}\n`;
}

// governs: B-fe7b3bb3, B-be873c7f
function skillFile(command) {
  const front = [
    `name: ${yamlScalar(command.name, `${command.name} name`)}`,
    `description: ${yamlScalar(command.description, `${command.name} description`)}`,
  ];
  return withDesignerSlug(`---\n${front.join("\n")}\n---\n\n${body(command)}`);
}

/**
 * Characters YAML will not read back as themselves inside a double-quoted
 * scalar, which `JSON.stringify` leaves literal because JSON has no opinion
 * about them: the three line breaks beyond `\n` and `\r` that YAML folds to a
 * space (NEL, LS, PS), and everything outside YAML's printable set — DEL, the
 * C1 controls, the BOM, and the two non-characters at the end of the BMP.
 * `\uXXXX` means the same thing in a YAML double-quoted scalar as in JSON, so
 * escaping them is the whole repair.
 */
// governs: B-fe7b3bb3
const YAML_UNPRINTABLE = /[\u0085\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g;

/**
 * A front-matter value as a YAML double-quoted scalar.
 *
 * The renderer writes data into a YAML document, so every value it interpolates
 * has to arrive at the client as the string the source wrote. Unquoted, a hint
 * like `[--history]` is a flow sequence and a summary containing `: ` splits the
 * mapping — which is what made Copilot refuse the generated prompt files.
 *
 * `JSON.stringify` is the escaper for the quotes, the backslash and the C0
 * controls: every escape it emits — `\"`, `\\`, `\n`, `\t`, `\uXXXX` — is also
 * a YAML double-quoted escape with the same meaning. It stops at JSON's own
 * grammar, so `YAML_UNPRINTABLE` finishes the job for the characters only YAML
 * reads differently.
 *
 * An unpaired surrogate is the one value with no encoding at all: YAML rejects
 * `\ud800` outright, so emitting it writes a file no client can parse. That is
 * refused rather than rendered, exactly as `tomlLiteral` refuses a prompt
 * holding three apostrophes.
 */
// governs: B-fe7b3bb3
function yamlScalar(value, field) {
  const text = String(value);
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0xd800 || code > 0xdfff) continue;
    const low = text.charCodeAt(index + 1);
    // A high surrogate followed by a low one is a character; anything else —
    // a lone high, a lone low, a reversed pair — is half of one.
    if (code <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) {
      index += 1;
      continue;
    }
    fail(
      "frontmatter_unencodable",
      `${field} holds an unpaired surrogate (U+${code.toString(16).toUpperCase()}), which YAML cannot carry`,
      { field, value: text },
    );
  }
  return JSON.stringify(text)
    .replace(YAML_UNPRINTABLE, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * The string a front-matter value states, given the raw text after the colon.
 *
 * Only the double-quoted form is decoded, because that is the one form the
 * source hand-writes when a plain scalar would say something else — `""` for a
 * command that takes no arguments. Anything else is already the string it
 * looks like. A quoted value that will not decode is a malformed source file,
 * not a string to carry through: it refuses rather than rendering the escape
 * sequence into every client.
 */
// governs: B-8c075ca2
function unquoteScalar(raw) {
  if (!raw.startsWith('"')) return raw;
  try {
    const value = JSON.parse(raw);
    if (typeof value === "string") return value;
  } catch { /* falls through to the refusal below */ }
  fail("frontmatter_unreadable", `${raw} is not a readable double-quoted scalar`, { value: raw });
}

/**
 * A Claude Code slash command: the same instruction, invocable as `/name` with
 * arguments typed on the line. It carries no `allowed-tools`, because the
 * commands range from a read to a full implementation loop and a narrower list
 * would silently disable the wider ones.
 */
// governs: B-fe7b3bb3, B-be873c7f
function commandFile(command) {
  const front = [`description: ${yamlScalar(command.summary, `${command.name} summary`)}`];
  if (command.argument_hint !== undefined) {
    front.push(`argument-hint: ${yamlScalar(command.argument_hint, `${command.name} argument_hint`)}`);
  }
  return withDesignerSlug([
    `---\n${front.join("\n")}\n---`,
    "",
    body(command).trimEnd(),
    "",
    "## Arguments",
    "",
    "The user typed this after the command, and it may be empty: $ARGUMENTS",
    "",
    command.requires
      ? "Treat it as the request, and interrogate the user for whatever it leaves out, as above."
      : "Treat it as the request.",
    "",
  ].join("\n"));
}

// governs: B-fe7b3bb3, B-be873c7f
function promptFile(command) {
  const front = [`description: ${yamlScalar(command.summary, `${command.name} summary`)}`];
  if (command.argument_hint !== undefined) {
    front.push(`argument-hint: ${yamlScalar(command.argument_hint, `${command.name} argument_hint`)}`);
  }
  return withDesignerSlug(`---\n${front.join("\n")}\n---\n\n${body(command)}`);
}

/**
 * The Codex agent asset beside a skill. Its three values are the same class of
 * exposure `yamlScalar` exists for: they were wrapped in bare double quotes,
 * which is not an escape — a value containing a quote or a backslash produced a
 * file that would not parse.
 */
// governs: B-fe7b3bb3
function openAiFile(command) {
  return [
    PROCESS_DESIGNER_COMMENT_YAML,
    "interface:",
    `  display_name: ${yamlScalar(command.display_name, `${command.name} display_name`)}`,
    `  short_description: ${yamlScalar(command.short_description, `${command.name} short_description`)}`,
    `  default_prompt: ${yamlScalar(command.default_prompt, `${command.name} default_prompt`)}`,
    "",
  ].join("\n");
}

/**
 * The line that says which constitution an instruction surface was rendered
 * from, with its newline: a sha256 over the constitution with CRLF read as LF.
 * It sits last so that removing it leaves exactly what a surface rendered before
 * stamps existed says. A process tree with no constitution has nothing to state,
 * and the process audit already reports that file missing.
 */
// governs: B-2a7c6476, B-76a57add
function constitutionStamp(processRoot) {
  const path = join(processRoot, "constitution.md");
  if (!existsSync(path)) return "";
  return `<!-- constitution: sha256:${createHash("sha256").update(readSource(path)).digest("hex")} -->\n`;
}

/** The repository kinds an instruction surface is rendered for. */
// governs: B-be873c7f
export const INSTRUCTION_KINDS = ["process_source", "adopter"];

/** The largest an always-loaded instruction surface may be, in bytes. */
// governs: B-be873c7f
export const INSTRUCTION_LIMIT_BYTES = 12 * 1024;

/**
 * The instruction source for one repository kind. A `{{#kind}}` ... `{{/kind}}`
 * block, each marker alone on its line, is kept for its own kind and dropped for
 * the other. Any marker left over, or naming no known kind, is refused rather
 * than rendered into a surface.
 */
// governs: B-be873c7f
export function instructionsForKind(source, kind) {
  if (!INSTRUCTION_KINDS.includes(kind)) fail("unknown_repository_kind", `no instruction variant for kind ${kind}`, { kind });
  const refuse = (marker) => fail("instruction_marker_unbalanced", `instruction source holds an unmatched marker ${marker}`, { marker });
  const out = [];
  let open = null;
  for (const line of source.split(/(?<=\n)/)) {
    const bare = line.replace(/\n$/, "");
    const whole = bare.match(/^\{\{([#/])(\w+)\}\}$/);
    if (whole && INSTRUCTION_KINDS.includes(whole[2])) {
      if (whole[1] === "#" && open === null) { open = whole[2]; continue; }
      if (whole[1] === "/" && open === whole[2]) { open = null; continue; }
      refuse(bare);
    }
    const stray = line.match(/\{\{[#/][^}]*\}\}/);
    if (stray) refuse(stray[0]);
    if (open === null || open === kind) out.push(line);
  }
  if (open !== null) refuse(`{{#${open}}}`);
  return out.join("");
}

/**
 * Every file the interface source implies, as install-root-relative path ->
 * content. Callers write it (`surfaces build`) or compare it (`surfaces check`).
 * The instruction surfaces are the variant for the install root's repository
 * kind; with no install root (the distribution bundle) that is the adopter's.
 */
// governs: B-be873c7f, B-76a57add, B-8f81fbd0
export function renderSurfaces(processRoot, installRoot = null) {
  const commands = readCommands(processRoot);
  const kind = installRoot ? repoKind(installRoot).kind : "adopter";
  const instructions = instructionsForKind(readSource(join(processRoot, "interfaces/instructions.md")), kind).trim();
  const stamp = constitutionStamp(processRoot);
  const files = {};

  for (const surface of SURFACES) {
    if (surface.instructions) {
      files[surface.instructions] = `${withDesignerSlug(`${instructions.replace(/\{\{COMMAND_SURFACE\}\}/g, surface.surfaceText).replace(/\{\{ESCALATION_TABLE\}\}/g, escalationTable())}\n`)}${stamp}`;
    }
    for (const command of commands) {
      if (surface.format === "skill") {
        files[`${surface.commands}/${command.name}/SKILL.md`] = skillFile(command);
        if (surface.assets && command.display_name) {
          files[`${surface.commands}/${command.name}/agents/openai.yaml`] = openAiFile(command);
        }
      } else if (surface.format === "command") {
        files[`${surface.commands}/${command.name}.md`] = commandFile(command);
      } else {
        files[`${surface.commands}/${command.name}.prompt.md`] = promptFile(command);
      }
    }
  }
  return { ...files, ...renderAgents(processRoot, installRoot) };
}

// governs: B-2f2d2596
const INSTRUCTION_PATHS = new Set(SURFACES.map((surface) => surface.instructions).filter(Boolean));

/** A text's lines that claim to be a constitution stamp, and the rest of it. */
// governs: B-2f2d2596
function splitStamp(text) {
  const lines = text.split("\n");
  const claimsStamp = (line) => line.startsWith("<!-- constitution:");
  return { stamps: lines.filter(claimsStamp), body: lines.filter((line) => !claimsStamp(line)).join("\n") };
}

/**
 * Why an instruction surface differs from what renders. The body is compared
 * first: a stamp says nothing about text someone changed. Only the exact stamp
 * form is read as a stamp; anything else claiming to be one is no stamp at all.
 * A surface whose body and stamp both match can still differ by where the stamp
 * sits, and that is ordinary drift rather than no drift.
 */
// governs: B-2f2d2596
function instructionDriftReason(actual, rendered) {
  const found = splitStamp(actual);
  const expected = splitStamp(rendered);
  if (expected.stamps.length === 0 || found.body !== expected.body) return "stale";
  if (found.stamps.length !== 1 || !/^<!-- constitution: sha256:[0-9a-f]{64} -->$/.test(found.stamps[0])) return "constitution_unstamped";
  return expected.stamps.includes(found.stamps[0]) ? "stale" : "constitution_stale";
}

/**
 * Instruction surfaces larger than the always-loaded limit, in either variant:
 * the one for this install root and the adopter one the bundle ships.
 */
// governs: B-be873c7f
export function surfaceOversize(processRoot, installRoot) {
  const over = new Map();
  for (const rendered of [renderSurfaces(processRoot, installRoot), renderSurfaces(processRoot)]) {
    for (const path of INSTRUCTION_PATHS) {
      const bytes = Buffer.byteLength(rendered[path] ?? "", "utf8");
      if (bytes > INSTRUCTION_LIMIT_BYTES) over.set(path, { path, bytes, limit: INSTRUCTION_LIMIT_BYTES });
    }
  }
  return [...over.values()];
}

/** Surfaces that are missing or differ from the rendered source. */
// governs: B-2f2d2596, B-76a57add
export function surfaceDrift(processRoot, installRoot) {
  const drift = [];
  for (const [path, content] of Object.entries(renderSurfaces(processRoot, installRoot))) {
    const full = join(installRoot, path);
    if (!existsSync(full)) {
      drift.push({ path, reason: "missing" });
      continue;
    }
    const actual = readSource(full);
    if (actual === content) continue;
    drift.push({ path, reason: INSTRUCTION_PATHS.has(path) ? instructionDriftReason(actual, content) : "stale" });
  }
  for (const item of surfaceOversize(processRoot, installRoot)) drift.push({ path: item.path, reason: "oversize", bytes: item.bytes, limit: item.limit });
  return drift;
}

/**
 * Files under a command directory that the source no longer produces. The walk
 * is deep: a stray file inside a command folder is as much a divergent
 * instruction as a stray folder.
 */
// governs: B-c3ba458b, B-2f2d2596, B-e5cfcea3, B-153481e4
export function surfaceOrphans(processRoot, installRoot) {
  if (!existsSync(join(installRoot, ".gdd-source.json")) && existsSync(join(installRoot, ".gdd-controller"))) return [];
  const expected = new Set(Object.keys(renderSurfaces(processRoot)));
  const orphans = [];
  for (const surface of SURFACES) {
    for (const path of walk(join(installRoot, surface.commands))) {
      const found = `${surface.commands}/${posixRelative(join(installRoot, surface.commands), path)}`;
      if (!expected.has(found)) orphans.push(found);
    }
  }
  return orphans.sort();
}

/** The path as the filesystem resolves it, or as spelled when it does not exist yet. */
// governs: none
function realOrResolved(path) {
  try { return realpathSync.native(path); } catch { return resolve(path); }
}

/** Whether `path` is `root` or lies anywhere beneath it. */
// governs: none
function isWithin(root, path) {
  const rel = relative(realOrResolved(root), realOrResolved(path));
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

/**
 * The install root is where client surfaces are written. The process tree is
 * what ships in the distribution bundle, so an install root that is the process
 * root or lies inside it would write every surface into the bundle. The
 * workspace defaults to the working directory, which is how a run from inside
 * `.gdd-controller/` arrived here; it refuses rather than guessing a parent.
 */
// governs: B-9a76b3c7
export function refuseInstallInsideProcess(processRoot, installRoot) {
  if (isWithin(processRoot, installRoot)) {
    fail(
      "install_root_inside_process_root",
      `the install root ${installRoot} is at or inside the process root ${processRoot}, so client surfaces would be written into the distributed process tree; run from the repository root or pass --workspace naming it`,
      { install_root: installRoot, process_root: processRoot },
    );
  }
  return installRoot;
}

/**
 * Generated client files found inside the process tree, as install-root-relative
 * paths. Nothing the renderer produces belongs there: each one is a copy a
 * misdirected build left behind, and it would ship in the bundle. The walk
 * covers every surface's instruction file and every command and agent directory.
 */
// governs: B-9a76b3c7
export function nestedSurfaces(processRoot, installRoot) {
  const files = new Set();
  const dirs = new Set();
  for (const surface of SURFACES) {
    if (surface.instructions) files.add(surface.instructions);
    dirs.add(surface.commands);
  }
  for (const surface of AGENT_SURFACES) dirs.add(surface.path("agent").split("/").slice(0, 2).join("/"));
  const found = [];
  for (const path of files) if (existsSync(join(processRoot, path))) found.push(join(processRoot, path));
  for (const dir of dirs) found.push(...walk(join(processRoot, dir)));
  return [...new Set(found)].map((path) => relative(installRoot, path).split(sep).join("/")).sort();
}

// governs: B-b04dbc21
const DOC_SURFACE_SPECS = Object.freeze([
  { rel: "README.md", markers: Object.freeze(["process-counts"]) },
  { rel: "controller/command-contract.md", markers: Object.freeze(["human-authority", "command-inventory"]) },
]);

// governs: B-b04dbc21
const DOC_MARKER_LINE = /^<!-- gdd:generated:([a-z][a-z0-9-]*):(start|end) -->$/;
// governs: B-b04dbc21
const DOC_MARKER_MENTION = /gdd:generated:/;

// governs: B-b04dbc21
function constitutionRuleCount(processRoot) {
  const path = join(processRoot, "constitution.md");
  if (!existsSync(path)) return 0;
  const text = readSource(path).split(/\n##\s+Change rule\b/)[0];
  return (text.match(/^\d+\.\s+\*\*/gm) || []).length;
}

// governs: B-b04dbc21
function docSurfaceBlocks(processRoot) {
  const contract = generateContract(processRoot);
  const allCommands = Object.keys(contract.commands).sort();
  const approvedCommands = allCommands.filter((name) => Object.hasOwn(contract.commands[name]?.flags || {}, "approved-by"));
  const catalogPath = join(processRoot, "validators/catalog.json");
  const validatorCount = existsSync(catalogPath) ? (readJson(catalogPath).validators?.length ?? 0) : 0;
  const interfaceCommandCount = readCommands(processRoot).length;
  const schemaCount = Object.keys(contract.schemas).length;
  const globalFlagCount = Object.keys(contract.global_flags).length;
  const ruleCount = constitutionRuleCount(processRoot);

  return {
    "process-counts": [
      `- **Completion validators:** ${validatorCount} executable predicates (\`validators/catalog.json\`)`,
      `- **Registered CLI commands:** ${allCommands.length} commands (\`${approvedCommands.length}\` reading \`--approved-by\`), ${globalFlagCount} global flags, and ${schemaCount} JSON Schemas (\`manifests/contract.json\`)`,
      `- **Interface surfaces:** ${interfaceCommandCount} command interface docs rendered across ${SURFACES.length} client surfaces and ${AGENT_SURFACES.length} agent surfaces (\`interfaces/commands/\`, \`lib/surfaces.mjs\`)`,
      `- **Constitution:** ${ruleCount} ratified rules (\`constitution.md\`)`,
    ],
    "human-authority": [
      `Generated from \`manifests/contract.json\` (\`${approvedCommands.length}\` commands reading \`--approved-by\`):`,
      "",
      ...approvedCommands.map((name) => `- \`${name}\``),
    ],
    "command-inventory": [
      `Generated from \`manifests/contract.json\` (\`${allCommands.length}\` registered commands):`,
      "",
      "| Command | Command-specific flags |",
      "| --- | --- |",
      ...allCommands.map((name) => {
        const flags = Object.keys(contract.commands[name]?.flags || {}).sort();
        const summary = flags.length ? flags.map((flag) => `\`--${flag}\``).join(", ") : "(none)";
        return `| \`${name}\` | ${summary} |`;
      }),
    ],
  };
}

// governs: B-b04dbc21
function resolveDocTargets(processRoot, installRoot) {
  if (!installRoot || repoKind(installRoot).kind !== "process_source") return { active: false, invalidRoot: null, targets: [] };
  const resolvedInstall = realOrResolved(installRoot);
  const declaredRel = repoKind(installRoot).process_source;
  const declared = realOrResolved(resolve(resolvedInstall, declaredRel));
  if (!withinRoot(resolvedInstall, declared)) return { active: true, invalidRoot: declaredRel, targets: [] };
  const inTree = isWithin(installRoot, processRoot);
  if (!inTree && !existsSync(declared)) return { active: false, invalidRoot: null, targets: [] };
  const docRoot = inTree ? realOrResolved(processRoot) : declared;
  const prefix = posixRelative(resolvedInstall, docRoot);
  return {
    active: true,
    invalidRoot: null,
    targets: DOC_SURFACE_SPECS.map((spec) => ({
      path: prefix ? `${prefix}/${spec.rel}` : spec.rel,
      fullPath: join(docRoot, spec.rel),
      markers: spec.markers,
    })),
  };
}

// governs: B-b04dbc21
function replaceDocMarkers(text, specMarkers, blocks, relPath) {
  const normalized = lf(text);
  const lines = normalized.split("\n");
  const expected = new Set(specMarkers);
  const pairs = new Map();
  let open = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!DOC_MARKER_MENTION.test(line)) continue;
    const match = DOC_MARKER_LINE.exec(line);
    if (!match) {
      return {
        ok: false, reason: "marker_invalid",
        message: `${relPath}:${i + 1} holds a malformed doc-surface marker`,
        details: { path: relPath, line: i + 1 },
      };
    }
    const [, name, kind] = match;
    if (!expected.has(name)) {
      return {
        ok: false, reason: "marker_invalid",
        message: `${relPath}:${i + 1} names unrecognized doc-surface marker ${name}`,
        details: { path: relPath, line: i + 1, marker: name },
      };
    }
    if (kind === "start") {
      if (open !== null) {
        return {
          ok: false, reason: "marker_invalid",
          message: `${relPath}:${i + 1} nests ${name} inside open ${open.name}`,
          details: { path: relPath, line: i + 1, marker: name, open: open.name },
        };
      }
      if (pairs.has(name)) {
        return {
          ok: false, reason: "marker_invalid",
          message: `${relPath}:${i + 1} duplicates doc-surface marker ${name}`,
          details: { path: relPath, line: i + 1, marker: name },
        };
      }
      open = { name, startLine: i };
    } else {
      if (open === null) {
        return {
          ok: false, reason: "marker_invalid",
          message: `${relPath}:${i + 1} has unexpected end marker for ${name}`,
          details: { path: relPath, line: i + 1, marker: name },
        };
      }
      if (open.name !== name) {
        return {
          ok: false, reason: "marker_invalid",
          message: `${relPath}:${i + 1} closes ${name} while ${open.name} is open`,
          details: { path: relPath, line: i + 1, marker: name, open: open.name },
        };
      }
      pairs.set(name, { startLine: open.startLine, endLine: i });
      open = null;
    }
  }

  if (open !== null) {
    return {
      ok: false, reason: "marker_invalid",
      message: `${relPath}:${open.startLine + 1} leaves doc-surface marker ${open.name} unclosed`,
      details: { path: relPath, line: open.startLine + 1, marker: open.name },
    };
  }
  for (const name of specMarkers) {
    if (!pairs.has(name)) {
      return {
        ok: false, reason: "marker_invalid",
        message: `${relPath} is missing doc-surface marker ${name}`,
        details: { path: relPath, marker: name },
      };
    }
  }

  const sorted = [...pairs.entries()].sort((a, b) => a[1].startLine - b[1].startLine);
  const out = [];
  let cursor = 0;
  for (const [name, span] of sorted) {
    out.push(...lines.slice(cursor, span.startLine + 1));
    out.push(...blocks[name]);
    cursor = span.endLine;
  }
  out.push(...lines.slice(cursor));
  return { ok: true, content: out.join("\n"), actual: normalized };
}

/**
 * Generated documentation surfaces for `process_source` checkouts only, as
 * install-root-relative path -> content. Refuses `doc_surface_marker_invalid`
 * if any target file is missing or its markers are missing, duplicate, reversed,
 * nested, malformed, or unrecognized.
 */
// governs: B-b04dbc21
export function renderDocSurfaces(processRoot, installRoot = null) {
  const resolved = resolveDocTargets(processRoot, installRoot);
  if (!resolved.active) return {};
  if (resolved.invalidRoot !== null) {
    fail("doc_surface_marker_invalid", `process_source path ${resolved.invalidRoot} escapes install root`, {
      path: resolved.invalidRoot, reason: "marker_invalid",
    });
  }
  const blocks = docSurfaceBlocks(processRoot);
  const files = {};
  for (const target of resolved.targets) {
    if (!existsSync(target.fullPath)) {
      fail("doc_surface_marker_invalid", `${target.path} is missing`, { path: target.path, reason: "missing" });
    }
    const result = replaceDocMarkers(readSource(target.fullPath), target.markers, blocks, target.path);
    if (!result.ok) fail("doc_surface_marker_invalid", result.message, result.details);
    files[target.path] = result.content;
  }
  return files;
}

/**
 * Install-root-relative doc-surface paths active for this repository kind,
 * without parsing markers (used by `surfaces check` counts even on invalid markers).
 */
// governs: B-b04dbc21
export function docSurfacePaths(processRoot, installRoot = null) {
  const resolved = resolveDocTargets(processRoot, installRoot);
  return resolved.active && resolved.invalidRoot === null ? resolved.targets.map((target) => target.path) : [];
}

/**
 * Doc-surface drift in `process_source` checkouts: `{ path, reason }` with
 * reason `missing`, `marker_invalid`, or `stale`. Returns `[]` outside `process_source`.
 */
// governs: B-b04dbc21
export function docSurfaceDrift(processRoot, installRoot = null) {
  const resolved = resolveDocTargets(processRoot, installRoot);
  if (!resolved.active) return [];
  if (resolved.invalidRoot !== null) return [{ path: resolved.invalidRoot, reason: "marker_invalid" }];
  const blocks = docSurfaceBlocks(processRoot);
  const drift = [];
  for (const target of resolved.targets) {
    if (!existsSync(target.fullPath)) {
      drift.push({ path: target.path, reason: "missing" });
      continue;
    }
    const result = replaceDocMarkers(readSource(target.fullPath), target.markers, blocks, target.path);
    if (!result.ok) {
      drift.push({ path: target.path, reason: "marker_invalid" });
      continue;
    }
    if (result.actual !== result.content) drift.push({ path: target.path, reason: "stale" });
  }
  return drift;
}

// governs: B-3a00dac8
const RETIRED_SKILLS_REL = "manifests/retired-skills.json";
// governs: B-3a00dac8
const RETIRED_SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,49}$/;

/**
 * Validate a `retired-skills.json` manifest against the active command and
 * shipped-agent sets so retired-skill pruning operates strictly on a closed,
 * disjoint allowlist of former GDD command skill slugs.
 */
// governs: B-3a00dac8
export function parseRetiredSkillsManifest(rawText, { activeCommands = [], activeAgents = [], source = RETIRED_SKILLS_REL } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    fail("retired_skills_invalid", `${source} is not readable JSON: ${error.message}`, { path: source });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail("retired_skills_invalid", `${source} must be a JSON object`, { path: source });
  }
  const allowedKeys = new Set(["schema_version", "retired"]);
  for (const key of Object.keys(parsed)) {
    if (!allowedKeys.has(key)) {
      fail("retired_skills_invalid", `${source} contains unknown key "${key}"`, { path: source, key });
    }
  }
  if (parsed.schema_version !== "1.0") {
    fail("retired_skills_invalid", `${source} schema_version must be "1.0"`, { path: source, schema_version: parsed.schema_version ?? null });
  }
  if (!Array.isArray(parsed.retired)) {
    fail("retired_skills_invalid", `${source} "retired" must be an array`, { path: source });
  }
  const active = new Set([...activeCommands, ...activeAgents]);
  const seen = new Set();
  for (const entry of parsed.retired) {
    if (typeof entry !== "string" || !RETIRED_SKILL_NAME.test(entry)) {
      fail("retired_skills_invalid", `${source} has invalid retired skill slug "${String(entry)}"`, { path: source, entry });
    }
    if (seen.has(entry)) {
      fail("retired_skills_invalid", `${source} lists duplicate retired skill "${entry}"`, { path: source, entry });
    }
    if (active.has(entry)) {
      fail("retired_skills_invalid", `${source} cannot retire active command or agent "${entry}"`, { path: source, entry });
    }
    seen.add(entry);
  }
  return [...parsed.retired];
}

/** Read and validate `manifests/retired-skills.json` from a process root (absent = no-op `[]`). */
// governs: B-3a00dac8
export function readRetiredSkills(processRoot, { activeCommands = [], activeAgents = [] } = {}) {
  const path = join(processRoot, RETIRED_SKILLS_REL);
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    fail("retired_skills_invalid", `${path} is not readable: ${error.message}`, { path });
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail("retired_skills_invalid", `${path} must be a regular file`, { path });
  }
  let rawText;
  try {
    rawText = readSource(path);
  } catch (error) {
    fail("retired_skills_invalid", `${path} is not readable: ${error.message}`, { path });
  }
  return parseRetiredSkillsManifest(rawText, { activeCommands, activeAgents, source: path });
}

/**
 * Extract `retired` slugs, active commands, and active agents strictly from an
 * assembled or archive `files` map (used by `gdd install --from <zip>`).
 */
// governs: B-3a00dac8
export function retiredSkillsFromBundle(files) {
  let manifestText = null;
  const activeCommands = [];
  const activeAgents = [];
  const cmdPrefix = ".gdd-controller/interfaces/commands/";
  const agentPrefix = ".gdd-controller/agents/";
  for (const [rawPath, bytes] of Object.entries(files || {})) {
    const rel = String(rawPath).replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
    if (rel === `.gdd-controller/${RETIRED_SKILLS_REL}`) {
      manifestText = Buffer.isBuffer(bytes) ? bytes.toString("utf8") : String(bytes);
    } else if (rel.startsWith(cmdPrefix) && rel.endsWith(".md") && !rel.slice(cmdPrefix.length).includes("/")) {
      const text = lf(Buffer.isBuffer(bytes) ? bytes.toString("utf8") : String(bytes));
      const { front } = splitFrontmatter(text);
      if (front.name) activeCommands.push(front.name);
    } else if (rel.startsWith(agentPrefix) && rel.endsWith(".md") && !rel.slice(agentPrefix.length).includes("/")) {
      activeAgents.push(rel.slice(agentPrefix.length, -3));
    }
  }
  if (manifestText === null) return [];
  return parseRetiredSkillsManifest(manifestText, {
    activeCommands,
    activeAgents,
    source: `.gdd-controller/${RETIRED_SKILLS_REL}`,
  });
}

// governs: B-3a00dac8
function retiredSkillCandidates(name) {
  const candidates = [];
  for (const surface of SURFACES) {
    if (surface.format === "skill") {
      candidates.push({
        rel: `${surface.commands}/${name}/SKILL.md`,
        marker: PROCESS_DESIGNER_COMMENT_MD,
        cleanupDirs: [`${surface.commands}/${name}`],
      });
      if (surface.assets) {
        candidates.push({
          rel: `${surface.commands}/${name}/agents/openai.yaml`,
          marker: PROCESS_DESIGNER_COMMENT_YAML,
          cleanupDirs: [`${surface.commands}/${name}/agents`, `${surface.commands}/${name}`],
        });
      }
    } else if (surface.format === "command") {
      candidates.push({ rel: `${surface.commands}/${name}.md`, marker: PROCESS_DESIGNER_COMMENT_MD, cleanupDirs: [] });
    } else {
      candidates.push({ rel: `${surface.commands}/${name}.prompt.md`, marker: PROCESS_DESIGNER_COMMENT_MD, cleanupDirs: [] });
    }
  }
  return candidates;
}

/**
 * Phase 1: validate every retired candidate across `SURFACES` for lexical
 * containment and absence of symlinks below `installRoot`, then classify existing
 * files by managed designer attribution (`pruned` vs `skipped_unmanaged`) before
 * deleting anything on disk.
 */
// governs: B-3a00dac8
export function planRetiredSkillPrune(installRoot, retiredNames, refusalCode = "path_escape") {
  if (refusalCode !== "path_escape" && refusalCode !== "unsafe_archive_path") {
    fail("invalid_value", `unsupported retired-skill prune refusalCode: ${String(refusalCode)}`, { refusal_code: refusalCode });
  }
  if (!retiredNames?.length) return { toDelete: [], pruned: [], skipped_unmanaged: [] };
  const root = resolve(installRoot);
  const toDelete = [];
  const pruned = new Set();
  const skipped = new Set();
  for (const name of retiredNames) {
    for (const candidate of retiredSkillCandidates(name)) {
      const parts = candidate.rel.split("/").filter(Boolean);
      const dest = resolve(root, ...parts);
      if (!withinRoot(root, dest)) {
        fail(refusalCode, `retired skill path escapes the install root: ${candidate.rel}`, { path: candidate.rel });
      }
      let cur = root;
      let leafStat = null;
      for (let i = 0; i < parts.length; i += 1) {
        cur = join(cur, parts[i]);
        let stat;
        try {
          stat = lstatSync(cur);
        } catch (error) {
          if (error?.code === "ENOENT" || error?.code === "ENOTDIR") break;
          throw error;
        }
        if (stat.isSymbolicLink()) {
          fail(refusalCode, `retired skill path passes through a symlink inside the install root: ${candidate.rel}`, {
            path: candidate.rel,
            link: cur,
          });
        }
        if (i === parts.length - 1) leafStat = stat;
      }
      if (!leafStat) continue;
      if (!leafStat.isFile()) {
        skipped.add(candidate.rel);
        continue;
      }
      const text = readFileSync(dest, "utf8");
      if (text.includes(candidate.marker)) {
        toDelete.push({ ...candidate, fullPath: dest });
        pruned.add(candidate.rel);
      } else {
        skipped.add(candidate.rel);
      }
    }
  }
  return { toDelete, pruned: [...pruned].sort(), skipped_unmanaged: [...skipped].sort() };
}

/** Phase 2: remove verified managed retired files and now-empty `agents/` and `<name>/` directories. */
// governs: B-3a00dac8
export function executeRetiredSkillPrune(installRoot, plan, { dryRun = false } = {}) {
  if (!dryRun && plan?.toDelete?.length) {
    const root = resolve(installRoot);
    const cleanupDirs = new Set();
    for (const item of plan.toDelete) {
      rmSync(item.fullPath, { force: true });
      for (const dir of item.cleanupDirs || []) cleanupDirs.add(dir);
    }
    const deepestFirst = [...cleanupDirs].sort((left, right) => right.split("/").length - left.split("/").length);
    for (const relDir of deepestFirst) {
      const fullDir = resolve(root, relDir);
      let stat;
      try { stat = lstatSync(fullDir); } catch { continue; }
      if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
      if (readdirSync(fullDir).length === 0) rmdirSync(fullDir);
    }
  }
  return { pruned: plan?.pruned ?? [], skipped_unmanaged: plan?.skipped_unmanaged ?? [] };
}
