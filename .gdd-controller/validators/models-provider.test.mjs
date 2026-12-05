// Process designer: Rodney Willis
// Described providers: `gdd models provider add|remove|show` validates a
// provider description against a closed form and stores it in
// .gdd/models.json; a rung may then name it, and `gdd run` launches it from
// the description with the role's permission words. The four built-in
// providers launch with the same command lines as before descriptions.
import { fixtureDir } from "./fixture-temp.mjs";
import { populateToolBin, withPath } from "./fakegit-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cliCommand, resolveRotatedLadder, resolveWindowsCommand } from "../lib/models.mjs";
import { validateAgainst } from "../lib/schema.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const NOW = "2026-10-28T12:00:00Z";

function binToolCmd(bin, tool, target) {
  writeFileSync(join(bin, `${tool}.cmd`), `@echo off\r\n"${target}" %*\r\n`);
}

/** Copy PATH/env without colliding with another casing of PATH/HOME on Windows. */
function cleanEnv(base, overrides) {
  const env = { ...base };
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === "PATH" || upper === "HOME") delete env[key];
  }
  return { ...env, ...overrides };
}

/** A repository with one goal and one work item, and a bin dir of fake CLIs as PATH. */
function fixture(clis = []) {
  const root = fixtureDir("gdd-provider-");
  const home = join(root, "home");
  mkdirSync(home);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const log = join(root, "calls.log");
  for (const name of clis) {
    writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> "${log.replace(/\\/g, "/")}"\necho done\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const pathEnv = populateToolBin(bin, ["node", "bash", "sh", "rm", "mkdir", "git", "env", "cat"]).join(delimiter);
  const f = { root, bin, log, home, pathEnv };
  git(root, "init", "-q");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
  assert.equal(gdd(f, ["init"]).ok, true);
  const captured = gdd(f, ["behavior", "capture", "--statement", "The probe prints nothing.", "--applies-to", "src/probe.mjs", "--defect", "it should print the time"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const started = gdd(f, ["goal", "start", "--title", "Probe run", "--outcome", "the probe prints the time", "--success", "the time is printed",
    "--slug", "probe", "--input-form", "none|provider fixtures exercise the launcher only", "--from-defect", captured.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  f.goalId = started.goal_id;
  return f;
}

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

const WIN32_GIT_DIR = process.platform === "win32"
  ? (() => {
      const out = spawnSync("where.exe", ["git"], { encoding: "utf8" }).stdout.trim().split(/\r?\n/)[0];
      return out ? dirname(out) : null;
    })()
  : null;

function gdd(f, args, extra = {}) {
  const env = withPath(cleanEnv(process.env, { HOME: f.home, GDD_GATES_RUNNING: "1" }), f.pathEnv);
  for (const name of ["GDD_CLAUDE_SESSION_ROOT", "GDD_CODEX_SESSION_ROOT", "GDD_GROK_SESSION_ROOT", "GDD_GEMINI_SESSION_ROOT"]) delete env[name];
  Object.assign(env, extra);
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", f.root, "--actor", "agent", "--now", NOW, "--json", ...args]), { encoding: "utf8", env });
  try { return JSON.parse(result.stdout); } catch { return { ok: false, raw: result.stdout, stderr: result.stderr }; }
}

const modelsText = (f) => readFileSync(join(f.root, ".gdd/models.json"), "utf8");

/** A description file in the fixture; `change` edits a valid one. */
function descFile(f, change = (desc) => desc) {
  const desc = change({
    name: "acme",
    command: "acme",
    launch: ["run", "--model", "{model}", "{reasoning}", "{permissions}", "--cwd", "{workspace}", "{prompt}"],
    permissions: { read_only: ["--mode", "read-only", "--allow", "./gdd"], workspace_write: ["--mode", "write"] },
    reasoning: { none: [], minimal: ["--effort", "1"], low: ["--effort", "2"], medium: ["--effort", "3"], high: ["--effort", "4"], xhigh: ["--effort", "5"], max: ["--effort", "6"] },
    usage: "none",
  });
  const path = join(f.root, "desc.json");
  writeFileSync(path, JSON.stringify(desc));
  return path;
}

/** The command line with the workspace, the bin dir and the brief replaced by stand-ins. */
function normalized(f, line) {
  let out = line;
  const variants = new Set([f.root]);
  if (typeof realpathSync.native === "function") {
    try { variants.add(realpathSync.native(f.root)); } catch {}
  }
  const tmpBases = [];
  for (const dir of [tmpdir(), dirname(tmpdir())]) {
    tmpBases.push(dir);
    if (typeof realpathSync.native === "function") {
      try { tmpBases.push(realpathSync.native(dir)); } catch {}
    }
  }
  const expanded = [];
  for (const root of variants) {
    expanded.push(
      `/tmp/${basename(root)}`,
      root.replace(/\\/g, "\\\\"),
      root.replace(/\\/g, "/"),
      root.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, "/"),
      root,
    );
    for (const base of tmpBases) {
      const rel = relative(base, root).replace(/\\/g, "/");
      if (rel && !rel.startsWith("..") && !isAbsolute(rel)) expanded.push(`/tmp/${rel}`);
    }
  }
  for (const candidate of expanded.sort((a, b) => b.length - a.length)) {
    out = out.split(candidate).join("<WS>");
  }
  return out
    .replace(/<WS>([\\/])bin\1/g, "<WS>/bin/")
    .replace(/\$'Run brief:(?:[^'\\]|\\.)*'/, "<PROMPT>");
}

// verifies: B-afe7a66c, B-c6d58b95
test("models provider add stores a valid description and models provider show prints it", () => {
  const f = fixture();
  const added = gdd(f, ["models", "provider", "add", "--file", descFile(f), "--approved-by", "tester"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.provider, "acme");
  assert.equal(added.approved_by, "tester");
  const stored = JSON.parse(modelsText(f)).providers.acme;
  assert.equal(stored.command, "acme");
  assert.deepEqual(stored.permissions.read_only, ["--mode", "read-only", "--allow", "./gdd"]);
  assert.equal("name" in stored, false);
  const shown = gdd(f, ["models", "provider", "show"]);
  assert.equal(shown.ok, true, JSON.stringify(shown));
  assert.deepEqual(shown.builtin, ["codex", "claude", "grok", "gemini", "copilot"]);
  assert.deepEqual(Object.keys(shown.described), ["acme"]);
});

// verifies: B-c6d58b95
test("models provider add refuses an unknown field, an unsupplied placeholder and a missing permissions form, and writes nothing", () => {
  const f = fixture();
  const before = modelsText(f);
  const cases = [
    ["unknown top-level field", (d) => ({ ...d, colour: "blue" })],
    ["unknown permissions field", (d) => ({ ...d, permissions: { ...d.permissions, admin: [] } })],
    ["unsupplied placeholder", (d) => ({ ...d, launch: [...d.launch, "--log", "{logfile}"] })],
    ["list placeholder inside a word", (d) => ({ ...d, launch: [...d.launch, "x{permissions}"] })],
    ["placeholder the permission words cannot take", (d) => ({ ...d, permissions: { ...d.permissions, workspace_write: ["{prompt}"] } })],
    ["missing read_only form", (d) => ({ ...d, permissions: { workspace_write: ["--mode", "write"] } })],
    ["missing workspace_write form", (d) => ({ ...d, permissions: { read_only: null } })],
    ["launch without {prompt}", (d) => ({ ...d, launch: d.launch.filter((w) => w !== "{prompt}") })],
    ["launch without {permissions}", (d) => ({ ...d, launch: d.launch.filter((w) => w !== "{permissions}") })],
    ["missing reasoning level", (d) => { const { max: _max, ...rest } = d.reasoning; return { ...d, reasoning: rest }; }],
    ["unknown usage reader", (d) => ({ ...d, usage: "gemini" })],
    ["built-in name", (d) => ({ ...d, name: "codex" })],
    ["local name", (d) => ({ ...d, name: "local" })],
    ["served name", (d) => ({ ...d, name: "served" })],
    ["command with a slash", (d) => ({ ...d, command: "/usr/bin/acme" })],
    ["missing command", (d) => { const { command: _command, ...rest } = d; return rest; }],
    ["lower-case api_key_env", (d) => ({ ...d, api_key_env: "acme_key" })],
    ["api_key_env that is not a string", (d) => ({ ...d, api_key_env: ["ACME_KEY"] })],
    ["{api_key_env} with no api_key_env", (d) => ({ ...d, launch: [...d.launch, "--key-var", "{api_key_env}"] })],
    ["{api_key_env} in permission words", (d) => ({ ...d, api_key_env: "ACME_KEY", permissions: { ...d.permissions, workspace_write: ["--key-var={api_key_env}"] } })],
  ];
  for (const [label, change] of cases) {
    const result = gdd(f, ["models", "provider", "add", "--file", descFile(f, change), "--approved-by", "tester"]);
    assert.equal(result.code, "invalid_value", `${label}: ${JSON.stringify(result)}`);
    assert.equal(modelsText(f), before, label);
  }
  const notJson = join(f.root, "bad.json");
  writeFileSync(notJson, "{ not json");
  assert.equal(gdd(f, ["models", "provider", "add", "--file", notJson, "--approved-by", "tester"]).code, "invalid_value");
  assert.equal(modelsText(f), before);
});

// verifies: B-c6d58b95
test("models provider add and remove without --approved-by refuse missing_approval and write nothing", () => {
  const f = fixture();
  const before = modelsText(f);
  assert.equal(gdd(f, ["models", "provider", "add", "--file", descFile(f)]).code, "missing_approval");
  assert.equal(modelsText(f), before);
  assert.equal(gdd(f, ["models", "provider", "add", "--file", descFile(f), "--approved-by", "tester"]).ok, true);
  const added = modelsText(f);
  assert.equal(gdd(f, ["models", "provider", "remove", "--name", "acme"]).code, "missing_approval");
  assert.equal(modelsText(f), added);
});

// verifies: B-afe7a66c, B-c6d58b95
test("a rung may name a described provider only once it is described, and remove refuses while a rung names it", () => {
  const f = fixture(["acme"]);
  assert.equal(gdd(f, ["models", "set", "--role", "coder", "--rung", "acme m1 high", "--approved-by", "tester"]).code, "invalid_value");
  assert.equal(gdd(f, ["models", "provider", "add", "--file", descFile(f), "--approved-by", "tester"]).ok, true);
  const set = gdd(f, ["models", "set", "--role", "coder", "--rung", "acme m1 high", "--approved-by", "tester"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  const resolved = gdd(f, ["models", "resolve", "--role", "coder"]);
  assert.deepEqual(resolved.rungs[0], { provider: "acme", model: "m1", reasoning: "high", reachable: true, command: "acme" });
  const before = modelsText(f);
  const removed = gdd(f, ["models", "provider", "remove", "--name", "acme", "--approved-by", "tester"]);
  assert.equal(removed.code, "invalid_value", JSON.stringify(removed));
  assert.equal(modelsText(f), before);
  assert.equal(gdd(f, ["models", "set", "--role", "coder", "--rung", "codex m1 high", "--approved-by", "tester"]).ok, true);
  assert.equal(gdd(f, ["models", "provider", "remove", "--name", "acme", "--approved-by", "tester"]).ok, true);
  assert.equal("providers" in JSON.parse(modelsText(f)), false);
  assert.equal(gdd(f, ["models", "provider", "remove", "--name", "acme", "--approved-by", "tester"]).code, "invalid_value");
});

// verifies: B-9eb0f797, B-c6d58b95
test("gdd run --role advisor --dry-run prints the launch line built from the description with its read-only words", () => {
  const f = fixture(["acme"]);
  assert.equal(gdd(f, ["models", "provider", "add", "--file", descFile(f), "--approved-by", "tester"]).ok, true);
  assert.equal(gdd(f, ["models", "set", "--role", "advisor", "--rung", "acme m1 high", "--approved-by", "tester"]).ok, true);
  const result = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--dry-run"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.sandbox, "read-only");
  assert.deepEqual(result.rung, { provider: "acme", model: "m1", reasoning: "high" });
  assert.equal(normalized(f, result.command_line), "<WS>/bin/acme run --model m1 --effort 4 --mode read-only --allow ./gdd --cwd <WS> <PROMPT>");
  assert.equal(existsSync(f.log), false);
  // The coder gets the workspace-write words from the same description.
  assert.equal(gdd(f, ["models", "set", "--role", "coder", "--rung", "acme m1 none", "--approved-by", "tester"]).ok, true);
  const coder = gdd(f, ["run", "--role", "coder", "--goal", f.goalId, "--dry-run"]);
  assert.equal(coder.sandbox, "workspace-write");
  assert.equal(normalized(f, coder.command_line), "<WS>/bin/acme run --model m1 --mode write --cwd <WS> <PROMPT>");
});

// verifies: B-9eb0f797, B-c6d58b95
test("gdd run launches a described provider with the brief and its permission words", () => {
  const f = fixture(["acme"]);
  assert.equal(gdd(f, ["models", "provider", "add", "--file", descFile(f), "--approved-by", "tester"]).ok, true);
  assert.equal(gdd(f, ["models", "set", "--role", "advisor", "--rung", "acme m1 low", "--approved-by", "tester"]).ok, true);
  const result = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  const line = readFileSync(f.log, "utf8");
  assert.ok(line.startsWith(`acme run --model m1 --effort 2 --mode read-only --allow ./gdd --cwd ${f.root} Run brief: ${f.goalId}`), line);
});

// verifies: B-afe7a66c, B-c6d58b95
test("a provider whose read_only is null cannot be placed on a read-only role", () => {
  const f = fixture(["acme"]);
  assert.equal(gdd(f, ["models", "provider", "add", "--file", descFile(f, (d) => ({ ...d, permissions: { ...d.permissions, read_only: null } })), "--approved-by", "tester"]).ok, true);
  const before = modelsText(f);
  for (const role of ["tasker", "planner", "advisor", "certifier"]) {
    const result = gdd(f, ["models", "set", "--role", role, "--rung", "acme m1 high", "--approved-by", "tester"]);
    assert.equal(result.code, "invalid_value", `${role}: ${JSON.stringify(result)}`);
    assert.equal(modelsText(f), before, role);
  }
  assert.equal(gdd(f, ["models", "set", "--role", "coder", "--rung", "acme m1 high", "--approved-by", "tester"]).ok, true);
  // Re-describing it null while it holds no read-only role is fine; once a
  // read-only role names it, a description without read_only is refused.
  assert.equal(gdd(f, ["models", "provider", "add", "--file", descFile(f), "--approved-by", "tester"]).ok, true);
  assert.equal(gdd(f, ["models", "set", "--role", "advisor", "--rung", "acme m1 high", "--approved-by", "tester"]).ok, true);
  const placed = modelsText(f);
  const nulled = gdd(f, ["models", "provider", "add", "--file", descFile(f, (d) => ({ ...d, permissions: { ...d.permissions, read_only: null } })), "--approved-by", "tester"]);
  assert.equal(nulled.code, "invalid_value", JSON.stringify(nulled));
  assert.equal(modelsText(f), placed);
});

// verifies: B-afe7a66c, B-c6d58b95
test("a described provider with read_only words holds the certifier role; one with none is refused naming them", () => {
  const f = fixture(["acme"]);
  assert.equal(gdd(f, ["models", "provider", "add", "--file", descFile(f), "--approved-by", "tester"]).ok, true);
  const placed = gdd(f, ["models", "set", "--role", "certifier", "--rung", "acme m1 high", "--approved-by", "tester"]);
  assert.equal(placed.ok, true, JSON.stringify(placed));
  const resolved = gdd(f, ["models", "resolve", "--role", "certifier"]);
  assert.equal(resolved.rungs[0].provider, "acme", JSON.stringify(resolved));
  assert.equal(resolved.rungs[0].reachable, true);
  // An empty read_only list gives a certifier nothing that keeps it read-only.
  const before = modelsText(f);
  const emptied = gdd(f, ["models", "provider", "add", "--file", descFile(f, (d) => ({ ...d, permissions: { ...d.permissions, read_only: [] } })), "--approved-by", "tester"]);
  assert.equal(emptied.code, "invalid_value", JSON.stringify(emptied));
  assert.match(emptied.message, /roles\.certifier\[0\].*acme.*permissions\.read_only/);
  assert.equal(modelsText(f), before);
  const g = fixture(["acme"]);
  assert.equal(gdd(g, ["models", "provider", "add", "--file", descFile(g, (d) => ({ ...d, permissions: { ...d.permissions, read_only: [] } })), "--approved-by", "tester"]).ok, true);
  const refused = gdd(g, ["models", "set", "--role", "certifier", "--rung", "acme m1 high", "--approved-by", "tester"]);
  assert.equal(refused.code, "invalid_value", JSON.stringify(refused));
  assert.match(refused.message, /permissions\.read_only/);
  // Elsewhere an empty read_only list is still a description's own choice.
  assert.equal(gdd(g, ["models", "set", "--role", "advisor", "--rung", "acme m1 high", "--approved-by", "tester"]).ok, true);
});

/** `models resolve --launch-words` as certify.sh runs it: no --json, stdout and stderr as written. */
function launchWords(f, args, workspace = f.root) {
  const env = withPath({ ...process.env, HOME: f.home }, f.pathEnv);
  return spawnSync(process.execPath, [controller, "models", "resolve", "--role", "certifier", "--launch-words", ...args, "--workspace", workspace], { encoding: "utf8", env });
}

// verifies: B-c6d58b95
test("models resolve --launch-words prints one described certifier rung's substituted vector one word per line, in the round's rotated order", () => {
  const f = fixture(["acme", "codex"]);
  assert.equal(gdd(f, ["models", "provider", "add", "--file", descFile(f), "--approved-by", "tester"]).ok, true);
  assert.equal(gdd(f, ["models", "set", "--role", "certifier", "--rung", "codex m0 high", "--rung", "acme m1 high", "--rotate", "1", "--approved-by", "tester"]).ok, true);
  const prompt = join(f.root, "prompt.txt");
  writeFileSync(prompt, "Read the brief at /tmp/brief.md and judge it.");
  const expected = ["run", "--model", "m1", "--effort", "4", "--mode", "read-only", "--allow", "./gdd", "--cwd", f.root, "Read the brief at /tmp/brief.md and judge it."];
  // Round 1 starts on rung 1 (acme): index 0 of the rotated order is acme.
  const rotated = launchWords(f, ["--rung-index", "0", "--round", "1", "--prompt-file", prompt]);
  assert.equal(rotated.status, 0, rotated.stdout + rotated.stderr);
  assert.equal(rotated.stdout, expected.map((word) => `${word}\n`).join(""));
  // Without a round the ladder order holds: index 1 is acme.
  assert.equal(launchWords(f, ["--rung-index", "1", "--prompt-file", prompt]).stdout, rotated.stdout);
  const refusals = [
    [["--rung-index", "1", "--round", "1", "--prompt-file", prompt], "invalid_value", /codex.*not a described provider/],
    [["--rung-index", "2", "--prompt-file", prompt], "invalid_value", /--rung-index/],
    [["--rung-index", "-1", "--prompt-file", prompt], "invalid_value", /--rung-index/],
    [["--prompt-file", prompt], "missing_argument", /rung-index/],
    [["--rung-index", "1"], "missing_argument", /prompt-file/],
    [["--rung-index", "1", "--prompt-file", join(f.root, "absent.txt")], "invalid_value", /--prompt-file/],
  ];
  writeFileSync(join(f.root, "empty.txt"), "");
  refusals.push([["--rung-index", "1", "--prompt-file", join(f.root, "empty.txt")], "invalid_value", /--prompt-file.*empty/]);
  writeFileSync(join(f.root, "two-lines.txt"), "line one\nline two");
  refusals.push([["--rung-index", "1", "--prompt-file", join(f.root, "two-lines.txt")], "invalid_value", /newline/]);
  for (const [args, code, message] of refusals) {
    const refused = launchWords(f, args);
    assert.equal(refused.status, 1, `${args.join(" ")}: ${refused.stdout}`);
    assert.equal(refused.stdout, "", `${args.join(" ")} prints nothing on stdout`);
    const error = JSON.parse(refused.stderr);
    assert.equal(error.code, code, refused.stderr);
    assert.match(error.message, message);
  }
  const notDir = launchWords(f, ["--rung-index", "1", "--prompt-file", prompt], prompt);
  assert.equal(notDir.status, 1);
  assert.equal(notDir.stdout, "");
  assert.match(JSON.parse(notDir.stderr).message, /--workspace .* is not a readable directory/);
});

/** A described provider naming api_key_env, whose CLI logs its words and the variable it was handed. */
function keyedProvider(f, keyEnv = "GDD_TEST_ACME_KEY") {
  writeFileSync(join(f.bin, "acme"), `#!/bin/sh\nprintf 'acme %s | key=%s\\n' "$*" "\${${keyEnv}-<unset>}" >> "${f.log.replace(/\\/g, "/")}"\necho done\n`);
  chmodSync(join(f.bin, "acme"), 0o755);
  return descFile(f, (d) => ({ ...d, api_key_env: keyEnv, launch: ["run", "--key-var", "{api_key_env}", "--key-file=/env/{api_key_env}", ...d.launch.slice(1)] }));
}

// verifies: B-c6d58b95
test("a described provider naming api_key_env launches with the variable exported and {api_key_env} expanded to its name, never its value", () => {
  const f = fixture();
  const added = gdd(f, ["models", "provider", "add", "--file", keyedProvider(f), "--approved-by", "tester"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(JSON.parse(modelsText(f)).providers.acme.api_key_env, "GDD_TEST_ACME_KEY");
  assert.equal(gdd(f, ["models", "set", "--role", "advisor", "--rung", "acme m1 low", "--approved-by", "tester"]).ok, true);
  const key = { GDD_TEST_ACME_KEY: "sk-secret-value" };
  const resolved = gdd(f, ["models", "resolve", "--role", "advisor"], key);
  assert.deepEqual(resolved.rungs[0], { provider: "acme", model: "m1", reasoning: "low", reachable: true, command: "acme" });
  const dry = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId, "--dry-run"], key);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(normalized(f, dry.command_line), "<WS>/bin/acme run --key-var GDD_TEST_ACME_KEY --key-file=/env/GDD_TEST_ACME_KEY --model m1 --effort 2 --mode read-only --allow ./gdd --cwd <WS> <PROMPT>");
  const result = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId], key);
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  const line = readFileSync(f.log, "utf8");
  assert.ok(line.startsWith("acme run --key-var GDD_TEST_ACME_KEY --key-file=/env/GDD_TEST_ACME_KEY --model m1"), line);
  assert.ok(line.trimEnd().endsWith("| key=sk-secret-value"), line);
  assert.equal(line.split("sk-secret-value").length, 2, `the value reaches the child only as the variable: ${line}`);
  assert.equal(modelsText(f).includes("sk-secret-value"), false);
  // Set but empty counts as set, as it does for a served rung.
  assert.equal(gdd(f, ["models", "resolve", "--role", "advisor"], { GDD_TEST_ACME_KEY: "" }).rungs[0].reachable, true);
  // certify.sh's vector expands the placeholder to the name as well.
  assert.equal(gdd(f, ["models", "set", "--role", "certifier", "--rung", "acme m1 high", "--approved-by", "tester"]).ok, true);
  const prompt = join(f.root, "prompt.txt");
  writeFileSync(prompt, "judge it");
  const words = spawnSync(process.execPath, [controller, "models", "resolve", "--role", "certifier", "--launch-words", "--rung-index", "0", "--prompt-file", prompt, "--workspace", f.root],
    { encoding: "utf8", env: withPath({ ...process.env, HOME: f.home, ...key }, f.pathEnv) });
  assert.equal(words.status, 0, words.stderr);
  assert.deepEqual(words.stdout.split(/\r?\n/).slice(0, 4), ["run", "--key-var", "GDD_TEST_ACME_KEY", "--key-file=/env/GDD_TEST_ACME_KEY"]);
  assert.equal(words.stdout.includes("sk-secret-value"), false);
});

// verifies: B-c6d58b95
test("a described provider whose api_key_env is unset is reported unreachable as api_key_unset and passed over, not launched", () => {
  const f = fixture(["codex"]);
  assert.equal(gdd(f, ["models", "provider", "add", "--file", keyedProvider(f), "--approved-by", "tester"]).ok, true);
  assert.equal(gdd(f, ["models", "set", "--role", "advisor", "--rung", "acme m1 low", "--rung", "codex m2 low", "--approved-by", "tester"]).ok, true);
  const resolved = gdd(f, ["models", "resolve", "--role", "advisor"]);
  assert.deepEqual(resolved.rungs[0], { provider: "acme", model: "m1", reasoning: "low", reachable: false, unreachable_reason: "api_key_unset", command: null });
  const next = gdd(f, ["next", "--goal", f.goalId]);
  assert.equal(next.ok, true, JSON.stringify(next));
  const result = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId]);
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  assert.equal(result.tried[0].outcome, "unreachable: api_key_unset", JSON.stringify(result.tried));
  assert.deepEqual(result.rung, { provider: "codex", model: "m2", reasoning: "low" });
  const log = readFileSync(f.log, "utf8");
  assert.equal(log.includes("acme "), false, log);
  // A provider naming no api_key_env stays reachable whatever the environment holds.
  assert.equal(gdd(f, ["models", "provider", "add", "--file", descFile(f), "--approved-by", "tester"]).ok, true);
  assert.equal(gdd(f, ["models", "resolve", "--role", "advisor"]).rungs[0].reachable, true);
});

// The command lines `gdd run --dry-run` printed for the built-in providers
// before provider descriptions existed, workspace and brief stood in for.
const BUILTIN_LINES = {
  coder: {
    codex: "codex exec -m m1 -c model_reasoning_effort=high -s workspace-write --color never -C <WS> --skip-git-repo-check <PROMPT>",
    claude: "<WS>/bin/claude --print --model m1 --effort high --permission-mode acceptEdits --allowedTools Bash\\(./gdd:\\*\\)\\,Bash\\(node:\\*\\)\\,Bash\\(git\\ status:\\*\\)\\,Bash\\(git\\ diff:\\*\\) -- <PROMPT>",
    copilot: "<WS>/bin/copilot -p <PROMPT> -s --model m1 --reasoning-effort high --no-ask-user --no-auto-update --no-custom-instructions --allow-all-tools --add-dir <WS>",
  },
  advisor: {
    codex: "codex exec -m m1 -c model_reasoning_effort=high -s workspace-write --color never -C <WS> --skip-git-repo-check <PROMPT>",
    claude: "<WS>/bin/claude --print --model m1 --effort high --permission-mode default --allowedTools Read\\,Grep\\,Glob\\,Bash\\(./gdd:\\*\\)\\,Bash\\(node\\ .gdd-controller/gdd.mjs:\\*\\) --disallowedTools Edit\\,Write\\,NotebookEdit -- <PROMPT>",
    copilot: "<WS>/bin/copilot -p <PROMPT> -s --model m1 --reasoning-effort high --no-ask-user --no-auto-update --no-custom-instructions --deny-tool write --deny-tool edit --allow-tool shell\\(cat:\\*\\) --allow-tool shell\\(node\\ .gdd-controller/gdd.mjs\\ status:\\*\\) --allow-tool shell\\(node\\ .gdd-controller/gdd.mjs\\ next:\\*\\) --allow-tool shell\\(node\\ .gdd-controller/gdd.mjs\\ audit:\\*\\) --allow-tool shell\\(node\\ .gdd-controller/gdd.mjs\\ behaviors:\\*\\) --allow-tool shell\\(node\\ .gdd-controller/gdd.mjs\\ models\\ show:\\*\\) --allow-tool shell\\(node\\ .gdd-controller/gdd.mjs\\ models\\ resolve:\\*\\) --allow-tool shell\\(grep:\\*\\) --allow-tool shell\\(ls:\\*\\) --allow-tool shell\\(nl:\\*\\) --allow-tool shell\\(head:\\*\\) --allow-tool shell\\(tail:\\*\\) --allow-tool shell\\(./gdd:\\*\\) --allow-tool shell\\(node\\ .gdd-controller/gdd.mjs:\\*\\) --add-dir <WS>",
  },
};

// verifies: B-9eb0f797, B-c6d58b95
test("codex, claude, and copilot keep their CLI dry-run lines while grok cuts over to ACP", () => {
  const f = fixture(["codex", "claude", "grok", "copilot"]);
  for (const [role, lines] of Object.entries(BUILTIN_LINES)) {
    for (const [provider, expected] of Object.entries(lines)) {
      assert.equal(gdd(f, ["models", "set", "--role", role, "--rung", `${provider} m1 high`, "--approved-by", "tester"]).ok, true);
      const result = gdd(f, ["run", "--role", role, "--goal", f.goalId, "--dry-run"]);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(normalized(f, result.command_line), expected, `${provider} ${role}`);
    }
    assert.equal(gdd(f, ["models", "set", "--role", role, "--rung", "grok m1 high", "--approved-by", "tester"]).ok, true);
    const grokDry = gdd(f, ["run", "--role", role, "--goal", f.goalId, "--dry-run"]);
    assert.equal(grokDry.ok, true, JSON.stringify(grokDry));
    const expectedPerm = role === "coder" ? "acceptEdits" : "default";
    assert.match(grokDry.command_line, new RegExp(`acp-rung\\.mjs'?\\s+# target: .*[/\\\\]grok'? --permission-mode ${expectedPerm} agent --no-leader stdio$`));
  }
});

// verifies: B-c6d58b95
test("gdd run records usage for a described provider whose description names a usage reader", () => {
  const f = fixture();
  const sessions = join(f.root, "claude-sessions");
  mkdirSync(sessions);
  const writer = join(f.root, "write-session.mjs");
  writeFileSync(writer, `
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const root = process.env.GDD_TEST_WS;
const dir = join(process.env.GDD_CLAUDE_SESSION_ROOT, root.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(dir, { recursive: true });
const line = JSON.stringify({ type: "assistant", timestamp: "2026-10-28T12:00:01.000Z", cwd: root, sessionId: "s1", effort: "low",
  message: { id: "m1", model: "m1", usage: { input_tokens: 9, output_tokens: 3 }, content: [{ type: "text", text: "x" }] } });
writeFileSync(join(dir, "session.jsonl"), line + "\\n");
console.log("done");
`);
  writeFileSync(join(f.bin, "acme"), `#!/bin/sh\nexec node "${writer.replace(/\\/g, "/")}"\n`);
  chmodSync(join(f.bin, "acme"), 0o755);
  assert.equal(gdd(f, ["models", "provider", "add", "--file", descFile(f, (d) => ({ ...d, usage: "claude" })), "--approved-by", "tester"]).ok, true);
  assert.equal(gdd(f, ["models", "set", "--role", "coder", "--rung", "acme m1 low", "--approved-by", "tester"]).ok, true);
  const env = { GDD_TEST_WS: f.root, GDD_CLAUDE_SESSION_ROOT: sessions };
  const result = gdd(f, ["run", "--role", "coder", "--goal", f.goalId], env);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  assert.equal(result.usage_recorded, 1, JSON.stringify(result));
});

/** Directories holding the named files, none executable, as a Windows PATH would list them. */
function windowsDirs(layout) {
  const root = fixtureDir("gdd-winpath-");
  return Object.entries(layout).map(([dirName, files]) => {
    const dir = join(root, dirName);
    mkdirSync(dir, { recursive: true });
    for (const file of files) writeFileSync(join(dir, file), "");
    return dir;
  });
}

// verifies: B-c304a7db
test("on win32 claude, codex and grok are each found as name.exe and as name.cmd and resolve to the bare command", () => {
  for (const provider of ["claude", "codex", "grok"]) {
    for (const extension of [".exe", ".cmd"]) {
      const [empty, bin] = windowsDirs({ empty: [], bin: [provider + extension] });
      assert.equal(cliCommand(provider, { PATH: `${empty};${bin}` }, "win32"), provider, provider + extension);
      assert.equal(cliCommand(provider, { PATH: `${empty};${bin}`, PATHEXT: ".COM;.EXE;.BAT;.CMD" }, "win32"), provider, provider + extension);
    }
  }
});

// verifies: B-c304a7db
test("on win32 a PATH entry containing spaces, quoted or not, is searched", () => {
  const [bin] = windowsDirs({ "Program Files/Open AI": ["codex.exe"] });
  assert.equal(cliCommand("codex", { PATH: `C:\\nowhere;${bin}` }, "win32"), "codex");
  assert.equal(cliCommand("codex", { PATH: `"${bin}";C:\\nowhere` }, "win32"), "codex");
});

// verifies: B-c304a7db
test("on win32 PATH and PATHEXT are read under any casing and only PATHEXT extensions are tried", () => {
  const [bin] = windowsDirs({ bin: ["claude.cmd", "grok.ps1", "codex"] });
  assert.equal(cliCommand("claude", { Path: bin, PathExt: ".EXE;.CMD" }, "win32"), "claude");
  assert.equal(cliCommand("claude", { Path: bin, PathExt: ".EXE" }, "win32"), null);
  assert.equal(cliCommand("grok", { Path: bin }, "win32"), null);
  assert.equal(cliCommand("grok", { Path: bin, PATHEXT: ".PS1" }, "win32"), "grok");
  assert.equal(cliCommand("codex", { Path: bin }, "win32"), "codex", "the bare name is accepted too");
});

// verifies: B-c304a7db
test("on win32 a PATHEXT item that is not a dot and an extension is passed over", () => {
  const [bin] = windowsDirs({ bin: ["claude.cmd", "grokexe"], "bin/codex.d": ["x"] });
  assert.equal(cliCommand("grok", { PATH: bin, PATHEXT: "exe;;.CMD" }, "win32"), null);
  assert.equal(cliCommand("codex", { PATH: bin, PATHEXT: ".d/x;.d\\x;.CMD" }, "win32"), null);
  assert.equal(cliCommand("claude", { PATH: bin, PATHEXT: "exe;;.CMD" }, "win32"), "claude");
});

// verifies: B-c304a7db
test("on win32 nothing found, a directory of that name, and an empty PATH give no command", () => {
  const [bin, other] = windowsDirs({ bin: ["other.exe"], other: [] });
  mkdirSync(join(other, "claude.exe"));
  assert.equal(cliCommand("claude", { PATH: `${bin};${other}` }, "win32"), null);
  assert.equal(cliCommand("claude", { PATH: "" }, "win32"), null);
  assert.equal(cliCommand("claude", {}, "win32"), null);
  assert.equal(cliCommand("copilot", { PATH: bin }, "win32"), null);
});

// verifies: B-c304a7db
test("off win32 the lookup is unchanged: name.exe is not found, PATH splits on the platform delimiter, and the file must be executable", () => {
  const [bin, plain] = windowsDirs({ bin: ["claude.exe", "codex.cmd", "grok"], plain: ["claude"] });
  chmodSync(join(bin, "claude.exe"), 0o755);
  chmodSync(join(bin, "grok"), 0o644);
  chmodSync(join(plain, "claude"), 0o755);
  assert.equal(cliCommand("claude", { PATH: bin }, "linux"), null);
  assert.equal(cliCommand("codex", { PATH: bin, PATHEXT: ".CMD" }, "linux"), null);
  // NTFS has no POSIX execute bit: chmodSync(0o644) only clears READONLY, so X_OK remains true on Windows hosts.
  if (process.platform !== "win32") assert.equal(cliCommand("grok", { PATH: bin }, "linux"), null, "not executable");
  // On Windows hosts, real temp directories start with a drive letter ("C:\\..."), whose ":" matches POSIX PATH's delimiter.
  if (process.platform !== "win32") assert.equal(cliCommand("claude", { PATH: `${bin};${plain}` }, "linux"), null, "';' does not separate entries");
  assert.equal(cliCommand("claude", { Path: plain }, "linux"), null, "only PATH is read");
  assert.equal(cliCommand("claude", { PATH: `${bin}:${plain}` }, "linux"), "claude");
  assert.equal(cliCommand("claude", { PATH: `${bin}:${plain}` }, "darwin"), "claude");
});

// verifies: B-c304a7db
test("models resolve on win32 reports claude, codex and grok rungs reachable with the bare command, and unreachable with none on PATH", () => {
  const f = fixture();
  const processRoot = fileURLToPath(new URL("..", import.meta.url));
  const set = gdd(f, ["models", "set", "--role", "coder", "--rung", "claude m1 high", "--rung", "codex m2 high", "--rung", "grok m3 high", "--approved-by", "tester"]);
  assert.equal(set.ok, true, JSON.stringify(set));
  const [bin] = windowsDirs({ "Program Files/bin": ["claude.exe", "codex.cmd", "grok.exe"] });
  const found = resolveRotatedLadder(processRoot, f.root, "coder", null, { Path: `C:\\nowhere;${bin}` }, { platform: "win32" }).rungs;
  assert.deepEqual(found.map((rung) => [rung.provider, rung.reachable, rung.command]), [["claude", true, "claude"], ["codex", true, "codex"], ["grok", true, "grok"]]);
  const posix = resolveRotatedLadder(processRoot, f.root, "coder", null, { PATH: bin }, { platform: "linux" }).rungs;
  assert.deepEqual(posix.map((rung) => [rung.provider, rung.reachable, rung.command]), [["claude", false, null], ["codex", false, null], ["grok", false, null]]);
});

// verifies: B-afe7a66c, B-c304a7db, B-c6d58b95
test("a gemini rung takes only agy's effort levels, resolves to agy on PATH, and its name is reserved from described providers", () => {
  const f = fixture(["agy"]);
  const file = join(f.root, ".gdd/models.json");
  for (const level of ["low", "medium", "high", "xhigh", "max"]) {
    const set = gdd(f, ["models", "set", "--role", "coder", "--rung", `gemini gemini-4-neon-high ${level}`, "--approved-by", "rodney"]);
    assert.equal(set.ok, true, JSON.stringify(set));
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).roles.coder, [{ provider: "gemini", model: "gemini-4-neon-high", reasoning: level }]);
  }
  const before = readFileSync(file, "utf8");
  for (const level of ["none", "minimal"]) {
    const refused = gdd(f, ["models", "set", "--role", "coder", "--rung", `gemini gemini-4-neon-high ${level}`, "--approved-by", "rodney"]);
    assert.equal(refused.ok, false, level);
    assert.equal(refused.code, "invalid_value", level);
    assert.match(refused.message, /gemini.*low\|medium\|high\|xhigh\|max/, level);
    // Another provider still takes the level, so the refusal is gemini's own.
    assert.equal(gdd(f, ["models", "set", "--role", "tasker", "--rung", `codex gpt-5.6-sol ${level}`, "--approved-by", "rodney", "--dry-run"]).ok, true, level);
  }
  assert.equal(readFileSync(file, "utf8"), before);
  // The schema holds the same closed set, so a hand-written ladder cannot slip one past models set.
  const stored = JSON.parse(before);
  for (const level of ["none", "minimal"]) {
    const bad = { ...stored, roles: { ...stored.roles, coder: [{ provider: "gemini", model: "gemini-4-neon-high", reasoning: level }] } };
    assert.notEqual(validateAgainst(processRoot, "models.schema.json", bad, "models.json").length, 0, level);
    writeFileSync(file, JSON.stringify(bad));
    const read = gdd(f, ["models", "show"]);
    assert.equal(read.ok, false, level);
    assert.equal(read.code, "malformed_models", level);
  }
  writeFileSync(file, before);
  assert.equal(validateAgainst(processRoot, "models.schema.json", stored, "models.json").length, 0);

  // gemini resolves to agy on PATH, named as the bare executable; absent, it is unreachable with no command.
  const withAgy = gdd(f, ["models", "resolve", "--role", "coder"]);
  assert.deepEqual(withAgy.rungs[0], { provider: "gemini", model: "gemini-4-neon-high", reasoning: "max", reachable: true, command: "agy" });
  const noAgyBin = join(f.root, "no-agy-bin");
  mkdirSync(noAgyBin);
  for (const name of ["gemini", "codex"]) {
    writeFileSync(join(noAgyBin, name), "#!/bin/sh\necho ok\n");
    chmodSync(join(noAgyBin, name), 0o755);
  }
  const withoutAgy = gdd(f, ["models", "resolve", "--role", "coder"], { PATH: noAgyBin });
  assert.deepEqual(withoutAgy.rungs[0], { provider: "gemini", model: "gemini-4-neon-high", reasoning: "max", reachable: false, command: null });

  // gemini is built in, so no described provider may take its name.
  const description = join(f.root, "gemini-provider.json");
  writeFileSync(description, JSON.stringify({
    name: "gemini", command: "agy", launch: ["-p", "{prompt}", "--model", "{model}", "{permissions}"],
    permissions: { read_only: ["--sandbox"], workspace_write: [] },
    reasoning: { none: [], minimal: [], low: [], medium: [], high: [], xhigh: [], max: [] }, usage: "none",
  }));
  const reserved = gdd(f, ["models", "provider", "add", "--file", description, "--approved-by", "rodney"]);
  assert.equal(reserved.ok, false);
  assert.equal(reserved.code, "invalid_value");
  assert.match(reserved.message, /name/);
  assert.equal(readFileSync(file, "utf8"), before);
});

