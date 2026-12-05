// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join, posix as posixPath, win32 } from "node:path";
import test from "node:test";

import { assembleBundle, bundleLineEndingViolations, installFiles, normalizeBundleBytes, repoKind, resolveInstallPath } from "../lib/bundle.mjs";
import { contentDigest } from "../lib/contract.mjs";
import { ControllerError, withinRoot } from "../lib/core.mjs";
import { readZip, writeZip } from "../lib/zip.mjs";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const validator = fileURLToPath(new URL("./validate.mjs", import.meta.url));

function gdd(workspace, args, { now = null } = {}) {
  const argv = ["--workspace", workspace, "--actor", "tester", ...args];
  if (now) argv.push("--now", now);
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-package-");
  gdd(root, ["init"]);
  return root;
}

function markProcessSource(root) {
  writeFileSync(join(root, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  return root;
}

// verifies: B-948bce68
test("zip round-trips text, nested paths, and binary bytes", () => {
  const dir = fixtureDir("gdd-zip-");
  const zipPath = join(dir, "t.zip");
  const files = {
    "a.txt": "hello",
    "dir/nested.txt": "world",
    "bin.dat": Buffer.from([0, 1, 255, 0]),
  };
  writeZip(zipPath, files);
  const out = readZip(zipPath);
  assert.equal(out["a.txt"].toString("utf8"), "hello");
  assert.equal(out["dir/nested.txt"].toString("utf8"), "world");
  assert.deepEqual([...out["bin.dat"]], [0, 1, 255, 0]);
});

// verifies: B-75295548
test("a second zip of the same files is byte-identical", () => {
  const dir = fixtureDir("gdd-zip-stable-");
  const files = { "readme.md": "# GDD\n", "lib/a.mjs": "export const x = 1;\n" };
  writeZip(join(dir, "a.zip"), files);
  writeZip(join(dir, "b.zip"), files);
  assert.deepEqual(readFileSync(join(dir, "a.zip")), readFileSync(join(dir, "b.zip")));
});

// verifies: B-948bce68
test("python zipfile can read an archive this writer produced", (t) => {
  const dir = fixtureDir("gdd-zip-py-");
  const zipPath = join(dir, "interop.zip");
  writeZip(zipPath, { "ok.txt": "yes" });
  const listed = spawnSync("python3", ["-c", "import zipfile,sys; print('\\n'.join(zipfile.ZipFile(sys.argv[1]).namelist()))", zipPath], { encoding: "utf8" });
  if (listed.error?.code === "ENOENT" || (process.platform === "win32" && listed.status !== 0 && /Microsoft Store|was not found/i.test(`${listed.stdout}${listed.stderr}`))) {
    if (process.platform === "win32") {
      const ps = spawnSync("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z = [System.IO.Compression.ZipFile]::OpenRead('${zipPath.replace(/'/g, "''")}'); try { ($z.Entries | ForEach-Object { $_.FullName }) -join "\`n" } finally { $z.Dispose() }`], { encoding: "utf8" });
      assert.equal(ps.status, 0, ps.stderr);
      assert.equal(ps.stdout.trim(), "ok.txt");
      return;
    }
    t.skip("python3 not installed");
    return;
  }
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(listed.stdout.trim(), "ok.txt");
});

// verifies: B-2e7ab8a8
test("repo reports process_source when the marker names one", () => {
  const root = markProcessSource(workspace());
  const result = gdd(root, ["repo"]);
  assert.equal(result.kind, "process_source");
  assert.equal(result.process_source, ".gdd-controller");
  assert.equal(repoKind(root).kind, "process_source");
});

// verifies: B-38dc0d7d
test("package refuses in an adopter workspace", () => {
  const root = workspace();
  const result = gdd(root, ["package"]);
  assert.equal(result.ok, false);
  assert.equal(result.code, "not_process_source");
  assert.equal(result.status, 1);
});

// verifies: B-38dc0d7d, B-285de5c0
test("assembleBundle ships no file the repository ignores, under the process tree or the app", (t) => {
  const repo = fixtureDir("gdd-ignored-");
  if (spawnSync("git", ["init", "-q", repo]).status !== 0) {
    t.skip("git is not available");
    return;
  }
  mkdirSync(join(repo, ".gdd-controller"), { recursive: true });
  mkdirSync(join(repo, ".gdd-app/.local"), { recursive: true });
  mkdirSync(join(repo, ".gdd-app/bin"), { recursive: true });
  writeFileSync(join(repo, ".gitignore"), ".gdd-app/.local/\n.gdd-controller/scratch.log\n");
  writeFileSync(join(repo, ".gdd-controller/gdd.mjs"), "//\n");
  writeFileSync(join(repo, ".gdd-controller/scratch.log"), "checkout-local\n");
  writeFileSync(join(repo, ".gdd-app/bin/gdd-app.mjs"), "//\n");
  writeFileSync(join(repo, ".gdd-app/.local/activity.jsonl"), "{}\n");
  const files = assembleBundle(join(repo, ".gdd-controller"));
  const shipped = Object.keys(files).sort();
  const inventory = ".gdd-controller/manifests/bundle-files.json";
  assert.deepEqual(shipped, [".gdd-app/bin/gdd-app.mjs", ".gdd-controller/gdd.mjs", inventory]);
  assert.equal(shipped.includes(".gdd-controller/scratch.log"), false);
  assert.equal(shipped.includes(".gdd-app/.local/activity.jsonl"), false);
  assert.deepEqual(JSON.parse(files[inventory].toString("utf8")), shipped);
});

// verifies: B-38dc0d7d
test("assembleBundle refuses a process tree that contains the source marker", () => {
  const fake = fixtureDir("gdd-marker-");
  writeFileSync(join(fake, "gdd.mjs"), "//\n");
  writeFileSync(join(fake, ".gdd-source.json"), JSON.stringify({ process_source: "x" }));
  assert.throws(() => assembleBundle(fake), (error) => error instanceof ControllerError && error.code === "marker_in_bundle");
});

// verifies: B-38dc0d7d, B-c824e9b4, B-6f8ed47f
test("package writes a zip with no process-source marker and a working install", () => {
  const root = markProcessSource(workspace());
  const zipPath = join(root, "GDD.zip");
  const packed = gdd(root, ["package", "--output", zipPath, "--version", "1.0.0"]);
  assert.equal(packed.ok, true, packed.message);
  assert.equal(packed.applied, true);
  assert.ok(existsSync(zipPath));
  assert.ok(packed.file_count > 50, `expected a full process tree, got ${packed.file_count}`);
  assert.ok(packed.files.every((path) => path !== ".gdd-source.json" && !path.endsWith("/.gdd-source.json")));
  assert.ok(packed.files.includes(".gdd-controller/gdd.mjs"));
  assert.ok(packed.files.includes(".gdd-controller/docs/using-gdd.html"));
  assert.ok(packed.files.includes(".gdd-controller/scripts/certify.sh"), "the bundled certifier script ships");
  assert.ok(packed.files.includes("CLAUDE.md"));
  if (existsSync(join(processRoot, "../.github/workflows/gdd.yml"))) {
    assert.ok(packed.files.includes(".github/workflows/gdd.yml"));
  }
  if (existsSync(join(processRoot, "../.gdd-app"))) {
    assert.ok(packed.files.includes(".gdd-app/bin/gdd-app.mjs"));
    assert.ok(packed.files.includes(".gdd-app/lib/server.mjs"));
    assert.ok(packed.files.includes(".gdd-app/client/index.html"));
  }
  assert.ok(!packed.files.some((path) => path.startsWith(".gdd/")));
  // The identity records each controller file, so a merge that mixes in
  // another version's files is found (B-0d0d972a).
  const recorded = Object.keys(packed.identity.controller_files);
  assert.ok(recorded.includes(".gdd-controller/gdd.mjs"));
  assert.deepEqual(recorded, packed.files.filter((path) => path.startsWith(".gdd-controller/")
    && path !== ".gdd-controller/manifests/bundle.json" && !path.startsWith(".gdd-controller/validators/")));

  const unzipped = readZip(zipPath);
  assert.ok(!Object.keys(unzipped).some((path) => path === ".gdd-source.json" || path.endsWith("/.gdd-source.json")));

  const target = fixtureDir("gdd-install-");
  const installed = gdd(root, ["install", "--target", target, "--from", zipPath]);
  assert.equal(installed.ok, true, installed.message);
  assert.ok(existsSync(join(target, ".gdd-controller/gdd.mjs")));
  assert.ok(existsSync(join(target, "CLAUDE.md")));
  const script = join(target, ".gdd-controller/scripts/certify.sh");
  assert.ok(existsSync(script), "install did not deliver scripts/certify.sh");
  if (process.platform !== "win32") assert.ok(statSync(script).mode & 0o100, "installed certify.sh is not executable");
  assert.ok(existsSync(join(target, ".gdd/context.json")));
  assert.ok(!existsSync(join(target, ".gdd-source.json")));
  if (existsSync(join(processRoot, "../.gdd-app"))) {
    assert.ok(existsSync(join(target, ".gdd-app/bin/gdd-app.mjs")));
  }

  const check = spawnSync(process.execPath, [
    join(target, ".gdd-controller/gdd.mjs"),
    "surfaces", "check", "--workspace", target, "--install-root", target,
  ], { encoding: "utf8" });
  const checkJson = JSON.parse(check.stdout);
  assert.equal(checkJson.ok, true, JSON.stringify(checkJson));
  assert.equal(check.status, 0);

  const init = spawnSync(process.execPath, [
    join(target, ".gdd-controller/gdd.mjs"), "init", "--workspace", target, "--actor", "tester",
  ], { encoding: "utf8" });
  assert.equal(JSON.parse(init.stdout).ok, true);

  const audit = spawnSync(process.execPath, [
    validator,
    "--process-root", join(target, ".gdd-controller"),
    "--workspace", target,
    "--ci", "--all", "--allow-empty",
  ], { encoding: "utf8" });
  const auditJson = JSON.parse(audit.stdout);
  assert.equal(auditJson.passed, true, JSON.stringify(auditJson, null, 2));
});

// verifies: B-38dc0d7d, B-c824e9b4
test("an installed .gdd-app actually boots and serves, when the process source ships one", async (t) => {
  if (!existsSync(join(processRoot, "../.gdd-app"))) {
    t.skip(".gdd-app not present in this process-source checkout");
    return;
  }
  const root = markProcessSource(workspace());
  const target = fixtureDir("gdd-app-install-");
  const installed = gdd(root, ["install", "--target", target]);
  assert.equal(installed.ok, true, installed.message);

  const bin = join(target, ".gdd-app/bin/gdd-app.mjs");
  assert.ok(existsSync(bin));
  const child = spawn(process.execPath, [bin, "--port", "0", "--no-open", "--workspace", target]);
  t.after(() => child.kill());
  let stdout = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  const info = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { clearInterval(check); reject(new Error(`no ready line within 15s; stdout so far: ${stdout}`)); }, 15000);
    const check = setInterval(() => {
      const line = stdout.split("\n").find((l) => l.trim().startsWith("{"));
      if (line) { clearInterval(check); clearTimeout(timer); try { resolve(JSON.parse(line)); } catch (error) { reject(error); } }
    }, 20);
  });
  assert.equal(info.ok, true, JSON.stringify(info));
  const response = await fetch(`${info.url}/api/goals`);
  const body = await response.json();
  assert.equal(body.ok, true);
});

