// Process designer: Rodney Willis
// The model ladder: five roles, each an ordered list of provider/model/
// reasoning rungs, in `.gdd/models.json`. This file holds the default table
// -- the only place under `.gdd-controller/` (outside tests and fixtures)
// that names a model -- and the readers and writers of the ladder. A script
// or policy document names a role and asks `gdd models resolve`; it never
// names a model itself.
import { join, posix, win32 } from "node:path";
import { spawnSync } from "node:child_process";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { existsSync, fail, paths, readJson, writeJsonAtomic } from "./core.mjs";
import { createPlatformAdapter, hostPlatformAdapter, resolveAdapterOption, resolvePlatformAdapter } from "./platform.mjs";
import { DEFAULT_PATHEXT as WIN32_DEFAULT_PATHEXT, regularFile, winEnvLookup, winPathEntries, winPathextExtensions } from "./platform-win32.mjs";
import { validateAgainst } from "./schema.mjs";
import { roleFor } from "./transitions.mjs";

// governs: none
export const MODELS_SCHEMA = "models.schema.json";

// governs: B-afe7a66c, B-c304a7db
export const ROLES = ["tasker", "coder", "planner", "advisor", "certifier"];

/** Requested sandbox per role: every role but the coder reads only. */
// governs: B-9eb0f797, B-afe7a66c
export const ROLE_SANDBOX = Object.freeze({
  tasker: "read-only", coder: "workspace-write", planner: "read-only", advisor: "read-only", certifier: "read-only",
});

// The built-in hosted providers: each is a CLI that reaches its own service,
// launched by rung.sh's own invocation. Any other hosted provider is
// described in models.json (`providers`) and launched from its description.
// governs: B-afe7a66c, B-c304a7db
export const PROVIDERS = ["codex", "claude", "grok", "gemini", "copilot"];

// The executable a built-in provider's CLI is, when it is not the provider's
// own name: gemini is Antigravity's `agy`.
// governs: B-c304a7db
const PROVIDER_EXECUTABLES = Object.freeze({ gemini: "agy" });

// The provider of a rung served from an endpoint the person names.
// governs: B-afe7a66c, B-c304a7db
export const SERVED_PROVIDER = "served";

// The served rung's older first word, still read as a served rung, so every
// ladder committed before `served` existed resolves unchanged.
// governs: B-afe7a66c, B-c304a7db
export const LOCAL_PROVIDER = "local";

// The first words a served rung may be written with: never a provider name.
// governs: B-afe7a66c, B-c6d58b95
export const SERVED_PROVIDERS = Object.freeze([SERVED_PROVIDER, LOCAL_PROVIDER]);

/** Whether a rung is served from an endpoint: provider `served` or its alias `local`. */
// governs: B-afe7a66c, B-c304a7db
export function isServedRung(item) {
  return SERVED_PROVIDERS.includes(item?.provider);
}

/**
 * A local rung's wire format and the hosted CLI that speaks it, pointed at
 * the rung's endpoint: the harness a local rung names by its format alone.
 */
// governs: B-afe7a66c, B-c304a7db
export const SERVED_HARNESS = Object.freeze({ openai: "codex", anthropic: "claude" });

// governs: B-afe7a66c
export const SERVED_FORMATS = Object.keys(SERVED_HARNESS);

/**
 * The harnesses a served rung may name, each with the wire formats it can be
 * pointed at: the closed set of harness and format pairs. grok and every
 * described provider are absent, since nothing points them at an endpoint.
 */
// governs: B-afe7a66c, B-c304a7db
export const SERVED_PAIRS = Object.freeze({ codex: ["openai"], claude: ["anthropic"], copilot: ["openai", "anthropic"] });

// Where an endpoint lists its models, after its base URL, when a served rung names no probe.
// governs: B-48b0a351
export const DEFAULT_PROBE = Object.freeze({ openai: "/models", anthropic: "/v1/models" });

// A served rung's probe: a path with no query or fragment, or `none` to skip it.
// governs: B-afe7a66c
export const PROBE_PATH_PATTERN = /^\/[^?#\s]*$/;

// The keys of the served --rung form, required first. `local` keeps its
// older keys: its harness is its format's, and it probes the default path.
// governs: B-afe7a66c
const SERVED_REQUIRED = ["harness", "model", "format", "endpoint"];
// governs: B-afe7a66c
const SERVED_OPTIONAL = ["reasoning", "api_key_env", "probe"];
// governs: B-afe7a66c
const LOCAL_REQUIRED = ["model", "format", "endpoint"];
// governs: B-afe7a66c
const LOCAL_OPTIONAL = ["reasoning", "api_key_env"];

/** The harness that runs a served rung: the one it names, or a local rung's format's. */
// governs: B-c304a7db, B-48b0a351
export function servedHarness(item) {
  return item.harness ?? SERVED_HARNESS[item.format];
}

// Names no described provider may take: the built-ins and the served rung's first words.
// governs: B-afe7a66c, B-c6d58b95
const RESERVED_PROVIDER_NAMES = Object.freeze([...PROVIDERS, ...SERVED_PROVIDERS]);

// An environment variable's name; a served rung names where its key is, never the key.
// governs: B-afe7a66c
export const API_KEY_ENV_PATTERN = /^[A-Z_][A-Z0-9_]*$/;

// Usage records keep this set. The ladder accepts the wider list below.
// governs: B-afe7a66c
export const REASONING_LEVELS = ["low", "medium", "high", "xhigh"];

// Claude documents low, medium, high, xhigh, and max. Codex documents
// none, minimal, low, medium, high, and xhigh. Grok documents low, medium,
// high, and xhigh. The dropdown and models set share this list.
// governs: B-afe7a66c
export const MODEL_REASONING_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

// A built-in provider whose CLI takes fewer levels than the ladder does:
// `agy --effort` takes low, medium, high, xhigh and max, and nothing else.
// The schema's hosted_rung states the same closed set.
// governs: B-afe7a66c
export const PROVIDER_REASONING_LEVELS = Object.freeze({ gemini: Object.freeze(["low", "medium", "high", "xhigh", "max"]) });

/** The reasoning levels a hosted rung of this provider may name. */
// governs: B-afe7a66c
export function reasoningLevelsFor(provider) {
  return Object.hasOwn(PROVIDER_REASONING_LEVELS, provider) ? PROVIDER_REASONING_LEVELS[provider] : MODEL_REASONING_LEVELS;
}

/**
 * A model id as the provider CLIs and hosting providers spell them: letters,
 * digits and . _ : / + - @, leading with a letter, digit or @ (Cloudflare's
 * `@cf/...`). No shell metacharacter, quote, space or `=` is admitted. The
 * same grammar the schema states; the bundled certify.sh reads the id back
 * from the controller's JSON with bash alone, and this is what keeps that
 * read exact.
 */
// governs: B-afe7a66c
export const MODEL_ID_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9._:/+@-]*$/;

// A described provider's name: lowercase words, never a built-in's, `served` or `local`.
// governs: B-afe7a66c
export const PROVIDER_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;

// The executable a description launches: a bare name, looked up on PATH.
// governs: B-afe7a66c
const PROVIDER_COMMAND_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

// The protocols a described provider may use; omitted defaults to "cli".
// governs: B-afe7a66c, B-c6d58b95
export const PROVIDER_PROTOCOLS = ["cli", "acp"];

// The session readers a CLI description may name for its transcripts.
// governs: B-afe7a66c
export const USAGE_READERS = ["claude", "codex", "grok", "none"];

// The usage modes an ACP description may name (direct ACP sidecars, a named transcript reader, or none).
// governs: B-afe7a66c, B-c6d58b95
export const ACP_USAGE_READERS = ["acp", "claude", "codex", "grok", "gemini", "none"];

