// Process designer: Rodney Willis
// Run with Node to create a disposable real-controller workspace. No listener
// starts unless --serve is explicitly supplied by the unrestricted coordinator.
import { fixtureDir } from '../validators/fixture-temp.mjs';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { satisfiedWithEntries } from './acceptance-fixture.mjs';

// governs: none
function decisionScenarios(gdd, root, goals) {
  // These forms are all authored through decide request, including a legacy
  // missing-explanation form. None are repaired by interpreting unknown input.
  const variants = [
    {name:'Legacy missing explanation', question:'What did the older rollout record establish?', attrs:[], visible:['No supported recommendation','consequence unknown']},
    {name:'Unknown explanatory shape', question:'Can this unknown explanation be interpreted?', attrs:['consequences={"Slow rollout":"<img onerror=evil()>"}','explanation={"new_shape":"Do not infer meaning"}'], visible:['No supported recommendation','consequence unknown','Do not infer meaning']},
    {name:'Conflicting supported explanation', question:'Which of these contradictory impacts is established?', recommend:'Slow rollout', attrs:['recommendation_reason=Observe carefully','consequences=[{"choice":"Slow rollout","impact":"Takes two days"},{"choice":"Slow rollout","impact":"Finishes today"}]'], visible:['Observe carefully','consequence unknown']},
    {name:'Empty supported explanation', question:'Does an empty explanation support advice?', recommend:'Slow rollout', attrs:['recommendation_reason=""','consequences=[{"choice":"Slow rollout","impact":""}]'], visible:['No supported recommendation','consequence unknown']},
    {name:'Recommendation outside allowed choices', question:'May an unlisted recommendation be executed?', recommend:'Unlisted rollout', attrs:['recommendation_reason=Unsupported advice'], visible:['No supported recommendation','consequence unknown']},
    {name:'Consequence outside allowed choices', question:'Does an unlisted consequence add an allowed choice?', attrs:['consequences=[{"choice":"Unlisted rollout","impact":"Invented outcome"}]'], visible:['No supported recommendation','consequence unknown']},
  ];
  const decisions = goals.map((owner,index)=>({name:'Fully explained '+['alpha','beta'][index], owner, ownerTitle:'Release '+['alpha','beta'][index], id:'DEC-0001', options:['Slow rollout','Fast rollout'], visible:['Takes two days','Finishes today','Allows two days of observation','Independent confirmation unknown'], source:'controller decide request', allowedMutations:'Tester may answer only an original allowed option in this disposable workspace.'}));
  for(const [index, variant] of variants.entries()) {
    gdd('decide','request','--goal',goals[0],'--question',variant.question,'--trigger','material_intent_change','--option','Slow rollout','--option','Fast rollout',...(variant.recommend?['--recommend',variant.recommend]:[]),...variant.attrs.flatMap(attr=>['--attr',attr]));
    decisions.push({name:variant.name,owner:goals[0],ownerTitle:'Release alpha',id:'DEC-'+String(index+2).padStart(4,'0'),question:variant.question,options:['Slow rollout','Fast rollout'],visible:variant.visible,source:'controller decide request',allowedMutations:'Tester may answer only Slow rollout or Fast rollout. Unknown context is not authority.'});
  }

  // Synthetic legacy stored forms: the current producer owns rationale and
  // requires work titles. Only this disposable graph is deliberately changed.
  gdd('decide','request','--goal',goals[0],'--question','Which conflicting recommendation reason is established?','--trigger','material_intent_change','--option','Slow rollout','--option','Fast rollout','--recommend','Slow rollout','--attr','recommendation_reason=First reason');
  gdd('work','add','--goal',goals[0],'--title','Legacy missing description','--satisfies','SC-0001');
  const legacyPath=join(root,'.gdd/goals',goals[0],'graph.json');
  const legacy=JSON.parse(readFileSync(legacyPath,'utf8'));
  legacy.nodes.find(node=>node.id==='DEC-0008').attributes.rationale='Conflicting reason';
  legacy.nodes.find(node=>node.id==='WORK-0002').title='';
  writeFileSync(legacyPath,JSON.stringify(legacy,null,2));
  decisions.push({name:'Synthetic legacy conflicting reasons',owner:goals[0],ownerTitle:'Release alpha',id:'DEC-0008',question:'Which conflicting recommendation reason is established?',options:['Slow rollout','Fast rollout'],visible:['No supported recommendation','consequence unknown','First reason','Conflicting reason'],source:'SYNTHETIC legacy graph attributes.rationale, not a current controller-produced form',allowedMutations:'Read only; do not answer this intentionally altered historical shape.'});

  return decisions;
}

