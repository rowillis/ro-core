// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { conflictMarkerLine, controllerFileDigests } from "../lib/merge-guard.mjs";
import { testShell } from "../lib/run.mjs";

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const repoController = join(processRoot, "gdd.mjs");

/** An adopter holding a copy of this controller, identified as `identity` and stamped `stamp`. */
function adopter(prefix, { identity, stamp }) {
  const root = fixtureDir(prefix);
  cpSync(processRoot, join(root, ".gdd-controller"), {
    recursive: true,
    filter: (source) => !source.startsWith(join(processRoot, "validators")),
  });
  writeFileSync(join(root, ".gdd-controller/manifests/bundle.json"), `${JSON.stringify({ name: "gdd", version: identity })}\n`);
  writeFileSync(join(root, "gdd"), readFileSync(join(processRoot, "shortcut/gdd.sh")));
  chmodSync(join(root, "gdd"), 0o755);
  mkdirSync(join(root, ".gdd"), { recursive: true });
  if (stamp) {
    writeFileSync(join(root, ".gdd/context.json"), `${JSON.stringify({ schema_version: "1.0", active_goal: null, installed_version: stamp }, null, 2)}\n`);
  }
  return root;
}

function shortcut(root, ...args) {
  let result;
  if (process.platform === "win32") {
    const env = { ...process.env };
    delete env.MSYS2_ARG_CONV_EXCL;
    result = spawnSync(testShell("true").file, [join(root, "gdd"), ...args], { cwd: root, encoding: "utf8", env });
  } else {
    result = spawnSync(join(root, "gdd"), args, { cwd: root, encoding: "utf8" });
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json: parse(result.stdout) };
}

function direct(controller, workspace, ...args) {
  const result = spawnSync(process.execPath, [controller, ...args, "--workspace", workspace], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json: parse(result.stdout) };
}