// verifies: B-d4825c54
test("package --dry-run writes nothing", () => {
  const root = markProcessSource(workspace());
  const zipPath = join(root, "dist/GDD.zip");
  const packed = gdd(root, ["package", "--output", zipPath, "--dry-run", "--version", "1.0.0"]);
  assert.equal(packed.ok, true);
  assert.equal(packed.applied, false);
  assert.ok(packed.file_count > 50);
  assert.ok(!existsSync(zipPath));
  assert.ok(!existsSync(join(root, "dist/release.json")), "a dry run records no release");
});

// Installs from the live tree of the controller at `processTree` into a target
// that already has its own CI. The bundle carries .github/workflows/gdd.yml
// only when the checkout around that tree has one -- the process source does,
// an adopter like markado that kept its own ci.yml does not -- so the
// existing_ci skip is expected exactly when the workflow was there to skip.
function installLeavesCiAlone(processTree) {
  const root = markProcessSource(workspace());
  const target = fixtureDir("gdd-adopter-");
  mkdirSync(join(target, ".github/workflows"), { recursive: true });
  mkdirSync(join(target, ".gdd/ideas/IDEA-keep"), { recursive: true });
  writeFileSync(join(target, ".github/workflows/ci.yml"), "name: already-here\n");
  writeFileSync(join(target, ".github/CODEOWNERS"), "* @keepers\n");
  writeFileSync(join(target, ".gdd/ideas/IDEA-keep/idea.json"), "{\"keep\":true}\n");

  const result = spawnSync(process.execPath, [join(processTree, "gdd.mjs"), "--workspace", root, "--actor", "tester", "install", "--target", target], { encoding: "utf8" });
  assert.ok(result.stdout, result.stderr);
  const installed = JSON.parse(result.stdout);
  assert.equal(installed.ok, true, installed.message);
  assert.equal(readFileSync(join(target, ".github/workflows/ci.yml"), "utf8"), "name: already-here\n");
  assert.ok(!existsSync(join(target, ".github/workflows/gdd.yml")));
  assert.equal(readFileSync(join(target, ".github/CODEOWNERS"), "utf8"), "* @keepers\n");
  assert.equal(readFileSync(join(target, ".gdd/ideas/IDEA-keep/idea.json"), "utf8"), "{\"keep\":true}\n");
  assert.ok(!existsSync(join(target, ".gdd-source.json")));
  assert.ok(existsSync(join(target, ".gdd-controller/gdd.mjs")));
  const shipsWorkflow = existsSync(join(dirname(processTree), ".github/workflows/gdd.yml"));
  assert.equal(installed.skipped.some((item) => item.reason === "existing_ci"), shipsWorkflow);
  return shipsWorkflow;
}

