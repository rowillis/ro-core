// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { initRepo, write, commit, gdd } from "./anchors-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { splitDeclarations } from "../lib/declarations.mjs";
import { pathMatches } from "../lib/audit.mjs";
import {
  appliesToEntryForm, resolveAppliesTo,
  declarationsDigest, digestFormOf, textAnchorIds,
} from "../lib/anchors.mjs";

/* ============================================================= file_grain: capture/amend round trip */

// verifies: B-cb8717b7
test("behavior capture --file-grain records the field; a short reason and a missing separator both refuse", () => {
  const workspace = fixtureDir("gdd-anchors-capture-filegrain-");
  gdd(workspace, ["init"]);

  const noSeparator = gdd(workspace, ["behavior", "capture",
    "--statement", "A rule spanning a whole directory of small modules.",
    "--applies-to", "lib",
    "--file-grain", "lib"]);
  assert.equal(noSeparator.ok, false, JSON.stringify(noSeparator));
  assert.equal(noSeparator.code, "invalid_value");

  const tooShort = gdd(workspace, ["behavior", "capture",
    "--statement", "A rule spanning a whole directory of small modules.",
    "--applies-to", "lib",
    "--file-grain", "lib|too short"]);
  assert.equal(tooShort.ok, false, JSON.stringify(tooShort));
  assert.equal(tooShort.code, "invalid_value");

  const captured = gdd(workspace, ["behavior", "capture",
    "--statement", "A rule spanning a whole directory of small modules.",
    "--applies-to", "lib",
    "--file-grain", "lib|the rule spans the whole directory, no one file owns it"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  assert.deepEqual(captured.behavior.file_grain, [{ path: "lib", why: "the rule spans the whole directory, no one file owns it" }]);
  const onDisk = JSON.parse(readFileSync(join(workspace, ".gdd/behaviors", `${captured.behavior_id}.json`), "utf8"));
  assert.deepEqual(onDisk.file_grain, [{ path: "lib", why: "the rule spans the whole directory, no one file owns it" }]);
});

// verifies: B-cb8717b7
test("behavior amend --file-grain adds or replaces an entry by path; --clear-file-grain removes one; both count as a change", () => {
  const workspace = fixtureDir("gdd-anchors-amend-filegrain-");
  gdd(workspace, ["init"]);
  const captured = gdd(workspace, ["behavior", "capture",
    "--statement", "A rule spanning a whole directory of small modules.",
    "--applies-to", "lib"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));

  // Neither flag alone with nothing else still refuses no_change unless one
  // of --file-grain/--clear-file-grain rides along -- proving both count.
  const added = gdd(workspace, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--file-grain", "lib|the rule spans the whole directory, no one file owns it"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.deepEqual(added.behavior.file_grain, [{ path: "lib", why: "the rule spans the whole directory, no one file owns it" }]);

  // A second --file-grain for the same path replaces the reason rather than
  // growing the array.
  const replaced = gdd(workspace, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--file-grain", "lib|a corrected, still sufficiently long reason"]);
  assert.equal(replaced.ok, true, JSON.stringify(replaced));
  assert.deepEqual(replaced.behavior.file_grain, [{ path: "lib", why: "a corrected, still sufficiently long reason" }]);

  const cleared = gdd(workspace, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--clear-file-grain", "lib"]);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.equal(cleared.behavior.file_grain, undefined);
  const onDisk = JSON.parse(readFileSync(join(workspace, ".gdd/behaviors", `${captured.behavior_id}.json`), "utf8"));
  assert.equal(onDisk.file_grain, undefined);
});

/* ------------------------------------------- declarations digest (slice 4) */

/** A `read` over an in-memory tree, null for a path it does not hold. */
function treeReader(tree) {
  return (path) => (Object.hasOwn(tree, path) ? tree[path] : null);
}

// verifies: B-951317f9
test("declarationsDigest digests a matched set past the string limit, and refuses one file too large to read", () => {
  // 600 files of 1 MiB: more text than one JavaScript string can hold, so the
  // digest cannot be taken by serializing every unit at once.
  const text = "x".repeat(1024 * 1024);
  const files = Array.from({ length: 600 }, (_, i) => `data/f${i}.txt`);
  assert.match(declarationsDigest("B-11111111", files, () => text, "normalized"), /^sha256\+lf:[0-9a-f]{64}$/);

  const tooLarge = () => { throw Object.assign(new RangeError("Cannot create a string longer than 0x1fffffe8 characters"), { code: "ERR_STRING_TOO_LONG" }); };
  assert.throws(() => declarationsDigest("B-11111111", ["data/huge.bin"], tooLarge, "normalized"),
    (error) => error.code === "declaration_file_too_large" && error.details.path === "data/huge.bin");
  const other = () => { throw new Error("disk failure"); };
  assert.throws(() => declarationsDigest("B-11111111", ["data/a.txt"], other, "normalized"), /disk failure/);
});

// verifies: B-951317f9
test("declarationsDigest keeps the digest a whole-set serialization gives, for a pair across a chunk edge and every sort order", () => {
  const sha = (units) => createHash("sha256").update(JSON.stringify(units)).digest("hex");
  const pad = "a".repeat(1024 * 1024 - 1);
  const tree = {
    // Key order differs from path order: "a-b:" sorts before "a:".
    a: `${pad}\u{1F600}\n\t"quoted"\\`,
    "a-b": "plain",
    "c.txt": `lone \uD83D half and control \u0001`,
    empty: "",
  };
  const files = Object.keys(tree);
  const whole = Object.entries(tree).map(([path, text]) => [`${path}:`, text.replace(/\s+$/, "")]).sort((x, y) => (x[0] < y[0] ? -1 : 1));
  assert.equal(declarationsDigest("B-11111111", files, treeReader(tree)), `sha256:${sha(whole)}`);
  assert.equal(declarationsDigest("B-11111111", files, treeReader(tree), "normalized"), `sha256+lf:${sha(whole)}`);

  const anchored = { "src/a.mjs": "// governs: B-11111111\nexport const A = 1;\n", "src/b.mjs": "// governs: none\nexport const B = 2;\n" };
  const units = [["src/a.mjs:binding A", "// governs: B-11111111\nexport const A = 1;"]];
  assert.equal(declarationsDigest("B-11111111", Object.keys(anchored), treeReader(anchored)), `sha256:${sha(units)}`);
});

// verifies: B-951317f9
test("declarationsDigest covers only the declarations anchored to the behavior, in any file order", () => {
  const id = "B-11111111";
  const tree = {
    "src/a.mjs": `// governs: ${id}\nexport function limit() {\n  return 3;\n}\n\n// governs: none\nexport function other() {\n  return 1;\n}\n`,
    "src/b.mjs": `// governs: ${id}, B-22222222\nexport const WINDOW = 60;\n`,
  };
  const files = ["src/a.mjs", "src/b.mjs"];
  const digest = declarationsDigest(id, files, treeReader(tree));
  assert.match(digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(declarationsDigest(id, ["src/b.mjs", "src/a.mjs", "src/a.mjs"], treeReader(tree)), digest);

  // An unanchored declaration, or trailing blank lines, change nothing the anchor names.
  const unrelated = { ...tree, "src/a.mjs": `${tree["src/a.mjs"].replace("return 1;", "return 2;")}\n\n` };
  assert.equal(declarationsDigest(id, files, treeReader(unrelated)), digest);

  // An anchored declaration's text does.
  const changed = { ...tree, "src/a.mjs": tree["src/a.mjs"].replace("return 3;", "return 4;") };
  assert.notEqual(declarationsDigest(id, files, treeReader(changed)), digest);

  // So does losing the anchor: that declaration no longer decides the behavior.
  const unanchored = { ...tree, "src/b.mjs": "// governs: B-22222222\nexport const WINDOW = 60;\n" };
  assert.notEqual(declarationsDigest(id, files, treeReader(unanchored)), digest);
});

// verifies: B-951317f9
test("declarationsDigest falls back to whole files: a whole-line anchor, and file grain when nothing is anchored", () => {
  const id = "B-11111111";
  // An S8 whole-line anchor anchors the file it is in, so any edit there counts...
  const docs = { "docs/rule.md": `<!-- governs: ${id} -->\nThe rule.\n`, "src/a.mjs": "// governs: none\nexport const X = 1;\n" };
  const files = ["docs/rule.md", "src/a.mjs"];
  const anchoredDoc = declarationsDigest(id, files, treeReader(docs));
  assert.notEqual(declarationsDigest(id, files, treeReader({ ...docs, "docs/rule.md": `${docs["docs/rule.md"]}More.\n` })), anchoredDoc);
  // ...and the unanchored JS file beside it is not part of the digest.
  assert.equal(declarationsDigest(id, files, treeReader({ ...docs, "src/a.mjs": "// governs: none\nexport const X = 2;\n" })), anchoredDoc);

  // No anchor anywhere: every matched file is a unit, so an edit to any of them counts.
  const plain = { "config/limits.json": "{\"limit\": 3}\n", "src/a.mjs": "// governs: none\nexport const X = 1;\n" };
  const grainFiles = ["config/limits.json", "src/a.mjs"];
  const fileGrain = declarationsDigest(id, grainFiles, treeReader(plain));
  assert.notEqual(declarationsDigest(id, grainFiles, treeReader({ ...plain, "src/a.mjs": "// governs: none\nexport const X = 2;\n" })), fileGrain);
  assert.notEqual(declarationsDigest(id, grainFiles, treeReader({ ...plain, "config/limits.json": "{\"limit\": 4}\n" })), fileGrain);

  // A path the reader has nothing for contributes nothing.
  assert.equal(declarationsDigest(id, [...grainFiles, "src/gone.mjs"], treeReader(plain)), fileGrain);
});

/* ------------------------------------- capture resolves --applies-to entries */

const TREE = {
  "src/limiter.mjs": "// governs: none\nexport function windowFor(key) {\n  return key;\n}\n",
  "docs/rule.md": "The rule.\n",
};

function resolveIn(entries, tree = TREE) {
  return resolveAppliesTo(entries, Object.keys(tree), {
    matches: pathMatches,
    split: (path) => (path in tree && path.endsWith(".mjs") ? splitDeclarations(tree[path], path) : null),
  });
}

// verifies: B-07f77b10
test("resolveAppliesTo resolves a file, a directory, a glob, and a named declaration, storing the path alone", () => {
  const resolved = resolveIn(["src/limiter.mjs", "docs", "src/*.mjs", "src/limiter.mjs:windowFor", "src/limiter.mjs:function windowFor"]);
  assert.deepEqual(resolved, { paths: ["src/limiter.mjs", "docs", "src/*.mjs"], unresolved: [], malformed: [] });
});

// verifies: B-07f77b10
test("resolveAppliesTo names every entry that does not resolve, with its reason", () => {
  const resolved = resolveIn([
    "src/missing.mjs", "src/*.ts", "src/limiter.mjs:nothingHere", "src/gone.mjs:windowFor", "docs/rule.md:anything",
    "src/limiter.mjs/below", "src/limiter.mjs", "././src/limiter.mjs", "./src/",
  ]);
  assert.deepEqual(resolved.unresolved, [
    { entry: "src/missing.mjs", reason: "no_file" },
    { entry: "src/*.ts", reason: "no_file" },
    { entry: "src/limiter.mjs:nothingHere", reason: "no_declaration" },
    { entry: "src/gone.mjs:windowFor", reason: "no_file" },
    { entry: "docs/rule.md:anything", reason: "no_declaration" },
    { entry: "src/limiter.mjs/below", reason: "no_file" },
  ]);
  // Equivalent spellings of an existing path resolve to one stored path.
  assert.deepEqual(resolved.paths, ["src/limiter.mjs", "src"]);
});

// verifies: B-07f77b10
test("resolveAppliesTo stores the spelling it resolved, so every stored path reaches a file through pathMatches", () => {
  const spellings = [
    ["src/limiter.mjs", "src/limiter.mjs"], ["./src/limiter.mjs", "src/limiter.mjs"], ["././src/limiter.mjs", "src/limiter.mjs"],
    ["src//limiter.mjs", "src/limiter.mjs"], ["src/x/../limiter.mjs", "src/limiter.mjs"], ["/src/limiter.mjs", "src/limiter.mjs"],
    ["src//limiter.mjs:windowFor", "src/limiter.mjs"], ["src/x/../limiter.mjs:windowFor", "src/limiter.mjs"], ["./src/limiter.mjs:windowFor", "src/limiter.mjs"],
    ["src//", "src"], ["./src/.", "src"], ["src/x/..", "src"],
  ];
  for (const [entry, stored] of spellings) {
    const resolved = resolveIn([entry]);
    assert.deepEqual(resolved, { paths: [stored], unresolved: [], malformed: [] }, entry);
    assert.ok(Object.keys(TREE).some((file) => pathMatches(stored, file)), entry);
  }
  assert.deepEqual(resolveIn(spellings.map(([entry]) => entry)).paths, ["src/limiter.mjs", "src"]);
  // The repository root is no path a rule's code can have, with or without a name.
  for (const entry of [".", "./", "./.", "/", "src/..", ".:windowFor", "./:windowFor", "src/..:windowFor"]) {
    assert.equal(appliesToEntryForm(entry), null, entry);
    assert.deepEqual(resolveIn([entry]).malformed, [entry], entry);
  }
  // A spelling that climbs out of the repository names nothing in it.
  assert.deepEqual(resolveIn(["../src/limiter.mjs", "src/../../limiter.mjs"]).paths, []);
});

// verifies: B-07f77b10
test("resolveAppliesTo refuses a spelling the stored path could not match, keeping a glob's own syntax", () => {
  assert.deepEqual(resolveIn(["./src/*.mjs"]).paths, ["./src/*.mjs"]);
  assert.ok(Object.keys(TREE).some((file) => pathMatches("./src/*.mjs", file)));
  assert.deepEqual(resolveIn(["src//*.mjs", "src/x/../*.mjs"]).unresolved, [
    { entry: "src//*.mjs", reason: "no_file" },
    { entry: "src/x/../*.mjs", reason: "no_file" },
  ]);
});

// verifies: B-07f77b10
test("resolveAppliesTo refuses a glob that names only what sits beneath a file", () => {
  const underFile = [
    "src/limiter.mjs/*", "src/limiter.mjs/**", "src/limiter.mjs/**/*", "./src/limiter.mjs/*", "/src/limiter.mjs/*",
    "src/*.mjs/*", "src/*.mjs/**", "src/limiter.mj?/**", "**/limiter.mjs/*", "**/limiter.mjs/**", "src/limiter.mjs/*.mjs",
  ];
  assert.deepEqual(resolveIn(underFile), {
    paths: [],
    unresolved: underFile.map((entry) => ({ entry, reason: "no_file" })),
    malformed: [],
  });
  // A glob that reaches a real file still resolves, and stores as written.
  const reaching = ["src/*", "src/**", "./src/**", "src/**/*", "**/*.mjs", "**/limiter.mjs", "*/limiter.mjs", "docs/**", "src/limiter.mj?"];
  assert.deepEqual(resolveIn(reaching), { paths: reaching, unresolved: [], malformed: [] });
  const nested = { "src/api/limiter.mjs": "// governs: none\nexport const a = 1;\n" };
  assert.deepEqual(resolveIn(["src/*/**", "src/api/**", "src/**/limiter.mjs"], nested).unresolved, []);
  assert.deepEqual(resolveIn(["src/api/limiter.mjs/**", "src/*/limiter.mjs/**"], nested).unresolved, [
    { entry: "src/api/limiter.mjs/**", reason: "no_file" },
    { entry: "src/*/limiter.mjs/**", reason: "no_file" },
  ]);
});

// verifies: B-07f77b10
test("resolveAppliesTo sets aside every entry that matches no recognized form", () => {
  for (const entry of ["", "  ", "src/limiter.mjs:", ":windowFor", "src/limiter.mjs:a:b", "src/*.mjs:windowFor"]) {
    assert.equal(appliesToEntryForm(entry), null, JSON.stringify(entry));
    assert.deepEqual(resolveIn([entry]).malformed, [entry], JSON.stringify(entry));
  }
  assert.deepEqual(appliesToEntryForm("src/limiter.mjs:windowFor"), { path: "src/limiter.mjs", name: "windowFor" });
  assert.deepEqual(appliesToEntryForm("src/**"), { path: "src/**" });
});

function captureRepo(prefix) {
  const workspace = initRepo(prefix);
  // Opts out of capture-paths-fixture.mjs: these captures must see the tree exactly as written.
  writeFileSync(join(workspace, ".git", "gdd-exact-capture-paths"), "");
  write(workspace, "src/limiter.mjs", TREE["src/limiter.mjs"]);
  gdd(workspace, ["init"]);
  return workspace;
}

/** Every file under `.gdd`, path to bytes, so a refusal can be shown to write nothing. */
function gddTree(workspace) {
  const tree = {};
  for (const path of readdirSync(join(workspace, ".gdd"), { recursive: true })) {
    const absolute = join(workspace, ".gdd", String(path));
    if (statSync(absolute).isFile()) tree[String(path)] = readFileSync(absolute, "utf8");
  }
  return tree;
}

// verifies: B-07f77b10
test("behavior capture refuses applies_to_unresolved naming every missing file, empty glob, and absent declaration, and writes nothing", () => {
  const workspace = captureRepo("gdd-anchors-capture-unresolved-");
  const before = gddTree(workspace);
  for (const dryRun of [[], ["--dry-run"]]) {
    const refused = gdd(workspace, ["behavior", "capture", ...dryRun,
      "--statement", "The limiter windows requests per key.",
      "--applies-to", "src/limiter.mjs",
      "--applies-to", "src/missing.mjs",
      "--applies-to", "lib/*.ts",
      "--applies-to", "src/limiter.mjs/*",
      "--applies-to", "src/*.mjs/**",
      "--applies-to", "src/limiter.mjs:noSuchThing"]);
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.code, "applies_to_unresolved");
    assert.deepEqual(refused.details.unresolved, [
      { entry: "src/missing.mjs", reason: "no_file" },
      { entry: "lib/*.ts", reason: "no_file" },
      { entry: "src/limiter.mjs/*", reason: "no_file" },
      { entry: "src/*.mjs/**", reason: "no_file" },
      { entry: "src/limiter.mjs:noSuchThing", reason: "no_declaration" },
    ]);
    assert.deepEqual(gddTree(workspace), before);
  }
});

// verifies: B-951317f9
test("behavior capture records a digest for a file whose serialized text exceeds the string limit, and refuses one too large to read without writing", () => {
  const workspace = captureRepo("gdd-anchors-capture-wide-");
  mkdirSync(join(workspace, "data"));
  // Sparse NUL bytes: 100 MiB of text escapes to 600 MiB of JSON, past the 512 MiB string limit.
  writeFileSync(join(workspace, "data/nul.bin"), "");
  truncateSync(join(workspace, "data/nul.bin"), 100 * 1024 * 1024);
  const captured = gdd(workspace, ["behavior", "capture", "--dry-run",
    "--statement", "The limiter windows requests per key.",
    "--applies-to", "data/*"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  assert.match(captured.behavior.creation.declarations_digest, /^sha256\+lf:[0-9a-f]{64}$/);

  writeFileSync(join(workspace, "data/huge.bin"), "");
  truncateSync(join(workspace, "data/huge.bin"), 600 * 1024 * 1024);
  const before = gddTree(workspace);
  for (const dryRun of [[], ["--dry-run"]]) {
    const refused = gdd(workspace, ["behavior", "capture", ...dryRun,
      "--statement", "The limiter windows requests per key.",
      "--applies-to", "data/*"]);
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.code, "declaration_file_too_large");
    assert.equal(refused.details.path, "data/huge.bin");
    assert.deepEqual(gddTree(workspace), before);
  }
});

// verifies: B-07f77b10
test("behavior capture of an equivalent path spelling stores the path it resolved, records a digest, and is found by later overlap", () => {
  const workspace = captureRepo("gdd-anchors-capture-spelling-");
  const rows = [
    [["src//limiter.mjs"], ["src/limiter.mjs"], []],
    [["src/x/../limiter.mjs:windowFor"], ["src/limiter.mjs"], ["src/limiter.mjs:windowFor"]],
  ];
  for (const [entries, stored, declarations] of rows) {
    const flags = entries.flatMap((entry) => ["--applies-to", entry]);
    const captured = gdd(workspace, ["behavior", "capture", "--statement", `The limiter windows requests per key, ${entries[0]}.`, ...flags]);
    assert.equal(captured.ok, true, JSON.stringify(captured));
    const record = JSON.parse(readFileSync(join(workspace, ".gdd", "behaviors", `${captured.behavior_id}.json`), "utf8"));
    assert.deepEqual(record.applies_to, stored, entries[0]);
    assert.deepEqual(record.creation.declarations, declarations, entries[0]);
    assert.match(record.creation.declarations_digest, /^sha256\+lf:[0-9a-f]{64}$/, entries[0]);
    const listed = gdd(workspace, ["behaviors", "--applies-to", "src/limiter.mjs"]);
    assert.ok(listed.reaching.concat(listed.anchored).some((row) => row.id === captured.behavior_id), entries[0]);
  }
  const before = gddTree(workspace);
  const refused = gdd(workspace, ["behavior", "capture", "--statement", "The limiter windows requests per key.", "--applies-to", "."]);
  assert.equal(refused.code, "invalid_value", JSON.stringify(refused));
  assert.deepEqual(refused.details.applies_to, ["."]);
  assert.deepEqual(gddTree(workspace), before);
});

// verifies: B-07f77b10
test("behavior capture refuses applies_to_unresolved for a file git tracks but the working tree no longer holds", () => {
  const workspace = captureRepo("gdd-anchors-capture-deleted-tracked-");
  write(workspace, "src/gone.mjs", "export function gone() { return 1; }\n");
  commit(workspace, "base");
  rmSync(join(workspace, "src/gone.mjs"));
  const before = gddTree(workspace);
  const refused = gdd(workspace, ["behavior", "capture",
    "--statement", "The limiter windows requests per key.",
    "--applies-to", "src/gone.mjs",
    "--applies-to", "src/gone.mjs:gone",
    "--applies-to", "src/g*.mjs"]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "applies_to_unresolved");
  assert.deepEqual(refused.details.unresolved, [
    { entry: "src/gone.mjs", reason: "no_file" },
    { entry: "src/gone.mjs:gone", reason: "no_file" },
    { entry: "src/g*.mjs", reason: "no_file" },
  ]);
  assert.deepEqual(gddTree(workspace), before);
});

// verifies: B-07f77b10
test("behavior capture refuses invalid_value for an --applies-to entry of no recognized form, and writes nothing", () => {
  const workspace = captureRepo("gdd-anchors-capture-malformed-");
  const before = gddTree(workspace);
  for (const entry of ["src/limiter.mjs:", ":windowFor", "src/limiter.mjs:a:b"]) {
    const refused = gdd(workspace, ["behavior", "capture",
      "--statement", "The limiter windows requests per key.", "--applies-to", entry]);
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.code, "invalid_value");
    assert.deepEqual(refused.details.applies_to, [entry]);
  }
  assert.deepEqual(gddTree(workspace), before);
});

// verifies: B-07f77b10
test("behavior capture whose entries all resolve stores the path of a named declaration alone", () => {
  const workspace = captureRepo("gdd-anchors-capture-resolved-");
  const captured = gdd(workspace, ["behavior", "capture",
    "--statement", "The limiter windows requests per key.",
    "--applies-to", "src/limiter.mjs:windowFor", "--applies-to", "src"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  assert.deepEqual(captured.behavior.applies_to, ["src/limiter.mjs", "src"]);
  const onDisk = JSON.parse(readFileSync(join(workspace, ".gdd/behaviors", `${captured.behavior_id}.json`), "utf8"));
  assert.deepEqual(onDisk.applies_to, ["src/limiter.mjs", "src"]);
});

/* ------------------------------------------- capture records creation evidence */

const CAPTURE_AT = "2026-09-11T12:00:00Z";

// verifies: B-07f77b10
test("behavior capture whose entries resolve writes one creation block: head commit, dirty, sha256 digest, declarations checked", () => {
  const workspace = captureRepo("gdd-anchors-capture-creation-");
  const head = commit(workspace, "base");
  const args = ["behavior", "capture", "--statement", "The limiter windows requests per key.",
    "--applies-to", "src/limiter.mjs:windowFor", "--applies-to", "src"];
  // --dry-run returns the block it would write, and writes nothing.
  const before = gddTree(workspace);
  const dry = gdd(workspace, [...args, "--dry-run"]);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.deepEqual(gddTree(workspace), before);
  const captured = gdd(workspace, args);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const onDisk = JSON.parse(readFileSync(join(workspace, ".gdd/behaviors", `${captured.behavior_id}.json`), "utf8"));
  const { creation } = onDisk;
  assert.deepEqual(Object.keys(creation).sort(), ["at", "declarations", "declarations_digest", "dirty", "head_commit"]);
  assert.equal(creation.at, CAPTURE_AT);
  assert.equal(creation.head_commit, head);
  assert.equal(creation.dirty, false);
  assert.match(creation.declarations_digest, /^sha256\+lf:[0-9a-f]{64}$/);
  assert.deepEqual(creation.declarations, ["src/limiter.mjs:windowFor"]);
  // The digest is the one preservation evidence carries, over the files applies_to matched.
  assert.equal(creation.declarations_digest, declarationsDigest(captured.behavior_id, ["src/limiter.mjs"], treeReader(TREE), "normalized"));
  assert.deepEqual(captured.behavior.creation, creation);
  assert.deepEqual(dry.behavior.creation, creation);
  // A source change not yet committed is recorded as dirty.
  write(workspace, "src/limiter.mjs", `${TREE["src/limiter.mjs"]}// edited\n`);
  const second = gdd(workspace, ["behavior", "capture", "--statement", "The limiter keys windows by caller.", "--applies-to", "src/limiter.mjs"]);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.behavior.creation.dirty, true);
  assert.deepEqual(second.behavior.creation.declarations, []);
});

// verifies: B-07f77b10
test("behavior capture outside a git repository records a null digest and head commit", () => {
  const workspace = fixtureDir("gdd-anchors-capture-creation-nogit-");
  write(workspace, "src/limiter.mjs", TREE["src/limiter.mjs"]);
  gdd(workspace, ["init"]);
  const captured = gdd(workspace, ["behavior", "capture", "--statement", "The limiter windows requests per key.",
    "--applies-to", "src/limiter.mjs:windowFor"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const onDisk = JSON.parse(readFileSync(join(workspace, ".gdd/behaviors", `${captured.behavior_id}.json`), "utf8"));
  assert.deepEqual(onDisk.creation, {
    at: CAPTURE_AT, head_commit: null, dirty: null, declarations_digest: null, declarations: ["src/limiter.mjs:windowFor"],
  });
});

// verifies: B-07f77b10
test("a behavior recorded before creation evidence still reads and amends, and gains no creation block", () => {
  const workspace = captureRepo("gdd-anchors-capture-creation-legacy-");
  commit(workspace, "base");
  const captured = gdd(workspace, ["behavior", "capture", "--statement", "The limiter windows requests per key.", "--applies-to", "src/limiter.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const file = join(workspace, ".gdd/behaviors", `${captured.behavior_id}.json`);
  const { creation, ...legacy } = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(creation);
  writeFileSync(file, `${JSON.stringify(legacy, null, 2)}\n`);
  const listed = gdd(workspace, ["behaviors", "--applies-to", "src/limiter.mjs"]);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.equal(listed.count, 1);
  const amended = gdd(workspace, ["behavior", "amend", "--behavior", captured.behavior_id, "--statement", "The limiter windows every request per key."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  const after = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(after.statement, "The limiter windows every request per key.");
  assert.equal("creation" in after, false);
});

// verifies: B-27287810
test("declarationsDigest gives null, not a shared constant, when no matched file has text", () => {
  for (const form of ["legacy", "normalized"]) {
    assert.equal(declarationsDigest("B-11111111", [], treeReader({}), form), null);
    assert.equal(declarationsDigest("B-22222222", ["src/gone.mjs"], treeReader({}), form), null);
  }
  // The form is still checked when there is nothing to digest.
  assert.throws(() => declarationsDigest("B-11111111", [], treeReader({}), "crlf"), /digest_form_unknown|not one of/);
});

/** A tree of governed fixtures: a split JS declaration holding a string and a multi-line template, TS, and a whole-line markdown anchor. */
function lineEndingFixture(id) {
  return {
    "src/a.mjs": `// governs: ${id}\nexport function banner(name) {\n  const head = "hello";\n  return \`\${head}\n  \${name}\n\`;\n}\n\n// governs: none\nexport function other() {\n  return 1;\n}\n`,
    "src/b.ts": `// governs: ${id}\nexport function limit(n: number): number {\n  return n * 3;\n}\n`,
    "docs/rule.md": `<!-- governs: ${id} -->\nThe rule.\nSecond line.\n`,
  };
}

/** `tree` with every LF as CRLF and a BOM in front of each file. */
function crlfWithBom(tree) {
  return Object.fromEntries(Object.entries(tree).map(([path, text]) => [path, `\uFEFF${text.replace(/\n/g, "\r\n")}`]));
}

// verifies: B-951317f9
test("declarationsDigest's normalized form ignores CRLF and a leading BOM but not a change to the governed declaration", () => {
  const id = "B-11111111";
  const tree = lineEndingFixture(id);
  const files = Object.keys(tree);
  const lfDigest = declarationsDigest(id, files, treeReader(tree), "normalized");
  assert.match(lfDigest, /^sha256\+lf:[0-9a-f]{64}$/);
  assert.equal(digestFormOf(lfDigest), "normalized");

  // Outside the template, CRLF and a BOM leave it unchanged -- here the template's own
  // line breaks stay LF, so only code, comments and the whole-file unit converted.
  const converted = crlfWithBom(tree);
  const keepTemplate = { ...converted, "src/a.mjs": converted["src/a.mjs"].replace("${head}\r\n  ${name}\r\n`", "${head}\n  ${name}\n`") };
  assert.equal(declarationsDigest(id, files, treeReader(keepTemplate), "normalized"), lfDigest);
  // The legacy form still sees the conversion, byte for byte.
  assert.notEqual(declarationsDigest(id, files, treeReader(keepTemplate)), declarationsDigest(id, files, treeReader(tree)));

  // One character inside the governed declaration changes it, whatever the line endings.
  const edited = { ...keepTemplate, "src/a.mjs": keepTemplate["src/a.mjs"].replace('"hello"', '"hellp"') };
  assert.notEqual(declarationsDigest(id, files, treeReader(edited), "normalized"), lfDigest);
  const editedTs = { ...keepTemplate, "src/b.ts": keepTemplate["src/b.ts"].replace("n * 3", "n * 4") };
  assert.notEqual(declarationsDigest(id, files, treeReader(editedTs), "normalized"), lfDigest);
  const editedDoc = { ...keepTemplate, "docs/rule.md": keepTemplate["docs/rule.md"].replace("Second", "Secone") };
  assert.notEqual(declarationsDigest(id, files, treeReader(editedDoc), "normalized"), lfDigest);

  // A file-grain behavior (nothing anchored) normalizes every CRLF of every whole file.
  const plain = { "config/limits.json": "{\n  \"limit\": 3\n}\n", "src/c.mjs": "export const X = `a\nb`;\n" };
  const grain = declarationsDigest(id, Object.keys(plain), treeReader(plain), "normalized");
  assert.equal(declarationsDigest(id, Object.keys(plain), treeReader(crlfWithBom(plain)), "normalized"), grain);
});

// verifies: B-951317f9
test("declarationsDigest's normalized form keeps a CRLF inside a string or template literal of a governed declaration", () => {
  const id = "B-11111111";
  const tree = crlfWithBom(lineEndingFixture(id));
  const files = Object.keys(tree);
  const crlfDigest = declarationsDigest(id, files, treeReader(tree), "normalized");
  // The template's text spans `${head}\r\n  ${name}\r\n`: making either CRLF an LF is a change.
  const template = { ...tree, "src/a.mjs": tree["src/a.mjs"].replace("${head}\r\n  ${name}", "${head}\n  ${name}") };
  assert.notEqual(declarationsDigest(id, files, treeReader(template), "normalized"), crlfDigest);
  const closing = { ...tree, "src/a.mjs": tree["src/a.mjs"].replace("${name}\r\n`", "${name}\n`") };
  assert.notEqual(declarationsDigest(id, files, treeReader(closing), "normalized"), crlfDigest);
  // A string continued across a line keeps its CRLF too.
  const continued = `// governs: ${id}\r\nexport const S = "one \\\r\ntwo";\r\n`;
  const continuedDigest = declarationsDigest(id, ["src/s.mjs"], treeReader({ "src/s.mjs": continued }), "normalized");
  assert.equal(declarationsDigest(id, ["src/s.mjs"], treeReader({ "src/s.mjs": continued.replace(";\r\n", ";\n") }), "normalized"), continuedDigest);
  assert.notEqual(declarationsDigest(id, ["src/s.mjs"], treeReader({ "src/s.mjs": continued.replace("\\\r\n", "\\\n") }), "normalized"), continuedDigest);
});

// verifies: B-951317f9
test("declarationsDigest's legacy form is unchanged, and an unrecognized form refuses", () => {
  const id = "B-11111111";
  const tree = lineEndingFixture(id);
  const files = Object.keys(tree);
  // Pinned before the normalized form existed: the legacy computation is byte-for-byte the same.
  const pinned = "sha256:707909d569f7e703013150df9804db142fff358de53fb0891ebd2d8537d400a0";
  assert.equal(declarationsDigest(id, files, treeReader(tree)), pinned);
  assert.equal(declarationsDigest(id, files, treeReader(tree), "legacy"), pinned);
  assert.equal(digestFormOf(pinned), "legacy");

  for (const form of ["sha256", "normalised", "", null, 1]) {
    assert.throws(() => declarationsDigest(id, files, treeReader(tree), form),
      (error) => error.code === "digest_form_unknown", `form ${JSON.stringify(form)}`);
  }
  for (const digest of ["md5:abc", "sha256+crlf:abc", "SHA256:abc", "", null, undefined, 7]) {
    assert.equal(digestFormOf(digest), null, `digest ${JSON.stringify(digest)}`);
  }
});

// verifies: B-b36ebd5b
test("the governs none sentinel contributes no behavior IDs", () => {
  const source = "// governs: none\nfunction helper() {}\n// governs: B-12345678\nfunction rule() {}\n";
  assert.deepEqual([...textAnchorIds(source, "src/example.mjs")], ["B-12345678"]);
});
