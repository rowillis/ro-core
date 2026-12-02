// Process designer: Rodney Willis
//
// Coverage for what each `behavior_overlap_unaddressed` entry says beside its
// reason -- the head, the stored and current digest, the subject declarations
// and the changed declarations that pulled the behavior in -- at close, at
// `work done`, and in the close-attempt record.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { storedPreservationDigest } from "../lib/audit.mjs";
import { declarationsDigest, declarationsSubject } from "../lib/anchors.mjs";

const FIXTURE_NONE = ["--input-form", "none|overlap refusal fixtures create goals only to refuse them"];

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const OLD_KEYS = ["behavior_id", "statement", "matched_path", "reason"];

let defects = 0;
function gdd(root, args, { now = "2026-10-31T12:00:00Z" } = {}) {
  preTargetedCloseFixture(root, args, false);
  let finalArgs = args;
  if (args[0] === "goal" && args[1] === "start" && !args.includes("--from-defect")) {
    defects += 1;
    const defect = gdd(root, ["behavior", "capture", "--statement", `Fixture behaviour ${defects} needing a defect root.`,
      "--applies-to", "test/fixture.ts", "--defect", "fixture defect; not meant to be resolved"]);
    finalArgs = [...args, ...FIXTURE_NONE, "--from-defect", defect.behavior_id];
  } else if (args[0] === "goal" && args[1] === "close") {
    resolveRoot(root, args[args.indexOf("--goal") + 1], now);
  }
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", now, ...finalArgs], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${finalArgs.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function resolveRoot(root, goalId, now) {
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  const defectId = goal.origin?.defect_behavior_id;
  if (defectId && JSON.parse(readFileSync(join(root, `.gdd/behaviors/${defectId}.json`), "utf8")).defect) {
    gdd(root, ["behavior", "amend", "--behavior", defectId, "--resolves-defect"], { now });
  }
  if (goal.certification_required) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
      "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
      "--summary", "certified for fixture purposes"], { now });
  }
}

