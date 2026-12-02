// Process designer: Rodney Willis
// `gdd run`: launch one role's agent on the first reachable rung of that
// role's ladder, in the role's sandbox. The rung's invocation, watchdog and
// process-group kill are scripts/rung.sh's -- the same ones certify.sh uses
// -- reached through scripts/run-rung.sh, once per rung launched. This file
// decides the sandbox, builds the brief, names the output files and walks
// the ladder; gdd.mjs records the run in the goal's log.
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
// governs: none
import { existsSync, fail, stable } from "./core.mjs";
import { resolveAdapterOption } from "./platform.mjs";
import { ROLES, ROLE_SANDBOX, describeRung, describedLaunch, isServedRung, recordedRung, regularFile, servedHarness, windowsBash } from "./models.mjs";
// governs: none
import { duplicateKeys } from "./certification-report.mjs";
// governs: none
import { usageReader } from "./usage-readers.mjs";
import { excerpt } from "./audit.mjs";
// governs: none
import { parsePlan } from "./plans.mjs";
// governs: none
import { references } from "./presentation.mjs";

// Requested sandbox, declared in models.mjs beside the ladder it constrains;
// rung.sh gives Codex controller access through workspace-write; ACP runners use read-only.
// governs: B-9eb0f797, B-09631020
export { ROLE_SANDBOX, windowsBash };

/** True when a resolved rung runs over the shared ACP v1 stdio runner. */
// governs: B-9eb0f797, B-351761cb, B-bdadafc5, B-c6d58b95, B-dbffe079
export function isAcpRung(rung) {
  return Boolean(rung) && !isServedRung(rung) && (rung.provider === "gemini" || rung.provider === "grok" || rung.description?.protocol === "acp");
}

/** The sandbox rung.sh actually launches for this role and rung: a served rung's is its harness's. */
// governs: B-9eb0f797
export function runSandbox(role, rung) {
  const requested = ROLE_SANDBOX[role];
  const provider = isServedRung(rung) ? servedHarness(rung) : rung.provider;
  return requested === "read-only" && provider === "codex" ? "workspace-write" : requested;
}

/** A --role value: one of ROLES, else `unknown_role`. */
// governs: B-aa788c33
export function runRole(value) {
  const role = String(value);
  if (!ROLES.includes(role)) fail("unknown_role", `no such role: ${role}; roles are ${ROLES.join(", ")}`, { role, roles: ROLES });
  return role;
}

/** A --timeout value: a positive whole number of seconds, else `invalid_value`; null when absent. */
// governs: B-aa788c33
export function runTimeout(value) {
  if (value === undefined || value === null) return null;
  const text = String(value);
  if (!/^[1-9][0-9]*$/.test(text) || !Number.isSafeInteger(Number(text))) {
    fail("invalid_value", `--timeout must be a positive whole number of seconds; got ${value === true ? "no value" : text}`, { flag: "timeout", value: value === true ? null : text });
  }
  return Number(text);
}

/** The role's own instructions, from controller/roles/<role>.md. */
// governs: B-9eb0f797
export function roleInstructions(processRoot, role) {
  const path = join(processRoot, "controller", "roles", `${role}.md`);
  if (!existsSync(path)) fail("unreadable_state", `the ${role} role has no instructions at ${path}`, { role, path });
  return readFileSync(path, "utf8");
}

// governs: B-9eb0f797
const TIME_GUIDANCE = "Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.";

/**
 * The brief a launched rung is handed, under 6 KiB where its required text
 * allows and never 64 KiB or more (see runBrief): the role's
 * instructions; the goal's id, title and outcome; with --node, that node's
 * id, title, kind, capability, paths and the criteria it satisfies, in plain
 * text; and the exact controller commands that carry the role's action. It
 * points the agent at `./gdd status` and `./gdd next` for anything else
 * rather than inlining them -- the whole status of a large goal ran to
 * 91 KB and buried the task. The repository's own instruction files reach
 * the agent through its harness, as they reach any agent working there.
 */
