// Process designer: Rodney Willis
// Asking a command for help runs nothing: `--help` or `-h` anywhere in argv
// prints that command's usage and exits 0 before its flags are refused or its
// context is made, so `test all --help` never starts a suite run and no
// command writes a record because help was asked of it.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const NOW = "2026-11-10T12:00:00Z";

/** Run the controller in the fixture with stdin closed, so a command that ran instead of answering help cannot wait on input. */
function gddAsync(root, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [controller, ...args, "--workspace", root, "--now", NOW],
      { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GDD_HOME: join(root, "gdd-home") } });
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.on("close", (status) => resolve({ stdout, status }));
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

/** A digest of every file in the fixture, path and bytes, so any record a command wrote shows. */
function treeDigest(root) {
  const hash = createHash("sha256");
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else hash.update(path).update("\0").update(readFileSync(path)).update("\0");
    }
  };
  walk(root);
  return hash.digest("hex");
}

function workspace() {
  const root = fixtureDir("gdd-help-flags-");
  const init = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", NOW, "init"], { encoding: "utf8" });
  assert.equal(init.status, 0, init.stdout + init.stderr);
  return root;
}

const commandNames = () => JSON.parse(spawnSync(process.execPath, [controller, "help", "--json"], { encoding: "utf8" }).stdout).commands;
const generalHelp = () => spawnSync(process.execPath, [controller, "help"], { encoding: "utf8" }).stdout;

/** Help for a command is its own usage, or the general help when HELP names it nowhere; never a JSON result or refusal. */
function assertUsage(name, args, result, general) {
  assert.equal(result.status, 0, `${args.join(" ")} exited ${result.status}: ${result.stdout}`);
  assert.ok(result.stdout === general || result.stdout.startsWith(`Usage: gdd ${name}\n`), `${args.join(" ")} printed:\n${result.stdout}`);
}

// verifies: B-fa2ad83d
test("every command answers --help and -h with usage, exit 0 and no record written", async () => {
  const root = workspace();
  const before = treeDigest(root);
  const general = generalHelp();
  const names = commandNames();
  assert.ok(names.includes("test all") && names.includes("goal start"));
  const cases = names.flatMap((name) => [[...name.split(" "), "--help"], [...name.split(" "), "-h"]]);
  const results = await eachLimited(cases, 8, (args) => gddAsync(root, args));
  cases.forEach((args, index) => {
    const name = args.slice(0, -1).join(" ");
    assertUsage(name, args, results[index], general);
  });
  assert.equal(treeDigest(root), before, "a command asked for help wrote into the workspace");
});

// verifies: B-fa2ad83d
test("a command whose help names it prints its own usage lines and the flags it reads", () => {
  const result = spawnSync(process.execPath, [controller, "test", "all", "--help"], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^Usage: gdd test all\n/);
  assert.match(result.stdout, /test all \[--goal G\] \[--path PREFIX\]/);
  assert.match(result.stdout, /--no-wait/);
  assert.doesNotMatch(result.stdout, /^ {2}goal start /m);
});

// verifies: B-fa2ad83d
test("--help or -h after other flags and operands is still help, never unknown_flag", async () => {
  const root = workspace();
  const before = treeDigest(root);
  const general = generalHelp();
  const cases = [
    ["test all", ["test", "all", "--goal", "GOAL-x", "--path", "src", "--help"]],
    ["test all", ["test", "all", "--no-wait", "-h"]],
    ["work done", ["work", "done", "--node", "WORK-0001", "--changed", "a.js", "-h", "--claim", "x"]],
    ["goal start", ["goal", "start", "--title", "-h"]],
    ["goal start", ["goal", "start", "--zz-not-a-flag", "--help"]],
    ["status", ["status", "--json", "--help"]],
    ["models provider", ["models", "provider", "add", "extra", "--help"]],
  ];
  const results = await eachLimited(cases, 4, ([, args]) => gddAsync(root, args));
  cases.forEach(([name, args], index) => {
    assert.doesNotMatch(results[index].stdout, /unknown_flag/, args.join(" "));
    assertUsage(name, args, results[index], general);
  });
  assert.equal(treeDigest(root), before);
});

