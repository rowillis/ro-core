// Process designer: Rodney Willis
import { sequenceValues, originValue, primitive, scalar, choices, joinValues, valueSignature } from './registration-origins.mjs';
import { iterationScope } from './registration-cells.mjs';
import { summarizeScalarLoop } from './registration-scalar-loop.mjs';
import { bindingIdentity } from './registration-modules.mjs';
import { completion } from './registration-completion.mjs';
// Statement execution owns scopes, iteration cells, completions and uncertainty.
// All expression/call effects return through bounded callbacks, not shared closures.
// governs: B-08bf4e79, B-a3669d30
export class RegistrationExecution {
  // governs: B-08bf4e79, B-a3669d30
  constructor(evaluate, bindPattern, branchScope, failed, calls, limit) {
    this.evaluate=evaluate; this.bindPattern=bindPattern; this.branchScope=branchScope; this.failed=failed; this.calls=calls;
    this.limit=limit; this.steps=0; this.uncertain=0; this.scalarSummaries=0; this.scalarOperations=0;
  }
  // governs: B-08bf4e79
  tick() { return ++this.steps <= this.limit; }
  // governs: B-08bf4e79
  withinUncertainty(action) { this.uncertain++; try { return action(); } finally { this.uncertain--; } }
  // governs: B-08bf4e79
  resources() { return { steps:this.steps, scalarSummaries:this.scalarSummaries, scalarOperations:this.scalarOperations }; }
  // governs: B-08bf4e79
  iterate(node, iterable, record, scope, chain) {
    if (iterable.kind === 'collection' && iterable.identity === 'Set') iterable = originValue('sequence', { elements: iterable.values, collectionSource: iterable });
    if (iterable.kind !== 'sequence') { this.failed(record, chain, node.span, 'unproved iterator/callback effects'); return completion(); }
    if (iterable.iterator && (this.uncertain && !iterable.freshIterator || iterable.iteratorSource?.element)) { this.failed(record, chain, node.span, 'unproved iterator consumption lifetime'); return completion(); }
    for (const element of sequenceValues(iterable)) {
      if (!this.tick()) { this.failed(record, chain, node.span, 'iterator resource limit'); break; }
      const local = new Map(scope);
      this.bindPattern(node.pattern, element, record, local, chain);
      const result = this.execute([node.body], record, local, chain);
      if (result.control === 'return' || result.control === 'throw') return result;
      if (result.control === 'break') break;
    }
    return completion();
  }
  // governs: B-08bf4e79, B-a3669d30
  execute(nodes, record, scope, chain) {
    const { evaluate, bindPattern, branchScope, failed, calls } = this;
    const execute = (...args) => this.execute(...args);
    const returns = [];
    for (const node of nodes.filter(n => n.type === 'binding' && !n.hoisted && !n.pattern)) {
      scope.set(node.name, { type: 'uninitialized' });
    }
    for (const node of nodes.filter(n => n.type === 'binding' && n.hoisted)) {
      const value = evaluate(node.init, record, scope, chain);
      value.identity = bindingIdentity(record.module, chain.at(-1) ?? 'module', node.name, node.span);
      scope.set(node.name, { type: 'cell', value, uncertain:this.uncertain });
    }
    for (const node of nodes) {
      if (node.type === 'binding') {
        if (!node.hoisted) {
          const value = evaluate(node.init, record, scope, chain);
          for (const alternative of choices(value)) if (alternative.iterator) alternative.freshIterator = false;
          if (value.typed && !(node.init.type === 'unary' && node.init.operator === 'new')) value.pureStorage = false;
          if (node.init.type === 'function') value.identity = bindingIdentity(record.module, chain.at(-1) ?? 'module', node.name, node.span);
          if (node.pattern) bindPattern(node.pattern, value, record, scope, chain);
          else scope.set(node.name, { type: 'cell', value });
          if (node.declaration === 'const' && scope.get(node.name)?.type === 'cell') scope.get(node.name).constant = true;
        }
      } else if (node.type === 'return' || node.type === 'throw') return completion(node.type, joinValues([...returns,evaluate(node.value, record, scope, chain)]));
      else if (node.type === 'block') {
        const result = execute(node.nodes, record, new Map(scope), chain);
        returns.push(...choices(result.value).filter(v => v.kind === 'abrupt'));
        if (result.control !== 'normal') return result;
      } else if (node.type === 'try') {
        const body = execute([node.body], record, scope, chain);
        let result = body;
        if (node.handler) {
          const local = new Map(scope);
          if (node.pattern) bindPattern(node.pattern, originValue('record', { properties: new Map([['code', scalar('text')], ['message', scalar('text')]]) }), record, local, chain);
          this.uncertain++; const caught = execute([node.handler], record, local, chain); this.uncertain--;
          if (body.control === 'throw') result = caught;
          else if (body.control === 'normal' && caught.control === 'return') result = completion('normal', caught.value);
        }
        if (node.finalizer) { const final = execute([node.finalizer], record, scope, chain); if (final.control !== 'normal') return final; }
        if (result.control !== 'normal') return result;
      } else if (node.type === 'if') {
        const condition = evaluate(node.test, record, scope, chain);
        if (condition.kind === 'primitive' && !condition.abstract) {
          const branch = condition.value ? node.yes : node.no;
          const result = branch ? execute([branch], record, scope, chain) : completion();
          if (result.control !== 'normal') return result;
        } else {
          this.uncertain++;
          const results = [node.yes, node.no].map((branch, index) => branch ? execute([branch], record, branchScope(node.test, condition, index === 0, scope), chain) : completion());
          this.uncertain--;
          returns.push(...results.filter(r=>r.control==='return').map(r=>r.value));
          returns.push(...results.filter(r=>r.control==='throw').map(() => originValue('abrupt')));
          if (results.every(r => r.control === 'return')) return completion('return', joinValues(results.map(r => r.value)));
          if (results.every(r => r.control === 'throw')) return completion('throw', joinValues(results.map(r => r.value)));
          const normal = results.map((r, index) => r.control === 'normal' ? index : -1).filter(index => index >= 0);
          if (normal.length === 1) {
            const narrowed = branchScope(node.test, condition, normal[0] === 0, scope);
            for (const [name, cell] of narrowed) if (cell !== scope.get(name)) scope.set(name, cell);
          }
        }
      } else if (node.type === 'for-of') {
        const iterable = evaluate(node.iterable, record, scope, chain);
        if (iterable.kind === 'union') {
          if (iterable.values.some(value => value.iterator) && (iterable.values.filter(value => value.kind !== 'abrupt').length > 1 || iterable.values.some(value => value.iterator && !value.freshIterator))) { failed(record, chain, node.span, 'unproved alternative iterator lifetime'); continue; }
          const results = iterable.values.map(value => value.kind === 'abrupt' || value.kind === 'primitive' && !value.abstract && value.value == null
            ? completion('throw', originValue('abrupt')) : this.withinUncertainty(() => this.iterate(node, value, record, scope, chain)));
          returns.push(...results.filter(result => result.control === 'return').map(result => result.value));
          if (results.every(result => result.control === 'return')) return completion('return', joinValues(results.map(result => result.value)));
          if (results.every(result => result.control === 'throw')) return completion('throw', joinValues(results.map(result => result.value)));
        } else {
          const result = this.iterate(node, iterable, record, scope, chain);
          if (result.control === 'return' || result.control === 'throw') return result;
        }
      } else if (node.type === 'loop') {
        const summary = !this.uncertain ? summarizeScalarLoop(node, scope) : null;
        if (summary) {
          this.scalarSummaries++; this.scalarOperations += summary.operations;
          calls.invalidate(summary.cells);
          continue;
        }
        let local = new Map(scope);
        if (node.init) {
          if (node.declaration !== 'var' && node.init.target?.type === 'name') local.set(node.init.target.name, {type:'uninitialized'});
          bindPattern(node.init, primitive(undefined), record, local, chain);
          if (node.declaration === 'const' && node.init.target?.type === 'name') local.get(node.init.target.name).constant = true;
        }
        const perIteration = node.declaration === 'let' || node.declaration === 'const' ? node.init?.target?.type === 'name' ? [node.init.target.name] : null : [];
        if (perIteration === null) { failed(record,chain,node.span,'unproved per-iteration pattern'); continue; }
        local = iterationScope(local, perIteration);
        let iterations = 0;
        for (;;) {
          const condition = evaluate(node.test, record, local, chain);
          if (condition.kind !== 'primitive' || condition.abstract) {
            if (condition.kind!=='primitive' && condition.kind!=='bottom') { failed(record,chain,node.span,'unproved loop condition origin'); break; }
            let previous='';
            for(let round=0;round<16;round++){
              const before=[...local].filter(([,v])=>v.type==='cell').map(([k,v])=>k+'='+valueSignature(v.value)).join('|');
              if(before===previous)break; previous=before;
              this.uncertain++; const result=execute([node.body],record,local,chain); if(node.update)evaluate(node.update,record,local,chain); this.uncertain--;
              if(result.control==='return')returns.push(result.value);
              if(round===15)failed(record,chain,node.span,'loop summary convergence limit');
            }
            break;
          }
          if (!condition.value) break;
          if (++iterations > 1000) { failed(record, chain, node.span, 'loop resource limit'); break; }
          const result = execute([node.body], record, local, chain);
          if (result.control === 'return' || result.control === 'throw') return result;
          if (result.control === 'break') break;
          local = iterationScope(local, perIteration);
          if (node.update) {
            const update = evaluate(node.update, record, local, chain);
            if (update.kind === 'abrupt') return completion('throw', update);
          }
        }
      } else if (['break', 'continue'].includes(node.type)) return completion(node.type);
      else { const value=evaluate(node, record, scope, chain); if(value.kind==='abrupt')return completion('throw',value); if(value.kind==='bottom')return completion('pending',joinValues([...returns,value])); }
    }
    return completion('normal',joinValues([...returns,primitive(undefined)]));
  }
}