function parse(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

function assertDamaged(run, { installed, controller }) {
  assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
  assert.equal(run.json?.code, "controller_merge_damaged", `${run.stdout}\n${run.stderr}`);
  assert.equal(run.json.details.installed_version, installed);
  assert.equal(run.json.details.controller_version, controller);
  if (installed) assert.match(run.json.message, new RegExp(installed.replace(/\./g, "\\.")));
  if (controller) assert.match(run.json.message, new RegExp(controller.replace(/\./g, "\\.")));
  assert.match(run.json.message, /Reinstall the GDD bundle/);
}

// verifies: B-0d0d972a
test("a controller naming another version than this checkout's install stamp refuses controller_merge_damaged on every command, naming both versions and files", () => {
  const root = adopter("gdd-merge-guard-skew-", { identity: "21.0.0", stamp: "24.0.0" });
  for (const args of [["repo"], ["status"], ["goals"], ["version"]]) {
    for (const run of [shortcut(root, ...args), direct(join(root, ".gdd-controller/gdd.mjs"), root, ...args)]) {
      assertDamaged(run, { installed: "24.0.0", controller: "21.0.0" });
      assert.deepEqual(run.json.details.files, [".gdd-controller/manifests/bundle.json", ".gdd/context.json"]);
    }
  }
});

// verifies: B-0d0d972a
test("a matching stamp, no stamp, or a controller run against another workspace is not refused", () => {
  const same = adopter("gdd-merge-guard-same-", { identity: "24.0.0", stamp: "24.0.0" });
  assert.equal(shortcut(same, "repo").json?.ok, true);
  const unstamped = adopter("gdd-merge-guard-unstamped-", { identity: "24.0.0", stamp: null });
  assert.equal(shortcut(unstamped, "repo").json?.ok, true);
  const skewed = adopter("gdd-merge-guard-other-", { identity: "21.0.0", stamp: "24.0.0" });
  assert.equal(direct(repoController, skewed, "repo").json?.ok, true);
});

// verifies: B-0d0d972a
test("install is not refused on a skewed controller, since reinstalling is the fix", () => {
  const root = adopter("gdd-merge-guard-install-", { identity: "21.0.0", stamp: "24.0.0" });
  const run = direct(join(root, ".gdd-controller/gdd.mjs"), root, "install", "--target", root, "--dry-run");
  assert.notEqual(run.json?.code, "controller_merge_damaged", run.stdout);
});

// verifies: B-0d0d972a
test("help answers on a damaged controller, so an adopter can read their way out", () => {
  const root = adopter("gdd-merge-guard-help-", { identity: "21.0.0", stamp: "24.0.0" });
  assert.equal(shortcut(root, "repo").json?.code, "controller_merge_damaged");
  // `--help` and `-h` are read wherever they stand, as the loaded dispatch
  // reads them, so a command's own `--help` answers here too.
  for (const args of [[], ["help"], ["--help"], ["-h"], ["status", "--help"], ["goal", "close", "-h"], ["--goal", "x", "--help"]]) {
    const run = shortcut(root, ...args);
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.notEqual(run.json?.code, "controller_merge_damaged", run.stdout);
    assert.match(run.stdout, /Usage: gdd|^gdd /m);
  }
  const listed = shortcut(root, "help", "--json");
  assert.equal(listed.json?.ok, true, listed.stdout);
  assert.ok(Array.isArray(listed.json.commands) && listed.json.commands.includes("install"), listed.stdout);
});

// verifies: B-0d0d972a
test("a controller module a line merge left with a duplicate declaration refuses controller_merge_damaged naming the file and both versions", () => {
  const root = adopter("gdd-merge-guard-duplicate-", { identity: "24.0.0", stamp: "21.0.0" });
  const refstore = join(root, ".gdd-controller/lib/refstore.mjs");
  const source = readFileSync(refstore, "utf8");
  const declaration = /^export function (\w+)\(/m.exec(source);
  assert.ok(declaration, "refstore.mjs declares an exported function");
  writeFileSync(refstore, `${source}\nfunction ${declaration[1]}() {}\n`);
  for (const args of [["repo"], ["status"], ["install", "--target", root, "--dry-run"]]) {
    const run = shortcut(root, ...args);
    assertDamaged(run, { installed: "21.0.0", controller: "24.0.0" });
    assert.ok(run.json.details.files.includes(".gdd-controller/lib/refstore.mjs"), run.stdout);
    assert.equal(run.json.details.unparseable[0].path, ".gdd-controller/lib/refstore.mjs");
    assert.match(run.json.message, /lib\/refstore\.mjs/);
    assert.match(run.json.details.load_error, /already been declared/);
  }
});

// verifies: B-0d0d972a
test("help answers on a controller a line merge left unable to load, naming the damage and the commands", () => {
  const root = adopter("gdd-merge-guard-help-unloadable-", { identity: "24.0.0", stamp: "21.0.0" });
  const refstore = join(root, ".gdd-controller/lib/refstore.mjs");
  const source = readFileSync(refstore, "utf8");
  writeFileSync(refstore, `${source}\nfunction ${/^export function (\w+)\(/m.exec(source)[1]}() {}\n`);
  assert.equal(shortcut(root, "repo").json?.code, "controller_merge_damaged");
  // `--help` and `-h` are read wherever they stand, as the loaded dispatch
  // reads them, so a command's own `--help` answers here too.
  for (const args of [[], ["help"], ["--help"], ["-h"], ["status", "--help"], ["goal", "close", "-h"], ["--goal", "x", "--help"]]) {
    const run = shortcut(root, ...args);
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /Usage: gdd/);
    assert.match(run.stdout, /damaged by a merge across versions/);
    assert.match(run.stdout, /lib\/refstore\.mjs/);
    assert.match(run.stdout, /^ {2}install$/m);
  }
  // Text that merely contains the flag is a value, not a request for help.
  assert.equal(shortcut(root, "repo", "--actor", "see --help please").json?.code, "controller_merge_damaged");
  const listed = shortcut(root, "help", "--json");
  assert.equal(listed.status, 0, `${listed.stdout}\n${listed.stderr}`);
  assert.equal(listed.json?.ok, true, listed.stdout);
  assert.ok(listed.json.commands.includes("install"), listed.stdout);
  assert.equal(listed.json.controller_merge_damaged.code, "controller_merge_damaged");
  assert.equal(listed.json.controller_merge_damaged.details.installed_version, "21.0.0");
  assert.equal(listed.json.controller_merge_damaged.details.controller_version, "24.0.0");
  assert.ok(listed.json.controller_merge_damaged.details.files.includes(".gdd-controller/lib/refstore.mjs"), listed.stdout);
});

// verifies: B-0d0d972a
test("conflict markers left in a controller file refuse controller_merge_damaged naming the file and line, even at one version", () => {
  const root = adopter("gdd-merge-guard-markers-", { identity: "24.0.0", stamp: "24.0.0" });
  const unit = join(root, ".gdd-controller/lib/refstore.mjs");
  const lines = readFileSync(unit, "utf8").split("\n");
  lines.splice(2, 0, "<<<<<<< HEAD", "const side = 1;", "=======", "const side = 2;", ">>>>>>> other");
  writeFileSync(unit, lines.join("\n"));
  const run = shortcut(root, "repo");
  assertDamaged(run, { installed: "24.0.0", controller: "24.0.0" });
  assert.deepEqual(run.json.details.conflict_markers, [{ path: ".gdd-controller/lib/refstore.mjs", line: 3 }]);
  assert.match(run.json.message, /lib\/refstore\.mjs:3/);
});

// verifies: B-0d0d972a
test("an identity holding conflict markers is version skew, named with its marker line", () => {
  const root = adopter("gdd-merge-guard-identity-", { identity: "24.0.0", stamp: "24.0.0" });
  writeFileSync(join(root, ".gdd-controller/manifests/bundle.json"),
    "{\n<<<<<<< HEAD\n  \"version\": \"24.0.0\"\n=======\n  \"version\": \"21.0.0\"\n>>>>>>> main\n}\n");
  const run = shortcut(root, "repo");
  assertDamaged(run, { installed: "24.0.0", controller: null });
  assert.match(run.json.message, /conflict marker at line 2/);
  assert.ok(run.json.details.conflict_markers.some(({ path, line }) => path === ".gdd-controller/manifests/bundle.json" && line === 2));
});

// verifies: B-0d0d972a
test("an identity holding conflict markers refuses on a checkout with no install stamp, naming the identity and every marked file", () => {
  const root = adopter("gdd-merge-guard-identity-unstamped-", { identity: "24.0.0", stamp: null });
  writeFileSync(join(root, ".gdd-controller/manifests/bundle.json"),
    "{\n<<<<<<< HEAD\n  \"version\": \"24.0.0\"\n=======\n  \"version\": \"21.0.0\"\n>>>>>>> main\n}\n");
  const policy = join(root, ".gdd-controller/controller/command-contract.md");
  writeFileSync(policy, `${readFileSync(policy, "utf8")}\n<<<<<<< HEAD\nA rule.\n=======\nAnother rule.\n>>>>>>> main\n`);
  for (const args of [["repo"], ["goals"]]) {
    for (const run of [shortcut(root, ...args), direct(join(root, ".gdd-controller/gdd.mjs"), root, ...args)]) {
      assertDamaged(run, { installed: null, controller: null });
      assert.match(run.json.message, /conflict marker at line 2/);
      assert.match(run.json.message, /no recorded version/);
      assert.deepEqual(run.json.details.files, [".gdd-controller/manifests/bundle.json", ".gdd-controller/controller/command-contract.md"]);
    }
  }
});

// verifies: B-0d0d972a
test("conflict markers in a controller file that still loads refuse when the identity records no files, stamped or not", () => {
  for (const stamp of ["24.0.0", null]) {
    const root = adopter("gdd-merge-guard-loadable-markers-", { identity: "24.0.0", stamp });
    const policy = join(root, ".gdd-controller/controller/command-contract.md");
    const lines = readFileSync(policy, "utf8").split("\n");
    writeFileSync(policy, [...lines, "<<<<<<< HEAD", "A rule.", "=======", "Another rule.", ">>>>>>> main", ""].join("\n"));
    for (const args of [["repo"], ["goals"]]) {
      for (const run of [shortcut(root, ...args), direct(join(root, ".gdd-controller/gdd.mjs"), root, ...args)]) {
        assertDamaged(run, { installed: stamp, controller: "24.0.0" });
        assert.deepEqual(run.json.details.conflict_markers, [{ path: ".gdd-controller/controller/command-contract.md", line: lines.length + 1 }]);
        assert.deepEqual(run.json.details.files, [".gdd-controller/controller/command-contract.md"]);
        assert.match(run.json.message, /controller\/command-contract\.md:\d+/);
      }
    }
    assert.equal(shortcut(root, "help").status, 0);
  }
});

// verifies: B-0d0d972a
test("a merge guard a line merge left unable to load refuses controller_merge_damaged naming itself and both versions, and help still answers", () => {
  const root = adopter("gdd-merge-guard-guard-damaged-", { identity: "24.0.0", stamp: "21.0.0" });
  const guard = join(root, ".gdd-controller/lib/merge-guard.mjs");
  writeFileSync(guard, `${readFileSync(guard, "utf8")}\nfunction versionSkew() {}\n`);
  for (const args of [["repo"], ["status"], ["install", "--target", root]]) {
    const run = shortcut(root, ...args);
    assertDamaged(run, { installed: "21.0.0", controller: "24.0.0" });
    assert.deepEqual(run.json.details.files, [".gdd-controller/lib/merge-guard.mjs"]);
    assert.match(run.json.message, /lib\/merge-guard\.mjs/);
    assert.match(run.json.details.load_error, /already been declared/);
    if (args[0] === "install") assert.match(run.json.details.install_unavailable, /no --from bundle/);
  }
  // `--help` and `-h` are read wherever they stand, as the loaded dispatch
  // reads them, so a command's own `--help` answers here too.
  for (const args of [[], ["help"], ["--help"], ["-h"], ["status", "--help"], ["goal", "close", "-h"], ["--goal", "x", "--help"]]) {
    const run = shortcut(root, ...args);
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /Usage: gdd/);
    assert.match(run.stdout, /lib\/merge-guard\.mjs/);
    assert.match(run.stdout, /^ {2}install$/m);
  }
  const listed = shortcut(root, "help", "--json");
  assert.equal(listed.status, 0, `${listed.stdout}\n${listed.stderr}`);
  assert.ok(listed.json.commands.includes("install"), listed.stdout);
  assert.equal(listed.json.controller_merge_damaged.code, "controller_merge_damaged");
  assert.equal(listed.json.controller_merge_damaged.details.controller_version, "24.0.0");
});

