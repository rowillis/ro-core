// Process designer: Rodney Willis
// Ready-to-emit grant: a fingerprint-bound slice snapshot beside the plan file.
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { existsSync, fail, readJson, writeJsonAtomic } from "./core.mjs";
import { rmSync } from "node:fs";

/**
 * The canonical form a grant compares in, exported so a caller that STORES
 * one of these values normalizes it the same way this module matches it.
 * Comparing in NFC while recording the caller's raw bytes let two
 * byte-distinct outcomes match one grant and leave the goal carrying a value
 * the snapshot never authorized.
 */
// governs: B-0bb1f2bb
export function nfc(value) {
  return String(value ?? "").normalize("NFC").replace(/\r\n/g, "\n");
}

// governs: none
function sorted(values) {
  return [...new Set((values || []).map((item) => String(item)))].sort();
}

// governs: B-0bb1f2bb, B-e5cfcea3
export function grantPathFor(planPath) {
  return join(dirname(planPath), basename(String(planPath)).replace(/\.md$/i, "") + ".ready.json");
}

// governs: B-0bb1f2bb
export function sliceFromParsed(parsed) {
  return {
    outcome: nfc(parsed.outcome || ""),
    criteria: sorted(parsed.criteria),
    scope_in: sorted(parsed.scopeIn),
    scope_out: sorted(parsed.scopeOut),
    preserves: sorted(parsed.preserves),
    retires: sorted(parsed.retires),
    resolves: sorted(parsed.resolves),
    concept: nfc(parsed.sections?.concept?.body),
    workflows: nfc(parsed.sections?.workflows?.body),
    specifications: nfc(parsed.sections?.specifications?.body),
  };
}

// governs: B-0bb1f2bb
export function fingerprintSlice(slice) {
  const canonical = {
    outcome: slice.outcome || "",
    criteria: sorted(slice.criteria),
    scope_in: sorted(slice.scope_in),
    scope_out: sorted(slice.scope_out),
    preserves: sorted(slice.preserves),
    retires: sorted(slice.retires),
    resolves: sorted(slice.resolves),
    concept: nfc(slice.concept),
    workflows: nfc(slice.workflows),
    specifications: nfc(slice.specifications),
  };
  const json = JSON.stringify(canonical, Object.keys(canonical).sort());
  return createHash("sha256").update(json, "utf8").digest("hex");
}

// governs: none
export function readGrant(planPath) {
  const path = grantPathFor(planPath);
  if (!existsSync(path)) return null;
  return { path, grant: readJson(path) };
}

// governs: none
export function writeGrant(planPath, grant) {
  writeJsonAtomic(grantPathFor(planPath), grant);
}

// governs: none
export function deleteGrant(planPath) {
  const path = grantPathFor(planPath);
  if (!existsSync(path)) return false;
  rmSync(path, { force: true });
  return true;
}

// governs: B-0bb1f2bb
export function flagsMatchSlice(flags, slice, valuesOf) {
  const mismatches = [];
  const check = (name, expected, normalize = String) => {
    if (!flags.has(name)) return;
    // valuesOf is the caller's repeatable-flag reader, so a bare flag refuses
    // there with missing_argument before it is compared with the grant.
    const given = valuesOf(name).map(normalize);
    const want = expected.map(normalize);
    const same = given.length === want.length && [...given].sort().join("\0") === [...want].sort().join("\0");
    if (!same) mismatches.push(name);
  };
  // `outcome` goes through the same length-aware comparison as every other
  // flag rather than reading one value out of the list. Reading `[0]` matched
  // the grant against the FIRST --outcome while `one()` hands the command the
  // LAST, so `--outcome <granted> --outcome anything` matched a snapshot it
  // did not emit. It carries `nfc` where the others carry `String`.
  check("outcome", [slice.outcome], nfc);
  check("criterion", slice.criteria);
  check("success", slice.criteria);
  check("in", slice.scope_in);
  check("out", slice.scope_out);
  check("preserves", slice.preserves);
  check("retires", slice.retires);
  check("resolves", slice.resolves);
  if (flags.has("clear-preserves") || flags.has("clear-retires")) mismatches.push("clear");
  return mismatches;
}

// governs: B-d7bc3a52
export const malformedGrants = (goal) => (goal.authority?.preauthorized_actions || [])
  .map((entry, index) => ({ entry, index }))
  .filter(({ entry }) => !entry || typeof entry !== "object" || Array.isArray(entry) || !entry.id);

// governs: B-d7bc3a52
export function refuseMalformedAuthority(goal) {
  const malformed = malformedGrants(goal);
  if (malformed.length) {
    fail("malformed_authority", "authority.preauthorized_actions holds entries that are not grants; run `gdd goal repair-authority`", {
      indexes: malformed.map((item) => item.index),
    });
  }
}
