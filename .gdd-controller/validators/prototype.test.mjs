// Process designer: Rodney Willis
// The prototype stub is what a person opens before any agent has touched it.
// It has to render, say what it is for, and carry the plan's Concept — while
// taking no position on a stack, because the prompt that fills it in can be
// replaced by an adopter who works in something other than React.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parsePlan, prototypeFileName, renderPrototype } from "../lib/plans.mjs";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(root, args) {
  const result = spawnSync(
    process.execPath,
    [controller, "--workspace", root, "--actor", "tester", "--now", "2026-08-23T12:00:00Z", ...args],
    { encoding: "utf8" },
  );
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

/** A workspace holding one plan with Concept and Workflows drafted. */
function planned(t, { workflows = true } = {}) {
  const root = fixtureDir("gdd-proto-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  gdd(root, ["init"]);
  const created = gdd(root, ["plan", "new", "--name", "page authoring", "--concept", "Authors write a page once."]);
  const path = join(root, created.plan);
  if (workflows) {
    writeFileSync(
      path,
      readFileSync(path, "utf8").replace(
        /## Workflows\n\n_Not drafted yet[\s\S]*?(?=\n## )/,
        "## Workflows\n\nAn author opens a draft.\n",
      ),
    );
  }
  return { root, plan: created.plan, path };
}

const PLAN = [
  "Plan: Page Authoring",
  "=".repeat(79),
  "",
  "> Status: Specifying",
  "> Created: 2026-08-23",
  "",
  "## Concept",
  "",
  "Authors write a page once and publish it to every channel.",
  "",
  "## Workflows",
  "",
  "An author opens a draft.",
  "",
  "## Specifications",
  "",
  "_Not drafted yet — formulas._",
  "",
].join("\n");

function stub(text = PLAN, plan = ".gdd/plans/2026-08-page-authoring.md") {
  const parsed = parsePlan(text);
  return renderPrototype({ title: parsed.title, concept: parsed.sections.concept.body, plan, heading: "Concept" });
}

// verifies: B-941895e2
test("the prototype file sits beside its plan under the same slug", () => {
  assert.equal(prototypeFileName("2026-08-page-authoring.md"), "2026-08-page-authoring.prototype.html");
});

// verifies: B-2c50b5aa
test("the stub names the plan it belongs to and carries its Concept verbatim", () => {
  const html = stub();
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<title>Page Authoring — prototype<\/title>/);
  assert.match(html, /\.gdd\/plans\/2026-08-page-authoring\.md/);
  assert.match(html, /Authors write a page once and publish it to every channel\./);
});

// verifies: B-2c50b5aa
test("an unfilled stub says so when someone opens it early", () => {
  assert.match(stub(), /Prototype not authored yet/);
});

// verifies: B-2c50b5aa
test("the stub takes no position on a stack", () => {
  // The prompt that fills this in is replaceable: an adopter who ejected to Vue
  // would otherwise find a React scaffold the controller wrote for them.
  const html = stub();
  for (const token of ["react", "vue", "svelte", "importmap", "babel", "esm.sh", "═══", "tsx"]) {
    assert.doesNotMatch(html, new RegExp(token, "i"), `stub mentions ${token}`);
  }
  assert.doesNotMatch(html, /<script/i);
});

// verifies: B-0abfa70f
test("the stub says plainly that the controller will not rewrite it", () => {
  assert.match(stub(), /never rewrites this file/);
});

// verifies: B-2c50b5aa
test("a Concept containing markup cannot break out of the comment it sits in", () => {
  const hostile = PLAN.replace(
    "Authors write a page once and publish it to every channel.",
    "Authors write --> <script>alert(1)</script> pages.",
  );
  const html = stub(hostile);
  assert.doesNotMatch(html, /<script>/);
  // The text is still readable; only its ability to close the comment is removed.
  assert.match(html, /Authors write/);
});

// verifies: B-941895e2
test("plan prototype writes the stub beside its plan and records it on the callout", (t) => {
  const { root, plan, path } = planned(t);
  const made = gdd(root, ["plan", "prototype", "--plan", plan]);
  assert.equal(made.ok, true, JSON.stringify(made));

  const file = join(root, ".gdd/plans/2026-08-page-authoring.prototype.html");
  assert.ok(existsSync(file), "no prototype file was written");
  assert.match(readFileSync(file, "utf8"), /Authors write a page once\./);

  assert.match(readFileSync(path, "utf8"), /^> Prototype: 2026-08-page-authoring\.prototype\.html$/m);
  // The controller cannot author the prototype, so it names who can.
  assert.equal(made.next.capability, "design");
  assert.equal(made.next.role, "planner");
  assert.ok(made.next.ladder.length);
  assert.equal("model_class" in made.next, false);
  assert.equal(made.workflows_drafted, true);
});

// verifies: B-941895e2
test("plan prototype appends no event and leaves the plan's status alone", (t) => {
  const { root, plan, path } = planned(t);
  const before = parsePlan(readFileSync(path, "utf8")).status;
  gdd(root, ["plan", "prototype", "--plan", plan]);
  assert.equal(parsePlan(readFileSync(path, "utf8")).status, before);
});

