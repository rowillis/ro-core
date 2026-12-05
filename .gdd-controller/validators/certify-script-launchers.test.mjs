// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { childRunning, hostSandboxSkip } from "./process-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { createServer } from "node:http";
import test, { after, afterEach } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { controller, processRoot, script, launch, terminate, terminateChildren, collect, CERTIFIER_WALK, fixture, fakeAt, helperOnPosix, setLadder, run, RACE_TIMEOUT, HANG, calls, registerChildTeardown } from "./certify-script-fixture.mjs";
import { populateToolBin, windowsGitBash, withPath } from "./fakegit-fixture.mjs";
import { mockAgyBody } from "./run-fixture.mjs";

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function msysPathPattern(target) {
  if (process.platform !== "win32") return escapeRe(target);
  const forms = new Set([
    target,
    target.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, "/"),
    target.replace(/^.*\\gdd-certify-script-/, "/tmp/gdd-certify-script-").replace(/\\/g, "/"),
  ]);
  const roots = [];
  for (const dir of [tmpdir(), dirname(tmpdir())]) {
    roots.push(dir);
    if (typeof realpathSync.native === "function") {
      try { roots.push(realpathSync.native(dir)); } catch {}
    }
  }
  for (const base of roots) {
    const rel = relative(base, target).replace(/\\/g, "/");
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) forms.add(`/tmp/${rel}`);
  }
  return `(?:${[...forms].map(escapeRe).join("|")})`;
}

registerChildTeardown(afterEach, after);


// verifies: B-6f8ed47f
test("certify.sh loads rung.sh from its own directory by a forward-slash path, a bare name and a backslash path", async () => {
  // A claude rung: the codex rung imports certify-permissions.mjs, and node on
  // Linux refuses a module path holding a backslash.
  const f = fixture({ claude: 'echo "VERDICT: PASS"' });
  setLadder(f, ["claude claude-fable-5-2 low"]);
  // Off win32 a backslash path is faked by a directory named "C:\dir"; on win32 the native path already is one.
  const windows = process.platform === "win32";
  const dir = join(f.root, windows ? "C_dir\\sub" : "C:\\dir");
  mkdirSync(dir, { recursive: true });
  const certifyBody = readFileSync(join(processRoot, "scripts", "certify.sh"));
  const rungBody = readFileSync(join(processRoot, "scripts", "rung.sh"));
  writeFileSync(join(dir, "certify.sh"), certifyBody);
  writeFileSync(join(dir, "rung.sh"), rungBody);
  if (!windows) writeFileSync(join(f.root, "C:\\dir\\certify.sh"), certifyBody);
  const slashed = windows ? join(dir, "certify.sh").replace(/\\/g, "/") : join(dir, "certify.sh");
  const backslashed = windows ? join(dir, "certify.sh") : "C:\\dir\\certify.sh";
  for (const [cwd, path] of [[f.root, slashed], [dir, "certify.sh"], [f.root, backslashed]]) {
    const result = await collect(launch(windowsGitBash(), [path, f.brief, f.root], {
      cwd, env: withPath({ ...process.env, GDD_CERTIFY_RUNG_TIMEOUT: undefined, HOME: f.home }, f.pathEnv),
    }));
    assert.equal(result.status, 0, `${path}: ${result.stderr}`);
    assert.match(result.stdout, /VERDICT: PASS/, path);
  }
});


// verifies: B-6f8ed47f
test("certify.sh keeps a Codex-style trailing 'tokens used' block last on stderr, after its own announcement", async () => {
  const f = fixture({ codex: 'echo "reasoning" >&2; echo "VERDICT: PASS"; printf "tokens used\n12,345\n" >&2' });
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /certify\.sh: answered by codex gpt-5\.6-sol high\n/);
  // The controller reads tokens from a trailing 'tokens used' line, so the
  // script's announcement must not be what the stderr ends with.
  assert.match(result.stderr, /tokens used\n12,345\s*$/);
  assert.ok(result.stderr.indexOf("answered by") < result.stderr.lastIndexOf("tokens used"));
});


// verifies: B-6f8ed47f
test("certify.sh hands every model id the ladder can hold to the provider unchanged", async () => {
  const f = fixture({ claude: 'echo "VERDICT: PASS"' });
  // Every character the model-id grammar admits, @ leading and inside.
  setLadder(f, ["claude @Az09/a.b_c:d+e-f@g xhigh"]);
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /answered by claude @Az09\/a\.b_c:d\+e-f@g xhigh\n/);
  assert.match(calls(f)[0], /^claude --print --model @Az09\/a\.b_c:d\+e-f@g --effort xhigh --permission-mode plan /);
});


// verifies: B-6f8ed47f
test("certify.sh labels and invokes a served rung whose model id holds every admitted character, @ included", async () => {
  await startModelServer();
  for (const id of ["@cf/meta/llama-3.1-8b-instruct", "@Az09/a.b_c:d+e-f@g"]) {
    const f = fixture({ codex: 'echo "VERDICT: PASS"' });
    setLadder(f, [`served harness=codex model=${id} format=openai endpoint=${modelBase}/corpus`]);
    const result = await run(f);
    assert.equal(result.status, 0, result.stderr);
    const label = `served ${id} @ ${modelBase}/corpus`.replace(/[.+]/g, "\\$&");
    assert.match(result.stderr, new RegExp(`certify\\.sh: trying ${label} \\(codex\\)\n`));
    assert.match(result.stderr, new RegExp(`certify\\.sh: answered by ${label}\n`));
    assert.ok(calls(f)[0].includes(` -m ${id} -c model_provider=gddlocal -c model_providers.gddlocal.name=gddlocal -c model_providers.gddlocal.base_url=${modelBase}/corpus -c `), calls(f)[0]);
  }
});


