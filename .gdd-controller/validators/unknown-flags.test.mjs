// Process designer: Rodney Willis
// Every command refuses a flag it does not read: the dispatcher derives the
// accepted set from the contract (global flags plus the command's own) and
// refuses `unknown_flag` naming the command and the flag before any command
// code runs, so a mistyped `--aproved-by` never runs as though no approval
// were given. Help, repeated flags and boolean flags read as they did.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { generateContract } from "../lib/contract.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const NOW = "2026-11-06T12:00:00Z";
const FIXTURE_NONE = ["--input-form", "none|unknown flag fixtures create a goal only to refuse a flag on it"];

function gdd(root, args) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", NOW, ...args], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

/**
 * Run the controller without waiting, so a sweep over every command finishes
 * in seconds. Should the gate ever let a command run, it runs inside the
 * fixture: the working directory and GDD_HOME are both there.
 */
function gddAsync(root, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [controller, ...args, "--workspace", root, "--now", NOW],
      { cwd: root, env: { ...process.env, GDD_HOME: join(root, "gdd-home") } });
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.on("close", (status) => {
      try { resolve({ ...JSON.parse(stdout), status }); } catch { resolve({ ok: null, raw: stdout, status }); }
    });
  });
}

async function eachLimited(items, limit, run) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await run(items[index]);
    }
  }));
  return results;
}

/** A digest of every file under .gdd, path and bytes, so a refusal that wrote anything shows. */
function stateDigest(root) {
  const hash = createHash("sha256");
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else hash.update(path).update("\0").update(readFileSync(path)).update("\0");
    }
  };
  walk(join(root, ".gdd"));
  return hash.digest("hex");
}

function workspace() {
  const root = fixtureDir("gdd-unknown-flags-");
  assert.equal(gdd(root, ["init"]).ok, true);
  return root;
}