// verifies: B-0d0d972a
test("the process source's own load errors print as they are, not as merge damage", () => {
  const root = adopter("gdd-merge-guard-source-", { identity: "24.0.0", stamp: null });
  writeFileSync(join(root, ".gdd-source.json"), `${JSON.stringify({ process_source: "gdd" })}\n`);
  const refstore = join(root, ".gdd-controller/lib/refstore.mjs");
  writeFileSync(refstore, `${readFileSync(refstore, "utf8")}\nconst = ;\n`);
  const run = shortcut(root, "repo");
  assert.notEqual(run.json?.code, "controller_merge_damaged");
  assert.match(run.stderr, /SyntaxError/);
});

// verifies: B-0d0d972a
test("a conflict marker is recognized only at the start of a line", () => {
  assert.equal(conflictMarkerLine("a\n<<<<<<< HEAD\nb"), 2);
  assert.equal(conflictMarkerLine("a\r\n=======\r\nb"), 2);
  assert.equal(conflictMarkerLine(">>>>>>> theirs"), 1);
  assert.equal(conflictMarkerLine("x = '<<<<<<< HEAD'\n========\n<<<<<<<\n ======="), null);
});

/** Give `root`'s identity the per-file digests `gdd package` writes, taken from its controller as it is now. */
function recordControllerFiles(root, version) {
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else files[`.gdd-controller/${relative(join(root, ".gdd-controller"), path).split(sep).join("/")}`] = readFileSync(path);
    }
  };
  walk(join(root, ".gdd-controller"));
  writeFileSync(join(root, ".gdd-controller/manifests/bundle.json"),
    `${JSON.stringify({ name: "gdd", version, controller_files: controllerFileDigests(files) })}\n`);
}