// governs: B-9eb0f797, B-7dde0833
function renderRunBrief({ instructions, role, goal, node, criteria = [], round, contextLines = [] }, criterionLimit) {
  const g = goal.id;
  const lines = [
    `Run brief: ${g}${round ? `, round ${round}` : ""}`, "",
    instructions.trimEnd(), "",
    `Goal: ${goal.title}`, `Outcome: ${goal.outcome}`, "",
    TIME_GUIDANCE, "", ...runReviewGuidance(role), ...contextLines,
  ];
  if (node) {
    const attributes = node.attributes || {};
    lines.push(`## Your task: ${node.id}`, "", `${node.title}`, "",
      `- kind: ${attributes.kind ?? node.type}`, `- capability: ${attributes.capability ?? "none stated"}`, `- status: ${node.status}`,
      `- paths: ${Array.isArray(attributes.paths) && attributes.paths.length ? attributes.paths.join(", ") : "unspecified"}`);
    // Keep every criterion ID; summaries share one full-record pointer below.
    for (const item of criteria) lines.push(`- satisfies ${item.id}: ${excerpt(item.title, criterionLimit)}`);
    lines.push("", "Commands, in order:", "");
    const n = node.id;
    if (node.type === "work_item" && role !== "advisor" && role !== "certifier") {
      lines.push(
        `1. ./gdd work start --goal ${g} --node ${n}`,
        `2. Make the change the task names${role === "coder" ? "" : ", as far as your sandbox lets you"}, and run the tests that prove it.`,
        `3. ./gdd work done --goal ${g} --node ${n} --changed <path> (one --changed per file you changed; add --reused <path>:<declaration> or --reused 'none|<why>' if it asks)`,
        `4. ./gdd evidence record --goal ${g} --subject ${n} --kind test --verdict pass --summary "<the test or command you ran and what it showed>"`,
      );
    } else if (node.type === "finding" && role === "coder") {
      lines.push(
        `1. Fix the root cause of ${n} and any sibling failures, then run the tests that prove the repair.`,
        `2. ./gdd evidence record --goal ${g} --subject ${n} --kind test --verdict pass|fail --summary "<the command you ran and what it showed>"`,
        `3. ./gdd finding resolve --goal ${g} --node ${n} --resolution "<what was fixed>"`,
      );
    } else if (node.type === "decision") {
      if (role === "planner") {
        if (attributes.round_cap) {
          lines.push(
            `1. Read this round-cap decision and context via ./gdd status --goal ${g} --full --json.`,
            `2. Round-cap decisions require human authorization via ./gdd decide answer --goal ${g} --node ${n} --choice "<exact option>" [--rounds <N>] --approved-by "<person>"; you must not invoke decide answer from inside this rung.`,
          );
        } else {
          lines.push(
            `1. Read pending decision options and graph context via ./gdd status --goal ${g} --full --json and inspect .gdd-controller/schemas/decision-proposal.schema.json.`,
            `2. Submit an outcome-preserving proposal via ./gdd decide propose --goal ${g} --node ${n} --proposal '<JSON>' (also supporting --proposal-file FILE|- or --proposal-base64 BASE64), or withdraw a stale proposal with --withdraw <PROP-id>.`,
            `3. Coordinator then runs ./gdd proposal assess --goal ${g} --proposal <PROP-id> (spawning an independent read-only advisor session) and ./gdd decide resolve.`,
          );
        }
      } else if (role === "advisor") {
        lines.push(
          `1. Read the pending decision and context via ./gdd status --goal ${g} --full.`,
          `2. ./gdd evidence record --goal ${g} --subject ${n} --kind independent_review --verdict pass|fail --summary "<command/result>"`,
          `3. ./gdd finding add --goal ${g} ... each problem (automated proposal assessment runs via coordinator-level ./gdd proposal assess --goal ${g} --proposal <PROP-id> rather than inside this rung).`,
        );
      } else {
        lines.push(
          `1. Check the claim ${n} at HEAD.`,
          `2. ./gdd evidence record --goal ${g} --subject ${n} --kind test --verdict pass|fail --summary "<command/result>"`,
          `3. ./gdd finding add --goal ${g} ... each problem`,
        );
      }
    } else {
      lines.push(
        `1. Check the claim ${n} at HEAD.`,
        `2. ./gdd evidence record --goal ${g} --subject ${n} --kind test --verdict pass|fail --summary "<command/result>"`,
        `3. ./gdd finding add --goal ${g} ... each problem`,
      );
    }
    lines.push("");
  }
  lines.push(`Full criteria/all pending findings/decisions:`,
    `./gdd status --goal ${g} --full before acting.`,
    `Records: .gdd/goals/${g}/: graph.json, events.jsonl.`,
    `./gdd next --goal ${g}; ./gdd help.`,
    `Human-only question: ./gdd decide request --goal ${g} ...`, "");
  return `${lines.join("\n")}\n`;
}

// governs: B-9eb0f797
function runReviewGuidance(role) {
  if (!["coder", "advisor"].includes(role)) return [];
  return [
    "Producer test runs are claims. Review against controller gate results; check each criterion has a test that fails without the change. Run only targeted probes for uncovered behavior, never the whole suite.", "",
  ];
}

// The UTF-8 byte target a brief's criterion excerpts are shortened toward.
// governs: B-7dde0833
const RUN_BRIEF_TARGET_BYTES = 6 * 1024;
// The hard bound: a brief whose required content alone reaches it refuses.
// governs: B-7dde0833
const RUN_BRIEF_LIMIT_BYTES = 64 * 1024;

/**
 * The brief, never dropping required text. Criterion excerpts take the
 * longest length up to 300 characters whose brief stays below 6 KiB in UTF-8
 * bytes; when even one-character excerpts cannot, the same search runs
 * against the 64 KiB hard bound instead. A brief of 64 KiB or more at
 * one-character excerpts refuses `run_brief_too_long`, naming the limit and
 * its measured size, before any rung is launched.
 */
