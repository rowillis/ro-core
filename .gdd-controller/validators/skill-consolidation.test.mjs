// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SURFACES,
  AGENT_SURFACES,
  INSTRUCTION_LIMIT_BYTES,
  executeRetiredSkillPrune,
  parseRetiredSkillsManifest,
  planRetiredSkillPrune,
  readRetiredSkills,
  renderSurfaces,
  retiredSkillsFromBundle,
} from "../lib/surfaces.mjs";
import { PROCESS_DESIGNER_COMMENT_MD, PROCESS_DESIGNER_COMMENT_YAML } from "../lib/attribution.mjs";
import { assembleBundle } from "../lib/bundle.mjs";
import { writeZip } from "../lib/zip.mjs";

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const cli = join(processRoot, "gdd.mjs");
const EXPECTED_RO = ["ro", "ro-bug", "ro-goal", "ro-idea", "ro-plan", "ro-prototype", "ro-run"];

function runCli(args, cwd = repoRoot) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
}

function makeTempProcessCopy(prefix = "sc-proc-") {
  const dir = fixtureDir(prefix);
  const proc = join(dir, ".gdd-controller");
  cpSync(processRoot, proc, {
    recursive: true,
    filter: (src) => !src.includes(`${join(processRoot, "validators")}`),
  });
  rmSync(join(proc, "manifests/retired-skills.json"), { force: true });
  writeFileSync(join(dir, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }) + "\n");
  return { dir, proc };
}

// verifies: B-3a00dac8
// verifies: B-153481e4
// verifies: B-1fb6fe19
// verifies: B-be873c7f
test("SC-0001 renders exact 7 ro-* command skills across SURFACES with preserved gdd-ui-prototyper and clean surfaces check", () => {
  const rendered = renderSurfaces(processRoot, repoRoot);
  const actualCmdNames = readdirSync(join(processRoot, "interfaces/commands"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(/\.md$/, ""))
    .sort();
  assert.deepEqual(actualCmdNames, EXPECTED_RO);

  for (const surface of SURFACES) {
    const dir = join(repoRoot, surface.commands);
    assert.ok(existsSync(dir), `missing surface dir: ${surface.commands}`);
    const entries = readdirSync(dir).sort();
    const isAgentSurface = AGENT_SURFACES.some((a) => a.path("agent").startsWith(`${surface.commands}/`));
    const expectedCount = isAgentSurface ? 8 : 7;
    assert.equal(entries.length, expectedCount, `${surface.commands}: expected ${expectedCount}, got ${entries.join(", ")}`);
    if (isAgentSurface) assert.ok(entries.includes("gdd-ui-prototyper"), `${surface.commands} missing gdd-ui-prototyper`);
  }

  for (const ro of EXPECTED_RO) {
    assert.ok(`.claude/skills/${ro}/SKILL.md` in rendered);
    assert.ok(`.claude/commands/${ro}.md` in rendered);
    assert.ok(`.codex/skills/${ro}/SKILL.md` in rendered);
    assert.ok(`.codex/skills/${ro}/agents/openai.yaml` in rendered);
    assert.ok(`.pi/skills/${ro}/SKILL.md` in rendered);
    assert.ok(`.grok/skills/${ro}/SKILL.md` in rendered);
    assert.ok(`.agents/skills/${ro}/SKILL.md` in rendered);
    assert.ok(`.github/prompts/${ro}.prompt.md` in rendered);
  }

  const res = runCli(["surfaces", "check", "--json"]);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.drift, []);
  assert.deepEqual(parsed.orphans, []);
  assert.deepEqual(parsed.nested, []);
});

// verifies: B-3a00dac8
// verifies: B-65cb75dd
// verifies: B-be873c7f
test("SC-0002 keeps combined ro-* SKILL.md YAML frontmatter <= 3500 bytes per surface and instructions <= 12 KiB in both repo kinds", () => {
  const adopterRoot = fixtureDir("sc-adopter-");
  for (const [kind, rendered] of [
    ["process_source", renderSurfaces(processRoot, repoRoot)],
    ["adopter", renderSurfaces(processRoot, adopterRoot)],
  ]) {
    for (const instr of ["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md"]) {
      const bytes = Buffer.byteLength(rendered[instr], "utf8");
      assert.ok(bytes <= INSTRUCTION_LIMIT_BYTES, `${kind} ${instr} is ${bytes} bytes (> ${INSTRUCTION_LIMIT_BYTES})`);
    }
    const skillDirs = SURFACES.filter((s) => s.format === "skill").map((s) => s.commands);
    for (const dir of skillDirs) {
      let total = 0;
      for (const ro of EXPECTED_RO) {
        const text = rendered[`${dir}/${ro}/SKILL.md`];
        const match = /^---\n[\s\S]*?\n---/.exec(text);
        assert.ok(match, `missing YAML frontmatter in ${dir}/${ro}/SKILL.md`);
        total += Buffer.byteLength(match[0], "utf8");
      }
      assert.ok(total <= 3500, `${kind} ${dir} frontmatter bytes=${total} (> 3500)`);
    }
  }
});