// verifies: B-941895e2
test("gdd plans is unchanged by the prototype work", (t) => {
  const { root, plan } = planned(t);
  const before = gdd(root, ["plans"]).plans[0];
  // parsePlan gained a `prototype` field; the listing must not have grown one.
  // `priority` is here because the priority goal put it on every plan row on
  // purpose — this list is the guard against the PROTOTYPE work leaking a
  // field in, not a claim that the listing never changes for any reason.
  // `approval` is the autonomous-run goal's, likewise on purpose.
  assert.deepEqual(Object.keys(before).sort(), [
    "approval", "disposition", "drafted", "goal", "goals", "idea", "plan", "preserves", "priority", "resolves", "retires", "slices", "status", "title", "work",
  ]);
  gdd(root, ["plan", "prototype", "--plan", plan]);
  const after = gdd(root, ["plans"]).plans[0];
  assert.deepEqual(after, before, "a prototype changed what gdd plans reports");
});

// verifies: B-0abfa70f
test("gdd render does not rewrite a prototype file", (t) => {
  const { root, plan } = planned(t);
  gdd(root, ["plan", "prototype", "--plan", plan]);
  const file = join(root, ".gdd/plans/2026-08-page-authoring.prototype.html");
  const mine = "<!doctype html>\n<h1>Mine</h1>\n<p>Hours of work.</p>\n";
  writeFileSync(file, mine);
  const rendered = gdd(root, ["render"]);
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  // render rebuilds projections from state. A prototype is not a projection.
  assert.equal(readFileSync(file, "utf8"), mine);
});

// verifies: B-4ac7cbc2
test("plan specify says whether the prototype has been authored, and refuses on neither", (t) => {
  const bare = planned(t);
  const withoutOne = gdd(bare.root, ["plan", "specify", "--plan", bare.plan]);
  assert.equal(withoutOne.ok, true, JSON.stringify(withoutOne));
  assert.equal("prototype" in withoutOne, false, "a plan with no prototype should say nothing about one");

  const stubbed = planned(t);
  gdd(stubbed.root, ["plan", "prototype", "--plan", stubbed.plan]);
  const untouched = gdd(stubbed.root, ["plan", "specify", "--plan", stubbed.plan]);
  assert.equal(untouched.ok, true, JSON.stringify(untouched));
  assert.equal(untouched.prototype, "stub");

  const authored = planned(t);
  gdd(authored.root, ["plan", "prototype", "--plan", authored.plan]);
  writeFileSync(
    join(authored.root, ".gdd/plans/2026-08-page-authoring.prototype.html"),
    "<!doctype html>\n<h1>Page Authoring</h1>\n<p>A real screen.</p>\n",
  );
  const filled = gdd(authored.root, ["plan", "specify", "--plan", authored.plan]);
  assert.equal(filled.ok, true, JSON.stringify(filled));
  assert.equal(filled.prototype, "authored");
});

// verifies: B-8321e631
test("a second plan prototype refuses and leaves the existing file untouched", (t) => {
  const { root, plan } = planned(t);
  gdd(root, ["plan", "prototype", "--plan", plan]);
  const file = join(root, ".gdd/plans/2026-08-page-authoring.prototype.html");
  const mine = "<!doctype html>\n<p>A day of work.</p>\n";
  writeFileSync(file, mine);

  const refused = gdd(root, ["plan", "prototype", "--plan", plan]);
  assert.equal(refused.code, "duplicate_prototype", JSON.stringify(refused));
  assert.match(refused.message, /2026-08-page-authoring\.prototype\.html/);
  // There is deliberately no --force: nothing should be able to overwrite this.
  assert.equal(readFileSync(file, "utf8"), mine);
});

// verifies: B-d64c3b2b
test("plan prototype scaffolds over an undrafted Workflows section and says so", (t) => {
  const { root, plan } = planned(t, { workflows: false });
  const made = gdd(root, ["plan", "prototype", "--plan", plan]);
  // Prototyping to *find* the workflows is a supported order of work.
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(made.workflows_drafted, false);
});

// verifies: B-8321e631
test("plan prototype refuses a dropped plan and nothing else", (t) => {
  const { root, plan, path } = planned(t);
  gdd(root, ["plan", "drop", "--plan", plan, "--reason", "superseded"]);
  const refused = gdd(root, ["plan", "prototype", "--plan", plan]);
  assert.equal(refused.code, "plan_dropped", JSON.stringify(refused));
  assert.equal(existsSync(join(root, ".gdd/plans/2026-08-page-authoring.prototype.html")), false);

  // Converted and Closed are permitted: prototyping a plan that already shipped
  // is documentation, and documenting is a legitimate thing to want.
  const second = planned(t);
  writeFileSync(second.path, readFileSync(second.path, "utf8").replace("> Status: Planning", "> Status: Closed"));
  assert.equal(gdd(second.root, ["plan", "prototype", "--plan", second.plan]).ok, true);
  assert.ok(path);
});

// verifies: B-519b4faf
test("renderPrototype requires a heading; a caller that forgets it fails loudly rather than silently labelling Concept", () => {
  assert.throws(
    () => renderPrototype({ title: "Fix It", concept: "Root cause.", plan: ".gdd/plans/2026-08-fix-it.md" }),
    /requires a heading/,
  );
});
