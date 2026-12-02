// Process designer: Rodney Willis
// Older controller fixtures exercise receipt/runner contracts, not clocks.
// Give them an explicit simulated human agreement and monotonic dispatch time.
import { fixtureDir } from './fixture-temp.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
// governs: none
const controlledClocks = new Map();
// governs: none
export function fixtureClock(workspace, now) {
  assert.ok(Number.isFinite(Date.parse(now)), now);
  const root = fixtureDir('gdd-controlled-clock-');
  const clock = join(root, 'clock');
  const preload = join(root, 'clock.mjs');
  writeFileSync(clock, now);
  writeFileSync(preload, `import fs from 'node:fs'; Date.now=()=>Date.parse(fs.readFileSync(${JSON.stringify(clock)},'utf8')); globalThis.Date=new Proxy(Date,{construct(target,args){return Reflect.construct(target,args.length?args:[Date.now()]);}});`);
  controlledClocks.set(workspace, { clock, preload, now });
  return { clock, preload };
}
// governs: none
export function fixtureControllerArgs(argv) {
  const workspace = argv[argv.indexOf('--workspace') + 1];
  const controlled = controlledClocks.get(workspace);
  if (!controlled) return fixtureSessionArgs(argv);
  const args = [...argv];
  if (!args.includes('--now')) args.push('--now', controlled.now);
  const admitted = fixtureSessionArgs(args);
  controlled.now = admitted[admitted.indexOf('--now') + 1];
  writeFileSync(controlled.clock, controlled.now);
  return ['--import', pathToFileURL(controlled.preload).href, ...admitted];
}
// governs: none
function fixtureSessionArgs(argv) {
  const args = [...argv];
  // Certification dry-run refuses before session admission or any writes.
  if (args.includes('certify') && args.includes('run') && args.includes('--dry-run')) return args;
  const controller = args.find(value => typeof value === 'string' && basename(value) === 'gdd.mjs');
  const workspace = args[args.indexOf('--workspace') + 1];
  if (!controller || !args.includes('--workspace')) return args;
  const scopedApplication = args.includes('--decision') && (args.includes('waive') || args.includes('remove')) && !args.includes('--approved-by');
  const dispatch = scopedApplication || args.includes('run') || args.includes('assess') || args.includes('resolve') && args.includes('decide') || args.includes('amend') && args.includes('--proposal');
  const nextRead = args.includes('next');
  const coordination = args.includes('goal') && (args.includes('start') || args.includes('switch')) || args.includes('decide') && args.includes('answer');
  if (!dispatch && !nextRead && !coordination) return args;
  const named = args.includes('--goal') ? args[args.indexOf('--goal')+1] : null;
  const goalRoot = join(workspace, '.gdd/goals');
  if (!existsSync(goalRoot)) return args;
  const pointer = join(workspace, '.gdd/context.json');
  const selected = named || (existsSync(pointer) ? JSON.parse(readFileSync(pointer)).active_goal : null);
  const ids = readdirSync(goalRoot).filter(id => selected && id.includes(selected));
  if (ids.length !== 1) return args;
  const nowIndex = args.indexOf('--now');
  const requestedNow = nowIndex >= 0 ? args[nowIndex + 1] : new Date().toISOString();
  const history = readFileSync(join(goalRoot, ids[0], 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  const now = new Date(Math.max(Date.parse(requestedNow), ...history.map(event=>Date.parse(event.timestamp)))).toISOString();
  const root = join(workspace,'.gdd/sessions');
  if (!existsSync(root) || !readdirSync(root).some(id=>id.startsWith('SESSION-'))) {
    if (nextRead || coordination) return args;
    const started = spawnSync(process.execPath,[controller,'--workspace',workspace,'--now',now,'session','start','--goal',ids[0],'--interval-seconds','315360000','--approved-by','Fixture human'],{encoding:'utf8'});
    assert.equal(JSON.parse(started.stdout).ok,true,started.stdout+started.stderr);
  }
  const id = readdirSync(root).find(id=>id.startsWith('SESSION-'));
  const record = JSON.parse(readFileSync(join(root,id,'session.json')));
  if (nowIndex >= 0) args[nowIndex+1] = new Date(Math.max(Date.parse(now), Date.parse(record.recorded_at))).toISOString();
  if (nowIndex < 0) args.push('--now', new Date(Math.max(Date.parse(now), Date.parse(record.recorded_at))).toISOString());
  return args;
}
