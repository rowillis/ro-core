// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { attemptInvocationContext, executableResolution, invocationWords } from "../lib/registration-context.mjs";
import { expandCommand, runAllTests, runShell, runTargetedTests, selectTargetedTests, shellQuote } from "../lib/testruns.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";

const CONTROLLER = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const PROCESS_ROOT = fileURLToPath(new URL("../", import.meta.url));
const REPORTER_PATH = join(PROCESS_ROOT, "lib/node-test-reporter.mjs");
const REPORTER_URL = pathToFileURL(REPORTER_PATH).href;
const REPORTER_BYTES = readFileSync(REPORTER_PATH, "utf8");

function makeRepo(t, prefix) {
  const workspace = realpathSync(fixtureDir(prefix));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "win@example.invalid"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "WinTester"]);
  return workspace;
}

function writeRel(root, rel, text) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

function commitRepo(root, message) {
  execFileSync("git", ["-C", root, "add", "-A"]);
  execFileSync("git", ["-C", root, "commit", "--quiet", "-m", message]);
}

function runCli(workspace, args, envOverride = null) {
  const env = { ...(envOverride ?? process.env), GDD_GATES_RUNNING: "1" };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  delete env.GDD_CERTIFICATION_CONFIG;
  const res = spawnSync(
    process.execPath,
    fixtureControllerArgs([CONTROLLER, "--workspace", workspace, "--actor", "tester", "--now", "2026-11-26T00:00:00Z", ...args]),
    { cwd: workspace, env, encoding: "utf8" },
  );
  return { status: res.status, body: JSON.parse(res.stdout), stderr: res.stderr };
}

// verifies: B-a3669d30, B-08bf4e79, B-5128306f
test("executableResolution resolves win32 PATHEXT case-insensitively and preserves POSIX resolution without mutating process.platform", () => {
  const winExec = "C:\\Program Files\\nodejs\\node.exe";
  const winFiles = new Set([winExec.toLowerCase()]);
  const winDirs = new Set(["C:\\fake-dir\\node".toLowerCase()]);
  const winProbe = {
    platform: "win32",
    path: win32,
    execPath: winExec,
    accessSync: (p) => { if (!winFiles.has(p.toLowerCase()) && !winDirs.has(p.toLowerCase())) throw new Error("ENOENT"); },
    statSync: (p) => ({ isFile: () => winFiles.has(p.toLowerCase()), isDirectory: () => winDirs.has(p.toLowerCase()) }),
    realpathSync: (p) => p.toLowerCase() === winExec.toLowerCase() ? "c:\\program files\\nodejs\\node.exe" : p,
  };
  const byPath = executableResolution("node", "C:\\repo", { Path: "C:\\fake-dir;C:\\Program Files\\nodejs", pathext: ".cmd;.EXE" }, winProbe);
  assert.deepEqual(byPath, { resolved: true, executable: "c:\\program files\\nodejs\\node.exe" });

  const defaultExt = executableResolution("node", "C:\\repo", { PATH: "C:\\Program Files\\nodejs" }, winProbe);
  assert.deepEqual(defaultExt, { resolved: true, executable: "c:\\program files\\nodejs\\node.exe" });

  const forwardSlash = executableResolution("C:/Program Files/nodejs/node.exe", "C:\\repo", {}, winProbe);
  assert.deepEqual(forwardSlash, { resolved: true, executable: "c:\\program files\\nodejs\\node.exe" });

  const otherFile = "c:\\tools\\other.exe";
  const nonNode = executableResolution("other", "C:\\repo", { PATH: "C:\\tools" }, {
    ...winProbe,
    accessSync: (p) => { if (p.toLowerCase() !== otherFile) throw new Error("ENOENT"); },
    statSync: (p) => ({ isFile: () => p.toLowerCase() === otherFile }),
    realpathSync: (p) => p,
  });
  assert.deepEqual(nonNode, { resolved: true, executable: null });

  const posixProbe = {
    platform: "linux",
    path: posix,
    execPath: "/usr/bin/node",
    accessSync: (p) => { if (p !== "/usr/bin/node") throw new Error("ENOENT"); },
    statSync: (p) => ({ isFile: () => p === "/usr/bin/node" }),
    realpathSync: (p) => p,
  };
  assert.deepEqual(executableResolution("node", "/repo", { PATH: "/usr/local/bin:/usr/bin" }, posixProbe), {
    resolved: true,
    executable: "/usr/bin/node",
  });
  assert.deepEqual(executableResolution("node", "/repo", { Path: "/usr/bin" }, posixProbe), {
    resolved: false,
    executable: null,
  });
  // On POSIX, an empty PATH entry searches the current working directory (workspace) first
  const cwdShadowsNode = new Set(["/repo/node", "/usr/bin/node"]);
  assert.deepEqual(executableResolution("node", "/repo", { PATH: "/opt/bin::/usr/bin" }, {
    ...posixProbe,
    accessSync: (p) => { if (!cwdShadowsNode.has(p)) throw new Error("ENOENT"); },
    statSync: (p) => ({ isFile: () => cwdShadowsNode.has(p) }),
    realpathSync: (p) => p,
  }), {
    resolved: true,
    executable: null,
  });
});