// verifies: B-0d0d972a
test("a merge that kept this side's identity but took files only the other version changed, added or deleted refuses controller_merge_damaged naming each file", () => {
  const root = adopter("gdd-merge-guard-mixed-", { identity: "24.0.0", stamp: "24.0.0" });
  recordControllerFiles(root, "24.0.0");
  assert.equal(shortcut(root, "repo").json?.ok, true, "a whole controller matching its identity is not refused");
  // The other side changed a policy and a module this side left alone, added a
  // file, and deleted one: git takes each from that side and runs no driver.
  const policy = join(root, ".gdd-controller/controller/command-contract.md");
  writeFileSync(policy, `${readFileSync(policy, "utf8")}\nA rule from GDD 25.0.0.\n`);
  const module = join(root, ".gdd-controller/lib/refstore.mjs");
  writeFileSync(module, `${readFileSync(module, "utf8")}\nexport const FROM_25 = true;\n`);
  writeFileSync(join(root, ".gdd-controller/lib/added-in-25.mjs"), "export const ADDED = true;\n");
  rmSync(join(root, ".gdd-controller/controller/dashboard-policy.md"));
  const named = [".gdd-controller/controller/command-contract.md", ".gdd-controller/lib/refstore.mjs", ".gdd-controller/controller/dashboard-policy.md", ".gdd-controller/lib/added-in-25.mjs"];
  for (const args of [["repo"], ["status"], ["version"]]) {
    for (const run of [shortcut(root, ...args), direct(join(root, ".gdd-controller/gdd.mjs"), root, ...args)]) {
      assertDamaged(run, { installed: "24.0.0", controller: "24.0.0" });
      assert.deepEqual(run.json.details.mixed_files, {
        changed: [".gdd-controller/controller/command-contract.md", ".gdd-controller/lib/refstore.mjs"],
        missing: [".gdd-controller/controller/dashboard-policy.md"],
        added: [".gdd-controller/lib/added-in-25.mjs"],
      });
      for (const path of named) {
        assert.ok(run.json.details.files.includes(path), `${path} in ${run.stdout}`);
        assert.ok(run.json.message.includes(path), `${path} in ${run.json.message}`);
      }
    }
  }
});