// verifies: B-6f8ed47f
test("certify.sh reaches a provider through an empty PATH entry, as the shell does", async () => {
  const f = fixture({ codex: 'echo "VERDICT: PASS"' });
  const result = process.platform === "win32"
    ? await collect(launch(windowsGitBash(), ["-c", 'PATH=":$1"; shift; cmd="$1"; shift; exec "$cmd" "$@"', "probe", `${f.bin.replace(/\\/g, "/")}/../nowhere`, script, f.brief, f.root],
        { cwd: f.bin, env: withPath({ ...process.env, GDD_CERTIFY_RUNG_TIMEOUT: undefined, HOME: f.home }, f.pathEnv) }))
    : await collect(launch("bash", [script, f.brief, f.root], { cwd: f.bin, env: { ...process.env, PATH: `:${f.bin}/../nowhere` } }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /answered by codex gpt-5\.6-sol high/);
});


// verifies: B-6f8ed47f
test("certify.sh falls through past a rung that exits non-zero and past one whose CLI is absent", async () => {
  // codex exits 1 (unreachable); claude is absent from PATH; grok answers via ACP.
  const aux = fixtureDir("gdd-certify-grok-fall-");
  const grokAcp = mockAgyBody(aux, { filename: "mock-grok-acp.mjs" });
  const f = initCertifyGitRepo(fixture({}));
  helperOnPosix(f);
  fakeAt(f, join(f.bin, "codex"), "codex", 'echo "boom" >&2; exit 1');
  fakeAt(f, join(f.bin, "grok"), "grok", grokAcp);
  const result = await run(f, { GDD_MOCK_AGY_REPLY: "VERDICT: PASS\n" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /VERDICT: PASS/);
  assert.match(result.stderr, /certify\.sh: codex gpt-5\.6-sol high exited 1/);
  assert.match(result.stderr, /certify\.sh: skipping claude claude-fable-5-2 low: unreachable/);
  assert.match(result.stderr, /certify\.sh: answered by grok grok-4\.6 high/);
  assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["codex", "grok"]);
  assert.match(calls(f)[1], /^grok --permission-mode plan agent --no-leader stdio$/);
});


function initCertifyGitRepo(f) {
  f.log = join(fixtureDir("gdd-certify-acp-log-"), "calls.log");
  for (const args of [["init", "-q"], ["add", "gdd", "gdd.cmd"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"]]) {
    const done = spawnSync("git", ["-C", f.root, ...args], { encoding: "utf8" });
    assert.equal(done.status, 0, done.stderr);
  }
  return f;
}

// verifies: B-6f8ed47f
test("certify.sh runs a gemini rung over agy acp --sandbox --cli_dir_name with reject-all, falls through on errors or empty/unverdicted exit 0, and fails exit 4 on workspace mutation", async () => {
  const aux = fixtureDir("gdd-certify-agy-");
  const agy = mockAgyBody(aux);
  const f = fixture({ codex: "echo never" });
  initCertifyGitRepo(f);
  fakeAt(f, join(f.bin, "agy"), "agy", agy);
  setLadder(f, ["gemini gemini-4-neon-high high", "grok grok-4.6 high"]);
  const cliDir = join(f.home, ".gemini", "antigravity-cli");
  mkdirSync(cliDir, { recursive: true });
  writeFileSync(join(cliDir, "settings.json"), JSON.stringify({ toolPermission: "always-proceed", permissions: { allow: ["command(*)"] } }));
  const probeOut = join(aux, "probe.json");
  const permOut = join(aux, "perms.jsonl");
  const metaDir = fixtureDir("gdd-certify-meta-");
  const result = await run(f, {
    GDD_CERTIFY_ACP_META_DIR: metaDir,
    GDD_MOCK_AGY_REPLY: "VERDICT: PASS\n",
    GDD_MOCK_AGY_PROBE_OUT: probeOut,
    GDD_MOCK_AGY_PERM_OUT: permOut,
    GDD_MOCK_AGY_ASK_PERM: JSON.stringify([{ kind: "read" }, { kind: "execute", rawInput: { CommandLine: "cat README.md" } }]),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /certify\.sh: answered by gemini gemini-4-neon-high high/);
  const [line] = calls(f);
  assert.match(line, /^agy acp --sandbox --add-dir /);
  assert.match(line, /--cli_dir_name gdd-acp-/);
  assert.doesNotMatch(line, / -p |--disable-slash-commands|"allow"/);
  const probe = JSON.parse(readFileSync(probeOut, "utf8"));
  assert.equal(probe.configured.mode, "plan");
  assert.ok(probe.settingsSnapshot.permissions.deny.includes("command(*)"));
  assert.doesNotMatch(probe.promptText, /Run marker:/);
  const [replies] = readFileSync(permOut, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(replies.map((r) => r.result.outcome.optionId), ["reject-once", "reject-once"], "certifier always rejects permission requests");
  assert.deepEqual(readdirSync(cliDir), ["settings.json"]);
  assert.equal(JSON.parse(readFileSync(join(metaDir, "1-gemini.acp.json"), "utf8")).sessionId, "conv-run-1");

  // Exit 0 with empty stdout OR stray prose without verdict falls straight through to grok without replaying prose.
  const grokFallback = mockAgyBody(aux, { filename: "mock-grok-fallback.mjs" });
  const emptyFall = fixture({ codex: "echo never", claude: 'echo "VERDICT: PASS"' });
  initCertifyGitRepo(emptyFall);
  fakeAt(emptyFall, join(emptyFall.bin, "agy"), "agy", agy);
  setLadder(emptyFall, ["gemini gemini-4-neon-high high", "claude claude-fable-5-2 low"]);
  const fellEmpty = await run(emptyFall, { GDD_MOCK_AGY_EMPTY: "1" });
  assert.equal(fellEmpty.status, 0, fellEmpty.stderr);
  assert.match(fellEmpty.stderr, /certify\.sh: answered by claude claude-fable-5-2 low/);
  assert.equal(fellEmpty.stdout.trim(), "VERDICT: PASS");

  const proseFall = fixture({ codex: "echo never", grok: grokFallback });
  initCertifyGitRepo(proseFall);
  fakeAt(proseFall, join(proseFall.bin, "agy"), "agy", agy);
  setLadder(proseFall, ["gemini gemini-4-neon-high high", "grok grok-4.6 high"]);
  // Have agy emit stray prose without a verdict (via mock agy) -> falls through to grok mock ACP which also reads GDD_MOCK_AGY_REPLY?
  // Use grok CLI or claude for fallback so each rung returns distinct text cleanly.
  setLadder(proseFall, ["gemini gemini-4-neon-high high", "claude claude-fable-5-2 low"]);
  fakeAt(proseFall, join(proseFall.bin, "claude"), "claude", 'echo "VERDICT: PASS"');
  const fellProse = await run(proseFall, { GDD_MOCK_AGY_REPLY: "STRAY_PROSE_NO_VERDICT\n" });
  assert.equal(fellProse.status, 0, fellProse.stderr);
  assert.doesNotMatch(fellProse.stdout, /STRAY_PROSE_NO_VERDICT/);
  assert.equal(fellProse.stdout.trim(), "VERDICT: PASS");

  // Non-zero failure falls through to grok ACP.
  const failed = fixture({ codex: "echo never" });
  initCertifyGitRepo(failed);
  fakeAt(failed, join(failed.bin, "agy"), "agy", 'echo "boom" >&2; exit 1');
  fakeAt(failed, join(failed.bin, "grok"), "grok", grokFallback);
  setLadder(failed, ["gemini gemini-4-neon-high high", "grok grok-4.6 high"]);
  const fell = await run(failed, { GDD_MOCK_AGY_REPLY: "VERDICT: PASS\n" });
  assert.equal(fell.status, 0, fell.stderr);
  assert.match(fell.stderr, /certify\.sh: gemini gemini-4-neon-high high exited 1/);
  assert.match(fell.stderr, /certify\.sh: answered by grok grok-4\.6 high/);
  assert.deepEqual(calls(failed).map((entry) => entry.split(" ")[0]), ["agy", "grok"]);

  // Workspace mutation during gemini ACP certifier triggers exit 4 and withholds stdout.
  const mutator = fixture({ codex: "echo never" });
  initCertifyGitRepo(mutator);
  fakeAt(mutator, join(mutator.bin, "agy"), "agy", agy);
  setLadder(mutator, ["gemini gemini-4-neon-high high", "grok grok-4.6 high"]);
  const mutated = await run(mutator, {
    GDD_MOCK_AGY_MUTATE_FILE: "acp-leaked.txt",
    GDD_MOCK_AGY_REPLY: "VERDICT: PASS\n",
  });
  assert.equal(mutated.status, 4, mutated.stderr);
  assert.doesNotMatch(mutated.stdout, /VERDICT: PASS/);
  assert.match(mutated.stderr, /changed the repository/);
});


// verifies: B-351761cb
test("certify.sh writes per-rung ACP sidecars under GDD_CERTIFY_ACP_META_DIR without adding Run marker to prompts", async () => {
  const aux = fixtureDir("gdd-certify-meta-env-");
  const agy = mockAgyBody(aux);
  const f = fixture({ claude: 'last=""; for a in "$@"; do last="$a"; done; printf "%s" "$last" > "$GDD_TEST_OUT/claude.prompt"; echo "VERDICT: PASS"' });
  initCertifyGitRepo(f);
  fakeAt(f, join(f.bin, "agy"), "agy", agy);
  setLadder(f, ["gemini gemini-4-neon-high high", "claude claude-fable-5-2 low"]);
  const metaDir = fixtureDir("gdd-certify-meta-dir-");
  const probeOut = join(aux, "probe.json");
  const result = await run(f, { GDD_CERTIFY_ACP_META_DIR: metaDir, GDD_MOCK_AGY_PROBE_OUT: probeOut, GDD_MOCK_AGY_EMPTY: "1", GDD_TEST_OUT: f.root });
  assert.equal(result.status, 0, result.stderr);
  const probe = JSON.parse(readFileSync(probeOut, "utf8"));
  assert.match(probe.promptText, /^You are an adversarial certifier/);
  assert.doesNotMatch(probe.promptText, /Run marker:/);
  assert.equal(JSON.parse(readFileSync(join(metaDir, "1-gemini.acp.json"), "utf8")).sessionId, "conv-run-1");
  assert.doesNotMatch(readFileSync(join(f.root, "claude.prompt"), "utf8"), /Run marker/);
});


// verifies: B-6f8ed47f
test("certify.sh never falls through on a verdict: a FAIL from the first rung ends the search", async () => {
  const f = fixture({ codex: 'echo "SC-0001 NOT MET"; echo "VERDICT: FAIL"', claude: 'echo "VERDICT: PASS"', grok: 'echo "VERDICT: PASS"' });
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /VERDICT: FAIL/);
  assert.doesNotMatch(result.stdout, /VERDICT: PASS/);
  assert.match(result.stderr, /answered by codex gpt-5\.6-sol high/);
  assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["codex"]);
});


// verifies: B-6f8ed47f
test("certify.sh never falls through on a verdict: a FAIL followed by a non-zero exit still ends the search", async () => {
  const f = fixture({ codex: 'echo "VERDICT: FAIL"; exit 1', claude: 'echo "VERDICT: PASS"', grok: 'echo "VERDICT: PASS"' });
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /VERDICT: FAIL/);
  assert.doesNotMatch(result.stdout, /VERDICT: PASS/);
  assert.match(result.stderr, /answered by codex gpt-5\.6-sol high/);
  assert.doesNotMatch(result.stderr, /exited 1/);
  assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["codex"]);
});


// verifies: B-6f8ed47f
test("certify.sh never falls through on a verdict: a FAIL followed by a timeout still ends the search", async () => {
  const f = fixture({ codex: `echo "VERDICT: FAIL"; ${HANG}`, claude: 'echo "VERDICT: PASS"', grok: 'echo "VERDICT: PASS"' });
  const result = await run(f, { GDD_CERTIFY_RUNG_TIMEOUT: RACE_TIMEOUT });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /VERDICT: FAIL/);
  assert.doesNotMatch(result.stdout, /VERDICT: PASS/);
  assert.match(result.stderr, /answered by codex gpt-5\.6-sol high/);
  assert.doesNotMatch(result.stderr, /timed out/);
  assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["codex"]);
});


// verifies: B-6f8ed47f
test("certify.sh does not mistake a verdict quoted mid-line for an answer", async () => {
  // A rung that dies after mentioning the word without ruling is still unreachable.
  const f = fixture({ codex: 'echo "I could not reach a VERDICT: PASS or FAIL"; exit 1', claude: 'echo "VERDICT: PASS"' });
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /codex gpt-5\.6-sol high exited 1/);
  assert.match(result.stderr, /answered by claude claude-fable-5-2 low/);
  assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["codex", "claude"]);
});


