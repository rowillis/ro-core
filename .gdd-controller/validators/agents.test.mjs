// Process designer: Rodney Willis
// Agent surfaces render from one source to every client that can load a role.
// The failure modes are silent: a body that stops matching across clients, a
// TOML string that eats a backslash, an adopter override that does not win, and
// an override that ships in a bundle it must never reach.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readCommands, renderSurfaces, surfaceDrift, surfaceManifest, surfaceOrphans } from "../lib/surfaces.mjs";
import { assembleBundle } from "../lib/bundle.mjs";
import { writeZip } from "../lib/zip.mjs";
import { fileURLToPath } from "node:url";

const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
// The gdd- prefix is a namespace: an adopter who already has an agent called
// `ui-prototyper` keeps it, and GDD's never silently shadows theirs.
const NAME = "gdd-ui-prototyper";
const SURFACES = [
  `.claude/agents/${NAME}.md`,
  `.github/agents/${NAME}.agent.md`,
  `.codex/agents/${NAME}.toml`,
  `.agents/skills/${NAME}/SKILL.md`,
  `.grok/skills/${NAME}/SKILL.md`,
];

function override(body, name = NAME) {
  const root = fixtureDir("gdd-agents-");
  mkdirSync(join(root, "agents"), { recursive: true });
  writeFileSync(
    join(root, "agents", `${name}.md`),
    `---\nname: ${name}\ndescription: An overriding agent.\n---\n\n${body}\n`,
  );
  return root;
}

// verifies: B-5e20f106
test("the shipped default renders to every client's discovery path", () => {
  const files = renderSurfaces(processRoot);
  for (const path of SURFACES) assert.ok(files[path], `missing ${path}`);
});

// verifies: B-5e20f106
test("every client carries the identical prompt body", () => {
  const files = renderSurfaces(processRoot);
  const marker = "A prototype is an argument about a design";
  for (const path of SURFACES) assert.match(files[path], new RegExp(marker), path);
});

// verifies: B-cded3c78
test("every generated agent surface names the process designer", () => {
  // B-cded3c78 names generated agent surfaces explicitly, so the renderer that
  // produces them is bound by it.
  const files = renderSurfaces(processRoot);
  for (const path of SURFACES) assert.match(files[path], /Process designer: Rodney Willis/, path);
});

// verifies: B-5e20f106
test("a workspace agents override wins over the shipped default, whole-file", (t) => {
  const root = override("Prototype in Vue, not React.");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = renderSurfaces(processRoot, root);
  for (const path of SURFACES) {
    assert.match(files[path], /Prototype in Vue, not React\./, path);
    assert.doesNotMatch(files[path], /A prototype is an argument about a design/, path);
  }
});

// verifies: B-3e7c6b33
test("a backslash in the prompt survives into the Codex TOML verbatim", (t) => {
  const body = "Open the drawer with Ctrl+\\ or ?debug=1.";
  const root = override(body);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const toml = renderSurfaces(processRoot, root)[`.codex/agents/${NAME}.toml`];
  const literal = /developer_instructions = '''\n([\s\S]*)\n'''\n$/.exec(toml);
  assert.ok(literal, "developer_instructions is not a TOML multi-line literal string");
  assert.equal(literal[1], body);
});

// verifies: B-3e7c6b33
test("the shipped prompt's Codex TOML is well-formed and loses nothing", () => {
  const toml = renderSurfaces(processRoot)[`.codex/agents/${NAME}.toml`];
  // Compared against the source on disk, not another rendered surface: this is
  // the claim that the prompt survives the trip into TOML unchanged.
  const body = readFileSync(join(processRoot, "agents", `${NAME}.md`), "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .replace(/^\s*<!--[\s\S]*?-->\s*/, "")
    .trim();

  const literal = /\ndeveloper_instructions = '''\n([\s\S]*)\n'''\n$/.exec(toml);
  assert.ok(literal, "developer_instructions is not a closed multi-line literal string");
  assert.equal(literal[1], body, "the Codex instructions differ from the prompt body");

  // The real prompt contains `Ctrl+\`. In a basic string TOML reads that as an
  // escape and the file does not parse at all, so this is the whole reason the
  // emitter uses a literal string.
  assert.match(literal[1], /Ctrl\+\\/);
  // A literal string has no escape mechanism: three apostrophes anywhere inside
  // would close it early, which is why the emitter refuses such a body.
  assert.equal(literal[1].includes("'''"), false);
  // Every key before the literal is a simple `key = value` line.
  const head = toml.slice(0, toml.indexOf("developer_instructions")).trim().split("\n");
  for (const line of head.filter((item) => !item.startsWith("#"))) {
    assert.match(line, /^[a-z_]+ = ".*"$/, line);
  }
});

// verifies: B-3e7c6b33
test("a body that cannot be a TOML literal string fails loudly", (t) => {
  const root = override("A body containing ''' three quotes.");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => renderSurfaces(processRoot, root), /TOML literal string/);
});