// governs: B-9eb0f797, B-7dde0833
export function runBrief(input) {
  let low = 1;
  let high = 300;
  let result = renderRunBrief(input, low);
  const minimum = Buffer.byteLength(result);
  if (minimum >= RUN_BRIEF_LIMIT_BYTES) {
    fail("run_brief_too_long", `the selected task and required instructions need ${minimum} bytes, at or above the ${RUN_BRIEF_LIMIT_BYTES}-byte brief limit; shorten the authored task without removing obligations`,
      { goal_id: input.goal.id, node_id: input.node?.id ?? null, limit_bytes: RUN_BRIEF_LIMIT_BYTES, minimum_bytes: minimum });
  }
  const bound = minimum < RUN_BRIEF_TARGET_BYTES ? RUN_BRIEF_TARGET_BYTES : RUN_BRIEF_LIMIT_BYTES;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = renderRunBrief(input, middle);
    if (Buffer.byteLength(candidate) < bound) {
      result = candidate;
      low = middle + 1;
    } else high = middle - 1;
  }
  return result;
}

/** Prompts above this UTF-8 byte length switch to file-backed delivery to avoid Windows CreateProcess argv overflow. */
// governs: B-26ab1999
export const RUN_ARGV_LIMIT_BYTES = 16 * 1024;

// governs: B-26ab1999
export function compactBriefPrompt({ briefPath, marker = null }) {
  const base = `Read and execute the full instructions in ${briefPath}.`;
  return marker ? `${base}\n\nRun marker: ${marker}\n` : base;
}

// governs: B-26ab1999
function preparePromptLaunch({ prompt, briefPath = null, marker = null }) {
  const full = marker ? `${prompt}\n\nRun marker: ${marker}\n` : prompt;
  if (Buffer.byteLength(full, "utf8") <= RUN_ARGV_LIMIT_BYTES) {
    return { mode: "inline", briefPath: null, launchPrompt: full };
  }
  if (!briefPath) fail("run_failed", "brief path is required when prompt exceeds argv limit");
  return { mode: "brief-file", briefPath, launchPrompt: compactBriefPrompt({ briefPath, marker }) };
}

/**
 * A rung's fields as run-rung.sh reads them from its environment. A
 * described provider's launch words, built here from its description for
 * the sandbox, go as GDD_RUN_ARGC and GDD_RUN_ARG_0..n-1 under
 * GDD_RUN_DESCRIBED=1; for any other rung GDD_RUN_DESCRIBED is empty.
 */
// governs: B-9eb0f797, B-c6d58b95, B-26ab1999
function rungEnv(rung, { role = null, sandbox, prompt, workspace, briefPath = null, promptMode = "inline" }) {
  const local = isServedRung(rung);
  const isAcpDescribed = rung.description?.protocol === "acp";
  const words = rung.description && !isAcpDescribed ? describedLaunch(rung.description, rung, sandbox, workspace, prompt) : [];
  return {
    GDD_RUN_DESCRIBED: rung.description ? "1" : "",
    GDD_ACP_DESC_JSON: isAcpDescribed ? JSON.stringify(rung.description) : "",
    GDD_RUN_ARGC: String(words.length),
    ...Object.fromEntries(words.map((word, index) => [`GDD_RUN_ARG_${index}`, word])),
    GDD_RUN_PROVIDER: rung.provider,
    GDD_RUN_MODEL: rung.model,
    GDD_RUN_REASONING: rung.reasoning ?? "",
    GDD_RUN_COMMAND: rung.command ?? "",
    GDD_RUN_ROLE: role ?? "",
    GDD_RUN_BRIEF: briefPath ?? "",
    GDD_RUN_PROMPT_MODE: promptMode,
    GDD_RUN_HARNESS: local ? servedHarness(rung) : "",
    GDD_RUN_FORMAT: local ? rung.format : "",
    GDD_RUN_BASE_URL: local ? rung.base_url ?? "" : "",
    GDD_RUN_API_KEY_ENV: local ? rung.api_key_env ?? "" : "",
    GDD_RUN_CONTEXT_LENGTH: local && Number.isSafeInteger(rung.context_length) && rung.context_length > 0 ? String(rung.context_length) : "",
  };
}

/**
 * The bash that starts run-rung.sh and the script path handed to it. Off
 * win32: `bash` and the joined path. On win32: Git for Windows bash, and
 * the path with every backslash a forward slash, which bash can read.
 */
// governs: B-9eb0f797, B-e66944f0
export function runRungInvocation(processRoot, options = {}) {
  const { env = process.env, isFile = regularFile } = options;
  const adapter = resolveAdapterOption(options);
  if (adapter.kind !== "win32") return { bash: "bash", script: adapter.path.join(processRoot, "scripts", "run-rung.sh") };
  return {
    bash: windowsBash(env, isFile, "run_failed", adapter),
    script: adapter.normalizePath(adapter.path.join(processRoot, "scripts", "run-rung.sh")),
  };
}