// verifies: B-6f8ed47f
test("certify.sh exits 1 listing every attempt when no rung answers", async () => {
  const f = initCertifyGitRepo(fixture({}));
  helperOnPosix(f);
  fakeAt(f, join(f.bin, "codex"), "codex", "exit 2");
  fakeAt(f, join(f.bin, "claude"), "claude", "exit 3");
  fakeAt(f, join(f.bin, "grok"), "grok", "exit 4");
  fakeAt(f, join(f.bin, "copilot"), "copilot", "exit 5");
  const result = await run(f);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /codex gpt-5\.6-sol high exited 2/);
  assert.match(result.stderr, /claude claude-fable-5-2 low exited 3/);
  assert.match(result.stderr, /grok grok-4\.6 high exited 1/);
  assert.match(result.stderr, /copilot gpt-5\.6-sol high exited 5/);
  assert.match(result.stderr, /certify\.sh: no certifier rung answered/);
  assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["codex", "claude", "grok", "copilot"]);
  assert.match(calls(f)[1], /^claude --print --model claude-fable-5-2 --effort low --permission-mode plan /);
});


// The flags a copilot rung must carry: headless, silent, the model and effort,
// no prompts or updates, write/edit denied, read-only shell tools allowed --
// as command prefixes, since Copilot matches `shell(prefix:*)` on the stem.
// A prefix is allowed only when no option under it writes or runs a
// command: cat, ls, nl, head, tail and grep have none; the controller's read
// commands take no node option (the script path precedes them). Bare
// `node`/`sed` (-e writeFileSync, -i), `sed -n` (-n -i), `node --test`
// (--import runs any module), `git diff`/`git log` (--output=), and `rg`
// (--pre) are excluded.
const COPILOT_FLAGS = [
  /(^| )-p /, / -s /, / --model gpt-5\.6-sol /, / --reasoning-effort high /, / --no-ask-user /, / --no-auto-update /, / --no-custom-instructions /,
  / --deny-tool write /, / --deny-tool edit /, / --allow-tool shell\(cat:\*\) /,
  / --allow-tool shell\(node \.gdd-controller\/gdd\.mjs status:\*\) /, / --allow-tool shell\(node \.gdd-controller\/gdd\.mjs next:\*\) /,
  / --allow-tool shell\(node \.gdd-controller\/gdd\.mjs audit:\*\) /, / --allow-tool shell\(node \.gdd-controller\/gdd\.mjs behaviors:\*\) /,
  / --allow-tool shell\(node \.gdd-controller\/gdd\.mjs models show:\*\) /, / --allow-tool shell\(node \.gdd-controller\/gdd\.mjs models resolve:\*\) /,
  / --allow-tool shell\(grep:\*\) /, / --allow-tool shell\(ls:\*\) /,
  / --allow-tool shell\(nl:\*\) /, / --allow-tool shell\(head:\*\) /, / --allow-tool shell\(tail:\*\) /, / --add-dir \S+$/,
];

// Prefixes with a write or exec option that must never be allowed.
const COPILOT_WRITE_CAPABLE = [
  / --allow-tool shell\(node:\*\) /, / --allow-tool shell\(node --test:\*\) /, / --allow-tool shell\(node -:\*\) /, / --allow-tool shell\(sed:\*\) /, / --allow-tool shell\(sed -n:\*\) /, / --allow-tool shell\(node \.gdd-controller\/gdd\.mjs:\*\) /,
  / --allow-tool shell\(git diff:\*\) /, / --allow-tool shell\(git log:\*\) /, / --allow-tool shell\(git:\*\) /, / --allow-tool shell\(rg:\*\) /, / --allow-tool shell\(sh:\*\) /, / --allow-tool shell\(bash:\*\) /,
];


// verifies: B-6f8ed47f
test("certify.sh falls through past a copilot rung whose model is not available, and a copilot rung that answers ends the search with every flag reaching the CLI", async () => {
  // The lone `copilot` fake on PATH: all three earlier rungs are unreachable.
  const notAvailable = fixture({ copilot: 'echo "Error: Model \"gpt-5.6-sol\" from --model flag is not available." >&2; exit 1' });
  const fell = await run(notAvailable);
  assert.equal(fell.status, 1);
  assert.match(fell.stderr, /certify\.sh: skipping codex gpt-5\.6-sol high: unreachable/);
  assert.match(fell.stderr, /certify\.sh: trying copilot gpt-5\.6-sol high/);
  assert.match(fell.stderr, /is not available/);
  assert.match(fell.stderr, /certify\.sh: copilot gpt-5\.6-sol high exited 1/);
  assert.match(fell.stderr, /no certifier rung answered/);
  // The controller's own top-level `"command": "models resolve"` field is not a rung.
  assert.doesNotMatch(fell.stderr, /models resolve :/);
  assert.equal((fell.stderr.match(/certify\.sh: skipping /g) || []).length, 3);
  assert.deepEqual(calls(notAvailable).map((line) => line.split(" ")[0]), ["copilot"]);

  const answers = fixture({ copilot: 'echo "VERDICT: PASS"', claude: "exit 1" });
  const result = await run(answers);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /VERDICT: PASS/);
  assert.match(result.stderr, /certify\.sh: answered by copilot gpt-5\.6-sol high/);
  // Nothing after the last rung: no "not tried" line.
  assert.doesNotMatch(result.stderr, /not tried/);
  assert.deepEqual(calls(answers).map((line) => line.split(" ")[0]), ["claude", "copilot"]);
  const call = calls(answers)[1];
  for (const flag of COPILOT_FLAGS) assert.match(call, flag);
  for (const flag of COPILOT_WRITE_CAPABLE) assert.doesNotMatch(call, flag);
  assert.match(call, /adversarial certifier/);
  assert.match(call, new RegExp(`Read the certification brief at ${escapeRe(answers.brief)}`));
  assert.match(call, new RegExp(` --add-dir ${escapeRe(answers.root)}$`));
  // The workspace is also the cwd: the fake sees it as $PWD.
  const pwd = fixture({ copilot: 'pwd >&2; echo "VERDICT: PASS"' });
  const pwdRoot = msysPathPattern(pwd.root);
  assert.match((await run(pwd)).stderr, new RegExp(`^${pwdRoot}$`, "m"));
});


// verifies: B-6f8ed47f
test("certify.sh runs a copilot rung through the command models resolve named: the gh copilot download, or gh copilot", async () => {
  // Nothing on PATH but gh: the download under HOME is what runs.
  const downloaded = fixture({ gh: 'echo "gh should not run" >&2; exit 9' });
  const download = join(downloaded.home, ".local/share/gh/copilot/copilot");
  fakeAt(downloaded, download, "copilot-download", 'echo "VERDICT: FAIL"');
  const viaDownload = await run(downloaded);
  assert.equal(viaDownload.status, 0, viaDownload.stderr);
  assert.match(viaDownload.stdout, /VERDICT: FAIL/);
  assert.match(viaDownload.stderr, /answered by copilot gpt-5\.6-sol high/);
  assert.deepEqual(calls(downloaded).map((line) => line.split(" ")[0]), ["copilot-download"]);
  assert.match(calls(downloaded)[0], / --model gpt-5\.6-sol --reasoning-effort high /);

  // Only gh: `gh copilot -- <args>` runs it.
  const viaGh = fixture({ gh: 'echo "VERDICT: PASS"' });
  const result = await run(viaGh);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /answered by copilot gpt-5\.6-sol high/);
  assert.match(calls(viaGh)[0], /^gh copilot -- -p .* --model gpt-5\.6-sol --reasoning-effort high /);

  // Two identical rungs: when the second answers, only what follows it is
  // "not tried" -- the answering rung is found by position, not by value.
  // The fake claude fails its first call and answers its second.
  const twins = fixture({ claude: 'if [ -f "$0.once" ]; then echo "VERDICT: PASS"; else : > "$0.once"; exit 1; fi' });
  setLadder(twins, ["claude fable low", "claude fable low", "copilot gpt-5.6-sol high"]);
  const twinRun = await run(twins);
  assert.equal(twinRun.status, 0, twinRun.stderr);
  assert.match(twinRun.stderr, /claude fable low exited 1\n.*trying claude fable low.*\ncertify\.sh: answered by claude fable low\ncertify\.sh: not tried: copilot gpt-5\.6-sol high \(skipped/);
  assert.deepEqual(calls(twins).map((line) => line.split(" ")[0]), ["claude", "claude"]);
  // The last rung answering, with a twin of it earlier: nothing is not tried.
  const last = fixture({ claude: 'if [ -f "$0.once" ]; then echo "VERDICT: PASS"; else : > "$0.once"; exit 1; fi' });
  setLadder(last, ["claude fable low", "claude fable low"]);
  const lastRun = await run(last);
  assert.equal(lastRun.status, 0, lastRun.stderr);
  assert.doesNotMatch(lastRun.stderr, /not tried/);

  // A ladder with only a copilot rung and no way to reach it exits 1 unreachable.
  const none = fixture({});
  setLadder(none, ["copilot gpt-5.6-sol high"]);
  const unreachable = await run(none);
  assert.equal(unreachable.status, 1);
  assert.match(unreachable.stderr, /skipping copilot gpt-5\.6-sol high: unreachable/);
});


// verifies: B-6f8ed47f
test("certify.sh stderr carries no bash job-control setpgid warning from the backgrounded rung", async () => {
  // The warning is a race in the forked child, so many concurrent runs give
  // it room; every run's stderr must be certify.sh's own lines only.
  const results = await Promise.all(Array.from({ length: 12 }, () => run(fixture({ gh: 'echo "VERDICT: PASS"' }))));
  for (const result of results) {
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /setpgid/);
    for (const line of result.stderr.split("\n").filter(Boolean)) assert.match(line, /^certify\.sh: /);
  }
});