// verifies: B-3a00dac8
test("SC-0003 surfaces build prunes retired managed files bottom-up, preserves unmanaged files, and supports --dry-run", () => {
  const { dir, proc } = makeTempProcessCopy("sc-prune-sb-");
  writeFileSync(
    join(proc, "manifests/retired-skills.json"),
    JSON.stringify({ schema_version: "1.0", retired: ["goal-close", "goal-status"] }) + "\n",
  );

  // Managed retired entries across skill + openai.yaml + slash command + prompt
  mkdirSync(join(dir, ".claude/skills/goal-close/agents"), { recursive: true });
  writeFileSync(join(dir, ".claude/skills/goal-close/SKILL.md"), `${PROCESS_DESIGNER_COMMENT_MD}\n# old\n`);
  writeFileSync(join(dir, ".claude/skills/goal-close/agents/openai.yaml"), `${PROCESS_DESIGNER_COMMENT_YAML}\ninterface: {}\n`);
  mkdirSync(join(dir, ".claude/commands"), { recursive: true });
  writeFileSync(join(dir, ".claude/commands/goal-close.md"), `${PROCESS_DESIGNER_COMMENT_MD}\n# old\n`);
  mkdirSync(join(dir, ".github/prompts"), { recursive: true });
  writeFileSync(join(dir, ".github/prompts/goal-close.prompt.md"), `${PROCESS_DESIGNER_COMMENT_MD}\n# old\n`);

  // Unmanaged user file matching retired slug without designer marker
  mkdirSync(join(dir, ".codex/skills/goal-status"), { recursive: true });
  writeFileSync(join(dir, ".codex/skills/goal-status/SKILL.md"), "---\nname: goal-status\n---\n# Custom user skill\n");

  const dry = runCli(["surfaces", "build", "--workspace", dir, "--process-root", proc, "--actor", "codex", "--dry-run", "--json"], dir);
  assert.equal(dry.status, 0, dry.stderr || dry.stdout);
  const dryJson = JSON.parse(dry.stdout);
  assert.equal(dryJson.applied, false);
  assert.ok(dryJson.pruned.includes(".claude/skills/goal-close/SKILL.md"));
  assert.ok(dryJson.pruned.includes(".claude/skills/goal-close/agents/openai.yaml"));
  assert.ok(dryJson.pruned.includes(".claude/commands/goal-close.md"));
  assert.ok(dryJson.pruned.includes(".github/prompts/goal-close.prompt.md"));
  assert.deepEqual(dryJson.skipped_unmanaged, [".codex/skills/goal-status/SKILL.md"]);
  assert.ok(existsSync(join(dir, ".claude/skills/goal-close/SKILL.md")));

  const real = runCli(["surfaces", "build", "--workspace", dir, "--process-root", proc, "--actor", "codex", "--json"], dir);
  assert.equal(real.status, 0, real.stderr || real.stdout);
  const realJson = JSON.parse(real.stdout);
  assert.deepEqual(realJson.pruned, dryJson.pruned);
  assert.deepEqual(realJson.skipped_unmanaged, dryJson.skipped_unmanaged);
  assert.equal(existsSync(join(dir, ".claude/skills/goal-close")), false);
  assert.equal(existsSync(join(dir, ".claude/commands/goal-close.md")), false);
  assert.equal(existsSync(join(dir, ".github/prompts/goal-close.prompt.md")), false);
  assert.ok(existsSync(join(dir, ".codex/skills/goal-status/SKILL.md")));
});

