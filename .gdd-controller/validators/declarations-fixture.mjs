// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoKind } from "../lib/bundle.mjs";
import { splitDeclarations, namelessMayHideDeclaration } from "../lib/declarations.mjs";
import { narrowBehaviorOverlap } from "../lib/narrowing.mjs";

// governs: none
export function namedResult(text) {
  const result = splitDeclarations(text, "case.mjs");
  assert.equal(result.ok, true, `expected an ok split, got ${JSON.stringify(result)}`);
  return result;
}

// governs: none
export function names(result) {
  return result.declarations.map((d) => d.name).filter((n) => n !== null);
}

// governs: none
export function governsByName(result) {
  return Object.fromEntries(result.declarations.filter((d) => d.name !== null).map((d) => [d.name, d.governs]));
}

// WORK-0012 (splitter half): a top-level const/let/var binds every name it
// introduces, comma-separated declarators and destructuring patterns
// included; a declaration whose binds cannot be fully read is marked
// binds_complete: false.

// governs: none
export function bindsOf(result, name) {
  const decl = result.declarations.find((d) => d.name === name);
  assert.ok(decl, `no declaration named ${name}`);
  return decl;
}