// verifies: B-8afbea8e
test("the shipped prompt pins dependencies to a major, never to a patch", () => {
  // A shipped prompt is inside .gdd-controller, which an adopter cannot edit.
  // An exact pin that breaks there is a prototype that will not boot and a
  // repair nobody but a GDD release can make.
  const prompt = renderSurfaces(processRoot)[`.claude/agents/${NAME}.md`];
  const exact = prompt.match(/@\d+\.\d+\.\d+/g);
  assert.equal(exact, null, `exact version pins in the shipped prompt: ${exact}`);
  assert.match(prompt, /esm\.sh\/react@\d+"/);
  assert.match(prompt, /@babel\/standalone@\d+\//);
});

// verifies: B-1fb6fe19
test("Grok's skills directory is owned: a stray file there is reported as an orphan", (t) => {
  const root = fixtureDir("gdd-agents-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".grok/skills/handwritten"), { recursive: true });
  writeFileSync(join(root, ".grok/skills/handwritten/SKILL.md"), "A skill nobody rendered.\n");
  assert.ok(
    surfaceOrphans(processRoot, root).includes(".grok/skills/handwritten/SKILL.md"),
    "a hand-added file under .grok/skills was not reported",
  );
});

// verifies: B-153481e4
test("Antigravity's .agents/skills carries a skill for every command beside every agent skill", () => {
  const files = renderSurfaces(processRoot);
  const commands = readCommands(processRoot);
  assert.ok(commands.length > 0, "no command sources to render");
  for (const command of commands) {
    const path = `.agents/skills/${command.name}/SKILL.md`;
    assert.ok(files[path], `missing ${path}`);
    assert.equal(files[path], files[`.codex/skills/${command.name}/SKILL.md`], path);
  }
  assert.ok(files[`.agents/skills/${NAME}/SKILL.md`], "the agent skill under .agents/skills was lost");
  assert.match(files[`.agents/skills/${NAME}/SKILL.md`], /A prototype is an argument about a design/);
});

// verifies: B-153481e4
test("AGENTS.md names .agents/skills beside .codex/skills and .pi/skills", () => {
  const agents = renderSurfaces(processRoot)["AGENTS.md"];
  for (const dir of [".codex/skills/", ".pi/skills/", ".agents/skills/"]) assert.ok(agents.includes(`\`${dir}\``), dir);
});

// verifies: B-153481e4
test("Antigravity's skills directory is owned in process_source and skipped in an adopter", (t) => {
  const root = fixtureDir("gdd-agents-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".agents/skills/handwritten"), { recursive: true });
  writeFileSync(join(root, ".agents/skills/handwritten/SKILL.md"), "A skill nobody rendered.\n");
  const orphans = surfaceOrphans(processRoot, root);
  assert.ok(orphans.includes(".agents/skills/handwritten/SKILL.md"), "a hand-added file under .agents/skills was not reported");
  assert.equal(orphans.some((path) => path.startsWith(`.agents/skills/${NAME}/`)), false, "a rendered agent skill was reported as an orphan");
  mkdirSync(join(root, ".gdd-controller"), { recursive: true });
  assert.deepEqual(surfaceOrphans(processRoot, root), [], "an adopter workspace reported surface orphans");
});

// verifies: B-153481e4
test("manifests/variants.json declares the Antigravity surface the table renders", () => {
  const declared = JSON.parse(readFileSync(join(processRoot, "manifests/variants.json"), "utf8")).variants.unified;
  assert.deepEqual(declared.antigravity, { instructions: "AGENTS.md", skills: ".agents/skills" });
  assert.deepEqual(surfaceManifest().antigravity, declared.antigravity);
});

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(root, args) {
  const result = spawnSync(
    process.execPath,
    [controller, "--workspace", root, "--install-root", root, "--actor", "tester", ...args],
    { encoding: "utf8" },
  );
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

/**
 * Installs from a freshly assembled bundle rather than `--workspace
 * <sourceRoot>` with no `--from`: this test file is itself distributed to
 * every adopter, and unlike the process-source repo that authors it, an
 * adopter's own workspace is never process-source, so that form would refuse
 * `not_process_source` there. `assembleBundle` reads straight from this
 * file's own `processRoot` and carries no such requirement.
 */
function install(target) {
  const zipDir = fixtureDir("gdd-agents-bundle-");
  const zipPath = join(zipDir, "bundle.zip");
  writeZip(zipPath, assembleBundle(processRoot));
  const result = spawnSync(
    process.execPath,
    [controller, "--workspace", target, "--actor", "tester", "install", "--target", target, "--from", zipPath],
    { encoding: "utf8" },
  );
  assert.ok(result.stdout, `no output from install\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

// verifies: B-77df7704
test("agents eject hands the adopter a working copy, stamped with what it forked from", (t) => {
  const root = fixtureDir("gdd-eject-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ejected = gdd(root, ["agents", "eject", "--agent", NAME]);
  assert.equal(ejected.ok, true, JSON.stringify(ejected));

  const copy = readFileSync(join(root, "agents", `${NAME}.md`), "utf8");
  assert.match(copy, /^ejected_from: [0-9a-f]{12}$/m, copy.split("\n").slice(0, 8).join("\n"));
  // The adopter starts from a working prompt, not a blank file.
  assert.match(copy, /A prototype is an argument about a design/);
  // And the copy is what renders from then on.
  assert.equal(renderSurfaces(processRoot, root)[`.claude/agents/${NAME}.md`].includes("ejected_from"), false);
  assert.match(renderSurfaces(processRoot, root)[`.claude/agents/${NAME}.md`], /A prototype is an argument/);
});

// verifies: B-77df7704
test("a second eject refuses rather than overwriting the adopter's edits", (t) => {
  const root = fixtureDir("gdd-eject-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  gdd(root, ["agents", "eject", "--agent", NAME]);
  writeFileSync(join(root, "agents", `${NAME}.md`), "---\nname: x\ndescription: y\n---\n\nMine now.\n");
  const refused = gdd(root, ["agents", "eject", "--agent", NAME]);
  assert.equal(refused.code, "already_ejected", JSON.stringify(refused));
  assert.equal(readFileSync(join(root, "agents", `${NAME}.md`), "utf8").includes("Mine now."), true);
});

// verifies: B-77df7704
test("agents eject refuses an agent that does not ship, naming what does", (t) => {
  const root = fixtureDir("gdd-eject-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const refused = gdd(root, ["agents", "eject", "--agent", "no-such-agent"]);
  assert.equal(refused.code, "unknown_agent", JSON.stringify(refused));
  assert.ok(refused.details.available.includes(NAME));
});

// verifies: B-38dc0d7d
test("an adopter's override never ships in a distribution bundle", () => {
  const files = assembleBundle(processRoot);
  const rendered = files[`.claude/agents/${NAME}.md`];
  assert.ok(rendered, "the shipped default is missing from the bundle");
  assert.match(rendered.toString("utf8"), /A prototype is an argument about a design/);
});

// verifies: B-5198724b
test("an upgrade replaces the shipped default and leaves the adopter's override alone", (t) => {
  const target = fixtureDir("gdd-upgrade-");
  t.after(() => rmSync(target, { recursive: true, force: true }));
  install(target);
  gdd(target, ["agents", "eject", "--agent", NAME]);

  const overridePath = join(target, "agents", `${NAME}.md`);
  const mine = `---\nname: ${NAME}\ndescription: Ours.\nejected_from: 000000000000\n---\n\nPrototype in Vue.\n`;
  writeFileSync(overridePath, mine);
  // Prove the upgrade had something to overwrite if it were going to.
  writeFileSync(join(target, ".gdd-controller/agents", `${NAME}.md`), "---\nname: x\ndescription: y\n---\n\nClobbered.\n");

  install(target);

  assert.equal(readFileSync(overridePath, "utf8"), mine, "the upgrade touched the adopter's override");
  const shipped = readFileSync(join(target, ".gdd-controller/agents", `${NAME}.md`), "utf8");
  assert.match(shipped, /A prototype is an argument about a design/, "the upgrade did not replace .gdd-controller");
  assert.doesNotMatch(shipped, /Clobbered\./);
});

// verifies: B-38dc0d7d
test("the bundle carries the agent source and every rendered client surface", () => {
  const files = assembleBundle(processRoot);
  assert.ok(files[`.gdd-controller/agents/${NAME}.md`], "the agent source is missing from the bundle");
  for (const path of SURFACES) assert.ok(files[path], `${path} is missing from the bundle`);
  // The marker refusal is what keeps a distribution from turning its target
  // into a second process source; shipping agents must not weaken it.
  assert.equal(Object.keys(files).some((path) => path.endsWith(".gdd-source.json")), false);
});

// verifies: B-5198724b, B-5e20f106, B-c824e9b4
test("installing into an empty repository produces the agent at every client path", (t) => {
  const target = fixtureDir("gdd-install-");
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const installed = install(target);
  assert.equal(installed.ok, true, JSON.stringify(installed).slice(0, 300));
  for (const path of SURFACES) {
    assert.match(readFileSync(join(target, path), "utf8"), /prototype/i, path);
  }
});

// verifies: B-153481e4
test("the bundle and gdd install deliver a command skill for every command under .agents/skills", (t) => {
  const commands = readCommands(processRoot);
  assert.ok(commands.length > 0, "no command sources to render");
  const files = assembleBundle(processRoot);
  for (const command of commands) {
    assert.ok(files[`.agents/skills/${command.name}/SKILL.md`], `.agents/skills/${command.name}/SKILL.md is missing from the bundle`);
  }
  const target = fixtureDir("gdd-install-");
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const installed = install(target);
  assert.equal(installed.ok, true, JSON.stringify(installed).slice(0, 300));
  for (const command of commands) {
    const path = `.agents/skills/${command.name}/SKILL.md`;
    assert.equal(readFileSync(join(target, path), "utf8"), files[path].toString("utf8"), path);
  }
});

// verifies: B-5198724b
test("installing leaves an adopter's own similarly-named agent alone", (t) => {
  const target = fixtureDir("gdd-install-");
  t.after(() => rmSync(target, { recursive: true, force: true }));
  // The gdd- prefix exists so this file is a different agent, not a collision.
  const theirs = join(target, ".claude/agents/ui-prototyper.md");
  mkdirSync(join(target, ".claude/agents"), { recursive: true });
  writeFileSync(theirs, "---\nname: ui-prototyper\ndescription: Ours.\n---\n\nWe wrote this.\n");
  install(target);
  assert.equal(readFileSync(theirs, "utf8"), "---\nname: ui-prototyper\ndescription: Ours.\n---\n\nWe wrote this.\n");
  assert.ok(readFileSync(join(target, `.claude/agents/${NAME}.md`), "utf8").length > 0);
});

function rawOverride(text) {
  const root = fixtureDir("gdd-agents-crlf-");
  mkdirSync(join(root, "agents"), { recursive: true });
  writeFileSync(join(root, "agents", `${NAME}.md`), text);
  return root;
}

// verifies: B-76a57add
test("an agent source checked out with CRLF line endings renders exactly as its LF form", (t) => {
  const lf = `---\nname: ${NAME}\ndescription: An overriding agent.\n---\n\nPrototype in Vue.\nKeep it small.\n`;
  const lfRoot = rawOverride(lf);
  const crlfRoot = rawOverride(lf.replace(/\n/g, "\r\n"));
  t.after(() => {
    rmSync(lfRoot, { recursive: true, force: true });
    rmSync(crlfRoot, { recursive: true, force: true });
  });
  const expected = renderSurfaces(processRoot, lfRoot);
  const actual = renderSurfaces(processRoot, crlfRoot);
  for (const path of SURFACES) assert.equal(actual[path], expected[path], path);
});

// verifies: B-76a57add
test("a surface file whose only difference is CRLF line endings is not reported stale", (t) => {
  const root = fixtureDir("gdd-surfaces-crlf-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(renderSurfaces(processRoot, root))) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content.replace(/\n/g, "\r\n"));
  }
  assert.deepEqual(surfaceDrift(processRoot, root), []);
});

// verifies: B-76a57add
test("an agent source with bare CR line endings is still refused as having no frontmatter", (t) => {
  const root = rawOverride(`---\rname: ${NAME}\rdescription: An overriding agent.\r---\r\rBody.\r`);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => renderSurfaces(processRoot, root), (error) => error.code === "agent_incomplete");
});

// verifies: B-76a57add
test("a command source checked out with CRLF line endings reads exactly as its LF form", (t) => {
  const lf = "---\nname: example\ndescription: An example command.\n---\n\nRun the example.\nThen stop.\n";
  const roots = [lf, lf.replace(/\n/g, "\r\n")].map((text) => {
    const root = fixtureDir("gdd-commands-crlf-");
    mkdirSync(join(root, "interfaces/commands"), { recursive: true });
    writeFileSync(join(root, "interfaces/commands/example.md"), text);
    return root;
  });
  t.after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));
  const [expected, actual] = roots.map((root) => readCommands(root));
  assert.equal(expected[0].name, "example");
  assert.deepEqual(actual, expected);
});
