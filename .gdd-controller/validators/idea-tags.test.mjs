// Process designer: Rodney Willis
// Tags on an idea: `idea capture --tag`, `idea refine --tag / --untag`, the
// tag rule, the ten-tag limit, and the schema that admits only that form.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { validate } from "../lib/schema.mjs";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("..", import.meta.url));
const NOW = "2026-10-28T09:00:00Z";

function gdd(workspace, args, { now = NOW } = {}) {
  const argv = ["--workspace", workspace, "--actor", "tester", ...args, "--now", now];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-tags-");
  gdd(root, ["init"]);
  return root;
}

function capture(root, title, extra = []) {
  const captured = gdd(root, ["idea", "capture", "--title", title, "--need", "a need long enough to validate here", ...extra]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.idea_id;
}

function files(root, ideaId) {
  const dir = join(root, ".gdd/ideas", ideaId);
  return Object.fromEntries(readdirSync(dir).sort().map((name) => [name, readFileSync(join(dir, name), "utf8")]));
}

const stored = (root, ideaId) => JSON.parse(readFileSync(join(root, ".gdd/ideas", ideaId, "idea.json"), "utf8"));
const lastEvent = (root, ideaId) => JSON.parse(readFileSync(join(root, ".gdd/ideas", ideaId, "events.jsonl"), "utf8").trim().split("\n").at(-1));

// verifies: B-1377ab26, B-0020eda7
test("idea refine --tag lowercases the tag, records +tag, and leaves the revision alone", () => {
  const root = workspace();
  const ideaId = capture(root, "Roadmap item");
  const before = stored(root, ideaId).revision;
  const refined = gdd(root, ["idea", "refine", "--idea", ideaId, "--tag", "Patent-Roadmap"]);
  assert.equal(refined.ok, true, JSON.stringify(refined));
  assert.ok(refined.changes.includes("+tag patent-roadmap"), JSON.stringify(refined.changes));
  const idea = stored(root, ideaId);
  assert.deepEqual(idea.tags, ["patent-roadmap"]);
  assert.equal(idea.revision, before);
  const event = lastEvent(root, ideaId);
  assert.equal(event.type, "idea.refined");
  assert.deepEqual(event.payload.tags_added, ["patent-roadmap"]);
  assert.equal(Object.hasOwn(event.payload, "tags_removed"), false);
});

// verifies: B-0020eda7
test("idea capture --tag stores each tag once, in the order given", () => {
  const root = workspace();
  const ideaId = capture(root, "Tagged at capture", ["--tag", "a", "--tag", "b", "--tag", "A"]);
  assert.deepEqual(stored(root, ideaId).tags, ["a", "b"]);
  const untagged = capture(root, "Captured with no tags");
  assert.equal(Object.hasOwn(stored(root, untagged), "tags"), false);
});

// verifies: B-0020eda7
test("a value that breaks the tag rule refuses invalid_value and writes nothing; fifty characters is accepted", () => {
  const root = workspace();
  const ideaId = capture(root, "Rule checks");
  const before = files(root, ideaId);
  for (const value of ["has space", "under_score", "-lead", "trail-", "a--b", "", "x".repeat(51), "dot.ted", "é"]) {
    const refused = gdd(root, ["idea", "refine", "--idea", ideaId, "--tag", value]);
    assert.equal(refused.ok, false, `accepted ${JSON.stringify(value)}`);
    assert.equal(refused.code, "invalid_value", JSON.stringify(refused));
    assert.equal(refused.details.flag, "tag");
    assert.equal(refused.details.value, value);
    assert.ok(refused.details.rule, JSON.stringify(refused));
    assert.deepEqual(files(root, ideaId), before, `wrote for ${JSON.stringify(value)}`);
  }
  // A bad tag beside an otherwise valid change still writes nothing.
  const mixed = gdd(root, ["idea", "refine", "--idea", ideaId, "--risk", "some risk", "--tag", "good", "--tag", "bad_tag"]);
  assert.equal(mixed.code, "invalid_value");
  assert.deepEqual(files(root, ideaId), before);
  const capturedBad = gdd(root, ["idea", "capture", "--title", "Bad tag", "--need", "a need long enough to validate here", "--tag", "no good"]);
  assert.equal(capturedBad.code, "invalid_value");
  const fifty = gdd(root, ["idea", "refine", "--idea", ideaId, "--tag", "y".repeat(50)]);
  assert.equal(fifty.ok, true, JSON.stringify(fifty));
});

// verifies: B-0020eda7
test("an eleventh distinct tag refuses with limit 10; re-adding a carried tag alone refuses no_change", () => {
  const root = workspace();
  const ten = Array.from({ length: 10 }, (_, index) => ["--tag", `t${index}`]).flat();
  const ideaId = capture(root, "Ten tags", ten);
  const before = files(root, ideaId);
  const eleventh = gdd(root, ["idea", "refine", "--idea", ideaId, "--tag", "t10"]);
  assert.equal(eleventh.code, "invalid_value", JSON.stringify(eleventh));
  assert.equal(eleventh.details.limit, 10);
  assert.equal(eleventh.details.would_carry, 11);
  assert.deepEqual(files(root, ideaId), before);
  const again = gdd(root, ["idea", "refine", "--idea", ideaId, "--tag", "T3"], { now: "2026-10-28T10:00:00Z" });
  assert.equal(again.code, "no_change", JSON.stringify(again));
  assert.deepEqual(files(root, ideaId), before);
  // Swapping one tag for another stays at ten and succeeds.
  const swap = gdd(root, ["idea", "refine", "--idea", ideaId, "--untag", "t0", "--tag", "t10"]);
  assert.equal(swap.ok, true, JSON.stringify(swap));
  assert.equal(stored(root, ideaId).tags.length, 10);
  const capturedEleven = gdd(root, ["idea", "capture", "--title", "Eleven", "--need", "a need long enough to validate here", ...ten, "--tag", "t10"]);
  assert.equal(capturedEleven.code, "invalid_value");
  assert.equal(capturedEleven.details.limit, 10);
});

// verifies: B-0020eda7
test("--untag removes a carried tag, drops the field with the last one, and refuses a tag not carried", () => {
  const root = workspace();
  const ideaId = capture(root, "Untagging", ["--tag", "x", "--tag", "y"]);
  const removed = gdd(root, ["idea", "refine", "--idea", ideaId, "--untag", "X"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.ok(removed.changes.includes("-tag x"), JSON.stringify(removed.changes));
  assert.deepEqual(lastEvent(root, ideaId).payload.tags_removed, ["x"]);
  assert.deepEqual(stored(root, ideaId).tags, ["y"]);
  const before = files(root, ideaId);
  const unknown = gdd(root, ["idea", "refine", "--idea", ideaId, "--untag", "z"]);
  assert.equal(unknown.code, "unknown_tag", JSON.stringify(unknown));
  assert.equal(unknown.details.tag, "z");
  assert.deepEqual(unknown.details.carried, ["y"]);
  const both = gdd(root, ["idea", "refine", "--idea", ideaId, "--tag", "y", "--untag", "Y"]);
  assert.equal(both.code, "invalid_value", JSON.stringify(both));
  assert.equal(both.details.flag, "tag");
  assert.equal(both.details.value, "y");
  const badUntag = gdd(root, ["idea", "refine", "--idea", ideaId, "--untag", "no_good"]);
  assert.equal(badUntag.code, "invalid_value");
  assert.equal(badUntag.details.flag, "untag");
  assert.deepEqual(files(root, ideaId), before);
  const last = gdd(root, ["idea", "refine", "--idea", ideaId, "--untag", "y"]);
  assert.equal(last.ok, true, JSON.stringify(last));
  assert.equal(Object.hasOwn(stored(root, ideaId), "tags"), false);
});

// verifies: B-92068e6f
test("tagging a parked idea refuses idea_not_open", () => {
  const root = workspace();
  const ideaId = capture(root, "Parked one", ["--tag", "x"]);
  const parked = gdd(root, ["idea", "park", "--idea", ideaId, "--reason", "not now, maybe later"]);
  assert.equal(parked.ok, true, JSON.stringify(parked));
  const refused = gdd(root, ["idea", "refine", "--idea", ideaId, "--tag", "y"]);
  assert.equal(refused.code, "idea_not_open", JSON.stringify(refused));
});

// verifies: B-0020eda7
test("the idea schema admits only absent tags or up to ten distinct rule-conforming strings", () => {
  const root = workspace();
  const idea = stored(root, capture(root, "Schema probe"));
  const schema = JSON.parse(readFileSync(join(processRoot, "schemas/idea.schema.json"), "utf8"));
  const errorsFor = (tags) => validate({ ...idea, tags }, schema);
  assert.deepEqual(errorsFor(["a", "b-2"]), []);
  for (const bad of ["a", ["Upper"], ["a", "a"], ["bad_tag"], [""], ["x".repeat(51)], Array.from({ length: 11 }, (_, index) => `t${index}`)]) {
    assert.ok(errorsFor(bad).length, `schema admitted ${JSON.stringify(bad)}`);
  }
});

const ideasRows = (result) => result.ideas.map((row) => row.id).sort();

// verifies: B-28031a31, B-0020eda7, B-7f705dac, B-3a6c9ab7
test("gdd ideas --tag lists the ideas carrying every given tag, and every row carries tags", () => {
  const root = workspace();
  const a = capture(root, "Idea A", ["--tag", "x", "--tag", "y"]);
  const b = capture(root, "Idea B", ["--tag", "x"]);
  const c = capture(root, "Idea C");
  const all = gdd(root, ["ideas"]);
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.deepEqual(Object.fromEntries(all.ideas.map((row) => [row.id, row.tags])), { [a]: ["x", "y"], [b]: ["x"], [c]: [] });
  assert.deepEqual(ideasRows(gdd(root, ["ideas", "--tag", "x"])), [a, b].sort());
  assert.deepEqual(ideasRows(gdd(root, ["ideas", "--tag", "x", "--tag", "y"])), [a]);
  const none = gdd(root, ["ideas", "--tag", "z"]);
  assert.equal(none.ok, true, JSON.stringify(none));
  assert.deepEqual(none.ideas, []);
  assert.deepEqual(ideasRows(gdd(root, ["ideas", "--tag", "X"])), [a, b].sort());
  const bad = gdd(root, ["ideas", "--tag", "bad_tag"]);
  assert.equal(bad.code, "invalid_value", JSON.stringify(bad));
  assert.equal(bad.details.flag, "tag");
  const withIdea = gdd(root, ["ideas", "--idea", a, "--tag", "x"]);
  assert.equal(withIdea.code, "invalid_value", JSON.stringify(withIdea));
  const one = gdd(root, ["ideas", "--idea", a]);
  assert.deepEqual(one.ideas[0].tags, ["x", "y"]);
});

// verifies: B-28031a31, B-7f705dac
test("a parked idea is found by --tag only with --history", () => {
  const root = workspace();
  const ideaId = capture(root, "Parked and tagged", ["--tag", "x"]);
  const untagged = capture(root, "Parked and untagged");
  for (const id of [ideaId, untagged]) {
    assert.equal(gdd(root, ["idea", "park", "--idea", id, "--reason", "not now, maybe later"]).ok, true);
  }
  assert.deepEqual(ideasRows(gdd(root, ["ideas", "--tag", "x"])), []);
  assert.deepEqual(ideasRows(gdd(root, ["ideas", "--tag", "x", "--history"])), [ideaId]);
});

// verifies: B-54900ab2
test("idea.md states the idea's tags, or a dash when it has none", () => {
  const root = workspace();
  const ideaId = capture(root, "Shown in the document");
  const doc = () => readFileSync(join(root, ".gdd/ideas", ideaId, "idea.md"), "utf8");
  assert.match(doc(), /^> Tags: —$/m);
  assert.equal(gdd(root, ["idea", "refine", "--idea", ideaId, "--tag", "Patent-Roadmap", "--tag", "b"]).ok, true);
  assert.match(doc(), /^> Tags: patent-roadmap, b$/m);
});

// verifies: B-5155e31c, B-d984aafe
test("each idea peel on the dashboard carries the idea's tags", () => {
  const root = workspace();
  const tagged = capture(root, "Tagged peel", ["--tag", "x"]);
  const plain = capture(root, "Untagged peel");
  const result = gdd(root, ["dashboard"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const peels = Object.fromEntries(result.peels.filter((peel) => peel.kind === "idea").map((peel) => [peel.id, peel.tags]));
  assert.deepEqual(peels, { [tagged]: ["x"], [plain]: [] });
});

// verifies: B-28031a31, B-0020eda7, B-7f705dac, B-3a6c9ab7
test("tags that break the schema fail validation, and the portfolio and filter read them as no tags", () => {
  for (const broken of ["x", ["Upper"]]) {
    const root = workspace();
    const ideaId = capture(root, "Broken tags", ["--tag", "x"]);
    const path = join(root, ".gdd/ideas", ideaId, "idea.json");
    writeFileSync(path, `${JSON.stringify({ ...stored(root, ideaId), tags: broken }, null, 2)}\n`);
    const one = gdd(root, ["ideas", "--idea", ideaId]);
    assert.equal(one.ideas[0].passed, false, JSON.stringify(one));
    const all = gdd(root, ["ideas"]);
    assert.deepEqual(all.ideas.find((row) => row.id === ideaId).tags, []);
    assert.deepEqual(gdd(root, ["ideas", "--tag", "x"]).ideas, []);
    assert.deepEqual(gdd(root, ["ideas", "--tag", "upper"]).ideas, []);
    const validator = (flags) => spawnSync(process.execPath, [join(processRoot, "validators/validate.mjs"), "--process-root", processRoot, "--workspace", root, ...flags], { encoding: "utf8" });
    const validated = validator(["--idea", ideaId]);
    assert.equal(validated.status, 1, validated.stdout);
    assert.equal(JSON.parse(validated.stdout).ideas[0].passed, false);
    const portfolio = validator(["--ideas"]);
    assert.deepEqual(JSON.parse(portfolio.stdout).ideas.find((row) => row.id === ideaId).tags, []);
  }
});

// verifies: B-28031a31
test("tags change nothing in the portfolio's confidence and next action, nor in next or queue", () => {
  const outputs = (tags) => {
    const root = workspace();
    capture(root, "Same idea", tags);
    const row = gdd(root, ["ideas"]).ideas[0];
    const strip = (result) => JSON.stringify(result).replace(/IDEA-[0-9a-z-]+/g, "IDEA");
    return { confidence: row.confidence, next_action: row.next_action, next: strip(gdd(root, ["next"])), queue: strip(gdd(root, ["queue"])) };
  };
  assert.deepEqual(outputs(["--tag", "x"]), outputs([]));
});

// verifies: B-0020eda7
test("tagging an idea whose stored tags break the rule refuses unreadable_state and writes nothing", () => {
  for (const broken of ["x", ["Upper"]]) {
    const root = workspace();
    const ideaId = capture(root, "Broken tags refine", ["--tag", "x"]);
    const path = join(root, ".gdd/ideas", ideaId, "idea.json");
    writeFileSync(path, `${JSON.stringify({ ...stored(root, ideaId), tags: broken }, null, 2)}\n`);
    for (const flags of [["--tag", "y"], ["--untag", "x"]]) {
      const before = files(root, ideaId);
      const refused = gdd(root, ["idea", "refine", "--idea", ideaId, ...flags]);
      assert.equal(refused.ok, false, JSON.stringify(refused));
      assert.equal(refused.code, "unreadable_state");
      assert.equal(refused.details.field, "tags");
      assert.deepEqual(files(root, ideaId), before);
    }
  }
});