// verifies: B-0d0d972a
test("a whole controller on another version than this checkout's stamp, from a pull or a branch switch, is not refused", () => {
  // Pulled an upgrade to 25.0.0 into a checkout stamped 24.0.0, and switched
  // back from 25.0.0 to a branch still on 24.0.0: each controller is whole.
  for (const [identity, stamp] of [["25.0.0", "24.0.0"], ["24.0.0", "25.0.0"]]) {
    const root = adopter("gdd-merge-guard-pulled-", { identity, stamp });
    recordControllerFiles(root, identity);
    for (const args of [["repo"], ["goals"]]) {
      for (const run of [shortcut(root, ...args), direct(join(root, ".gdd-controller/gdd.mjs"), root, ...args)]) {
        assert.equal(run.json?.ok, true, `${identity} stamped ${stamp}: ${run.stdout}\n${run.stderr}`);
      }
    }
    const refstore = join(root, ".gdd-controller/lib/refstore.mjs");
    writeFileSync(refstore, `${readFileSync(refstore, "utf8")}\n// from the other version\n`);
    const run = shortcut(root, "repo");
    assertDamaged(run, { installed: stamp, controller: identity });
    assert.deepEqual(run.json.details.mixed_files, { changed: [".gdd-controller/lib/refstore.mjs"], missing: [], added: [] });
  }
});