// Closed permission policies for protocol: "acp" provider descriptions.
// governs: B-afe7a66c, B-c6d58b95
export const ACP_READ_ONLY_PERMISSIONS = ["plan", "deny-all"];
// governs: B-afe7a66c, B-c6d58b95
export const ACP_WORKSPACE_WRITE_PERMISSIONS = ["accept-edits", "allow-all"];
// governs: B-afe7a66c, B-c6d58b95
const ACP_DESCRIPTION_REQUIRED = ["protocol", "command", "permissions", "usage"];
// governs: B-afe7a66c, B-c6d58b95
const ACP_DESCRIPTION_OPTIONAL = ["args", "config_options", "api_key_env"];
// governs: B-afe7a66c, B-c6d58b95
export const ACP_CONFIG_OPTION_KEYS = ["model", "reasoning", "mode"];

// governs: B-afe7a66c
const DESCRIPTION_KEYS = ["command", "launch", "permissions", "reasoning", "usage"];
// governs: B-afe7a66c
const PERMISSION_FORMS = ["read_only", "workspace_write"];
// A description's optional fields for CLI descriptions, absent unless named.
// governs: B-c6d58b95
const DESCRIPTION_OPTIONAL = ["api_key_env"];

// Placeholders replaced inside a word, and those that stand for a whole
// list of words: the rung's reasoning words and the role's permission words.
// governs: B-afe7a66c
const WORD_PLACEHOLDERS = ["{model}", "{workspace}", "{prompt}"];
// The name of the description's key variable, never its value; supplied in
// launch words only, and only when the description names api_key_env.
// governs: B-c6d58b95
const KEY_PLACEHOLDER = "{api_key_env}";
// governs: B-afe7a66c
const LIST_PLACEHOLDERS = ["{reasoning}", "{permissions}"];

// governs: none
const rung = (provider, model, reasoning) => ({ provider, model, reasoning });

/**
 * The default ladder `gdd init` seeds: a claude primary, a grok fallback,
 * a gemini fallback, then a copilot rung whose model id mirrors the
 * primary. Changing who fills a role is a trust decision, made through
 * `gdd models set --approved-by`, never by editing this table in an adopter.
 */
// governs: B-afe7a66c
export const DEFAULT_LADDER = Object.freeze({
  tasker: [rung("claude", "sonnet", "low"), rung("grok", "grok-4.6", "low"), rung("gemini", "gemini-3.8-flash-low", "low"), rung("copilot", "sonnet", "low")],
  coder: [rung("claude", "sonnet", "high"), rung("grok", "grok-4.6", "high"), rung("gemini", "gemini-4-neon-high", "high"), rung("copilot", "sonnet", "high")],
  planner: [rung("claude", "claude-opus-5-5", "high"), rung("grok", "grok-4.6", "high"), rung("gemini", "gemini-4-neon-medium", "medium"), rung("copilot", "claude-opus-5-5", "medium")],
  advisor: [rung("claude", "claude-opus-5-5", "high"), rung("grok", "grok-4.6", "xhigh"), rung("gemini", "gemini-4-neon-high", "high"), rung("copilot", "claude-opus-5-5", "medium")],
  certifier: [rung("claude", "claude-opus-5-5", "low"), rung("grok", "grok-4.6", "high"), rung("gemini", "gemini-4-neon-high", "high"), rung("copilot", "claude-opus-5-5", "high")],
});

// governs: B-afe7a66c
export function defaultModels() {
  return {
    schema_version: "1.0",
    roles: Object.fromEntries(ROLES.map((role) => [role, DEFAULT_LADDER[role].map((item) => ({ ...item }))])),
  };
}

/** Write the default ladder when the workspace has none; never overwrite one. */
// governs: B-afe7a66c, B-ae82333e
export function seedModels(workspace) {
  const path = paths.models(workspace);
  if (existsSync(path)) return false;
  writeJsonAtomic(path, defaultModels());
  return true;
}

/** The ladder, or `models_unconfigured` when the workspace has no file. */
// governs: B-c304a7db, B-d136f9bd
export function readModels(processRoot, workspace) {
  const path = paths.models(workspace);
  if (!existsSync(path)) {
    fail("models_unconfigured", "no model ladder is configured; run `gdd init` to seed the default, or `gdd models set --role R --rung 'provider model reasoning' --approved-by WHO`", { path: paths.models("."), roles: ROLES });
  }
  let models;
  try {
    models = readJson(path);
  } catch (error) {
    fail("malformed_models", `.gdd/models.json is not readable JSON: ${error.message}`, { path: paths.models(".") });
  }
  return checkModels(processRoot, models);
}

/**
 * A ladder document held to the schema and to what the schema cannot see,
 * or `malformed_models`: read back by `readModels`, and checked by `models
 * set` before it writes, so a write never leaves a file the next read refuses.
 */
// governs: B-c304a7db, B-d136f9bd, B-ae82333e
export function checkModels(processRoot, models) {
  const errors = validateAgainst(processRoot, MODELS_SCHEMA, models, "models.json");
  if (errors.length) fail("malformed_models", `.gdd/models.json does not match ${MODELS_SCHEMA}`, { errors });
  // The schema cannot see that an index names a rung of its own role's
  // ladder; a rotation pointing past the ladder would start a round nowhere.
  for (const [role, rotate] of Object.entries(models.rotate || {})) {
    const beyond = rotate.filter((index) => index >= models.roles[role].length);
    if (beyond.length) {
      fail("malformed_models", `.gdd/models.json rotate.${role} names rung ${beyond.join(", ")}, beyond the ${models.roles[role].length}-rung ${role} ladder`, { role, rotate, rungs: models.roles[role].length });
    }
  }
  const misplaced = providerPlacementErrors(models);
  if (misplaced.length) fail("malformed_models", `.gdd/models.json ${misplaced[0]}`, { errors: misplaced });
  return models;
}

/**
 * What the schema cannot see about providers: a described name that is a
 * built-in's, `served` or `local`, or not a provider name, a hosted rung naming a
 * provider neither built in nor described, a described provider whose
 * read_only is null on a read-only role, and a described provider on the
 * certifier ladder with no read_only words: certify.sh runs it with exactly
 * those words, so an empty list would leave nothing keeping it read-only.
 */
// governs: B-afe7a66c, B-c6d58b95
export function providerPlacementErrors(models) {
  const described = models.providers || {};
  const errors = [];
  for (const name of Object.keys(described)) {
    if (!PROVIDER_NAME_PATTERN.test(name) || RESERVED_PROVIDER_NAMES.includes(name)) {
      errors.push(`providers.${name} is not a describable provider name: lowercase letters, digits and dashes, never ${RESERVED_PROVIDER_NAMES.join(", ")}`);
    }
  }
  for (const role of ROLES) {
    (models.roles?.[role] || []).forEach((item, index) => {
      if (isServedRung(item) || PROVIDERS.includes(item.provider)) return;
      const at = `roles.${role}[${index}]`;
      const description = Object.hasOwn(described, item.provider) ? described[item.provider] : null;
      if (!description) errors.push(`${at} names provider ${item.provider}, which is neither built in (${PROVIDERS.join(", ")}) nor described`);
      else if (role === "certifier" && (description.protocol === "acp" ? description.permissions.read_only === null : !description.permissions.read_only?.length)) {
        errors.push(`${at} names described provider ${item.provider}, whose permissions.read_only ${description.permissions.read_only === null ? "is null" : "words are empty"}; a described certifier requires a non-null read_only policy`);
      } else if (ROLE_SANDBOX[role] === "read-only" && description.permissions.read_only === null) {
        errors.push(`${at} names provider ${item.provider}, whose read_only is null, on read-only role ${role}`);
      }
    });
  }
  return errors;
}