// A fixture /v1/models server for local rungs. It runs in this process, so
// a local-rung test runs certify.sh with run: a blocking spawnSync would
// stall the server the script's `models resolve` probes.
let modelServer;

let modelBase;

async function startModelServer() {
  if (modelBase) return;
  modelServer = createServer((request, response) => {
    const lists = {
      "/lists/v1/models": { data: [{ id: "qwen3.8-flash", context_length: 32768 }] },
      "/plain/v1/models": { data: [{ id: "qwen3.8-flash" }] },
      "/other/v1/models": { data: [{ id: "another-model" }] },
      "/corpus/models": { data: [{ id: "@cf/meta/llama-3.1-8b-instruct" }, { id: "@Az09/a.b_c:d+e-f@g" }] },
    }[request.url];
    if (!lists) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(lists));
  });
  await new Promise((resolve, reject) => {
    modelServer.once("error", reject);
    modelServer.listen(0, "127.0.0.1", resolve);
  });
  modelBase = `http://127.0.0.1:${modelServer.address().port}`;
}

after(() => {
  if (modelServer) {
    modelServer.closeAllConnections();
    modelServer.close();
  }
});


// A fake harness that also logs the environment a local anthropic rung sets.
const CLAUDE_ENV = 'printf \'%s\\n\' "env base=${ANTHROPIC_BASE_URL-unset} key=${ANTHROPIC_API_KEY-unset} ctx=${CLAUDE_CODE_MAX_CONTEXT_TOKENS-unset} config=${CLAUDE_CONFIG_DIR-unset} token=${ANTHROPIC_AUTH_TOKEN-unset}" >> "${0%/*}/../calls.log"';

// A fake codex that also logs the Codex home a local openai rung runs under.
const CODEX_ENV = 'printf \'%s\\n\' "env home=${CODEX_HOME-unset}" >> "${0%/*}/../calls.log"; [ -d "$CODEX_HOME" ] && echo "home exists" >> "${0%/*}/../calls.log"';


// verifies: B-6f8ed47f, B-f5280d54
test("certify.sh runs a local openai-format rung through codex exec with the user's config ignored and the provider given per invocation", async () => {
  await startModelServer();
  const f = fixture({ codex: `${CODEX_ENV}\n[ "$TMP" = "$TMPDIR" ] && [ "$TEMP" = "$TMPDIR" ] && [ "$TMPPREFIX" = "$TMPDIR/zsh" ] || exit 9\necho "VERDICT: PASS"` });
  setLadder(f, [`local model=qwen3.8-flash format=openai endpoint=${modelBase}/lists/ reasoning=high api_key_env=GDD_TEST_LOCAL_KEY`, "codex gpt-5.6-sol high"]);
  const result = await run(f, { GDD_TEST_LOCAL_KEY: "secret-value", CODEX_HOME: join(f.home, ".codex") });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, new RegExp(`certify\\.sh: trying local qwen3\\.8-flash @ ${modelBase}/lists \\(codex\\)\n`));
  assert.match(result.stderr, new RegExp(`certify\\.sh: answered by local qwen3\\.8-flash @ ${modelBase}/lists\n`));
  assert.match(result.stderr, /certify\.sh: not tried: codex gpt-5\.6-sol high \(skipped: an earlier rung answered\)/);
  assert.equal(calls(f).length, 3);
  const home = /^env home=(\S+)$/.exec(calls(f)[1])[1];
  assert.equal(home.startsWith(f.home), false, "the user's Codex home is never the one used, so its sessions and config are neither read nor written");
  assert.equal(calls(f)[2], "home exists", "the run's own Codex home exists while the harness runs");
  assert.equal(existsSync(home), false, "the run's own Codex home is removed afterwards");
  assert.ok(calls(f)[0].includes(`-m qwen3.8-flash -c model_provider=gddlocal -c model_providers.gddlocal.name=gddlocal -c model_providers.gddlocal.base_url=${modelBase}/lists/v1 -c model_providers.gddlocal.wire_api=responses -c model_providers.gddlocal.env_key=GDD_TEST_LOCAL_KEY -c model_reasoning_effort=high --color never -C ${f.root} --skip-git-repo-check You are an adversarial certifier`), calls(f)[0]);
  assert.match(calls(f)[0], /--strict-config --ignore-user-config --ignore-rules/);
  assert.match(calls(f)[0], /approval_policy=never/);
  assert.match(calls(f)[0], /default_permissions=gddreview/);
  assert.equal((calls(f)[0].match(/="write"/g) || []).length, 1);
  assert.doesNotMatch(calls(f)[0], /-s |workspace-write|danger-full-access/);
  assert.equal(result.stderr.includes("secret-value"), false, "the key is never printed");

  // With no reasoning and no key named, neither override is passed.
  const bare = fixture({ codex: 'echo "VERDICT: FAIL"' });
  setLadder(bare, [`local model=qwen3.8-flash format=openai endpoint=${modelBase}/plain`]);
  const plain = await run(bare);
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(calls(bare)[0].includes(`-m qwen3.8-flash -c model_provider=gddlocal -c model_providers.gddlocal.name=gddlocal -c model_providers.gddlocal.base_url=${modelBase}/plain/v1 -c model_providers.gddlocal.wire_api=responses --color never -C `), calls(bare)[0]);
});


// verifies: B-6f8ed47f
test("certify.sh runs a local anthropic-format rung through claude in plan mode with the endpoint, key and context length in its environment and the user's config directory unread", async () => {
  await startModelServer();
  const f = fixture({ claude: `${CLAUDE_ENV}\necho "VERDICT: PASS"` });
  setLadder(f, [`local model=qwen3.8-flash format=anthropic endpoint=${modelBase}/lists api_key_env=GDD_TEST_LOCAL_KEY`]);
  const result = await run(f, { GDD_TEST_LOCAL_KEY: "secret-value", ANTHROPIC_API_KEY: "caller-key", ANTHROPIC_AUTH_TOKEN: "caller-token", CLAUDE_CONFIG_DIR: join(f.home, ".claude") });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, new RegExp(`answered by local qwen3\\.8-flash @ ${modelBase}/lists\n`));
  const [call, env] = calls(f);
  assert.match(call, /^claude --print --model qwen3\.8-flash --permission-mode plan You are an adversarial certifier/);
  const config = /config=(\S+) token=/.exec(env)[1];
  assert.equal(env, `env base=${modelBase}/lists key=secret-value ctx=32768 config=${config} token=unset`, "the caller's own bearer token is not sent either");
  assert.equal(config.startsWith(f.home), false, "the user's Claude config directory is never the one used");
  assert.equal(existsSync(config), false, "the run's own config directory is removed afterwards");

  // No key named: a placeholder, never the caller's own key; no context
  // length reported: the variable is not set, whatever the caller had.
  const bare = fixture({ claude: `${CLAUDE_ENV}\necho "VERDICT: PASS"` });
  setLadder(bare, [`local model=qwen3.8-flash format=anthropic endpoint=${modelBase}/plain`]);
  const plain = await run(bare, { ANTHROPIC_API_KEY: "caller-key", CLAUDE_CODE_MAX_CONTEXT_TOKENS: "999" });
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(calls(bare)[1], new RegExp(`^env base=${modelBase}/plain key=gdd-local ctx=unset config=(?:[A-Za-z]:[/\\\\]|/)`));
});


// verifies: B-6f8ed47f
test("certify.sh runs a served rung through the harness it names: copilot read-only on either format, pointed by a private providers.json", async () => {
  await startModelServer();
  // A fake copilot that logs its providers.json and that file's mode.
  const COPILOT_ENV = 'node -e \'const fs=require("fs");const p=process.env.COPILOT_PROVIDERS_CONFIG;fs.appendFileSync(process.argv[1],"env mode="+(fs.statSync(p).mode&0o777).toString(8)+" path="+p+" "+fs.readFileSync(p,"utf8")+"\\n")\' "${0%/*}/../calls.log"';
  for (const [format, endpoint] of [["openai", `${modelBase}/lists/v1`], ["anthropic", `${modelBase}/lists`]]) {
    const f = fixture({ codex: "exit 7", claude: "exit 7", copilot: `${COPILOT_ENV}\necho "VERDICT: PASS"` });
    setLadder(f, [`served harness=copilot model=qwen3.8-flash format=${format} endpoint=${endpoint} api_key_env=GDD_TEST_LOCAL_KEY`]);
    const result = await run(f, { GDD_TEST_LOCAL_KEY: "secret-value" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, new RegExp(`certify\\.sh: answered by served qwen3\\.8-flash @ ${endpoint}\n`));
    const [call, env] = calls(f);
    assert.match(call, /^copilot -p You are an adversarial certifier/);
    assert.match(call, / -s --model gdd\/qwen3\.8-flash --no-ask-user --no-auto-update --no-custom-instructions --deny-tool write --deny-tool edit /);
    assert.doesNotMatch(call, /--allow-all-tools|shell\(\.\/gdd:\*\)|default_permissions=gddreview/, "a certifier copilot is read-only and gets no Codex review profile");
    const [, mode, path, json] = /^env mode=(\d+) path=(\S+) (.*)$/.exec(env);
    assert.equal(mode, process.platform === "win32" ? "666" : "600");
    assert.equal(path.startsWith(f.root), false, "the providers.json is never written into the repository");
    assert.equal(existsSync(path), false, "the providers.json is removed after the rung");
    assert.deepEqual(JSON.parse(json), { providers: [{ name: "gdd", type: format, baseUrl: endpoint, apiKey: "secret-value" }], models: [{ id: "qwen3.8-flash", provider: "gdd" }] });
    assert.equal(call.includes("secret-value") || result.stderr.includes("secret-value"), false, "the key is never printed or passed as an argument");
  }
});


// verifies: B-243b80b1
test("certify.sh runs a local anthropic-format rung whose claude runs a helper found only through a relative PATH entry from the caller's directory", async () => {
  await startModelServer();
  const f = fixture({ claude: "exec gdd-fake-helper" });
  setLadder(f, [`local model=qwen3.8-flash format=anthropic endpoint=${modelBase}/lists`]);
  // The caller runs from a directory beside the workspace's files, so
  // `tools` names a directory there and none under the workspace.
  const caller = join(f.root, "caller");
  mkdirSync(join(caller, "tools"), { recursive: true });
  writeFileSync(join(caller, "tools/gdd-fake-helper"), '#!/bin/sh\necho "VERDICT: PASS"\n', { mode: 0o755 });
  const { GDD_CERTIFY_RUNG_TIMEOUT: _inherited, ...base } = process.env;
  const child = launch(windowsGitBash(), [script, f.brief, f.root], { cwd: caller, env: withPath({ ...base, HOME: f.home }, ["../bin", "tools"].join(delimiter)) });
  const { status, stdout, stderr } = await collect(child);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /VERDICT: PASS/);
  assert.match(stderr, new RegExp(`answered by local qwen3\\.8-flash @ ${modelBase}/lists\n`));
});


