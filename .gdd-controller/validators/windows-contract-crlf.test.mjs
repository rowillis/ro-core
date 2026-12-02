// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { contractIsCurrent, generateContract, readCheckedContract } from "../lib/contract.mjs";
import { ControllerError } from "../lib/core.mjs";

const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");

function copyProcessTreeWithSchemaEndings(mode) {
  const copy = join(fixtureDir(`gdd-contract-${mode}-`), ".gdd-controller");
  cpSync(processRoot, copy, { recursive: true });
  const schemaRoot = join(copy, "schemas");
  for (const name of readdirSync(schemaRoot).filter((entry) => entry.endsWith(".schema.json"))) {
    const full = join(schemaRoot, name);
    const lfText = readFileSync(full, "utf8").replace(/\r\n/g, "\n");
    writeFileSync(full, mode === "crlf" ? lfText.replace(/\n/g, "\r\n") : lfText, "utf8");
  }
  return copy;
}

// verifies: B-6d9a97d6, B-e5cfcea3, B-1aec79ea
test("contract schema SHA-256 digests match across LF and CRLF checkouts and stay current against checked-in contract.json", () => {
  const lfTree = copyProcessTreeWithSchemaEndings("lf");
  const crlfTree = copyProcessTreeWithSchemaEndings("crlf");

  const lfContract = generateContract(lfTree);
  const crlfContract = generateContract(crlfTree);
  assert.deepEqual(crlfContract.schemas, lfContract.schemas);
  assert.equal(contractIsCurrent(readCheckedContract(crlfTree), crlfContract), true);
});

// verifies: B-6d9a97d6, B-e5cfcea3, B-1aec79ea
test("real schema content changes still mark contract stale and bare CR is left intact", () => {
  const tree = copyProcessTreeWithSchemaEndings("crlf");
  const target = join(tree, "schemas", "area.schema.json");
  const original = readFileSync(target, "utf8");
  const edited = original.replace('"GDD Area"', '"GDD Area Edited"');
  assert.notEqual(edited, original);
  writeFileSync(target, edited, "utf8");

  const modified = generateContract(tree);
  assert.equal(contractIsCurrent(readCheckedContract(tree), modified), false);

  // Bare CR outside string literals is valid JSON whitespace and left untouched by lf().
  const bareCrText = original.replace(/\r\n/g, "\n").replace('"$schema"', '\r"$schema"');
  assert.notEqual(bareCrText, original.replace(/\r\n/g, "\n"));
  writeFileSync(target, bareCrText, "utf8");
  const crGenerated = generateContract(tree);
  assert.notEqual(crGenerated.schemas["area.schema.json"].sha256, readCheckedContract(tree).schemas["area.schema.json"].sha256);
});

// verifies: B-6d9a97d6, B-1aec79ea
test("contract generation refuses invalid UTF-8, malformed JSON, and non-object JSON schema files with unreadable_state", () => {
  const badUtf8Tree = copyProcessTreeWithSchemaEndings("lf");
  writeFileSync(join(badUtf8Tree, "schemas", "area.schema.json"), Buffer.from([0xff, 0xfe, 0xfd]));
  assert.throws(
    () => generateContract(badUtf8Tree),
    (error) => error instanceof ControllerError && error.code === "unreadable_state",
  );

  const badJsonTree = copyProcessTreeWithSchemaEndings("lf");
  writeFileSync(join(badJsonTree, "schemas", "area.schema.json"), "{ invalid json", "utf8");
  assert.throws(
    () => generateContract(badJsonTree),
    (error) => error instanceof ControllerError && error.code === "unreadable_state",
  );

  const nonObjectTree = copyProcessTreeWithSchemaEndings("lf");
  writeFileSync(join(nonObjectTree, "schemas", "area.schema.json"), "[]", "utf8");
  assert.throws(
    () => generateContract(nonObjectTree),
    (error) => error instanceof ControllerError && error.code === "unreadable_state",
  );
});