/**
 * Start the certifier's invoke line. Off win32: the line with shell: true.
 * On win32, where shell: true is cmd.exe and refuses a script path as a
 * command: the line handed to Git for Windows bash -c, so the bundled
 * certify.sh and a custom reviewer line both run. No such bash refuses
 * certifier_unreachable before anything starts.
 */
// governs: B-6f8ed47f, B-e66944f0
export function spawnCertifier(line, options, probe = {}) {
  const { env = process.env, isFile = regularFile, spawn = spawnSync } = probe;
  const adapter = resolveAdapterOption(probe);
  if (adapter.kind !== "win32") return spawn(line, { shell: true, ...options });
  return spawn(windowsBash(env, isFile, "certifier_unreachable", adapter), ["-c", line], options);
}

/**
 * The shell a configured test, list or suite command starts through, as
 * the file and arguments to spawn. Off win32: /bin/sh -c, as before. On
 * win32, where a Windows Node process has no /bin/sh: Git for Windows
 * bash -c. No such bash refuses test_shell_unavailable before anything
 * starts.
 */
// governs: B-fb64c266, B-9eb0f797, B-e66944f0
export function testShell(command, probe = {}) {
  const { env = process.env, isFile = regularFile } = probe;
  const adapter = resolveAdapterOption(probe);
  if (adapter.kind !== "win32") return { file: "/bin/sh", args: ["-c", command] };
  return { file: windowsBash(env, isFile, "test_shell_unavailable", adapter), args: ["-c", command] };
}

/** The rung's full command line, as run-rung.sh would run it, run nothing. */
// governs: B-aa788c33, B-9eb0f797, B-26ab1999, B-e66944f0
export function rungCommandLine({ processRoot, workspace, rung, role = null, sandbox, prompt, briefPath = null, env = process.env, ...rest }) {
  const adapter = resolveAdapterOption(rest);
  const { bash, script } = runRungInvocation(processRoot, { adapter, env });
  const prepared = preparePromptLaunch({ prompt, briefPath: briefPath ?? join(workspace, ".gdd/runs/brief.md") });
  const result = spawnSync(bash, [script, workspace], {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    env: {
      ...env,
      ...rungEnv(rung, { role, sandbox, prompt: prepared.launchPrompt, workspace, briefPath: prepared.briefPath, promptMode: prepared.mode }),
      GDD_RUN_SANDBOX: sandbox,
      GDD_RUN_PROMPT: prepared.launchPrompt,
      GDD_RUN_DRY_RUN: "1",
    },
  });
  if (result.error || result.status !== 0) {
    fail("run_failed", `could not build the command line for ${describeRung(rung)}: ${result.error?.message ?? String(result.stderr).trim()}`, { rung: recordedRung(rung) });
  }
  return result.stdout.trimEnd();
}

/**
 * Walk the ladder: an unreachable rung is passed over with its reason, and
 * each reachable one is launched in turn until one exits 0. A non-zero exit
 * or the watchdog (exit 124, after `timeout` seconds) falls through; the
 * rung's whole process group is killed either way. A rung that exits 0 but
 * made no progress (`progressed()` false, including an empty-stdout gemini
 * run without a node) is `no_progress` and falls through
 * like a failure. Each launched rung's
 * stdout, stderr, and (for ACP rungs) sidecar metadata path under `dir` are
 * returned (`acpMetaPaths`), and `readers` names, in launch order, the usage
 * reader of the harness each one names (null where none reads it).
 * `onLaunch` is called with the first rung about to launch,
 * before it runs. How every rung is invoked (on win32, which Git for
 * Windows bash) is resolved first, so a run_failed refusal for a missing
 * bash comes before onLaunch, beforeRung or the run directory.
 */
