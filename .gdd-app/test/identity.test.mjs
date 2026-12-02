// Process designer: Rodney Willis
// GET /api/identity tells ./gdd app which workspace a running app serves;
// shortcut-probe.mjs reads it and decides whether to reuse, refuse, or start.
import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../lib/server.mjs";
import { classify, portFrom, probe, run } from "../lib/shortcut-probe.mjs";
import { parsePort } from "../lib/port.mjs";
import { spawn, spawnSync } from "node:child_process";

const workspace = fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/, "");

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function sink() {
  const stream = { text: "", write(chunk) { stream.text += chunk; return true; } };
  return stream;
}

// verifies: B-b583922a
test("GET /api/identity answers the app name and the resolved workspace; every other method is 405", async (t) => {
  const server = createApp(workspace);
  const port = await listen(server);
  t.after(() => closeServer(server));
  const response = await fetch(`http://127.0.0.1:${port}/api/identity`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'none'");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(await response.json(), { app: "gdd-app", workspace: realpathSync(workspace) });
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    const refused = await fetch(`http://127.0.0.1:${port}/api/identity`, { method, body: method === "DELETE" ? undefined : "{}" });
    assert.equal(refused.status, 405, method);
    assert.equal((await refused.json()).code, "method_not_allowed", method);
  }
  const { request } = await import("node:http");
  for (const badHeaders of [
    { host: `evil.example:${port}` },
    { origin: "http://evil.example:8080", "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "cross-site" },
  ]) {
    const refused = await new Promise((resolveReq, rejectReq) => {
      const req = request(`http://127.0.0.1:${port}/api/identity`, { method: "GET", headers: badHeaders }, (res) => {
        let raw = "";
        res.on("data", (chunk) => { raw += chunk; });
        res.on("end", () => resolveReq({ status: res.statusCode, body: JSON.parse(raw) }));
      });
      req.on("error", rejectReq);
      req.end();
    });
    assert.equal(refused.status, 403, JSON.stringify(badHeaders));
    assert.equal(refused.body.code, "cross_origin");
  }
});

// verifies: B-b583922a
test("an app started on a symlinked path reports the path the link resolves to", async (t) => {
  const dir = realpathSync(fixtureDir("gdd-identity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(workspace, join(dir, "link"), process.platform === "win32" ? "junction" : undefined);
  const server = createApp(join(dir, "link"));
  const port = await listen(server);
  t.after(() => closeServer(server));
  const body = await (await fetch(`http://127.0.0.1:${port}/api/identity`)).json();
  assert.equal(body.workspace, realpathSync(workspace));
});

// verifies: B-18250656
test("classify accepts only a 200 carrying app gdd-app and a string workspace", () => {
  assert.deepEqual(classify(200, JSON.stringify({ app: "gdd-app", workspace: "/w" })), { kind: "gdd", workspace: "/w" });
  const foreign = [
    [404, JSON.stringify({ app: "gdd-app", workspace: "/w" })],
    [200, "not json"],
    [200, "null"],
    [200, "[]"],
    [200, JSON.stringify({ app: "other", workspace: "/w" })],
    [200, JSON.stringify({ app: "gdd-app", workspace: 7 })],
    [200, JSON.stringify({ app: "gdd-app" })],
    [200, ""],
  ];
  for (const [status, body] of foreign) assert.deepEqual(classify(status, body), { kind: "foreign" }, `${status} ${body}`);
});

// verifies: B-18250656
test("portFrom reads the first --port with the parser gdd-app.mjs binds with", () => {
  assert.equal(portFrom([]), 4180);
  assert.equal(portFrom(["--no-open"]), 4180);
  assert.equal(portFrom(["--port", "5000"]), 5000);
  assert.equal(portFrom(["--port", "5000", "--port", "6000"]), 5000);
  assert.equal(portFrom(["--port", "05000"]), 5000, "leading zeros are the same decimal port");
  assert.equal(portFrom(["--port", "0000000000065535"]), 65535);
  assert.equal(portFrom(["--port", "0"]), 0);
  for (const value of ["65536", "abc", "12.5", "-1", "0x10", "1e3", " 80", "80 ", "+80", "", "999999"]) {
    assert.equal(portFrom(["--port", value]), null, value);
  }
  assert.equal(portFrom(["--port"]), null);
  assert.equal(portFrom(["--port=5000"]), 5000);
  assert.equal(portFrom(["--port=5000", "--port", "6000"]), 5000, "the first spelling wins");
  assert.equal(portFrom(["--port", "6000", "--port=5000"]), 6000, "the first spelling wins");
  assert.equal(portFrom(["--port=05000"]), 5000);
  assert.equal(portFrom(["--port=1"]), 1);
  assert.equal(portFrom(["--port=65535"]), 65535);
  assert.equal(portFrom(["--port=0"]), 0);
  for (const value of ["65536", "abc", "12.5", "-1", "0x10", "1e3", " 80", "80 ", "+80", "", "999999", "=5"]) {
    assert.equal(portFrom([`--port=${value}`]), null, value);
  }
  assert.equal(portFrom(["--port:"]), 4180, "a spelling that is neither --port nor --port= is not a port");
  assert.equal(portFrom(["--ports=5"]), 4180);
});

// verifies: B-18250656
test("gdd-app.mjs binds exactly the ports parsePort accepts and refuses the rest before binding", () => {
  const bin = fileURLToPath(new URL("../bin/gdd-app.mjs", import.meta.url));
  for (const value of ["0x10", "1e3", "65536", "-1", "12.5", "abc"]) {
    assert.equal(parsePort(value), null, value);
    const result = spawnSync(process.execPath, [bin, "--no-open", "--workspace", workspace, "--port", value], { encoding: "utf8", timeout: 20_000 });
    assert.equal(result.status, 1, value);
    assert.equal(result.stderr, "--port must be a whole number from 0 to 65535\n", value);
  }
});

// verifies: B-18250656
test("gdd-app.mjs refuses a non-number in --port= with the same exit and message as --port", () => {
  const bin = fileURLToPath(new URL("../bin/gdd-app.mjs", import.meta.url));
  const missing = process.platform === "win32" ? "C:\\nonexistent-gdd-port-equals" : "/nonexistent-gdd-port-equals";
  for (const value of ["0x10", "1e3", "65536", "-1", "12.5", "abc", ""]) {
    const equals = spawnSync(process.execPath, [bin, "--no-open", "--workspace", missing, `--port=${value}`], { encoding: "utf8", timeout: 20_000 });
    const space = spawnSync(process.execPath, [bin, "--no-open", "--workspace", missing, "--port", value], { encoding: "utf8", timeout: 20_000 });
    assert.equal(space.status, 1, value);
    assert.equal(equals.status, space.status, value);
    assert.equal(equals.stderr, space.stderr, value);
    assert.equal(equals.stderr, "--port must be a whole number from 0 to 65535\n", value);
  }
});

// verifies: B-18250656
test("probe answers free on a closed port, gdd for an app, foreign for anything else or a silent listener", async (t) => {
  const closed = createServer();
  const closedPort = await listen(closed);
  await closeServer(closed);
  assert.deepEqual(await probe(closedPort), { kind: "free" });

  const app = createApp(workspace);
  const appPort = await listen(app);
  t.after(() => closeServer(app));
  assert.deepEqual(await probe(appPort), { kind: "gdd", workspace: realpathSync(workspace) });

  const silent = createServer(() => { /* never answers */ });
  const silentPort = await listen(silent);
  t.after(() => { silent.closeAllConnections(); return closeServer(silent); });
  assert.deepEqual(await probe(silentPort, { timeoutMs: 200 }), { kind: "foreign" });

  // A listener that keeps sending bytes cannot hold the probe past its deadline.
  const trickle = createServer((request, response) => {
    response.writeHead(200);
    const timer = setInterval(() => response.write(" "), 20);
    response.on("close", () => clearInterval(timer));
  });
  const tricklePort = await listen(trickle);
  t.after(() => { trickle.closeAllConnections(); return closeServer(trickle); });
  const started = Date.now();
  assert.deepEqual(await probe(tricklePort, { timeoutMs: 300 }), { kind: "foreign" });
  assert.ok(Date.now() - started < 2000, "the deadline bounds the whole exchange");
});

// verifies: B-18250656
test("run reuses this workspace's app, opening the browser unless --no-open, and refuses another's", async (t) => {
  const app = createApp(workspace);
  const port = await listen(app);
  t.after(() => closeServer(app));
  const opened = [];
  const out = sink();
  assert.equal(await run(workspace, ["--port", String(port)], { stdout: out, stderr: sink(), open: (url) => opened.push(url) }), 0);
  assert.equal(out.text, `http://127.0.0.1:${port}/\n`);
  assert.deepEqual(opened, [`http://127.0.0.1:${port}/`]);

  opened.length = 0;
  assert.equal(await run(workspace, ["--port", String(port), "--no-open"], { stdout: sink(), stderr: sink(), open: (url) => opened.push(url) }), 0);
  assert.deepEqual(opened, []);

  const elsewhere = realpathSync(fixtureDir("gdd-identity-other-"));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  const err = sink();
  assert.equal(await run(elsewhere, ["--port", String(port), "--no-open"], { stdout: sink(), stderr: err, open: () => {} }), 3);
  assert.equal(err.text, `gdd: port ${port} is in use by another GDD workspace at ${realpathSync(workspace)}; pass --port to choose another.\n`);

  assert.equal(await run(workspace, ["--port", "notaport"], { stdout: sink(), stderr: sink(), open: () => {} }), 4, "an unparseable port is left for gdd-app.mjs to refuse");
  assert.equal(await run(workspace, ["--port", "0"], { stdout: sink(), stderr: sink(), open: () => {} }), 4, "port 0 lets the OS pick; nothing to probe");

  // The same decision holds for every spelling of the port the app would bind.
  const padded = String(port).padStart(7, "0");
  const reused = sink();
  assert.equal(await run(workspace, ["--port", padded, "--no-open"], { stdout: reused, stderr: sink(), open: () => {} }), 0);
  assert.equal(reused.text, `http://127.0.0.1:${port}/\n`);
  assert.equal(await run(elsewhere, ["--port", padded, "--no-open"], { stdout: sink(), stderr: sink(), open: () => {} }), 3);

  const equalsOut = sink();
  assert.equal(await run(workspace, [`--port=${port}`, "--no-open"], { stdout: equalsOut, stderr: sink(), open: () => {} }), 0);
  assert.equal(equalsOut.text, `http://127.0.0.1:${port}/\n`);
  assert.equal(await run(workspace, ["--port=0"], { stdout: sink(), stderr: sink(), open: () => {} }), 4);
  assert.equal(await run(workspace, ["--port=notaport"], { stdout: sink(), stderr: sink(), open: () => {} }), 4);
});

function shortcutChild(args) {
  const child = process.platform === "win32"
    ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/c", join(workspace, "gdd.cmd"), ...args], { cwd: workspace })
    : spawn(join(workspace, "gdd"), args, { cwd: workspace });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  return {
    child,
    kill() {
      if (process.platform === "win32" && child.pid) {
        spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" });
      } else {
        child.kill();
      }
    },
    text: () => ({ stdout, stderr }),
  };
}

function runShortcut(args) {
  const started = shortcutChild(args);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      started.child.kill();
      resolve({ status: "timeout", ...started.text() });
    }, 20_000);
    started.child.on("exit", (status) => {
      clearTimeout(timer);
      resolve({ status, ...started.text() });
    });
  });
}

