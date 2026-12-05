// Process designer: Rodney Willis
// certify.sh reaches every rung `models resolve` calls reachable, whatever
// the path to it looks like, and install writes scripts/ as 0755 whatever the
// umask. Three root causes, each with its siblings: ladder fields taken as raw
// JSON text instead of decoded; relative PATH entries and command paths
// reinterpreted after `cd "$WS"`; a creation mode filtered by the umask. Kept
// apart from certify-script.test.mjs so the timing work there merges cleanly.

import { fixtureDir } from "./fixture-temp.mjs";
import { populateToolBin, windowsGitBash, withPath } from "./fakegit-fixture.mjs";
import { helperOnPosix } from "./certify-script-fixture.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const script = fileURLToPath(new URL("../scripts/certify.sh", import.meta.url));
const ANSWER = '#!/bin/sh\nprintf "VERDICT: PASS\\n"\n';

function acpAnswer(text, { stderrText = "", exitCode = 0, viaSh = false } = {}) {
  const cfgB64 = Buffer.from(JSON.stringify({ text, stderrText, exitCode })).toString("base64");
  const code = `const cfg=JSON.parse(Buffer.from("${cfgB64}","base64").toString());
const rl=require("node:readline").createInterface({input:process.stdin,crlfDelay:Infinity});
const send=(o)=>process.stdout.write(JSON.stringify(o)+"\\n");
rl.on("line",(line)=>{if(!line.trim())return;const m=JSON.parse(line);
if(m.method==="initialize")return send({jsonrpc:"2.0",id:m.id,result:{protocolVersion:1}});
if(m.method==="session/new")return send({jsonrpc:"2.0",id:m.id,result:{sessionId:"acp-s1"}});
if(m.method==="session/set_config_option")return send({jsonrpc:"2.0",id:m.id,result:{}});
if(m.method==="session/prompt"){send({jsonrpc:"2.0",method:"session/update",params:{sessionId:"acp-s1",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:cfg.text}}}});
if(cfg.stderrText)process.stderr.write(cfg.stderrText);
if(cfg.exitCode){setTimeout(()=>process.exit(cfg.exitCode),25);return;}
send({jsonrpc:"2.0",id:m.id,result:{stopReason:"end_turn"}});}});`;
  if (viaSh) {
    const inline = code.replace(/\n/g, " ");
    return `#!/bin/sh\nexec node -e '${inline}'\n`;
  }
  return `#!/usr/bin/env node\n${code}\n`;
}

function gdd(args, options = {}) {
  const result = spawnSync(process.execPath, [controller, ...args], { encoding: "utf8", ...options });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

/**
 * A workspace linked to this process tree. Init seeds the default ladder;
 * these cases then pin a certifier walk that still starts with codex, then
 * claude, grok and copilot, because each case plants one of those CLIs and
 * expects that walk. The seeded default is asserted in gdd.test.mjs.
 */
function workspace(root, name) {
  const ws = join(root, name);
  mkdirSync(ws);
  const gitInit = spawnSync("git", ["init", "-q"], { cwd: ws, encoding: "utf8" });
  assert.equal(gitInit.status, 0, gitInit.stderr);
  gdd(["--workspace", ws, "init"]);
  gdd(["--workspace", ws, "models", "set", "--role", "certifier",
    "--rung", "codex fixture high", "--rung", "claude fixture low",
    "--rung", "grok grok-4.6 high", "--rung", "copilot fixture high",
    "--approved-by", "tester"]);
  symlinkSync(processRoot, join(ws, ".gdd-controller"), process.platform === "win32" ? "junction" : "dir");
  return ws;
}

function toolsBin(root) {
  const bin = join(root, "bin");
  mkdirSync(bin);
  populateToolBin(bin, ["node", "bash", "sh", "sleep", "tee", "rm", "git"]);
  helperOnPosix({ root, bin });
  return bin;
}

const toPosixPath = (p) => (p ? p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, "/") : "");
const WIN_SYS_POSIX_DIRS = process.platform === "win32"
  ? [join(dirname(dirname(windowsGitBash())), "cmd"), join(dirname(dirname(windowsGitBash())), "usr", "bin")]
      .filter((d) => existsSync(d))
      .map(toPosixPath)
  : [];

