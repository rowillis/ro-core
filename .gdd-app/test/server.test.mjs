// Process designer: Rodney Willis
// The server is a local control surface. It binds the loopback interface, it
// answers GET for reads and POST for invocations and nothing else, and no
// state change is reachable by GET.
import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, serve } from "../lib/server.mjs";
import { portfolioFixture } from "./portfolio-fixture.mjs";

const workspace = fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/, "");

async function withServer(run, root = workspace) {
  const server = createApp(root);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("the server binds the loopback interface only", async () => {
  await withServer(async (base) => {
    assert.match(base, /^http:\/\/127\.0\.0\.1:/);
  });
  const server = createApp(workspace);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  assert.equal(server.address().address, "127.0.0.1");
  await new Promise((resolve) => server.close(resolve));
});

// verifies: B-3654a219
test("a T1 write is previewed, not executed, on first contact", async () => {
  // "The exact argv shown to the operator before it runs" has no tier
  // exception. A T1 command takes no name, but one that executes on first
  // contact was never shown to anybody. Safe to run against the real
  // workspace precisely because the assertion is that nothing happens.
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/invoke`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "work start", flags: { goal: "GOAL-9999", node: "WORK-9999" } }),
    });
    const body = await response.json();
    // Held, not run: the route answers with a card carrying the argv, and only
    // a second request quoting that server-issued id executes anything.
    assert.ok(body.card && body.card.id, "a T1 write was not held for confirmation");
    assert.equal(body.card.tier, "T1");
    assert.ok(body.card.spawn_argv.includes("start"), "the card does not show the command");
  });
});

// verifies: B-fb3f721a
test("a client-supplied confirmed or approved_by does not execute anything", async () => {
  // Both bypasses were the same mistake: trusting a value the CALLER supplied
  // as evidence of something only the server can witness. A card id is that
  // evidence, because the server minted it.
  await withServer(async (base) => {
    for (const body of [
      { command: "work start", flags: { goal: "GOAL-9999", node: "WORK-9999" }, confirmed: true },
      { command: "goal accept", flags: { goal: "GOAL-9999" }, approved_by: "Someone" },
    ]) {
      const response = await fetch(`${base}/api/invoke`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const answered = await response.json();
      assert.ok(answered.card && answered.card.id,
        `${body.command} executed on first contact with a caller-supplied flag`);
      assert.equal(answered.exit_code, undefined, "a subprocess outcome came back");
    }
  });
});

// verifies: B-e8d7bc10
test("/commands does not claim the controller gates an amendment it would waive", async () => {
  // The table is published to callers, so it asserts authority like any card.
  // For `goal amend` the controller may waive the name, and a table saying
  // "refuses without --approved-by" states a refusal that may never come. The
  // earlier test checked every OTHER command and so never looked at the one
  // that can be wrong.
  await withServer(async (base) => {
    const body = await (await fetch(`${base}/commands`)).json();
    const amend = body.writes.find((entry) => entry.command === "goal amend");
    assert.ok(amend, "goal amend is not published at all");
    assert.equal(amend.resolved_per_invocation, true,
      "the table presents a per-invocation authority as a settled one");
    assert.match(amend.gate, /asked once you give it/,
      "the table asserts a controller refusal it has not asked about");
    assert.equal(/refuses this command without/.test(amend.gate), false,
      "the table claims the controller refuses an amendment it may waive");
    // `tier` and `gate` are two spellings of one answer. The earlier version
    // of this test checked only the gate, so a record naming the controller in
    // one field and the app in the other passed it.
    assert.equal(amend.tier, "T2-app",
      "the tier names a different authority than the gate beside it");
    assert.equal(amend.static_tier, "T2-controller",
      "the conservative classification is no longer visible at all");

    // A command whose static answer IS true still says so plainly.
    const accept = body.writes.find((entry) => entry.command === "goal accept");
    assert.equal(accept.resolved_per_invocation, false);
    assert.match(accept.gate, /--approved-by/);
  });
});

// verifies: B-b0786803
test("/api/activity reads the log rather than being treated as a controller command", async () => {
  // Ordering bug this pins: registered after the `/api/` catch-all, the path
  // was parsed as a command name called "activity" and refused. It is a file
  // read the server performs, not a command, so it must match first.
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/activity`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.ok(Array.isArray(body.entries), "the activity route returned no entries array");
  });
});

// verifies: B-3654a219
test("/api/preview shows what would run and runs nothing", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "goal accept", flags: { goal: "GOAL-9999" } }),
    });
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.tier, "T2-controller");
    assert.ok(body.spawn_argv.includes("accept"), "the preview does not show the command");
    assert.equal(body.spawn_argv.includes("--approved-by"), false,
      "the preview claims a name nobody gave");
  });
});