// verifies: B-a3669d30, B-fb64c266, B-5128306f
test("attemptInvocationContext enforces POSIX quoting parity, file:// and adopter reporters, and refuses raw drive or malformed URL reporters", (t) => {
  const workspace = makeRepo(t, "gdd-win-inv-");
  const entry = "a.test.mjs";
  const source = 'import test from "node:test";\ntest("ok", () => {});\n';
  writeRel(workspace, entry, source);
  writeRel(workspace, ".gdd-controller/lib/node-test-reporter.mjs", REPORTER_BYTES);
  writeRel(workspace, "custom/drifted.mjs", "// not the reporter\n");
  const configPath = join(workspace, ".gdd/tests.json");
  writeRel(workspace, ".gdd/tests.json", "{}");
  const sources = new Map([[entry, source]]);
  const files = [entry];

  // Clean environment copy without NODE_TEST_CONTEXT or startup overrides
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;

  // Unquoted backslash anywhere refuses command_not_literal (strict bash -c parity)
  assert.equal(invocationWords("C:\\Program Files\\nodejs\\node.exe --test a.test.mjs"), null);
  const rawExec = attemptInvocationContext({ workspace, command: `node --test --test-reporter=C:\\x\\node-test-reporter.mjs ${entry}`, files, sources, configPath, env });
  assert.equal(rawExec.check, "command_not_literal");

  // POSIX-literal raw Windows drive paths in --test-reporter pass word parsing and refuse runner_flag_unsupported
  // even when pointing at an existing canonical copy of the shipped reporter
  const existingForward = process.platform === "win32"
    ? (() => {
        const fwd = REPORTER_PATH.replaceAll("\\", "/");
        return /[\s~]/.test(fwd) ? `'${fwd}'` : fwd;
      })()
    : "C:/tmp/node-test-reporter.mjs";
  const driveSlash = attemptInvocationContext({ workspace, command: `node --test --test-reporter=${existingForward} ${entry}`, files, sources, configPath, env });
  assert.equal(driveSlash.check, "runner_flag_unsupported");
  const existingBackslash = process.platform === "win32" ? REPORTER_PATH : "C:\\tmp\\node-test-reporter.mjs";
  const singleQuotedDrive = attemptInvocationContext({ workspace, command: `node --test --test-reporter='${existingBackslash}' ${entry}`, files, sources, configPath, env });
  assert.equal(singleQuotedDrive.check, "runner_flag_unsupported");

  // Unrecognized/malformed and remote UNC file:// reporter URLs fail closed as runner_flag_unsupported
  const uncHostUrl = attemptInvocationContext({ workspace, command: `node --test --test-reporter=file://not-a-valid-host/x.mjs ${entry}`, files, sources, configPath, env });
  assert.equal(uncHostUrl.check, "runner_flag_unsupported");
  const badSyntaxUrl = attemptInvocationContext({ workspace, command: `node --test --test-reporter=file://%ZZ/x.mjs ${entry}`, files, sources, configPath, env });
  assert.equal(badSyntaxUrl.check, "runner_flag_unsupported");

  // Drifted reporter bytes refuse runner_flag_unsupported
  const drifted = attemptInvocationContext({ workspace, command: `node --test --test-reporter=./custom/drifted.mjs ${entry}`, files, sources, configPath, env });
  assert.equal(drifted.check, "runner_flag_unsupported");

  // Supported file:// URL reporter, adopter-local relative reporter, and POSIX-quoted Windows executable forms succeed
  const okFileUrl = attemptInvocationContext({ workspace, command: `node --test --test-reporter=${REPORTER_URL} ${entry}`, files, sources, configPath, env });
  assert.ok(okFileUrl.proof, JSON.stringify(okFileUrl));

  const okRelative = attemptInvocationContext({ workspace, command: `node --test --test-reporter=./.gdd-controller/lib/node-test-reporter.mjs ${entry}`, files, sources, configPath, env });
  assert.ok(okRelative.proof, JSON.stringify(okRelative));

  const singleQuotedNode = `'${process.execPath}'`;
  const okSingleQuoted = attemptInvocationContext({ workspace, command: `${singleQuotedNode} --test --test-reporter=tap ${entry}`, files, sources, configPath, env });
  assert.ok(okSingleQuoted.proof, JSON.stringify(okSingleQuoted));

  const forwardSlashNode = process.platform === "win32"
    ? `'${process.execPath.replaceAll("\\", "/")}'`
    : `'${process.execPath}'`;
  const okForward = attemptInvocationContext({ workspace, command: `${forwardSlashNode} --test --test-reporter=spec ${entry}`, files, sources, configPath, env });
  assert.ok(okForward.proof, JSON.stringify(okForward));

  if (process.platform === "win32") {
    const lowerEnv = { ...env, node_options: "--no-warnings" };
    const envRefused = attemptInvocationContext({ workspace, command: `node --test ${entry}`, files, sources, configPath, env: lowerEnv });
    assert.equal(envRefused.check, "environment_not_ordinary");
    assert.deepEqual(envRefused.detail.variables, ["node_options"]);
  }
});

