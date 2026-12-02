// Process designer: Rodney Willis
import { originValue, primitive, scalar, choices, joinValues, valueSignature, normalValue, hasAbrupt, functionResult, escapeStorage } from './registration-origins.mjs';
import { IdentityParser, parsedBody } from './registration-parser.mjs';
// Active recursion approximations only; completed calls are always executed again.
// Source parsing is a syntax cache, never permission to omit repeated effects.
// governs: B-08bf4e79
export class RegistrationCalls {
  // governs: B-08bf4e79
  constructor(evaluate, execute, bindPattern, transfer, failed) {
    this.evaluate=evaluate; this.execute=execute; this.bindPattern=bindPattern; this.transfer=transfer; this.failed=failed;
    this.invocations=[]; this.active=new Map(); this.summaries=new Map();
  }
  // governs: B-08bf4e79
  obligation(missing) { for (const entry of this.active.values()) entry.obligations.add(missing); }
  // governs: B-08bf4e79
  invalidate(cells = []) {
    this.summaries.clear();
    for (const entry of this.active.values()) if (cells.some(cell => entry.capturedCells.has(cell))) entry.capturedMutation=true;
  }
  // governs: B-08bf4e79
  invoke(callee, args, record, scope, chain, span) {
    const { evaluate, execute, bindPattern, transfer, failed, active, summaries, invocations } = this;
    const invoke = (...args) => this.invoke(...args);
    if (!callee) return failed(record, chain, span, 'missing callable summary');
    args.forEach(value => escapeStorage(value));
    if (args.some(hasAbrupt)) {
      const live = args.map(normalValue);
      return joinValues([originValue('abrupt'), ...(live.some(v => v.kind === 'bottom') ? [] : [invoke(callee, live, record, scope, chain, span)])]);
    }
    if (callee.kind==='abrupt'||callee.kind==='json')return originValue('abrupt');
    if (callee.kind === 'bottom') { for(const context of active.values())context.obligations.add('invoked bottom origin'); return callee; }
    if (callee.kind === 'union') return joinValues(callee.values.map(v => invoke(v, args, record, scope, chain, span)));
    if (callee.kind === 'bound') return invoke(callee.target, [...callee.args, ...args], record, scope, chain, span);
    if (callee.kind === 'builtin') return transfer(callee, args, record, scope, chain, span);
    if (callee.kind !== 'callable' || !callee.node) return failed(record, chain, span, `${callee.kind} invocation/callback transfer`);
    const identity = callee.identity;
    for (const cell of callee.scope.values()) if (cell?.type === 'cell') escapeStorage(cell.value);
    const recursive = [...active.values()].some(entry=>entry.identity===identity);
    if (recursive) args=args.map(value=>value.kind==='primitive' && typeof value.value==='number' ? scalar('number') : value);
    const referenced=new Set((callee.node.body??[]).filter(t=>t.type==='id').map(t=>t.value));
    const captured=[...callee.scope].filter(([name,binding])=>referenced.has(name)&&binding?.type==='cell');
    const key=identity+'|'+args.map(value=>valueSignature(value)).join('|')+'|'+captured.map(([name,cell])=>name+'='+valueSignature(cell.value)).join('|');
    if (active.has(key)) { active.get(key).recursive=true; return summaries.get(key) ?? originValue('bottom'); }
    invocations.push({ module: callee.record.module, identity, chain: [...chain, identity], span: callee.node.span, call_site: { module: record.module, span } });
    const entry={identity,recursive:false, capturedMutation:false,capturedCells:new Set(captured.map(([,cell])=>cell)),obligations:new Set()};
    active.set(key,entry);
    let result=originValue('bottom'), previous='bottom';
    for (let iteration=0;iteration<32;iteration++) {
      entry.obligations.clear();
      const local = new Map(callee.scope);
      if(callee.methods){local.set('this',originValue('record',{properties:new Map()}));if(callee.classBase)local.set('super',callee.classBase);}
      if (callee.node.name) local.set(callee.node.name, callee);
      const parser = new IdentityParser(callee.node.params); let index=0;
      try {
        while (parser.at < parser.tokens.length) {
          const pattern=parser.pattern();
          if (pattern.type==='rest') {
            bindPattern(pattern.target,originValue('sequence',{elements:args.slice(index)}),callee.record,local,[...chain,identity]);
            if (parser.at!==parser.tokens.length) throw new Error('rest formal boundary'); break;
          }
          bindPattern(pattern,args[index++]??primitive(undefined),callee.record,local,[...chain,identity]);
          if (!parser.take(',')) break;
        }
        if (parser.at!==parser.tokens.length) throw new Error('formal argument/default binding transfer');
      } catch(error) { failed(callee.record,[...chain,identity],callee.node.span,error.message); }
      const current=callee.node.generator ? failed(callee.record,[...chain,identity],span,'generator invocation effects')
        : callee.node.result ? evaluate(callee.node.result,callee.record,local,[...chain,identity])
        : functionResult(execute(parsedBody(callee.node),callee.record,local,[...chain,identity]));
      result=joinValues([result,current]);
      summaries.set(key,result);
      const signature=valueSignature(result);
      if (!entry.recursive || signature===previous) { if(entry.obligations.size) failed(callee.record,[...chain,identity],span,'unresolved recursive origin/effect obligations: '+[...entry.obligations].join(', ')); break; }
      if (entry.capturedMutation) { failed(callee.record,[...chain,identity],span,'recursive captured mutation summary'); break; }
      previous=signature;
      if (iteration===31) failed(callee.record,[...chain,identity],span,'recursive summary convergence limit');
    }
    active.delete(key);
    summaries.delete(key);
    if (result.kind==='bottom') return failed(callee.record,[...chain,identity],span,'recursive invocation summary has no proved return/effects');
    return result;
  }
}