// governs: B-26ab1999, B-945a9ac6, B-9eb0f797, B-351761cb, B-e66944f0
export function walkLadder(options) {
  const {
    processRoot, workspace, rungs, role = null, sandbox, prompt, timeout, dir,
    env = process.env, isFile = regularFile, onLaunch = () => {}, beforeRung = () => {},
    briefFile = null, progressed = () => true, assessment = null, validate = null, launch = launchRunRung,
  } = options;
  const adapter = resolveAdapterOption(options);
  const invocation = rungs.some((rung) => rung.reachable) ? runRungInvocation(processRoot, { adapter, env, isFile }) : null;
  const tried = [];
  let answered = null;
  let last = null;
  let launched = 0;
  let unreadable = null;
  const readers = [];
  const acpMetaPaths = [];
  mkdirSync(dir, { recursive: true });
  for (const rung of rungs) {
    if (!rung.reachable) {
      tried.push({ rung: recordedRung(rung), outcome: `unreachable: ${rung.unreachable_reason ?? `no ${rung.provider} CLI resolves`}` });
      continue;
    }
    if (launched === 0) onLaunch(rung);
    beforeRung(rung);
    launched += 1;
    const reader = usageReader(rung);
    readers.push(reader);
    const stdoutPath = join(dir, `${launched}-${rung.provider}.stdout`);
    const stderrPath = join(dir, `${launched}-${rung.provider}.stderr`);
    if (isAcpRung(rung)) acpMetaPaths.push({ path: `${stdoutPath}.acp.json`, provider: rung.provider, model: rung.model, reasoning: rung.reasoning ?? null });
    const attemptBrief = typeof briefFile === "function" ? briefFile({ rung, index: launched, retry: false }) : join(dir, `brief-${launched}-${rung.provider}.md`);
    let result = launch({ invocation, workspace, rung, role, sandbox, prompt, briefPath: attemptBrief, timeout, env, stdoutPath, stderrPath });
    let { status, reviewed, moved, outcome } = runRungResult({ result, rung, stdoutPath, stderrPath, assessment, progressed, timeout });
    // An unreadable report goes back to the same rung once with the rejected
    // diagnostics; a second unreadable report passes to the next rung.
    if (validate && moved) {
      const first = validate({ rung, stdoutPath, status });
      if (first) {
        tried.push({ rung: recordedRung(rung), outcome: "unreadable report; corrected once" });
        launched += 1;
        readers.push(reader);
        const correctedOut = join(dir, `${launched}-${rung.provider}.stdout`);
        const correctedErr = join(dir, `${launched}-${rung.provider}.stderr`);
        if (isAcpRung(rung)) acpMetaPaths.push({ path: `${correctedOut}.acp.json`, provider: rung.provider, model: rung.model, reasoning: rung.reasoning ?? null });
        const retry = correctionPrompt(typeof prompt === "function" ? prompt(rung) : prompt, readFileSync(stdoutPath, "utf8"), first.diagnostics);
        const retryBrief = typeof briefFile === "function" ? briefFile({ rung, index: launched, retry: true }) : join(dir, `brief-${launched}-${rung.provider}-correction.md`);
        result = launch({ invocation, workspace, rung, role, sandbox, prompt: retry, briefPath: retryBrief, timeout, env, stdoutPath: correctedOut, stderrPath: correctedErr });
        ({ status, reviewed, moved, outcome } = runRungResult({ result, rung, stdoutPath: correctedOut, stderrPath: correctedErr, assessment, progressed, timeout }));
        const second = moved ? validate({ rung, stdoutPath: correctedOut, status }) : null;
        if (second) {
          unreadable = { rung, stdoutPath: correctedOut, stderrPath: correctedErr, diagnostics: second.diagnostics };
          moved = false; outcome = "unreadable report after correction";
        }
        last = { rung, stdoutPath: correctedOut, stderrPath: correctedErr };
        tried.push({ rung: recordedRung(rung), outcome });
        last.outcome = outcome;
        if (assessment) { last.exit_status = status; last.review = reviewed; }
        if (moved) { answered = last; break; }
        continue;
      }
    }
    tried.push({ rung: recordedRung(rung), outcome });
    last = { rung, stdoutPath, stderrPath };
    last.outcome = outcome;
    if (assessment) { last.exit_status = status; last.review = reviewed; }
    if (moved) { answered = last; break; }
  }
  return { tried, answered, last, launched, readers, unreadable, acpMetaPaths };
}

/** The prompt a rung is handed again with its own unreadable report and the rejected diagnostics. */
// governs: B-9eb0f797
export function correctionPrompt(prompt, report, diagnostics) {
  const rejected = diagnostics.map((line) => `- ${typeof line === "string" ? line : JSON.stringify(line)}`).join("\n");
  return `${prompt}\n\nYour previous report was rejected as unreadable. Return the complete report again in the form above, correcting only what is named here.\nRejected:\n${rejected}\nPrevious report:\n${report}\n`;
}

// governs: B-9eb0f797, B-26ab1999, B-351761cb
function launchRunRung({ invocation, workspace, rung, role = null, sandbox, prompt, briefPath = null, timeout, env, stdoutPath, stderrPath }) {
  const given = typeof prompt === "function" ? prompt(rung) : prompt;
  const prepared = preparePromptLaunch({ prompt: given, briefPath });
  if (prepared.mode === "brief-file" && !existsSync(prepared.briefPath)) {
    mkdirSync(dirname(prepared.briefPath), { recursive: true });
    writeFileSync(prepared.briefPath, given, "utf8");
  }
  const { bash, script } = invocation;
  return spawnSync(bash, [script, workspace], {
    stdio: "ignore",
    env: {
      ...env,
      ...rungEnv(rung, { role, sandbox, prompt: prepared.launchPrompt, workspace, briefPath: prepared.briefPath, promptMode: prepared.mode }),
      GDD_RUN_SANDBOX: sandbox,
      GDD_RUN_PROMPT: prepared.launchPrompt,
      GDD_RUN_TIMEOUT: timeout === null ? "" : String(timeout),
      GDD_RUN_STDOUT: stdoutPath,
      GDD_RUN_STDERR: stderrPath,
    },
  });
}

/** rung.sh's exit status for a rung that changed the workspace's .git; see check_git_pointer. */
// governs: B-3ff5bb89
const RUNG_REPOINTED = 122;