// verifies: B-3a00dac8
// verifies: B-ca9c9884
// verifies: B-c3ba458b
test("SC-0003 install --from GDD.zip prunes retired skills using the archive manifest and refuses symlinks before any write or delete", () => {
  const target = fixtureDir("sc-install-zip-");
  const zipDir = fixtureDir("sc-zip-src-");
  const zipPath = join(zipDir, "GDD.zip");
  const bundleFiles = assembleBundle(processRoot);
  // Prefix entries with ./ to also verify leading ./ normalization in retiredSkillsFromBundle
  const prefixed = {};
  for (const [k, v] of Object.entries(bundleFiles)) prefixed[`./${k}`] = v;
  writeZip(zipPath, prefixed);

  // Pre-populate legacy retired managed file and custom unmanaged file in target
  mkdirSync(join(target, ".codex/skills/goal-close/agents"), { recursive: true });
  writeFileSync(join(target, ".codex/skills/goal-close/SKILL.md"), `${PROCESS_DESIGNER_COMMENT_MD}\n# old\n`);
  writeFileSync(join(target, ".codex/skills/goal-close/agents/openai.yaml"), `${PROCESS_DESIGNER_COMMENT_YAML}\ninterface: {}\n`);
  mkdirSync(join(target, ".pi/skills/queue"), { recursive: true });
  writeFileSync(join(target, ".pi/skills/queue/SKILL.md"), "# User custom queue skill\n");

  const dry = runCli(["install", "--target", target, "--from", zipPath, "--actor", "codex", "--dry-run", "--json"]);
  assert.equal(dry.status, 0, dry.stderr || dry.stdout);
  const dryJson = JSON.parse(dry.stdout);
  assert.equal(dryJson.applied, false);
  assert.ok(dryJson.pruned.includes(".codex/skills/goal-close/SKILL.md"));
  assert.ok(dryJson.pruned.includes(".codex/skills/goal-close/agents/openai.yaml"));
  assert.deepEqual(dryJson.skipped_unmanaged, [".pi/skills/queue/SKILL.md"]);
  assert.ok(existsSync(join(target, ".codex/skills/goal-close/SKILL.md")));

  const applied = runCli(["install", "--target", target, "--from", zipPath, "--actor", "codex", "--json"]);
  assert.equal(applied.status, 0, applied.stderr || applied.stdout);
  const appliedJson = JSON.parse(applied.stdout);
  assert.deepEqual(appliedJson.pruned, dryJson.pruned);
  assert.deepEqual(appliedJson.skipped_unmanaged, [".pi/skills/queue/SKILL.md"]);
  assert.equal(existsSync(join(target, ".codex/skills/goal-close")), false);
  assert.ok(existsSync(join(target, ".pi/skills/queue/SKILL.md")));

  // Symlink containment check in surfaces build (path_escape) & install (unsafe_archive_path) before mutations
  const escapeOutside = fixtureDir("sc-outside-");
  writeFileSync(join(escapeOutside, "SKILL.md"), `${PROCESS_DESIGNER_COMMENT_MD}\nkeep\n`);
  const symTarget = fixtureDir("sc-sym-install-");
  mkdirSync(join(symTarget, ".claude/skills"), { recursive: true });
  symlinkSync(escapeOutside, join(symTarget, ".claude/skills/goal-close"), process.platform === "win32" ? "junction" : "dir");

  const instRefused = runCli(["install", "--target", symTarget, "--from", zipPath, "--actor", "codex", "--json"]);
  assert.notEqual(instRefused.status, 0);
  const instErr = JSON.parse(instRefused.stdout);
  assert.equal(instErr.code, "unsafe_archive_path");
  assert.equal(existsSync(join(symTarget, "CLAUDE.md")), false, "install must not write before prune symlink check");
  assert.ok(existsSync(join(escapeOutside, "SKILL.md")));

  const sbProc = makeTempProcessCopy("sc-sym-sb-");
  writeFileSync(join(sbProc.proc, "manifests/retired-skills.json"), JSON.stringify({ schema_version: "1.0", retired: ["goal-close"] }));
  mkdirSync(join(sbProc.dir, ".claude/skills"), { recursive: true });
  symlinkSync(escapeOutside, join(sbProc.dir, ".claude/skills/goal-close"), process.platform === "win32" ? "junction" : "dir");
  const sbRefused = runCli(["surfaces", "build", "--workspace", sbProc.dir, "--process-root", sbProc.proc, "--actor", "codex", "--json"], sbProc.dir);
  assert.notEqual(sbRefused.status, 0);
  assert.equal(JSON.parse(sbRefused.stdout).code, "path_escape");
  assert.equal(existsSync(join(sbProc.dir, "CLAUDE.md")), false);
  assert.ok(existsSync(join(escapeOutside, "SKILL.md")));

  // Direct lexical escape & unrecognized refusalCode check (Rule 17)
  const badPlanRoot = fixtureDir("sc-lex-");
  assert.throws(() => parseRetiredSkillsManifest(JSON.stringify({ schema_version: "1.0", retired: ["../evil"] })), (e) => e.code === "retired_skills_invalid");
  assert.throws(() => planRetiredSkillPrune(badPlanRoot, [], "bogus_code"), (e) => e.code === "invalid_value");
  assert.deepEqual(executeRetiredSkillPrune(badPlanRoot, planRetiredSkillPrune(badPlanRoot, []), { dryRun: false }), { pruned: [], skipped_unmanaged: [] });
});