/** A ladder about to be written, refused `invalid_value` when a provider is misplaced. */
// governs: B-afe7a66c, B-c6d58b95
export function requireProviderPlacements(models) {
  const misplaced = providerPlacementErrors(models);
  if (misplaced.length) fail("invalid_value", misplaced[0], { errors: misplaced });
  return models;
}

/**
 * A provider description as given to `models provider add` -> `{ name,
 * description }`, the description as stored under `providers.<name>`. The
 * form is closed: name, command, launch, permissions { read_only,
 * workspace_write }, reasoning (each of the seven levels) and usage, and
 * optionally api_key_env, the name of the environment variable holding the
 * provider's key; nothing else. launch is the words after command; {model},
 * {workspace} and {prompt} are replaced inside a word, as is {api_key_env}
 * when the description names one, and {reasoning} and {permissions}
 * stand alone for the rung's reasoning words and the role's permission
 * words. launch must name {model}, {prompt} and {permissions}. Permission
 * and reasoning words may name only {model} and {workspace}. read_only null
 * means the provider cannot hold a read-only role. Anything else -- an
 * unknown field, a missing one, a placeholder the controller does not
 * supply there, a word holding NUL -- is `invalid_value` naming the field.
 */
// governs: B-c6d58b95, B-afe7a66c
export function parseProviderDescription(value) {
  const refuse = (field, why) => fail("invalid_value", `provider description ${field || "file"} ${why}`, {
    field, protocols: PROVIDER_PROTOCOLS, keys: ["name", ...DESCRIPTION_KEYS], optional: DESCRIPTION_OPTIONAL, permissions: PERMISSION_FORMS, reasoning: MODEL_REASONING_LEVELS,
    placeholders: [...WORD_PLACEHOLDERS, KEY_PLACEHOLDER, ...LIST_PLACEHOLDERS], usage: USAGE_READERS, acp_usage: ACP_USAGE_READERS,
  });
  const isObject = (item) => item !== null && typeof item === "object" && !Array.isArray(item);
  const exactKeys = (item, field, keys, optional = []) => {
    if (!isObject(item)) refuse(field, "must be a JSON object");
    for (const key of Object.keys(item)) if (!keys.includes(key) && !optional.includes(key)) refuse(field ? `${field}.${key}` : key, `is not a field here; fields are ${[...keys, ...optional].join(", ")}`);
    for (const key of keys) if (!Object.hasOwn(item, key)) refuse(field ? `${field}.${key}` : key, "is required");
  };
  const words = (field, list, placeholders) => {
    if (!Array.isArray(list) || !list.every((word) => typeof word === "string")) refuse(field, "must be a list of strings");
    for (const word of list) {
      if (word.includes("\0")) refuse(field, "holds a NUL character");
      if (placeholders.includes(word) && LIST_PLACEHOLDERS.includes(word)) continue;
      for (const [token] of word.matchAll(/\{[^{}]*\}/g)) {
        if (!placeholders.includes(token) || LIST_PLACEHOLDERS.includes(token)) {
          refuse(field, `names ${token}, which the controller does not supply there; ${field === "launch" ? `launch takes ${WORD_PLACEHOLDERS.join(", ")} inside a word, ${KEY_PLACEHOLDER} too when the description names api_key_env, and ${LIST_PLACEHOLDERS.join(", ")} as a whole word` : "permission and reasoning words take {model} and {workspace}"}`);
        }
      }
    }
    return [...list];
  };
  if (!isObject(value)) refuse("", "must be a JSON object");
  const hasProtocol = Object.hasOwn(value, "protocol");
  const protocol = hasProtocol ? value.protocol : "cli";
  if (typeof protocol !== "string" || !PROVIDER_PROTOCOLS.includes(protocol)) {
    refuse("protocol", `must be one of ${PROVIDER_PROTOCOLS.join("|")}`);
  }
  if (protocol === "acp") {
    exactKeys(value, "", ["name", ...ACP_DESCRIPTION_REQUIRED], ACP_DESCRIPTION_OPTIONAL);
    const { name, command, usage } = value;
    const keyed = Object.hasOwn(value, "api_key_env");
    if (keyed && (typeof value.api_key_env !== "string" || !API_KEY_ENV_PATTERN.test(value.api_key_env))) {
      refuse("api_key_env", `must be an environment variable name matching ${API_KEY_ENV_PATTERN}; only the name is stored, never the key`);
    }
    if (typeof name !== "string" || !PROVIDER_NAME_PATTERN.test(name) || RESERVED_PROVIDER_NAMES.includes(name)) {
      refuse("name", `must match ${PROVIDER_NAME_PATTERN} and not be ${RESERVED_PROVIDER_NAMES.join(", ")}`);
    }
    if (typeof command !== "string" || !PROVIDER_COMMAND_PATTERN.test(command)) {
      refuse("command", `must be an executable name matching ${PROVIDER_COMMAND_PATTERN}, looked up on PATH`);
    }
    let args;
    if (Object.hasOwn(value, "args")) {
      if (!Array.isArray(value.args) || !value.args.every((item) => typeof item === "string" && item.length > 0 && !/[\0\r\n]/.test(item))) {
        refuse("args", "must be a list of non-empty strings without NUL or newline characters");
      }
      args = [...value.args];
    }
    exactKeys(value.permissions, "permissions", PERMISSION_FORMS);
    const ro = value.permissions.read_only;
    if (ro !== null && (typeof ro !== "string" || !ACP_READ_ONLY_PERMISSIONS.includes(ro))) {
      refuse("permissions.read_only", `must be null or one of ${ACP_READ_ONLY_PERMISSIONS.join("|")}`);
    }
    const ww = value.permissions.workspace_write;
    if (typeof ww !== "string" || !ACP_WORKSPACE_WRITE_PERMISSIONS.includes(ww)) {
      refuse("permissions.workspace_write", `must be one of ${ACP_WORKSPACE_WRITE_PERMISSIONS.join("|")}`);
    }
    let configOptions;
    if (Object.hasOwn(value, "config_options")) {
      exactKeys(value.config_options, "config_options", [], ACP_CONFIG_OPTION_KEYS);
      configOptions = {};
      for (const key of ACP_CONFIG_OPTION_KEYS) {
        if (!Object.hasOwn(value.config_options, key)) continue;
        const val = value.config_options[key];
        if (val !== null && (typeof val !== "string" || val.length === 0 || /[\0\r\n]/.test(val))) {
          refuse(`config_options.${key}`, "must be a non-empty string without NUL or newline characters, or null");
        }
        configOptions[key] = val;
      }
    }
    if (!ACP_USAGE_READERS.includes(usage)) refuse("usage", `must be one of ${ACP_USAGE_READERS.join("|")}`);
    return {
      name,
      description: {
        protocol: "acp",
        command,
        ...(args !== undefined ? { args } : {}),
        permissions: { read_only: ro, workspace_write: ww },
        ...(configOptions !== undefined ? { config_options: configOptions } : {}),
        usage,
        ...(keyed ? { api_key_env: value.api_key_env } : {}),
      },
    };
  }
  exactKeys(value, "", ["name", ...DESCRIPTION_KEYS], ["protocol", ...DESCRIPTION_OPTIONAL]);
  const { name, command, usage } = value;
  const keyed = Object.hasOwn(value, "api_key_env");
  if (keyed && (typeof value.api_key_env !== "string" || !API_KEY_ENV_PATTERN.test(value.api_key_env))) {
    refuse("api_key_env", `must be an environment variable name matching ${API_KEY_ENV_PATTERN}; only the name is stored, never the key`);
  }
  if (typeof name !== "string" || !PROVIDER_NAME_PATTERN.test(name) || RESERVED_PROVIDER_NAMES.includes(name)) {
    refuse("name", `must match ${PROVIDER_NAME_PATTERN} and not be ${RESERVED_PROVIDER_NAMES.join(", ")}`);
  }
  if (typeof command !== "string" || !PROVIDER_COMMAND_PATTERN.test(command)) refuse("command", `must be an executable name matching ${PROVIDER_COMMAND_PATTERN}, looked up on PATH`);
  if (!Array.isArray(value.launch) || !value.launch.length) refuse("launch", "must be a non-empty list of strings");
  const launch = words("launch", value.launch, [...WORD_PLACEHOLDERS, ...(keyed ? [KEY_PLACEHOLDER] : []), ...LIST_PLACEHOLDERS]);
  if (!launch.includes("{permissions}")) refuse("launch", "must hold the word {permissions}, where the role's permission words go");
  for (const needed of ["{model}", "{prompt}"]) if (!launch.some((word) => word.includes(needed))) refuse("launch", `must name ${needed}`);
  exactKeys(value.permissions, "permissions", PERMISSION_FORMS);
  const readOnly = value.permissions.read_only === null ? null : words("permissions.read_only", value.permissions.read_only, ["{model}", "{workspace}"]);
  const workspaceWrite = words("permissions.workspace_write", value.permissions.workspace_write, ["{model}", "{workspace}"]);
  exactKeys(value.reasoning, "reasoning", MODEL_REASONING_LEVELS);
  const reasoning = Object.fromEntries(MODEL_REASONING_LEVELS.map((level) => [level, words(`reasoning.${level}`, value.reasoning[level], ["{model}", "{workspace}"])]));
  if (!USAGE_READERS.includes(usage)) refuse("usage", `must be one of ${USAGE_READERS.join("|")}`);
  return { name, description: { ...(hasProtocol ? { protocol: "cli" } : {}), command, launch, permissions: { read_only: readOnly, workspace_write: workspaceWrite }, reasoning, usage, ...(keyed ? { api_key_env: value.api_key_env } : {}) } };
}