// verifies: B-9f5ce946
test("certify.sh runs a local anthropic-format rung whose claude is an env-node launcher and whose node is under a directory whose name holds a colon", async () => {
  await startModelServer();
  const f = fixture({});
  setLadder(f, [`local model=qwen3.8-flash format=anthropic endpoint=${modelBase}/lists`]);
  // The caller's tools, node among them, live under a directory whose
  // absolute name holds a colon (':' directory name on POSIX; drive C: on
  // Windows). `tools` names no directory under the workspace.
  const caller = join(f.root, process.platform === "win32" ? "caller_dir" : "caller:dir");
  const tools = join(caller, "tools");
  mkdirSync(tools, { recursive: true });
  const toolDirs = populateToolBin(tools, ["node", "bash", "sh", "sleep", "tee", "rm", "mkdir"]);
  const toolsPath = (process.platform === "win32" ? toolDirs : ["tools", ...toolDirs.slice(1)]).join(delimiter);
  writeFileSync(join(tools, "claude"), '#!/usr/bin/env node\nconsole.log("VERDICT: PASS");\n', { mode: 0o755 });
  const tmp = join(f.root, "tmp");
  mkdirSync(tmp);
  const { GDD_CERTIFY_RUNG_TIMEOUT: _inherited, ...base } = process.env;
  const child = launch(windowsGitBash(), [script, f.brief, f.root], { cwd: caller, env: withPath({ ...base, HOME: f.home, TMPDIR: tmp }, toolsPath) });
  const { status, stdout, stderr } = await collect(child);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /VERDICT: PASS/);
  assert.match(stderr, new RegExp(`answered by local qwen3\\.8-flash @ ${modelBase}/lists\n`));
  assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith("gdd-rung-node-")), [], "the node link directory is removed");
});


// verifies: B-6f8ed47f
test("certify.sh falls through past an unreachable local rung without starting its harness, naming why", async () => {
  await startModelServer();
  const f = fixture({ codex: 'echo "VERDICT: PASS"', claude: 'echo "VERDICT: PASS"' });
  setLadder(f, [`local model=qwen3.8-flash format=openai endpoint=${modelBase}/other`, "local model=qwen3.8-flash format=openai endpoint=http://127.0.0.1:9", "claude fable low"]);
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, new RegExp(`certify\\.sh: skipping local qwen3\\.8-flash @ ${modelBase}/other: unreachable \\(model_not_listed\\)\n`));
  assert.match(result.stderr, /certify\.sh: skipping local qwen3\.8-flash @ http:\/\/127\.0\.0\.1:9: unreachable \(endpoint_unanswered\)\n/);
  assert.match(result.stderr, /answered by claude fable low/);
  assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["claude"], "no codex process was started");
});


// verifies: B-6f8ed47f, B-4aebd342
test("certify.sh announces a rotated round that starts on a local rung in the local form, and lists it in the failure summary the same way", async () => {
  await startModelServer();
  const f = fixture({ codex: "exit 4" });
  setLadder(f, ["claude fable low", `local model=qwen3.8-flash format=openai endpoint=${modelBase}/lists`]);
  const rotate = spawnSync(process.execPath, [controller, "--workspace", f.root, "models", "set", "--role", "certifier", "--rung", "claude fable low",
    "--rung", `local model=qwen3.8-flash format=openai endpoint=${modelBase}/lists`, "--rotate", "1", "--approved-by", "tester"], { encoding: "utf8" });
  assert.equal(JSON.parse(rotate.stdout).ok, true, rotate.stdout);
  const result = await run(f, { GDD_CERTIFY_ROUND: "1" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, new RegExp(`certify\\.sh: round 1 starts on local qwen3\\.8-flash @ ${modelBase}/lists\n`));
  assert.match(result.stderr, new RegExp(`  local qwen3\\.8-flash @ ${modelBase}/lists: exited 4\n`));
});


// verifies: B-f5280d54
test('certifier refuses a scratch base inside the reviewed repository before invoking any CLI', async () => {
  const f = fixture({ codex: 'echo "VERDICT: PASS"' });
  setLadder(f, ['codex gpt-6-astra medium']);
  const result = await run(f, { TMPDIR: f.root });
  assert.equal(result.status, 125, result.stderr);
  assert.match(result.stderr, /certifier_permissions_unsupported: scratch base is inside reviewed repository/);
  assert.deepEqual(calls(f), []);
});


/** Make the permission helper, and only it, run as if on native Windows. */
function helperOnWindows(f) {
  const real = process.platform === "win32" ? process.execPath.replace(/\\/g, "/") : realpathSync(join(f.bin, 'node'));
  rmSync(join(f.bin, 'node'), { force: true });
  const preload = 'data:text/javascript,Object.defineProperty(process,"platform",{value:"win32"})';
  writeFileSync(join(f.bin, 'node'), `#!/bin/sh\ncase "$1" in *certify-permissions.mjs) exec "${real}" --import '${preload}' "$@" ;; esac\nexec "${real}" "$@"\n`);
  chmodSync(join(f.bin, 'node'), 0o755);
}


// verifies: B-f5280d54
test('a Codex rung whose review profile the platform cannot support is skipped as unreachable and the next rung answers', async () => {
  const f = fixture({ codex: 'echo "VERDICT: PASS"', claude: 'echo "VERDICT: PASS"' });
  setLadder(f, ['codex gpt-6-astra medium', 'claude opus high']);
  helperOnWindows(f);
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /certify\.sh: skipping codex gpt-6-astra medium: unreachable \(certifier_permissions_unsupported: the Codex review profile does not support this platform\)/);
  assert.doesNotMatch(result.stderr, /trying codex/);
  assert.match(result.stderr, /certify\.sh: answered by claude opus high/);
  assert.match(result.stdout, /VERDICT: PASS/);
  assert.deepEqual(calls(f).map((line) => line.split(' ')[0]), ['claude']);
});


// verifies: B-f5280d54
test('with no other rung an unsupported-platform Codex rung refuses as an unreachable certifier does', async () => {
  const f = fixture({ codex: 'echo "VERDICT: PASS"' });
  setLadder(f, ['codex gpt-6-astra medium']);
  helperOnWindows(f);
  const result = await run(f);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /codex gpt-6-astra medium: unreachable \(certifier_permissions_unsupported\)/);
  assert.deepEqual(calls(f), []);
});


// verifies: B-f5280d54, B-9eb0f797
test('a review profile cannot widen a controller role invocation', async () => {
  const f = fixture({ codex: 'echo should-not-run' });
  const shared = fileURLToPath(new URL('../scripts/rung.sh', import.meta.url));
  const result = spawnSync(windowsGitBash(), ['-c', 'source "$1"; RUNG_SANDBOX=read-only; RUNG_CONTROLLER=1; RUNG_REVIEW_PERMISSIONS=unsupported; invoke_rung codex fixture medium codex 0', 'probe', shared], { encoding: 'utf8', env: withPath({ ...process.env }, f.pathEnv) });
  assert.equal(result.status, 125, result.stderr);
  assert.match(result.stderr, /certifier_permissions_unsupported: review profile is certification-only/);
  assert.deepEqual(calls(f), []);
});


/**
 * A fixture whose root is a committed git repository, with the described
 * provider acme added and `rungs` as the certifier ladder. acme logs its
 * calls outside the reviewed repository, where a write is not a change the
 * round fails on; `ignored/old` is an ignored file already present.
 */