// governs: none
export function buildPresentationFixture({ acceptance: includeAcceptance = true } = {}) {
  const source = fileURLToPath(new URL('../../', import.meta.url));
  const root = fixtureDir('gdd-presentation-');
  const git = spawnSync('git', ['init', '-q', '--initial-branch=main', root], {encoding:'utf8'});
  if (git.status !== 0) throw new Error(git.stderr);
  cpSync(join(source,'.gdd-controller'),join(root,'.gdd-controller'),{recursive:true});
  const {GDD_CERTIFICATION_CONFIG: ignored, ...env} = process.env;
  const gdd = (...args) => {
    const result=spawnSync(process.execPath,[join(root,'.gdd-controller/gdd.mjs'),'--workspace',root,...args],{encoding:'utf8',env});
    if(result.status!==0) throw new Error(`${args.join(' ')}: ${result.stdout} ${result.stderr}`);
    return JSON.parse(result.stdout);
  };
  gdd('init');
  const defect=gdd('behavior','capture','--statement','The fixture probe has no output.','--applies-to','fixture-probe.mjs','--defect','The fixture probe should show a value.').behavior_id;
  const goals=[];const ideas=[];
  for(const suffix of ['alpha','beta']) {
    const goal=gdd('goal','start','--title',`Release ${suffix}`,'--outcome',`Operators read ${suffix}`,'--success',`The ${suffix} label appears`,'--from-defect',defect,'--input-form','none|This disposable fixture probe reads no uncontrolled input').goal_id;
    gdd('work','add','--goal',goal,'--title',`Build ${suffix} widget`,'--satisfies','SC-0001');
    gdd('decide','request','--goal',goal,'--question',`How should ${suffix} roll out?`,'--trigger','material_intent_change','--option','Slow rollout','--option','Fast rollout','--recommend','Slow rollout','--attr','recommendation_reason=Allows two days of observation','--attr','consequences=[{"choice":"Slow rollout","impact":"Takes two days"},{"choice":"Fast rollout","impact":"Finishes today"}]','--attr','unknown_form={"do_not_interpret":"<img onerror=evil()>"}');
    goals.push(goal);
    const idea=gdd('idea','capture','--title',`Investigate ${suffix}`,'--need',`Find the ${suffix} need`,'--question',`Who owns ${suffix}?`,'--assumption',`The ${suffix} need is actionable|uncertain`,'--signal',`Observed ${suffix}|fixture observation|indicative`).idea_id;
    gdd('idea','refine','--idea',idea,'--option',`Try ${suffix}|A small experiment`);
    gdd('idea','evaluate','--idea',idea,'--focus',`Check ${suffix} value`,'--dimension','value|uncertain|More evidence needed','--recommendation','refine','--summary',`The ${suffix} value remains uncertain`);
    ideas.push(idea);
  }
  const hostile=gdd('idea','capture','--title','<script>evil()</script> "\n[click](javascript:evil()) %%{init:{securityLevel:"loose"}}%%','--need','A literal hostile label fixture','--question','<img onerror="evil()">').idea_id;

  const decisions = decisionScenarios(gdd, root, goals);

  const acceptance = (includeAcceptance ? ['single','batch-alpha','batch-beta'] : []).map(slug=> {
    const title='Disposable acceptance '+slug;
    const fixture=satisfiedWithEntries({root,title,slug:'presentation-accept-'+slug});
    return {id:fixture.goalId,title,source:'shared satisfiedWithEntries: real work, evidence, fixture certification and goal close',allowedMutations:'Tester-entered named acceptance only; fixture certification is simulated, never production evidence.',reviewSource:'.gdd/goals/'+fixture.goalId+'/graph.json'};
  });

  // Expectations are authored separately from renderer output and canonical
  // label resolution. Do not regenerate this list from the app's helper.
  const expected={decisions,acceptance,goals:[{id:goals[0],title:'Release alpha',work:'Build alpha widget',question:'How should alpha roll out?'},{id:goals[1],title:'Release beta',work:'Build beta widget',question:'How should beta roll out?'}],ideas:[{id:ideas[0],title:'Investigate alpha',question:'Who owns alpha?'},{id:ideas[1],title:'Investigate beta',question:'Who owns beta?'}],hostile,localIds:{work:'WORK-0001',decision:'DEC-0001',question:'Q-0001'},consequences:['Takes two days','Finishes today'],recommendationReason:'Allows two days of observation'};
  writeFileSync(join(root,'presentation-expected.json'),JSON.stringify(expected,null,2));
  const launch=[process.execPath,join(source,'.gdd-app/bin/gdd-app.mjs'),'--workspace',root,'--port','0','--no-open'];
  const manifest={schema:1,root,launch,expectedFile:'presentation-expected.json',controller:'.gdd-controller/gdd.mjs',synthetic:[{owner:goals[0],path:'.gdd/goals/'+goals[0]+'/graph.json',fields:['DEC-0008 attributes.rationale','WORK-0002 title'],reason:'Legacy unavailable descriptions and conflicting advice cannot be produced by current validated writes.'}],responses:acceptance.map(row=>({id:row.id,status:gdd('status','--goal',row.id)})),decisions:decisions.map(row=>({...row,route:'#/goal/'+row.owner,sourcePath:'.gdd/goals/'+row.owner+'/graph.json',responseCommand:['status','--goal',row.owner]})),acceptance,limits:['No live release mutations','No browser or human comprehension observation claimed','Unknown transport results require a read, never a retry'],challenge:'Approval/outcome sibling targets must match their own source record; inspect actual controller responses rather than assuming one target title describes all.'};
  writeFileSync(join(root,'presentation-scenarios.json'),JSON.stringify(manifest,null,2));
  return {root,expected,launch,manifest};
}

// governs: none
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const options=process.argv.slice(2);
  if (options.length && (options.length !== 1 || options[0] !== "--serve")) throw new Error("Expected no arguments or exactly --serve");
  const fixture=buildPresentationFixture();
  process.stdout.write(JSON.stringify(fixture,null,2)+'\n');
  if(process.argv.includes('--serve')) {
    const app=spawn(fixture.launch[0],fixture.launch.slice(1),{stdio:'inherit'});
    app.on('exit',code=>{process.exitCode=code??1;});
  }
}