/**
 * A described provider's launch words after its command, for a rung in a
 * sandbox: {permissions} becomes the sandbox's permission words, {reasoning}
 * the rung's reasoning words, and {model}, {workspace}, {prompt} and
 * {api_key_env} -- the key variable's name, never its value -- are replaced
 * in one pass, so text the prompt holds is never replaced again.
 */
// governs: B-c6d58b95
export function describedLaunch(description, item, sandbox, workspace, prompt) {
  const permissions = sandbox === "read-only" ? description.permissions.read_only : description.permissions.workspace_write;
  if (permissions === null) fail("invalid_value", `provider ${item.provider} has no read_only permission words and cannot run read-only`, { provider: item.provider, sandbox });
  const values = { "{model}": item.model, "{workspace}": workspace, "{prompt}": prompt, [KEY_PLACEHOLDER]: description.api_key_env };
  const fill = (word) => word.replace(/\{(?:model|workspace|prompt|api_key_env)\}/g, (token) => values[token]);
  return description.launch.flatMap((word) => {
    if (word === "{permissions}") return permissions.map(fill);
    if (word === "{reasoning}") return description.reasoning[item.reasoning].map(fill);
    return [fill(word)];
  });
}

/**
 * `models resolve --launch-words`: the substituted launch words of the one
 * described rung at `indexText` in the role's ladder, in the order its
 * rotation names for `round`, for certify.sh to read one word per line. The
 * prompt is the file's text and the workspace the directory the words name.
 * An index outside the ladder, a rung that is not a described provider, an
 * unreadable or empty prompt file, a workspace that is not a readable
 * directory, and a word that is empty or holds a newline each refuse
 * `invalid_value`, so no partial vector is ever printed. It is a launch.
 */
// governs: B-c6d58b95
export function describedLaunchWords(processRoot, workspace, role, round, indexText, promptPath) {
  try {
    if (!statSync(workspace).isDirectory()) throw new Error("not a directory");
    accessSync(workspace, constants.R_OK | constants.X_OK);
  } catch {
    fail("invalid_value", `--workspace ${workspace} is not a readable directory`, { flag: "workspace", workspace });
  }
  let prompt;
  try { prompt = readFileSync(promptPath, "utf8"); } catch (error) {
    fail("invalid_value", `--prompt-file ${promptPath} is not readable: ${error.message}`, { flag: "prompt-file", file: promptPath });
  }
  if (prompt === "") fail("invalid_value", `--prompt-file ${promptPath} is empty`, { flag: "prompt-file", file: promptPath });
  const { rungs } = resolveRotatedLadder(processRoot, workspace, role, round);
  if (!/^\d+$/.test(String(indexText)) || Number(indexText) >= rungs.length) {
    fail("invalid_value", `--rung-index must be a rung index from 0 to ${rungs.length - 1} into the ${role} ladder: ${indexText}`, { rung_index: indexText, rungs: rungs.length });
  }
  const item = rungs[Number(indexText)];
  if (!item.description) {
    const shape = isServedRung(item) ? "a served rung" : `built-in provider ${item.provider}`;
    fail("invalid_value", `--rung-index ${indexText} is ${describeRung(item)}, ${shape}, not a described provider; only a described provider takes its launch words from here`, { rung_index: Number(indexText), provider: item.provider });
  }
  if (item.description.protocol === "acp") {
    fail("invalid_value", `--rung-index ${indexText} is ACP provider ${item.provider}; --launch-words applies only to CLI described providers (use --acp-description)`, { rung_index: Number(indexText), provider: item.provider, protocol: "acp" });
  }
  const words = describedLaunch(item.description, item, ROLE_SANDBOX[role], workspace, prompt);
  const bad = words.find((word) => word === "" || word.includes("\n"));
  if (bad !== undefined) {
    fail("invalid_value", `${item.provider} launch word ${JSON.stringify(bad)} is ${bad === "" ? "empty" : "holding a newline"}; certify.sh reads one word per line`, { provider: item.provider, word: bad });
  }
  return words;
}

/**
 * `models resolve --acp-description`: the stored `protocol: "acp"` description
 * of the rung at `indexText` in the role's rotated ladder, verified against
 * readable `workspace`. Refuses `invalid_value` for out-of-range indexes or
 * rungs that are not described ACP providers.
 */
// governs: B-c6d58b95, B-c304a7db, B-dbffe079
export function describedAcpDescription(processRoot, workspace, role, round, indexText) {
  try {
    if (!statSync(workspace).isDirectory()) throw new Error("not a directory");
    accessSync(workspace, constants.R_OK | constants.X_OK);
  } catch {
    fail("invalid_value", `--workspace ${workspace} is not a readable directory`, { flag: "workspace", workspace });
  }
  const { rungs } = resolveRotatedLadder(processRoot, workspace, role, round);
  if (!/^\d+$/.test(String(indexText)) || Number(indexText) >= rungs.length) {
    fail("invalid_value", `--rung-index must be a rung index from 0 to ${rungs.length - 1} into the ${role} ladder: ${indexText}`, { rung_index: indexText, rungs: rungs.length });
  }
  const item = rungs[Number(indexText)];
  if (!item.description || item.description.protocol !== "acp") {
    fail("invalid_value", `--rung-index ${indexText} is ${describeRung(item)}, not a described protocol: "acp" provider`, { rung_index: Number(indexText), provider: item.provider, protocol: item.description?.protocol ?? null });
  }
  return item.description;
}

