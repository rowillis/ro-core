// Process designer: Rodney Willis
// Tests for contract-derived generated doc surfaces in process_source checkouts
// and the reference-doc accuracy invariants under B-b04dbc21.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { processErrors } from "../lib/audit.mjs";
import { generateContract, readCheckedContract, contractIsCurrent } from "../lib/contract.mjs";
import { ControllerError } from "../lib/core.mjs";
import { splitDeclarations } from "../lib/declarations.mjs";
import * as surfaces from "../lib/surfaces.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";

const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const repoRoot = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
const README_REL = ".gdd-controller/README.md";
const CONTRACT_DOC_REL = ".gdd-controller/controller/command-contract.md";

function runGdd(root, args, procRoot = join(root, ".gdd-controller")) {
  const result = spawnSync(
    process.execPath,
    fixtureControllerArgs([join(procRoot, "gdd.mjs"), "--workspace", root, "--actor", "tester", ...args]),
    { cwd: root, encoding: "utf8" },
  );
  assert.ok(result.stdout, `no stdout from gdd ${args.join(" ")}: ${result.stderr}`);
  return { status: result.status, json: JSON.parse(result.stdout) };
}

function makeProcessSourceFixture(t) {
  const root = fixtureDir("gdd-doc-surfaces-ps-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tree = join(root, ".gdd-controller");
  cpSync(processRoot, tree, { recursive: true, filter: (src) => !src.includes("node_modules") });
  writeFileSync(join(root, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }) + "\n");
  assert.equal(runGdd(root, ["init"], tree).json.ok, true);
  assert.equal(runGdd(root, ["surfaces", "build"], tree).json.ok, true);
  return { root, tree };
}