function certify(brief, ws, { cwd, env }) {
  const { GDD_CERTIFY_RUNG_TIMEOUT: _inherited, ...base } = process.env;
  const merged = { ...base, ...env };
  const pathVal = Object.prototype.hasOwnProperty.call(env, "PATH") ? env.PATH : merged.PATH;
  if (process.platform === "win32" && typeof pathVal === "string" && (pathVal === "" || pathVal.startsWith(delimiter) || pathVal.endsWith(delimiter) || pathVal.includes(delimiter + delimiter) || pathVal.includes(`${delimiter}.${delimiter}`))) {
    // MSYS2 strips empty ';' PATH entries on the Win32->MSYS boundary; preserve POSIX ':' entries inside Git Bash
    // while retaining Git/cmd and Git/usr/bin at the tail so `git` and `rm` still resolve when PATH is empty/`:`.
    const posixPath = [...pathVal.split(delimiter).map(toPosixPath), ...WIN_SYS_POSIX_DIRS].join(":");
    return spawnSync(windowsGitBash(), ["-c", 'PATH="$1"; shift; cmd="$1"; shift; exec "$cmd" "$@"', "probe", posixPath, script, brief, ws], { cwd, env: withPath(merged, pathVal), encoding: "utf8", timeout: process.platform === "win32" ? 60000 : 20000 });
  }
  return spawnSync(windowsGitBash(), [script, brief, ws], { cwd, env: withPath(merged, pathVal), encoding: "utf8", timeout: process.platform === "win32" ? 60000 : 20000 });
}

function briefIn(root) {
  const brief = join(root, "brief.md");
  writeFileSync(brief, "Consistency sweep brief: GOAL-2026-09-fixture, batch 1 of 1\n");
  return brief;
}

// verifies: B-92c801c6, B-0cca830e, B-6f8ed47f, B-f5280d54
test('private Bash inputs retain ladder state, exact NUL boundaries, output bytes and scratch cleanup', () => {
  for (const kind of ['Certification', 'Consistency sweep']) {
    const marker = kind === 'Certification' ? 'GDD_REPORT_BEGIN' : 'VERDICT: PASS';
    for (const [output, answered] of [
      ['', false], ['unrecognized output\n', false],
      [marker, true], [marker + '\n', true],
      [marker + '\0extra\n', false], ['extra\0' + marker + '\n', false],
      ['\0\n' + marker, true], [marker + '\n\0', true],
      ['\0' + marker + '\0', false],
    ]) {
      const root = fixtureDir('gdd-private-input-');
      const ws = workspace(root, 'ws');
      const bin = toolsBin(root);
      const home = join(root, 'home'); mkdirSync(home);
      const brief = briefIn(root); writeFileSync(brief, kind + ' brief: fixture\n');
      writeFileSync(join(bin, 'codex'), `#!/bin/sh
[ "$TMP" = "$TMPDIR" ] && [ "$TEMP" = "$TMPDIR" ] && [ "$TMPPREFIX" = "$TMPDIR/zsh" ] || exit 9
printf 'scratch=%s\\n' "$TMPDIR" >&2
node -e 'process.stdout.write(Buffer.from("${Buffer.from(output).toString('base64')}", "base64")); process.exitCode=1'
`, { mode: 0o755 });
      writeFileSync(join(bin, 'claude'), `#!/bin/sh\nprintf '%s\\n' '${marker}'\n`, { mode: 0o755 });
      const result = certify(brief, ws, { cwd: root, env: { HOME: home, PATH: bin, TMPDIR: root } });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, new RegExp('answered by ' + (answered ? 'codex' : 'claude')));
      assert.equal(result.stdout, output + (answered ? '' : marker + '\n'));
      const scratch = result.stderr.match(/^scratch=(.+)$/m)?.[1];
      assert.ok(scratch, result.stderr);
      assert.equal(existsSync(scratch), false, 'private scratch removed on answer and fall-through');
      assert.ok(!readdirSync(root).some(name => name.startsWith('gdd-certify-rung-')), 'runner files removed');
    }
  }
});