// verifies: B-3a00dac8
test("SC-0004 rejects all malformed retired-skills.json variants with retired_skills_invalid and handles empty/absent as no-op", () => {
  const activeCommands = [...EXPECTED_RO];
  const activeAgents = ["gdd-ui-prototyper"];
  const badPayloads = [
    "{not json",
    "[]",
    '"str"',
    JSON.stringify({ schema_version: "2.0", retired: [] }),
    JSON.stringify({ schema_version: "1.0", retired: [], extra: true }),
    JSON.stringify({ schema_version: "1.0", retired: "goal-close" }),
    JSON.stringify({ schema_version: "1.0", retired: ["dup", "dup"] }),
    JSON.stringify({ schema_version: "1.0", retired: ["a/b"] }),
    JSON.stringify({ schema_version: "1.0", retired: [".."] }),
    JSON.stringify({ schema_version: "1.0", retired: ["Bad_Slug"] }),
    JSON.stringify({ schema_version: "1.0", retired: ["ro-run"] }),
    JSON.stringify({ schema_version: "1.0", retired: ["gdd-ui-prototyper"] }),
  ];
  for (const raw of badPayloads) {
    assert.throws(
      () => parseRetiredSkillsManifest(raw, { activeCommands, activeAgents }),
      (err) => err?.code === "retired_skills_invalid",
      `expected retired_skills_invalid for: ${raw}`,
    );
  }

  // Archive map collision check
  assert.throws(
    () =>
      retiredSkillsFromBundle({
        ".gdd-controller/manifests/retired-skills.json": Buffer.from(JSON.stringify({ schema_version: "1.0", retired: ["ro"] })),
        ".gdd-controller/interfaces/commands/ro.md": Buffer.from("---\nname: ro\n---\n# ro\n"),
      }),
    (err) => err?.code === "retired_skills_invalid",
  );

  // Directory instead of file at manifests/retired-skills.json refuses cleanly
  const { dir: badDir, proc: badProc } = makeTempProcessCopy("sc-dir-manifest-");
  mkdirSync(join(badProc, "manifests/retired-skills.json"), { recursive: true });
  assert.throws(() => readRetiredSkills(badProc, { activeCommands, activeAgents }), (err) => err?.code === "retired_skills_invalid");
  const badRes = runCli(["surfaces", "build", "--workspace", badDir, "--process-root", badProc, "--actor", "codex", "--json"], badDir);
  assert.notEqual(badRes.status, 0);
  assert.equal(JSON.parse(badRes.stdout).code, "retired_skills_invalid");

  // Absent manifest -> no-op
  const absent = makeTempProcessCopy("sc-absent-manifest-");
  const absentRes = runCli(["surfaces", "build", "--workspace", absent.dir, "--process-root", absent.proc, "--actor", "codex", "--json"], absent.dir);
  assert.equal(absentRes.status, 0, absentRes.stderr || absentRes.stdout);
  assert.deepEqual(JSON.parse(absentRes.stdout).pruned, []);

  // Empty array manifest -> no-op
  writeFileSync(join(absent.proc, "manifests/retired-skills.json"), JSON.stringify({ schema_version: "1.0", retired: [] }));
  const emptyRes = runCli(["surfaces", "build", "--workspace", absent.dir, "--process-root", absent.proc, "--actor", "codex", "--json"], absent.dir);
  assert.equal(emptyRes.status, 0, emptyRes.stderr || emptyRes.stdout);
  assert.deepEqual(JSON.parse(emptyRes.stdout).pruned, []);
});