// governs: B-afe7a66c, B-c304a7db
export function requireRole(role) {
  if (!ROLES.includes(role)) fail("no_such_role", `no such role: ${role}; roles are ${ROLES.join(", ")}`, { role, roles: ROLES });
  return role;
}

/**
 * A --rung value -> a rung. A value whose first word is `served`, or its
 * alias `local`, is the served form, read by `parseServedRung` and stored
 * under that first word; any other is the three-part hosted
 * form `"provider model reasoning"`, whose provider is built in or one of
 * the `described` provider names. Anything else is `invalid_value`.
 */
// governs: B-afe7a66c
export function parseRung(text, described = []) {
  const parts = String(text).split(" ");
  if (SERVED_PROVIDERS.includes(parts[0])) return parseServedRung(text, parts[0], parts.slice(1), described);
  const providers = [...PROVIDERS, ...described];
  const valid = parts.length === 3 && providers.includes(parts[0]) && MODEL_ID_PATTERN.test(parts[1]) && MODEL_REASONING_LEVELS.includes(parts[2]);
  if (!valid) {
    fail("invalid_value", `--rung must be 'provider model reasoning' with provider one of ${providers.join("|")}, model matching ${MODEL_ID_PATTERN} and reasoning one of ${MODEL_REASONING_LEVELS.join("|")}: ${text}`, { rung: text, providers, model_pattern: String(MODEL_ID_PATTERN), reasoning: MODEL_REASONING_LEVELS });
  }
  const levels = reasoningLevelsFor(parts[0]);
  if (!levels.includes(parts[2])) {
    fail("invalid_value", `--rung ${parts[0]} reasoning must be one of ${levels.join("|")}, the levels its CLI takes: ${text}`, { rung: text, provider: parts[0], part: parts[2], reasoning: levels });
  }
  return rung(parts[0], parts[1], parts[2]);
}

/**
 * An endpoint as written -> the endpoint stored, or null when it is not an
 * absolute http or https URL with a host, an optional port and path, and no
 * query, fragment or credentials. Trailing slashes are removed, since the
 * endpoint is joined with `/v1/...`.
 */
// governs: B-afe7a66c
export function normalizeEndpoint(text) {
  const raw = String(text);
  if (!/^https?:\/\/[^/?#@\s]+(\/[^?#\s]*)?$/.test(raw)) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    // Not a URL at all: an invalid host or port.
    return null;
  }
  if (!url.hostname || url.username || url.password || url.search || url.hash) return null;
  return raw.replace(/\/+$/, "");
}

/**
 * The parts after `served` or `local` -> a served rung whose provider is
 * that first word. Each part is `key=value`, each key at most once: for
 * `served` harness, model, format and endpoint (required) and reasoning,
 * api_key_env and probe (optional); for `local` model, format and endpoint
 * (required) and reasoning and api_key_env (optional). The first part that
 * is not one of those is `invalid_value` naming it, as is a required key
 * that is missing and a harness and format outside SERVED_PAIRS -- grok and
 * a `described` provider's name included, with why.
 */
// governs: B-afe7a66c
function parseServedRung(text, provider, parts, described = []) {
  const served = provider === SERVED_PROVIDER;
  const required = served ? SERVED_REQUIRED : LOCAL_REQUIRED;
  const optional = served ? SERVED_OPTIONAL : LOCAL_OPTIONAL;
  const refuse = (part, why) => fail("invalid_value", `--rung ${provider} part ${part === "" ? "''" : part} ${why}: ${text}`, {
    rung: text, part, keys: { required, optional }, formats: SERVED_FORMATS, reasoning: MODEL_REASONING_LEVELS,
    ...(served ? { harnesses: SERVED_PAIRS } : {}),
  });
  const fields = {};
  for (const part of parts) {
    const match = /^([a-z_]+)=(.*)$/.exec(part);
    if (!match) refuse(part, "is not key=value");
    const [, key, value] = match;
    if (![...required, ...optional].includes(key)) refuse(part, `names no key; keys are ${[...required, ...optional].join(", ")}`);
    if (key in fields) refuse(part, `repeats ${key}`);
    if (key === "harness" && !Object.hasOwn(SERVED_PAIRS, value)) {
      if (value === "grok") refuse(part, "is not a served harness: nothing points grok at an endpoint");
      if (described.includes(value)) refuse(part, "is not a served harness: a described provider configures its own model provider; name it as a three-word rung");
      refuse(part, `must be one of ${Object.keys(SERVED_PAIRS).join("|")}`);
    }
    if (key === "model" && !MODEL_ID_PATTERN.test(value)) refuse(part, `must match ${MODEL_ID_PATTERN}`);
    if (key === "format" && !SERVED_FORMATS.includes(value)) refuse(part, `must be one of ${SERVED_FORMATS.join("|")}`);
    if (key === "reasoning" && !MODEL_REASONING_LEVELS.includes(value)) refuse(part, `must be one of ${MODEL_REASONING_LEVELS.join("|")}`);
    if (key === "api_key_env" && !API_KEY_ENV_PATTERN.test(value)) refuse(part, `must be an environment variable name matching ${API_KEY_ENV_PATTERN}`);
    if (key === "probe" && value !== "none" && !PROBE_PATH_PATTERN.test(value)) refuse(part, "must be none or a path beginning with / and holding no query or fragment");
    if (key === "endpoint") {
      const endpoint = normalizeEndpoint(value);
      if (endpoint === null) refuse(part, "must be an absolute http or https URL with a host and no query, fragment or credentials");
      fields.endpoint = endpoint;
    } else {
      fields[key] = value;
    }
  }
  for (const key of required) {
    if (!(key in fields)) refuse(key, `is required: '${provider}${served ? " harness=codex|claude|copilot" : ""} model=<m> format=openai|anthropic endpoint=<url>'`);
  }
  if (served && !SERVED_PAIRS[fields.harness].includes(fields.format)) {
    refuse(`harness=${fields.harness}`, `cannot be pointed at format ${fields.format}; ${fields.harness} takes ${SERVED_PAIRS[fields.harness].join("|")}`);
  }
  return {
    provider, ...(served ? { harness: fields.harness } : {}), format: fields.format, endpoint: fields.endpoint, model: fields.model,
    ...("reasoning" in fields ? { reasoning: fields.reasoning } : {}),
    ...("api_key_env" in fields ? { api_key_env: fields.api_key_env } : {}),
    ...("probe" in fields ? { probe: fields.probe } : {}),
  };
}

/**
 * A stored rung as recorded on an event or receipt: its own fields, hosted
 * or served, copied and nothing else -- never a local rung's resolved harness.
 * A local rung as `models resolve` printed it (`printedRung`) is recorded as
 * the local rung it was stored as.
 */
// governs: B-26109b60, B-4aebd342, B-5257b547
export function recordedRung(item) {
  if (item?.provider === SERVED_PROVIDER && item.alias === LOCAL_PROVIDER) return recordedRung({ ...item, provider: LOCAL_PROVIDER });
  if (isServedRung(item)) {
    const { provider, format, endpoint, model } = item;
    const stored = (key) => (Object.hasOwn(item, key) ? { [key]: item[key] } : {});
    return {
      provider, ...(provider === SERVED_PROVIDER ? stored("harness") : {}), format, endpoint, model,
      ...stored("reasoning"), ...stored("api_key_env"), ...(provider === SERVED_PROVIDER ? stored("probe") : {}),
    };
  }
  const { provider, model, reasoning } = item;
  return { provider, model, reasoning };
}

/** A rung as one line of text: the hosted three words, or a served rung's first word, model, format and endpoint. */
// governs: B-afe7a66c, B-26109b60
export function describeRung(item) {
  if (isServedRung(item)) return `${item.provider} ${item.model} ${item.format} ${item.endpoint}`;
  return `${item.provider} ${item.model} ${item.reasoning}`;
}

/**
 * `--rotate` values -> rung indexes into a ladder of `rungCount` rungs. Each
 * must be a non-negative integer naming one of those rungs; anything else is
 * `invalid_value`, so a rotation is never stored that points nowhere.
 */
// governs: B-d136f9bd
export function parseRotate(values, rungCount) {
  return values.map((text) => {
    const valid = /^(0|[1-9]\d*)$/.test(String(text)) && Number(text) < rungCount;
    if (!valid) {
      fail("invalid_value", `--rotate must be a rung index from 0 to ${rungCount - 1} into the --rung ladder given: ${text}`, { rotate: text, rungs: rungCount });
    }
    return Number(text);
  });
}

/** `--round N` as a positive integer, null when absent; anything else is `invalid_value`. */
// governs: B-d136f9bd
export function parseRound(value) {
  if (value === null || value === undefined) return null;
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    fail("invalid_value", `--round must be a positive integer: ${value}`, { round: value });
  }
  return Number(value);
}