// verifies: B-6f8ed47f, B-f5280d54, B-2ec16d12
test('private certifier scratch and runner files are removed after watchdog fallback and SIGTERM interrupt', async () => {
  const root = fixtureDir('gdd-private-timeout-');
  const ws = workspace(root, 'ws');
  const bin = toolsBin(root);
  const home = join(root, 'home'); mkdirSync(home);
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\nprintf "scratch=%s\\n" "$TMPDIR" >&2\nwhile :; do sleep 1; done\n', { mode: 0o755 });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh
"${process.execPath}" -e 'const fs=require("fs"),p=require("path"); const d=fs.readdirSync(process.env.TMPDIR).filter((n)=>n.startsWith("gdd-certify-rung-")); if(d.length) process.stderr.write("cfgdir_mode=" + (fs.statSync(p.join(process.env.TMPDIR, d[0])).mode & 0o777) + "\\n");'
printf "VERDICT: PASS\\n"
`, { mode: 0o755 });
  const rungTimeout = process.platform === 'win32' ? '5' : '1';
  const result = certify(briefIn(root), ws, { cwd: root, env: { HOME: home, PATH: bin, TMPDIR: root, GDD_CERTIFY_RUNG_TIMEOUT: rungTimeout } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, new RegExp(`codex .* timed out after ${rungTimeout}s`));
  assert.match(result.stderr, /answered by claude/);
  const scratch = result.stderr.match(/^scratch=(.+)$/m)?.[1];
  assert.ok(scratch, result.stderr);
  assert.equal(existsSync(scratch), false);
  const cfgDirMode = Number(result.stderr.match(/^cfgdir_mode=(\d+)$/m)?.[1]);
  if (process.platform !== 'win32') assert.equal(cfgDirMode, 0o700);
  assert.ok(!readdirSync(root).some(name => name.startsWith('gdd-certify-rung-')));

  if (process.platform !== 'win32') {
    const sigRoot = fixtureDir('gdd-certify-sigterm-');
    const sigWs = workspace(sigRoot, 'ws');
    const sigBin = toolsBin(sigRoot);
    const sigHome = join(sigRoot, 'home'); mkdirSync(sigHome);
    const ready = join(sigRoot, 'ready');
    writeFileSync(join(sigBin, 'codex'), `#!/bin/sh\n: > "${ready}"\nwhile :; do sleep 1; done\n`, { mode: 0o755 });
    const child = spawn(windowsGitBash(), [script, briefIn(sigRoot), sigWs], {
      cwd: sigRoot,
      env: withPath({ ...process.env, HOME: sigHome, PATH: sigBin, TMPDIR: sigRoot }, sigBin),
    });
    const deadline = Date.now() + 10000;
    while (!existsSync(ready) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    assert.equal(existsSync(ready), true, 'codex rung never started before SIGTERM');
    assert.ok(readdirSync(sigRoot).some((n) => n.startsWith('gdd-certify-rung-')));
    child.kill('SIGTERM');
    await new Promise((resolveExit) => child.once('exit', resolveExit));
    assert.deepEqual(readdirSync(sigRoot).filter((name) => name.startsWith('gdd-certify-rung-')), []);
  }
});

