// Process designer: Rodney Willis
// Every hash link a screen writes must name a route that exists. The router
// falls back to the pipeline for an unknown path, so a link to a removed
// screen is not an error — it is a button that silently does nothing.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DETAIL_ROUTES, makeRoutes } from "../client/app.js";

const CLIENT = fileURLToPath(new URL("../client/", import.meta.url));

// verifies: B-a78f4b84
test("no screen links to a hash route the router does not have", () => {
  const live = new Set([
    ...makeRoutes().map((route) => route.path),
    ...Object.keys(DETAIL_ROUTES),
  ]);
  const dead = [];
  for (const name of readdirSync(CLIENT).filter((f) => f.endsWith(".js"))) {
    const source = readFileSync(join(CLIENT, name), "utf8");
    for (const match of source.matchAll(/href="#\/([a-z-]+)/g)) {
      if (!live.has(match[1])) dead.push(`${name}: #/${match[1]}`);
    }
  }
  assert.deepEqual(dead, [], `dead hash links: ${dead.join(", ")}`);
});
