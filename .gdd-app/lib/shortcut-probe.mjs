// Process designer: Rodney Willis
// What `./gdd app` (and `gdd.cmd app`) asks before starting a server: is the
// port already serving this repository's app, another process, or nothing?
// Both shells run this one file, so the sh script and the batch file share a
// single implementation of the probe, the decision, and the browser launch.
//
// Run as: node shortcut-probe.mjs ROOT [app arguments...]
// Exit 0: this repository's app already answers; the URL was printed and,
//         unless --no-open, the browser opened. Nothing else runs.
// Exit 3: the port is held by something else; the reason is on stderr.
// Exit 4: nothing is listening, --port is 0 (the OS picks), or --port is not
//         a port, which gdd-app.mjs refuses itself; the caller starts it.
import { realpathSync } from "node:fs";
import { request } from "node:http";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { openBrowser } from "./browser.mjs";
import { readPort } from "./port.mjs";

// governs: none
export const DEFAULT_PORT = 4180;
// governs: none
export const PROBE_TIMEOUT_MS = 2000;

/**
 * The port gdd-app.mjs would bind, from the same `readPort` the app uses.
 * `null` when the app would refuse it, and 0 when the OS would pick one; the
 * caller probes neither and leaves both to gdd-app.mjs.
 */
// governs: B-18250656
export function portFrom(args) {
  const read = readPort(args);
  if (read.kind === "port") return read.port;
  if (read.kind === "absent") return DEFAULT_PORT;
  return null;
}

/**
 * Ask 127.0.0.1:<port>/api/identity who is serving. Resolves to one of
 * `{ kind: "free" }` (connection refused), `{ kind: "gdd", workspace }` (a
 * 200 JSON body with app "gdd-app" and a string workspace), or
 * `{ kind: "foreign" }` for every other answer: another status, a body that
 * is not that JSON, a reset, or no complete answer within the timeout. The
 * timeout bounds the whole exchange, so a listener that trickles bytes forever
 * cannot hold the probe open.
 */
// governs: B-18250656
export function probe(port, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  return new Promise((resolvePromise) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolvePromise(value);
    };
    const deadline = setTimeout(() => { req.destroy(); settle({ kind: "foreign" }); }, timeoutMs);
    const req = request({ host: "127.0.0.1", port, path: "/api/identity", method: "GET" }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => settle(classify(res.statusCode, body)));
      res.on("error", () => settle({ kind: "foreign" }));
    });
    req.on("error", (error) => settle(error.code === "ECONNREFUSED" ? { kind: "free" } : { kind: "foreign" }));
    req.end();
  });
}

/** Only a 200 carrying `{ app: "gdd-app", workspace: <string> }` is a GDD app. */
// governs: B-18250656
export function classify(status, body) {
  if (status !== 200) return { kind: "foreign" };
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { kind: "foreign" };
  }
  if (!parsed || typeof parsed !== "object" || parsed.app !== "gdd-app" || typeof parsed.workspace !== "string") {
    return { kind: "foreign" };
  }
  return { kind: "gdd", workspace: parsed.workspace };
}

/**
 * Only an absolute workspace can be this repository. realpath resolves a
 * relative or empty path against the caller's cwd, so "" and "." from the
 * root would look like this app. A path realpath cannot resolve is not this
 * root either: rethrowing prints a stack trace where the caller expects the
 * one-line refusal. Any resolution error is that case, not only a missing path.
 */
// governs: B-18250656
function sameRoot(a, b) {
  if (!isAbsolute(a) || !isAbsolute(b)) return false;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch (error) {
    if (typeof error?.code === "string") return false;
    throw error;
  }
}

/**
 * Decide and act. Returns the exit code described at the top of this file.
 * `open` and the output streams are injectable so a test can run the decision
 * without a browser.
 */
// governs: B-18250656
export async function run(root, args, {
  stdout = process.stdout, stderr = process.stderr, open = openBrowser, timeoutMs = PROBE_TIMEOUT_MS,
} = {}) {
  const port = portFrom(args);
  if (port === null || port === 0) return 4;
  const answer = await probe(port, { timeoutMs });
  if (answer.kind === "free") return 4;
  if (answer.kind === "gdd" && sameRoot(answer.workspace, root)) {
    const url = `http://127.0.0.1:${port}/`;
    stdout.write(`${url}\n`);
    if (!args.includes("--no-open")) open(url);
    return 0;
  }
  const holder = answer.kind === "gdd" ? `another GDD workspace at ${answer.workspace}` : "a non-GDD process";
  stderr.write(`gdd: port ${port} is in use by ${holder}; pass --port to choose another.\n`);
  return 3;
}

// governs: B-18250656, B-be1c29d8
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [root, ...rawArgs] = process.argv.slice(2);
  const args = rawArgs[0] === "--app-subcommand" && rawArgs[1] === "app" ? rawArgs.slice(2) : rawArgs;
  process.exitCode = await run(root, args);
}