/**
 * The order a role's rungs are tried in for a round, from its rotation:
 * round N starts on `rotate[(N - 1) mod k]`, then the rungs after it in
 * ladder order, then the rungs before it, so every rung is still tried once
 * and fall-through is unchanged. Null when the role declares no rotation.
 * With no round the ladder keeps its own order (`round: null`, start 0).
 */
// governs: B-d136f9bd
export function rotationFor(models, role, round) {
  const rotate = models.rotate?.[role];
  if (!rotate || !rotate.length) return null;
  const count = models.roles[role].length;
  const start = round === null ? 0 : rotate[(round - 1) % rotate.length];
  const order = Array.from({ length: count }, (_, offset) => (start + offset) % count);
  return { round, rotate: [...rotate], start_index: start, order };
}

/** Where `gh copilot` installs the Copilot CLI binary, relative to HOME. */
// governs: B-c304a7db
export const COPILOT_DOWNLOAD_PATH = ".local/share/gh/copilot/copilot";

// governs: B-c304a7db
function executableFile(path) {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    // Not there, or not executable.
    return false;
  }
}

/** The extensions cmd.exe tries when PATHEXT is unset. */
// governs: B-c304a7db, B-e66944f0
export const DEFAULT_PATHEXT = WIN32_DEFAULT_PATHEXT;

/**
 * An environment variable read under any casing, as Windows reads it: the
 * exact name when present, else the first key that matches uncased.
 */
// governs: B-c304a7db, B-e66944f0
export function envAnyCase(env, name) {
  return winEnvLookup(env, name);
}

/** Windows PATH directory entries, stripping enclosing quotes and dropping empty entries. */
// governs: B-c304a7db, B-e66944f0
export function windowsPathEntries(env) {
  return winPathEntries(env);
}

// governs: B-09631020, B-e66944f0
export { regularFile };

/**
 * Git for Windows bash, never WSL's launcher in System32 or a WindowsApps
 * directory. Shared across run.mjs and resolved PATH wrappers.
 */
// governs: B-9eb0f797, B-6f8ed47f, B-09631020, B-e66944f0
export function windowsBash(env, isFile = regularFile, code = "run_failed", adapter = createPlatformAdapter("win32"), ...rest) {
  const resolvedAdapter = resolvePlatformAdapter(adapter);
  const hasHostAdapter = rest.length > 0;
  const resolvedHostAdapter = hasHostAdapter ? resolvePlatformAdapter(rest[0]) : undefined;
  const bash = resolvedAdapter.resolveCommand("bash", {
    env,
    isFile,
    ...(hasHostAdapter ? { hostAdapter: resolvedHostAdapter } : {}),
  });
  if (bash) return bash;
  fail(code, "Git for Windows bash was not found: no bin\\bash.exe beside the git.exe on PATH or under ProgramFiles\\Git, and no bash.exe on PATH outside System32 and WindowsApps", {});
}

// governs: B-09631020, B-e66944f0
function readCommandHeadLine(filePath, readHead) {
  try {
    const raw = typeof readHead === "function" ? readHead(filePath) : readFileSync(filePath, "utf8");
    return typeof raw === "string" ? raw.split(/\r?\n/, 1)[0] : null;
  } catch {
    return null;
  }
}

// governs: B-09631020, B-e66944f0
function resolveWindowsDirCommand({ dir, name, env, checkFile, readHead, hasCustomIsFile, adapter, hasHostAdapter, hostAdapter, depth = 0 }) {
  const host = hostAdapter ?? hostPlatformAdapter();
  const joinDir = hasCustomIsFile
    ? (host.kind !== "win32" && dir.startsWith("/") && !dir.includes("\\") ? posix.join : win32.join)
    : join;
  for (const ext of [".exe", ".com"]) {
    const exe = joinDir(dir, name + ext);
    if (checkFile(exe)) return { file: exe, prefix: [] };
  }
  const script = joinDir(dir, name);
  if (!checkFile(script)) return null;
  const head = readCommandHeadLine(script, readHead);
  if (head === null) return null;
  if (head.startsWith("#!/usr/bin/env node")) return { file: process.execPath, prefix: [script] };
  if (/^#!\/(?:usr\/bin\/env\s+|bin\/)(?:sh|bash)\b/.test(head)) return { file: windowsBash(env, checkFile, undefined, adapter, ...(hasHostAdapter ? [hostAdapter] : [])), prefix: [script] };
  if (depth === 0) {
    const envInterp = /^#!\/usr\/bin\/env\s+([A-Za-z0-9._-]+)(?:\s|$)/.exec(head);
    if (envInterp) {
      for (const interpDir of windowsPathEntries(env)) {
        const resolved = resolveWindowsDirCommand({
          dir: interpDir,
          name: envInterp[1],
          env,
          checkFile,
          readHead,
          hasCustomIsFile,
          adapter,
          hasHostAdapter,
          hostAdapter,
          depth: 1,
        });
        if (resolved) return { file: resolved.file, prefix: [...resolved.prefix, script] };
      }
    }
  }
  return null;
}

/**
 * Resolve a bare command name on Windows PATH without routing arguments through cmd.exe:
 * finds `.exe`/`.com` binaries directly, or extensionless `#!/usr/bin/env node` and
 * `#!/bin/sh` / `bash` scripts via direct Node or Git for Windows bash argv invocation.
 */
// governs: B-09631020, B-e66944f0
export function resolveWindowsCommand(name, env = process.env, options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    fail("invalid_value", "platform adapter options must be an object", { options });
  }
  const { isFile, readHead, hostAdapter: rawHostAdapter, ...adapterOptions } = options;
  const hasHostAdapter = Object.hasOwn(options, "hostAdapter");
  const hostAdapter = hasHostAdapter ? resolvePlatformAdapter(rawHostAdapter) : null;
  const adapter = resolveAdapterOption(adapterOptions);
  if (adapter.kind !== "win32" || typeof name !== "string" || !name || /[\0\r\n]/.test(name)) {
    return { file: name, prefix: [] };
  }
  const hasCustomIsFile = typeof isFile === "function";
  const checkFile = hasCustomIsFile ? isFile : regularFile;
  const sepIdx = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  if (sepIdx !== -1) {
    let dir = name.slice(0, sepIdx) || "/";
    if (/^[A-Za-z]:$/.test(dir)) dir += "\\";
    const base = name.slice(sepIdx + 1);
    if (!base || /\.(?:exe|com)$/i.test(base)) return { file: name, prefix: [] };
    return resolveWindowsDirCommand({ dir, name: base, env, checkFile, readHead, hasCustomIsFile, adapter, hasHostAdapter, hostAdapter })
      ?? { file: name, prefix: [] };
  }
  for (const dir of windowsPathEntries(env)) {
    const found = resolveWindowsDirCommand({ dir, name, env, checkFile, readHead, hasCustomIsFile, adapter, hasHostAdapter, hostAdapter });
    if (found) return found;
  }
  return { file: name, prefix: [] };
}