function makeAdopterFixture(t) {
  const root = fixtureDir("gdd-doc-surfaces-adopter-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tree = join(root, ".gdd-controller");
  cpSync(processRoot, tree, { recursive: true, filter: (src) => !src.includes("node_modules") });
  assert.equal(runGdd(root, ["init"], tree).json.ok, true);
  return { root, tree };
}

function blockBetween(text, name) {
  const start = `<!-- gdd:generated:${name}:start -->`;
  const end = `<!-- gdd:generated:${name}:end -->`;
  const startIdx = text.indexOf(start);
  const endIdx = text.indexOf(end);
  assert.notEqual(startIdx, -1, `missing start marker ${start}`);
  assert.notEqual(endIdx, -1, `missing end marker ${end}`);
  assert.ok(endIdx > startIdx, `end marker before start marker for ${name}`);
  return text.slice(startIdx + start.length, endIdx);
}

// verifies: B-b04dbc21
test("live process_source passes surfaces check and contract parity with generated doc blocks matching live contract", () => {
  assert.equal(typeof surfaces.renderDocSurfaces, "function", "renderDocSurfaces is exported");
  assert.equal(typeof surfaces.docSurfaceDrift, "function", "docSurfaceDrift is exported");

  const contract = generateContract(processRoot);
  assert.equal(contractIsCurrent(readCheckedContract(processRoot), contract), true, "checked-in contract.json is current");

  const check = runGdd(repoRoot, ["surfaces", "check"], processRoot);
  assert.equal(check.status, 0, JSON.stringify(check.json));
  assert.equal(check.json.ok, true);
  assert.deepEqual(check.json.drift, []);
  assert.deepEqual(check.json.orphans, []);
  assert.deepEqual(check.json.nested, []);

  assert.deepEqual(surfaces.docSurfaceDrift(processRoot, repoRoot), []);
  const renderedDocs = surfaces.renderDocSurfaces(processRoot, repoRoot);
  assert.deepEqual(Object.keys(renderedDocs).sort(), [README_REL, CONTRACT_DOC_REL].sort());

  const readme = readFileSync(join(repoRoot, README_REL), "utf8");
  const countsBlock = blockBetween(readme, "process-counts");
  const commandCount = Object.keys(contract.commands).length;
  const approvedByCommands = Object.keys(contract.commands)
    .filter((name) => Object.hasOwn(contract.commands[name]?.flags || {}, "approved-by"))
    .sort();
  const schemaCount = Object.keys(contract.schemas).length;
  const globalFlagCount = Object.keys(contract.global_flags).length;
  const validatorCount = JSON.parse(readFileSync(join(processRoot, "validators/catalog.json"), "utf8")).validators.length;
  const interfaceCommandCount = surfaces.readCommands(processRoot).length;

  assert.ok(countsBlock.includes(String(validatorCount)), `process-counts lacks validator count ${validatorCount}`);
  assert.ok(countsBlock.includes(String(commandCount)), `process-counts lacks command count ${commandCount}`);
  assert.ok(countsBlock.includes(String(approvedByCommands.length)), `process-counts lacks approved-by count ${approvedByCommands.length}`);
  assert.ok(countsBlock.includes(String(schemaCount)), `process-counts lacks schema count ${schemaCount}`);
  assert.ok(countsBlock.includes(String(globalFlagCount)), `process-counts lacks global flag count ${globalFlagCount}`);
  assert.ok(countsBlock.includes(String(interfaceCommandCount)), `process-counts lacks interface command count ${interfaceCommandCount}`);
  assert.ok(countsBlock.includes("15"), "process-counts includes 15 constitution rules");

  const contractDoc = readFileSync(join(repoRoot, CONTRACT_DOC_REL), "utf8");
  const authorityBlock = blockBetween(contractDoc, "human-authority");
  assert.ok(authorityBlock.includes(String(approvedByCommands.length)), "human-authority shows live count");
  const listedAuthority = [...authorityBlock.matchAll(/^- `([^`]+)`$/gm)].map((m) => m[1]);
  assert.deepEqual(listedAuthority, approvedByCommands);

  const inventoryBlock = blockBetween(contractDoc, "command-inventory");
  assert.ok(inventoryBlock.includes(String(commandCount)), "command-inventory shows live command count");
  for (const cmdName of Object.keys(contract.commands).sort()) {
    assert.ok(inventoryBlock.includes(`\`${cmdName}\``), `command-inventory missing ${cmdName}`);
  }
});

