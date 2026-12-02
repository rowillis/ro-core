// Process designer: Rodney Willis
// Every rule the instruction source held at the goal's base commit is listed with the rendered file that carries it now.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderSurfaces } from "../lib/surfaces.mjs";

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const map = JSON.parse(readFileSync(join(processRoot, "interfaces/moved-rules.json"), "utf8"));
const ALWAYS_LOADED = new Set(["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md"]);
const norm = (text) => text.replace(/\s+/g, " ");
const MIN_CARRIER = 40;

function sourceRoot() {
  const dir = fixtureDir("moved-rules-");
  writeFileSync(join(dir, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  return dir;
}

/** Each rendered path's text across both repository kinds, plus on-demand controller reference docs. */
function renderedText() {
  const text = {};
  for (const rendered of [renderSurfaces(processRoot), renderSurfaces(processRoot, sourceRoot())]) {
    for (const [path, content] of Object.entries(rendered)) text[path] = norm(`${text[path] ?? ""}\n${content}`);
  }
  const controllerDir = join(processRoot, "controller");
  if (existsSync(controllerDir)) {
    for (const entry of readdirSync(controllerDir)) {
      if (!entry.endsWith(".md")) continue;
      text[`.gdd-controller/controller/${entry}`] = norm(readFileSync(join(controllerDir, entry), "utf8"));
    }
  }
  return text;
}

/** The destinations in `rules` whose file no longer contains the rule (or its carrier). */
function missingDestinations(rules, text) {
  const missing = [];
  for (const entry of rules) {
    if (entry.retired) continue;
    for (const dest of entry.destinations) {
      if (!(text[dest.file] ?? "").includes(norm(dest.carrier ?? entry.rule))) missing.push({ rule: entry.rule, file: dest.file });
    }
  }
  return missing;
}

// verifies: B-a7973e2a
test("every listed destination still contains its rule", () => {
  assert.ok(map.rules.length > 0);
  assert.deepEqual(missingDestinations(map.rules, renderedText()), []);
});

// verifies: B-a7973e2a
test("a destination that lost its rule is reported", () => {
  const text = renderedText();
  const [first] = map.rules;
  text[first.destinations[0].file] = "";
  assert.ok(missingDestinations([first], text).length === 1);
});

// verifies: B-a7973e2a
test("each destination states whether its file is always loaded, and no rule has two always-loaded files", () => {
  for (const entry of map.rules) {
    if (entry.retired) continue;
    assert.ok(entry.destinations.length >= 1, entry.rule);
    for (const dest of entry.destinations) assert.equal(dest.always_loaded, ALWAYS_LOADED.has(dest.file), `${entry.rule} -> ${dest.file}`);
    assert.ok(entry.destinations.filter((dest) => dest.always_loaded).length <= 1, entry.rule);
  }
});

// verifies: B-a7973e2a
test("a carrier is a whole passage, not a bare token or a cut-off fragment", () => {
  for (const entry of map.rules) {
    for (const dest of entry.destinations) {
      const carrier = norm(dest.carrier ?? entry.rule);
      assert.ok(carrier.length >= MIN_CARRIER, `carrier too short to fail when the rule goes: ${carrier}`);
    }
  }
});

// verifies: B-a7973e2a
test("a retired rule gives its reason, lists no destination, and is no longer in any rendered file", () => {
  const text = Object.values(renderedText()).join("\n");
  for (const entry of map.rules.filter((rule) => rule.retired)) {
    assert.ok(typeof entry.retired === "string" && entry.retired.length >= 20, entry.rule);
    assert.deepEqual(entry.destinations, [], entry.rule);
    assert.ok(!text.includes(norm(entry.rule)), `still rendered: ${entry.rule}`);
  }
});

// verifies: B-a7973e2a
test("a bare-token carrier is refused by the length rule", () => {
  assert.ok(norm("Rodney Willis").length < MIN_CARRIER);
});