/** Validated Windows PATHEXT candidate extensions in lookup order. */
// governs: B-c304a7db, B-e66944f0
export function windowsPathextExtensions(env) {
  return winPathextExtensions(env);
}

/**
 * Whether an executable by this name is in some PATH entry, delegated to the
 * injected platform adapter (`win32` PATHEXT/case-insensitive lookup vs POSIX
 * executable bit and `:` PATH splitting).
 */
// governs: B-c304a7db, B-e66944f0
function onPath(name, env, target = hostPlatformAdapter()) {
  const adapter = resolvePlatformAdapter(target);
  return adapter.resolveCommand(name, { env }) !== null;
}

/**
 * The command that runs a provider's CLI, or null when none resolves. For
 * codex, claude and grok that is the bare name on PATH, and for gemini the
 * bare name `agy` on PATH (PROVIDER_EXECUTABLES), also when win32 found it
 * under a PATHEXT extension. Copilot is reached
 * three ways, in this order: `copilot` on PATH; the `gh copilot` download
 * at $HOME/.local/share/gh/copilot/copilot, named by its absolute path
 * because it is not on PATH; or `gh` on PATH, which downloads and runs it,
 * named `gh copilot`. certify.sh runs exactly what is named here.
 */
// governs: B-c304a7db, B-e66944f0
export function cliCommand(provider, env = process.env, ...rest) {
  const adapter = rest.length === 0 ? hostPlatformAdapter() : resolvePlatformAdapter(rest[0]);
  const executable = Object.hasOwn(PROVIDER_EXECUTABLES, provider) ? PROVIDER_EXECUTABLES[provider] : provider;
  if (onPath(executable, env, adapter)) return executable;
  if (provider !== "copilot") return null;
  const download = env.HOME ? join(env.HOME, COPILOT_DOWNLOAD_PATH) : null;
  if (download && executableFile(download)) return download;
  if (onPath("gh", env, adapter)) return "gh copilot";
  return null;
}

/** Whether a provider's CLI resolves: `cliCommand` names something. */
// governs: B-c304a7db, B-e66944f0
export function cliReachable(provider, env = process.env, ...rest) {
  return cliCommand(provider, env, ...rest) !== null;
}

/** How long the probe of a local endpoint may take, in milliseconds, start-up included. */
// governs: B-48b0a351
export const PROBE_TIMEOUT_MS = 3000;

/**
 * What runs in the probe's child process: GET <url>, the rung's probe URL, with the
 * key from the environment variable it is given (the rung's, on a launch
 * only) as a bearer token when it is set, and the answer classified there. It follows no redirect, and gives
 * up at `deadline`, an epoch millisecond the parent fixed before starting it,
 * so the child's own start-up spends the same 3 seconds. It prints
 * `{"models": [{ id, context_length? }, ...]}` for a 200 whose body is a JSON
 * object with `data` an array of objects each holding a string `id`, each
 * keeping its `context_length` only when that is a positive integer; `{"outcome": "endpoint_refused"}`
 * for a 401 or 403; `{"outcome": "endpoint_unreadable"}`
 * for any other status, each read from the headers without waiting for the body,
 * or any other body; and `{"outcome": "endpoint_unanswered"}` when nothing
 * answers by the deadline.
 */
// governs: B-48b0a351
const PROBE_SCRIPT = `
const [url, keyEnv, deadline] = process.argv.slice(1);
const say = (value) => process.stdout.write(JSON.stringify(value));
const key = keyEnv ? process.env[keyEnv] : "";
const headers = key ? { authorization: "Bearer " + key } : {};
let response;
try {
  response = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(Math.max(1, Number(deadline) - Date.now())) });
} catch {
  say({ outcome: "endpoint_unanswered" });
  process.exit(0);
}
if (response.status === 401 || response.status === 403) {
  say({ outcome: "endpoint_refused" });
  process.exit(0);
}
if (response.status !== 200) {
  say({ outcome: "endpoint_unreadable" });
  process.exit(0);
}
let body;
try {
  body = await response.json();
} catch (error) {
  say({ outcome: error && error.name === "TimeoutError" ? "endpoint_unanswered" : "endpoint_unreadable" });
  process.exit(0);
}
const listed = body !== null && typeof body === "object" && !Array.isArray(body)
  && Array.isArray(body.data) && body.data.every((item) => item !== null && typeof item === "object" && typeof item.id === "string");
const contextLength = (item) => Number.isSafeInteger(item.context_length) && item.context_length > 0 ? { context_length: item.context_length } : {};
say(listed ? { models: body.data.map((item) => ({ id: item.id, ...contextLength(item) })) } : { outcome: "endpoint_unreadable" });
`;

/**
 * Probe a served endpoint: the models `GET <url>` lists (id,
 * and context_length when the server gives a positive integer), or the
 * reason it gave none -- `endpoint_unanswered` when nothing answered within
 * PROBE_TIMEOUT_MS, `endpoint_refused` for a 401 or 403, `endpoint_unreadable`
 * when the answer was otherwise not a 200 holding the list shape. A read:
 * it writes nothing. `endpoint_refused` is never a rung's reason; the
 * caller decides what it means (`servedReachability`). It runs in a child
 * process, killed at the timeout, so the controller stays synchronous.
 */
// governs: B-48b0a351
function probeEndpoint(url, apiKeyEnv, env) {
  // The child answers by the deadline; the kill at the timeout is the backstop.
  const deadline = Date.now() + PROBE_TIMEOUT_MS - 100;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", PROBE_SCRIPT, url, apiKeyEnv || "", String(deadline)], {
    env, encoding: "utf8", timeout: PROBE_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return { outcome: "endpoint_unanswered" };
  let answer;
  try {
    answer = JSON.parse(result.stdout);
  } catch {
    // The child printed something other than its one answer.
    return { outcome: "endpoint_unreadable" };
  }
  if (Array.isArray(answer.models)) return { models: answer.models };
  if (["endpoint_unanswered", "endpoint_unreadable", "endpoint_refused"].includes(answer.outcome)) return { outcome: answer.outcome };
  return { outcome: "endpoint_unreadable" };
}

/**
 * A served rung's reachability: its harness CLI (the harness it names, or a
 * local rung's format's: codex for openai, claude for anthropic) must resolve
 * through `cliCommand`, and its endpoint must list the rung's model at its
 * probe URL -- base_url followed by the rung's probe path, or its format's
 * DEFAULT_PROBE. `harness` and `command` name the harness; an unreachable
 * rung carries `unreachable_reason`: harness_missing, api_key_unset,
 * endpoint_unanswered, endpoint_unreadable or model_not_listed. The harness
 * is checked first, then the rung's api_key_env (unset is api_key_unset), so
 * a rung nothing could run never waits on its endpoint. The probe presents
 * the rung's api_key_env only when `sendKey` is true (a launch: models
 * resolve, run); a report probes without it. A reachable rung also carries
 * `base_url`, what its harness is pointed at, `context_length` when the
 * server reports one for the model, and `probe_result`: `proven` when the
 * probe listed the model, `skipped` when the rung's probe is none, which
 * sends nothing, and `unproven` when a report's keyless probe was refused
 * with 401 or 403: the report may not hold the key that would settle it. At
 * a launch a 401 or 403 is endpoint_unreadable, like any other non-200.
 * `probes` holds the answers already given in this
 * invocation, keyed by probe URL and key name.
 */