// verifies: B-b04dbc21
test("surfaces build regenerates stale generated doc blocks while preserving surrounding prose and honoring --dry-run and CRLF", (t) => {
  const { root, tree } = makeProcessSourceFixture(t);
  const readmePath = join(root, README_REL);
  const contractPath = join(root, CONTRACT_DOC_REL);
  const sentinel = "Hand-written prose sentinel outside generated markers.";

  const readmeOriginal = readFileSync(readmePath, "utf8");
  const contractOriginal = readFileSync(contractPath, "utf8");
  writeFileSync(
    readmePath,
    `${readmeOriginal.replace(blockBetween(readmeOriginal, "process-counts"), "\nstale counts\n")}\n${sentinel}\n`,
  );
  writeFileSync(
    contractPath,
    `${contractOriginal.replace(blockBetween(contractOriginal, "command-inventory"), "\nstale commands\n")}\n${sentinel}\n`,
  );

  const drifted = runGdd(root, ["surfaces", "check"], tree);
  assert.equal(drifted.status, 1);
  assert.equal(drifted.json.ok, false);
  assert.equal(drifted.json.code, "surfaces_stale");
  assert.deepEqual(
    drifted.json.drift.map((d) => [d.path, d.reason]).sort((a, b) => a[0].localeCompare(b[0])),
    [[CONTRACT_DOC_REL, "stale"], [README_REL, "stale"]],
  );

  const auditErrors = processErrors(tree, root);
  assert.ok(auditErrors.some((msg) => msg.includes(README_REL) && msg.includes("stale")), auditErrors.join("\n"));
  assert.ok(auditErrors.some((msg) => msg.includes(CONTRACT_DOC_REL) && msg.includes("stale")), auditErrors.join("\n"));

  const dry = runGdd(root, ["surfaces", "build", "--dry-run"], tree);
  assert.equal(dry.status, 0, JSON.stringify(dry.json));
  assert.equal(dry.json.applied, false);
  assert.ok(dry.json.changed.includes(README_REL));
  assert.ok(dry.json.changed.includes(CONTRACT_DOC_REL));
  assert.ok(readFileSync(readmePath, "utf8").includes("stale counts"), "dry-run did not modify README");
  assert.ok(readFileSync(contractPath, "utf8").includes("stale commands"), "dry-run did not modify command-contract");

  const rebuilt = runGdd(root, ["surfaces", "build"], tree);
  assert.equal(rebuilt.status, 0, JSON.stringify(rebuilt.json));
  assert.equal(rebuilt.json.applied, true);
  assert.ok(rebuilt.json.changed.includes(README_REL));
  assert.ok(rebuilt.json.changed.includes(CONTRACT_DOC_REL));

  const readmeAfter = readFileSync(readmePath, "utf8");
  const contractAfter = readFileSync(contractPath, "utf8");
  assert.ok(readmeAfter.includes(sentinel), "surrounding prose preserved in README");
  assert.ok(contractAfter.includes(sentinel), "surrounding prose preserved in command-contract");
  assert.equal(readmeAfter.includes("stale counts"), false);
  assert.equal(contractAfter.includes("stale commands"), false);

  // CRLF line endings on doc surfaces do not count as drift.
  writeFileSync(readmePath, readmeAfter.replace(/\n/g, "\r\n"));
  writeFileSync(contractPath, contractAfter.replace(/\n/g, "\r\n"));
  const crlfCheck = runGdd(root, ["surfaces", "check"], tree);
  assert.equal(crlfCheck.status, 0, JSON.stringify(crlfCheck.json));
  assert.equal(crlfCheck.json.ok, true);
  assert.deepEqual(crlfCheck.json.drift, []);
});

// verifies: B-b04dbc21
test("adopter repositories skip doc surface generation and checks while nestedSurfaces remains untouched", (t) => {
  const { root, tree } = makeAdopterFixture(t);
  writeFileSync(join(root, README_REL), "custom adopter readme without markers\n");
  writeFileSync(join(root, CONTRACT_DOC_REL), "custom adopter contract without markers\n");

  assert.deepEqual(surfaces.renderDocSurfaces(tree, root), {});
  assert.deepEqual(surfaces.docSurfaceDrift(tree, root), []);
  assert.deepEqual(surfaces.nestedSurfaces(tree, root), []);

  const built = runGdd(root, ["surfaces", "build"], tree);
  assert.equal(built.status, 0, JSON.stringify(built.json));
  assert.equal(readFileSync(join(root, README_REL), "utf8"), "custom adopter readme without markers\n");
  assert.equal(readFileSync(join(root, CONTRACT_DOC_REL), "utf8"), "custom adopter contract without markers\n");

  const check = runGdd(root, ["surfaces", "check"], tree);
  assert.equal(check.status, 0, JSON.stringify(check.json));
  assert.equal(check.json.ok, true);
  assert.deepEqual(check.json.drift, []);
  assert.deepEqual(check.json.nested, []);
});