// verifies: B-406fadd1, B-a3669d30, B-3a4c8236, B-5128306f
test("targeted and coarse Windows node --test runs bind NDJSON results with file:// reporter and reject genuine glob/regex filenames", (t) => {
  const workspace = makeRepo(t, "gdd-win-run-");
  assert.equal(runCli(workspace, ["init"]).status, 0);
  const beh = runCli(workspace, ["behavior", "capture", "--statement", "Double doubles its input.", "--applies-to", "src/math.mjs"]);
  assert.equal(beh.status, 0, JSON.stringify(beh));
  const behaviorId = beh.body.behavior_id;
  writeRel(workspace, "src/math.mjs", `// governs: ${behaviorId}\nexport function dbl(n) { return n * 2; }\n`);
  writeRel(workspace, "test/math.test.mjs", `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { dbl } from "../src/math.mjs";\n// verifies: ${behaviorId}\ntest("doubles 3", () => { assert.equal(dbl(3), 6); });\n`);
  const template = `node --test --test-reporter=${REPORTER_URL} --test-name-pattern={names} {files}`;
  // B-406fadd1: expandCommand does not rewrite fixed flags outside placeholders
  assert.equal(expandCommand(template, { files: ["test/math.test.mjs"], titles: ["doubles 3"] }).includes(`--test-reporter=${REPORTER_URL}`), true);

  assert.equal(runCli(workspace, ["test", "configure", "--pattern", "test/**/*.test.mjs", "--command", template, "--results", "node", "--approved-by", "Fixture Human"]).status, 0);
  commitRepo(workspace, "baseline");

  const started = runCli(workspace, ["goal", "start", "--title", "Win run", "--outcome", "Targeted run works", "--success", "Target passes", "--legacy-source", "Isolated fixture", "--approved-by", "Fixture Human"]);
  assert.equal(started.status, 0, JSON.stringify(started));
  const goalId = started.body.goal_id;

  writeRel(workspace, "src/math.mjs", `// governs: ${behaviorId}\nexport function dbl(n) { return n + n; }\n`);
  commitRepo(workspace, "touch math");

  const allRes = runCli(workspace, ["test", "all"]);
  assert.equal(allRes.status, 0, JSON.stringify(allRes));
  assert.equal(allRes.body.passed, true);
  const allInstances = allRes.body.groups.flatMap((group) => group.invocations.flatMap((inv) => inv.instances)).filter((row) => row.kind === "test");
  assert.equal(allInstances.length, 1, JSON.stringify(allRes.body));
  assert.equal(allInstances[0].outcome, "pass");
  assert.equal(allInstances[0].binding.status, "bound");

  const runRes = runCli(workspace, ["test", "run", "--goal", goalId]);
  assert.equal(runRes.status, 0, JSON.stringify(runRes));
  assert.equal(runRes.body.passed, true);
  assert.equal(runRes.body.tests.length, 1, JSON.stringify(runRes.body));
  assert.equal(runRes.body.tests[0].result, "pass");

  // Genuine regex/glob metacharacter in test path must still refuse ambiguous_file_arguments
  writeRel(workspace, "test/ambiguous[1].test.mjs", `import test from "node:test";\n// verifies: ${behaviorId}\ntest("bracket", () => {});\n`);
  commitRepo(workspace, "add bracket filename");
  const ambigRes = runCli(workspace, ["test", "run", "--goal", goalId]);
  assert.equal(ambigRes.status, 1, JSON.stringify(ambigRes));
  assert.equal(ambigRes.body.code, "test_selection_unavailable", JSON.stringify(ambigRes));
  assert.equal(ambigRes.body.details?.cause, "ambiguous_file_arguments", JSON.stringify(ambigRes));
});

