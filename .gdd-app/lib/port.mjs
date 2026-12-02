// Process designer: Rodney Willis
// The one reading of a --port argument. gdd-app.mjs binds what this returns,
// and ./gdd app probes what this returns, so the port the shortcut asks
// about is always the port the app would take.

/**
 * A `--port` value as a port: decimal digits only (leading zeros allowed),
 * 0 to 65535, where 0 means "let the OS pick". `null` for anything else --
 * hex, exponents, signs, spaces, fractions, empty, or out of range.
 */
// governs: B-18250656
export function parsePort(value) {
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) return null;
  const port = Number(value);
  return port <= 65535 ? port : null;
}

/**
 * The first port argument in `args`. `--port N` and `--port=N` are the two
 * spellings; the first of either wins, and a separate `--port` whose next
 * token is missing or itself a flag is `missing`. Anything else, including
 * `--port:` and `--ports=1`, is not a port argument. `invalid` is a value
 * `parsePort` refuses. No match is `absent` -- the caller supplies 4180.
 */
// governs: B-18250656
export function readPort(args) {
  if (!Array.isArray(args)) return { kind: "absent" };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (typeof arg !== "string") continue;
    let value;
    if (arg === "--port") {
      const next = args[index + 1];
      if (next === undefined || (typeof next === "string" && next.startsWith("--"))) return { kind: "missing" };
      value = next;
    } else if (arg.startsWith("--port=")) {
      value = arg.slice("--port=".length);
    } else {
      continue;
    }
    const port = parsePort(value);
    return port === null ? { kind: "invalid" } : { kind: "port", port };
  }
  return { kind: "absent" };
}