function readyLine(child, text) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      clearInterval(check);
      reject(new Error(`no ready line; stdout ${JSON.stringify(text().stdout)} stderr ${JSON.stringify(text().stderr)}`));
    }, 5000);
    const check = setInterval(() => {
      const line = text().stdout.split("\n").find((item) => item.startsWith("{"));
      if (!line) return;
      clearInterval(check);
      clearTimeout(timer);
      try { resolve(JSON.parse(line)); } catch (error) { reject(error); }
    }, 20);
    child.on("exit", (status) => {
      clearInterval(check);
      clearTimeout(timer);
      reject(new Error(`exited ${status} before ready; stdout ${JSON.stringify(text().stdout)} stderr ${JSON.stringify(text().stderr)}`));
    });
  });
}

// verifies: B-18250656, B-be1c29d8
test("./gdd app --port=<n> probes and binds that port the same way --port <n> does, and a non-number is refused in both spellings", async (t) => {
  const app = createApp(workspace);
  const port = await listen(app);
  t.after(() => closeServer(app));
  const reused = await runShortcut(["app", "--no-open", `--port=${port}`]);
  assert.equal(reused.status, 0, reused.stderr);
  assert.equal(reused.stdout, `http://127.0.0.1:${port}/\n`);
  const reusedSpace = await runShortcut(["app", "--no-open", "--port", String(port)]);
  assert.equal(reusedSpace.status, reused.status);
  assert.equal(reusedSpace.stdout, reused.stdout);

  const free = createServer();
  const bound = await listen(free);
  await closeServer(free);
  const started = shortcutChild(["app", "--no-open", `--port=${bound}`]);
  t.after(() => started.kill());
  const info = await readyLine(started.child, started.text);
  assert.equal(info.url, `http://127.0.0.1:${bound}`);
  const identity = await fetch(`${info.url}/api/identity`);
  assert.equal(identity.status, 200);
  assert.equal((await identity.json()).workspace, realpathSync(workspace));

  const startedSpace = shortcutChild(["app", "--no-open", "--port", "0"]);
  t.after(() => startedSpace.kill());
  const spaceInfo = await readyLine(startedSpace.child, startedSpace.text);
  assert.match(spaceInfo.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.notEqual(spaceInfo.url, info.url);

  for (const args of [["--port=abc"], ["--port", "abc"], ["--port=65536"], ["--port", "65536"], ["--port="]]) {
    const refused = await runShortcut(["app", "--no-open", ...args]);
    assert.equal(refused.status, 1, JSON.stringify(args) + refused.stderr);
    assert.equal(refused.stderr, "--port must be a whole number from 0 to 65535\n", JSON.stringify(args));
  }
});

function impostor(claimed) {
  return createServer((request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ app: "gdd-app", workspace: claimed }));
  });
}