// verifies: B-b04dbc21
test("invalid, missing, duplicate, reversed, nested, and unrecognized doc markers fail closed", (t) => {
  const cases = [
    {
      label: "missing expected marker",
      file: README_REL,
      edit: () => "# No generated markers here\n",
      expectedReason: "marker_invalid",
    },
    {
      label: "unclosed start marker",
      file: README_REL,
      edit: () => "<!-- gdd:generated:process-counts:start -->\nunclosed\n",
      expectedReason: "marker_invalid",
    },
    {
      label: "reversed end before start",
      file: README_REL,
      edit: () => "<!-- gdd:generated:process-counts:end -->\n<!-- gdd:generated:process-counts:start -->\n",
      expectedReason: "marker_invalid",
    },
    {
      label: "duplicate marker pair",
      file: README_REL,
      edit: (text) => `${text}\n<!-- gdd:generated:process-counts:start -->\n<!-- gdd:generated:process-counts:end -->\n`,
      expectedReason: "marker_invalid",
    },
    {
      label: "nested markers",
      file: CONTRACT_DOC_REL,
      edit: () => [
        "<!-- gdd:generated:human-authority:start -->",
        "<!-- gdd:generated:command-inventory:start -->",
        "<!-- gdd:generated:command-inventory:end -->",
        "<!-- gdd:generated:human-authority:end -->",
        "",
      ].join("\n"),
      expectedReason: "marker_invalid",
    },
    {
      label: "unrecognized marker name",
      file: README_REL,
      edit: (text) => `${text}\n<!-- gdd:generated:unknown-block:start -->\n<!-- gdd:generated:unknown-block:end -->\n`,
      expectedReason: "marker_invalid",
    },
    {
      label: "malformed marker line",
      file: README_REL,
      edit: (text) => `${text}\n<!-- gdd:generated:process-counts:start --> trailing\n`,
      expectedReason: "marker_invalid",
    },
    {
      label: "missing doc file",
      file: README_REL,
      edit: null,
      expectedReason: "missing",
    },
  ];

  for (const scenario of cases) {
    const { root, tree } = makeProcessSourceFixture(t);
    const targetPath = join(root, scenario.file);
    const original = readFileSync(targetPath, "utf8");
    if (scenario.edit === null) rmSync(targetPath);
    else writeFileSync(targetPath, scenario.edit(original));

    assert.throws(
      () => surfaces.renderDocSurfaces(tree, root),
      (error) => error instanceof ControllerError && error.code === "doc_surface_marker_invalid",
      `${scenario.label}: renderDocSurfaces throws doc_surface_marker_invalid`,
    );

    const build = runGdd(root, ["surfaces", "build"], tree);
    assert.equal(build.status, 1, `${scenario.label}: build exits 1`);
    assert.equal(build.json.ok, false);
    assert.equal(build.json.code, "doc_surface_marker_invalid", scenario.label);
    if (scenario.edit === null) assert.equal(existsSync(targetPath), false, `${scenario.label}: build wrote nothing`);

    const drift = surfaces.docSurfaceDrift(tree, root);
    assert.deepEqual(drift, [{ path: scenario.file, reason: scenario.expectedReason }], scenario.label);

    const check = runGdd(root, ["surfaces", "check"], tree);
    assert.equal(check.status, 1, `${scenario.label}: check exits 1`);
    assert.equal(check.json.ok, false);
    assert.equal(check.json.code, "surfaces_stale", scenario.label);
    assert.ok(
      check.json.drift.some((d) => d.path === scenario.file && d.reason === scenario.expectedReason),
      `${scenario.label}: ${JSON.stringify(check.json.drift)}`,
    );
  }

  const surfacesSplit = splitDeclarations(readFileSync(join(processRoot, "lib/surfaces.mjs"), "utf8"), ".gdd-controller/lib/surfaces.mjs");
  for (const declName of ["binding DOC_SURFACE_SPECS", "binding DOC_MARKER_LINE", "binding DOC_MARKER_MENTION"]) {
    const decl = surfacesSplit.declarations.find((d) => d.name === declName);
    assert.ok(decl && Array.isArray(decl.governs) && decl.governs.includes("B-b04dbc21"), `${declName} must govern B-b04dbc21`);
  }
});

