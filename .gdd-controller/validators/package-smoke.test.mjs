// Process designer: Rodney Willis
// Verifies the pre-package static integrity gate (`bundle_integrity_failed`),
// isolated archive creation without live dist/ mutation, clean --from install
// into a temporary adopter git repository, core CLI workflows, and synthetic
// win32 git/bash wrapper resolution without runtime ReferenceErrors.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { repoKind } from "../lib/bundle.mjs";
import { readZip } from "../lib/zip.mjs";

const processRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(processRoot, "..");
const isProcessSource = repoKind(repoRoot).kind === "process_source";

function isolatedEnv(homeDir) {
  return {
    ...process.env,
    GDD_HOME: homeDir,
    LC_ALL: "C",
    LANG: "C",
  };
}

function runController(scriptPath, workspace, args, { env = process.env, allowFailure = false } = {}) {
  const res = spawnSync(
    process.execPath,
    [scriptPath, "--workspace", workspace, "--actor", "tester", ...args],
    { cwd: workspace, encoding: "utf8", env },
  );
  assert.ok(
    res.stdout,
    `expected JSON stdout from ${args.join(" ")} (status=${res.status}): stderr=${res.stderr}`,
  );
  assert.doesNotMatch(
    String(res.stderr || ""),
    /ReferenceError|SyntaxError|ERR_MODULE_NOT_FOUND/,
    `unexpected runtime/import error on stderr for ${args.join(" ")}: ${res.stderr}`,
  );
  const parsed = JSON.parse(res.stdout);
  if (!allowFailure) {
    assert.equal(res.status, 0, `${args.join(" ")} exited ${res.status}: ${res.stdout}`);
    assert.equal(parsed.ok, true, `${args.join(" ")} failed: ${res.stdout}`);
  }
  return { ...parsed, status: res.status, stderr: res.stderr };
}

function initGitRepo(dir, files = {}) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  for (const args of [
    ["init", "-q"],
    ["config", "user.name", "Smoke Tester"],
    ["config", "user.email", "smoke@example.com"],
    ["config", "commit.gpgsign", "false"],
    ["add", "-A"],
    ["commit", "-qm", "init"],
  ]) {
    const res = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
}

function copyIsolatedProcessSource() {
  const copyRoot = fixtureDir("gdd-pkg-smoke-src-");
  const filterNonRuntime = (src) => {
    const normalized = src.replaceAll("\\", "/");
    return !normalized.endsWith("/.local")
      && !normalized.includes("/.local/")
      && !normalized.endsWith("/.git")
      && !normalized.includes("/.git/")
      && !normalized.endsWith("/node_modules")
      && !normalized.includes("/node_modules/");
  };
  cpSync(processRoot, join(copyRoot, ".gdd-controller"), { recursive: true, filter: filterNonRuntime });
  const appDir = join(repoRoot, ".gdd-app");
  if (existsSync(appDir)) {
    cpSync(appDir, join(copyRoot, ".gdd-app"), { recursive: true, filter: filterNonRuntime });
  }
  const workflow = join(repoRoot, ".github", "workflows", "gdd.yml");
  if (existsSync(workflow)) {
    mkdirSync(join(copyRoot, ".github", "workflows"), { recursive: true });
    cpSync(workflow, join(copyRoot, ".github", "workflows", "gdd.yml"));
  }
  for (const file of ["CLAUDE.md", "AGENTS.md", join(".github", "copilot-instructions.md")]) {
    const src = join(repoRoot, file);
    if (existsSync(src)) {
      mkdirSync(dirname(join(copyRoot, file)), { recursive: true });
      cpSync(src, join(copyRoot, file));
    }
  }
  writeFileSync(join(copyRoot, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }), "utf8");
  return {
    copyRoot,
    controllerPath: join(copyRoot, ".gdd-controller", "gdd.mjs"),
    homeDir: fixtureDir("gdd-pkg-smoke-home-"),
  };
}

function draftPlanSection(planPath, heading, body) {
  const text = readFileSync(planPath, "utf8");
  const placeholder = new RegExp(`(## ${heading}\\r?\\n\\r?\\n)_Not drafted yet[^_]*_`);
  assert.match(text, placeholder, `expected undrafted ${heading} placeholder in ${planPath}`);
  writeFileSync(planPath, text.replace(placeholder, `$1${body}`), "utf8");
}

