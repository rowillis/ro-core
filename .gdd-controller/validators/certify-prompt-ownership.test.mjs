// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { windowsGitBash } from './fakegit-fixture.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { renderSurfaces } from '../lib/surfaces.mjs';

// Evaluate the shipped prompt assembly before ladder resolution; no provider or server runs.
function promptFor(kind) {
  const root = fixtureDir('gdd-certify-prompt-');
  const source = readFileSync(new URL('../scripts/certify.sh', import.meta.url), 'utf8');
  const prefix = source.slice(0, source.indexOf('ROUND="${GDD_CERTIFY_ROUND:-}"'));
  const script = join(root, 'certify.sh');
  const brief = join(root, 'brief.md');
  copyFileSync(new URL('../scripts/rung.sh', import.meta.url), join(root, 'rung.sh'));
  writeFileSync(script, prefix + `\nprintf '%s\\n' "$PROMPT"\n`);
  writeFileSync(brief, kind + ' GOAL-2026-09-fixture\n');
  const result = spawnSync(windowsGitBash(), [script, brief, root], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

// verifies: B-8af370aa
test("certify.sh routes evidence gaps instead of asking certifiers to execute tests", () => {
  for (const kind of ["Certification brief:", "Consistency sweep brief:"]) {
    const prompt = promptFor(kind);
    assert.match(prompt, /Never execute tests/);
    assert.match(prompt, /controller's gate results/);
    assert.match(prompt, /evidence gap.*finding.*owning stage/);
    assert.doesNotMatch(prompt, /node --test|run the tests|Run targeted tests|exercise it rather than only citing it/);
  }
});

// verifies: B-8af370aa
test("certify.sh includes the required time guidance in goal and sweep handoffs", () => {
  for (const kind of ["Certification brief:", "Consistency sweep brief:"]) {
    const prompt = promptFor(kind);
    assert.ok(prompt.includes("Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better."));
  }
});

// verifies: B-ee2d301f
test("certification-procedure.md forbids certifier test execution, including custom invokers", () => {
  const source = readFileSync(new URL('../controller/certification-procedure.md', import.meta.url), 'utf8');
  assert.match(source, /Never run tests or a test runner/, 'controller/certification-procedure.md');
  assert.doesNotMatch(source, /run targeted tests|node --test|reviewer reproduces every claim itself|pipe a noisy command/, 'controller/certification-procedure.md');
  assert.match(source, /custom `--invoke`[^\n]*never execute tests[^\n]*owning stage/, 'controller/certification-procedure.md');
});

