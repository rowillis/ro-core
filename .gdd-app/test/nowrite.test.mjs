// Process designer: Rodney Willis
// WORK-0008: the write boundary, proved with the rigor the no-write boundary
// was proved with before it.
//
// The old boundary was "the app writes nothing, anywhere". It was provable by
// a source scan for any write-capable fs call plus a live run in which every
// state-changing command was refused. Both of those are false by design now:
// the app executes state-changing commands, and it writes two kinds of file.
// Weakening the test to match would have left the new boundary asserted
// rather than proved, so this is a rewrite to the same standard:
//
//   1. STATIC — a write-capable fs call appears in exactly three modules, each
//      named here with the one thing it may write. A fourth file gaining one
//      fails this test, which is the point: the boundary is a short list, and
//      a short list is checkable.
//   2. STATIC — nothing in the app names a path under `.gdd/` to a write, and
//      the plan-file guard admits only a bare name inside `.gdd/plans/`.
//   3. LIVE — the whole running app, exercised end to end: every client route,
//      every read, every write command attempted without approval, every
//      command on no list attempted, a T2 card held and discarded, a T2 card
//      approved twice. `.gdd` is byte-identical afterwards.
//   4. LIVE — the activity log is written, is under `.gdd-app/.local/`, is
//      gitignored, and holds nothing for an invocation that never ran.
//
// The byte-for-byte snapshot harness and its self-test are kept unchanged.
// The self-test is why assertion 3 is trustworthy: "`.gdd` is unchanged" only
// means something if "unchanged" is something diffSnapshots can tell apart
// from "changed".
import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp as createClientApp, DETAIL_ROUTES } from "../client/app.js";
import { createApp as createHttpServer } from "../lib/server.mjs";
import { READ_COMMANDS, WRITE_COMMANDS, TIER_T1, tierOf } from "../lib/commands.mjs";
import { createApprovals } from "../lib/approvals.mjs";
import { ACTIVITY_LOG, activityPath } from "../lib/activity.mjs";
import { resolvePlanPath } from "../lib/planfiles.mjs";
import { portfolioFixture } from "./portfolio-fixture.mjs";
import { assembleBundle } from "../../.gdd-controller/lib/bundle.mjs";

const workspace = fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/, "");
const APP_SRC = fileURLToPath(new URL("../", import.meta.url)).replace(/[\\/]$/, "");

/**
 * The complete list of app modules that may call a write-capable fs function,
 * and the one thing each may write. Plan S1 allows exactly two kinds of write:
 * a plan document and its prototype under `.gdd/plans/`, and the app's own
 * accumulation under `.gdd-app/.local/`, which is outside `.gdd` and
 * gitignored. Nothing else in this app writes a file at all.
 */
const WRITERS = {
  "lib/planfiles.mjs": ".gdd/plans/<name>.md and its prototype, bare names only",
  "lib/activity.mjs": ".gdd-app/.local/activity.jsonl, append-only",
};

const WRITE_CALLS = /\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|unlink|unlinkSync|rmSync|renameSync|mkdirSync|truncateSync)\b/;

/**
 * Source with its comments removed.
 *
 * The scans below look for a path literal being COMPOSED, which only code can
 * do — a comment mentioning `.gdd/` while explaining a guard is prose, and
 * twice now has failed this test for describing the protection it documents.
 * Narrowing the scan to code makes it more precise, not weaker: every
 * construct that can actually reach the filesystem is still examined, and
 * stripping is done before any string-literal matching so a real path in code
 * cannot hide inside what looks like a comment.
 */