// verifies: B-c824e9b4
test("install from the live tree leaves existing CI, CODEOWNERS, and adopter state alone", () => {
  installLeavesCiAlone(processRoot);
});

// verifies: B-34b30cc0
test("install from the live tree of a checkout without its own gdd.yml, as markado has, still leaves existing CI alone", () => {
  const checkout = fixtureDir("gdd-no-workflow-");
  const tree = join(checkout, ".gdd-controller");
  cpSync(processRoot, tree, { recursive: true });
  assert.equal(installLeavesCiAlone(tree), false);
});

// verifies: B-c824e9b4
test("installFiles skips the marker, adopter .gdd paths, and protected tooling even when they are in the map", () => {
  const target = fixtureDir("gdd-skip-");
  mkdirSync(join(target, ".github/workflows"), { recursive: true });
  writeFileSync(join(target, ".github/workflows/ci.yml"), "keep\n");
  writeFileSync(join(target, ".github/CODEOWNERS"), "keep\n");
  const result = installFiles(target, {
    ".gdd-source.json": Buffer.from("{}"),
    ".gdd/ideas/x/idea.json": Buffer.from("{}"),
    ".github/CODEOWNERS": Buffer.from("overwrite"),
    ".github/dependabot.yml": Buffer.from("dep"),
    ".github/workflows/gdd.yml": Buffer.from("gdd"),
    ".gdd-controller/gdd.mjs": Buffer.from("ok"),
  });
  assert.equal(readFileSync(join(target, ".github/CODEOWNERS"), "utf8"), "keep\n");
  assert.ok(!existsSync(join(target, ".gdd-source.json")));
  assert.ok(!existsSync(join(target, ".gdd/ideas/x/idea.json")));
  assert.ok(!existsSync(join(target, ".github/workflows/gdd.yml")));
  assert.ok(!existsSync(join(target, ".github/dependabot.yml")));
  assert.equal(readFileSync(join(target, ".gdd-controller/gdd.mjs"), "utf8"), "ok");
  assert.ok(result.skipped.some((item) => item.reason === "process_source_marker"));
  assert.ok(result.skipped.some((item) => item.reason === "adopter_state"));
  assert.ok(result.skipped.some((item) => item.reason === "adopter_tooling"));
  assert.ok(result.skipped.some((item) => item.reason === "existing_ci"));
});