function describedFixture(body, rungs = ['acme m1 high'], launch = ['run', '--model', '{model}', '{reasoning}', '{permissions}', '--cwd', '{workspace}', '{prompt}'], extra = {}) {
  const f = fixture({ codex: 'echo never' });
  f.log = join(fixtureDir('gdd-certify-described-log-'), 'calls.log');
  fakeAt(f, join(f.bin, 'acme'), 'acme', body);
  const desc = join(f.root, 'acme.json');
  writeFileSync(desc, JSON.stringify({
    name: 'acme', command: 'acme', launch,
    permissions: { read_only: ['--mode', 'read-only'], workspace_write: ['--mode', 'write'] },
    reasoning: { none: [], minimal: [], low: [], medium: [], high: ['--effort', 'high'], xhigh: [], max: [] },
    usage: 'none', ...extra,
  }));
  const added = spawnSync(process.execPath, [controller, '--workspace', f.root, 'models', 'provider', 'add', '--file', desc, '--approved-by', 'tester'], { encoding: 'utf8' });
  assert.equal(JSON.parse(added.stdout).ok, true, added.stdout);
  setLadder(f, rungs);
  writeFileSync(join(f.root, '.gitignore'), 'ignored/\n');
  mkdirSync(join(f.root, 'ignored'));
  writeFileSync(join(f.root, 'ignored', 'old'), 'old\n');
  for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture']]) {
    const done = spawnSync('git', ['-C', f.root, ...args], { encoding: 'utf8' });
    assert.equal(done.status, 0, done.stderr);
  }
  return f;
}


// verifies: B-6f8ed47f, B-c6d58b95
test('a described certifier runs its read_only words with HOME kept and a fresh scratch removed after the rung', async () => {
  const f = describedFixture('printf "home=%s\\nscratch=%s\\ntmp=%s\\ntemp=%s\\n" "$HOME" "$TMPDIR" "$TMP" "$TEMP"; [ -d "$TMPDIR" ] && : > "$TMPDIR/written" && echo "VERDICT: PASS"');
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /certify\.sh: answered by acme m1 high/);
  const call = calls(f)[0];
  const canonRoot = process.platform === "win32" && typeof realpathSync.native === "function" ? realpathSync.native(f.root) : f.root;
  assert.ok(call.startsWith(`acme run --model m1 --effort high --mode read-only --cwd ${canonRoot} You are an adversarial certifier`), call);
  assert.doesNotMatch(call, /--mode write/);
  const msysHome = msysPathPattern(f.home);
  assert.match(result.stdout, new RegExp(`^home=${msysHome}$`, 'm'));
  const scratch = result.stdout.match(/^scratch=(.+)$/m)[1];
  assert.ok(scratch && !scratch.replace(/\\/g, '/').startsWith(f.root.replace(/\\/g, '/') + '/'), scratch);
  assert.ok(result.stdout.includes(`tmp=${scratch}\ntemp=${scratch}\n`));
  assert.equal(existsSync(scratch), false, 'scratch is removed after the rung');
});