// verifies: B-b04dbc21
test("all four reference documents and both policy files reflect the live controller and 15-rule constitution", () => {
  const readme = readFileSync(join(repoRoot, README_REL), "utf8");
  assert.ok(readme.includes("<!-- governs: B-b04dbc21 -->"));
  assert.doesNotMatch(readme, /Thirteen executable/i);
  assert.doesNotMatch(readme, /7 idea-discovery|15 goal-execution/);
  assert.doesNotMatch(readme, /refine, and specify, then promote/);
  assert.match(readme, /idea-to-plan|plan-specify|plan-to-goal/);

  const promises = readFileSync(join(repoRoot, "docs/promises-and-guarantees.md"), "utf8");
  assert.ok(promises.includes("<!-- governs: B-b04dbc21 -->"));
  assert.doesNotMatch(promises, /twelve rules/i);
  assert.match(promises, /fifteen rules/i);
  assert.doesNotMatch(promises, /If the outcome, the criteria, the scope, or the non-goals need to change, the system stops and asks/);
  for (const rule of ["#1", "#2", "#3", "#4", "#5", "#6", "#7", "#8", "#9", "#10", "#11", "#12", "#13", "#14", "#15"]) {
    assert.ok(promises.includes(rule), `promises-and-guarantees.md missing ${rule}`);
  }

  const contractDoc = readFileSync(join(repoRoot, CONTRACT_DOC_REL), "utf8");
  assert.ok(contractDoc.includes("<!-- governs: B-b04dbc21 -->"));
  assert.doesNotMatch(contractDoc, /while WORK-0003\/WORK-0004 implement/);
  for (const cmd of [
    "plan prototype", "plan ready", "plan unready",
    "goal checkout", "goal land", "goal claim",
    "autonomy", "autonomy enable", "autonomy disable", "autonomy merge",
    "finding ignore", "decide propose", "decide resolve", "decide reassess",
    "area propose", "area confirm", "area rename", "area merge", "areas",
    "outcome propose", "outcome confirm", "outcome amend", "outcome reject",
    "outcome retire", "outcome show", "outcome seed", "outcome reconcile", "outcomes",
    "release land", "release cancel", "release status", "merge next",
    "goal preauthorize", "goal grant", "plan approve",
  ]) {
    assert.ok(contractDoc.includes(`\`${cmd}\``), `command-contract.md missing ${cmd}`);
  }

  const guide = readFileSync(join(repoRoot, ".gdd-controller/process-guide.md"), "utf8");
  assert.ok(guide.includes("<!-- governs: B-b04dbc21 -->"));
  assert.doesNotMatch(guide, /It is advisory: `goal close` never gates on it/);
  assert.doesNotMatch(guide, /`--group`, `--status`/);
  assert.match(guide, /behavior report-defect/);
  assert.match(guide, /behavior capture[^\n]*--defect/);
  assert.match(guide, /finding carry[^\n]*--to-behavior/);
  assert.match(guide, /`bugs`/);
  assert.match(guide, /`bug-bash`/);
  assert.match(guide, /gdd bug report/);
  assert.match(guide, /no_behavior_delta/);
  assert.match(guide, /behavior_overlap_unaddressed/);

  const modelPolicy = readFileSync(join(repoRoot, ".gdd-controller/controller/model-assignment-policy.md"), "utf8");
  assert.doesNotMatch(modelPolicy, /defeats constitution rule 6/);
  assert.match(modelPolicy, /defeats constitution rule 7/);

  const refinementPolicy = readFileSync(join(repoRoot, ".gdd-controller/controller/autonomous-behavior-refinement-policy.md"), "utf8");
  assert.doesNotMatch(refinementPolicy, /defeats constitution rule 6/);
  assert.match(refinementPolicy, /defeats constitution rule 7/);
});

function renderedCommandPaths(name) {
  return [
    `.gdd-controller/interfaces/commands/${name}.md`,
    ...surfaces.SURFACES.map((surface) => {
      if (surface.format === "skill") return `${surface.commands}/${name}/SKILL.md`;
      if (surface.format === "command") return `${surface.commands}/${name}.md`;
      return `${surface.commands}/${name}.prompt.md`;
    }),
  ];
}