// governs: B-48b0a351, B-c304a7db, B-6f8ed47f, B-6ed246ee, B-e66944f0
function servedReachability(item, env, probes, sendKey, adapter = hostPlatformAdapter()) {
  const harness = servedHarness(item);
  const command = cliCommand(harness, env, adapter);
  if (command === null) return { harness, reachable: false, unreachable_reason: "harness_missing", command: null };
  // A named key variable that is unset would launch a harness that cannot
  // authenticate, so the rung is unreachable before its endpoint is probed;
  // set but empty counts as set, as it does in rung.sh.
  if (item.api_key_env && adapter.envLookup(env, item.api_key_env) === undefined) return { harness, reachable: false, unreachable_reason: "api_key_unset", command: null };
  // The harness's own fields, resolved here so no caller parses a URL:
  // a served rung's endpoint is its base URL as written; the local alias
  // keeps its arithmetic, the OpenAI base endpoint/v1 and an anthropic
  // endpoint itself, so no committed ladder changes what it reaches.
  // They precede `command`, which closes a rung for certify.sh's reader.
  const baseUrl = item.provider === LOCAL_PROVIDER && item.format === "openai" ? `${item.endpoint}/v1` : item.endpoint;
  // A skipped probe is reported as skipped, never as proven reachable.
  if (item.probe === "none") return { harness, reachable: true, base_url: baseUrl, probe_result: "skipped", command };
  // A report (status, next) never sends the key: the endpoint and the
  // variable's name come from a committed file, so only a launch -- which
  // hands that key to the harness anyway -- may present it (B-6ed246ee).
  const keyEnv = sendKey ? item.api_key_env || "" : "";
  const url = baseUrl + (item.probe ?? DEFAULT_PROBE[item.format]);
  const key = `${url}\n${keyEnv}`;
  if (!probes.has(key)) probes.set(key, probeEndpoint(url, keyEnv, env));
  const answer = probes.get(key);
  if (answer.outcome === "endpoint_refused") {
    if (!sendKey) return { harness, reachable: true, base_url: baseUrl, probe_result: "unproven", command };
    return { harness, reachable: false, unreachable_reason: "endpoint_unreadable", command: null };
  }
  if (answer.outcome) return { harness, reachable: false, unreachable_reason: answer.outcome, command: null };
  const listed = answer.models.find((entry) => entry.id === item.model);
  if (!listed) return { harness, reachable: false, unreachable_reason: "model_not_listed", command: null };
  return {
    harness, reachable: true, base_url: baseUrl, ...("context_length" in listed ? { context_length: listed.context_length } : {}),
    probe_result: "proven", command,
  };
}

/**
 * A role's rungs, each with `reachable` and `command`, the executable that
 * reached it (null when unreachable): for a hosted rung the provider's CLI,
 * for a served rung its harness, reachable only when its endpoint lists the
 * model (`servedReachability`, which adds `unreachable_reason`). They come
 * in the order its rotation names for `round` (ladder order when it
 * declares none or the round is null), with the rotation itself -- null
 * when the role declares none. Reads only. `sendKey` false is a report
 * (status, next): no served rung's api_key_env value is sent to its endpoint.
 */
// governs: B-c304a7db, B-741b00b7, B-d136f9bd, B-48b0a351, B-c6d58b95, B-6ed246ee, B-e66944f0
export function resolveRotatedLadder(processRoot, workspace, role, round, env = process.env, options = {}) {
  const { sendKey = true } = options;
  const adapter = resolveAdapterOption(options);
  requireRole(role);
  const models = readModels(processRoot, workspace);
  const rotation = rotationFor(models, role, round);
  const ladder = models.roles[role];
  const ordered = rotation ? rotation.order.map((index) => ladder[index]) : ladder;
  const probes = new Map();
  const described = models.providers || {};
  const rungs = ordered.map((item) => {
    if (isServedRung(item)) return { ...item, ...servedReachability(item, env, probes, sendKey, adapter) };
    if (!PROVIDERS.includes(item.provider)) {
      // A described provider: its command on PATH, and the variable its
      // api_key_env names set -- set but empty counts as set, as on a served
      // rung -- else api_key_unset, so the ladder falls through rather than
      // launch a CLI that cannot authenticate. The description rides along
      // unprinted (not enumerable), for `gdd run` to launch it from;
      // certify.sh reads this output line by line and must see only the rung.
      const description = described[item.provider];
      const acpFields = description.protocol === "acp" ? { protocol: "acp" } : {};
      if (description.api_key_env && adapter.envLookup(env, description.api_key_env) === undefined) {
        return Object.defineProperty({ ...item, reachable: false, unreachable_reason: "api_key_unset", ...acpFields, command: null }, "description", { value: description });
      }
      const command = onPath(description.command, env, adapter) ? description.command : null;
      return Object.defineProperty({ ...item, reachable: command !== null, ...acpFields, command }, "description", { value: description });
    }
    const command = cliCommand(item.provider, env, adapter);
    return { ...item, reachable: command !== null, command };
  });
  return { rungs, rotation };
}

/**
 * A resolved rung as `models resolve` prints it: a local rung under the
 * served discriminator, with `alias: "local"` naming the word it was stored
 * under, so `recordedRung` and certify.sh's labels still name the stored rung.
 */
// governs: B-c304a7db
export function printedRung(item) {
  if (item.provider !== LOCAL_PROVIDER) return item;
  const { provider, ...rest } = item;
  return { provider: SERVED_PROVIDER, alias: provider, ...rest };
}

/**
 * What `gdd next` reports beside a capability: the role it runs on and that
 * role's ladder with reachability. `next` is a read that must answer on a
 * workspace initialized before models.json existed, so an absent file is
 * reported as an empty ladder with `ladder_unconfigured`, not a refusal.
 * It is a report, so its probes send no key.
 */
// governs: B-741b00b7, B-a1eb75bb, B-6ed246ee
export function roleAndLadder(processRoot, workspace, capability, env = process.env, round = null) {
  const role = roleFor(capability);
  if (!role) return { role: null, ladder: [] };
  if (!existsSync(paths.models(workspace))) return { role, ladder: [], ladder_unconfigured: true };
  const { rungs, rotation } = resolveRotatedLadder(processRoot, workspace, role, round, env, { sendKey: false });
  return { role, ladder: rungs, ...(rotation ? { rotation } : {}) };
}

/** Prefer only an exact recorded identity still present in the authorized ladder. */
// governs: B-5257b547
export function preferRecordedRung(rungs, text) {
  let preferred;
  try { preferred = JSON.parse(text); } catch { return rungs; }
  if (!preferred || typeof preferred !== "object" || Array.isArray(preferred)) return rungs;
  const index = rungs.findIndex(item => {
    const identity = recordedRung(item);
    const keys = Object.keys(identity);
    return keys.length === Object.keys(preferred).length && keys.every(key => identity[key] === preferred[key]);
  });
  if (index < 1) return rungs;
  return [rungs[index], ...rungs.slice(0, index), ...rungs.slice(index + 1)];
}

/** Drop the exact recorded identities (a JSON array) whose report stayed unreadable after one correction. */
// governs: B-5257b547
export function omitRecordedRungs(rungs, text) {
  let omitted;
  try { omitted = JSON.parse(text); } catch { return rungs; }
  if (!Array.isArray(omitted)) return rungs;
  const same = (identity, other) => {
    const keys = Object.keys(identity);
    return other !== null && typeof other === "object" && keys.length === Object.keys(other).length && keys.every(key => identity[key] === other[key]);
  };
  return rungs.filter(item => !omitted.some(other => same(recordedRung(item), other)));
}