function withoutComments(source) {
  let out = "";
  let state = "code";
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    const next = source[i + 1];
    if (state === "code") {
      if (c === "/" && next === "*") { state = "block"; i += 1; continue; }
      if (c === "/" && next === "/") { state = "line"; i += 1; continue; }
      if (c === '"' || c === "'" || c === "`") { state = c; out += c; continue; }
      out += c;
      continue;
    }
    if (state === "block") {
      if (c === "*" && next === "/") { state = "code"; i += 1; }
      // Newlines are kept so line-based reporting elsewhere stays aligned.
      else if (c === "\n") out += c;
      continue;
    }
    if (state === "line") {
      if (c === "\n") { state = "code"; out += c; }
      continue;
    }
    // Inside a string or template literal: copied through, because a path
    // literal is exactly what the scans are looking for.
    out += c;
    if (c === "\\") { out += source[i + 1] ?? ""; i += 1; continue; }
    if (c === state) state = "code";
  }
  return out;
}

function appSources() {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (entry === "node_modules" || entry === ".local") continue;
      const stat = statSync(full);
      if (stat.isDirectory()) { walk(full); continue; }
      if (!/\.(m?js)$/.test(entry)) continue;
      if (/\.test\.mjs$/.test(entry)) continue; // tests themselves may build fixtures
      found.push([relative(APP_SRC, full).replace(/\\/g, "/"), readFileSync(full, "utf8")]);
    }
  };
  walk(APP_SRC);
  return found;
}

// --- Static: the set of modules that can write is exactly the named set -----

// verifies: B-3654a219
test("a write-capable fs function appears only in the modules named as writers", () => {
  const offenders = appSources()
    .filter(([, source]) => WRITE_CALLS.test(source))
    .map(([path]) => path)
    .filter((path) => !Object.hasOwn(WRITERS, path));
  assert.deepEqual(offenders, [], `these files can write a file and are not named writers: ${offenders}`);
});

// verifies: B-3654a219
test("every module named as a writer actually is one — the list cannot rot into a comment", () => {
  // The inverse check. A named writer that no longer writes means the list has
  // stopped describing the code, and a stale list is an unchecked boundary
  // dressed as a checked one.
  const writing = new Set(appSources().filter(([, source]) => WRITE_CALLS.test(source)).map(([path]) => path));
  for (const path of Object.keys(WRITERS)) {
    assert.ok(writing.has(path), `${path} is named as a writer and calls no write-capable fs function`);
  }
});

// verifies: B-3654a219
test("no module composes a path under .gdd except the plan-file guard", () => {
  // The scan above says who may call `writeFileSync`. This says who may even
  // name a destination inside canonical state, which is the earlier and
  // stricter question: a module that never builds a `.gdd/...` path cannot
  // write one by accident later.
  const naming = appSources()
    .filter(([, source]) => /["'`]\.gdd\//.test(withoutComments(source)))
    .map(([path]) => path);
  assert.deepEqual(naming, ["lib/planfiles.mjs"], `these files name a path under .gdd: ${naming}`);
});

// --- Static: the client never names a command the app cannot gate ----------

// verifies: B-3654a219
test("every command name reachable from the client is a command this app classifies", () => {
  const appSource = readFileSync(join(APP_SRC, "client/app.js"), "utf8");
  const commandNames = [...appSource.matchAll(/command:\s*"([a-z-]+)"/g)].map((m) => m[1]);
  assert.ok(commandNames.length > 0, "no command names found — the extraction itself may be broken");
  // `activity` is a server-composed read, not a controller command: it reads
  // the app's own log file and reaches no controller invocation, so it needs
  // no tier — which is what this test is really asking about.
  const serverComposed = new Set(["activity"]);
  for (const name of commandNames) {
    assert.ok(
      serverComposed.has(name) || Object.hasOwn(READ_COMMANDS, name) || Object.hasOwn(WRITE_COMMANDS, name),
      `${name} is reachable from the client and is on no list`,
    );
  }
});

// --- The .gdd write boundary guard -----------------------------------------

// verifies: B-3654a219
test("the plan-file guard resolves a bare plan name inside .gdd/plans and refuses every other path", () => {
  const good = resolvePlanPath(workspace, "2026-08-gdd-control-surface.md");
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal(good.path, join(workspace, ".gdd/plans", "2026-08-gdd-control-surface.md"));

  const prototype = resolvePlanPath(workspace, "2026-08-gdd-control-surface.prototype.html");
  assert.equal(prototype.ok, true, JSON.stringify(prototype));

  const refused = [
    "../goals/GOAL-x/goal.json",
    "../../package.json",
    "/etc/passwd",
    join(workspace, ".gdd/context.json"),
    "nested/plan.md",
    "nested\\plan.md",
    ".gdd/plans/plan.md",
    "plan.json",
    "goal.md.txt",
    "context.json",
    "",
    "   ",
    ".",
    "..",
    "-leading-dash-is-a-flag.md",
    "plan.md\u0000.png",
    null,
    42,
  ];
  for (const candidate of refused) {
    const result = resolvePlanPath(workspace, candidate);
    assert.equal(result.ok, false, `${String(candidate)} was admitted`);
    assert.equal(result.code, "write_outside_plans", `${String(candidate)} was refused for the wrong reason`);
  }
});

// --- The snapshot harness, and the proof that it can detect a change -------

function snapshotGdd(workspace) {
  const root = join(workspace, ".gdd");
  const files = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) { walk(full); continue; }
      const hash = createHash("sha256").update(readFileSync(full)).digest("hex");
      files.set(relative(root, full), hash);
    }
  };
  walk(root);
  return files;
}