// verifies: B-12985c56, B-5128306f
test("splitting testruns.mjs line 21 restores declaration-grain narrowing on goal close", (t) => {
  const workspace = makeRepo(t, "gdd-win-grain-");
  assert.equal(runCli(workspace, ["init"]).status, 0);
  const testrunsText = readFileSync(join(PROCESS_ROOT, "lib/testruns.mjs"), "utf8");
  writeRel(workspace, ".gdd-controller/lib/testruns.mjs", testrunsText);
  const b1 = runCli(workspace, ["behavior", "capture", "--statement", "Test helper one returns fixed text.", "--applies-to", ".gdd-controller/lib/testruns.mjs"]).body.behavior_id;
  // Reassign existing placeholders function to test declaration-grain narrowing against the real testruns.mjs AST
  const edited = testrunsText.replace("function placeholders(command) {", "function placeholders(command) {\n  const _touched = command;");
  commitRepo(workspace, "baseline testruns");

  const started = runCli(workspace, ["goal", "start", "--title", "Narrow grain", "--outcome", "Narrowing stays declaration grain", "--success", "Close narrows to declarations", "--legacy-source", "Isolated grain fixture", "--approved-by", "Fixture Human", "--preserves", b1]);
  assert.equal(started.status, 0, JSON.stringify(started));
  const goalId = started.body.goal_id;
  const captured = runCli(workspace, ["behavior", "capture", "--goal", goalId, "--statement", "Placeholders inspects brace tokens.", "--applies-to", ".gdd-controller/lib/testruns.mjs"]);
  assert.equal(captured.status, 0, JSON.stringify(captured));
  const b2 = captured.body.behavior_id;
  const guardedEdited = edited.replace("function placeholders(command) {", `// governs: ${b2}\nfunction placeholders(command) {`);
  writeRel(workspace, ".gdd-controller/lib/testruns.mjs", guardedEdited);
  commitRepo(workspace, "edit single declaration");

  assert.equal(runCli(workspace, ["work", "add", "--goal", goalId, "--title", "Edit placeholders", "--kind", "engineering", "--capability", "implement", "--satisfies", "SC-0001"]).status, 0);
  assert.equal(runCli(workspace, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]).status, 0);
  assert.equal(runCli(workspace, ["work", "done", "--goal", goalId, "--node", "WORK-0001", "--changed", ".gdd-controller/lib/testruns.mjs", "--unaffected", `${b1}|placeholders helper change leaves unrelated rule unchanged`, "--claim", "Touched placeholders only to verify declaration-grain narrowing on testruns.mjs", "--satisfies", "SC-0001"]).status, 0);
  assert.equal(runCli(workspace, ["evidence", "record", "--goal", goalId, "--subject", "WORK-0001", "--kind", "test", "--verdict", "pass", "--summary", "Verified grain fixture"]).status, 0);
  assert.equal(runCli(workspace, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Verified criterion"]).status, 0);
  assert.equal(runCli(workspace, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "Verified constraint"]).status, 0);
  assert.equal(runCli(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Fixture Human", "--basis", "verified", "--summary", "Fixture certified"]).status, 0);

  const closed = runCli(workspace, ["goal", "close", "--goal", goalId, "--changed", ".gdd-controller/lib/testruns.mjs", "--waive-test-run", "Fixture checks declaration-grain narrowing without configuring tests", "--approved-by", "Fixture Human"]);
  assert.equal(closed.status, 0, JSON.stringify(closed));
  const row = closed.body.event?.payload?.grain?.find((entry) => entry.path === ".gdd-controller/lib/testruns.mjs");
  assert.equal(row?.grain, "declaration", JSON.stringify(closed.body.event?.payload?.grain ?? closed.body));
});

// verifies: B-08bf4e79, B-a3669d30
test("win32 path.resolve folds drive-absolute inputs only when no later argument overrides with drive-relative or rooted form", async () => {
  const { invokeFiles } = await import("../lib/registration-invocations.mjs");
  const { primitive, originValue } = await import("../lib/registration-origins.mjs");
  const reject = (missing) => originValue("Unknown", { missing });
  const folded = invokeFiles({ identity: "path.resolve" }, [primitive("C:\\a"), primitive("b")], reject);
  const rootedOnly = invokeFiles({ identity: "path.resolve" }, [primitive("/a"), primitive(".."), primitive("b")], reject);
  const driveRelativeOverride = invokeFiles({ identity: "path.resolve" }, [primitive("C:\\a"), primitive("D:b")], reject);
  const rootOverride = invokeFiles({ identity: "path.resolve" }, [primitive("C:\\a"), primitive("\\root")], reject);
  if (process.platform === "win32") {
    assert.equal(folded.kind, "primitive");
    assert.equal(folded.value, win32.resolve("C:\\a", "b"));
    assert.equal(rootedOnly.abstract, true);
    assert.equal(driveRelativeOverride.abstract, true);
    assert.equal(rootOverride.abstract, true);
  } else {
    assert.equal(folded.abstract, true);
    assert.equal(rootedOnly.kind, "primitive");
    assert.equal(rootedOnly.value, posix.resolve("/a", "..", "b"));
  }
});

// verifies: B-406fadd1, B-5128306f, B-fb64c266
test("runShell preserves double backslashes, /paths, and escaped CR/LF in expanded names through Windows Git Bash", (t) => {
  const workspace = makeRepo(t, "gdd-win-shell-");
  const out = join(workspace, "out.txt");
  const err = join(workspace, "err.txt");
  const cmd = `${shellQuote(process.execPath)} -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- ${expandCommand("{names}", { files: [], titles: ["literal \\n", "ctrl\r\ntest"] })} '/posix/unmodified'`;
  const res = runShell(workspace, cmd, out, err);
  assert.equal(res.exit_code, 0, readFileSync(err, "utf8"));
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8").trim()), ["literal \\\\n|ctrl\\r\\ntest", "/posix/unmodified"]);
});

// verifies: B-406fadd1, B-5128306f
test("preflightFileArguments allows Windows separators only on win32 and flags backslashes on POSIX", async () => {
  const { preflightFileArguments } = await import("../lib/testruns.mjs");
  const assigned = {
    entries: [
      { pattern: "*.test.mjs", command: "node --test {files}", files: ["dir\\sub.test.mjs"] },
    ],
  };
  assert.doesNotThrow(() => preflightFileArguments(process.cwd(), assigned, false, true));
  assert.throws(() => preflightFileArguments(process.cwd(), assigned, false, false), { code: "test_selection_unavailable" });
});

// verifies: B-08bf4e79, B-a3669d30, B-5128306f
test("drive-relative reporter paths are refused and win32 path.relative folds only matching drive-independent pairs", async () => {
  const { attemptInvocationContext, executableResolution } = await import("../lib/registration-context.mjs");
  const { invokeFiles } = await import("../lib/registration-invocations.mjs");
  const { primitive, originValue } = await import("../lib/registration-origins.mjs");
  const reject = (missing) => originValue("Unknown", { missing });

  const cleanEnv = { ...process.env };
  delete cleanEnv.NODE_TEST_CONTEXT;
  delete cleanEnv.NODE_TEST_WORKER_ID;
  const driveRelReporter = attemptInvocationContext({
    workspace: process.cwd(),
    env: cleanEnv,
    command: "node --test --test-reporter=C:.gdd-controller/lib/node-test-reporter.mjs .gdd-controller/validators/windows-testruns.test.mjs",
    files: [".gdd-controller/validators/windows-testruns.test.mjs"],
    sources: new Map(),
    configPath: null,
  });
  assert.equal(Boolean(driveRelReporter.proof), false);
  assert.equal(driveRelReporter.check, "runner_flag_unsupported");

  const directExec = executableResolution("C:node.exe", "C:\\workspace", { PATH: "C:\\other" }, {
    platform: "win32",
    execPath: "C:\\workspace\\node.exe",
    accessSync: () => {},
    statSync: () => ({ isFile: () => true }),
    realpathSync: (p) => p,
  });
  assert.equal(directExec.resolved, true);
  assert.equal(directExec.executable, "C:\\workspace\\node.exe");

  const relDriveAbs = invokeFiles({ identity: "path.relative" }, [primitive("C:\\a"), primitive("D:\\b")], reject);
  const relRooted = invokeFiles({ identity: "path.relative" }, [primitive("/a"), primitive("/b")], reject);
  const relMixed = invokeFiles({ identity: "path.relative" }, [primitive("/a"), primitive("D:\\b")], reject);
  const relDriveRel = invokeFiles({ identity: "path.relative" }, [primitive("C:a"), primitive("C:\\b")], reject);
  if (process.platform === "win32") {
    assert.equal(relDriveAbs.kind, "primitive");
    assert.equal(relDriveAbs.value, win32.relative("C:\\a", "D:\\b"));
    assert.equal(relRooted.kind, "primitive");
    assert.equal(relRooted.value, win32.relative("/a", "/b"));
    assert.equal(relMixed.abstract, true);
    assert.equal(relDriveRel.abstract, true);
  } else {
    assert.equal(relDriveAbs.abstract, true);
    assert.equal(relRooted.kind, "primitive");
    assert.equal(relRooted.value, posix.relative("/a", "/b"));
  }
});
