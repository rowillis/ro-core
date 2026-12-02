// Process designer: Rodney Willis
// A local control surface over the controller. It binds loopback, answers GET
// for every read and POST for every invocation, and changes canonical state
// only by running the controller as a subprocess — see lib/commands.mjs for
// why the allowlist rather than a denylist is the mechanism.
//
// Reads are GET and state changes are POST, and the split is not decoration:
// a GET that mutates is reachable from a link, a prefetch, or a browser
// restoring a tab, none of which is a person deciding to run a command.
//
// It serves the controller's JSON unchanged. Reshaping it here would make the
// app a second source of truth for state the controller already computes, and
// the first thing to drift would be the audit.
import { createServer } from "node:http";
import { readFileSync, realpathSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { READ_COMMANDS, TIER_T1, WRITE_COMMANDS, gateOf, invoke, invokeAll, planInvocation, spawnArgv, tierOf } from "./commands.mjs";
import { assertTonesMatchController } from "./statuses.mjs";
import { TONES } from "./tones.mjs";
import { readActivity } from "./activity.mjs";

// A status the controller can write but the app cannot name renders as nothing
// in particular — a silent miscount rather than an error. Checked here, at
// startup, so the drift stops the app rather than reaching a page.
// governs: B-94c9b8c2
assertTonesMatchController();
import { createApprovals, describeGate } from "./approvals.mjs";
import { writePlanFile } from "./planfiles.mjs";

// governs: B-7ae01186
const CLIENT = fileURLToPath(new URL("../client/", import.meta.url));
// governs: B-7ae01186
const CLIENT_REAL = realpathSync(CLIENT);

// governs: B-7ae01186
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

// governs: B-be0cf84b, B-7ae01186
const SECURITY_HEADERS = Object.freeze({
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
});

// governs: none
function sendJson(response, status, body) {
  const payload = JSON.stringify(body, null, 2);
  response.writeHead(status, { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" });
  response.end(payload);
}

/**
 * A request path resolved inside the client directory, or null. Refusing
 * anything that escapes is what keeps a reading surface from becoming a file
 * server for the repository it is reading.
 */
/**
 * A request path with its percent-escapes decoded, or null when an escape is
 * malformed (`/%`). The path comes from whoever sent the request, so a bad
 * escape is a bad request, not a reason for the server to exit.
 */
// governs: B-d2e47e8d, B-8ae62b32
function decodedPath(pathname) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

// governs: B-7ae01186, B-d2e47e8d
function clientFile(pathname) {
  const decoded = decodedPath(pathname);
  if (decoded === null) return null;
  const relative = normalize(decoded).replace(/^[/\\]+/, "");
  if (!relative || relative.split(/[/\\]/).includes("..")) return null;
  const resolved = join(CLIENT, relative);
  if (!resolved.startsWith(CLIENT.endsWith(sep) ? CLIENT : `${CLIENT}${sep}`)) return null;
  let real;
  try {
    real = realpathSync(resolved);
  } catch (error) {
    if (error?.code === "ENOENT") return resolved;
    return null;
  }
  if (real !== CLIENT_REAL && !real.startsWith(`${CLIENT_REAL}${sep}`)) return null;
  return real;
}

// The tone table as a browser module, built once from lib/tones.mjs.
// governs: B-94c9b8c2
const TONES_MODULE = `export const TONES = ${JSON.stringify(TONES)};\n`;

/** Query parameters become controller flags: `?goal=x&history` -> `--goal x --history`. */
// governs: none
function flagsFrom(params) {
  const argv = [];
  for (const [key, value] of params) {
    argv.push(`--${key}`);
    if (value !== "") argv.push(value);
  }
  return argv;
}

// governs: none
// A body big enough for a plan document and nothing like big enough to be a
// way of filling memory from the loopback interface.
const MAX_BODY = 4 * 1024 * 1024;

/** The request body as parsed JSON, or a refusal. */
// governs: none
async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) return { ok: false, code: "body_too_large", message: `body exceeds ${MAX_BODY} bytes` };
    chunks.push(chunk);
  }
  if (!size) return { ok: true, body: {} };
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, code: "bad_request", message: "body must be a JSON object" };
    }
    return { ok: true, body: parsed };
  } catch (error) {
    return { ok: false, code: "bad_request", message: `body is not JSON: ${error.message}` };
  }
}