for (const [label, ending] of [
  ["a space", " with space"],
  ["a double quote", '"quoted'],
  ["a backslash", "\\slash"],
  ["a tab", "\ttab"],
  ["a newline", "\nline"],
]) {
  // verifies: B-6f8ed47f
  test(`certify.sh runs a copilot download under a HOME holding ${label}`, () => {
    if (process.platform === "win32" && ending !== " with space") {
      // NTFS forbids quotes and control characters in directory names and treats
      // '\' as a path separator, so verify certify.sh's JSON string decoder
      // directly under Git Bash against the JSON.stringify body.
      const sample = `/tmp/home${ending}/.local/share/gh/copilot/copilot`;
      const body = JSON.stringify(sample).slice(1, -1);
      const out = spawnSync(windowsGitBash(), ["-c", 'eval "$(sed -n \'/^json_string()/,/^}/p\' "$1")"; json_string "$2"; printf "%s" "$DECODED"', "probe", script, body], { encoding: "utf8" });
      assert.equal(out.status, 0, out.stderr);
      assert.equal(out.stdout, sample);
      return;
    }
    const root = fixtureDir("gdd-certify-paths-");
    const ws = workspace(root, "ws");
    const bin = toolsBin(root);
    const home = join(root, `home${ending}`);
    const download = join(home, ".local/share/gh/copilot");
    mkdirSync(download, { recursive: true });
    writeFileSync(join(download, "copilot"), ANSWER, { mode: 0o755 });
    const result = certify(briefIn(root), ws, { cwd: root, env: { HOME: home, PATH: bin } });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /VERDICT: PASS/);
    assert.match(result.stderr, /answered by copilot /);
  });
}

// verifies: B-6f8ed47f
test("certify.sh decodes every control character JSON escapes in a copilot download path, and a \\u escape never costs an earlier rung its turn", () => {
  if (process.platform === "win32") {
    const failures = [];
    const probe = [];
    for (let code = 1; code < 0x20; code += 1) {
      const sample = `/tmp/home${String.fromCharCode(code)}x/.local/share/gh/copilot`;
      const body = JSON.stringify(sample).slice(1, -1);
      probe.push([code, sample, body]);
    }
    const bashScript = [
      'eval "$(sed -n \'/^json_string()/,/^}/p\' "$1")"',
      'shift',
      'for body in "$@"; do json_string "$body"; printf "%s\\0" "$DECODED"; done',
    ].join("\n");
    const out = spawnSync(windowsGitBash(), ["-c", bashScript, "probe", script, ...probe.map(([, , b]) => b)], { encoding: "buffer" });
    assert.equal(out.status, 0, String(out.stderr));
    const decoded = String(out.stdout).split("\0").slice(0, probe.length);
    probe.forEach(([code, sample], idx) => {
      if (decoded[idx] !== sample) failures.push(`U+${code.toString(16).padStart(4, "0")}: got ${JSON.stringify(decoded[idx])}`);
    });
    assert.deepEqual(failures, []);
    return;
  }
  const failures = [];
  for (let code = 1; code < 0x20; code += 1) {
    const root = fixtureDir("gdd-certify-paths-");
    const ws = workspace(root, "ws");
    const bin = toolsBin(root);
    const home = join(root, `home${String.fromCharCode(code)}x`);
    const download = join(home, ".local/share/gh/copilot");
    mkdirSync(download, { recursive: true });
    writeFileSync(join(download, "copilot"), ANSWER, { mode: 0o755 });
    const result = certify(briefIn(root), ws, { cwd: root, env: { HOME: home, PATH: bin } });
    if (result.status !== 0 || !/answered by copilot /.test(result.stderr)) failures.push(`U+${code.toString(16).padStart(4, "0")}: ${result.stderr.trim().split("\n").pop()}`);
    // The same HOME with a codex rung ahead of it: parsing the ladder must not
    // fail before the first rung is tried.
    writeFileSync(join(bin, "codex"), ANSWER, { mode: 0o755 });
    const first = certify(briefIn(root), ws, { cwd: root, env: { HOME: home, PATH: bin } });
    if (first.status !== 0 || !/answered by codex /.test(first.stderr)) failures.push(`U+${code.toString(16).padStart(4, "0")} with codex first: ${first.stderr.trim().split("\n").pop()}`);
  }
  assert.deepEqual(failures, []);
});
// A launcher that finds its own interpreter through PATH, as the real CLIs'
// `#!/usr/bin/env node` lines do, so a PATH that stops resolving after the
// cd fails here even when the launcher itself was found.
const ENV_NODE_ANSWER = '#!/usr/bin/env node\nconsole.log("VERDICT: PASS");\n';