// governs: B-26ab1999, B-945a9ac6, B-3ff5bb89, B-9eb0f797
function runRungResult({ result, rung, stdoutPath, stderrPath, assessment, progressed, timeout }) {
  const status = result.error ? null : result.status;
  if (status === RUNG_REPOINTED) return { status, reviewed: null, moved: false, outcome: "repository_repointed" };
  const reviewed = assessment ? assessment({ rung, stdoutPath, stderrPath, status }) : null;
  const moved = assessment ? reviewed !== null : status === 0 && progressed({ rung, stdoutPath, stderrPath, status });
  let outcome = `exited ${status ?? result.error.code}`;
  if (status === 124 && timeout !== null) outcome = `timed out after ${timeout}s`;
  if (status === 0) outcome = "no_progress";
  if (moved) outcome = "exited 0";
  if (reviewed) outcome = `review ${reviewed.status}; exited ${status}`;
  return { status, reviewed, moved, outcome };
}

// governs: B-945a9ac6
export const PLAN_REVIEW_CHECKS = Object.freeze(["origin_scope", "outcome_fulfillment", "repository_claims", "acceptance_observability", "input_contracts", "behavior_promises", "downstream_ambiguities"]);

/** Parse closed JSON only after grammar validation; reject duplicate keys at every depth. */
// governs: B-945a9ac6
export function reviewJson(text) {
  if (typeof text !== "string") text = new TextDecoder("utf-8", { fatal: true }).decode(text);
  const value = JSON.parse(text);
  const duplicates = duplicateKeys(text);
  if (duplicates.length) throw new Error(`duplicate_key: ${duplicates.join(", ")}`);
  return value;
}

