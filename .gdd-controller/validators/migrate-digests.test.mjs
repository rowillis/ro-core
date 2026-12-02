// Process designer: Rodney Willis
//
// Coverage for `gdd migrate digests`: the read-only report on every stored
// declarations_digest, its form, and whether HEAD matches it under the legacy
// and the normalized computation.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { declarationsDigest } from "../lib/anchors.mjs";

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const FIXTURE_NONE = ["--input-form", "none|migrate digests fixtures only record evidence on these goals"];

function gdd(workspace, args) {
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", "2026-10-31T12:00:00Z", ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return parsed;
}

function git(root, ...args) {
  return spawnSync("git", ["-C", root, "-c", "user.name=A", "-c", "user.email=a@b.com", ...args], { encoding: "utf8" });
}

function commitAll(root, message) {
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", message);
}

const LIMITER = (behaviorId) => `// governs: ${behaviorId}\nexport function limit(count) {\n  return count > 3;\n}\n`;

/** A goal preserving `behaviorId`, with passing evidence recorded on its preservation constraint. */
function goalPreserving(root, behaviorId, title) {
  const defect = gdd(root, ["behavior", "capture", "--statement", `Fixture behaviour for ${title}.`,
    "--applies-to", "test/fixture.ts", "--defect", "fixture defect; not meant to be resolved"]);
  const goalId = gdd(root, ["goal", "start", "--title", title, "--outcome", "Abusive traffic is rejected",
    "--success", "abusive clients receive 429", "--preserves", behaviorId, ...FIXTURE_NONE, "--from-defect", defect.behavior_id]).goal_id;
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  const constraint = goal.constraints.find((item) => item.behavior_id === behaviorId);
  const evidence = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", constraint.id, "--kind", "test",
    "--verdict", "pass", "--summary", "still holds", "--reference", "test/kept"]);
  return { goalId, constraintId: constraint.id, evidenceId: evidence.node_id ?? newestEvidence(root, goalId, constraint.id).id };
}

function newestEvidence(root, goalId, subjectId) {
  return JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8")).nodes
    .filter((node) => node.type === "evidence" && node.attributes.subject_id === subjectId).at(-1);
}

/** Overwrites a stored digest, as a record written before the normalized form existed (or a damaged one) would read. */
function storeDigest(root, goalId, evidenceId, digest) {
  const graphPath = join(root, `.gdd/goals/${goalId}/graph.json`);
  const graph = JSON.parse(readFileSync(graphPath, "utf8"));
  graph.nodes.find((node) => node.id === evidenceId).attributes.declarations_digest = digest;
  writeFileSync(graphPath, JSON.stringify(graph, null, 2));
}

/** A committed workspace with one behavior anchored in an LF `src/limiter.mjs` and two goals preserving it. */
function fixture() {
  const root = fixtureDir("gdd-migrate-digests-");
  git(root, "init", "--quiet");
  gdd(root, ["init"]);
  const behaviorId = gdd(root, ["behavior", "capture", "--statement", "The limiter rejects the fourth request in a window.",
    "--applies-to", "src/limiter.mjs"]).behavior_id;
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/limiter.mjs"), LIMITER(behaviorId));
  commitAll(root, "baseline");
  const normalized = goalPreserving(root, behaviorId, "Normalized evidence");
  const legacy = goalPreserving(root, behaviorId, "Legacy evidence");
  assert.match(newestEvidence(root, normalized.goalId, normalized.constraintId).attributes.declarations_digest, /^sha256\+lf:[0-9a-f]{64}$/);
  const legacyDigest = declarationsDigest(behaviorId, ["src/limiter.mjs"], () => LIMITER(behaviorId), "legacy");
  assert.match(legacyDigest, /^sha256:[0-9a-f]{64}$/);
  storeDigest(root, legacy.goalId, legacy.evidenceId, legacyDigest);
  commitAll(root, "goals and evidence");
  return { root, behaviorId, normalized, legacy };
}

const rowFor = (report, goalId) => report.rows.filter((row) => row.goal_id === goalId)
  .map(({ stored_form, current_legacy, current_normalized, behavior_id, reason }) => ({ stored_form, current_legacy, current_normalized, behavior_id, reason }));