const git = (root, ...args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8" }).stdout.trim();
const commit = (root, message) => {
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", message);
  return git(root, "rev-parse", "HEAD");
};

function workspace({ repository = true } = {}) {
  const root = fixtureDir("gdd-overlap-facts-");
  if (repository) git(root, "init", "--quiet");
  gdd(root, ["init"]);
  return root;
}

/** `exporter`, anchored to `id`, and `helper`, anchored to nothing; neither calls the other. */
function writeSource(root, id, { exporter = 1, helper = 1 } = {}) {
  mkdirSync(join(root, "src"), { recursive: true });
  const text = `// governs: ${id}\nexport function exporter() {\n  return ${exporter};\n}\n\n// governs: none\nexport function helper() {\n  return ${helper};\n}\n`;
  writeFileSync(join(root, "src/a.mjs"), text);
  return text;
}

function capture(root) {
  const captured = gdd(root, ["behavior", "capture", "--statement", "The exporter writes one row per record.", "--applies-to", "src/a.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

function start(root, preserves = []) {
  const started = gdd(root, ["goal", "start", "--title", "Ship the exporter", "--outcome", "Exports are one row per record",
    "--success", "the exporter writes one row per record", ...preserves.flatMap((id) => ["--preserves", id])]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "one row per record", "--reference", "test/exporter"]);
  return goalId;
}

function goalJson(root, goalId) {
  return JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
}

/** New evidence, and a refusal with no stored digest, use the normalized (`sha256+lf:`) form. */
const digestOf = (id, text, form = "normalized") => declarationsDigest(id, ["src/a.mjs"], () => text, form);

/** Overwrites the stored digest on `subjectId`'s evidence, as a record written before the normalized form existed would read. */
function storeDigest(root, goalId, subjectId, digest) {
  const graphPath = join(root, `.gdd/goals/${goalId}/graph.json`);
  const graph = JSON.parse(readFileSync(graphPath, "utf8"));
  graph.nodes.find((node) => node.type === "evidence" && node.attributes?.subject_id === subjectId).attributes.declarations_digest = digest;
  writeFileSync(graphPath, JSON.stringify(graph, null, 2));
}

// verifies: B-d3f53dd7, B-e9e32c71
test("a refused close names the head, the current digest, the subject and the changed declaration that pulled each behavior in, and the attempt record carries the same entries", () => {
  const root = workspace();
  const id = capture(root);
  writeSource(root, id);
  commit(root, "base");
  const goalId = start(root);
  // Both declarations change; only `exporter` reaches the behavior.
  const changedText = writeSource(root, id, { exporter: 2, helper: 2 });
  const head = commit(root, "change");

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  const [entry] = refused.details.unaddressed;
  // Every field present before this change, in its old place, then the new ones.
  assert.deepEqual(Object.keys(entry), [...OLD_KEYS, "head_commit", "current_digest", "subject", "pulled_by", "changed_anchors"]);
  assert.equal(entry.behavior_id, id);
  assert.equal(entry.statement, "The exporter writes one row per record.");
  assert.equal(entry.matched_path, "src/a.mjs");
  assert.equal(entry.reason, "absent");
  assert.equal(entry.head_commit, head);
  assert.equal(entry.current_digest, digestOf(id, changedText));
  assert.deepEqual(entry.subject, ["src/a.mjs:function exporter"]);
  assert.deepEqual(entry.pulled_by, ["src/a.mjs:function exporter"]);
  // No preservation evidence at all: the key is absent.
  assert.equal(Object.hasOwn(entry, "stored_digest"), false);

  const [name] = readdirSync(join(root, ".gdd/close-attempts"));
  const record = JSON.parse(readFileSync(join(root, ".gdd/close-attempts", name), "utf8"));
  const { statement: _prose, ...withoutStatement } = entry;
  assert.deepEqual(record.unaddressed, [withoutStatement]);
  assert.deepEqual(record.undisposed, { [id]: "absent" });
});

// verifies: B-d3f53dd7, B-7d152660
test("a refused work done carries the same head, digest, subject and pulled_by, read from the working tree", () => {
  const root = workspace();
  const id = capture(root);
  writeSource(root, id);
  commit(root, "base");
  const goalId = start(root);
  const added = gdd(root, ["work", "add", "--goal", goalId, "--title", "Change the exporter"]);
  const workId = added.node_id ?? "WORK-0001";
  assert.equal(gdd(root, ["work", "start", "--goal", goalId, "--node", workId]).ok, true);
  const changedText = writeSource(root, id, { exporter: 3 });
  const head = commit(root, "change");

  const refused = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, "--changed", "src/a.mjs"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  const [entry] = refused.details.unaddressed;
  assert.deepEqual(Object.keys(entry), ["behavior_id", "statement", "matched_path", "head_commit", "current_digest", "subject", "pulled_by", "changed_anchors"]);
  assert.deepEqual(entry.changed_anchors, ["src/a.mjs:function exporter"]);
  assert.equal(entry.behavior_id, id);
  assert.equal(entry.head_commit, head);
  assert.equal(entry.current_digest, digestOf(id, changedText));
  assert.deepEqual(entry.subject, ["src/a.mjs:function exporter"]);
  assert.deepEqual(entry.pulled_by, ["src/a.mjs:function exporter"]);
  assert.equal(Object.hasOwn(entry, "stored_digest"), false);
});

// verifies: B-d3f53dd7
test("preservation evidence recorded against older code shows its stored digest beside the current one", () => {
  const root = workspace();
  const id = capture(root);
  const baseText = writeSource(root, id);
  commit(root, "base");
  const goalId = start(root, [id]);
  const constraint = goalJson(root, goalId).constraints.find((item) => item.behavior_id === id);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", constraint.id, "--kind", "test",
    "--verdict", "pass", "--summary", "still one row per record", "--reference", "test/kept"]);
  const changedText = writeSource(root, id, { exporter: 4 });
  commit(root, "change");

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  const [entry] = refused.details.unaddressed;
  assert.equal(entry.reason, "stale");
  assert.equal(entry.stored_digest, digestOf(id, baseText));
  assert.equal(entry.current_digest, digestOf(id, changedText));
  assert.notEqual(entry.stored_digest, entry.current_digest);
});

// verifies: B-d3f53dd7
test("a legacy stored digest is shown beside a current digest computed under the same legacy form", () => {
  const root = workspace();
  const id = capture(root);
  const baseText = writeSource(root, id);
  commit(root, "base");
  const goalId = start(root, [id]);
  const constraint = goalJson(root, goalId).constraints.find((item) => item.behavior_id === id);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", constraint.id, "--kind", "test",
    "--verdict", "pass", "--summary", "still one row per record", "--reference", "test/kept"]);
  storeDigest(root, goalId, constraint.id, digestOf(id, baseText, "legacy"));
  const changedText = writeSource(root, id, { exporter: 5 });
  commit(root, "change");

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  const [entry] = refused.details.unaddressed;
  assert.equal(entry.reason, "stale");
  assert.equal(entry.stored_digest, digestOf(id, baseText, "legacy"));
  assert.equal(entry.current_digest, digestOf(id, changedText, "legacy"));
});