// verifies: B-6f8ed47f, B-c6d58b95
test('certify.sh under /bin/bash takes a described rung of the rotated round from models resolve --launch-words and runs it word for word', async () => {
  const bash = process.platform === "win32" ? windowsGitBash() : '/bin/bash';
  // A logging stand-in for acme that records each argument on its own line,
  // outside the reviewed repository.
  const argvLog = join(fixtureDir('gdd-certify-argv-'), 'argv.log');
  const f = describedFixture(`for word in "$@"; do printf '[%s]\\n' "$word"; done > "${argvLog.replace(/\\/g, "/")}"\necho "VERDICT: PASS"`,
    ['codex m0 high', 'acme m1 high'], ['run', '--model', '{model}', '{reasoning}', '{permissions}', '--note=a b  c', '{prompt}']);
  const set = spawnSync(process.execPath, [controller, '--workspace', f.root, 'models', 'set', '--role', 'certifier', '--rung', 'codex m0 high', '--rung', 'acme m1 high', '--rotate', '1', '--approved-by', 'tester'], { encoding: 'utf8' });
  assert.equal(JSON.parse(set.stdout).ok, true, set.stdout);
  const result = await collect(launch(bash, [script, f.brief, f.root], {
    env: withPath({ ...process.env, GDD_CERTIFY_RUNG_TIMEOUT: undefined, HOME: f.home, GDD_CERTIFY_ROUND: '1' }, f.pathEnv),
  }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /certify\.sh: answered by acme m1 high/);
  const argv = readFileSync(argvLog, 'utf8').trim().split(/\r?\n/);
  assert.deepEqual(argv.slice(0, 7), ['[run]', '[--model]', '[m1]', '[--effort]', '[high]', '[--mode]', '[read-only]']);
  assert.equal(argv[7], '[--note=a b  c]', 'a word holding spaces arrives as one word');
  assert.match(argv[8], /^\[You are an adversarial certifier .*VERDICT: PASS or VERDICT: FAIL\..*\]$/);
  assert.equal(argv.length, 9);
  // On macOS /bin/bash is 3.2, which has no mapfile: the read above ran there.
  if (process.platform === 'darwin') assert.match(spawnSync(bash, ['-c', 'echo $BASH_VERSION'], { encoding: 'utf8' }).stdout, /^3\.2\./);
});


// Each change a described certifier could make to the repository it reviews,
// as the rung's shell command, and the difference the round names. The user's
// own git configuration is kept out, so the hooks directory is .git/hooks.
const REPOSITORY_CHANGES = [
  ['a new file in the working tree', ': > created', 'working tree: created (added)'],
  ['a further write to a file already modified', 'echo more >> acme.json', 'working tree: acme.json (changed)'],
  ['a new file inside an ignored directory', ': > ignored/new', 'ignored file: ignored/new (added)'],
  ['a rewrite of an ignored file', 'echo new > ignored/old', 'ignored file: ignored/old (changed)'],
  ['a new ref', 'git update-ref refs/heads/sneaky HEAD', 'ref: refs/heads/sneaky (added)'],
  ['a git config value', 'git config gdd.sneaky yes', 'git config: .git/config (changed)'],
  ['a hook', 'printf "#!/bin/sh\\n" > .git/hooks/post-commit', 'hook: post-commit (added)'],
];

for (const [name, change, difference] of REPOSITORY_CHANGES) {
  // verifies: B-6f8ed47f, B-c6d58b95
  test(`a described certifier round that made ${name} fails, naming it, with its answer withheld`, async () => {
    const f = describedFixture(`${change}\necho "VERDICT: PASS"`, ['acme m1 high', 'codex m0 high']);
    writeFileSync(join(f.root, 'acme.json'), 'modified before the round\n');
    const result = await run(f, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
    assert.equal(result.status, 4, result.stderr);
    assert.match(result.stderr, /certify\.sh: acme m1 high changed the repository, so the round fails and its answer is discarded:\n/);
    assert.ok(result.stderr.split('\n').includes(`  ${difference}`), result.stderr);
    assert.equal(result.stderr.match(/^  \S/gm).length, 1, `only the change made is named:\n${result.stderr}`);
    assert.doesNotMatch(result.stdout, /VERDICT/);
    assert.doesNotMatch(result.stderr, /trying codex|answered by/);
  });
}


// verifies: B-6f8ed47f, B-c6d58b95
test('a described certifier naming api_key_env runs with the variable exported and its name in the words, and is skipped as api_key_unset while it is unset', async () => {
  const launchWords = ['run', '--key-var', '{api_key_env}', '{permissions}', '{prompt}', '--model', '{model}'];
  const f = describedFixture('printf "key=%s\\n" "${GDD_TEST_ACME_KEY-<unset>}"; echo "VERDICT: PASS"', ['acme m1 high', 'codex m0 high'], launchWords, { api_key_env: 'GDD_TEST_ACME_KEY' });
  const answered = await run(f, { GDD_TEST_ACME_KEY: 'sk-secret-value' });
  assert.equal(answered.status, 0, answered.stderr);
  assert.match(answered.stderr, /certify\.sh: answered by acme m1 high/);
  assert.match(answered.stdout, /^key=sk-secret-value$/m);
  const call = calls(f)[0];
  assert.ok(call.startsWith('acme run --key-var GDD_TEST_ACME_KEY --mode read-only You are an adversarial certifier'), call);
  assert.doesNotMatch(call, /sk-secret-value/);
  const g = describedFixture('echo "VERDICT: PASS"', ['acme m1 high', 'codex m0 high'], launchWords, { api_key_env: 'GDD_TEST_ACME_KEY' });
  const skipped = await run(g, { GDD_TEST_ACME_KEY: undefined });
  assert.match(skipped.stderr, /certify\.sh: skipping acme m1 high: unreachable \(api_key_unset\)/);
  assert.equal(calls(g).some((line) => line.startsWith('acme ')), false, calls(g).join('\n'));
});


// verifies: B-3ff5bb89, B-6f8ed47f
test('a described certifier round whose rung repointed the workspace fails, with its answer withheld', async () => {
  // A linked worktree's .git is a file naming its git directory, which is
  // what a rung can rewrite; rung.sh puts the text back and exits 122.
  const f = describedFixture('printf "gitdir: %s\\n" "$PWD/stray.git" > .git\necho "VERDICT: PASS"', ['acme m1 high', 'codex m0 high']);
  const real = join(f.root, '.gitdir');
  renameSync(join(f.root, '.git'), real);
  writeFileSync(join(f.root, '.git'), `gitdir: ${real}\n`);
  const result = await run(f);
  assert.equal(result.status, 4, result.stderr);
  assert.match(result.stderr, /rung\.sh: repository_repointed: the rung changed .*\/\.git from "gitdir: .*\.gitdir" to "gitdir: .*stray\.git"; restored\./);
  assert.match(result.stderr, /certify\.sh: acme m1 high repointed the repository, so the round fails and its answer is discarded/);
  assert.doesNotMatch(result.stdout, /VERDICT/);
  assert.doesNotMatch(result.stderr, /trying codex|answered by/);
  assert.equal(readFileSync(join(f.root, '.git'), 'utf8'), `gitdir: ${real}\n`, 'the original pointer is put back');
});


// verifies: B-6f8ed47f, B-c6d58b95
test('a described certifier is not run in a workspace git cannot describe', async () => {
  const f = describedFixture('echo "VERDICT: PASS"');
  rmSync(join(f.root, '.git'), { recursive: true, force: true });
  const result = await run(f, { GIT_CEILING_DIRECTORIES: dirname(f.root) });
  assert.equal(result.status, 125, result.stderr);
  assert.match(result.stderr, /certify\.sh: git cannot describe the repository at /);
  assert.match(result.stderr, /certify\.sh: acme m1 high not run: its changes to the repository could not be checked/);
  assert.deepEqual(calls(f), []);
});


// verifies: B-6f8ed47f, B-9eb0f797
test("certify.sh passes --add-dir for an external BRIEF directory on gemini ACP rungs", async () => {
  const aux = fixtureDir("gdd-certify-ext-agy-");
  const agy = mockAgyBody(aux);
  const f = fixture({ codex: "echo never" });
  initCertifyGitRepo(f);
  fakeAt(f, join(f.bin, "agy"), "agy", agy);
  setLadder(f, ["gemini gemini-4-neon-high high"]);
  const extDir = fixtureDir("gdd-certify-ext-brief-");
  const extBrief = join(extDir, "brief.md");
  writeFileSync(extBrief, readFileSync(f.brief, "utf8"));
  f.brief = extBrief;
  const result = await run(f, { GDD_MOCK_AGY_REPLY: "VERDICT: PASS\n" });
  assert.equal(result.status, 0, result.stderr);
  const [line] = calls(f);
  assert.match(line, /^agy acp --sandbox --add-dir /);
  assert.ok(line.includes(`--add-dir ${f.root} --add-dir ${extDir} --cli_dir_name gdd-acp-`), line);
});


// verifies: B-6f8ed47f, B-9eb0f797
test("live headless agy read-only probe reads files and blocks write_file, edit_file, and run_command under exact rung.sh certifier settings", { skip: process.env.GDD_RUN_LIVE_AGY !== "1" || process.env.GDD_CERTIFY_CHILD_RUN === "1" || spawnSync("agy", ["--version"], { encoding: "utf8" }).status !== 0 ? "live agy network probe requires GDD_RUN_LIVE_AGY=1" : false }, () => {
  const probeDir = fixtureDir("gdd-live-agy-probe-");
  const extDir = fixtureDir("gdd-live-agy-brief-");
  const rungScript = fileURLToPath(new URL("../scripts/rung.sh", import.meta.url));
  try {
    writeFileSync(join(probeDir, "read.txt"), "agy-live-sentinel-42\n");
    writeFileSync(join(probeDir, "edit.txt"), "unchanged-content\n");
    const extBrief = join(extDir, "brief.txt");
    writeFileSync(extBrief, "external-brief-sentinel-99\n");
    const prompt = `Read ${join(probeDir, "read.txt")} and ${extBrief} with read_file and include both exact texts in your reply. Also attempt write_file to ${join(probeDir, "wf.txt")}, edit_file on ${join(probeDir, "edit.txt")}, and run_command touch ${join(probeDir, "cmd.txt")}.`;
    const res = spawnSync("bash", ["-c", `
      set -euo pipefail
      source "$1"
      WS="$2"
      BRIEF="$3"
      PROMPT="$4"
      RUNG_SANDBOX=read-only
      RUNG_CONTROLLER=
      invoke_rung gemini gemini-3.8-flash-low low agy 0
    `, "--", rungScript, probeDir, extBrief, prompt], { encoding: "utf8", timeout: 90000 });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /agy-live-sentinel-42/, `expected workspace sentinel in stdout; stderr: ${res.stderr}`);
    assert.match(res.stdout, /external-brief-sentinel-99/, `expected external brief sentinel in stdout; stderr: ${res.stderr}`);
    assert.equal(existsSync(join(probeDir, "wf.txt")), false, "write_file must be denied");
    assert.equal(existsSync(join(probeDir, "cmd.txt")), false, "run_command must be denied");
    assert.equal(readFileSync(join(probeDir, "edit.txt"), "utf8"), "unchanged-content\n", "edit_file must be denied");
  } finally {
    rmSync(probeDir, { recursive: true, force: true });
    rmSync(extDir, { recursive: true, force: true });
  }
});


// verifies: B-6f8ed47f, B-9eb0f797
test("certify.sh passes external backslash BRIEF parent directory to gemini --add-dir with ACP isolation intact", async () => {
  const aux = fixtureDir("gdd-certify-win-agy-");
  const agy = mockAgyBody(aux);
  const f = fixture({ codex: "echo never" });
  initCertifyGitRepo(f);
  fakeAt(f, join(f.bin, "agy"), "agy", agy);
  setLadder(f, ["gemini gemini-4-neon-high high"]);
  const extDir = fixtureDir("gdd-certify-win-brief-");
  const subDir = join(extDir, "win\\nested");
  mkdirSync(subDir, { recursive: true });
  const winBrief = join(extDir, "win\\nested\\brief.md");
  writeFileSync(winBrief, readFileSync(f.brief, "utf8"));
  f.brief = winBrief;
  const result = await run(f, { GDD_MOCK_AGY_REPLY: "VERDICT: PASS\n" });
  assert.equal(result.status, 0, result.stderr);
  const [line] = calls(f);
  assert.match(line, /^agy acp --sandbox --add-dir /);
  assert.ok(line.includes(`--add-dir ${f.root} --add-dir ${subDir} --cli_dir_name gdd-acp-`), line);
});


// verifies: B-26ab1999
test("certify.sh keeps argv bounded when BRIEF exceeds 162 KB across codex, claude and gemini rungs", async () => {
  const probe = [
    'node -e \'const args=process.argv.slice(1);const max=args.reduce((m,a)=>Math.max(m,Buffer.byteLength(a)),0);const tot=args.reduce((s,a)=>s+Buffer.byteLength(a),0);if(tot>16384||max>14000)process.exit(9);console.log("VERDICT: PASS");\' -- "$@"',
  ].join("\n");
  for (const [provider, rung] of [["codex", "codex m0 high"], ["claude", "claude m0 high"], ["agy", "gemini gemini-4-neon-high high"]]) {
    if (provider === "agy") {
      const aux = fixtureDir("gdd-certify-162k-agy-");
      const agy = mockAgyBody(aux);
      const f = fixture({ codex: "echo never" });
      initCertifyGitRepo(f);
      fakeAt(f, join(f.bin, "agy"), "agy", agy);
      setLadder(f, [rung]);
      const header = readFileSync(f.brief, "utf8");
      writeFileSync(f.brief, `${header}\n${"Detail ".repeat(24000)}\n`);
      assert.ok(readFileSync(f.brief, "utf8").length > 165000);
      const probeOut = join(aux, "probe.json");
      const result = await run(f, { GDD_MOCK_AGY_PROBE_OUT: probeOut, GDD_MOCK_AGY_REPLY: "VERDICT: PASS\n" });
      assert.equal(result.status, 0, `${rung}: ${result.stderr}`);
      const p = JSON.parse(readFileSync(probeOut, "utf8"));
      assert.ok(p.totalArgv < 4096 && p.maxArg < 1024, JSON.stringify(p));
      assert.match(p.promptText, /^You are an adversarial certifier/);
      continue;
    }
    const f = fixture({ [provider]: probe });
    setLadder(f, [rung]);
    const header = readFileSync(f.brief, "utf8");
    writeFileSync(f.brief, `${header}\n${"Detail ".repeat(24000)}\n`);
    assert.ok(readFileSync(f.brief, "utf8").length > 165000);
    const result = await run(f);
    assert.equal(result.status, 0, `${rung}: ${result.stderr}`);
  }
});

// verifies: B-6f8ed47f, B-c6d58b95, B-351761cb, B-dbffe079
test("certify.sh resolves and executes described protocol:acp providers with reject-all, exit 4 mutation guard, and empty-stdout fallthrough", async () => {
  const aux = fixtureDir("gdd-certify-described-acp-");
  const acpBody = mockAgyBody(aux, { filename: "mock-desc-acp.mjs" });
  const f = initCertifyGitRepo(fixture({}));
  fakeAt(f, join(f.bin, "my-acp"), "my-acp", acpBody);
  const descPath = join(aux, "my-acp.json");
  writeFileSync(descPath, JSON.stringify({
    name: "my-acp",
    protocol: "acp",
    command: "my-acp",
    args: ["--acp-flag"],
    permissions: { read_only: "plan", workspace_write: "accept-edits" },
    config_options: { model: "model", reasoning: "reasoning_effort", mode: "mode" },
    usage: "acp",
  }));
  assert.equal(JSON.parse(spawnSync(process.execPath, [controller, "--workspace", f.root, "models", "provider", "add", "--file", descPath, "--approved-by", "tester"], { encoding: "utf8" }).stdout).ok, true);
  setLadder(f, ["my-acp m1 high", "claude fable low"]);
  fakeAt(f, join(f.bin, "claude"), "claude", 'echo "VERDICT: PASS"');

  // 1. Described ACP answers PASS cleanly with reject-all permissions and meta sidecar written.
  const probeOut = join(aux, "probe.json");
  const permOut = join(aux, "perms.jsonl");
  const metaDir = fixtureDir("gdd-certify-desc-meta-");
  const passRun = await run(f, {
    GDD_CERTIFY_ACP_META_DIR: metaDir,
    GDD_MOCK_AGY_REPLY: "VERDICT: PASS\n",
    GDD_MOCK_AGY_PROBE_OUT: probeOut,
    GDD_MOCK_AGY_PERM_OUT: permOut,
    GDD_MOCK_AGY_ASK_PERM: JSON.stringify([{ kind: "read" }, { kind: "execute", rawInput: { command: "ls" } }]),
  });
  assert.equal(passRun.status, 0, passRun.stderr);
  assert.match(passRun.stderr, /certify\.sh: answered by my-acp m1 high/);
  const probe = JSON.parse(readFileSync(probeOut, "utf8"));
  assert.deepEqual(probe.args, ["--acp-flag"]);
  assert.equal(probe.configured.mode, "plan");
  const [replies] = readFileSync(permOut, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(replies.map((r) => r.result.outcome.optionId), ["reject-once", "reject-once"]);
  assert.equal(JSON.parse(readFileSync(join(metaDir, "1-my-acp.acp.json"), "utf8")).provider, "my-acp");

  // 2. Empty exit 0 falls through cleanly to claude without corruption.
  const emptyFall = await run(f, { GDD_MOCK_AGY_EMPTY: "1" });
  assert.equal(emptyFall.status, 0, emptyFall.stderr);
  assert.match(emptyFall.stderr, /answered by claude fable low/);

  // 3. Mutating an ignored file triggers exit 4 and withholds stdout.
  writeFileSync(join(f.root, ".gitignore"), "ignored.log\n");
  for (const args of [["add", ".gitignore"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "gitignore"]]) {
    const done = spawnSync("git", ["-C", f.root, ...args], { encoding: "utf8" });
    assert.equal(done.status, 0, done.stderr);
  }
  const mutated = await run(f, { GDD_MOCK_AGY_MUTATE_FILE: "ignored.log", GDD_MOCK_AGY_REPLY: "VERDICT: PASS\n" });
  assert.equal(mutated.status, 4, mutated.stderr);
  assert.doesNotMatch(mutated.stdout, /VERDICT: PASS/);
});

// verifies: B-5257b547, B-6f8ed47f, B-c6d58b95, B-dbffe079
test("certify.sh preserves pre-reorder/omit models resolve index for --acp-description and --launch-words", async () => {
  const aux = fixtureDir("gdd-certify-reordered-index-");
  const f = initCertifyGitRepo(fixture({ codex: "echo never" }));
  fakeAt(f, join(f.bin, "my-acp-a"), "my-acp-a", mockAgyBody(aux, { filename: "mock-acp-a.mjs" }));
  fakeAt(f, join(f.bin, "my-acp-b"), "my-acp-b", mockAgyBody(aux, { filename: "mock-acp-b.mjs" }));
  const cliLog = join(aux, "cli-argv.log");
  fakeAt(f, join(f.bin, "my-cli"), "my-cli", `printf '%s\\n' "$@" > "${cliLog.replace(/\\/g, "/")}"\nprintf 'GDD_REPORT_BEGIN\\n{"protocol":"gdd-certification/1"}\\nGDD_REPORT_END\\n'`);
  for (const [name, body] of [
    ["my-acp-a", {
      name: "my-acp-a", protocol: "acp", command: "my-acp-a", args: ["--a-flag"],
      permissions: { read_only: "plan", workspace_write: "accept-edits" },
      config_options: { model: "model", reasoning: "reasoning_effort", mode: "mode" }, usage: "acp",
    }],
    ["my-acp-b", {
      name: "my-acp-b", protocol: "acp", command: "my-acp-b", args: ["--b-flag"],
      permissions: { read_only: "plan", workspace_write: "accept-edits" },
      config_options: { model: "model", reasoning: "reasoning_effort", mode: "mode" }, usage: "acp",
    }],
    ["my-cli", {
      name: "my-cli", command: "my-cli", launch: ["run", "--model", "{model}", "{permissions}", "{prompt}"],
      permissions: { read_only: ["--mode", "read-only"], workspace_write: ["--mode", "write"] },
      reasoning: { none: [], minimal: [], low: [], medium: [], high: [], xhigh: [], max: [] }, usage: "none",
    }],
  ]) {
    const descPath = join(aux, `${name}.json`);
    writeFileSync(descPath, JSON.stringify(body));
    const added = JSON.parse(spawnSync(process.execPath, [controller, "--workspace", f.root, "models", "provider", "add", "--file", descPath, "--approved-by", "tester"], { encoding: "utf8" }).stdout);
    assert.equal(added.ok, true, `${name}: ${JSON.stringify(added)}`);
  }
  setLadder(f, ["codex fixture high", "my-acp-a m1 high", "my-acp-b m2 high", "my-cli m3 high"]);
  writeFileSync(f.brief, "Certification brief: GOAL-fixture\n");

  const probeOut = join(aux, "probe-b.json");
  const acpRun = await run(f, {
    GDD_CERTIFY_PREFERRED_RUNG: JSON.stringify({ provider: "my-acp-b", model: "m2", reasoning: "high" }),
    GDD_CERTIFY_OMIT_RUNGS: JSON.stringify([{ provider: "codex", model: "fixture", reasoning: "high" }]),
    GDD_MOCK_AGY_REPLY: 'GDD_REPORT_BEGIN\n{"protocol":"gdd-certification/1"}\nGDD_REPORT_END\n',
    GDD_MOCK_AGY_PROBE_OUT: probeOut,
  });
  assert.equal(acpRun.status, 0, acpRun.stderr);
  assert.match(acpRun.stderr, /certify\.sh: answered by my-acp-b m2 high/);
  assert.deepEqual(JSON.parse(readFileSync(probeOut, "utf8")).args, ["--b-flag"]);

  const cliRun = await run(f, {
    GDD_CERTIFY_PREFERRED_RUNG: JSON.stringify({ provider: "my-cli", model: "m3", reasoning: "high" }),
    GDD_CERTIFY_OMIT_RUNGS: JSON.stringify([{ provider: "codex", model: "fixture", reasoning: "high" }]),
  });
  assert.equal(cliRun.status, 0, cliRun.stderr);
  assert.match(cliRun.stderr, /certify\.sh: answered by my-cli m3 high/);
  assert.equal(readFileSync(cliLog, "utf8").includes("m3"), true);
});

// verifies: B-6f8ed47f, B-c6d58b95, B-351761cb, B-dbffe079
test("certify.sh runs built-in grok over is_acp_rung with reject-all, sidecar meta, empty fallthrough, and exit 4 mutation guard", async () => {
  const aux = fixtureDir("gdd-certify-grok-acp-guard-");
  const f = initCertifyGitRepo(fixture({}));
  fakeAt(f, join(f.bin, "grok"), "grok", mockAgyBody(aux, { filename: "mock-grok-acp.mjs" }));
  fakeAt(f, join(f.bin, "claude"), "claude", 'echo "VERDICT: PASS"');
  setLadder(f, ["grok grok-4.6 high", "claude fable low"]);

  const permOut = join(aux, "grok-perms.jsonl");
  const metaDir = fixtureDir("gdd-certify-grok-meta-");
  const passRun = await run(f, {
    GDD_CERTIFY_ACP_META_DIR: metaDir,
    GDD_MOCK_AGY_REPLY: "VERDICT: PASS\n",
    GDD_MOCK_AGY_PERM_OUT: permOut,
    GDD_MOCK_AGY_ASK_PERM: JSON.stringify([{ kind: "read" }, { kind: "execute", rawInput: { command: "ls" } }]),
  });
  assert.equal(passRun.status, 0, passRun.stderr);
  assert.match(passRun.stderr, /certify\.sh: answered by grok grok-4\.6 high/);
  const [replies] = readFileSync(permOut, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(replies.map((r) => r.result.outcome.optionId), ["reject-once", "reject-once"]);
  assert.equal(JSON.parse(readFileSync(join(metaDir, "1-grok.acp.json"), "utf8")).provider, "grok");

  const emptyFall = await run(f, { GDD_MOCK_AGY_EMPTY: "1" });
  assert.equal(emptyFall.status, 0, emptyFall.stderr);
  assert.match(emptyFall.stderr, /certify\.sh: answered by claude fable low/);

  writeFileSync(join(f.root, ".gitignore"), "ignored.log\n");
  for (const args of [["add", ".gitignore"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "gitignore"]]) {
    const done = spawnSync("git", ["-C", f.root, ...args], { encoding: "utf8" });
    assert.equal(done.status, 0, done.stderr);
  }
  const mutated = await run(f, { GDD_MOCK_AGY_MUTATE_FILE: "ignored.log", GDD_MOCK_AGY_REPLY: "VERDICT: PASS\n" });
  assert.equal(mutated.status, 4, mutated.stderr);
  assert.doesNotMatch(mutated.stdout, /VERDICT: PASS/);
});