for (const pathMode of ["relative", "empty"]) {
  for (const [provider, route] of [
    ["claude", "claude"],
    ["copilot", "copilot"],
    ["copilot", "gh"],
    ["copilot", "download"],
    ["codex", "codex"],
    ["grok", "grok"],
  ]) {
    // verifies: B-6f8ed47f
    test(`certify.sh runs an env-node ${route} launcher found through a ${pathMode} PATH entry, interpreter included, after changing into the workspace`, () => {
      const outer = fixtureDir("gdd-certify-paths-");
      const root = outer;
      const ws = workspace(root, "ws");
      const bin = toolsBin(root);
      const home = join(root, "home");
      mkdirSync(home);
      if (route === "download") {
        mkdirSync(join(home, ".local/share/gh/copilot"), { recursive: true });
        writeFileSync(join(home, ".local/share/gh/copilot/copilot"), ENV_NODE_ANSWER, { mode: 0o755 });
      } else {
        writeFileSync(join(bin, route), route === "grok" ? acpAnswer("VERDICT: PASS\n") : ENV_NODE_ANSWER, { mode: 0o755 });
      }
      // `empty` runs from inside bin with PATH ':' -- the empty entries name
      // the current directory.
      const cwd = pathMode === "empty" ? bin : root;
      const path = pathMode === "empty" ? delimiter : "bin";
      const result = certify(briefIn(root), ws, { cwd, env: { HOME: home, PATH: path } });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /VERDICT: PASS/);
      assert.match(result.stderr, new RegExp(`answered by ${provider} `));
    });
  }
}

const ROUTES = [
  ["claude", "claude"],
  ["copilot", "copilot"],
  ["copilot", "gh"],
  ["copilot", "download"],
  ["codex", "codex"],
  ["grok", "grok"],
];

/** Put a fake for `route` where models resolve will find it. */
function placeFake(route, bin, home, body) {
  if (route === "download") {
    mkdirSync(join(home, ".local/share/gh/copilot"), { recursive: true });
    writeFileSync(join(home, ".local/share/gh/copilot/copilot"), body, { mode: 0o755 });
  } else {
    writeFileSync(join(bin, route), body, { mode: 0o755 });
  }
}

for (const [provider, route] of ROUTES) {
  // verifies: B-6f8ed47f
  test(`certify.sh runs an env-node ${route} launcher through a relative PATH with a relative TMPDIR`, () => {
    const root = fixtureDir("gdd-certify-paths-");
    const ws = workspace(root, "ws");
    const bin = toolsBin(root);
    const home = join(root, "home");
    mkdirSync(home);
    placeFake(route, bin, home, route === "grok" ? acpAnswer("VERDICT: PASS\n") : ENV_NODE_ANSWER);
    mkdirSync(join(root, "tmp"));
    const result = certify(briefIn(root), ws, { cwd: root, env: { HOME: home, PATH: "bin", TMPDIR: "tmp" } });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /VERDICT: PASS/);
    assert.match(result.stderr, new RegExp(`answered by ${provider} `));
  });
}

