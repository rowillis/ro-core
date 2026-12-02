// Process designer: Rodney Willis
// The bundle identity and the machine-readable contract: the checked-in
// contract is held to the code, the bump rule refuses an under-stated
// version, and `gdd version` reports the identity in both repository kinds.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  CONTRACT_PATH, RELEASE_PATH, assertSemver, bumpBetween, checkReleaseVersion, contentDigest, diffContracts,
  generateContract, readCheckedContract, requiredBump,
} from "../lib/contract.mjs";
import { ControllerError, stable } from "../lib/core.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { readZip } from "../lib/zip.mjs";
import { fileURLToPath } from "node:url";

const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const controller = join(processRoot, "gdd.mjs");

function run(script, workspace, args) {
  const result = spawnSync(process.execPath, [script, "--workspace", workspace, "--actor", "tester", ...args], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from ${args.join(" ")}: ${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function processSourceWorkspace() {
  const root = fixtureDir("gdd-contract-");
  run(controller, root, ["init"]);
  writeFileSync(join(root, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  return root;
}

/** A throwaway copy of the process tree, so a test can break it. */
function processTreeCopy() {
  const copy = join(fixtureDir("gdd-contract-tree-"), ".gdd-controller");
  cpSync(processRoot, copy, { recursive: true });
  return copy;
}

function refusal(code) {
  return (error) => error instanceof ControllerError && error.code === code;
}

// verifies: B-6d9a97d6
test("the checked-in contract equals the contract generated from the code, and matches its schema", () => {
  const generated = generateContract(processRoot);
  const checked = readCheckedContract(processRoot);
  assert.ok(checked, `${CONTRACT_PATH} is missing`);
  assert.equal(stable(checked), stable(generated),
    `${CONTRACT_PATH} disagrees with the controller source (non-ignored diff: ${JSON.stringify(diffContracts(checked, generated))}; description, underivable_refusal_sites, and read_by changes are omitted from diffContracts); run \`gdd contract --write\``);
  assert.deepEqual(validateAgainst(processRoot, "contract.schema.json", generated), []);
});

// verifies: B-6d9a97d6
test("the contract lists exactly the commands the live registry dispatches, with the areas software-factory asked for", () => {
  const help = spawnSync(process.execPath, [controller, "help", "--json"], { encoding: "utf8" });
  const contract = generateContract(processRoot);
  assert.deepEqual(Object.keys(contract.commands).sort(), JSON.parse(help.stdout).commands);
  assert.deepEqual(contract.commands["goal close"].flags.changed, { kind: "repeatable" });
  assert.deepEqual(contract.commands.audit.flags.ci, { kind: "boolean" });
  assert.deepEqual(contract.commands["goal start"].flags.title, { kind: "single" });
  assert.ok(contract.commands.package.refusal_codes.includes("version_understated"));
  assert.ok(contract.commands["goal close"].refusal_codes.includes("behavior_overlap_unaddressed"));
  assert.ok(contract.commands["idea promote"].refusal_codes.includes("renamed_command"), "a callback passed to define() is reached");
  assert.ok(contract.global_refusal_codes.includes("unknown_command"));
  assert.deepEqual(Object.keys(contract.global_flags).sort(), ["actor", "dry-run", "json", "now", "operation-id", "process-root", "text", "workspace"]);
  for (const command of Object.values(contract.commands)) {
    for (const [flag, { kind }] of Object.entries(contract.global_flags)) assert.notEqual(command.flags[flag]?.kind, kind, `global --${flag} is listed once, not per command`);
  }
  assert.ok(contract.schemas["goal.schema.json"] && contract.schemas["command-output.schema.json"]);
  assert.equal(contract.artifacts.files.graph.path, ".gdd/goals/<id>/graph.json");
  assert.equal(contract.artifacts.files.graph.schema, "graph.schema.json");
  assert.deepEqual(contract.artifacts.produced.testing_document.status, "reserved");
  assert.equal(contract.artifacts.produced.testing_document.implemented, false);
  assert.ok(contract.artifacts.evidence_kinds.includes("certification"));
  assert.equal(contract.integration_points.certification_config.override_env, "GDD_CERTIFICATION_CONFIG");
  assert.equal(contract.commands["certify run"].flags["certification-config"].kind, "single");
  for (const name of ["GDD_GATES_RUNNING", "GDD_CERTIFY_ROUND", "GDD_CERTIFY_RUNG_TIMEOUT", "GDD_CERTIFICATION_CONFIG"]) {
    assert.ok(contract.environment[name], `${name} is in the contract`);
  }
  for (const point of ["models_ladder", "models_rotation", "operating_envelope", "certification_config"]) {
    assert.ok(contract.integration_points[point], `${point} is in the contract`);
  }
});

// verifies: B-6d9a97d6
test("flags named through a loop, a helper's parameter or a template, and commands run through commands[...], reach the contract", () => {
  const { commands } = generateContract(processRoot);
  const kind = (command, flag) => commands[command].flags[flag]?.kind;
  for (const command of ["plan specify", "plan ready", "plan emit", "plan to-goal"]) {
    assert.equal(kind(command, "preserves"), "repeatable", `${command} --preserves`);
    assert.equal(kind(command, "retires"), "repeatable", `${command} --retires`);
  }
  assert.equal(kind("plan specify", "clear-preserves"), "boolean");
  assert.equal(kind("plan specify", "clear-retires"), "boolean");
  assert.equal(kind("idea to-plan", "concept"), "single", "idea to-plan runs plan new");
  assert.equal(kind("idea to-plan", "defect"), "repeatable");
  assert.ok(commands["idea to-plan"].refusal_codes.includes("both_roots_given"));
  for (const command of ["idea to-goal", "plan emit", "plan to-goal"]) {
    assert.equal(kind(command, "title"), "single", `${command} runs goal start`);
    assert.equal(kind(command, "outcome"), "single", `${command} --outcome`);
    assert.equal(kind(command, "success"), "repeatable", `${command} --success`);
    assert.equal(kind(command, "envelope-widen"), "repeatable", `${command} --envelope-widen`);
    assert.ok(commands[command].refusal_codes.includes("missing_root"), `${command} missing_root`);
  }
  assert.ok(commands["plan emit"].refusal_codes.includes("plan_not_approved"));
  assert.equal(kind("reuse propose", "diff"), "boolean", "any value is refused");
  assert.equal(kind("goal start", "id"), "single", "a presence test that then uses the value is not a boolean");
  assert.equal(kind("idea to-goal", "id"), "single");
  assert.equal(kind("reuse propose", "for"), "repeatable");
  assert.equal(kind("decide propose", "proposal"), "single", "the inline proposal is read as a value, so MCP must accept a string");
  assert.equal(kind("decide propose", "proposal-file"), "single", "the proposal file path is read as a value");
});

// verifies: B-6d9a97d6
test("a command run through commands[...] with a fresh flags Map adds its refusal codes but not its flag reads", () => {
  const { commands } = generateContract(processRoot);
  // test all files defects through behavior report-defect with only --behavior and --report.
  assert.deepEqual(Object.keys(commands["test all"].flags).sort(), ["goal", "no-wait", "path", "rerun-failed"]);
  assert.ok(commands["test all"].refusal_codes.includes("already_reported"), "the callee's refusals are still reachable");
  // decide reassess builds its own flags for decide resolve; release run lands and verifies with its own.
  for (const flag of ["chose", "proposal", "assessment"]) assert.equal(commands["decide reassess"].flags[flag], undefined, `decide reassess --${flag}`);
  // Forwarded flags still reach the caller: idea to-plan hands its context to plan new,
  // plan emit --all copies the caller's flags before overriding some.
  assert.equal(commands["idea to-plan"].flags.concept?.kind, "single");
  assert.equal(commands["plan emit"].flags["envelope-widen"]?.kind, "repeatable");
});

// verifies: B-6d9a97d6
test("refusal codes computed from a name, carried by a constructed refusal, or thrown directly reach the contract", () => {
  const contract = generateContract(processRoot);
  const raises = (command, code) => contract.commands[command].refusal_codes.includes(code);
  assert.ok(raises("goal pause", "no_such_goal"), "fail(`no_such_${kind}`) through resolveGoal");
  assert.ok(raises("behavior amend", "no_such_behavior"));
  assert.ok(raises("idea refine", "no_such_idea"));
  assert.ok(raises("release verify", "no_such_release"));
  assert.ok(raises("idea capture", "duplicate_idea"), "fail(`duplicate_${kind}`) through mintUnusedId");
  assert.ok(raises("release create", "duplicate_release"));
  for (const code of ["no_base_commit", "base_commit_unreachable", "repository_root_unknown", "history_unreadable", "commit_spans_goals", "unsupported_base_entry", "base_content_unreadable"]) {
    assert.ok(raises("goal cancel", code), `goal cancel ${code}, built by stop() and raised as reversal.refusal.code`);
  }
  assert.ok(!raises("behavior amend", "no_base_commit"), "a constructed code reaches only closures that raise it");
  assert.ok(raises("behavior report-conflict", "conflict_write_incomplete"), "new ControllerError(\"code\") is a refusal site");
  assert.equal(contract.underivable_refusal_sites, 0);
});

// verifies: B-6d9a97d6
test("every flag the bare-flag chokepoint treats as repeatable is repeatable in the contract", () => {
  const contract = generateContract(processRoot);
  const commandsRoot = join(processRoot, "commands");
  const files = [
    controller,
    ...(existsSync(commandsRoot) ? readdirSync(commandsRoot).filter((name) => name.endsWith(".mjs")).sort().map((name) => join(commandsRoot, name)) : []),
  ];
  const source = files.map((file) => readFileSync(file, "utf8")).join("\n");
  const repeatable = new Set([...source.matchAll(/\b(?:many|attributesFrom)\(\s*[\w.]+,\s*"([^"]+)"/g)].map((match) => match[1]));
  const kinds = new Map();
  for (const command of Object.values(contract.commands)) {
    for (const [flag, { kind }] of Object.entries(command.flags)) kinds.set(flag, [...(kinds.get(flag) || []), kind]);
  }
  for (const flag of repeatable) assert.ok((kinds.get(flag) || []).includes("repeatable"), `--${flag}`);
});

// verifies: B-6d9a97d6
test("the generator refuses an environment variable or path the integration notes do not describe, and one they describe that nothing reads", () => {
  const copy = processTreeCopy();
  const notesPath = join(copy, "manifests/integration.json");
  const notes = JSON.parse(readFileSync(notesPath, "utf8"));
  delete notes.environment.GDD_CERTIFY_ROUND;
  notes.environment.GDD_NOBODY_READS = { description: "invented" };
  delete notes.paths.graph;
  writeFileSync(notesPath, JSON.stringify(notes));
  assert.throws(() => generateContract(copy), (error) => refusal("contract_undocumented")(error)
    && error.details.gaps.includes("environment.GDD_CERTIFY_ROUND")
    && error.details.gaps.some((gap) => gap.startsWith("environment.GDD_NOBODY_READS"))
    && error.details.gaps.includes("paths.graph"));
});

// verifies: B-d4825c54
test("the required bump: removal or change is major, addition minor, content only patch, identical none, first release major", () => {
  const base = { commands: { a: { flags: { x: { kind: "single" } }, refusal_codes: ["one"] } } };
  const release = { version: "1.2.3", contract: base, content_digest: "d1" };
  assert.equal(requiredBump({ version: "0.0.0", contract: null }, base, "d1"), "major");
  assert.equal(requiredBump(release, base, "d1"), "none");
  assert.equal(requiredBump(release, base, "d2"), "patch");
  assert.equal(requiredBump(release, { commands: { ...base.commands, b: { flags: {}, refusal_codes: [] } } }, "d2"), "minor");
  assert.equal(requiredBump(release, { commands: { a: { flags: { x: { kind: "single" } }, refusal_codes: ["one", "two"] } } }, "d2"), "minor");
  assert.equal(requiredBump(release, { commands: { a: { flags: { x: { kind: "repeatable" } }, refusal_codes: ["one"] } } }, "d2"), "major");
  assert.equal(requiredBump(release, { commands: { a: { flags: {}, refusal_codes: ["one"] } } }, "d2"), "major");
  assert.equal(requiredBump(release, { commands: { a: { flags: { x: { kind: "single" } }, refusal_codes: [] } } }, "d2"), "major");
  assert.equal(requiredBump(release, { commands: { a: { ...base.commands.a, description: "reworded" } } }, "d1"), "none", "descriptions never count");
  // The first member added to an empty flag object or refusal list is an addition, not a change.
  const empty = { version: "1.2.3", contract: { commands: { a: { flags: {}, refusal_codes: [] } } }, content_digest: "d1" };
  assert.equal(requiredBump(empty, { commands: { a: { flags: { x: { kind: "single" } }, refusal_codes: [] } } }, "d2"), "minor");
  assert.equal(requiredBump(empty, { commands: { a: { flags: {}, refusal_codes: ["one"] } } }, "d2"), "minor");
  assert.equal(requiredBump(release, { commands: { a: { flags: {}, refusal_codes: [] } } }, "d2"), "major", "emptying them is a removal");
  assert.equal(requiredBump(release, { commands: {} }, "d2"), "major");
});

// verifies: B-d4825c54
test("contract diff ignores environment read_by and underivable_refusal_sites while enforcing env additions, removals, and non-ignored keys", () => {
  const base = {
    underivable_refusal_sites: 0,
    environment: {
      GDD_FOO: { read_by: ["gdd.mjs", "lib/a.mjs"], description: "controls foo" },
    },
  };
  const release = { version: "1.2.3", contract: base, content_digest: "d1" };

  // Moving, renaming, or changing read_by paths alone yields zero diff.
  const moved = {
    underivable_refusal_sites: 0,
    environment: {
      GDD_FOO: { read_by: ["commands/foo.mjs"], description: "controls foo" },
    },
  };
  assert.deepEqual(diffContracts(base, moved), { added: [], removed: [], changed: [] });
  assert.equal(requiredBump(release, moved, "d1"), "none");
  assert.equal(requiredBump(release, moved, "d2"), "patch");

  // Reordering read_by paths or changing underivable_refusal_sites / description also yields zero diff.
  const reorderedAndMeta = {
    underivable_refusal_sites: 2,
    environment: {
      GDD_FOO: { read_by: ["lib/a.mjs", "gdd.mjs"], description: "reworded foo" },
    },
  };
  assert.deepEqual(diffContracts(base, reorderedAndMeta), { added: [], removed: [], changed: [] });
  assert.equal(requiredBump(release, reorderedAndMeta, "d1"), "none");
  assert.equal(requiredBump(release, reorderedAndMeta, "d2"), "patch");

  // Adding an environment variable is still a minor bump; removing one is still a major bump.
  const envAdded = {
    ...base,
    environment: {
      ...base.environment,
      GDD_NEW: { read_by: ["lib/new.mjs"], description: "controls new" },
    },
  };
  assert.deepEqual(diffContracts(base, envAdded), { added: ["environment.GDD_NEW"], removed: [], changed: [] });
  assert.equal(requiredBump(release, envAdded, "d2"), "minor");

  const envRemoved = { ...base, environment: {} };
  assert.deepEqual(diffContracts(base, envRemoved), { added: [], removed: ["environment.GDD_FOO"], changed: [] });
  assert.equal(requiredBump(release, envRemoved, "d2"), "major");

  // Unrecognized or non-ignored keys on an environment entry are never silently ignored (Rule 17).
  const unrecognizedAdded = {
    ...base,
    environment: {
      GDD_FOO: { ...base.environment.GDD_FOO, default: "x" },
    },
  };
  assert.deepEqual(diffContracts(base, unrecognizedAdded), { added: ["environment.GDD_FOO.default"], removed: [], changed: [] });
  assert.equal(requiredBump(release, unrecognizedAdded, "d2"), "minor");

  const releaseWithExtra = { version: "1.2.3", contract: unrecognizedAdded, content_digest: "d1" };
  const unrecognizedChanged = {
    ...base,
    environment: {
      GDD_FOO: { ...base.environment.GDD_FOO, default: "y" },
    },
  };
  assert.deepEqual(diffContracts(unrecognizedAdded, unrecognizedChanged), { added: [], removed: [], changed: ["environment.GDD_FOO.default"] });
  assert.equal(requiredBump(releaseWithExtra, unrecognizedChanged, "d2"), "major");
  assert.deepEqual(diffContracts(unrecognizedAdded, base), { added: [], removed: ["environment.GDD_FOO.default"], changed: [] });
  assert.equal(requiredBump(releaseWithExtra, base, "d2"), "major");
});

// verifies: B-d4825c54
test("contract diff scopes ignored keys to their contract locations so CLI --description flags and non-ignored read_by or underivable_refusal_sites are enforced", () => {
  // Live checked-in CLI --description flags participate in diffing.
  const checked = readCheckedContract(processRoot);
  const mutatedLive = structuredClone(checked);
  delete mutatedLive.commands["bug report"].flags.description;
  delete mutatedLive.commands["area propose"].flags.description;
  mutatedLive.commands["area rename"].flags.description.kind = "repeatable";
  const liveDiff = diffContracts(checked, mutatedLive);
  assert.deepEqual(liveDiff.removed, [
    "commands.area propose.flags.description",
    "commands.area propose.flags.description.kind",
    "commands.bug report.flags.description",
    "commands.bug report.flags.description.kind",
  ]);
  assert.deepEqual(liveDiff.changed, ["commands.area rename.flags.description.kind"]);
  assert.equal(requiredBump({ version: "1.0.0", contract: checked, content_digest: "d1" }, mutatedLive, "d2"), "major");

  // Global flags named description also participate in diffing.
  const globalAdded = structuredClone(checked);
  globalAdded.global_flags.description = { kind: "single" };
  assert.deepEqual(diffContracts(checked, globalAdded), {
    added: ["global_flags.description", "global_flags.description.kind"],
    removed: [],
    changed: [],
  });
  assert.equal(requiredBump({ version: "1.0.0", contract: checked, content_digest: "d1" }, globalAdded, "d2"), "minor");
  const globalChanged = structuredClone(globalAdded);
  globalChanged.global_flags.description.kind = "boolean";
  assert.deepEqual(diffContracts(globalAdded, globalChanged), {
    added: [],
    removed: [],
    changed: ["global_flags.description.kind"],
  });
  assert.equal(requiredBump({ version: "1.0.0", contract: globalAdded, content_digest: "d1" }, globalChanged, "d2"), "major");
  assert.equal(requiredBump({ version: "1.0.0", contract: globalAdded, content_digest: "d1" }, checked, "d2"), "major");

  // Prose description metadata at its legitimate contract locations remains ignored.
  const proseReworded = structuredClone(checked);
  proseReworded.environment.GDD_CERTIFY_ROUND.description = "reworded env prose";
  proseReworded.artifacts.files.graph.description = "reworded file prose";
  proseReworded.artifacts.produced.evidence.description = "reworded artifact prose";
  proseReworded.integration_points.contract.description = "reworded integration prose";
  assert.deepEqual(diffContracts(checked, proseReworded), { added: [], removed: [], changed: [] });
  assert.equal(requiredBump({ version: "1.0.0", contract: checked, content_digest: "d1" }, proseReworded, "d1"), "none");
  assert.equal(requiredBump({ version: "1.0.0", contract: checked, content_digest: "d1" }, proseReworded, "d2"), "patch");

  // Scoped underivable_refusal_sites and read_by: ignored only at top level and environment.<VAR> respectively.
  const base = {
    underivable_refusal_sites: 0,
    output: { schema: "schemas/command-output.schema.json" },
    commands: { foo: { flags: {}, refusal_codes: [] } },
    artifacts: {
      files: { graph: { path: ".gdd/goals/<id>/graph.json", description: "graph file" } },
      produced: { evidence: { producer: "evidence record", description: "evidence node" } },
    },
    environment: {
      GDD_FOO: { read_by: ["gdd.mjs"], description: "controls foo" },
    },
    integration_points: {
      contract: { path: ".gdd-controller/manifests/contract.json", description: "doc" },
    },
  };
  const baseRelease = { version: "1.2.3", contract: base, content_digest: "d1" };

  // Unrecognized underivable_refusal_sites on environment.<VAR> is not ignored.
  const envUnderivable = structuredClone(base);
  envUnderivable.environment.GDD_FOO.underivable_refusal_sites = 99;
  assert.deepEqual(diffContracts(base, envUnderivable), {
    added: ["environment.GDD_FOO.underivable_refusal_sites"],
    removed: [],
    changed: [],
  });
  assert.equal(requiredBump(baseRelease, envUnderivable, "d2"), "minor");
  const envUnderivableChanged = structuredClone(envUnderivable);
  envUnderivableChanged.environment.GDD_FOO.underivable_refusal_sites = 100;
  assert.equal(requiredBump({ version: "1.2.3", contract: envUnderivable, content_digest: "d1" }, envUnderivableChanged, "d2"), "major");
  assert.equal(requiredBump({ version: "1.2.3", contract: envUnderivable, content_digest: "d1" }, base, "d2"), "major");

  // read_by outside environment.<VAR> is not ignored.
  const nonEnvReadBy = structuredClone(base);
  nonEnvReadBy.integration_points.contract.read_by = ["gdd.mjs"];
  nonEnvReadBy.artifacts.files.graph.read_by = ["gdd.mjs"];
  nonEnvReadBy.artifacts.produced.evidence.read_by = ["gdd.mjs"];
  nonEnvReadBy.output.read_by = ["gdd.mjs"];
  nonEnvReadBy.commands.foo.flags.read_by = { kind: "single" };
  const nonEnvDiff = diffContracts(base, nonEnvReadBy);
  assert.deepEqual(nonEnvDiff.added, [
    "artifacts.files.graph.read_by",
    "artifacts.files.graph.read_by[gdd.mjs]",
    "artifacts.produced.evidence.read_by",
    "artifacts.produced.evidence.read_by[gdd.mjs]",
    "commands.foo.flags.read_by",
    "commands.foo.flags.read_by.kind",
    "integration_points.contract.read_by",
    "integration_points.contract.read_by[gdd.mjs]",
    "output.read_by",
    "output.read_by[gdd.mjs]",
  ]);
  assert.equal(requiredBump(baseRelease, nonEnvReadBy, "d2"), "minor");
  assert.equal(requiredBump({ version: "1.2.3", contract: nonEnvReadBy, content_digest: "d1" }, base, "d2"), "major");

  // Map container entries literally named description or read_by are not ignored.
  const namedEntries = structuredClone(base);
  namedEntries.commands.description = { flags: {}, refusal_codes: [] };
  namedEntries.environment.read_by = { read_by: ["gdd.mjs"], description: "literal env name" };
  assert.deepEqual(diffContracts(base, namedEntries).added, [
    "commands.description",
    "commands.description.flags",
    "commands.description.refusal_codes",
    "environment.read_by",
  ]);
  assert.equal(requiredBump(baseRelease, namedEntries, "d2"), "minor");
  assert.equal(requiredBump({ version: "1.2.3", contract: namedEntries, content_digest: "d1" }, base, "d2"), "major");
});

// verifies: B-d4825c54
test("a version below the last release or under the required bump is refused by name; a sufficient one passes", () => {
  const release = { version: "1.2.3", contract: { a: 1 }, content_digest: "d1" };
  assert.equal(bumpBetween("1.2.3", "2.0.0"), "major");
  assert.equal(bumpBetween("1.2.3", "1.3.0"), "minor");
  assert.equal(bumpBetween("1.2.3", "1.2.4"), "patch");
  assert.equal(bumpBetween("1.2.3", "1.2.3"), "none");
  assert.equal(bumpBetween("1.2.3", "1.10.0"), "minor", "numeric, not lexical");
  assert.equal(bumpBetween("1.2.3", "1.2.2"), "regressed");
  assert.throws(() => checkReleaseVersion(release, { a: 2 }, "d2", "1.3.0"), refusal("version_understated"));
  assert.throws(() => checkReleaseVersion(release, { a: 1, b: 1 }, "d2", "1.2.4"), refusal("version_understated"));
  assert.throws(() => checkReleaseVersion(release, { a: 1 }, "d2", "1.2.3"), refusal("version_understated"));
  assert.throws(() => checkReleaseVersion(release, { a: 1 }, "d1", "1.2.2"), refusal("version_regressed"));
  assert.equal(checkReleaseVersion(release, { a: 2 }, "d2", "2.0.0").required_bump, "major");
  assert.equal(checkReleaseVersion(release, { a: 1, b: 1 }, "d2", "2.0.0").required_bump, "minor", "over-stating is allowed");
  assert.equal(checkReleaseVersion(release, { a: 1 }, "d1", "1.2.3").required_bump, "none");
  for (const bad of ["1.2", "v1.2.3", "01.2.3", "1.2.3-rc1", ""]) assert.throws(() => assertSemver(bad), refusal("invalid_value"), bad);
});

// verifies: B-285de5c0, B-d4825c54, B-38dc0d7d
test("package records the release, ships a valid identity and the contract, and refuses an under-stated or regressed version", () => {
  const root = processSourceWorkspace();
  const zipPath = join(root, "dist/GDD.zip");
  const understated = run(controller, root, ["package", "--output", zipPath, "--version", "0.1.0"]);
  assert.equal(understated.code, "version_understated");
  assert.equal(understated.details.required_bump, "major");
  assert.ok(!existsSync(zipPath) && !existsSync(join(root, RELEASE_PATH)), "a refusal writes nothing");

  const packed = run(controller, root, ["package", "--output", zipPath, "--version", "1.0.0"]);
  assert.equal(packed.ok, true, packed.message);
  const files = readZip(zipPath);
  const manifest = JSON.parse(files[".gdd-controller/manifests/bundle.json"].toString("utf8"));
  assert.deepEqual(validateAgainst(processRoot, "bundle-manifest.schema.json", manifest), []);
  assert.equal(manifest.version, "1.0.0");
  assert.equal(manifest.previous_version, "0.0.0");
  assert.equal(manifest.source_commit, null, "the temporary workspace is not a git checkout");
  assert.equal(manifest.content_digest.value, contentDigest(files), "the digest covers every shipped file but the manifest itself");
  assert.deepEqual(JSON.parse(files[".gdd-controller/manifests/contract.json"].toString("utf8")), readCheckedContract(processRoot));
  assert.ok(!files[".gdd-controller/dist/release.json"] && !files["dist/release.json"], "the release record never ships");
  const release = JSON.parse(readFileSync(join(root, RELEASE_PATH), "utf8"));
  assert.equal(release.version, "1.0.0");
  assert.equal(release.content_digest, manifest.content_digest.value);

  const rebuilt = run(controller, root, ["package", "--output", zipPath]);
  assert.equal(rebuilt.ok, true, "identical content rebuilds at the same version");
  assert.equal(rebuilt.identity.contract_diff.required_bump, "none");
  assert.equal(readFileSync(join(root, RELEASE_PATH), "utf8"), `${JSON.stringify(release, null, 2)}\n`);
  assert.equal(run(controller, root, ["package", "--output", zipPath, "--version", "0.9.0"]).code, "version_regressed");

  // A deliberate bump over identical content is still a release, and the
  // record moves with it, so the old version is then a regression.
  const bumped = run(controller, root, ["package", "--output", zipPath, "--version", "1.0.1"]);
  assert.equal(bumped.ok, true, bumped.message);
  assert.equal(JSON.parse(readFileSync(join(root, RELEASE_PATH), "utf8")).version, "1.0.1");
  assert.equal(run(controller, root, ["package", "--output", zipPath, "--version", "1.0.0", "--dry-run"]).code, "version_regressed");
  writeFileSync(join(root, RELEASE_PATH), `${JSON.stringify(release, null, 2)}\n`);

  // A release that shipped one more command than the code now has: removal is breaking.
  writeFileSync(join(root, RELEASE_PATH), JSON.stringify({
    ...release, contract: { ...release.contract, commands: { ...release.contract.commands, "retired thing": { flags: {}, refusal_codes: [] } } },
  }));
  const removed = run(controller, root, ["package", "--output", zipPath, "--version", "1.1.0", "--dry-run"]);
  assert.equal(removed.code, "version_understated");
  assert.deepEqual(removed.details.diff.removed, ["commands.retired thing", "commands.retired thing.flags", "commands.retired thing.refusal_codes"]);
  assert.equal(run(controller, root, ["package", "--output", zipPath, "--version", "2.0.0", "--dry-run"]).ok, true);

  // A release that lacked a command the code now has: addition is a minor.
  const { version: _dropped, ...commands } = release.contract.commands;
  writeFileSync(join(root, RELEASE_PATH), JSON.stringify({ ...release, contract: { ...release.contract, commands } }));
  assert.equal(run(controller, root, ["package", "--output", zipPath, "--version", "1.0.1", "--dry-run"]).code, "version_understated");
  const added = run(controller, root, ["package", "--output", zipPath, "--version", "1.1.0", "--dry-run"]);
  assert.equal(added.ok, true, added.message);
  assert.equal(added.identity.contract_diff.required_bump, "minor");

  // Moving an environment variable's read_by source path alone yields no contract diff:
  // none when content_digest matches, patch when bundle files changed.
  const movedEnvContract = {
    ...release.contract,
    environment: {
      ...release.contract.environment,
      GDD_CERTIFY_ROUND: { ...release.contract.environment.GDD_CERTIFY_ROUND, read_by: ["lib/moved-module.mjs"] },
    },
  };
  writeFileSync(join(root, RELEASE_PATH), JSON.stringify({ ...release, contract: movedEnvContract }));
  const readBySameDigest = run(controller, root, ["package", "--output", zipPath, "--dry-run"]);
  assert.equal(readBySameDigest.ok, true, readBySameDigest.message);
  assert.deepEqual(readBySameDigest.identity.contract_diff, { added: [], removed: [], changed: [], required_bump: "none" });

  writeFileSync(join(root, RELEASE_PATH), JSON.stringify({ ...release, content_digest: "0".repeat(64), contract: movedEnvContract }));
  const readByUnderstated = run(controller, root, ["package", "--output", zipPath, "--version", "1.0.0", "--dry-run"]);
  assert.equal(readByUnderstated.code, "version_understated");
  assert.equal(readByUnderstated.details.required_bump, "patch");
  assert.deepEqual(readByUnderstated.details.diff, { added: [], removed: [], changed: [] });
  const readByPatch = run(controller, root, ["package", "--output", zipPath, "--version", "1.0.1", "--dry-run"]);
  assert.equal(readByPatch.ok, true, readByPatch.message);
  assert.deepEqual(readByPatch.identity.contract_diff, { added: [], removed: [], changed: [], required_bump: "patch" });

  // Removing or adding an environment variable entry is still major or minor respectively.
  writeFileSync(join(root, RELEASE_PATH), JSON.stringify({
    ...release,
    contract: {
      ...release.contract,
      environment: {
        ...release.contract.environment,
        GDD_RETIRED: { read_by: ["gdd.mjs"], description: "retired variable" },
      },
    },
  }));
  const envRemovedPkg = run(controller, root, ["package", "--output", zipPath, "--version", "1.1.0", "--dry-run"]);
  assert.equal(envRemovedPkg.code, "version_understated");
  assert.equal(envRemovedPkg.details.required_bump, "major");
  assert.deepEqual(envRemovedPkg.details.diff.removed, ["environment.GDD_RETIRED"]);

  const { GDD_CERTIFY_ROUND: _droppedEnv, ...remainingEnv } = release.contract.environment;
  writeFileSync(join(root, RELEASE_PATH), JSON.stringify({ ...release, contract: { ...release.contract, environment: remainingEnv } }));
  const envAddedUnderstated = run(controller, root, ["package", "--output", zipPath, "--version", "1.0.1", "--dry-run"]);
  assert.equal(envAddedUnderstated.code, "version_understated");
  assert.equal(envAddedUnderstated.details.required_bump, "minor");
  assert.deepEqual(envAddedUnderstated.details.diff.added, ["environment.GDD_CERTIFY_ROUND"]);
  const envAddedPkg = run(controller, root, ["package", "--output", zipPath, "--version", "1.1.0", "--dry-run"]);
  assert.equal(envAddedPkg.ok, true, envAddedPkg.message);
  assert.equal(envAddedPkg.identity.contract_diff.required_bump, "minor");

  // Changing or removing a live CLI --description flag still requires a major bump.
  const changedDescFlag = structuredClone(release.contract);
  changedDescFlag.commands["bug report"].flags.description = { kind: "repeatable" };
  writeFileSync(join(root, RELEASE_PATH), JSON.stringify({ ...release, contract: changedDescFlag }));
  const descFlagUnderstated = run(controller, root, ["package", "--output", zipPath, "--version", "1.1.0", "--dry-run"]);
  assert.equal(descFlagUnderstated.code, "version_understated");
  assert.equal(descFlagUnderstated.details.required_bump, "major");
  assert.deepEqual(descFlagUnderstated.details.diff.changed, ["commands.bug report.flags.description.kind"]);
  const descFlagMajor = run(controller, root, ["package", "--output", zipPath, "--version", "2.0.0", "--dry-run"]);
  assert.equal(descFlagMajor.ok, true, descFlagMajor.message);
  assert.equal(descFlagMajor.identity.contract_diff.required_bump, "major");
});

// verifies: B-d4825c54, B-6d9a97d6
test("package refuses contract_stale while the checked-in contract lags the code", () => {
  const root = processSourceWorkspace();
  const copy = processTreeCopy();
  const contractPath = join(copy, CONTRACT_PATH);
  const contract = JSON.parse(readFileSync(contractPath, "utf8"));
  delete contract.commands.version;
  writeFileSync(contractPath, JSON.stringify(contract));
  const stale = run(join(copy, "gdd.mjs"), root, ["package", "--process-root", copy, "--version", "1.0.0", "--dry-run"]);
  assert.equal(stale.code, "contract_stale");
  assert.equal(run(join(copy, "gdd.mjs"), root, ["contract", "--process-root", copy]).stale, true);
  assert.equal(run(join(copy, "gdd.mjs"), root, ["contract", "--process-root", copy, "--write"]).applied, true);
  assert.equal(run(join(copy, "gdd.mjs"), root, ["package", "--process-root", copy, "--version", "1.0.0", "--dry-run"]).ok, true);

  // Even though diffContracts ignores environment.<VAR>.read_by across releases,
  // a stale read_by path in checked-in manifests/contract.json still fails contract_stale.
  const readByDrifted = JSON.parse(readFileSync(contractPath, "utf8"));
  readByDrifted.environment.GDD_CERTIFY_ROUND.read_by = ["lib/stale-location.mjs"];
  writeFileSync(contractPath, JSON.stringify(readByDrifted));
  assert.equal(run(join(copy, "gdd.mjs"), root, ["contract", "--process-root", copy]).stale, true);
  assert.equal(run(join(copy, "gdd.mjs"), root, ["package", "--process-root", copy, "--version", "1.0.0", "--dry-run"]).code, "contract_stale");
  assert.equal(run(join(copy, "gdd.mjs"), root, ["contract", "--process-root", copy, "--write"]).applied, true);
  assert.equal(run(join(copy, "gdd.mjs"), root, ["package", "--process-root", copy, "--version", "1.0.0", "--dry-run"]).ok, true);
});

// verifies: B-4aa15f53, B-6d9a97d6, B-5198724b
test("gdd version reports the installed identity in an adopter, null for a bundle without one, and the working source in the process source", () => {
  const root = processSourceWorkspace();
  const zipPath = join(root, "GDD.zip");
  const packed = run(controller, root, ["package", "--output", zipPath, "--version", "1.0.0"]);
  const target = fixtureDir("gdd-contract-adopter-");
  assert.equal(run(controller, root, ["install", "--target", target, "--from", zipPath]).ok, true);
  const installed = join(target, ".gdd-controller/gdd.mjs");

  const adopter = run(installed, target, ["version"]);
  assert.equal(adopter.kind, "adopter");
  assert.deepEqual(adopter.identity, packed.identity);
  const shipped = run(installed, target, ["contract"]);
  assert.equal(shipped.stale, false, "the installed contract matches the installed code");
  assert.equal(run(installed, target, ["contract", "--write"]).code, "not_process_source");

  const manifestPath = join(target, ".gdd-controller/manifests/bundle.json");
  writeFileSync(manifestPath, JSON.stringify({ ...packed.identity, version: "one" }));
  assert.equal(run(installed, target, ["version"]).code, "schema_violation");

  // A bundle that predates identities: the live tree with no manifest. An
  // installed tree ships manifests/bundle.json, so this copies and strips it
  // rather than installing whatever tree this suite happens to run from.
  const legacy = fixtureDir("gdd-contract-legacy-");
  const bare = processTreeCopy();
  rmSync(join(bare, "manifests/bundle.json"), { force: true });
  assert.equal(run(join(bare, "gdd.mjs"), root, ["install", "--target", legacy, "--process-root", bare]).ok, true);
  const none = run(join(legacy, ".gdd-controller/gdd.mjs"), legacy, ["version"]);
  assert.equal(none.ok, true);
  assert.equal(none.identity, null);

  const working = run(controller, root, ["version"]);
  assert.equal(working.kind, "process_source");
  assert.equal(working.identity.version, "1.0.0");
  assert.equal(working.identity.released, true);
  assert.equal(working.identity.content_digest.value, packed.identity.content_digest.value);
  assert.ok(!existsSync(join(root, "dist/GDD.zip")), "version writes nothing");
});

// verifies: B-77f56d7e
test("topLevelBlocks excludes static imports and re-exports while preserving indented dynamic imports and safe unrecognized-line fallback", () => {
  const copy = processTreeCopy();
  const behaviorsModulePath = join(copy, "commands/behaviors.mjs");
  const baseSource = readFileSync(behaviorsModulePath, "utf8");
  writeFileSync(behaviorsModulePath, `${baseSource}
function probeDeclAboveImports() {
  return 1;
}
import {
  firstProbeImport,
  probeLeakedHelper,
  lastProbeImport,
} from "./core.mjs";
import "./side-effect-only.mjs";
export {
  firstProbeExport,
  probeLeakedHelper as reexportedHelper,
} from "./core.mjs";
export * from "./transitions.mjs";
"unrecognized top-level literal";
// comment between imports and next declaration
function probeLeakedHelper(context) {
  return one(context.flags, "never-inherited") || fail("never_inherited_code", "nope");
}
function probeIndentedDynamicImport(context) {
  const loader = () =>
  import("./dynamic.mjs");
  return [loader, fail("kept_after_dynamic_import", "kept")];
}
define("probe-import-boundary", (context) => [probeDeclAboveImports(), probeIndentedDynamicImport(context)]);
`);
  const generated = generateContract(copy);
  const probe = generated.commands["probe-import-boundary"];
  assert.ok(probe, "synthetic probe command should be indexed");
  assert.equal(probe.flags["never-inherited"], undefined, "imports and re-exports must not attach to preceding declaration");
  assert.equal(probe.refusal_codes.includes("never_inherited_code"), false);
  assert.equal(probe.refusal_codes.includes("kept_after_dynamic_import"), true, "indented dynamic import must stay inside its declaration");
});

// verifies: B-77f56d7e
test("behavior amend, work status, goal status, and release status commands refuse phantom flags with unknown_flag while real paths stay admitted", () => {
  const { commands } = readCheckedContract(processRoot);
  for (const flag of ["clear-preserves", "clear-retires", "criterion", "in", "out", "outcome", "preserves", "resolves", "retires", "success"]) {
    assert.equal(commands["behavior amend"].flags[flag], undefined, `behavior amend must not admit --${flag}`);
  }
  for (const cmd of ["work block", "work unblock", "work fail"]) {
    assert.deepEqual(Object.keys(commands[cmd].flags).sort(), ["goal", "node", "note"], `${cmd} flag list`);
  }
  for (const cmd of ["goal pause", "goal block"]) {
    assert.deepEqual(Object.keys(commands[cmd].flags).sort(), ["goal", "reason"], `${cmd} flag list`);
  }
  for (const cmd of ["release ready", "release cancel"]) {
    assert.deepEqual(Object.keys(commands[cmd].flags).sort(), ["release"], `${cmd} flag list`);
  }
  assert.ok(commands["work done"].flags.changed);
  assert.deepEqual(Object.keys(commands["release deploy"].flags).sort(), ["approved-by", "record-deployment", "reference", "release"]);

  const root = processSourceWorkspace();
  const cases = [
    [["behavior", "amend", "--behavior", "B-00000000", "--success", "x", "--dry-run"], "behavior amend", "success"],
    [["behavior", "amend", "--behavior", "B-00000000", "--outcome", "x", "--dry-run"], "behavior amend", "outcome"],
    [["behavior", "amend", "--behavior", "B-00000000", "--criterion", "x", "--dry-run"], "behavior amend", "criterion"],
    [["work", "block", "--node", "WORK-0001", "--changed", "a.mjs", "--dry-run"], "work block", "changed"],
    [["work", "unblock", "--node", "WORK-0001", "--changed", "a.mjs", "--dry-run"], "work unblock", "changed"],
    [["work", "fail", "--node", "WORK-0001", "--changed", "a.mjs", "--dry-run"], "work fail", "changed"],
    [["work", "block", "--node", "WORK-0001", "--deviation", "x", "--dry-run"], "work block", "deviation"],
    [["goal", "pause", "--approved-by", "Tester", "--dry-run"], "goal pause", "approved-by"],
    [["goal", "block", "--approved-by", "Tester", "--dry-run"], "goal block", "approved-by"],
    [["release", "ready", "--release", "REL-x", "--approved-by", "Tester", "--dry-run"], "release ready", "approved-by"],
    [["release", "cancel", "--release", "REL-x", "--approved-by", "Tester", "--dry-run"], "release cancel", "approved-by"],
    [["release", "ready", "--release", "REL-x", "--record-deployment", "--dry-run"], "release ready", "record-deployment"],
    [["release", "cancel", "--release", "REL-x", "--reference", "log", "--dry-run"], "release cancel", "reference"],
  ];
  for (const [args, command, flag] of cases) {
    const res = run(controller, root, args);
    assert.equal(res.status, 1, args.join(" "));
    assert.equal(res.ok, false, args.join(" "));
    assert.equal(res.code, "unknown_flag", args.join(" "));
    assert.equal(res.details?.command, command, args.join(" "));
    assert.equal(res.details?.flag, flag, args.join(" "));
  }
  // Real work done and release deploy still admit their actual flags past unknown_flag dispatch.
  const workDoneReal = run(controller, root, ["work", "done", "--node", "WORK-0001", "--changed", "a.mjs", "--dry-run"]);
  assert.notEqual(workDoneReal.code, "unknown_flag");
  const deployReal = run(controller, root, ["release", "deploy", "--release", "REL-x", "--approved-by", "Tester", "--record-deployment", "--reference", "log", "--dry-run"]);
  assert.notEqual(deployReal.code, "unknown_flag");
});