/**
 * `{ goal: "x", history: true }` -> `["--goal", "x", "--history"]`, the same
 * shape `flagsFrom` builds from a query string. Two producers, one argv shape,
 * so a command means the same thing whichever route reached it.
 */
// governs: none
function flagsFromBody(flags) {
  const argv = [];
  if (!flags || typeof flags !== "object" || Array.isArray(flags)) return argv;
  for (const [key, value] of Object.entries(flags)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      argv.push(`--${key}`);
      if (item !== true && item !== "") argv.push(String(item));
    }
  }
  return argv;
}

/**
 * The workspace as `./gdd app` compares it: symlinks resolved, so the path a
 * person typed and the path the shortcut resolved from its own location
 * agree. A workspace that does not exist yet stays merely absolute; any other
 * failure to resolve it is an error.
 */
// governs: B-b583922a
function identityWorkspace(workspace) {
  try {
    return realpathSync(workspace);
  } catch (error) {
    if (error.code === "ENOENT") return resolve(workspace);
    throw error;
  }
}

// The names this app answers to. It binds 127.0.0.1, so any other Host is a
// name some other party pointed at the loopback address.
// governs: B-be0cf84b
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Why a request did not come from this app's own page, or null when it did.
 * Loopback is not an origin: a page on any other 127.0.0.1 port can send a
 * CORS-simple POST (text/plain) without a preflight, so binding loopback
 * alone lets every local web page change state. A browser always names the
 * page behind a POST in Origin and Sec-Fetch-Site; a request carrying neither
 * is not from a page (curl, the tests) and is let through. A read is held to
 * the same rule, because a read runs the controller (status probes the model
 * ladder's endpoints) and a cross-site page can fire a GET without a
 * preflight; only `read: true` also lets through Sec-Fetch-Site none, a
 * person typing the URL or following a bookmark.
 */
// governs: B-be0cf84b, B-6ed246ee
function crossOrigin(request, { read = false } = {}) {
  const host = String(request.headers.host ?? "");
  let hostname;
  try {
    hostname = new URL(`http://${host}`).hostname;
  } catch {
    return `Host ${host} is not this app`;
  }
  if (!LOOPBACK_HOSTS.has(hostname)) return `Host ${host} is not this app`;
  const site = request.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && !(read && site === "none")) return `Sec-Fetch-Site ${site} is not this app's page`;
  const origin = request.headers.origin;
  if (origin !== undefined && origin !== `http://${host}`) return `Origin ${origin} is not this app's page`;
  return null;
}