// verifies: B-c824e9b4
test("install refreshes gdd.yml when it is GDD's own and the only workflow, keeps an adopter's own gdd.yml, and still skips adopter CI", () => {
  const target = fixtureDir("gdd-refresh-ci-");
  mkdirSync(join(target, ".github/workflows"), { recursive: true });
  writeFileSync(join(target, ".github/workflows/gdd.yml"), "name: GDD Process\non: [push]\n# stale\n");
  const refreshed = installFiles(target, {
    ".github/workflows/gdd.yml": Buffer.from("name: GDD Process\non: [push]\n# current\n"),
    ".gdd-controller/gdd.mjs": Buffer.from("ok"),
  });
  assert.equal(readFileSync(join(target, ".github/workflows/gdd.yml"), "utf8"), "name: GDD Process\non: [push]\n# current\n");
  assert.ok(refreshed.written.includes(".github/workflows/gdd.yml"));

  // An adopter's own workflow that happens to be named gdd.yml is theirs:
  // the name alone does not make it GDD's, its content does.
  const ownGdd = fixtureDir("gdd-own-gdd-yml-");
  mkdirSync(join(ownGdd, ".github/workflows"), { recursive: true });
  writeFileSync(join(ownGdd, ".github/workflows/gdd.yml"), "name: ours, deploy on tag\n");
  const kept = installFiles(ownGdd, {
    ".github/workflows/gdd.yml": Buffer.from("name: GDD Process\n"),
    ".gdd-controller/gdd.mjs": Buffer.from("ok"),
  });
  assert.equal(readFileSync(join(ownGdd, ".github/workflows/gdd.yml"), "utf8"), "name: ours, deploy on tag\n");
  assert.ok(kept.skipped.some((item) => item.path === ".github/workflows/gdd.yml" && item.reason === "existing_ci"));

  const withAdopter = fixtureDir("gdd-adopter-ci-");
  mkdirSync(join(withAdopter, ".github/workflows"), { recursive: true });
  writeFileSync(join(withAdopter, ".github/workflows/ci.yml"), "name: ours\n");
  const skipped = installFiles(withAdopter, {
    ".github/workflows/gdd.yml": Buffer.from("name: gdd\n"),
    ".gdd-controller/gdd.mjs": Buffer.from("ok"),
  });
  assert.ok(!existsSync(join(withAdopter, ".github/workflows/gdd.yml")));
  assert.ok(skipped.skipped.some((item) => item.reason === "existing_ci"));
});

// verifies: B-c824e9b4
test("install refuses to overwrite a process-source repository", () => {
  const root = markProcessSource(workspace());
  const result = gdd(root, ["install", "--target", root]);
  assert.equal(result.ok, false);
  assert.equal(result.code, "install_into_process_source");
});

// verifies: B-c824e9b4
test("install from the live tree refuses an adopter workspace without --from", () => {
  const root = workspace();
  const target = fixtureDir("gdd-live-");
  const result = gdd(root, ["install", "--target", target]);
  assert.equal(result.ok, false);
  assert.equal(result.code, "not_process_source");
});

