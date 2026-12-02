// Process designer: Rodney Willis
// Stand-in reviewer only; no node:test hooks may enter the reviewer transcript.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testShell } from '../lib/run.mjs';

// governs: none
export function fixtureReport(brief, { fail = false, incomplete = false, failChecks = [], known = [] } = {}) {
  const request = JSON.parse(brief.match(/Report request:\n([^\n]+)/)[1]);
  const target = brief.match(/Impact targets: ([^\n]+)\./)[1].split(', ')[0];
  const evidence = [{ kind: 'command', reference: 'node probe.mjs', input_origin: 'Simulated ordinary fixture command', expected: 'The probe prints the time', observed: fail ? 'The probe prints no time' : 'The probe prints the time' }];
  const failures = failChecks.length ? failChecks : [request.check_ids[0]];
  const findings = fail && !request.finding_ids.length ? failures.map((check,index)=>({key:'fixture-failure-'+index,summary:'The time is not printed for '+check,check_ids:[check],impact:{target_id:target,explanation:'The command violates the stated fixture purpose'},evidence})) : [];
  const assessments = request.phase === 'certify' ? request.finding_ids.map(finding_id => ({finding_id,disposition:fail?'still_failing':'fixed',reasonable:{status:'met',rationale:'The simulated ordinary command was reproduced',evidence},impact:{status:'met',target_id:target,rationale:'The simulated output directly violates the fixture purpose',evidence},rationale:fail?'The fixture repair claim does not fix the reproduced failure':'The claimed repair was independently reproduced',evidence})) : [];
  const coverage = request.check_ids.map(check_id=>{
    const refs = [...findings.filter(f=>f.check_ids.includes(check_id)).map(f=>f.key), ...(fail?known.filter(f=>request.finding_ids.includes(f.id)&&f.attributes.check_ids.includes(check_id)).map(f=>f.id):[])];
    return {check_id,result:refs.length?'findings':'met',finding_refs:refs,rationale:'Checked the simulated fixture command',evidence};
  });
  const response = {protocol:request.protocol,request_id:request.request_id,subject_id:request.subject_id,phase:request.phase,corrects:request.corrects,complete:!incomplete,coverage,findings,assessments,proposed_verdict:request.phase==='review'?null:findings.length?'DEFER':fail?'FAIL':'PASS'};
  return 'GDD_REPORT_BEGIN\n'+JSON.stringify(response)+'\nGDD_REPORT_END\n';
}

// governs: none
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [briefPath, workspace, encoded, options] = process.argv.slice(2);
  const command = Buffer.from(encoded, 'base64').toString('utf8');
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const shell = testShell(command.replaceAll('{brief}', quote(briefPath)).replaceAll('{workspace}', quote(workspace)));
  const result = spawnSync(shell.file, shell.args, {encoding:'utf8',maxBuffer:20*1024*1024,env:{...process.env,GDD_FIXTURE_PHASE:JSON.parse(readFileSync(briefPath,'utf8').match(/Report request:\n([^\n]+)/)[1]).phase}});
  process.stdout.write(result.stdout || '');
  process.stderr.write(result.stderr || '');
  const usage = (result.stdout || '').match(/tokens used\n(?:[0-9]+|[1-9][0-9]{0,2}(?:,[0-9]{3})+)\s*$/);
  if (usage) process.stderr.write('\n'+usage[0]);
  writeFileSync(join(workspace,'.gdd/fixture-brief.txt'),readFileSync(briefPath,'utf8'));
  if (result.status === 0) {
    const brief = readFileSync(briefPath,'utf8');
    const goal = (brief.match(/^Goal identifier \(technical source\): (GOAL-\S+)$/m) || brief.match(/^Certification brief: (GOAL-\S+)/))[1];
    const known = JSON.parse(readFileSync(join(workspace,'.gdd/goals',goal,'graph.json'))).nodes.filter(n=>n.type==='finding');
    process.stdout.write('\n'+fixtureReport(brief,{...JSON.parse(options),known}));
  }
  process.exitCode = result.status ?? 1;
}