// verifies: B-38dc0d7d, B-285de5c0, B-d4825c54
test("gdd package (including --dry-run) refuses bundle_integrity_failed ahead of version_understated without mutating archives or release.json", (t) => {
  if (!isProcessSource) {
    t.skip("requires process_source repository");
    return;
  }

  const { copyRoot, controllerPath, homeDir } = copyIsolatedProcessSource();
  const env = isolatedEnv(homeDir);
  runController(controllerPath, copyRoot, ["init"], { env });

  const outDir = fixtureDir("gdd-pkg-smoke-out-");
  const zipPath = join(outDir, "GDD.zip");
  // Excluded test/fixture modules must not block clean packaging.
  writeFileSync(
    join(copyRoot, ".gdd-controller", "validators", "fixture-smoke-excluded.mjs"),
    "export function excludedFixture() { return intentionalMissingSymbol(); }\n",
    "utf8",
  );

  const firstPack = runController(controllerPath, copyRoot, ["package", "--output", zipPath, "--version", "1.0.0"], { env });
  assert.equal(firstPack.applied, true);
  assert.ok(existsSync(zipPath));

  // Seed release.json with a mismatched content_digest so rebuilding at 1.0.0
  // would otherwise refuse `version_understated`, proving `bundle_integrity_failed`
  // takes precedence and leaves existing outputs untouched.
  const releasePath = join(copyRoot, "dist", "release.json");
  const releaseJson = JSON.parse(readFileSync(releasePath, "utf8"));
  releaseJson.content_digest = "0".repeat(64);
  const seededReleaseRaw = `${JSON.stringify(releaseJson, null, 2)}\n`;
  writeFileSync(releasePath, seededReleaseRaw, "utf8");
  writeFileSync(zipPath, "SENTINEL_ZIP_BYTES", "utf8");

  // Inject an undeclared identifier in a cold OS branch without introducing any
  // contract-derived fail()/flag/GDD_* symbols so `contractIsCurrent` stays true.
  const brokenControllerMod = join(copyRoot, ".gdd-controller", "lib", "smoke-broken-cold.mjs");
  writeFileSync(
    brokenControllerMod,
    [
      "// Process designer: Rodney Willis",
      "export function brokenColdBranch(flag) {",
      "  if (flag) return missingSmokeHelper();",
      "  return 1;",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  const refused = runController(
    controllerPath,
    copyRoot,
    ["package", "--output", zipPath, "--version", "1.0.0"],
    { env, allowFailure: true },
  );
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 1);
  assert.equal(refused.code, "bundle_integrity_failed");
  assert.ok(Array.isArray(refused.details?.errors) && refused.details.errors.length >= 1);
  assert.ok(
    refused.details.errors.some(
      (err) => err.file === ".gdd-controller/lib/smoke-broken-cold.mjs"
        && err.kind === "undeclared_identifier"
        && err.symbol === "missingSmokeHelper"
        && err.line === 3,
    ),
    `unexpected errors: ${JSON.stringify(refused.details.errors)}`,
  );
  assert.equal(readFileSync(zipPath, "utf8"), "SENTINEL_ZIP_BYTES");
  assert.equal(readFileSync(releasePath, "utf8"), seededReleaseRaw);

  const dryZipPath = join(outDir, "DryRun.zip");
  const refusedDry = runController(
    controllerPath,
    copyRoot,
    ["package", "--dry-run", "--output", dryZipPath, "--version", "1.0.0"],
    { env, allowFailure: true },
  );
  assert.equal(refusedDry.ok, false);
  assert.equal(refusedDry.status, 1);
  assert.equal(refusedDry.code, "bundle_integrity_failed");
  assert.equal(existsSync(dryZipPath), false);
  assert.equal(readFileSync(releasePath, "utf8"), seededReleaseRaw);

  // Also check broken relative ESM imports when .gdd-app is shipped.
  const appLibDir = join(copyRoot, ".gdd-app", "lib");
  if (existsSync(appLibDir)) {
    writeFileSync(
      brokenControllerMod,
      "// Process designer: Rodney Willis\nexport const clean = 1;\n",
      "utf8",
    );
    writeFileSync(
      join(appLibDir, "smoke-broken-import.mjs"),
      [
        "// Process designer: Rodney Willis",
        "import { nonexistentExport } from \"./does-not-exist-smoke.mjs\";",
        "export const broken = nonexistentExport;",
        "",
      ].join("\n"),
      "utf8",
    );
    const refusedApp = runController(
      controllerPath,
      copyRoot,
      ["package", "--dry-run", "--output", dryZipPath, "--version", "1.0.0"],
      { env, allowFailure: true },
    );
    assert.equal(refusedApp.ok, false);
    assert.equal(refusedApp.code, "bundle_integrity_failed");
    assert.ok(
      refusedApp.details?.errors?.some(
        (err) => err.file === ".gdd-app/lib/smoke-broken-import.mjs" && err.kind === "missing_import_target",
      ),
      `unexpected app errors: ${JSON.stringify(refusedApp.details?.errors)}`,
    );
  }
});

// verifies: B-38dc0d7d, B-c824e9b4, B-09631020
test("clean package installs via --from into a clean temp adopter git repo, runs core CLI commands and preflight JSON, and resolves win32 wrappers without ReferenceError", async (t) => {
  if (!isProcessSource) {
    t.skip("requires process_source repository");
    return;
  }

  const { copyRoot, controllerPath, homeDir } = copyIsolatedProcessSource();
  const env = isolatedEnv(homeDir);
  runController(controllerPath, copyRoot, ["init"], { env });

  const outDir = fixtureDir("gdd-pkg-smoke-zip-");
  const zipPath = join(outDir, "GDD.zip");
  const packed = runController(controllerPath, copyRoot, ["package", "--output", zipPath, "--version", "1.0.0"], { env });
  assert.equal(packed.applied, true);
  assert.ok(existsSync(zipPath));

  const zipped = readZip(zipPath);
  const zippedNames = Object.keys(zipped);
  assert.ok(
    zippedNames.every((name) => name !== ".gdd-source.json" && !name.endsWith("/.gdd-source.json")),
    "packaged zip must not contain .gdd-source.json",
  );

  const tmpAdopter = fixtureDir("gdd-smoke-adopter-");
  initGitRepo(tmpAdopter, { "README.md": "# Smoke Adopter Repo\n" });

  const installed = runController(
    controllerPath,
    copyRoot,
    ["install", "--from", zipPath, "--target", tmpAdopter],
    { env },
  );
  assert.equal(installed.applied, true);
  assert.ok(!existsSync(join(tmpAdopter, ".gdd-source.json")));
  const adopterController = join(tmpAdopter, ".gdd-controller", "gdd.mjs");
  assert.ok(existsSync(adopterController));

  const adopterEnv = isolatedEnv(fixtureDir("gdd-smoke-adopter-home-"));
  const initialized = runController(adopterController, tmpAdopter, ["init"], { env: adopterEnv });
  assert.equal(initialized.applied, true);
  assert.ok(existsSync(join(tmpAdopter, ".gdd", "models.json")));

  const behaviors = runController(adopterController, tmpAdopter, ["behaviors"], { env: adopterEnv });
  assert.equal(behaviors.command, "behaviors");

  const idea = runController(
    adopterController,
    tmpAdopter,
    ["idea", "capture", "--title", "Smoke adopter workflow", "--need", "Verify packaged adopter CLI workflows run cleanly after --from install"],
    { env: adopterEnv },
  );
  assert.ok(idea.idea_id, `expected idea_id from idea capture: ${JSON.stringify(idea)}`);

  const plan = runController(
    adopterController,
    tmpAdopter,
    ["plan", "new", "--idea", idea.idea_id, "--name", "smoke-adopter-plan", "--concept", "Exercise plan drafting and specification in an installed adopter"],
    { env: adopterEnv },
  );
  assert.ok(plan.plan, `expected plan path from plan new: ${JSON.stringify(plan)}`);
  draftPlanSection(join(tmpAdopter, plan.plan), "Workflows", "1. Operator runs packaged CLI commands in an isolated adopter repository.");

  const specified = runController(
    adopterController,
    tmpAdopter,
    ["plan", "specify", "--plan", plan.plan],
    { env: adopterEnv },
  );
  assert.equal(specified.status_after ?? specified.plan_status ?? "Specifying", "Specifying");
  draftPlanSection(join(tmpAdopter, plan.plan), "Specifications", "### Acceptance criteria\n\n1. Preflight emits structured JSON checks.");

  const models = runController(
    adopterController,
    tmpAdopter,
    ["models", "resolve", "--role", "coder"],
    { env: adopterEnv },
  );
  assert.equal(models.command, "models resolve");
  assert.equal(models.role, "coder");

  const smokeGoal = runController(
    adopterController,
    tmpAdopter,
    [
      "goal", "start",
      "--from-plan", plan.plan,
      "--title", "Smoke preflight verification",
      "--outcome", "Preflight reports structured JSON checks in an isolated adopter repository",
      "--technical", "Exercise preflight JSON structure in an isolated adopter install",
      "--success", "Preflight outputs structured JSON gate checks without runtime errors",
      "--input-form", "none|Smoke test fixture exercises preflight JSON structure with no external inputs",
    ],
    { env: adopterEnv },
  );
  assert.ok(smokeGoal.goal_id, `expected goal_id from goal start: ${JSON.stringify(smokeGoal)}`);

  const status = runController(adopterController, tmpAdopter, ["status"], { env: adopterEnv });
  assert.equal(status.command, "status");
  assert.equal(status.goal_id, smokeGoal.goal_id);

  const preflight = runController(
    adopterController,
    tmpAdopter,
    ["preflight", "--goal", smokeGoal.goal_id, "--json"],
    { env: adopterEnv, allowFailure: true },
  );
  assert.equal(preflight.command, "preflight");
  assert.equal(preflight.goal_id, smokeGoal.goal_id);
  assert.ok(
    preflight.checks && typeof preflight.checks === "object" && !Array.isArray(preflight.checks),
    `expected structured checks object from preflight: ${JSON.stringify(preflight)}`,
  );

  // Import models.mjs directly from the installed adopter controller and verify
  // win32 git/bash resolution off Windows without throwing ReferenceError.
  const modelsMod = await import(pathToFileURL(join(tmpAdopter, ".gdd-controller", "lib", "models.mjs")).href);
  const syntheticWinFiles = new Set([
    "C:\\Tools\\bin\\git.exe",
    "C:\\Program Files\\Git\\cmd\\git.exe",
    "C:\\Program Files\\Git\\bin\\bash.exe",
  ]);
  const syntheticWinEnv = {
    PATH: "C:\\Tools\\bin;C:\\Program Files\\Git\\cmd",
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    ProgramFiles: "C:\\Program Files",
  };
  const isFile = (candidate) => syntheticWinFiles.has(candidate);
  assert.deepEqual(
    modelsMod.resolveWindowsCommand("git", syntheticWinEnv, { platform: "win32", isFile }),
    { file: "C:\\Tools\\bin\\git.exe", prefix: [] },
  );
  assert.equal(
    modelsMod.windowsBash(syntheticWinEnv, isFile),
    "C:\\Program Files\\Git\\bin\\bash.exe",
  );
});

// verifies: B-09631020
test("installed models.mjs resolves win32 git and bash wrappers against synthetic Windows PATH fixtures on any host OS", async () => {
  const modelsMod = await import(pathToFileURL(join(processRoot, "lib", "models.mjs")).href);
  const syntheticWinFiles = new Set([
    "D:\\DevTools\\Git\\cmd\\git.exe",
    "D:\\DevTools\\Git\\bin\\bash.exe",
  ]);
  const syntheticWinEnv = {
    Path: "D:\\DevTools\\Git\\cmd",
    PATHEXT: ".EXE;.CMD",
  };
  const isFile = (candidate) => syntheticWinFiles.has(candidate);
  assert.deepEqual(
    modelsMod.resolveWindowsCommand("git", syntheticWinEnv, { platform: "win32", isFile }),
    { file: "D:\\DevTools\\Git\\cmd\\git.exe", prefix: [] },
  );
  assert.equal(
    modelsMod.windowsBash(syntheticWinEnv, isFile),
    "D:\\DevTools\\Git\\bin\\bash.exe",
  );
});
