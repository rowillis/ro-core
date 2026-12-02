// Process designer: Rodney Willis
// The frozen targeted-selection corpus of GOAL-2026-10-sound-targeted-tests-on-the-frozen-main.
// Its evidence directory holds the selection-only probe, the corpus manifest of
// every dependency the probe consumes, pinned by its bytes at the baseline
// commit, the overlay manifest naming the analyzer implementation modules the
// goal replaces, and the probe's raw output on the baseline. These tests check
// that the manifests are exactly the closed version-1 form and still describe
// the pinned bytes, that the recorded output is the census the goal repairs,
// and that a goal whose changed-path list is larger than a default child
// process buffer still selects its tests.
//
// The opt-in replay at the end runs the probe again: set
// GDD_FROZEN_CENSUS_CHECKOUT to an absolute checkout of the baseline with every
// one of the overlay's replacements applied, and it reproduces
// probe-after.json, the census the repaired analyzer makes. probe-before.json
// is the census this goal works from, recorded when the overlay held only the
// child-process buffer repair, so the replay cannot reproduce it from the
// overlay as it stands now.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import { lf } from "../lib/core.mjs";
import { selectTargetedTests } from "../lib/testruns.mjs";

// Direct selection models an ordinary controller process, as in testruns.test.mjs.
delete process.env.NODE_TEST_CONTEXT;
delete process.env.GDD_CERTIFICATION_CONFIG;