// verifies: B-782a46ed
// verifies: B-cfd0fe0a
// verifies: B-a7973e2a
test("SC-0005 & SC-0006 active behaviors hold valid targets, /ro names core commands, and instructions direct /ro-run to procedure docs", () => {
  const retired = new Set(JSON.parse(readFileSync(join(processRoot, "manifests/retired-skills.json"), "utf8")).retired);
  for (const file of readdirSync(join(repoRoot, ".gdd/behaviors"))) {
    if (!file.endsWith(".json")) continue;
    const b = JSON.parse(readFileSync(join(repoRoot, ".gdd/behaviors", file), "utf8"));
    if (b.status !== "active") continue;
    for (const p of b.applies_to || []) {
      assert.equal(p.startsWith(".gdd-controller/interfaces/commands/") && retired.has(p.split("/").pop().replace(/\.md$/, "")), false, `${b.id} still points to retired path ${p}`);
    }
  }

  const roSkill = readFileSync(join(repoRoot, ".claude/skills/ro/SKILL.md"), "utf8");
  for (const required of ["./gdd status", "./gdd next --json", "./gdd queue", "./gdd <cmd> --help", "./gdd app"]) {
    assert.ok(roSkill.includes(required), `.claude/skills/ro/SKILL.md missing ${required}`);
  }

  for (const docPath of ["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md"]) {
    const content = readFileSync(join(repoRoot, docPath), "utf8");
    assert.ok(content.includes("/ro-run"), `${docPath} missing /ro-run`);
    assert.ok(content.includes(".gdd-controller/controller/close-procedure.md"), `${docPath} missing close-procedure.md`);
    assert.ok(content.includes(".gdd-controller/controller/behavior-capture-guide.md"), `${docPath} missing behavior-capture-guide.md`);
    assert.ok(content.includes(".gdd-controller/controller/certification-procedure.md"), `${docPath} missing certification-procedure.md`);
    for (const deletedName of ["/goal-run", "/goal-close", "/handoff", "/certify-run", "/bug-bash", "/bug-report", "`handoff`", "`goal-run`", "`goal-close`"]) {
      assert.equal(content.includes(deletedName), false, `${docPath} still references retired skill ${deletedName}`);
    }
  }
});

// verifies: B-8c075ca2
// verifies: B-fe7b3bb3
test("Input form 3 refuses malformed double-quoted frontmatter and unpaired surrogates", () => {
  const { proc } = makeTempProcessCopy("sc-frontmatter-");
  writeFileSync(
    join(proc, "interfaces/commands/ro.md"),
    '---\nname: ro\ndescription: "unterminated\nsummary: bad\n---\n# ro\n',
  );
  assert.throws(() => renderSurfaces(proc), (err) => err?.code === "frontmatter_unreadable");

  writeFileSync(
    join(proc, "interfaces/commands/ro.md"),
    '---\nname: ro\ndescription: "Bad surrogate \\uD800"\nsummary: bad\n---\n# ro\n',
  );
  assert.throws(() => renderSurfaces(proc), (err) => err?.code === "frontmatter_unencodable");
});

// verifies: B-46097f8e, B-6a727fff, B-6b537e2e, B-b1369d3a
test("SC-0006 & SC-0005 /ro carries read views, dashboard peel formatting, table layout, and status styling", () => {
  const roDoc = readFileSync(join(processRoot, "interfaces/commands/ro.md"), "utf8");
  for (const required of [
    "./gdd goals", "./gdd ideas", "./gdd plans", "./gdd status", "./gdd next --json", "./gdd queue", "./gdd app",
    "./gdd dashboard", "IDEA:", "-> PLAN:", "&nbsp;&nbsp;&nbsp;-> ", "Work item", "Horizon", "Status",
    "Not Started", "In Progress", "Code Complete", "In Testing", "Verified", "Blocked",
    "bold", "plain text",
  ]) {
    assert.ok(roDoc.includes(required), `ro.md missing ${required}`);
  }
});

// verifies: B-204a47aa, B-57516520, B-6d4485b3, B-b3822358, B-bfeb6791, B-ffdf0ae3
test("SC-0005 relocated controller procedures and ro-run/ro-goal preserve capture, close, review, and root rules", () => {
  const cap = readFileSync(join(processRoot, "controller/behavior-capture-guide.md"), "utf8");
  assert.match(cap, /--defect-report/);
  assert.match(cap, /no_defect/);
  assert.match(cap, /reported_by/);
  assert.match(cap, /--from-plan/);

  const roGoal = readFileSync(join(processRoot, "interfaces/commands/ro-goal.md"), "utf8");
  assert.match(roGoal, /missing_root/);
  assert.match(roGoal, /--from-plan/);
  assert.match(roGoal, /--from-defect/);
  assert.match(roGoal, /--legacy-source/);

  const roRun = readFileSync(join(processRoot, "interfaces/commands/ro-run.md"), "utf8");
  assert.match(roRun, /finding resolve/);
  assert.match(roRun, /finding ignore/);
  assert.match(roRun, /how-to-test\.md/);
  assert.match(roRun, /remaining-work\.md/);

  const closeProc = readFileSync(join(processRoot, "controller/close-procedure.md"), "utf8");
  assert.match(closeProc, /Satisfaction-report sources and companion templates/);
  assert.match(closeProc, /How to test template/);
  assert.match(closeProc, /Remaining-work template/);

  const certProc = readFileSync(join(processRoot, "controller/certification-procedure.md"), "utf8");
  assert.match(certProc, /gdd-certification\/1/);
  assert.match(certProc, /--correct-report/);
});