function errnoOf(path) {
  try {
    realpathSync(path);
    return null;
  } catch (error) {
    return error.code;
  }
}

// The relative cases depend on the process cwd, and the rest of this file
// shares that process. The impostor and the probe run in one child: a
// synchronous spawn of a probe against a server in this process never gets
// an answer, because the spawn blocks the server.
function probeClaim(root, claimed, cwd) {
  const probeHref = new URL("../lib/shortcut-probe.mjs", import.meta.url).href;
  const source = `
    import { createServer } from "node:http";
    import { run } from ${JSON.stringify(probeHref)};
    const server = createServer((request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ app: "gdd-app", workspace: ${JSON.stringify(claimed)} }));
    });
    const port = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
    const stdout = { text: "", write(chunk) { this.text += chunk; return true; } };
    const stderr = { text: "", write(chunk) { this.text += chunk; return true; } };
    const code = await run(${JSON.stringify(root)}, ["--port", String(port), "--no-open"], { stdout, stderr, open() {} });
    server.close();
    process.stdout.write(JSON.stringify({ code, stdout: stdout.text, stderr: stderr.text, port }));
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", source], { cwd, encoding: "utf8", timeout: 10_000 });
  let body = null;
  try { body = JSON.parse(result.stdout); } catch { /* the probe crashed before reporting */ }
  return { status: result.status, stderr: result.stderr, body };
}

// verifies: B-18250656
test("an absolute workspace still matches this root after realpath, including a symlink and a trailing dot", async (t) => {
  const root = realpathSync(workspace);
  const dir = realpathSync(fixtureDir("gdd-identity-abs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const link = join(dir, "link");
  symlinkSync(root, link, process.platform === "win32" ? "junction" : undefined);
  for (const claimed of [link, `${root}/.`]) {
    const server = impostor(claimed);
    const port = await listen(server);
    t.after(() => closeServer(server));
    const out = sink();
    assert.equal(await run(root, ["--port", String(port), "--no-open"], { stdout: out, stderr: sink(), open() {} }), 0, claimed);
    assert.equal(out.text, `http://127.0.0.1:${port}/\n`, claimed);
  }
});

