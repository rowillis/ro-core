// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Fixture-only transport: the command supplies auxiliary prose; this builder
// supplies explicit structured coverage and simulated independent dispositions.
// It never changes controller parsing of a legacy response.
// governs: none
export function reportInvocation(command, { fail = false, incomplete = false, failChecks = [], known = [] } = {}) {
  const executable = fileURLToPath(new URL('../test-support/certification-fixture-output.mjs', import.meta.url));
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  return [quote(process.execPath), quote(executable), '{brief}', '{workspace}', quote(Buffer.from(command).toString('base64')), quote(JSON.stringify({fail,incomplete,failChecks}))].join(' ');
}

/** Explicitly finish the fixture's review, coder adjudication and certification. */
// governs: none
export function finishFixtureReview(run, invoke, args, workspace) {
  if (!run.ok || run.result !== 'adjudication_required' || args.includes('--dry-run')) return run;
  assert.equal(run.verdict, null);
  const graph = JSON.parse(readFileSync(join(workspace, '.gdd/goals', run.goal_id, 'graph.json')));
  for (const node of run.finding_ids.filter(id => !graph.nodes.find(n => n.id === id).attributes.adjudication)) {
    const resolved = invoke(['finding','resolve','--goal',run.goal_id,'--node',node,'--resolution','Simulated coder repair claim for independent reassessment','--evidence','node probe.mjs']);
    assert.equal(resolved.ok,true,JSON.stringify(resolved));
  }
  return invoke(args);
}