const workspace = fileURLToPath(new URL("../../", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const EVIDENCE = "docs/reviews/GOAL-2026-10-sound-targeted-tests-on-the-frozen-main/evidence/frozen-targeted";
const BASELINE = "c4d66736af1c333ad688e7e2f419c88be73374d4";
const PROBE_GOAL = "GOAL-2026-09-each-adopter-s-catalog-is-anchored-its";
const CORPUS_FIELDS = ["baseline_commit", "files", "goal_id", "probe_argv", "probe_script_sha256", "version"];
const OVERLAY_FIELDS = ["baseline_commit", "files", "version"];
const OVERLAY_FILE_FIELDS = ["baseline_sha256", "path", "replacement_sha256"];
const SHA256 = /^[0-9a-f]{64}$/;

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const evidence = name => JSON.parse(readFileSync(join(workspace, EVIDENCE, name), "utf8"));

function git(args, input) {
  const result = spawnSync("git", ["-C", workspace, ...args], { input, maxBuffer: 1 << 28 });
  assert.equal(result.status, 0, String(result.stderr));
  return result.stdout;
}

/**
 * Every dependency the probe consumes, as the baseline tracks it: JavaScript
 * and TypeScript source (test files, the modules they load, the controller
 * and its analyzer), package manifests, the test configuration, the probe's
 * goal snapshot and the behavior catalog its governing behaviors come from.
 */
function corpusPaths(tracked) {
  return tracked.filter(path => /\.(?:[cm]?js|[cm]?ts|[jt]sx)$/.test(path)
    || /(?:^|\/)package\.json$/.test(path)
    || path === ".gdd/tests.json"
    || path === `.gdd/goals/${PROBE_GOAL}/goal.json`
    || path.startsWith(".gdd/behaviors/")).sort();
}

/** The sha256 of each path's bytes at the baseline commit; null for a path it does not track. */
function baselineHashes(paths) {
  const output = git(["cat-file", "--batch"], paths.map(path => `${BASELINE}:${path}\n`).join(""));
  const hashes = new Map();
  let at = 0;
  for (const path of paths) {
    const end = output.indexOf(10, at);
    const header = output.subarray(at, end).toString("utf8");
    if (header.endsWith(" missing")) { hashes.set(path, null); at = end + 1; continue; }
    const size = Number(header.split(" ")[2]);
    hashes.set(path, sha256(output.subarray(end + 1, end + 1 + size)));
    at = end + 1 + size + 1;
  }
  return hashes;
}

function pathProblem(path) {
  if (typeof path !== "string" || !path.length) return "path is not a nonempty string";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.includes("\\")) return `${path}: not repository-relative`;
  if (path.split("/").some(part => part === ".." || part === "." || part === "")) return `${path}: escapes or is not normalized`;
  return null;
}

function fieldProblems(value, fields, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [`${label}: not an object`];
  const keys = Object.keys(value).sort();
  return [...keys.filter(key => !fields.includes(key)).map(key => `${label}: unknown field ${key}`),
    ...fields.filter(field => !keys.includes(field)).map(field => `${label}: missing field ${field}`)];
}

/** Every reason the corpus manifest is not the closed version-1 form describing the pinned bytes. */
function corpusProblems(manifest, hashOf) {
  const problems = fieldProblems(manifest, CORPUS_FIELDS, "corpus");
  if (problems.length) return problems;
  if (manifest.version !== 1) problems.push(`corpus: unknown version ${JSON.stringify(manifest.version)}`);
  if (manifest.baseline_commit !== BASELINE) problems.push(`corpus: baseline_commit is not ${BASELINE}`);
  if (manifest.goal_id !== PROBE_GOAL) problems.push(`corpus: goal_id is not ${PROBE_GOAL}`);
  if (!Array.isArray(manifest.probe_argv) || manifest.probe_argv.length !== 3 || !manifest.probe_argv.every(item => typeof item === "string")
    || manifest.probe_argv[0] !== "node" || !manifest.probe_argv[1].endsWith(`/${EVIDENCE}/probe.mjs`) || !manifest.probe_argv[2].startsWith("/")) {
    problems.push("corpus: probe_argv is not [\"node\", <absolute probe.mjs>, <absolute checkout>]");
  }
  if (typeof manifest.probe_script_sha256 !== "string" || !SHA256.test(manifest.probe_script_sha256)) problems.push("corpus: probe_script_sha256 is not a sha256");
  if (!Array.isArray(manifest.files)) return [...problems, "corpus: files is not a list"];
  const seen = new Set();
  for (const [index, row] of manifest.files.entries()) {
    const rowProblems = fieldProblems(row, ["path", "sha256"], `corpus file ${index}`);
    if (rowProblems.length) { problems.push(...rowProblems); continue; }
    const bad = pathProblem(row.path);
    if (bad) { problems.push(`corpus file ${index}: ${bad}`); continue; }
    if (seen.has(row.path)) problems.push(`corpus file ${index}: duplicate path ${row.path}`);
    seen.add(row.path);
    if (typeof row.sha256 !== "string" || !SHA256.test(row.sha256)) problems.push(`${row.path}: sha256 is not a sha256`);
    else if (hashOf(row.path) === null) problems.push(`${row.path}: missing at ${BASELINE}`);
    else if (hashOf(row.path) !== row.sha256) problems.push(`${row.path}: hash differs from ${BASELINE}`);
  }
  return problems;
}

/** Every reason the overlay manifest is not the closed version-1 form naming only analyzer implementation modules. */
function overlayProblems(manifest, hashOf) {
  const problems = fieldProblems(manifest, OVERLAY_FIELDS, "overlay");
  if (problems.length) return problems;
  if (manifest.version !== 1) problems.push(`overlay: unknown version ${JSON.stringify(manifest.version)}`);
  if (manifest.baseline_commit !== BASELINE) problems.push(`overlay: baseline_commit is not ${BASELINE}`);
  if (!Array.isArray(manifest.files)) return [...problems, "overlay: files is not a list"];
  const seen = new Set();
  for (const [index, row] of manifest.files.entries()) {
    const rowProblems = fieldProblems(row, OVERLAY_FILE_FIELDS, `overlay file ${index}`);
    if (rowProblems.length) { problems.push(...rowProblems); continue; }
    const bad = pathProblem(row.path);
    if (bad) { problems.push(`overlay file ${index}: ${bad}`); continue; }
    if (seen.has(row.path)) problems.push(`overlay file ${index}: duplicate path ${row.path}`);
    seen.add(row.path);
    if (!/^\.gdd-controller\/lib\/[^/]+\.mjs$/.test(row.path) || /\.(?:test|spec)\./.test(row.path) || /fixture/i.test(row.path)) {
      problems.push(`${row.path}: not an analyzer implementation module under .gdd-controller/lib/`);
    }
    for (const field of ["baseline_sha256", "replacement_sha256"]) {
      if (typeof row[field] !== "string" || !SHA256.test(row[field])) problems.push(`${row.path}: ${field} is not a sha256`);
    }
    if (hashOf(row.path) === null) problems.push(`${row.path}: missing at ${BASELINE}`);
    else if (hashOf(row.path) !== row.baseline_sha256) problems.push(`${row.path}: baseline_sha256 differs from ${BASELINE}`);
    if (row.baseline_sha256 === row.replacement_sha256) problems.push(`${row.path}: replacement is the baseline`);
  }
  return problems;
}

/** The census a probe output records: each file the selection runs whole, with why and how many diagnostics. */
function census(output) {
  assert.equal(output.outcome, "selected", JSON.stringify({ code: output.code, message: output.message }));
  return output.selection.whole_files.map(row => [row.path, row.proved === true, row.reason, row.diagnostics ?? null]);
}

// verifies: none -- Checks the goal's frozen corpus evidence against the pinned commit, which no behavior states.
test("the corpus manifest lists every dependency the probe consumes by its bytes at the baseline commit", () => {
  const manifest = evidence("corpus-manifest.json");
  const tracked = git(["ls-tree", "-r", "--name-only", "-z", BASELINE]).toString("utf8").split("\0").filter(Boolean);
  const paths = corpusPaths(tracked);
  assert.ok(paths.includes(".gdd/tests.json") && paths.includes(`.gdd/goals/${PROBE_GOAL}/goal.json`));
  assert.ok(paths.includes(".gdd-controller/validators/certify-script.test.mjs") && paths.includes(".gdd-controller/lib/registration-demand.mjs"));
  const hashes = baselineHashes(paths);
  assert.deepEqual(corpusProblems(manifest, path => hashes.has(path) ? hashes.get(path) : baselineHashes([path]).get(path)), []);
  assert.deepEqual(manifest.files.map(row => row.path), paths);
  assert.equal(manifest.probe_script_sha256, sha256(Buffer.from(lf(readFileSync(join(workspace, EVIDENCE, "probe.mjs"), "utf8")))));
});

// verifies: none -- Checks the goal's analyzer overlay evidence against the pinned commit, which no behavior states.
test("the overlay manifest names only analyzer implementation modules, each with its baseline bytes", () => {
  const manifest = evidence("overlay-manifest.json");
  const paths = (manifest.files ?? []).map(row => row.path);
  const hashes = baselineHashes(paths);
  assert.deepEqual(overlayProblems(manifest, path => hashes.get(path) ?? null), []);
});

// verifies: none -- Checks that the goal's manifest verifier refuses every form outside its closed version-1 shape.
test("the manifest checks refuse an unknown version or field, a duplicate or escaping path, a non-analyzer overlay and changed bytes", () => {
  const corpus = evidence("corpus-manifest.json");
  const first = corpus.files[0];
  const known = path => path === first.path ? first.sha256 : null;
  const base = { ...corpus, files: [first] };
  assert.deepEqual(corpusProblems(base, known), []);
  for (const [variant, expected] of [
    [{ ...base, version: 2 }, /unknown version 2/],
    [{ ...base, extra: true }, /unknown field extra/],
    [{ ...base, files: [first, first] }, /duplicate path/],
    [{ ...base, files: [{ ...first, path: "../outside.mjs" }] }, /escapes/],
    [{ ...base, files: [{ ...first, path: "/abs/outside.mjs" }] }, /not repository-relative/],
    [{ ...base, files: [{ ...first, sha256: "0".repeat(64) }] }, /hash differs/],
    [{ ...base, files: [{ ...first, mode: "100644" }] }, /unknown field mode/],
    [{ ...base, files: [{ path: "not/at/baseline.mjs", sha256: first.sha256 }] }, /missing at/],
    [{ ...base, probe_argv: ["node", "probe.mjs"] }, /probe_argv/],
  ]) {
    assert.match(corpusProblems(variant, known).join("\n"), expected, JSON.stringify(variant).slice(0, 200));
  }
  const lib = ".gdd-controller/lib/registration-demand.mjs";
  const libHash = baselineHashes([lib]).get(lib);
  const overlay = { version: 1, baseline_commit: BASELINE, files: [{ path: lib, baseline_sha256: libHash, replacement_sha256: "1".repeat(64) }] };
  const hashOf = path => baselineHashes([path]).get(path);
  assert.deepEqual(overlayProblems(overlay, hashOf), []);
  for (const [path, expected] of [
    [".gdd-controller/validators/testruns.test.mjs", /not an analyzer implementation module/],
    [".gdd/tests.json", /not an analyzer implementation module/],
    [`.gdd/goals/${PROBE_GOAL}/goal.json`, /not an analyzer implementation module/],
  ]) {
    const row = { path, baseline_sha256: hashOf(path), replacement_sha256: "1".repeat(64) };
    assert.match(overlayProblems({ ...overlay, files: [row] }, hashOf).join("\n"), expected);
  }
  assert.match(overlayProblems({ ...overlay, files: [{ ...overlay.files[0], baseline_sha256: "2".repeat(64) }] }, hashOf).join("\n"), /baseline_sha256 differs/);
  assert.match(overlayProblems({ ...overlay, files: [{ ...overlay.files[0], replacement_sha256: libHash }] }, hashOf).join("\n"), /replacement is the baseline/);
  assert.match(overlayProblems({ ...overlay, version: "1" }, hashOf).join("\n"), /unknown version "1"/);
});

// verifies: none -- Checks the goal's recorded baseline census, the starting point its repair is measured from.
test("the recorded probe output is the baseline census: frozen files whose registrations are unproved run whole", () => {
  const output = evidence("probe-before.json");
  const corpus = new Set(evidence("corpus-manifest.json").files.map(row => row.path));
  assert.equal(output.goal_id, PROBE_GOAL);
  const rows = census(output);
  const unproved = rows.filter(([, proved]) => !proved);
  assert.equal(unproved.length, 57);
  assert.ok(rows.every(([path]) => corpus.has(path)), "every census file is in the frozen corpus");
  const byReason = {};
  for (const [, , reason, diagnostics] of unproved) byReason[reason] = (byReason[reason] ?? 0) + diagnostics;
  assert.deepEqual(byReason, {
    "unresolved module load": 49,
    "expected (": 12,
    "Date: unsupported builtin effect/return signature": 15,
    "callable property afterEach": 2,
    "Promise.all: unsupported builtin effect/return signature": 4,
    "Unknown receiver/property origin transfer": 4,
  });
  // The four newer Promise.all/process.on diagnostics remain in the certifier tests.
  assert.deepEqual(unproved.find(([path]) => path === ".gdd-controller/validators/certify-script.test.mjs"),
    [".gdd-controller/validators/certify-script.test.mjs", false, "Promise.all: unsupported builtin effect/return signature", 4]);
});

// verifies: B-08bf4e79
test("a goal whose changed paths outgrow a default child-process buffer still selects its changed test", t => {
  const root = fixtureDir("gdd-frozen-large-diff-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  const env = { ...process.env, GDD_GATES_RUNNING: "1" };
  delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID; delete env.GDD_CERTIFICATION_CONFIG;
  const cli = args => {
    const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, ...args]), { cwd: root, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
  const run = args => { const result = spawnSync("git", args, { cwd: root, encoding: "utf8" }); assert.equal(result.status, 0, result.stderr); };
  run(["init", "-q"]); run(["config", "user.name", "Fixture"]); run(["config", "user.email", "fixture@example.invalid"]);
  run(["config", "core.longpaths", "true"]); run(["config", "core.autocrlf", "false"]);
  cli(["init"]);
  cli(["test", "configure", "--pattern", "*.test.mjs", "--command", `node --test --test-reporter=${reporter} --test-name-pattern={names} {files}`, "--results", "node", "--approved-by", "Fixture human"]);
  writeFileSync(join(root, "cases.test.mjs"), "import test from 'node:test';\n// verifies: none -- Checks nothing a behavior states in this fixture\ntest('before', () => {});\n");
  run(["add", "."]); run(["commit", "-qm", "baseline"]);
  const goal = cli(["goal", "start", "--title", "Large diff", "--outcome", "Select the changed test", "--success", "The changed test is selected", "--legacy-source", "Isolated regression fixture", "--approved-by", "Test Approver"]).goal_id;
  // Four 200-character directories give each data path about 830 bytes; 1300
  // of them name more than the 1 MiB a child process may print by default.
  const dir = join("data", ...["a", "b", "c", "d"].map(letter => letter.repeat(200)));
  mkdirSync(join(root, dir), { recursive: true });
  for (let index = 0; index < 1300; index += 1) writeFileSync(join(root, dir, `f${index}.json`), "{}\n");
  writeFileSync(join(root, "cases.test.mjs"), "import test from 'node:test';\n// verifies: none -- Checks nothing a behavior states in this fixture\ntest('after', () => {});\n");
  run(["add", "."]); run(["commit", "-qm", "many data files and a changed test"]);
  const listed = spawnSync("git", ["diff", "--name-only", "-z", JSON.parse(readFileSync(join(root, ".gdd/goals", goal, "goal.json"), "utf8")).base_commit, "--"], { cwd: root, maxBuffer: 1 << 28 });
  assert.ok(listed.stdout.length > 1024 * 1024, `changed-path list is ${listed.stdout.length} bytes`);
  const selection = selectTargetedTests(root, processRoot, JSON.parse(readFileSync(join(root, ".gdd/goals", goal, "goal.json"), "utf8")));
  assert.deepEqual(selection.tests.map(row => [row.path, row.title]), [["cases.test.mjs", "after"]]);
});

/* ------------------------------------------------------------ opt-in replay */

const REPLAY_CHECKOUT = process.env.GDD_FROZEN_CENSUS_CHECKOUT;

// verifies: none -- Replays the goal's frozen census probe on a prepared baseline checkout when one is named.
test("replaying the probe on a baseline checkout with the overlay applied reproduces the repaired census", { skip: REPLAY_CHECKOUT ? false : "set GDD_FROZEN_CENSUS_CHECKOUT to an absolute baseline checkout with every one of the overlay's replacements applied" }, () => {
  const corpus = evidence("corpus-manifest.json");
  const overlay = evidence("overlay-manifest.json").files;
  const bytesOf = row => sha256(readFileSync(join(REPLAY_CHECKOUT, row.path)));
  // The overlay is the repaired analyzer, so the census it produces is the
  // repaired one. Naming a half-applied overlay here is more use than letting
  // it come back as hundreds of mismatched census rows.
  const applied = overlay.filter(row => bytesOf(row) === row.replacement_sha256).length;
  assert.equal(applied, overlay.length,
    `the checkout holds ${applied} of the overlay's ${overlay.length} replacements: apply every one of them`);
  const pinned = new Map(overlay.map(row => [row.path, row.replacement_sha256]));
  const changed = corpus.files.filter(row => bytesOf(row) !== (pinned.get(row.path) ?? row.sha256));
  assert.deepEqual(changed.map(row => row.path), [], "the checkout's corpus bytes are the baseline's, except the overlay's replacements");
  const probe = spawnSync(process.execPath, [join(workspace, EVIDENCE, "probe.mjs"), REPLAY_CHECKOUT], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(probe.status, 0, probe.stderr);
  const frozen = new Set(corpus.files.map(row => row.path));
  const expected = process.env.GDD_FROZEN_CENSUS_EXPECT ?? "probe-after.json";
  assert.deepEqual(census(JSON.parse(probe.stdout)).filter(([path]) => frozen.has(path)), census(evidence(expected)));
});