// The node models resolve found sits in a directory whose absolute name
// holds a colon, which PATH cannot carry: the rung must still hand an
// env-node launcher that node, and leave no link directory behind. TMPDIR is
// colon-free in one case and under the colon directory in the other, where
// the link goes to /tmp instead.
for (const tmpMode of ["plain", "colon"]) {
  for (const [provider, route] of ROUTES) {
    // verifies: B-9f5ce946
    test(`certify.sh runs an env-node ${route} launcher whose node is under a directory whose name holds a colon, with a ${tmpMode} TMPDIR`, () => {
      const outer = fixtureDir("gdd-certify-paths-");
      const ws = workspace(outer, "ws");
      const caller = join(outer, process.platform === "win32" ? "caller_dir" : "caller:dir");
      mkdirSync(caller);
      const bin = toolsBin(caller);
      const home = join(outer, "home");
      mkdirSync(home);
      placeFake(route, bin, home, route === "grok" ? acpAnswer("VERDICT: PASS\n") : ENV_NODE_ANSWER);
      const tmp = tmpMode === "plain" ? join(outer, "tmp") : join(caller, "tmp");
      mkdirSync(tmp);
      const result = certify(briefIn(outer), ws, { cwd: caller, env: { HOME: home, PATH: "bin", TMPDIR: tmp } });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /VERDICT: PASS/);
      assert.match(result.stderr, new RegExp(`answered by ${provider} `));
      assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith("gdd-rung-node-")), [], "the node link directory is removed");
    });
  }
}

for (const [provider, route] of ROUTES) {
  // verifies: B-6f8ed47f
  test(`certify.sh passes a ${route} rung's output through byte for byte, NUL bytes and a verdict after them included`, () => {
    const root = fixtureDir("gdd-certify-paths-");
    const ws = workspace(root, "ws");
    const bin = toolsBin(root);
    const home = join(root, "home");
    mkdirSync(home);
    placeFake(route, bin, home, route === "grok" ? acpAnswer("diagnostic\0\nmore\0\0\nVERDICT: FAIL\n", { stderrText: "err\0tail", exitCode: 7 }) : "#!/bin/sh\nprintf 'diagnostic\\000\\nmore\\000\\000\\nVERDICT: FAIL\\n'\nprintf 'err\\000tail' >&2\nexit 7\n");
    const result = certify(briefIn(root), ws, { cwd: root, env: { HOME: home, PATH: bin } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "diagnostic\0\nmore\0\0\nVERDICT: FAIL\n");
    assert.ok(result.stderr.includes("err\0tail"));
    assert.match(result.stderr, new RegExp(`answered by ${provider} `));
  });
}

// verifies: B-6f8ed47f
test("certify.sh runs a copilot download under a relative HOME after it changes into the workspace", () => {
  const root = fixtureDir("gdd-certify-paths-");
  const ws = workspace(root, "ws");
  const bin = toolsBin(root);
  mkdirSync(join(root, "home/.local/share/gh/copilot"), { recursive: true });
  writeFileSync(join(root, "home/.local/share/gh/copilot/copilot"), ANSWER, { mode: 0o755 });
  const result = certify(briefIn(root), ws, { cwd: root, env: { HOME: "home", PATH: bin } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /answered by copilot /);
});

for (const [provider, fake] of [
  ["claude", "claude"],
  ["copilot", "copilot"],
  ["copilot", "gh"],
  ["codex", "codex"],
  ["grok", "grok"],
]) {
  // verifies: B-6f8ed47f
  test(`certify.sh reaches ${fake === "gh" ? "gh copilot" : fake} through a relative PATH entry when the caller is outside the workspace`, () => {
    const root = fixtureDir("gdd-certify-paths-");
    const ws = workspace(root, "ws");
    const bin = toolsBin(root);
    writeFileSync(join(bin, fake), fake === "grok" ? acpAnswer("VERDICT: PASS\n") : ANSWER, { mode: 0o755 });
    const home = join(root, "home");
    mkdirSync(home);
    const result = certify(briefIn(root), ws, { cwd: root, env: { HOME: home, PATH: "bin" } });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, new RegExp(`answered by ${provider} `));
  });
}

// A launcher whose interpreter, or a helper it runs, is found only through a
// relative, `.` or empty PATH entry that resolves from the caller's
// directory -- never through node's directory, which the rung puts first --
// so a rung that passes such an entry through unchanged after `cd "$WS"`
// looks it up under the workspace and exits command-not-found.
const VIA_HELPER = "#!/bin/sh\nexec gdd-fake-helper\n";
const VIA_INTERPRETER = "#!/usr/bin/env gdd-fake-helper\n";
for (const pathMode of ["relative", "dot", "empty"]) {
  for (const [kind, body] of [["helper", VIA_HELPER], ["interpreter", VIA_INTERPRETER]]) {
    for (const [provider, route] of ROUTES) {
      // verifies: B-243b80b1
      test(`certify.sh runs a ${route} launcher whose ${kind} is found only through a ${pathMode} PATH entry from the caller's directory`, () => {
        const root = fixtureDir("gdd-certify-paths-");
        const ws = workspace(root, "ws");
        const bin = toolsBin(root);
        const home = join(root, "home");
        mkdirSync(home);
        placeFake(route, bin, home, body);
        const tools = join(root, "tools");
        mkdirSync(tools);
        writeFileSync(join(tools, "gdd-fake-helper"), route === "grok" ? acpAnswer("VERDICT: PASS\n", { viaSh: true }) : ANSWER, { mode: 0o755 });
        // `relative` names tools from root; `dot` and `empty` run from inside
        // tools, where `.` and an empty entry both name the current directory.
        const cwd = pathMode === "relative" ? root : tools;
        const path = { relative: ["bin", "tools"].join(delimiter), dot: [bin, "."].join(delimiter), empty: `${bin}${delimiter}` }[pathMode];
        const result = certify(briefIn(root), ws, { cwd, env: { HOME: home, PATH: path } });
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /VERDICT: PASS/);
        assert.match(result.stderr, new RegExp(`answered by ${provider} `));
      });
    }
  }
}

