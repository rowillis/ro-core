// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { narrowBehaviorOverlap } from "../lib/narrowing.mjs";

// governs: none
export const LIB_DIR = join(dirname(fileURLToPath(new URL(import.meta.url))), "..", "lib");

/* ------------------------------------------------------- shared fixtures */

/** A real git repository in a temp directory. */
// governs: none
export function initRepo(prefix) {
  const workspace = fixtureDir(prefix);
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  return workspace;
}

// governs: none
export function write(workspace, path, text) {
  const absolute = join(workspace, path);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, text);
}

// governs: none
export function commit(workspace, message) {
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", message]);
  return execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

/** A minimal fake behavior record, shaped like what `overlappingBehaviors` returns. */
// governs: none
export function fakeBehavior(id, appliesTo) {
  return { id, statement: `statement for ${id}`, status: "active", applies_to: [appliesTo] };
}

// governs: none
export function fixedCandidates(list) {
  return () => list;
}

// governs: none
export function noAdditions() {
  return () => null;
}