// verifies: B-d35b624f, B-cded3c78
test("the teaching deck is a self-contained HTML lesson covering the process", () => {
  const deck = join(processRoot, "docs/using-gdd.html");
  assert.ok(existsSync(deck), "docs/using-gdd.html is missing");
  const html = readFileSync(deck, "utf8");
  assert.match(html, /<!DOCTYPE html>/i);
  assert.doesNotMatch(html, /<script[^>]+src=["']https?:/i);
  assert.doesNotMatch(html, /<link[^>]+href=["']https?:/i);
  for (const phrase of [
    "Idea", "Plan", "Goal", "Behavior",
    "gdd package", "gdd install", "gdd status", "gdd next",
    "idea capture", "goal start", "goal close",
    "surfaces build", "Process designer: Rodney Willis",
  ]) {
    assert.ok(html.toLowerCase().includes(phrase.toLowerCase()), `deck is missing: ${phrase}`);
  }
  const slides = html.match(/class="[^"]*slide[^"]*"/g) || [];
  assert.ok(slides.length >= 20, `expected a full lesson, found ${slides.length} slides`);
  assert.match(html, /class="slide title-slide[\s\S]*?Process designer: Rodney Willis/);
});

// verifies: B-ca9c9884
test("install refuses archive paths that escape the target", () => {
  const target = fixtureDir("gdd-escape-");
  for (const name of ["../escaped.txt", "foo/../../outside.txt", "/tmp/absolute.txt"]) {
    assert.throws(
      () => installFiles(target, { [name]: Buffer.from("x") }),
      (error) => error instanceof ControllerError && error.code === "unsafe_archive_path",
      name,
    );
    assert.ok(!existsSync(join(target, "..", "escaped.txt")));
  }
  assert.throws(
    () => resolveInstallPath(target, "../escaped.txt"),
    (error) => error.code === "unsafe_archive_path",
  );
});

// verifies: B-28e01801
test("install judges containment by Windows path rules on Windows paths", () => {
  const root = "C:\\Users\\dev\\schema-reader";
  assert.ok(withinRoot(root, root, win32));
  assert.ok(withinRoot(root, win32.resolve(root, ".gdd", "goals"), win32));
  assert.ok(withinRoot(root, win32.resolve(root, "..dotted", "file.txt"), win32));
  assert.ok(!withinRoot(root, "C:\\Users\\dev\\schema-reader-sibling\\file.txt", win32));
  assert.ok(!withinRoot(root, "C:\\Users\\dev\\escaped.txt", win32));
  assert.ok(!withinRoot(root, "D:\\Users\\dev\\schema-reader\\file.txt", win32));
});

// verifies: B-28e01801
test("install judges containment by POSIX path rules on POSIX paths", () => {
  const root = "/home/dev/schema-reader";
  assert.ok(withinRoot(root, "/home/dev/schema-reader/.gdd/goals", posixPath));
  assert.ok(!withinRoot(root, "/home/dev/schema-reader-sibling/file.txt", posixPath));
  assert.ok(!withinRoot(root, "/home/dev/escaped.txt", posixPath));
});

// verifies: B-ca9c9884
test("install refuses an archive path that passes through a symlink inside the target, and writes nothing through it", () => {
  const target = fixtureDir("gdd-link-");
  const outside = fixtureDir("gdd-link-outside-");
  symlinkSync(outside, join(target, "linked"), process.platform === "win32" ? "junction" : undefined);
  if (process.platform === "win32") symlinkSync(join(outside, "dangling-dir"), join(target, "dangling.txt"), "junction");
  else symlinkSync(join(outside, "file.txt"), join(target, "dangling.txt"));
  for (const name of ["linked/escaped.txt", "linked/deeper/escaped.txt", "dangling.txt"]) {
    assert.throws(
      () => installFiles(target, { "ok.txt": Buffer.from("x"), [name]: Buffer.from("x") }),
      (error) => error instanceof ControllerError && error.code === "unsafe_archive_path",
      name,
    );
  }
  assert.deepEqual(readdirSync(outside), []);
  assert.ok(!existsSync(join(target, "ok.txt")), "a refusal is decided before anything is written");
  mkdirSync(join(target, "real"));
  assert.equal(resolveInstallPath(target, "real/new/file.txt"), join(target, "real/new/file.txt"));
});

// verifies: B-ca9c9884
test("install refuses a target whose .gdd is a symlink, before writing the bundle or any state through it", () => {
  const root = markProcessSource(workspace());
  const target = fixtureDir("gdd-link-state-");
  const outside = fixtureDir("gdd-link-state-outside-");
  symlinkSync(outside, join(target, ".gdd"), process.platform === "win32" ? "junction" : undefined);
  const installed = gdd(root, ["install", "--target", target]);
  assert.equal(installed.code, "unsafe_archive_path");
  assert.deepEqual(readdirSync(outside), []);
  assert.deepEqual(readdirSync(target), [".gdd"], "nothing of the bundle was written either");
});

// verifies: B-cded3c78
test("help and generated agent files name the process designer", () => {
  const help = spawnSync(process.execPath, [controller, "help"], { encoding: "utf8" });
  assert.match(help.stdout, /Process designer: Rodney Willis/);
  const installRoot = fileURLToPath(new URL("../../", import.meta.url));
  for (const path of ["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md", ".claude/skills/ro-goal/SKILL.md"]) {
    const text = readFileSync(join(installRoot, path), "utf8");
    assert.ok(text.includes("Process designer: Rodney Willis"), `missing designer slug: ${path}`);
  }
});

// verifies: B-948bce68, B-c3ba458b, B-c824e9b4, B-ca9c9884
test("readZip hardens structure and prototype, bundle blocks .git and case-folds skips, and install --from checks content_digest", async () => {
  const dir = fixtureDir("gdd-zip-hardening-");
  const validZip = join(dir, "valid.zip");
  writeZip(validZip, { "a/one.txt": "hello" });
  const parsed = readZip(validZip);
  assert.equal(Object.getPrototypeOf(parsed), null);
  assert.equal(parsed["a/one.txt"].toString("utf8"), "hello");

  // Bad local header signature -> throws
  const buf = Buffer.from(readFileSync(validZip));
  buf.writeUInt32LE(0xdeadbeef, 0);
  const badLocal = join(dir, "bad-local.zip");
  writeFileSync(badLocal, buf);
  assert.throws(() => readZip(badLocal), /bad local file header/);

  // Duplicate central directory entry -> throws
  const validBuf = readFileSync(validZip);
  const eocdOff = validBuf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const cdEntryStart = validBuf.readUInt32LE(eocdOff + 16);
  const cdEntry = validBuf.subarray(cdEntryStart, eocdOff);
  const dupEocd = Buffer.from(validBuf.subarray(eocdOff));
  dupEocd.writeUInt16LE(2, 8);
  dupEocd.writeUInt16LE(2, 10);
  dupEocd.writeUInt32LE(cdEntry.length * 2, 12);
  const dupZip = join(dir, "dup.zip");
  writeFileSync(dupZip, Buffer.concat([validBuf.subarray(0, eocdOff), cdEntry, dupEocd]));
  assert.throws(() => readZip(dupZip), /duplicate zip member/);

  // Compressed !== uncompressed mismatch -> throws
  const mismatch = Buffer.from(readFileSync(validZip));
  const cdOff = mismatch.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  mismatch.writeUInt32LE(999, cdOff + 24);
  const badSize = join(dir, "bad-size.zip");
  writeFileSync(badSize, mismatch);
  assert.throws(() => readZip(badSize), /zip size mismatch/);

  // installFiles blocks .git segments case-insensitively and case-folds skip rules
  const target = fixtureDir("gdd-bundle-casefold-");
  mkdirSync(join(target, ".github/workflows"), { recursive: true });
  writeFileSync(join(target, ".github/workflows/existing.yml"), "name: adopter\n");
  assert.throws(
    () => resolveInstallPath(target, ".GIT/hooks/pre-commit"),
    (err) => err instanceof ControllerError && err.code === "unsafe_archive_path",
  );
  assert.throws(
    () => installFiles(target, { ".git/config": "[core]\n" }),
    (err) => err instanceof ControllerError && err.code === "unsafe_archive_path",
  );
  const folded = installFiles(target, {
    ".GDD-SOURCE.JSON": "{\"process_source\":\".gdd-controller\"}",
    ".GDD/context.json": "{}",
    ".GitHub/CODEOWNERS": "* @team",
    ".GitHub/Workflows/ci.yml": "name: adopter",
    ".gdd-controller/gdd.mjs": "// ok\n",
  }, { dryRun: true });
  assert.deepEqual(folded.written, [".gdd-controller/gdd.mjs"]);
  assert.deepEqual(folded.skipped.map((s) => s.reason).sort(), [
    "adopter_state", "adopter_tooling", "existing_ci", "process_source_marker",
  ]);

  // install --from verifies bundle.json content_digest when present
  const bundleFiles = assembleBundle(processRoot);
  bundleFiles[".gdd-controller/manifests/bundle.json"] = JSON.stringify({
    schema_version: "1.0", name: "gdd", version: "1.0.1", source_commit: null, source_dirty: null,
    content_digest: { algorithm: "sha256", value: contentDigest(bundleFiles) },
  });
  const builtZip = join(dir, "built.zip");
  writeZip(builtZip, bundleFiles);
  const root = markProcessSource(workspace());
  const adopter = fixtureDir("gdd-tampered-target-");
  const okInstall = gdd(root, ["install", "--target", adopter, "--from", builtZip]);
  assert.equal(okInstall.ok, true, JSON.stringify(okInstall));

  const tamperedZip = join(dir, "tampered.zip");
  const tamperedBody = `${Buffer.from(bundleFiles[".gdd-controller/gdd.mjs"]).toString("utf8")}\n// tampered\n`;
  writeZip(tamperedZip, { ...bundleFiles, ".gdd-controller/gdd.mjs": tamperedBody });
  const refused = gdd(root, ["install", "--target", fixtureDir("gdd-tampered-target-2-"), "--from", tamperedZip]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "unreadable_archive");
  assert.equal(refused.details?.reason, "content_digest_mismatch");
});

// verifies: B-e5cfcea3, B-38dc0d7d
test("assembleBundle produces identical canonical bytes and digests from LF and CRLF checkouts while preserving binary and invalid UTF-8 bytes", () => {
  const mkTree = (mode) => {
    const root = fixtureDir(`gdd-eol-${mode}-`);
    const ctrl = join(root, ".gdd-controller");
    const app = join(root, ".gdd-app/bin");
    const wf = join(root, ".github/workflows");
    mkdirSync(join(ctrl, "shortcut"), { recursive: true });
    mkdirSync(join(ctrl, "scripts"), { recursive: true });
    mkdirSync(join(ctrl, "assets"), { recursive: true });
    mkdirSync(app, { recursive: true });
    mkdirSync(wf, { recursive: true });
    const nl = mode === "crlf" ? "\r\n" : "\n";
    const cmdNl = mode === "lf" ? "\n" : "\r\n";
    writeFileSync(join(ctrl, "gdd.mjs"), `#!/usr/bin/env node${nl}export const ok = true;${nl}`);
    writeFileSync(join(ctrl, "shortcut/gdd.sh"), `#!/bin/sh${nl}# GDD shortcut — generated by Goal-Driven Development; do not edit${nl}echo ok${nl}`);
    writeFileSync(join(ctrl, "shortcut/gdd.cmd"), `@echo off${cmdNl}REM GDD shortcut — generated by Goal-Driven Development; do not edit${cmdNl}echo ok${cmdNl}`);
    writeFileSync(join(ctrl, "scripts/certify.sh"), `#!/bin/sh${nl}exit 0${nl}`);
    writeFileSync(join(ctrl, "notes.txt"), `alpha${nl}bare\rcr${nl}`);
    writeFileSync(join(ctrl, "assets/icon.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    writeFileSync(join(ctrl, "assets/nul-payload.txt"), Buffer.from([0x61, 0x00, 0x0d, 0x0a, 0x62]));
    writeFileSync(join(ctrl, "assets/raw-non-utf8.txt"), Buffer.from([0xff, 0xfe, 0x0d, 0x0a, 0x80]));
    writeFileSync(join(app, "gdd-app.mjs"), `// app${nl}export const app = 1;${nl}`);
    writeFileSync(join(wf, "gdd.yml"), `name: GDD Process${nl}on: [push]${nl}`);
    return ctrl;
  };

  const lfFiles = assembleBundle(mkTree("lf"));
  const crlfFiles = assembleBundle(mkTree("crlf"));

  assert.deepEqual(Object.keys(crlfFiles).sort(), Object.keys(lfFiles).sort());
  for (const key of Object.keys(lfFiles)) {
    assert.deepEqual(crlfFiles[key], lfFiles[key], `mismatch for ${key}`);
  }
  assert.equal(contentDigest(crlfFiles), contentDigest(lfFiles));
  assert.deepEqual(bundleLineEndingViolations(crlfFiles), []);

  for (const key of [
    "gdd",
    ".gdd-controller/shortcut/gdd.sh",
    ".gdd-controller/gdd.mjs",
    ".gdd-controller/scripts/certify.sh",
    ".gdd-app/bin/gdd-app.mjs",
    ".github/workflows/gdd.yml",
    ".gdd-controller/manifests/bundle-workflow.yml",
  ]) {
    assert.equal(crlfFiles[key].toString("utf8").includes("\r\n"), false, `${key} must not contain CRLF`);
  }
  for (const key of ["gdd.cmd", ".gdd-controller/shortcut/gdd.cmd"]) {
    assert.equal(/(^|[^\r])\n/.test(crlfFiles[key].toString("utf8")), false, `${key} must keep CRLF throughout`);
  }
  assert.equal(crlfFiles[".gdd-controller/notes.txt"].toString("utf8"), "alpha\nbare\rcr\n");
  assert.deepEqual([...crlfFiles[".gdd-controller/assets/icon.png"]], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.deepEqual([...crlfFiles[".gdd-controller/assets/nul-payload.txt"]], [0x61, 0x00, 0x0d, 0x0a, 0x62]);
  assert.deepEqual([...crlfFiles[".gdd-controller/assets/raw-non-utf8.txt"]], [0xff, 0xfe, 0x0d, 0x0a, 0x80]);
  assert.deepEqual([...normalizeBundleBytes("unknown/data.txt", Buffer.from([0xff, 0xfe, 0x0d, 0x0a]))], [0xff, 0xfe, 0x0d, 0x0a]);
});

// verifies: B-e5cfcea3, B-38dc0d7d
test("bundleLineEndingViolations reports non-canonical LF/CRLF while ignoring binary, NUL, invalid UTF-8, and bare CR", () => {
  const clean = {
    "gdd": Buffer.from("#!/bin/sh\n"),
    "gdd.cmd": Buffer.from("@echo off\r\n"),
    "helper.bat": Buffer.from("@echo off\r\n"),
    ".gdd-controller/gdd.mjs": Buffer.from("// ok\nbare\rline\n"),
    ".gdd-controller/img.png": Buffer.from([0x0d, 0x0a]),
    ".gdd-controller/nul.txt": Buffer.from([0x41, 0x00, 0x0d, 0x0a]),
    ".gdd-controller/invalid.txt": Buffer.from([0xff, 0x0d, 0x0a]),
  };
  assert.deepEqual(bundleLineEndingViolations(clean), []);

  const dirty = {
    ...clean,
    "gdd": Buffer.from("#!/bin/sh\r\n"),
    ".gdd-controller/gdd.mjs": Buffer.from("// bad\r\n"),
    "gdd.cmd": Buffer.from("@echo off\n"),
    "helper.bat": Buffer.from("echo 1\r\necho 2\n"),
  };
  const violations = bundleLineEndingViolations(dirty);
  assert.deepEqual(
    violations.map((v) => [v.file, v.kind, v.expected]),
    [
      [".gdd-controller/gdd.mjs", "non_canonical_line_endings", "lf"],
      ["gdd", "non_canonical_line_endings", "lf"],
      ["gdd.cmd", "non_canonical_line_endings", "crlf"],
      ["helper.bat", "non_canonical_line_endings", "crlf"],
    ],
  );
});

// verifies: B-e5cfcea3, B-c824e9b4, B-f487245e
test("packaging a CRLF process-source tree produces an LF zip that installs cleanly and runs ./gdd without modified files", (t) => {
  const repoRoot = dirname(processRoot);
  if (repoKind(repoRoot).kind !== "process_source") {
    t.skip("requires process_source repository");
    return;
  }
  const crlfSource = fixtureDir("gdd-crlf-pack-");
  const filter = (src) => {
    const p = src.replaceAll("\\", "/");
    return !p.endsWith("/.git") && !p.includes("/.git/") && !p.endsWith("/.local") && !p.includes("/.local/") && !p.endsWith("/node_modules") && !p.includes("/node_modules/");
  };
  cpSync(processRoot, join(crlfSource, ".gdd-controller"), { recursive: true, filter });
  if (existsSync(join(repoRoot, ".gdd-app"))) {
    cpSync(join(repoRoot, ".gdd-app"), join(crlfSource, ".gdd-app"), { recursive: true, filter });
  }
  if (existsSync(join(repoRoot, ".github/workflows/gdd.yml"))) {
    mkdirSync(join(crlfSource, ".github/workflows"), { recursive: true });
    cpSync(join(repoRoot, ".github/workflows/gdd.yml"), join(crlfSource, ".github/workflows/gdd.yml"));
  }
  writeFileSync(join(crlfSource, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  // Simulate a Windows core.autocrlf=true checkout across key controller/shortcut text files.
  for (const rel of [
    ".gdd-controller/gdd.mjs",
    ".gdd-controller/shortcut/gdd.sh",
    ".gdd-controller/scripts/certify.sh",
    ...(existsSync(join(crlfSource, ".github/workflows/gdd.yml")) ? [".github/workflows/gdd.yml"] : []),
  ]) {
    const p = join(crlfSource, rel);
    writeFileSync(p, readFileSync(p, "utf8").replace(/\r\n/g, "\n").replace(/\n/g, "\r\n"), "utf8");
  }
  const cmdP = join(crlfSource, ".gdd-controller/shortcut/gdd.cmd");
  writeFileSync(cmdP, readFileSync(cmdP, "utf8").replace(/\r\n/g, "\n"), "utf8");
  writeFileSync(join(crlfSource, ".gdd-controller/fixtures-eol-sentinel.txt"), "fixture-crlf-sentinel\r\n", "utf8");

  const fixtureController = join(crlfSource, ".gdd-controller/gdd.mjs");
  const zipPath = join(crlfSource, "GDD.zip");
  const packProc = spawnSync(
    process.execPath,
    [fixtureController, "--workspace", crlfSource, "--actor", "tester", "package", "--output", zipPath, "--version", "1.0.0"],
    { encoding: "utf8" },
  );
  assert.ok(packProc.stdout, packProc.stderr);
  const packed = { ...JSON.parse(packProc.stdout), status: packProc.status };
  assert.equal(packed.ok, true, packed.message);
  const unzipped = readZip(zipPath);
  assert.equal(unzipped[".gdd-controller/fixtures-eol-sentinel.txt"].toString("utf8"), "fixture-crlf-sentinel\n");
  assert.deepEqual(bundleLineEndingViolations(unzipped), []);
  assert.ok(unzipped.gdd.toString("utf8").startsWith("#!/bin/sh\n"));
  assert.equal(/(^|[^\r])\n/.test(unzipped["gdd.cmd"].toString("utf8")), false);

  const adopter = fixtureDir("gdd-crlf-adopter-");
  assert.equal(spawnSync("git", ["init", "-q", adopter]).status, 0);
  assert.equal(spawnSync("git", ["-C", adopter, "config", "user.name", "Tester"]).status, 0);
  assert.equal(spawnSync("git", ["-C", adopter, "config", "user.email", "t@example.invalid"]).status, 0);
  assert.equal(spawnSync("git", ["-C", adopter, "config", "commit.gpgsign", "false"]).status, 0);
  const installProc = spawnSync(
    process.execPath,
    [fixtureController, "--workspace", crlfSource, "--actor", "tester", "install", "--target", adopter, "--from", zipPath],
    { encoding: "utf8" },
  );
  assert.ok(installProc.stdout, installProc.stderr);
  const installed = { ...JSON.parse(installProc.stdout), status: installProc.status };
  assert.equal(installed.ok, true, installed.message);
  assert.equal(readFileSync(join(adopter, "gdd"), "utf8").includes("\r\n"), false);
  assert.equal(/(^|[^\r])\n/.test(readFileSync(join(adopter, "gdd.cmd"), "utf8")), false);

  if (process.platform !== "win32") {
    const runShortcut = spawnSync(join(adopter, "gdd"), ["repo"], { cwd: adopter, encoding: "utf8" });
    assert.equal(runShortcut.status, 0, runShortcut.stderr);
    assert.equal(JSON.parse(runShortcut.stdout).kind, "adopter");
  }

  assert.equal(spawnSync("git", ["-C", adopter, "add", "-A"]).status, 0);
  assert.equal(spawnSync("git", ["-C", adopter, "commit", "-qm", "install"]).status, 0);
  const reinstallProc = spawnSync(
    process.execPath,
    [fixtureController, "--workspace", crlfSource, "--actor", "tester", "install", "--target", adopter, "--from", zipPath],
    { encoding: "utf8" },
  );
  assert.ok(reinstallProc.stdout, reinstallProc.stderr);
  const reinstalled = { ...JSON.parse(reinstallProc.stdout), status: reinstallProc.status };
  assert.equal(reinstalled.ok, true, reinstalled.message);
  assert.equal(spawnSync("git", ["-C", adopter, "status", "--porcelain"], { encoding: "utf8" }).stdout, "");
});

// verifies: B-e5cfcea3, B-38dc0d7d
test("gdd package and gdd package --dry-run refuse bundle_integrity_failed with non_canonical_line_endings ahead of version checks and without mutating outputs", () => {
  const repoRoot = dirname(processRoot);
  if (repoKind(repoRoot).kind !== "process_source") return;

  const copyRoot = fixtureDir("gdd-eol-refuse-");
  const filter = (src) => {
    const p = src.replaceAll("\\", "/");
    return !p.endsWith("/.git") && !p.includes("/.git/") && !p.endsWith("/.local") && !p.includes("/.local/") && !p.endsWith("/node_modules") && !p.includes("/node_modules/");
  };
  cpSync(processRoot, join(copyRoot, ".gdd-controller"), { recursive: true, filter });
  if (existsSync(join(repoRoot, ".gdd-app"))) {
    cpSync(join(repoRoot, ".gdd-app"), join(copyRoot, ".gdd-app"), { recursive: true, filter });
  }
  if (existsSync(join(repoRoot, ".github/workflows/gdd.yml"))) {
    mkdirSync(join(copyRoot, ".github/workflows"), { recursive: true });
    cpSync(join(repoRoot, ".github/workflows/gdd.yml"), join(copyRoot, ".github/workflows/gdd.yml"));
  }
  writeFileSync(join(copyRoot, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));

  const fixtureController = join(copyRoot, ".gdd-controller/gdd.mjs");
  const runFixture = (args) => {
    const res = spawnSync(process.execPath, [fixtureController, "--workspace", copyRoot, "--actor", "tester", ...args], { encoding: "utf8" });
    assert.ok(res.stdout, `no output from ${args.join(" ")}: ${res.stderr}`);
    return { ...JSON.parse(res.stdout), status: res.status };
  };

  assert.equal(runFixture(["init"]).ok, true);
  const zipPath = join(copyRoot, "dist/GDD.zip");
  assert.equal(runFixture(["package", "--output", zipPath, "--version", "1.0.0"]).ok, true);

  const releasePath = join(copyRoot, "dist/release.json");
  const releaseJson = JSON.parse(readFileSync(releasePath, "utf8"));
  releaseJson.content_digest = "0".repeat(64);
  const seededReleaseRaw = `${JSON.stringify(releaseJson, null, 2)}\n`;
  writeFileSync(releasePath, seededReleaseRaw, "utf8");
  writeFileSync(zipPath, "SENTINEL_ZIP_BYTES", "utf8");

  // Bare CR directly before CRLF folds once via lf() into CRLF, which bundleLineEndingViolations catches.
  writeFileSync(join(copyRoot, ".gdd-controller/fixtures-eol-violation.txt"), "alpha\r\r\nbeta\n", "utf8");

  const refused = runFixture(["package", "--output", zipPath, "--version", "1.0.0"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 1);
  assert.equal(refused.code, "bundle_integrity_failed");
  assert.ok(
    refused.details?.errors?.some(
      (err) => err.file === ".gdd-controller/fixtures-eol-violation.txt"
        && err.kind === "non_canonical_line_endings"
        && err.expected === "lf",
    ),
    `unexpected errors: ${JSON.stringify(refused.details?.errors)}`,
  );
  assert.equal(readFileSync(zipPath, "utf8"), "SENTINEL_ZIP_BYTES");
  assert.equal(readFileSync(releasePath, "utf8"), seededReleaseRaw);

  const dryZipPath = join(copyRoot, "dist/DryRun.zip");
  const refusedDry = runFixture(["package", "--dry-run", "--output", dryZipPath, "--version", "1.0.0"]);
  assert.equal(refusedDry.ok, false);
  assert.equal(refusedDry.status, 1);
  assert.equal(refusedDry.code, "bundle_integrity_failed");
  assert.ok(
    refusedDry.details?.errors?.some(
      (err) => err.file === ".gdd-controller/fixtures-eol-violation.txt"
        && err.kind === "non_canonical_line_endings"
        && err.expected === "lf",
    ),
    `unexpected dry-run errors: ${JSON.stringify(refusedDry.details?.errors)}`,
  );
  assert.equal(existsSync(dryZipPath), false);
  assert.equal(readFileSync(releasePath, "utf8"), seededReleaseRaw);
});

// verifies: B-e5cfcea3
test("process-source .gitattributes preserves merge drivers and pins explicit LF/CRLF rules", () => {
  const repoRoot = dirname(processRoot);
  if (repoKind(repoRoot).kind !== "process_source") return;
  const lines = readFileSync(join(repoRoot, ".gitattributes"), "utf8").split(/\r?\n/);
  for (const required of [
    ".gdd/sessions/events.jsonl merge=union",
    ".gdd/behaviors/verifications.jsonl merge=union",
    ".gdd/behaviors/B-*.json merge=gdd-behavior",
    ".gdd/outcomes/O-*.json merge=gdd-outcome",
    ".gdd/goals/*/events.jsonl merge=gdd-events",
    "* text=auto eol=lf",
    "gdd text eol=lf",
    "*.sh text eol=lf",
    ".gdd-controller/scripts/* text eol=lf",
    "*.cmd text eol=crlf",
    "*.bat text eol=crlf",
  ]) {
    assert.ok(lines.includes(required), `missing .gitattributes line: ${required}`);
  }
});