for (const route of ["live", "archive"]) {
  for (const mask of [0o077, 0o111]) {
    // verifies: B-6f8ed47f, B-5198724b
    test(`install from the ${route} tree writes scripts/certify.sh as 0755 under umask ${mask.toString(8).padStart(3, "0")}, and again over that install`, () => {
      const root = fixtureDir("gdd-certify-install-");
      const target = join(root, "target");
      // A throwaway process-source workspace: the release record package
      // writes beside its archive never lands in this repository, and a
      // live-tree install passes even when this suite runs from an adopter.
      const source = join(root, "source");
      mkdirSync(source);
      writeFileSync(join(source, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
      const from = ["--workspace", source];
      if (route === "archive") {
        const archive = join(root, "GDD.zip");
        gdd(["package", "--workspace", source, "--output", archive, "--version", "1.0.0"]);
        from.push("--from", archive);
      }
      // A umask that strips execute bits (111) also strips them from the
      // directories a fresh install creates, so that case reinstalls over a
      // tree installed first under the caller's own umask.
      if (mask === 0o111) gdd(["install", "--target", target, ...from]);
      const previous = process.umask(mask);
      try {
        gdd(["install", "--target", target, ...from]);
        const expectedExec = process.platform === "win32" ? 0o666 : 0o755;
        const expectedData = process.platform === "win32" ? 0o666 : 0o644;
        assert.equal(statSync(join(target, ".gdd-controller/scripts/certify.sh")).mode & 0o777, expectedExec, "first install under this umask");
        gdd(["install", "--target", target, ...from]);
        assert.equal(statSync(join(target, ".gdd-controller/scripts/certify.sh")).mode & 0o777, expectedExec, "reinstall");
        assert.equal(statSync(join(target, ".gdd-controller/gdd.mjs")).mode & 0o777, expectedData, "a non-script file keeps 0644");
      } finally {
        process.umask(previous);
      }
    });
  }
}