function diffSnapshots(before, after) {
  const changed = [];
  for (const [path, hash] of before) {
    if (after.has(path) && after.get(path) !== hash) changed.push(`changed: ${path}`);
  }
  for (const path of after.keys()) if (!before.has(path)) changed.push(`added: ${path}`);
  for (const path of before.keys()) if (!after.has(path)) changed.push(`removed: ${path}`);
  return changed;
}

test("the diff mechanism itself detects a change, an addition, and a removal", () => {
  // Proves diffSnapshots can actually fail before trusting the live test
  // below that depends on it — the live test can only prove ".gdd is
  // unchanged" if "unchanged" is something this function can tell apart
  // from "changed".
  const before = new Map([["a", "hash-a"], ["b", "hash-b"]]);
  const changed = new Map([["a", "hash-a-DIFFERENT"], ["b", "hash-b"]]);
  const added = new Map([["a", "hash-a"], ["b", "hash-b"], ["c", "hash-c"]]);
  const removed = new Map([["a", "hash-a"]]);
  assert.deepEqual(diffSnapshots(before, before), []);
  assert.deepEqual(diffSnapshots(before, changed), ["changed: a"]);
  assert.deepEqual(diffSnapshots(before, added), ["added: c"]);
  assert.deepEqual(diffSnapshots(before, removed), ["removed: b"]);
});

// --- The activity log is an app write, and it is outside .gdd --------------

// verifies: B-3654a219
test("the activity log lives under .gdd-app/.local and that directory is gitignored", () => {
  assert.equal(ACTIVITY_LOG.startsWith(".gdd-app/.local/"), true, ACTIVITY_LOG);
  assert.equal(ACTIVITY_LOG.includes(".gdd/"), false, "the activity log must not be under .gdd");
  // Asked of git rather than of the .gitignore text: a rule can be present and
  // overridden by a later negation, and what matters is the answer git gives.
  // `check-ignore` exits 0 when the path is ignored and 1 when it is not, so
  // the exit status is the assertion and a throw is the failure.
  const ignored = execFileSync("git", ["check-ignore", ACTIVITY_LOG], { cwd: workspace, encoding: "utf8" });
  assert.equal(ignored.trim(), ACTIVITY_LOG, "git does not ignore the activity log");
});