// governs: B-3654a219, B-e6ada5dc, B-b583922a, B-c41529e7, B-7ae01186
export function createApp(workspace, { approvals = createApprovals() } = {}) {
  /**
   * POST routes. State changes are never reachable by GET: a GET that mutates
   * is reachable from a link, a prefetch, or a browser restoring a tab, and
   * none of those is a person deciding to run a command.
   */
  // Every state change enters here and nowhere else, which is the boundary
  // B-3654a219 draws; the GET side refuses these routes outright.
  // governs: B-3654a219
  const post = async (url, request, response) => {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) return sendJson(response, 400, { ok: false, code: parsed.code, message: parsed.message });
    const body = parsed.body;

    // What would run, without running it. Every state change can be previewed,
    // T1 included: "the exact argv shown before it runs" has no tier
    // exception, and a command that executes on first contact was never shown
    // to anybody.
    if (url.pathname === "/api/preview") {
      const command = String(body.command ?? "");
      const planned = planInvocation(command, flagsFromBody(body.flags));
      if (!planned.ok) return sendJson(response, 200, planned);
      return sendJson(response, 200, {
        ok: true, command, tier: planned.tier, gate: planned.gate,
        argv: planned.argv, spawn_argv: spawnArgv(workspace, planned),
      });
    }

    if (url.pathname === "/api/invoke") {
      const command = String(body.command ?? "");
      const tier = tierOf(command);
      const argv = flagsFromBody(body.flags);
      // No state change is reachable on first contact, at any tier. This route
      // only ever HOLDS: it answers with a card, and the card is resolved
      // through /api/approvals/*. Nothing the caller can put in this body
      // causes a subprocess to run.
      //
      // Both bypasses that made this necessary were the same mistake — trusting
      // a value the caller supplied (`confirmed: true`, or an `approved_by`
      // with no card) as evidence of something only the server can witness.
      // A card id is that evidence, because the server minted it and deletes
      // it on use.
      // Minting a card rather than running: the route never executes on the
      // first request, whatever the tier.
      // governs: B-fb3f721a
      const held = tier === TIER_T1
        ? approvals.preview(workspace, command, argv, { route: "/api/invoke" })
        : approvals.hold(workspace, command, argv, { route: "/api/invoke" });
      return sendJson(response, 200, held);
    }

    if (url.pathname === "/api/approvals/hold") {
      return sendJson(response, 200, approvals.hold(workspace, String(body.command ?? ""), flagsFromBody(body.flags), { route: "/api/approvals/hold" }));
    }
    if (url.pathname === "/api/approvals/approve") {
      return sendJson(response, 200, approvals.approve(workspace, String(body.card ?? ""), body.approved_by ?? null));
    }
    // Resolves a T1 preview. Takes only a card id: there is nothing to type,
    // and the id is the proof the argv was displayed.
    if (url.pathname === "/api/approvals/confirm") {
      return sendJson(response, 200, approvals.confirm(workspace, String(body.card ?? "")));
    }
    // Runs a T2 card that now carries a name and the complete argv. Separate
    // from /approve because approving only produces the finished argv; this is
    // the operator confirming the line they can now see in full.
    if (url.pathname === "/api/approvals/run") {
      return sendJson(response, 200, approvals.runNamed(workspace, String(body.card ?? "")));
    }
    if (url.pathname === "/api/approvals/discard") {
      return sendJson(response, 200, approvals.discard(String(body.card ?? "")));
    }
    if (url.pathname === "/api/plan-file") {
      return sendJson(response, 200, writePlanFile(workspace, body.name ?? null, body.contents ?? null));
    }
    return sendJson(response, 404, { ok: false, code: "not_found", message: url.pathname });
  };

  const identity = identityWorkspace(workspace);
  return createServer((request, response) => {
    let url;
    try {
      url = new URL(request.url, "http://127.0.0.1");
    } catch {
      return sendJson(response, 400, { ok: false, code: "bad_request", message: "unparseable URL" });
    }
    // Which workspace this app serves, so ./gdd app can reuse a running app
    // for its own repository and name another one holding the port. It
    // reveals only the path the person started the app on, and no method
    // changes anything here: every method but GET is 405.
    if (url.pathname === "/api/identity") {
      if (request.method !== "GET") {
        return sendJson(response, 405, { ok: false, code: "method_not_allowed", message: "/api/identity is read with GET" });
      }
      const refused = crossOrigin(request, { read: true });
      if (refused) return sendJson(response, 403, { ok: false, code: "cross_origin", message: `${refused}; identity is answered only to loopback callers` });
      return sendJson(response, 200, { app: "gdd-app", workspace: identity });
    }
    if (request.method === "POST") {
      const refused = crossOrigin(request);
      if (refused) return sendJson(response, 403, { ok: false, code: "cross_origin", message: `${refused}; state changes are POSTed only by this app's own page` });
      return post(url, request, response).catch((error) => {
        sendJson(response, 500, { ok: false, code: "request_failed", message: error.message });
      });
    }
    if (request.method !== "GET") {
      return sendJson(response, 405, { ok: false, code: "method_not_allowed", message: "reads are GET, invocations are POST" });
    }
    // A read answers only this app's own page: another site's page must not
    // run a controller read with this person's environment (B-6ed246ee).
    if (url.pathname.startsWith("/api/") || url.pathname === "/commands") {
      const refused = crossOrigin(request, { read: true });
      if (refused) return sendJson(response, 403, { ok: false, code: "cross_origin", message: `${refused}; reads are answered only to this app's own page` });
    }
    if (url.pathname === "/api/approvals") {
      return sendJson(response, 200, { ok: true, command: "approvals", cards: approvals.pending() });
    }
    // Above the `/api/` catch-all below, which would otherwise treat
    // "activity" as a controller command name and refuse it. The log is read
    // from the file the app writes: it records what THIS checkout ran, which
    // is a question no controller command answers.
    if (url.pathname === "/api/activity") {
      return sendJson(response, 200, readActivity(workspace));
    }
    if (url.pathname.startsWith("/api/")) {
      const command = decodedPath(url.pathname.slice("/api/".length));
      if (command === null) {
        return sendJson(response, 400, { ok: false, code: "bad_path", message: "malformed percent-escape in the request path" });
      }
      // A state change is not reachable by GET even when the command is on the
      // allowlist. The allowlist says what may run; the method says how a
      // person asked for it, and a link is not an ask.
      if (Object.hasOwn(WRITE_COMMANDS, command)) {
        return sendJson(response, 405, {
          ok: false, code: "method_not_allowed",
          message: `${command} changes state; POST /api/invoke`, command, tier: tierOf(command),
        });
      }
      // Off the thread. `invoke` is
      // synchronous, so a read costing the controller a minute answered this
      // route and no other for that minute. A screen that asks four questions
      // at once then paid the sum rather than the max, and the last of the
      // four was starved past Node's own request timeout — which the page
      // could only report as a refusal, naming whichever read lost the race.
      // `invokeAll` runs the same invocation through the same
      // `beginInvocation`: same allowlist, same gate, same 200-with-a-refusal
      // answer (B-c41529e7). Only the waiting is shared. Writes stay on the
      // synchronous POST path, where running two at once is a real hazard.
      return invokeAll(workspace, [{ command, args: flagsFrom(url.searchParams) }])
        .then(([result]) => sendJson(response, 200, result))
        .catch((error) => sendJson(response, 500, {
          ok: false, code: "request_failed", command, message: error.message,
        }));
    }
    if (url.pathname === "/commands") {
      return sendJson(response, 200, {
        ok: true,
        commands: Object.keys(READ_COMMANDS).sort(),
        writes: Object.keys(WRITE_COMMANDS).sort().map((command) => describeGate(command)),
      });
    }
    // The browser's copy of the tone table. client/tones.js re-exports it from
    // lib/ for Node, but lib/ is not served, so the server answers this path
    // with the same derived table as a module rather than the file.
    if (url.pathname === "/tones.js") {
      response.writeHead(200, { ...SECURITY_HEADERS, "content-type": TYPES[".js"] });
      return response.end(TONES_MODULE);
    }
    const file = clientFile(url.pathname === "/" ? "index.html" : url.pathname);
    if (!file) {
      return sendJson(response, 400, { ok: false, code: "bad_path", message: "path escapes the client directory" });
    }
    try {
      const body = readFileSync(file);
      response.writeHead(200, { ...SECURITY_HEADERS, "content-type": TYPES[extname(file)] || "application/octet-stream" });
      return response.end(body);
    } catch {
      return sendJson(response, 404, { ok: false, code: "not_found", message: url.pathname });
    }
  });
}