// verifies: B-1024a138, B-01638939
test("every rendered ro-run surface includes upfront merge-authority menu, skip guard, prompt persistence, and tier-aware post-land steps", () => {
  for (const relPath of renderedCommandPaths("ro-run")) {
    const text = readFileSync(join(repoRoot, relPath), "utf8");
    assert.match(text, /Before creating worktrees or dispatching workers, inspect `\.\/gdd autonomy --goal <goal> --json`/, relPath);
    assert.match(text, /merge_authority\.scope_kind === "batch" \|\| merge_authority\.integration_branch !== "main"/, relPath);
    assert.match(text, /resolve `<REL-ID>` from `\.\/gdd releases --json`/, relPath);
    assert.match(text, /evaluate explicit prompt overrides before repo-wide `RMG-NNNN`/, relPath);
    assert.match(text, /Active merge authority:/, relPath);
    assert.match(text, /`RMG-NNNN`.*`SMG-NNNN`/s, relPath);
    assert.match(text, /persist that explicit choice FIRST via `\.\/gdd autonomy merge grant/, relPath);
    assert.match(text, /--remote` is valid only with `--tier push_main`/, relPath);
    assert.match(text, /do not guess a tier or fabricate `--approved-by`/, relPath);
    assert.ok(text.indexOf("1. **Explicit unambiguous starting-prompt tier") < text.indexOf("2. **Existing covering grant"), `${relPath} must check explicit prompt override before RMG-NNNN`);
    for (const tier of ["--tier manual", "--tier integration_only", "--tier local_main", "--tier push_main"]) {
      assert.ok(text.includes(tier), `${relPath} missing ${tier}`);
    }
    assert.match(text, /joining a release via `release create` \/ `release add-goal`/, relPath);
    assert.match(text, /`force_push: false`/, relPath);
    assert.match(text, /`allows_push_main` is `true`.*git push <remote> main.*autonomy merge complete-push --grant <SMG-NNNN> --commit <head>/s, relPath);
    assert.match(text, /never at `release verify` completion/, relPath);
    assert.match(text, /`allows_local_main` is `false`/, relPath);
  }

  const oneJob = readFileSync(join(repoRoot, "docs/one-job.md"), "utf8");
  assert.ok(oneJob.includes("<!-- governs: B-1024a138 -->"), "docs/one-job.md preserves B-1024a138");
});