// verifies: B-ea7dd951, B-c41529e7, B-3654a219, B-6f653b9a
test("models show returns the controller's ladder and an unquoted models set writes nothing", async () => {
  // A fixture workspace the controller initialized, so .gdd/models.json exists in any checkout.
  const { root: workspace } = portfolioFixture();
  const modelsPath = join(workspace, ".gdd", "models.json");
  const before = readFileSync(modelsPath);
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/${encodeURIComponent("models show")}`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.command, "models show");
    assert.equal(body.answered_by, "controller");
    const direct = JSON.parse(execFileSync(process.execPath, [
      join(workspace, ".gdd-controller", "gdd.mjs"), "--workspace", workspace, "models", "show",
    ], { encoding: "utf8" }));
    const { answered_by, ...rest } = body;
    assert.equal(answered_by, "controller");
    assert.deepEqual(rest, direct);

    const held = await (await fetch(`${base}/api/invoke`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        command: "models set",
        flags: { role: "coder", rung: ["codex gpt-6.1-sol high"], rotate: ["0"] },
        approved_by: "Rodney Willis",
      }),
    })).json();
    assert.equal(held.ok, true, JSON.stringify(held));
    assert.ok(held.card && held.card.id, "models set ran without a server-minted card");
    assert.equal(held.card.tier, "T2-controller");
    assert.equal(held.exit_code, undefined, "a subprocess outcome came back");

    const resolved = await (await fetch(`${base}/api/invoke`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "models resolve", flags: { role: "coder" } }),
    })).json();
    assert.equal(resolved.code, "command_not_allowed");

    const getSet = await fetch(`${base}/api/${encodeURIComponent("models set")}`);
    assert.equal(getSet.status, 405);
    assert.equal((await getSet.json()).code, "method_not_allowed");
  }, workspace);
  assert.deepEqual(readFileSync(modelsPath), before);
});

// verifies: B-c41529e7
test("a read route returns the controller's JSON unchanged", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/goals`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.command, "goals");
    assert.ok(Array.isArray(body.goals));
  });
});

// verifies: B-c41529e7
test("a controller refusal is served as itself, with its code", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/status?goal=no-such-goal-anywhere`);
    const body = await response.json();
    assert.equal(body.ok, false);
    assert.ok(body.code);
    assert.notEqual(body.code, "command_not_allowed");
  });
});

// verifies: B-3654a219, B-e6ada5dc
test("a command that changes state is not reachable by GET", async () => {
  // A GET that mutates is reachable from a link, a prefetch, or a browser
  // restoring a tab. Being on the allowlist says the command may run; it does
  // not say a link may run it.
  await withServer(async (base) => {
    for (const path of ["/api/goal%20close", "/api/work%20add", "/api/plan%20new", "/api/goal%20accept"]) {
      const response = await fetch(`${base}${path}`);
      const body = await response.json();
      assert.equal(response.status, 405, path);
      assert.equal(body.ok, false, path);
      assert.equal(body.code, "method_not_allowed", path);
      assert.ok(body.tier, `${path} did not name the tier it would run at`);
    }
  });
});

// verifies: B-3654a219
test("a command on no list is refused command_not_allowed on either method", async () => {
  await withServer(async (base) => {
    const read = await (await fetch(`${base}/api/init`)).json();
    assert.equal(read.ok, false);
    assert.equal(read.code, "command_not_allowed");

    const written = await (await fetch(`${base}/api/invoke`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "init", approved_by: "Rodney Willis" }),
    })).json();
    assert.equal(written.ok, false);
    assert.equal(written.code, "command_not_allowed");
  });
});

// verifies: B-3654a219
test("reads are GET, invocations are POST, and no other method is answered", async () => {
  await withServer(async (base) => {
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const response = await fetch(`${base}/api/goals`, { method });
      assert.equal(response.status, 405, method);
      assert.equal((await response.json()).code, "method_not_allowed", method);
    }
    // POST is answered, and an unknown POST route is a 404 rather than a 405 —
    // the method is fine, the route is not.
    const unknown = await fetch(`${base}/api/nowhere`, { method: "POST", body: "{}" });
    assert.equal(unknown.status, 404);
  });
});

// verifies: B-3654a219
test("/commands names every write command with the tier and the authority gating it", async () => {
  await withServer(async (base) => {
    const body = await (await fetch(`${base}/commands`)).json();
    assert.equal(body.ok, true);
    assert.ok(body.commands.includes("goals"));
    const accept = body.writes.find((entry) => entry.command === "goal accept");
    assert.equal(accept.tier, "T2-controller");
    assert.match(accept.gate, /--approved-by/);
    const close = body.writes.find((entry) => entry.command === "plan close");
    assert.equal(close.tier, "T2-app");
    assert.match(close.gate, /own authority/);
    const start = body.writes.find((entry) => entry.command === "goal start");
    assert.equal(start.tier, "T1");
    assert.equal(start.gate, null);
  });
});

// verifies: B-7ae01186
test("the shell is served and names the workspace it is reading", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.match(await response.text(), /GDD/);
  });
});

test("a path outside the app is not served", async () => {
  await withServer(async (base) => {
    for (const path of ["/../../.gdd/context.json", "/%2e%2e/%2e%2e/package.json", "/lib/../../package.json"]) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status === 404 || response.status === 400, true, `${path} -> ${response.status}`);
    }
  });
});

// verifies: B-d2e47e8d
test("a malformed percent-escape in the path is a bad request, and the server keeps serving", async () => {
  await withServer(async (base) => {
    for (const path of ["/%", "/%E0%A4%A", "/api/%"]) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 400, `${path} -> ${response.status}`);
      assert.equal((await response.json()).code, "bad_path");
    }
    const after = await fetch(`${base}/`);
    assert.equal(after.status, 200);
  });
});

// verifies: B-02866b4c
test("serve retries the next port when the requested one is already bound, and reports the port it actually used", async () => {
  // serve's own internal handler retries the EADDRINUSE on the returned
  // server object -- a second listener on that same object would also see
  // the same event, so onListening is the only signal this test watches.
  const occupied = createApp(workspace);
  await new Promise((resolve) => occupied.listen(0, "127.0.0.1", resolve));
  const busyPort = occupied.address().port;
  let bound;
  try {
    const [url, server] = await new Promise((resolve) => {
      serve(workspace, busyPort, { onListening: (u, s) => resolve([u, s]), maxAttempts: 5 });
    });
    bound = server;
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.notEqual(url, `http://127.0.0.1:${busyPort}`, "must not report the port that was already taken");
  } finally {
    await new Promise((resolve) => occupied.close(resolve));
    if (bound) await new Promise((resolve) => bound.close(resolve));
  }
});