// verifies: B-0d0d972a
test("the per-file check reads CRLF as LF, ignores OS litter and the test suite, and is skipped for an identity that records no files", () => {
  const root = adopter("gdd-merge-guard-crlf-", { identity: "24.0.0", stamp: null });
  recordControllerFiles(root, "24.0.0");
  const policy = join(root, ".gdd-controller/controller/command-contract.md");
  writeFileSync(policy, readFileSync(policy, "utf8").replace(/\r?\n/g, "\r\n"));
  writeFileSync(join(root, ".gdd-controller/lib/.DS_Store"), "litter");
  mkdirSync(join(root, ".gdd-controller/validators"), { recursive: true });
  writeFileSync(join(root, ".gdd-controller/validators/local.test.mjs"), "// a test the bundle did not ship\n");
  assert.equal(shortcut(root, "repo").json?.ok, true, "CRLF, litter and an unlisted test are not refused");
  const refstore = join(root, ".gdd-controller/lib/refstore.mjs");
  writeFileSync(refstore, `${readFileSync(refstore, "utf8")}\n// changed\n`);
  const run = shortcut(root, "repo");
  assert.equal(run.json?.code, "controller_merge_damaged", "an unstamped checkout still refuses a mixed controller");
  assert.deepEqual(run.json.details.mixed_files, { changed: [".gdd-controller/lib/refstore.mjs"], missing: [], added: [] });
  const legacy = adopter("gdd-merge-guard-legacy-", { identity: "24.0.0", stamp: "24.0.0" });
  const legacyRefstore = join(legacy, ".gdd-controller/lib/refstore.mjs");
  writeFileSync(legacyRefstore, `${readFileSync(legacyRefstore, "utf8")}\n// changed\n`);
  assert.equal(shortcut(legacy, "repo").json?.ok, true, "an identity without controller_files compares no files");
});

// verifies: B-0d0d972a
test("load-guard install --from refuses bundles missing gdd.mjs or escaping the temp extract dir", async () => {
  const { writeZip } = await import("../lib/zip.mjs");
  const root = adopter("gdd-load-guard-zip-", { identity: "24.0.0", stamp: "24.0.0" });
  const core = join(root, ".gdd-controller/lib/core.mjs");
  writeFileSync(core, `${readFileSync(core, "utf8")}\nexport const oops =\n`);
  const missingEntryZip = join(root, "missing-gdd.zip");
  writeZip(missingEntryZip, { ".gdd-controller/README.txt": "no gdd.mjs" });
  const missingRes = shortcut(root, "install", "--target", root, "--from", missingEntryZip);
  assert.equal(missingRes.json?.code, "controller_merge_damaged");
  assert.match(missingRes.json?.details?.install_unavailable ?? "", /holds no \.gdd-controller\/gdd\.mjs/);

  const escapingZip = join(root, "escape.zip");
  writeZip(escapingZip, {
    ".gdd-controller/gdd.mjs": "console.log('ok');",
    ".gdd-controller/../../escape.txt": "bad",
  });
  const escapingRes = shortcut(root, "install", "--target", root, "--from", escapingZip);
  assert.equal(escapingRes.json?.code, "controller_merge_damaged");
  assert.match(escapingRes.json?.details?.install_unavailable ?? "", /outside its controller/);
});