// verifies: B-1d1bd264
test("migrate digests reports a legacy and a normalized record as current under each computation against HEAD", () => {
  const { root, behaviorId, normalized, legacy } = fixture();
  const before = gdd(root, ["migrate", "digests", "--dry-run"]);
  assert.equal(before.applied, false);
  assert.equal(before.dry_run, true);
  assert.equal(before.head, git(root, "rev-parse", "HEAD").stdout.trim());
  assert.deepEqual(rowFor(before, normalized.goalId), [{ stored_form: "normalized", current_legacy: "yes", current_normalized: "yes", behavior_id: behaviorId, reason: undefined }]);
  assert.deepEqual(rowFor(before, legacy.goalId), [{ stored_form: "legacy", current_legacy: "yes", current_normalized: "yes", behavior_id: behaviorId, reason: undefined }]);
  assert.equal(rowFor(before, legacy.goalId).length + rowFor(before, normalized.goalId).length, before.rows.length);

  // CRLF and a BOM alone: only the normalized computation still matches either record.
  writeFileSync(join(root, "src/limiter.mjs"), `﻿${LIMITER(behaviorId).replace(/\n/g, "\r\n")}`);
  commitAll(root, "CRLF and a BOM");
  const converted = gdd(root, ["migrate", "digests", "--dry-run"]);
  for (const goalId of [normalized.goalId, legacy.goalId]) {
    assert.deepEqual(rowFor(converted, goalId).map((row) => [row.current_legacy, row.current_normalized]), [["no", "yes"]]);
  }

  // A changed character in the governed declaration: neither matches.
  writeFileSync(join(root, "src/limiter.mjs"), LIMITER(behaviorId).replace("count > 3", "count > 4"));
  commitAll(root, "boundary moved");
  const changed = gdd(root, ["migrate", "digests"]);
  for (const goalId of [normalized.goalId, legacy.goalId]) {
    assert.deepEqual(rowFor(changed, goalId).map((row) => [row.current_legacy, row.current_normalized]), [["no", "no"]]);
  }
});

// verifies: B-1d1bd264
test("migrate digests --goal narrows the report to that goal's records", () => {
  const { root, normalized, legacy } = fixture();
  const narrowed = gdd(root, ["migrate", "digests", "--dry-run", "--goal", legacy.goalId]);
  assert.deepEqual(narrowed.rows.map((row) => [row.goal_id, row.evidence_id]), [[legacy.goalId, legacy.evidenceId]]);
  const other = gdd(root, ["migrate", "digests", "--goal", normalized.goalId]);
  assert.deepEqual([...new Set(other.rows.map((row) => row.goal_id))], [normalized.goalId]);
});

// verifies: B-1d1bd264
test("migrate digests writes nothing in either mode: git status stays clean and applying rewrites no record", () => {
  const { root } = fixture();
  assert.equal(git(root, "status", "--porcelain", "--untracked-files=all").stdout, "");
  const dry = gdd(root, ["migrate", "digests", "--dry-run"]);
  assert.equal(git(root, "status", "--porcelain", "--untracked-files=all").stdout, "");
  const applied = gdd(root, ["migrate", "digests"]);
  assert.equal(git(root, "status", "--porcelain", "--untracked-files=all").stdout, "");
  assert.equal(applied.applied, false);
  assert.equal(Object.hasOwn(applied, "dry_run"), false);
  assert.match(applied.message, /Nothing needs rewriting/);
  assert.deepEqual(applied.rows, dry.rows);
});

// verifies: B-1d1bd264
test("migrate digests reports a stored form outside the recognized tags as unknown rather than guessing one", () => {
  const { root, normalized, legacy } = fixture();
  const stored = newestEvidence(root, normalized.goalId, normalized.constraintId).attributes.declarations_digest;
  storeDigest(root, normalized.goalId, normalized.evidenceId, stored.replace("sha256+lf:", "sha256+crlf:"));
  storeDigest(root, legacy.goalId, legacy.evidenceId, 7);
  const report = gdd(root, ["migrate", "digests", "--dry-run"]);
  for (const goalId of [normalized.goalId, legacy.goalId]) {
    assert.deepEqual(rowFor(report, goalId).map((row) => [row.stored_form, row.current_legacy, row.current_normalized, row.reason]),
      [["unknown", "unknown", "unknown", "stored_form_unknown"]]);
  }
});