// verifies: B-18250656
test("a relative or empty identity workspace is not this repository, even when the cwd resolves it to this root", async (t) => {
  const root = realpathSync(workspace);
  const linkDir = realpathSync(fixtureDir("gdd-identity-rel-"));
  t.after(() => rmSync(linkDir, { recursive: true, force: true }));
  symlinkSync(root, join(linkDir, "here"), process.platform === "win32" ? "junction" : undefined);
  const claims = [
    { workspace: "", cwd: root },
    { workspace: ".", cwd: root },
    { workspace: "here", cwd: linkDir },
  ];
  for (const claim of claims) {
    const result = probeClaim(root, claim.workspace, claim.cwd);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.body, result.stderr);
    const { code, stdout, stderr, port } = result.body;
    assert.equal(code, 3, `${claim.workspace || "(empty)"} from ${claim.cwd}\n${stderr}`);
    assert.equal(stdout, "", claim.workspace);
    assert.equal(stderr, `gdd: port ${port} is in use by another GDD workspace at ${claim.workspace}; pass --port to choose another.\n`);
    assert.doesNotMatch(stderr, /\n\s+at /);
  }
});

// verifies: B-18250656
test("an identity workspace realpath cannot resolve is refused in one line, for every errno that resolution raises", async (t) => {
  const root = realpathSync(workspace);
  const dir = realpathSync(fixtureDir("gdd-identity-errno-"));
  const file = join(dir, "file");
  writeFileSync(file, "x");
  const locked = join(dir, "locked");
  mkdirSync(locked);
  const loopA = join(dir, "loop-a");
  symlinkSync(join(dir, "loop-b"), loopA, process.platform === "win32" ? "junction" : undefined);
  symlinkSync(loopA, join(dir, "loop-b"), process.platform === "win32" ? "junction" : undefined);
  if (process.platform !== "win32") chmodSync(locked, 0);
  t.after(() => {
    if (process.platform !== "win32") chmodSync(locked, 0o755);
    rmSync(dir, { recursive: true, force: true });
  });
  const claims = process.platform === "win32"
    ? [
      ["ELOOP", loopA],
      ["ENOENT", join(file, "x")],
      ["ENOENT", join(dir, "missing")],
      ["ENOENT", `Z:\\${"n".repeat(256)}`],
    ]
    : [
      ["ENOTDIR", join(file, "x")],
      ["ENOTDIR", "/etc/passwd/x"],
      ["EACCES", join(locked, "child")],
      ["ELOOP", loopA],
      ["ENAMETOOLONG", `/${"n".repeat(256)}`],
      ["ENOENT", join(dir, "missing")],
    ];
  for (const [code, claimed] of claims) {
    assert.equal(errnoOf(claimed), code, claimed);
    const server = impostor(claimed);
    const port = await listen(server);
    t.after(() => closeServer(server));
    const err = sink();
    let exitCode = null;
    let threw = null;
    try {
      exitCode = await run(root, ["--port", String(port), "--no-open"], { stdout: sink(), stderr: err, open() {} });
    } catch (error) {
      threw = error;
    }
    assert.equal(threw, null, claimed);
    assert.equal(exitCode, 3, claimed);
    assert.equal(err.text, `gdd: port ${port} is in use by another GDD workspace at ${claimed}; pass --port to choose another.\n`);
    assert.doesNotMatch(err.text, /\n\s+at |ENOTDIR|EACCES|ELOOP|ENAMETOOLONG|ENOENT/, claimed);
  }
});