// governs: B-945a9ac6
function reviewObject(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

// governs: B-945a9ac6
function reviewText(value) { return typeof value === "string" && value.trim().length > 0; }

// governs: B-945a9ac6
function reviewTexts(value) { return Array.isArray(value) && value.length > 0 && value.every(reviewText); }

// governs: B-945a9ac6
function reviewFinding(value) {
  return reviewObject(value, ["id", "classification", "affected", "explanation", "evidence", "suggestion"])
    && reviewText(value.id) && ["readiness", "advisory"].includes(value.classification)
    && reviewTexts(value.affected) && reviewText(value.explanation) && reviewTexts(value.evidence) && reviewText(value.suggestion);
}

// governs: B-945a9ac6
function reviewOrigin(value) {
  if (value?.kind === "idea") return reviewObject(value, ["kind", "idea_id", "revision"]) && reviewText(value.idea_id) && Number.isSafeInteger(value.revision) && value.revision > 0;
  if (value?.kind === "need") return reviewObject(value, ["kind", "statement"]) && reviewText(value.statement);
  if (value?.kind !== "defects" || !reviewObject(value, ["kind", "behaviors"]) || !Array.isArray(value.behaviors) || !value.behaviors.length) return false;
  return value.behaviors.every((row, i, rows) => reviewObject(row, ["id"]) && reviewText(row.id) && (!i || rows[i - 1].id < row.id));
}

/**
 * A prior report kept as recheck history may bind an earlier revision of the
 * same idea: the idea advanced, the report did not change. Any other origin
 * difference, a different idea, root kind or a later revision, still refuses.
 */
// governs: B-76e1f2f8
function historicalIdeaOrigin(prior, current) {
  return prior?.kind === "idea" && current?.kind === "idea" && prior.idea_id === current.idea_id
    && Number.isSafeInteger(current.revision) && current.revision > 0 && prior.revision <= current.revision;
}

/** Validate prior inventory and acyclic supersession; no omitted finding becomes resolved. */
// governs: B-945a9ac6
function reviewHistory(report, prior, diagnostics) {
  const carried = new Map();
  if (prior) {
    for (const finding of [...prior.findings, ...prior.prior_findings.map((row) => row.finding)]) {
      if (carried.has(finding.id)) diagnostics.push(`conflicting_prior_id: ${finding.id}`);
      carried.set(finding.id, finding);
    }
  }
  const rows = new Map();
  for (const row of report.prior_findings) {
    if (!reviewObject(row, ["id", "finding", "disposition", "explanation", "evidence", "superseded_by"])
      || !reviewFinding(row.finding) || row.id !== row.finding.id || !["resolved", "unresolved", "superseded"].includes(row.disposition)
      || !reviewText(row.explanation) || !reviewTexts(row.evidence)
      || (row.disposition === "superseded" ? !reviewText(row.superseded_by) : row.superseded_by !== null)) {
      diagnostics.push("invalid_prior_finding"); continue;
    }
    if (rows.has(row.id)) diagnostics.push(`duplicate_prior_id: ${row.id}`);
    if (prior && (!carried.has(row.id) || stable(carried.get(row.id)) !== stable(row.finding))) diagnostics.push(`changed_or_unknown_prior: ${row.id}`);
    rows.set(row.id, row);
  }
  if (prior) for (const id of carried.keys()) if (!rows.has(id)) diagnostics.push(`omitted_prior_finding: ${id}`);
  const all = new Map(report.findings.map((finding) => [finding.id, finding]));
  for (const [id, row] of rows) {
    if (all.has(id)) diagnostics.push(`reused_finding_id: ${id}`);
    all.set(id, row.finding);
  }
  const unresolved = new Set(report.findings.filter((finding) => finding.classification === "readiness").map((finding) => finding.id));
  for (const [id, row] of rows) {
    const seen = new Set();
    let current = id;
    while (rows.get(current)?.disposition === "superseded") {
      if (seen.has(current)) { diagnostics.push(`supersession_cycle: ${id}`); break; }
      seen.add(current);
      const target = rows.get(current).superseded_by;
      if (!all.has(target) || target === current) { diagnostics.push(`invalid_superseded_target: ${current}`); break; }
      current = target;
    }
    if (row.finding.classification === "readiness" && rows.get(current)?.disposition !== "resolved") unresolved.add(id);
  }
  return [...unresolved];
}

/** Closed report validation also supports a bound prior report when validating recheck context. */
// governs: B-945a9ac6
export function validatePlanReview(report, { subject, origin, reviewer, prior = null, history = false }) {
  const diagnostics = [];
  // governs: B-945a9ac6
  const issue = (condition, name) => { if (!condition) diagnostics.push(name); };
  if (!reviewObject(report, ["schema_version", "subject", "reviewed_content", "origin", "reviewer", "checks", "findings", "prior_findings", "complete"])) {
    return { status: "incomplete", ready: false, diagnostics: ["invalid_report_keys"], findings: [] };
  }
  issue(report.schema_version === "1.0", "unknown_schema_version");
  issue(report.subject === subject, "subject_mismatch");
  issue(reviewText(report.reviewed_content), "missing_reviewed_content");
  issue(reviewOrigin(report.origin) && (stable(report.origin) === stable(origin) || (history && historicalIdeaOrigin(report.origin, origin))), "origin_mismatch");
  issue(reviewObject(report.reviewer, ["provider", "model", "reasoning"]) && reviewText(report.reviewer.provider) && reviewText(report.reviewer.model)
    && (report.reviewer.reasoning === null || reviewText(report.reviewer.reasoning)) && (!reviewer || stable(report.reviewer) === stable(reviewer)), "reviewer_mismatch");
  issue(typeof report.complete === "boolean", "invalid_complete");
  const checks = Array.isArray(report.checks) ? report.checks : [];
  const ids = new Set();
  for (const row of checks) {
    const valid = reviewObject(row, ["id", "status", "summary"]) && PLAN_REVIEW_CHECKS.includes(row.id) && ["checked", "incomplete"].includes(row.status) && reviewText(row.summary);
    issue(valid, "invalid_check");
    issue(!ids.has(row?.id), "duplicate_check"); ids.add(row?.id);
    issue(row?.status === "checked", `incomplete_check: ${row?.id}`);
  }
  issue(checks.length === PLAN_REVIEW_CHECKS.length && PLAN_REVIEW_CHECKS.every((id) => ids.has(id)), "missing_checks");
  issue(Array.isArray(report.findings) && report.findings.every(reviewFinding), "invalid_findings");
  const findings = Array.isArray(report.findings) ? report.findings.filter(reviewFinding) : [];
  issue(new Set(findings.map((row) => row.id)).size === findings.length, "duplicate_finding_id");
  issue(Array.isArray(report.prior_findings), "invalid_prior_findings");
  if (!prior && !history) issue(report.prior_findings?.length === 0, "unexpected_prior_findings");
  const unresolved = reviewHistory({ findings, prior_findings: Array.isArray(report.prior_findings) ? report.prior_findings : [] }, prior, diagnostics);
  issue(report.complete === true, "review_not_complete");
  const complete = diagnostics.length === 0;
  return { status: complete ? "complete" : "incomplete", ready: complete && !unresolved.length, diagnostics, findings,
    prior_findings: complete ? report.prior_findings : [], unresolved_readiness: unresolved, ...(complete ? { report } : {}) };
}

// governs: B-945a9ac6
export function parsePlanReview(stdout, binding) {
  try { if (typeof stdout !== "string") stdout = new TextDecoder("utf-8", { fatal: true }).decode(stdout); }
  catch (error) { return { status: "incomplete", ready: false, diagnostics: [`invalid_utf8: ${error.message}`], findings: [] }; }
  const lines = stdout.split(/\r?\n/);
  const begins = lines.flatMap((line, i) => line === "GDD_PLAN_REVIEW_BEGIN" ? [i] : []);
  const ends = lines.flatMap((line, i) => line === "GDD_PLAN_REVIEW_END" ? [i] : []);
  if (begins.length !== 1 || ends.length !== 1 || begins[0] >= ends[0]) return { status: "incomplete", ready: false, diagnostics: ["invalid_report_frame"], findings: [] };
  try { return validatePlanReview(reviewJson(lines.slice(begins[0] + 1, ends[0]).join("\n")), binding); }
  catch (error) { return { status: "incomplete", ready: false, diagnostics: [error.message], findings: [] }; }
}

/** Recheck input is explicit, closed and validated before any provider is launched. */
// governs: B-945a9ac6
export function planReviewContext(text, binding) {
  try {
    const value = reviewJson(text);
    if (!reviewObject(value, ["schema_version", "subject", "prior_report_utf8", "repairs"]) || value.schema_version !== "1.0" || value.subject !== binding.subject || !reviewText(value.prior_report_utf8)) throw new Error("invalid context header");
    const prior = reviewJson(value.prior_report_utf8);
    const checked = validatePlanReview(prior, { ...binding, history: true });
    if (checked.status !== "complete") throw new Error(checked.diagnostics.join("; "));
    const ids = new Set([...prior.findings, ...prior.prior_findings.map((row) => row.finding)].map((finding) => finding.id));
    const repairIds = new Set();
    if (!Array.isArray(value.repairs)) throw new Error("invalid repairs");
    for (const repair of value.repairs) {
      if (!reviewObject(repair, ["finding_id", "summary", "affected"]) || !ids.has(repair.finding_id) || repairIds.has(repair.finding_id) || !reviewText(repair.summary) || !reviewTexts(repair.affected)) throw new Error("invalid repair");
      repairIds.add(repair.finding_id);
    }
    return { prior, repairs: value.repairs };
  } catch (error) { fail("review_context_invalid", `invalid recheck context: ${error.message}`); }
}

// governs: B-e90af5b0, B-945a9ac6, B-1d2d9ff1, B-33a37252, B-9eb0f797, B-3e73074f
export function planRunBrief({ plan, origin, sources, context, rung }) {
  const reviewer = { provider: rung.provider, model: rung.model, reasoning: rung.reasoning ?? null };
  let item;
  try { item = { id: plan.name, title: parsePlan(plan.text).title }; }
  catch (error) { item = { id: plan.name, unavailable: error.message }; }
  const subject = references([{ item, source: plan.name }])(plan.name);
  return `Run brief: advisor on plan ${subject}\n\nYour one job is to judge the assigned work independently against its criteria and controller gate results, or review the assigned plan; never repair the repository or replace the gates with a whole-suite rerun.\n\n${TIME_GUIDANCE}\n\nYou are an independent plan advisor in a separate session. Read and report only; do not repair the draft or run goal work, evidence, finding or certification commands. This duty supersedes goal-specific instructions to act on gdd next. Provider permissions remain the advisor profile (Codex and Grok use workspace-write). The human retains final authority; review is no conversion gate and no implementation certification.\n\nReview the completed specifications against originating need, selected scope and outcome intent. Check live repository factual and mechanism claims. Report every omission, contradiction and unresolved intent choice affecting faithful implementation as readiness; optional suggestions are advisory. Acceptance criteria must be externally observable and must not dictate code locations, function identity, execution order or moving totals, nor require post-close release lifecycle commands (release verify, release ready, release land, release deploy) against the goal's own release prior to goal close (raise a readiness finding under acceptance_observability when present). Explain downstream ambiguity and plausible retries without claiming measured savings.\n\nSubject: ${plan.name}\nOrigin: ${JSON.stringify(origin)}\nReviewer identity: ${JSON.stringify(reviewer)}\nDrafter identity: unknown; model-family diversity cannot be established. Preserve configured ladder order.\n\nPlan and selected scope:\n${plan.text}\n\nOrigin and catalog sources:\n${JSON.stringify(sources, null, 2)}\n\nPrior report and repairs:\n${JSON.stringify(context ?? { prior: null, repairs: [] }, null, 2)}\n\nReturn exactly one JSON object between whole-line GDD_PLAN_REVIEW_BEGIN and GDD_PLAN_REVIEW_END markers. No duplicate or unknown keys at any depth. Required keys: schema_version ("1.0"), subject (exact path above), reviewed_content (nonempty description), origin (exact object above), reviewer (exact identity above), checks, findings, prior_findings, complete (boolean). Checks: exactly one {id,status:"checked"|"incomplete",summary:nonempty string} per ${PLAN_REVIEW_CHECKS.join(", ")}. Check explicit absences rather than declaring a check inapplicable. Findings: {id,classification:"readiness"|"advisory",affected:[nonempty reference],explanation,evidence:[nonempty fact],suggestion}; every text nonempty, ids unique. During recheck findings contains new ids only; prior_findings contains every prior finding and retained historical finding as {id,finding:original unchanged full finding,disposition:"resolved"|"unresolved"|"superseded",explanation,evidence:[nonempty fact],superseded_by:replacement id or null}. Explain checked repairs and results for resolutions. Superseded targets must be retained or new ids, with no self-reference or cycles; advisory reclassification cannot discharge readiness. Omission never resolves a prior finding. Initial prior_findings is empty. Complete true only when all seven checks and every prior finding are assessed. A complete review can contain readiness findings. Do not assert implementation PASS or FAIL.\n`;
}