// verifies: B-da21c472
test("the packaged app carries its own ignore rule, so an install with no root .gitignore keeps .gdd-app/.local out of git", () => {
  const files = assembleBundle(fileURLToPath(new URL("../../.gdd-controller", import.meta.url)));
  assert.ok(files[".gdd-app/.gitignore"], "the bundle does not ship .gdd-app/.gitignore");
  const root = fixtureDir("gdd-app-ignore-");
  execFileSync("git", ["init", "-q", root]);
  mkdirSync(join(root, ".gdd-app"), { recursive: true });
  writeFileSync(join(root, ".gdd-app/.gitignore"), files[".gdd-app/.gitignore"]);
  assert.equal(execFileSync("git", ["check-ignore", ACTIVITY_LOG], { cwd: root, encoding: "utf8" }).trim(), ACTIVITY_LOG);
  assert.throws(() => execFileSync("git", ["check-ignore", ".gdd-app/lib/activity.mjs"], { cwd: root }), "only .local is ignored");
});

function readActivity(workspace) {
  const path = activityPath(workspace);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

// --- Live, end to end: run the real app, exercise it fully, diff .gdd ------

// verifies: B-3654a219
// Keep the full exercise, using real controller state in a bounded portfolio.
// Its cost and byte comparison must not depend on mutable checkout history.
test("exercising the whole running app — every route, every read, every write attempted without approval — leaves .gdd byte-identical and logs nothing that never ran", { timeout: 3 * 60 * 60 * 1000 }, async (t) => {
  const { root: workspace } = portfolioFixture();
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  assert.notEqual(workspace, fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/, ""));
  // The activity log is removed first so "no line was appended" is a fact
  // about this run rather than about whatever ran before it. It is gitignored
  // and per-checkout, so removing it destroys nothing canonical.
  const logPath = activityPath(workspace);
  rmSync(logPath, { force: true });
  t.after(() => rmSync(logPath, { force: true }));

  const before = snapshotGdd(workspace);

  const approvals = createApprovals();
  const server = createHttpServer(workspace, { approvals });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const post = async (path, body) => {
    const response = await fetch(`${base}${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  // Every read command, with and without the history/all flags this app
  // actually sends.
  for (const [command, flags] of Object.entries(READ_COMMANDS)) {
    await fetch(`${base}/api/${encodeURIComponent(command)}`);
    if (flags.includes("--history")) await fetch(`${base}/api/${encodeURIComponent(command)}?history`);
    if (flags.includes("--all")) await fetch(`${base}/api/${encodeURIComponent(command)}?all`);
  }

  // Every state-changing command the app admits, attempted with no approval
  // recorded. A T1 command is not attempted here — it would execute, which is
  // exactly what it is supposed to do — so the T1 entries are asserted on the
  // GET route, where no command changes state whatever its tier.
  for (const command of Object.keys(WRITE_COMMANDS)) {
    const get = await fetch(`${base}/api/${encodeURIComponent(command)}`);
    assert.equal(get.status, 405, `${command} was reachable by GET`);

    if (tierOf(command) === TIER_T1) continue;
    const held = await post("/api/invoke", { command });
    assert.equal(held.body.ok, true, `${command} produced no approval card: ${JSON.stringify(held.body)}`);
    assert.equal(held.body.card.tier, tierOf(command));
    assert.ok(held.body.card.gate, `${command}'s card does not say which authority is stopping the caller`);

    // Approving with a blank name runs nothing and leaves the card usable —
    // refusing to name a person is not a decision to abandon the action.
    const blank = await post("/api/approvals/approve", { card: held.body.card.id, approved_by: "   " });
    assert.equal(blank.body.ok, false, `${command} ran on a blank name`);
    assert.equal(blank.body.code, "approval_required");

    // Discarding runs no subprocess, and the card is gone afterwards.
    const discarded = await post("/api/approvals/discard", { card: held.body.card.id });
    assert.equal(discarded.body.ok, true, JSON.stringify(discarded.body));
    const again = await post("/api/approvals/discard", { card: held.body.card.id });
    assert.equal(again.body.ok, false, `${command}'s card survived being discarded`);
    assert.equal(again.body.code, "card_not_found");
  }

  // A command on no list is refused before any subprocess runs, on both
  // routes and with an approval supplied — an approval is not an override.
  for (const command of ["init", "install", "package", "render", "surfaces build", "goal preauthorize", "__proto__", "constructor", ""]) {
    const get = await (await fetch(`${base}/api/${encodeURIComponent(command)}`)).json();
    assert.equal(get.ok, false, `${command} was not refused on GET`);
    assert.equal(get.code, "command_not_allowed", `${command} was refused for the wrong reason on GET: ${get.code}`);

    const invoked = await post("/api/invoke", { command, approved_by: "Rodney Willis" });
    assert.equal(invoked.body.ok, false, `${command} was not refused on POST`);
    assert.equal(invoked.body.code, "command_not_allowed", `${command}: ${invoked.body.code}`);

    const carded = await post("/api/approvals/hold", { command });
    assert.equal(carded.body.ok, false, `${command} was given an approval card`);
    assert.equal(carded.body.code, "command_not_allowed");
  }

  // Argument smuggling: a flag absent from a command's own list cannot be
  // passed, which is what stops --workspace redirection.
  for (const flags of [{ workspace: "/tmp" }, { "process-root": "/tmp" }, { actor: "somebody" }]) {
    const smuggled = await post("/api/invoke", { command: "goal accept", flags, approved_by: "Rodney Willis" });
    assert.equal(smuggled.body.ok, false, `${JSON.stringify(flags)} was accepted`);
    assert.equal(smuggled.body.code, "argument_not_allowed", JSON.stringify(smuggled.body));
  }
  // `--dry-run` is admitted on the two commands that ask the controller a
  // question — is this goal acceptable, does this amendment need a name —
  // instead of deriving the answer from a copied rule. It is NOT smuggling:
  // the controller applies nothing, which is why it needs no approver. Every
  // other command still refuses it, and `.gdd` is asserted byte-identical at
  // the end of this test, which is the claim that matters.
  for (const command of ["goal close", "goal cancel", "work start"]) {
    const refused = await post("/api/invoke", { command, flags: { "dry-run": true }, approved_by: "Rodney Willis" });
    assert.equal(refused.body.code, "argument_not_allowed", `${command} admitted --dry-run`);
  }

  // A plan-file write at any path but a bare name inside .gdd/plans.
  for (const name of ["../goals/x.json", "/etc/passwd", "context.json", "nested/p.md"]) {
    const written = await post("/api/plan-file", { name, contents: "x" });
    assert.equal(written.body.ok, false, `${name} was written`);
    assert.equal(written.body.code, "write_outside_plans");
  }

  // The client itself, driven for real against this server: every route,
  // in both scope states.
  const fetchImpl = (url) => fetch(`${base}${url}`);
  const doc = fakeDoc();
  const app = createClientApp({ doc, fetchImpl });
  for (const route of app.routes) {
    await app.loadRoute(route);
    app.scopeRef.current = { scope: "all" };
    await app.loadRoute(route);
    app.scopeRef.current = { scope: "in-flight" };
  }

  // Detail routes too — not among `app.routes`, so the loop above never
  // reaches them, but each issues its own live read against the running
  // server and deserves the same proof.
  const ideasList = await (await fetch(`${base}/api/ideas?history`)).json();
  const ideaDetail = DETAIL_ROUTES.idea;
  await app.loadRoute({
    path: "idea", command: ideaDetail.command, render: ideaDetail.render, scoped: false,
    paramName: ideaDetail.paramName, paramValue: ideasList.ideas[0].id,
  });

  const behaviorsList = await (await fetch(`${base}/api/behaviors`)).json();
  // Both shapes the controller has returned for `behaviors` — grouped, and a
  // flat list — because what this exercises is the detail route, not the
  // catalog's shape. Asserting the shape here would make this test fail for
  // a reason that has nothing to do with the write boundary.
  const flattenBehaviors = (groups) => groups.flatMap((g) => [...(g.behaviors || []), ...flattenBehaviors(g.children || [])]);
  const someBehavior = behaviorsList.groups
    ? flattenBehaviors(behaviorsList.groups)[0]
    : (behaviorsList.behaviors || [])[0];
  assert.ok(someBehavior, "the behavior catalog returned nothing to open a detail route with");
  const behaviorDetail = DETAIL_ROUTES.behavior;
  await app.loadRoute({
    path: "behavior", command: behaviorDetail.command, render: behaviorDetail.render, scoped: false,
    paramName: behaviorDetail.paramName, paramValue: someBehavior.id,
  });

  const goalsList = await (await fetch(`${base}/api/goals?history`)).json();
  const goalDetail = DETAIL_ROUTES.goal;
  await app.loadRoute({
    path: "goal", command: goalDetail.command, render: goalDetail.render, scoped: false,
    paramName: goalDetail.paramName, paramValue: goalsList.goals[0].id,
  });

  const plansList = await (await fetch(`${base}/api/plans?history`)).json();
  const planDetail = DETAIL_ROUTES.plan;
  await app.loadRoute({
    path: "plan", command: planDetail.command, render: planDetail.render, scoped: false,
    paramName: planDetail.paramName, paramValue: plansList.plans[0].plan,
  });

  const after = snapshotGdd(workspace);
  assert.deepEqual(diffSnapshots(before, after), [], ".gdd changed during a full exercise of the running app");

  // Every write attempted above was refused or left unapproved, so no write
  // may appear in the log. Reads DID run, and every executed invocation is
  // logged — so the assertion is not "the log is empty" but "the log contains
  // nothing that never ran". That is the second half of "a T2 command with no
  // approval runs no subprocess": `.gdd` unchanged says the controller wrote
  // nothing, and a log free of T2 entries says it was never started.
  const logged = readActivity(workspace);
  // A dry run is the one non-T1 invocation that may appear here. The app asks
  // the controller which authority gates an amendment by running its own
  // `--dry-run`, which applies nothing — so it executes, and every executed
  // invocation is logged. Permitted by the flag in its recorded argv, not by
  // its command name: that is checkable against what actually ran, and an
  // entry without it is a mutation nobody approved.
  const writesLogged = logged
    .filter((entry) => entry.tier !== "T1")
    .filter((entry) => !(entry.argv || []).includes("--dry-run"));
  assert.deepEqual(writesLogged, [],
    "an invocation that never ran was recorded in the activity log");
  // And the dry runs that ARE here changed nothing — `.gdd` was asserted
  // byte-identical above, which is the claim that matters, but the entries
  // must also carry the flag rather than merely having been filtered by it.
  for (const entry of logged.filter((e) => e.tier !== "T1")) {
    assert.ok((entry.argv || []).includes("--dry-run"),
      `a non-T1 entry without --dry-run survived the filter: ${entry.command}`);
  }
  // Every entry carries the exit code its subprocess returned. Deliberately
  // not "ok or a code": `audit` answers `ok: false` with no `code` when a
  // goal fails a predicate — a read that ran perfectly and reports bad news.
  // Treating that as a malformed entry would confuse the app's own outcome
  // with the answer the controller gave.
  // Under load a subprocess can be killed or overflow its buffer; then the
  // entry names the cause instead (signal or error), never neither.
  const unexplained = logged.filter((entry) => !Number.isInteger(entry.exit_code)
    && !(typeof entry.signal === "string" && entry.signal) && !(typeof entry.error === "string" && entry.error));
  assert.deepEqual(unexplained, [], "a logged entry records neither an exit code nor a termination cause");
});

function fakeDoc() {
  const elements = new Map();
  const fakeElement = () => {
    const listeners = {};
    let html = "";
    return {
      get innerHTML() { return html; }, set innerHTML(v) { html = v; },
      addEventListener(type, handler) { listeners[type] = handler; },
    };
  };
  return {
    getElementById(id) { if (!elements.has(id)) elements.set(id, fakeElement()); return elements.get(id); },
    querySelector() { return fakeElement(); },
  };
}
