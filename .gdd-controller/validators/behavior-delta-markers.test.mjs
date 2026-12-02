// Process designer: Rodney Willis
//
// B-8f1e1c37 and B-eeb1f9f4: ordered markers past nine digits, a bare
// emptiness marker over its reason, a wrapped Behavior delta heading, and
// bucket labels behind named references, in-word emphasis and code spans.
import "./fixture-temp.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import { parseBehaviorDelta } from "../lib/plans.mjs";

const delta = (body, heading = "### Behavior delta") =>
  parseBehaviorDelta(`## Specifications\n\n${heading}\n\n${body}\n`);

// verifies: B-8f1e1c37, B-eeb1f9f4
test("a ten-digit ordered marker opens no list item, so a strict Establish stays strict", () => {
  const parsed = delta("**Establish**\n\n- `B-11111111` lands with the exporter\n\n1234567890. That figure is the row count.\n");
  assert.equal(parsed.confident, true);
  assert.deepEqual(parsed.buckets.establish.ids, ["B-11111111"]);
  assert.equal(parsed.buckets.establish.unnamed, 0);
});

// verifies: B-8f1e1c37
test("a nine-digit ordered marker is still a list item", () => {
  const parsed = delta("**Establish**\n\n- `B-11111111` lands with the exporter\n\n123456789. a second forecast naming nothing\n");
  assert.equal(parsed.buckets.establish.unnamed, 1);
});

// verifies: B-8f1e1c37
test("a bare emptiness marker over a long justification paragraph forecasts zero", () => {
  const parsed = delta("**Establish**\n\nNone\n\nThis slice only retires an old rule and adds nothing new at all.\n");
  assert.equal(parsed.authored, true);
  assert.equal(parsed.buckets.establish.entries, 0);
  assert.equal(parsed.buckets.establish.unnamed, 0);
});

// verifies: B-8f1e1c37
test("a marker that runs on into a claim on the same paragraph still forecasts", () => {
  const parsed = delta("**Establish**\n\nNone of the exporter's rules\nsurvive the rewrite.\n");
  assert.equal(parsed.buckets.establish.entries, 1);
});

for (const heading of ["### [Behavior delta](#behavior-delta)", "### <em>Behavior delta</em>", "### <b>Behavior delta</b>"]) {
  // verifies: B-8f1e1c37
  test(`a heading spelled ${heading} is the Behavior delta subsection`, () => {
    const parsed = delta("**Establish** — `B-11111111` lands.", heading);
    assert.equal(parsed.authored, true);
    assert.deepEqual(parsed.buckets.establish.ids, ["B-11111111"]);
  });
}

for (const label of ["&Aopf;mend: `B-1234abcd`", "Am**end**: `B-1234abcd`", "Am`end`: `B-1234abcd`", "1234567890. Amend: `B-1234abcd`"]) {
  // verifies: B-eeb1f9f4
  test(`a label spelled ${label} is refused by name rather than filed as an entry`, () => {
    const parsed = delta(`**Establish** — \`B-11111111\` lands.\n\n${label}\n`);
    assert.equal(parsed.confident, false);
    assert.ok(parsed.unreadable.some((reason) => /not the house form for Amend/.test(reason)), parsed.unreadable.join("\n"));
  });
}