// verifies: B-c6d58b95, B-afe7a66c, B-c304a7db, B-e66944f0, B-dbffe079
test("protocol: \"acp\" provider descriptions validate closed schema, enforce read_only placement, resolve protocol before command, and fix win32 drive roots", () => {
  const f = fixture(["codex"]);
  const cliExplicit = join(f.root, "cli-explicit.json");
  writeFileSync(cliExplicit, JSON.stringify({
    name: "acme-cli",
    protocol: "cli",
    command: "codex",
    launch: ["run", "--model", "{model}", "{reasoning}", "{permissions}", "{prompt}"],
    permissions: { read_only: ["--ro"], workspace_write: ["--rw"] },
    reasoning: { none: [], minimal: [], low: [], medium: [], high: [], xhigh: [], max: [] },
    usage: "none",
  }));
  const addCli = gdd(f, ["models", "provider", "add", "--file", cliExplicit, "--approved-by", "rodney"]);
  assert.equal(addCli.ok, true, JSON.stringify(addCli));

  const validAcp = {
    name: "custom-acp",
    protocol: "acp",
    command: "custom-acp-cli",
    args: ["--acp", "--stdio"],
    permissions: { read_only: "plan", workspace_write: "accept-edits" },
    config_options: { model: "model", reasoning: "reasoning_effort", mode: "mode" },
    usage: "acp",
    api_key_env: "CUSTOM_ACP_KEY",
  };
  const acpFile = join(f.root, "valid-acp.json");
  writeFileSync(acpFile, JSON.stringify(validAcp));
  const addAcp = gdd(f, ["models", "provider", "add", "--file", acpFile, "--approved-by", "rodney"]);
  assert.equal(addAcp.ok, true, JSON.stringify(addAcp));

  // Invalid discriminated union variants refuse with invalid_value naming the offending field.
  for (const [mutator, pattern] of [
    [(d) => ({ ...d, protocol: "grpc" }), /protocol/],
    [(d) => ({ ...d, launch: ["bad"] }), /launch/],
    [(d) => ({ ...d, reasoning: { low: [] } }), /reasoning/],
    [(d) => ({ ...d, permissions: { read_only: "unsafe", workspace_write: "accept-edits" } }), /permissions\.read_only/],
    [(d) => ({ ...d, permissions: { read_only: "plan", workspace_write: "unsafe" } }), /permissions\.workspace_write/],
    [(d) => ({ ...d, config_options: { model: "model", bogus: "x" } }), /config_options\.bogus/],
    [(d) => ({ ...d, args: [""] }), /args/],
    [() => ({ name: "badcli", protocol: "cli", command: "codex", launch: ["{model}", "{permissions}", "{prompt}"], permissions: { read_only: [], workspace_write: [] }, reasoning: { none: [], minimal: [], low: [], medium: [], high: [], xhigh: [], max: [] }, usage: "none", args: ["--x"] }), /args/],
  ]) {
    const badPath = join(f.root, "bad-acp.json");
    writeFileSync(badPath, JSON.stringify(mutator(validAcp)));
    const refused = gdd(f, ["models", "provider", "add", "--file", badPath, "--approved-by", "rodney"]);
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.code, "invalid_value");
    assert.match(refused.message, pattern);
  }

  // read_only: null refuses read-only roles and certifier, while coder allows it.
  const writeOnlyAcpPath = join(f.root, "write-only-acp.json");
  writeFileSync(writeOnlyAcpPath, JSON.stringify({
    name: "writer-acp",
    protocol: "acp",
    command: "codex",
    permissions: { read_only: null, workspace_write: "allow-all" },
    usage: "acp",
  }));
  assert.equal(gdd(f, ["models", "provider", "add", "--file", writeOnlyAcpPath, "--approved-by", "rodney"]).ok, true);
  assert.equal(gdd(f, ["models", "set", "--role", "advisor", "--rung", "writer-acp m1 high", "--approved-by", "rodney"]).code, "invalid_value");
  assert.equal(gdd(f, ["models", "set", "--role", "certifier", "--rung", "writer-acp m1 high", "--approved-by", "rodney"]).code, "invalid_value");
  assert.equal(gdd(f, ["models", "set", "--role", "coder", "--rung", "writer-acp m1 high", "--approved-by", "rodney"]).ok, true);

  // Reachability on PATH + api_key_env, protocol serialized BEFORE command, --acp-description, and --launch-words refusal.
  const cliBin = join(f.bin, "custom-acp-cli");
  writeFileSync(cliBin, `#!/bin/sh\necho SHOULD_NOT_SPAWN > "${join(f.root, "spawned.txt").replace(/\\/g, "/")}"\nexit 99\n`, { mode: 0o755 });
  assert.equal(gdd(f, ["models", "set", "--role", "certifier", "--rung", "custom-acp m1 high", "--approved-by", "rodney"]).ok, true);
  const unsetResolve = gdd(f, ["models", "resolve", "--role", "certifier"]);
  assert.deepEqual(unsetResolve.rungs[0], { provider: "custom-acp", model: "m1", reasoning: "high", reachable: false, unreachable_reason: "api_key_unset", protocol: "acp", command: null });
  const setResolve = gdd(f, ["models", "resolve", "--role", "certifier"], { CUSTOM_ACP_KEY: "secret" });
  assert.deepEqual(setResolve.rungs[0], { provider: "custom-acp", model: "m1", reasoning: "high", reachable: true, protocol: "acp", command: "custom-acp-cli" });
  assert.deepEqual(Object.keys(setResolve.rungs[0]), ["provider", "model", "reasoning", "reachable", "protocol", "command"]);
  assert.equal(gdd(f, ["next", "--goal", f.goalId], { CUSTOM_ACP_KEY: "secret" }).ok, true);
  assert.equal(existsSync(join(f.root, "spawned.txt")), false, "models resolve and next must never spawn ACP binary");

  const acpDesc = gdd(f, ["models", "resolve", "--role", "certifier", "--acp-description", "--rung-index", "0"], { CUSTOM_ACP_KEY: "secret" });
  assert.equal(acpDesc.ok, true, JSON.stringify(acpDesc));
  assert.equal(acpDesc.description.protocol, "acp");
  const promptFile = join(f.root, "p.txt");
  writeFileSync(promptFile, "check");
  const wordsRefused = spawnSync(process.execPath, [controller, "--workspace", f.root, "models", "resolve", "--role", "certifier", "--launch-words", "--rung-index", "0", "--prompt-file", promptFile], { encoding: "utf8" });
  assert.notEqual(wordsRefused.status, 0);
  assert.match(wordsRefused.stderr, /invalid_value|--launch-words/);

  // FIND-0012: resolveWindowsCommand preserves C:\ drive root when splitting full-path C:\tool on win32.
  const winRootRes = resolveWindowsCommand("C:\\tool", { PATHEXT: ".EXE;.CMD" }, {
    platform: "win32",
    isFile: (p) => p === "C:\\tool.exe",
    hostAdapter: "linux",
  });
  assert.equal(winRootRes.file, "C:\\tool.exe");
});