// verifies: B-1024a138, B-01638939
test("adopter surfaces build propagates ro-run merge-authority instructions, live autonomy --goal/--release detects batch membership and overrides RMG-NNNN, and autonomy merge refuses unrecognized forms", (t) => {
  const { root, tree } = makeAdopterFixture(t);
  const built = runGdd(root, ["surfaces", "build"], tree);
  assert.equal(built.status, 0, JSON.stringify(built.json));
  assert.equal(runGdd(root, ["surfaces", "check"], tree).json.ok, true);

  for (const relPath of [
    ".claude/skills/ro-run/SKILL.md",
    ".claude/commands/ro-run.md",
    ".github/prompts/ro-run.prompt.md",
    ".agents/skills/ro-run/SKILL.md",
  ]) {
    const content = readFileSync(join(root, relPath), "utf8");
    assert.match(content, /Upfront merge and push authority/, relPath);
    assert.match(content, /autonomy merge grant/, relPath);
  }

  // Closed-set choice/flag rejections (Rule 17) leave .gdd/autonomy.json untouched.
  const autonomyFile = join(root, ".gdd/autonomy.json");
  assert.equal(existsSync(autonomyFile), false);
  for (const badArgs of [
    ["autonomy", "merge", "unknown-subaction", "--approved-by", "Pat"],
    ["autonomy", "merge", "enable", "--tier", "local_main", "--approved-by", "Pat"],
    ["autonomy", "merge", "grant", "--goal", "GOAL-1", "--tier", "force_push", "--approved-by", "Pat"],
    ["autonomy", "merge", "grant", "--goal", "GOAL-1", "--tier", "integration_only", "--approved-by", "Pat"],
    ["autonomy", "merge", "grant", "--goal", "GOAL-1", "--tier", "local_main", "--remote", "origin", "--approved-by", "Pat"],
  ]) {
    const res = runGdd(root, badArgs, tree);
    assert.equal(res.status, 1, badArgs.join(" "));
    assert.equal(res.json.code, "invalid_value", `${badArgs.join(" ")}: ${JSON.stringify(res.json)}`);
  }
  assert.equal(existsSync(autonomyFile), false);

  // Live batch-membership detection and RMG-NNNN override behavior matching goal-run/release-run instructions.
  const git = (...args) => {
    const res = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
    assert.equal(res.status, 0, `git ${args.join(" ")}: ${res.stderr}`);
    return res.stdout.trim();
  };
  git("init", "-qb", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  const remote = fixtureDir("gdd-doc-surfaces-remote-");
  t.after(() => rmSync(remote, { recursive: true, force: true }));
  git("init", "--bare", "-qb", "main", remote);
  git("remote", "add", "origin", remote);
  git("add", ".");
  git("commit", "-qm", "init");

  const standalone = runGdd(root, ["goal", "start", "--title", "Standalone work", "--outcome", "Standalone works", "--success", "Works", "--legacy-source", "fixture-s", "--approved-by", "Pat"], tree);
  assert.equal(standalone.status, 0, JSON.stringify(standalone.json));
  const standaloneId = standalone.json.goal_id;

  const member = runGdd(root, ["goal", "start", "--title", "Batch member", "--outcome", "Member works", "--success", "Works", "--legacy-source", "fixture-m", "--approved-by", "Pat"], tree);
  assert.equal(member.status, 0, JSON.stringify(member.json));
  const memberId = member.json.goal_id;

  const batch = runGdd(root, ["release", "create", "--name", "Authority batch", "--kind", "batch", "--goal", memberId], tree);
  assert.equal(batch.status, 0, JSON.stringify(batch.json));
  const batchId = batch.json.release_id;

  // Before any grant: autonomy --goal <member> reports scope_kind === "goal" and integration_branch !== "main".
  const memberAuthBefore = runGdd(root, ["autonomy", "--goal", memberId], tree);
  assert.equal(memberAuthBefore.json.merge_authority.source, "none");
  assert.equal(memberAuthBefore.json.merge_authority.scope_kind, "goal");
  assert.notEqual(memberAuthBefore.json.merge_authority.integration_branch, "main");
  assert.equal(memberAuthBefore.json.merge_authority.integration_branch, `release/${batchId.toLowerCase()}`);

  const releasesList = runGdd(root, ["releases"], tree);
  const owning = releasesList.json.releases.find((r) => !["deployed", "cancelled", "joined"].includes(r.status) && (r.goals || []).includes(memberId));
  assert.equal(owning?.id, batchId);

  // Granting on --goal for a release member refuses invalid_value; granting on --release succeeds.
  assert.equal(runGdd(root, ["autonomy", "merge", "grant", "--goal", memberId, "--tier", "local_main", "--approved-by", "Pat"], tree).json.code, "invalid_value");

  // With repo-wide RMG-0001 enabled, explicit prompt tiers (push_main / integration_only / manual) can still be persisted and override RMG-0001.
  assert.equal(runGdd(root, ["autonomy", "merge", "enable", "--approved-by", "Pat"], tree).json.ok, true);
  const rmgOnly = runGdd(root, ["autonomy", "--goal", standaloneId], tree);
  assert.equal(rmgOnly.json.merge_authority.source, "repository");
  assert.equal(rmgOnly.json.merge_authority.allows_push_main, false);

  const pushOverride = runGdd(root, ["autonomy", "merge", "grant", "--goal", standaloneId, "--tier", "push_main", "--approved-by", "Pat"], tree);
  assert.equal(pushOverride.json.ok, true, JSON.stringify(pushOverride.json));
  assert.equal(runGdd(root, ["autonomy", "--goal", standaloneId], tree).json.merge_authority.allows_push_main, true);

  const manualNarrow = runGdd(root, ["autonomy", "merge", "grant", "--goal", standaloneId, "--tier", "manual", "--approved-by", "Pat"], tree);
  assert.equal(manualNarrow.json.ok, true, JSON.stringify(manualNarrow.json));
  const narrowed = runGdd(root, ["autonomy", "--goal", standaloneId], tree).json.merge_authority;
  assert.equal(narrowed.source, "goal_scoped");
  assert.equal(narrowed.allows_local_main, false);

  const batchInt = runGdd(root, ["autonomy", "merge", "grant", "--release", batchId, "--tier", "integration_only", "--approved-by", "Pat"], tree);
  assert.equal(batchInt.json.ok, true, JSON.stringify(batchInt.json));
  const batchAuth = runGdd(root, ["autonomy", "--goal", memberId], tree).json.merge_authority;
  assert.equal(batchAuth.scope_kind, "batch");
  assert.equal(batchAuth.source, "batch_scoped");
  assert.equal(batchAuth.allows_integration_merge, true);
  assert.equal(batchAuth.allows_local_main, false);
});

// verifies: B-01638939, B-399112e4
test("ro-run source and all rendered client surfaces document same-HEAD test all reuse alongside pre_verify and process gates", () => {
  const sourcePath = join(processRoot, "interfaces/commands/ro-run.md");
  const source = readFileSync(sourcePath, "utf8");
  const targets = [
    source,
    ...surfaces.readCommands(processRoot).length ? [
      ".claude/skills/ro-run/SKILL.md",
      ".claude/commands/ro-run.md",
      ".codex/skills/ro-run/SKILL.md",
      ".pi/skills/ro-run/SKILL.md",
      ".github/prompts/ro-run.prompt.md",
      ".grok/skills/ro-run/SKILL.md",
      ".agents/skills/ro-run/SKILL.md",
    ].map((relPath) => readFileSync(join(repoRoot, relPath), "utf8")) : [],
  ];
  for (const text of targets) {
    assert.match(text, /pre_verify/);
    assert.match(text, /reused_from/);
    assert.match(text, /gdd test all/);
    assert.match(text, /surfaces check/);
    assert.match(text, /scope_fingerprint/);
    assert.match(text, /Merge main and land every member first/);
    assert.doesNotMatch(text, /--(?:full-run|ci-run|ci-commit|ci-verdict)\b/);
  }
});

// verifies: B-01638939
test("ro-run source and all rendered client surfaces document hybrid single-owner and release-repair failure routing", () => {
  const sourcePath = join(processRoot, "interfaces/commands/ro-run.md");
  const source = readFileSync(sourcePath, "utf8");
  const targets = [
    source,
    ...[
      ".claude/skills/ro-run/SKILL.md",
      ".claude/commands/ro-run.md",
      ".codex/skills/ro-run/SKILL.md",
      ".pi/skills/ro-run/SKILL.md",
      ".github/prompts/ro-run.prompt.md",
      ".grok/skills/ro-run/SKILL.md",
      ".agents/skills/ro-run/SKILL.md",
    ].map((relPath) => readFileSync(join(repoRoot, relPath), "utf8")),
  ];
  for (const text of targets) {
    assert.match(text, /hybrid single-owner and release-repair routing/i);
    assert.match(text, /repair_goal/);
    assert.match(text, /attribution_notes/);
    assert.match(text, /reverts cleanly to `planned`/);
    assert.match(text, /`complete` batch retains `complete`/);
    assert.doesNotMatch(text, /reopen each satisfied member that reached the failing behavior/);
  }
});