function startGoal(root) {
  const captured = gdd(root, ["behavior", "capture", "--statement", "The fixture endpoint answers with a stale body.",
    "--applies-to", "test/fixture.ts", "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const started = gdd(root, ["goal", "start", "--title", "refuse a typo", "--slug", "refuse-a-typo",
    "--outcome", "The fixture endpoint answers with a fresh body", "--success", "The endpoint answers fresh",
    ...FIXTURE_NONE, "--from-defect", captured.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  return started.goal_id;
}

// verifies: B-5eda26cb
test("goal accept given --aproved-by refuses unknown_flag naming the command and the flag, and writes nothing", () => {
  const root = workspace();
  const goalId = startGoal(root);
  const before = stateDigest(root);
  for (const form of [["--aproved-by", "Rodney Willis"], ["--aproved-by=Rodney Willis"]]) {
    const result = gdd(root, ["goal", "accept", "--goal", goalId, ...form]);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.code, "unknown_flag", JSON.stringify(result));
    assert.deepEqual(result.details, { command: "goal accept", flag: "aproved-by" });
    assert.match(result.message, /goal accept/);
    assert.match(result.message, /--aproved-by/);
    assert.equal(result.status, 1);
    assert.equal(stateDigest(root), before, "the refusal wrote to .gdd");
  }
});

// verifies: B-5eda26cb
test("every command accepts its own contract flags and the global readers, and refuses any other flag by name", async () => {
  const root = workspace();
  const before = stateDigest(root);
  const contract = generateContract(processRoot);
  const names = Object.keys(contract.commands);
  assert.ok(names.length > 100, `only ${names.length} commands in the contract`);
  const globals = Object.keys(contract.global_flags).filter((flag) => flag !== "workspace" && flag !== "now");
  const failures = [];
  await eachLimited(names, 12, async (name) => {
    const own = Object.keys(contract.commands[name].flags).filter((flag) => !globals.includes(flag) && flag !== "workspace" && flag !== "now");
    // Every flag the contract lets this command read, each with an inline
    // value so none is bare, then one flag no command reads, last: the
    // refusal must name that one and no accepted flag before it.
    const accepted = [...globals, ...own].map((flag) => `--${flag}=x`);
    const result = await gddAsync(root, [...name.split(" "), ...accepted, "--zz-not-a-flag=x"]);
    // A retired or renamed command reads nothing and answers with its replacement instead.
    const codes = contract.commands[name].refusal_codes;
    if (codes.length && codes.every((code) => code === "retired_command" || code === "renamed_command")) {
      if (result.code !== codes[0] || !result.details?.replacement) failures.push(`${name}: ${result.code ?? result.raw} ${JSON.stringify(result.details)}`);
      return;
    }
    const expected = { command: name, flag: "zz-not-a-flag" };
    if (result.code !== "unknown_flag" || JSON.stringify(result.details) !== JSON.stringify(expected)) {
      failures.push(`${name}: ${result.code ?? result.raw} ${JSON.stringify(result.details)}`);
    }
  });
  assert.deepEqual(failures, []);
  assert.equal(stateDigest(root), before, "a refused flag wrote to .gdd");
});

// verifies: B-5eda26cb
test("test all refuses a flag only the command it delegates to reads, before any suite runs", () => {
  const root = workspace();
  const goalId = startGoal(root);
  const before = stateDigest(root);
  for (const flag of ["criterion", "approved-by", "behavior", "report"]) {
    const result = gdd(root, ["test", "all", "--goal", goalId, "--dry-run", `--${flag}`, "x"]);
    assert.equal(result.code, "unknown_flag", JSON.stringify(result));
    assert.deepEqual(result.details, { command: "test all", flag });
    assert.equal(result.status, 1);
  }
  assert.equal(stateDigest(root), before, "the refusal wrote to .gdd");
});

// verifies: B-5eda26cb
test("help accepts the global readers and refuses any other flag by name", () => {
  const { global_flags: globals } = generateContract(processRoot);
  const run = (args) => {
    const result = spawnSync(process.execPath, [controller, ...args], { encoding: "utf8" });
    return { ...JSON.parse(result.stdout), status: result.status };
  };
  for (const args of [["help", "--zz-not-a-flag=x", "--json"], ["help", "--zz-not-a-flag"]]) {
    const result = run(args);
    assert.equal(result.code, "unknown_flag", `${args.join(" ")}: ${JSON.stringify(result)}`);
    assert.deepEqual(result.details, { command: "help", flag: "zz-not-a-flag" });
    assert.match(result.message, /help does not accept --zz-not-a-flag/);
    assert.equal(result.status, 1);
  }
  const accepted = run(["help", ...Object.keys(globals).map((flag) => `--${flag}=x`), "--json"]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.ok(accepted.commands.includes("goal accept"));
});

// verifies: B-5eda26cb
test("a flag a command reads only to refuse it is in that command's contract, so its own refusal still answers", () => {
  const { commands } = generateContract(processRoot);
  for (const name of ["goal amend", "finding waive", "behavior remove"]) {
    for (const flag of ["chose", "rejected", "autonomous-reason"]) {
      assert.ok(commands[name].flags[flag], `${name} reads --${flag} through an inline list but its contract omits it`);
    }
  }
  const root = workspace();
  const goalId = startGoal(root);
  const result = gdd(root, ["goal", "amend", "--goal", goalId, "--chose", "a"]);
  assert.notEqual(result.code, "unknown_flag", JSON.stringify(result));
});

// verifies: B-5e8cc1fc, B-587a518e
test("help, repeated flags and boolean flags read as they did before every command refused unread flags", () => {
  const root = workspace();
  const goalId = startGoal(root);
  const help = spawnSync(process.execPath, [controller, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  for (const args of [[], ["help"], ["-h"]]) {
    assert.equal(spawnSync(process.execPath, [controller, ...args], { encoding: "utf8" }).stdout, help.stdout);
  }
  assert.match(help.stdout, /Global flags/);
  const listed = JSON.parse(spawnSync(process.execPath, [controller, "help", "--json"], { encoding: "utf8" }).stdout);
  assert.equal(listed.ok, true);
  assert.ok(listed.commands.includes("goal accept"));

  // A repeated single-value flag reads its last value.
  const repeated = gdd(root, ["status", "--goal", "no-such-goal", "--goal", goalId]);
  assert.equal(repeated.ok, true, JSON.stringify(repeated));
  assert.equal(repeated.goal_id, goalId);
  // A bare repeatable flag still refuses missing_argument, on a command that never reads it.
  const bare = gdd(root, ["status", "--changed"]);
  assert.equal(bare.code, "missing_argument", JSON.stringify(bare));
  assert.equal(bare.details.flag, "changed");
  // A boolean flag never consumes the command name that follows it.
  const leading = gdd(root, ["--json", "status", "--goal", goalId]);
  assert.equal(leading.ok, true, JSON.stringify(leading));
  assert.equal(leading.command, "status");
  const off = gdd(root, ["status", "--goal", goalId, "--full=false"]);
  assert.equal(off.ok, true, JSON.stringify(off));
});