/**
 * Bind `port`, or the next one up if it is already taken. `port` 0 means "OS,
 * pick one" and never collides, so it is never retried. `onListening(url,
 * server)` fires once actually bound, naming the server that actually ended
 * up listening -- retries mean it is not necessarily the one serve() itself
 * returns. This is the one place the real URL is known, so anything that
 * needs it (opening a browser, closing the right server in a test) hooks in
 * here rather than guessing the port back from the caller's own arguments.
 */
// governs: B-02866b4c, B-7fc52f3f, B-8ebe1680
export function serve(workspace, port = 4180, { onListening, maxAttempts = 20 } = {}) {
  const bind = (candidatePort, attemptsLeft) => {
    const server = createApp(workspace);
    server.once("error", (error) => {
      if (error.code !== "EADDRINUSE" || candidatePort === 0 || attemptsLeft <= 0) throw error;
      process.stderr.write(`port ${candidatePort} is in use, trying ${candidatePort + 1}\n`);
      bind(candidatePort + 1, attemptsLeft - 1);
    });
    server.listen(candidatePort, "127.0.0.1", () => {
      // `port` may be 0, meaning "OS, pick one" — the actual bound port only
      // exists after listen() resolves, on server.address(). Printing the
      // requested port instead of the real one would report :0 as the URL.
      const bound = server.address().port;
      const url = `http://127.0.0.1:${bound}`;
      process.stdout.write(`${JSON.stringify({ ok: true, url, workspace })}\n`);
      onListening?.(url, server);
    });
    return server;
  };
  return bind(port, maxAttempts);
}