// verifies: B-fa2ad83d
test("a leading help, --help or -h followed by a command prints that command's usage, never unknown_flag", async () => {
  const root = workspace();
  const before = treeDigest(root);
  const cases = [
    ["--help", "test", "all", "--goal", "GOAL-x"],
    ["help", "test", "all", "--goal", "GOAL-x", "-h"],
    ["help", "test", "all", "--goal", "GOAL-x"],
    ["-h", "test", "all"],
    ["--help", "work", "done", "--node", "WORK-0001", "--zz-not-a-flag"],
  ];
  const results = await eachLimited(cases, 4, (args) => gddAsync(root, args));
  cases.forEach((args, index) => {
    assert.equal(results[index].status, 0, `${args.join(" ")}: ${results[index].stdout}`);
    const name = args.includes("work") ? "work done" : "test all";
    assert.match(results[index].stdout, new RegExp(`^Usage: gdd ${name}\\n`), `${args.join(" ")} printed:\n${results[index].stdout}`);
  });
  assert.equal(treeDigest(root), before);
});

// verifies: B-fa2ad83d
test("help naming no command prints the concise overview when --help or -h is present, and leading help <unknown> refuses unknown_help_topic", async () => {
  const root = workspace();
  const before = treeDigest(root);
  const general = generalHelp();
  const overviewCases = [
    ["help", "--zz-not-a-flag", "-h"],
    ["--help", "--zz-not-a-flag"],
    ["-h", "--zz-not-a-flag=x"],
    ["--help", "--summary", "foo"],
    ["--help", "--goal", "x"],
    ["help", "--goal", "x", "-h"],
    ["nosuch", "--help"],
    ["--zz-not-a-flag", "--help"],
  ];
  const results = await eachLimited(overviewCases, 4, (args) => gddAsync(root, args));
  overviewCases.forEach((args, index) => {
    assert.equal(results[index].status, 0, `${args.join(" ")}: ${results[index].stdout}`);
    assert.equal(results[index].stdout, general, `${args.join(" ")} printed:\n${results[index].stdout}`);
  });
  for (const bad of [["help", "nosuch", "--zz-not-a-flag"], ["help", "gools"], ["help", "nosuch", "--goal", "x"], ["help", "nosuch", "-h"], ["help", "global", "extra"]]) {
    const res = await gddAsync(root, bad);
    assert.equal(res.status, 1, `${bad.join(" ")} should exit 1`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.code, "unknown_help_topic");
    assert.ok(Array.isArray(parsed.details.suggestions) && parsed.details.suggestions.length <= 3);
    assert.equal(parsed.details.groups.length, 16);
  }
  const textRefusal = spawnSync(process.execPath, [controller, "help", "gools", "--text"], { encoding: "utf8" });
  assert.equal(textRefusal.status, 1);
  assert.match(textRefusal.stdout, /unknown\\_help\\_topic|unknown_help_topic/);
  assert.equal(treeDigest(root), before);
});