// verifies: B-8ebe1680
test("serve never retries port 0 -- the OS already guarantees a free one", async () => {
  const [url, server] = await new Promise((resolve) => {
    serve(workspace, 0, { onListening: (u, s) => resolve([u, s]) });
  });
  try {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// verifies: B-94c9b8c2
test("every module the page loads resolves, as a browser resolves it, to a path the server serves", async () => {
  // The tests import client modules through Node, which reaches lib/ and the
  // controller directly; a browser gets only what the server answers. A
  // client import of ../lib/tones.mjs passed every test and left the real
  // page stuck on "Loading the workspace…", because /lib/tones.mjs is a 404.
  await withServer(async (base) => {
    const seen = new Set();
    const queue = [new URL("/app.js", base).href];
    while (queue.length) {
      const url = queue.shift();
      if (seen.has(url)) continue;
      seen.add(url);
      const response = await fetch(url);
      assert.equal(response.status, 200, `${new URL(url).pathname} is imported by the page but the server answers ${response.status}`);
      const source = await response.text();
      for (const [, specifier] of source.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s*["']([^"']+)["']/gm)) {
        queue.push(new URL(specifier, url).href);
      }
    }
    assert.ok(seen.has(new URL("/tones.js", base).href), "the tone table was never loaded");
    const tones = await (await fetch(new URL("/tones.js", base))).text();
    const { TONES } = await import("../lib/tones.mjs");
    assert.equal(tones, `export const TONES = ${JSON.stringify(TONES)};\n`, "the browser's tone table is not the derived one");
  });
});

// A raw POST, because a browser sets Origin and Sec-Fetch-Site itself and
// fetch() here would not send them the way a page on another port does.
async function rawPost(base, path, body, headers) {
  const { request } = await import("node:http");
  const url = new URL(path, base);
  return new Promise((resolvePost, rejectPost) => {
    const req = request(url, { method: "POST", headers: { "content-type": "text/plain", ...headers } }, (res) => {
      let text = "";
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolvePost({ status: res.statusCode, body: text }));
    });
    req.on("error", rejectPost);
    req.end(body);
  });
}

// verifies: B-be0cf84b
test("a page on another loopback port cannot POST a state change", async () => {
  // text/plain is a CORS-simple type, so a browser on any 127.0.0.1 port
  // sends this body without a preflight. The server is the only place that
  // can refuse it, and it must refuse before anything is written.
  const { existsSync } = await import("node:fs");
  const scratch = fixtureDir("gdd-app-origin-");
  const server = createApp(scratch);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const body = JSON.stringify({ name: "from-loopback.md", contents: "posted by another page" });
  try {
    for (const headers of [
      { origin: `http://127.0.0.1:${port + 1}`, "sec-fetch-site": "same-site" },
      { origin: "http://localhost:8080" },
      { origin: "null" },
      { "sec-fetch-site": "cross-site" },
      { host: `evil.example:${port}` },
    ]) {
      const response = await rawPost(base, "/api/plan-file", body, headers);
      assert.equal(response.status, 403, `${JSON.stringify(headers)} was not refused: ${response.body}`);
      assert.equal(JSON.parse(response.body).code, "cross_origin");
      assert.equal(existsSync(join(scratch, ".gdd/plans/from-loopback.md")), false, `${JSON.stringify(headers)} wrote the plan file`);
    }
    // The app's own page still writes: same origin, as the browser sends it.
    const own = await rawPost(base, "/api/plan-file", body, {
      origin: base, "sec-fetch-site": "same-origin", "content-type": "application/json",
    });
    assert.equal(own.status, 200, own.body);
    assert.equal(existsSync(join(scratch, ".gdd/plans/from-loopback.md")), true, "the app's own page could not write a plan");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// A raw GET with the headers a browser would set for the page behind it.
async function rawGet(base, path, headers) {
  const { request } = await import("node:http");
  const url = new URL(path, base);
  return new Promise((resolveGet, rejectGet) => {
    const req = request(url, { method: "GET", headers }, (res) => {
      let text = "";
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolveGet({ status: res.statusCode, body: text }));
    });
    req.on("error", rejectGet);
    req.end();
  });
}

// verifies: B-6ed246ee
test("a page on another site cannot read GET /api/status or any other read; the app's own page, a typed URL and curl can", async () => {
  const scratch = fixtureDir("gdd-app-read-origin-");
  const server = createApp(scratch);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    for (const path of ["/api/status", "/api/next", "/api/approvals", "/api/activity", "/commands"]) {
      for (const headers of [
        { origin: "http://127.0.0.1:9", "sec-fetch-site": "cross-site" },
        { origin: `http://127.0.0.1:${port + 1}`, "sec-fetch-site": "same-site" },
        { origin: "http://localhost:8080" },
        { "sec-fetch-site": "cross-site" },
        { host: `evil.example:${port}` },
      ]) {
        const response = await rawGet(base, path, headers);
        assert.equal(response.status, 403, `${path} ${JSON.stringify(headers)} was answered: ${response.body}`);
        assert.equal(JSON.parse(response.body).code, "cross_origin");
      }
    }
    for (const headers of [{ origin: base, "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }, {}]) {
      const response = await rawGet(base, "/commands", headers);
      assert.equal(response.status, 200, `${JSON.stringify(headers)} was refused: ${response.body}`);
    }
    // The static page itself is not a read of state and stays reachable.
    assert.equal((await rawGet(base, "/", { "sec-fetch-site": "cross-site" })).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// verifies: B-be0cf84b, B-7ae01186
test("server responses include security headers and clientFile rejects symlinks escaping client dir", async () => {
  const { rmSync, symlinkSync } = await import("node:fs");
  const clientDir = fileURLToPath(new URL("../client/", import.meta.url));
  const outsideFile = join(fixtureDir("gdd-app-symlink-escape-"), "secret.txt");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(outsideFile, "secret");
  const linkName = `.gdd-test-escape-${process.pid}-${Date.now()}.txt`;
  const linkPath = join(clientDir, linkName);
  await withServer(async (base) => {
    for (const path of ["/", "/tones.js", "/commands"]) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      assert.equal(res.headers.get("content-security-policy"), "frame-ancestors 'none'");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    }
    let linked = false;
    try {
      symlinkSync(outsideFile, linkPath);
      linked = true;
    } catch (error) {
      if (!["EPERM", "EROFS", "EACCES"].includes(error?.code)) throw error;
    }
    if (linked) {
      try {
        const escaped = await fetch(`${base}/${linkName}`);
        assert.equal(escaped.status, 400);
        assert.equal((await escaped.json()).code, "bad_path");
      } finally {
        rmSync(linkPath, { force: true });
      }
    }
  });
});

// verifies: B-74179418
test("a same-origin plan image cannot name the remote GET /api/release status fetches claims from", async () => {
  // The cross-site check admits an image the app's own page loads, and this
  // read takes no approval, so a flag naming where to fetch from cannot be on
  // it: the read uses the checkout's own remote or none.
  const scratch = fixtureDir("gdd-app-release-status-remote-");
  await withServer(async (base) => {
    const headers = { origin: base, "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" };
    for (const remote of ["file:///tmp/evil.git", "http://127.0.0.1:9/pwn.git", "origin"]) {
      const response = await rawGet(base, `/api/release%20status?release=REL-2026-11-probe&remote=${encodeURIComponent(remote)}`, headers);
      assert.equal(response.status, 200, response.body);
      const body = JSON.parse(response.body);
      assert.equal(body.ok, false, response.body);
      assert.equal(body.code, "argument_not_allowed", response.body);
    }
  }, scratch);
});