// verifies: B-d3f53dd7
test("preservation evidence with no digest shows stored_digest null, and outside git the head, digest and subject are null", () => {
  const root = workspace({ repository: false });
  const id = capture(root);
  writeSource(root, id);
  const goalId = start(root, [id]);
  const constraint = goalJson(root, goalId).constraints.find((item) => item.behavior_id === id);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", constraint.id, "--kind", "test",
    "--verdict", "pass", "--summary", "still one row per record", "--reference", "test/kept"]);

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  const [entry] = refused.details.unaddressed;
  assert.equal(Object.hasOwn(entry, "stored_digest"), true);
  assert.equal(entry.stored_digest, null);
  assert.equal(entry.head_commit, null);
  assert.equal(entry.current_digest, null);
  assert.equal(entry.subject, null);
  // No base commit to narrow from: the path is at file grain.
  assert.deepEqual(entry.pulled_by, ["src/a.mjs"]);
});

// verifies: B-951317f9, B-27287810
test("outside git, preservation evidence is recorded with no declarations_digest field rather than as having no subject", () => {
  const root = workspace({ repository: false });
  const id = capture(root);
  writeSource(root, id);
  const goalId = start(root, [id]);
  const constraint = goalJson(root, goalId).constraints.find((item) => item.behavior_id === id);
  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", constraint.id, "--kind", "test",
    "--verdict", "pass", "--summary", "still one row per record", "--reference", "test/kept"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8"));
  const node = graph.nodes.find((item) => item.type === "evidence" && item.attributes?.subject_id === constraint.id);
  assert.equal(Object.hasOwn(node.attributes, "declarations_digest"), false, JSON.stringify(node.attributes));
  assert.equal(Object.hasOwn(node.attributes, "digest_subject"), false, JSON.stringify(node.attributes));
});

// verifies: B-d3f53dd7
test("the stored digest is the newest observation's: a string, null when it has none, undefined with no observation", () => {
  const node = (id, at, attributes) => ({ id, type: "evidence", created_at: at, attributes: { subject_id: "CON-0002", verdict: "pass", ...attributes } });
  assert.equal(storedPreservationDigest("CON-0002", []), undefined);
  assert.equal(storedPreservationDigest("CON-0002", [node("EVD-0001", "2026-10-31T10:00:00Z", { subject_id: "CON-0009" })]), undefined);
  const older = node("EVD-0001", "2026-10-31T10:00:00Z", { declarations_digest: "sha256:old" });
  const newer = node("EVD-0002", "2026-10-31T11:00:00Z", {});
  assert.equal(storedPreservationDigest("CON-0002", [older]), "sha256:old");
  assert.equal(storedPreservationDigest("CON-0002", [newer, older]), null);
  assert.equal(storedPreservationDigest("CON-0002", [null, "x", older]), "sha256:old");
});

// verifies: B-d3f53dd7
test("the subject is the anchored declarations, or one path per file at file grain", () => {
  const anchored = "// governs: B-00000001\nexport function a() {}\n// governs: none\nexport function b() {}\n";
  assert.deepEqual(declarationsSubject("B-00000001", ["src/x.mjs"], () => anchored), ["src/x.mjs:function a"]);
  assert.deepEqual(declarationsSubject("B-00000002", ["src/y.mjs", "src/x.mjs"], () => anchored), ["src/x.mjs", "src/y.mjs"]);
  assert.deepEqual(declarationsSubject("B-00000001", ["gone.mjs"], () => null), []);
});