// verifies: B-fa2ad83d, B-782a46ed, B-cded3c78, B-e998c944, B-a13b5c99
test("concise overview, group help, prefix aliases, global flags, --all 1:1 catalog, and per-command formatting meet line and width bounds", () => {
  const overview = generalHelp();
  const ovLines = overview.trimEnd().split("\n");
  assert.ok(ovLines.length <= 42, `overview has ${ovLines.length} lines (>42)`);
  for (const line of ovLines) assert.ok(line.length <= 100, `overview line >100 chars (${line.length}): ${line}`);
  assert.equal(ovLines[0], "Shortcut: ./gdd <command> from the repository root (gdd.cmd on Windows).");
  assert.match(overview, /Process designer: Rodney Willis/);
  assert.match(overview, /Usage: node gdd\.mjs <command> \[flags\]/);
  assert.match(overview, /Global flags/);

  const groups = ["reads", "idea", "plan", "goal", "work", "finding", "decide", "behavior", "outcome", "certify", "test", "release", "models", "session", "usage", "admin"];
  for (const g of groups) {
    const byHelp = spawnSync(process.execPath, [controller, "help", g], { encoding: "utf8" });
    const byFlag = spawnSync(process.execPath, [controller, g, "--help"], { encoding: "utf8" });
    assert.equal(byHelp.status, 0, `help ${g}`);
    assert.equal(byFlag.status, 0, `${g} --help`);
    assert.equal(byFlag.stdout, byHelp.stdout, `help ${g} vs ${g} --help`);
    for (const line of byHelp.stdout.trimEnd().split("\n")) {
      assert.ok(line.length <= 100, `group ${g} line >100 chars (${line.length}): ${line}`);
    }
  }
  assert.match(spawnSync(process.execPath, [controller, "help", "idea"], { encoding: "utf8" }).stdout, /Maintenance \/ legacy/);
  assert.match(spawnSync(process.execPath, [controller, "help", "goal"], { encoding: "utf8" }).stdout, /Maintenance \/ legacy/);

  const aliases = [
    ["area", "outcome"], ["surfaces", "admin"], ["hooks", "admin"], ["agents", "admin"], ["migrate", "admin"],
    ["node", "goal"], ["edge", "goal"], ["evidence", "goal"], ["merge", "goal"],
    ["envelope", "certify"], ["proposal", "decide"], ["checkpoint", "session"],
    ["anchors", "behavior"], ["reuse", "behavior"],
  ];
  for (const [alias, owner] of aliases) {
    const ownerText = spawnSync(process.execPath, [controller, "help", owner], { encoding: "utf8" }).stdout;
    const byHelp = spawnSync(process.execPath, [controller, "help", alias], { encoding: "utf8" });
    const byFlag = spawnSync(process.execPath, [controller, alias, "--help"], { encoding: "utf8" });
    assert.equal(byHelp.status, 0, `help ${alias}`);
    assert.equal(byFlag.status, 0, `${alias} --help`);
    assert.equal(byHelp.stdout, ownerText, `help ${alias} should match ${owner}`);
    assert.equal(byFlag.stdout, ownerText, `${alias} --help should match ${owner}`);
  }

  const goalsHelp = spawnSync(process.execPath, [controller, "help", "goals"], { encoding: "utf8" });
  assert.equal(goalsHelp.status, 0);
  assert.match(goalsHelp.stdout, /^Usage: gdd goals\n/);
  assert.match(goalsHelp.stdout, /See also: gdd help goal/);

  const providerHelp = spawnSync(process.execPath, [controller, "help", "models", "provider", "add"], { encoding: "utf8" });
  assert.equal(providerHelp.status, 0);
  assert.match(providerHelp.stdout, /^Usage: gdd models provider\n/);
  assert.match(providerHelp.stdout, /Sub-actions:/);

  const registryHelp = spawnSync(process.execPath, [controller, "test", "registry", "init", "--help"], { encoding: "utf8" });
  assert.equal(registryHelp.status, 0);
  assert.match(registryHelp.stdout, /^Usage: gdd test registry\n/);
  assert.match(registryHelp.stdout, /Sub-actions:/);

  const globalHelp = spawnSync(process.execPath, [controller, "help", "global"], { encoding: "utf8" });
  assert.equal(globalHelp.status, 0);
  for (const flag of ["--workspace", "--process-root", "--actor", "--now", "--dry-run", "--operation-id", "--json", "--text"]) {
    assert.ok(globalHelp.stdout.includes(flag), `help global omits ${flag}`);
  }
  for (const line of globalHelp.stdout.trimEnd().split("\n")) {
    assert.ok(line.length <= 100, `help global line >100 chars (${line.length}): ${line}`);
  }

  const allHelp = spawnSync(process.execPath, [controller, "help", "--all"], { encoding: "utf8" });
  assert.equal(allHelp.status, 0);
  assert.match(allHelp.stdout, /idea specify/);
  assert.match(allHelp.stdout, /idea promote/);
  assert.match(allHelp.stdout, /plan convert/);

  const allJson = spawnSync(process.execPath, [controller, "help", "--all", "--json"], { encoding: "utf8" });
  assert.equal(allJson.status, 0);
  assert.deepEqual(JSON.parse(allJson.stdout).commands, commandNames());

  const badFlag = spawnSync(process.execPath, [controller, "help", "--zz-not-a-flag"], { encoding: "utf8" });
  assert.equal(badFlag.status, 1);
  assert.equal(JSON.parse(badFlag.stdout).code, "unknown_flag");

  // Inline boolean flag forms (--all=true, --json=true, --all --all=false, --json --json=false)
  const allTrue = spawnSync(process.execPath, [controller, "help", "--all=true"], { encoding: "utf8" });
  assert.equal(allTrue.status, 0);
  assert.equal(allTrue.stdout, allHelp.stdout);
  const allFalse = spawnSync(process.execPath, [controller, "help", "--all", "--all=false"], { encoding: "utf8" });
  assert.equal(allFalse.status, 0);
  assert.equal(allFalse.stdout, overview);
  const jsonTrue = spawnSync(process.execPath, [controller, "help", "--json=true"], { encoding: "utf8" });
  assert.equal(jsonTrue.status, 0);
  assert.deepEqual(JSON.parse(jsonTrue.stdout).commands, commandNames());
  const jsonFalse = spawnSync(process.execPath, [controller, "help", "--json", "--json=false"], { encoding: "utf8" });
  assert.equal(jsonFalse.status, 0);
  assert.equal(jsonFalse.stdout, overview);

  // All 7 standalone plural commands point to their owning group
  for (const [plural, group] of [["goals", "goal"], ["ideas", "idea"], ["plans", "plan"], ["behaviors", "behavior"], ["outcomes", "outcome"], ["areas", "outcome"], ["releases", "release"]]) {
    const res = spawnSync(process.execPath, [controller, "help", plural], { encoding: "utf8" });
    assert.equal(res.status, 0, `help ${plural}`);
    assert.match(res.stdout, new RegExp(`See also: gdd help ${group}`), `help ${plural} missing See also`);
  }

  // Help --text refusals read no workspace state and never leak Descriptions unavailable
  const broken = workspace();
  writeFileSync(join(broken, ".gdd", "storage.json"), "{corrupt-json", "utf8");
  const beforeBroken = treeDigest(broken);
  for (const [badArgs, expectedCode] of [
    [["help", "gools", "--text"], /unknown\\_help\\_topic|unknown_help_topic/],
    [["help", "--zz-not-a-flag", "--text"], /unknown\\_flag|unknown_flag/],
  ]) {
    const res = spawnSync(process.execPath, [controller, ...badArgs, "--workspace", broken], { encoding: "utf8" });
    assert.equal(res.status, 1, badArgs.join(" "));
    assert.match(res.stdout, expectedCode, badArgs.join(" "));
    assert.doesNotMatch(res.stdout, /Descriptions unavailable:/, badArgs.join(" "));
  }
  assert.equal(treeDigest(broken), beforeBroken);
});

// verifies: B-fa2ad83d
test("text that merely contains --help is not a request for help", () => {
  const root = workspace();
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "status", "--goal", "see --help"], { encoding: "utf8" });
  assert.doesNotMatch(result.stdout, /^Usage: gdd /);
  assert.notEqual(result.stdout, generalHelp());
});
