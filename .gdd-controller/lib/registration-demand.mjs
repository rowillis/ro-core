// Process designer: Rodney Willis
import { RegistrationCalls } from './registration-calls.mjs';
import { RegistrationExecution } from './registration-statements.mjs';
import { binaryValue, unaryValue, templateValue } from './registration-conversions.mjs';
// Closed registration-origin analysis. Dependency loader/VM/ambient guards remain separate.
import { lexicalCell, evaluateMutation } from './registration-cells.mjs';
import { writeProperty, PropertyOrigins } from './registration-properties.mjs';
import { invokeModule, invokeScheduling, invokeCollections, invokeText, invokeFiles, invokeReflection, invokePrimitives, invokeAmbient } from './registration-invocations.mjs';
import { RegistrationModules, bindingIdentity } from './registration-modules.mjs';
export { registrationNames } from './registration-modules.mjs';
import { NativeOrigins } from './registration-native.mjs';
import { invocationFacts, registrationContextState, uncertainStructuralMutation } from './registration-context.mjs';
import { splitDeclarations } from './declarations.mjs';
import { IdentityParser } from './registration-parser.mjs';
import { sequenceValues, originValue, literalKey, primitive, scalar, unknown, choices, joinValues, data, truth, normalValue, hasAbrupt, escapeStorage } from './registration-origins.mjs';
export { originValue, literalKey } from './registration-origins.mjs';

// Caller supplies canonical source identities. This analysis cannot authorize a
// filesystem load: production realpath/workspace and loader guards remain owners.
// governs: B-08bf4e79, B-a3669d30
export function analyzeRegistrationDemands(sources, root, { demanded = [], externals = new Map(), limit = 50000, moduleURL = () => null, invocationContext = null } = {}) {
  const context = registrationContextState(invocationFacts(invocationContext, sources, root), originValue);
  const diagnostics = [], evaluations = [], deferred = [], members = [];
  // governs: B-08bf4e79, B-a3669d30
  const diagnose = (module, chain, span, missing) => {
    context.invalidate();
    diagnostics.push({ module, phase: chain.length ? 'invocation' : 'evaluation', chain, span, missing });
  };
  // governs: B-08bf4e79, B-a3669d30
  const nativeOrigins = new NativeOrigins(context);
  // governs: B-08bf4e79, B-a3669d30
  const nativeNamespace = identity => nativeOrigins.namespace(identity);
  // governs: B-08bf4e79, B-a3669d30
  const externalMember = (identity, member) => nativeOrigins.member(identity, member);
  // governs: B-08bf4e79
  const standardMember = (identity, member) => nativeOrigins.standardMember(identity, member);
  // governs: B-08bf4e79, B-a3669d30
  const linking = new RegistrationModules(sources, externals, moduleURL, context, nativeNamespace, externalMember, diagnose);
  // governs: B-08bf4e79, B-a3669d30
  const build = module => linking.build(module);
  // governs: B-08bf4e79, B-a3669d30
  const resolve = (record, scope, name, chain, span, seen) => linking.resolve(record, scope, name, chain, span, seen);
  // governs: B-08bf4e79
  const branchScope = (node, condition, expected, scope) => {
    if (node.type === 'unary' && node.operator === '!' && node.value.type === 'reference') {
      const cell = scope.get(node.value.name);
      return cell?.type === 'cell' ? branchScope(node.value, cell.value, !expected, scope) : scope;
    }
    if (node.type !== 'reference') return scope;
    const values = choices(condition).filter(v=>truth(v)===null || truth(v)===expected);
    const local = new Map(scope); local.set(node.name,{type:'cell',value:joinValues(values)}); return local;
  };
  // governs: B-08bf4e79
  const failed = (record, chain, span, missing) => { diagnose(record.module, chain, span, missing); return unknown(missing); };
  // governs: B-08bf4e79, B-a3669d30
  // governs: B-08bf4e79
  const bindPattern = (pattern, value, record, scope, chain) => {
    if (pattern.type === 'default') {
      const alternatives = choices(value);
      const initialized = alternatives.flatMap(v => v.kind === 'Unknown' ? [v,evaluate(pattern.value,record,scope,chain)] : [v]).map(v => v.kind === 'primitive' && !v.abstract && v.value === undefined ? evaluate(pattern.value, record, scope, chain) : v);
      return bindPattern(pattern.target, joinValues(initialized), record, scope, chain);
    }
    if (pattern.type === 'name') { scope.set(pattern.name, {type:'cell', value,uncertain:execution.uncertain}); return; }
    if (pattern.type === 'object-pattern') {
      if (pattern.entries.some(entry => entry.rest)) { failed(record, chain, pattern.span, 'unproved object destructuring rest'); return; }
      for (const entry of pattern.entries) bindPattern(entry.target, retrieve(value, primitive(entry.key), record, scope, chain, pattern.span), record, scope, chain);
      return;
    }
    if (pattern.type === 'array-pattern') {
      pattern.entries.forEach((entry, index) => { if (entry?.type === 'rest') { if(value.kind !== 'sequence') failed(record,chain,pattern.span,'unproved destructuring rest'); else bindPattern(entry.target,originValue('sequence',{elements:value.elements.slice(index),element:value.element}),record,scope,chain); } else if (entry) bindPattern(entry, retrieve(value, primitive(index), record, scope, chain, pattern.span), record, scope, chain); });
      return;
    }
    failed(record, chain, pattern.span, 'destructuring/rest transfer');
  };
  // Context summaries form a finite origin lattice. A recursive edge uses the
  // current approximation; Unknown effects remain diagnostics on every pass.
  // governs: B-08bf4e79
  const calls = new RegistrationCalls(
    (...args) => evaluate(...args), (...args) => execution.execute(...args),
    (...args) => bindPattern(...args), (...args) => transfer(...args), failed);
  // governs: B-08bf4e79
  const invoke = (...args) => calls.invoke(...args);
  // governs: B-08bf4e79
  const invocations = calls.invocations;
  // governs: B-08bf4e79, B-a3669d30
  const propertyOrigins = new PropertyOrigins(resolve, externalMember, standardMember, nativeNamespace, invoke, failed, missing => {
    calls.obligation(missing);
  });
  // governs: B-08bf4e79, B-a3669d30
  const retrieve = (...args) => propertyOrigins.retrieve(...args);
  // governs: B-08bf4e79, B-a3669d30
  const transfer = (callee, args, record, scope, chain, span) => {
    const name = callee.identity, receiver = callee.receiver;
    if(args.some(v=>choices(v).some(w=>w.kind==='abrupt'))){ const live=args.map(v=>joinValues(choices(v).filter(w=>w.kind!=='abrupt'))); if(live.some(v=>v.kind==='bottom'))return originValue('abrupt'); return joinValues([originValue('abrupt'),transfer(callee,live,record,scope,chain,span)]); }
    if (args.some(v=>v.kind==='bottom')) { calls.obligation('builtin bottom arguments'); return originValue('bottom'); }
    // governs: B-08bf4e79
    const reject = why => failed(record, chain, span, `${name}: ${why}`);
    // governs: B-08bf4e79
    const callback = (value, values) => invoke(value, values, record, scope, chain, span);
    const boundedCallback = (value, values, scheduled = false) => scheduled
      ? execution.withinUncertainty(() => callback(value, values)) : callback(value, values);
    const property = (receiver, key, descriptor = false) => retrieve(receiver, key, record, scope, chain, span, descriptor);
    const family = invokeModule(callee, args, reject, nativeNamespace)
      ?? invokeScheduling(callee, args, reject, boundedCallback)
      ?? invokeCollections(callee, args, reject, callback, property, execution.uncertain)
      ?? invokeText(callee, args, reject, callback, fromData, matchData, () => execution.tick(), execution.uncertain)
      ?? invokeFiles(callee, args, reject)
      ?? invokeReflection(callee, args, reject, callback, property, nativeOrigins, execution.uncertain)
      ?? invokePrimitives(callee, args, reject, fromData)
      ?? invokeAmbient(callee, args, reject, boundedCallback);
    if (family) return family;
    return reject('unsupported builtin effect/return signature');
  };
  // governs: B-08bf4e79
  const fromData = value => {
    if (value === null || typeof value !== 'object') return primitive(value);
    if (Array.isArray(value)) return originValue('sequence', { elements: value.map(fromData) });
    return originValue('record', { properties: new Map(Object.entries(value).map(([k, v]) => [k, fromData(v)])) });
  };
  // governs: B-08bf4e79
  const matchData = value => originValue('sequence', {
    elements: value.map(fromData), match: true,
    matchProperties: new Map(['index', 'input', 'groups', 'indices'].filter(key => Object.hasOwn(value, key)).map(key => [key, fromData(value[key])])),
  });
  // governs: B-08bf4e79, B-a3669d30
  const evaluate = (node, record, scope, chain) => {
    if (!execution.tick()) return failed(record, chain, node.span, 'demand resource limit');
    if(node.type==='origin')return node.valueOrigin;
    if (node.type === 'literal') {
      if (node.literalType === 'template') {
        let result = '', abstract = false, abrupt = false;
        for (const part of node.parts) {
          if (part.text !== undefined) { result += part.text; continue; }
          const parser = new IdentityParser(part.tokens); const expression = parser.expression();
          if (parser.at !== part.tokens.length) return failed(record, chain, node.span, 'template expression boundary');
          const evaluated = evaluate(expression, record, scope, chain);
          abrupt ||= hasAbrupt(evaluated);
          const value = normalValue(evaluated);
          if (value.kind === 'bottom') return originValue('abrupt');
          const converted = templateValue(value, why => failed(record, chain, node.span, why));
          if (converted.kind === 'Unknown') return converted;
          if (converted.abstract) abstract = true;
          else result += converted.value;
        }
        const value = abstract ? scalar('text') : primitive(result);
        return abrupt ? joinValues([originValue('abrupt'), value]) : value;
      }

      if (node.literalType === 'number') return primitive(Number(node.value.replaceAll('_', '')));
      if (node.literalType === 'regex') {
        const end = node.value.lastIndexOf('/');
        return originValue('regex', { source: node.value.slice(1, end), flags: node.value.slice(end + 1) });
      }
      return primitive(node.value);
    }
    if (node.type === 'reference') return resolve(record, scope, node.name, chain, node.span);
    if (node.type === 'class') {
      const base = node.base ? evaluate(node.base, record, scope, chain) : null;
      // A closed analyzed class is a base like Error: super() runs its proved
      // constructor, while inherited static and instance members stay unproved.
      if (base && !(base.kind === 'builtin' && ['Error', 'TypeError'].includes(base.identity)) && !(base.kind === 'callable' && base.methods)) return failed(record, chain, node.span, 'unproved class inheritance effects');
      const constructor = node.methods.find(entry => entry.key === 'constructor' && !entry.accessor);
      if (base?.kind === 'callable' && !constructor) return failed(record, chain, node.span, 'unproved implicit derived constructor effects');
      return originValue('callable', { identity: bindingIdentity(record.module, 'module', '<class>', node.span), node: constructor?.value ?? {type:'function',params:[],body:[],span:node.span}, record, scope, methods: node.methods, classBase:base });
    }
    if (node.type === 'function') return originValue('callable', { identity: bindingIdentity(record.module, chain.at(-1) ?? 'module', node.name ?? '<callback>', node.span), node, record, scope });
    if (node.type === 'array') {
      let sequences = [originValue('sequence', { elements: [] })], abrupt = false;
      for (const element of node.elements) {
        if (element.type === 'spread') {
          const value = evaluate(element.value, record, scope, chain);
          if (choices(value).some(alternative => alternative.iterator) && (choices(value).filter(alternative => alternative.kind !== 'abrupt').length > 1 || sequences.length > 1)) return failed(record, chain, element.span, 'unproved alternative iterator lifetime');
          abrupt ||= hasAbrupt(value);
          const suffixes = [];
          for (const alternative of choices(value)) {
            if (alternative.kind === 'abrupt') continue;
            if (alternative.kind === 'collection' && alternative.identity === 'Set') suffixes.push(originValue('sequence', { elements: alternative.values }));
            else if (alternative.kind === 'sequence') { if (alternative.iterator && (execution.uncertain && !alternative.freshIterator || alternative.iteratorSource?.element)) return failed(record, chain, element.span, 'unproved iterator consumption lifetime'); const tail = alternative.iterator && alternative.cursor === Infinity ? null : alternative.element; suffixes.push(originValue('sequence', { elements: [...sequenceValues(alternative)], element: tail })); }
            else return failed(record, chain, element.span, 'unproved spread iterable effects');
          }
          const expanded = [];
          for (const prefix of sequences) for (const suffix of suffixes) {
            if (!execution.tick()) return failed(record, chain, element.span, 'array alternative resource limit');
            expanded.push(originValue('sequence', { elements: [...prefix.elements, ...suffix.elements], element: prefix.element && suffix.element ? joinValues([prefix.element, suffix.element]) : prefix.element ?? suffix.element }));
          }
          sequences = expanded;
        } else { const value = evaluate(element, record, scope, chain); escapeStorage(value); for (const sequence of sequences) sequence.elements.push(value); }
      }
      return joinValues([...(abrupt ? [originValue('abrupt')] : []), ...sequences]);
    }
    if (node.type === 'object') {
      const properties = new Map(), accessors = new Map(); let abrupt = false;
      for (const entry of node.entries) {
        if (entry.spread) {
          const value = evaluate(entry.spread, record, scope, chain);
          if (value.kind !== 'record') return failed(record, chain, entry.spread.span, 'unproved record spread/getter effects');
          for (const key of [...value.properties.keys(), ...(value.accessors?.keys() ?? [])]) properties.set(key, retrieve(value, primitive(key), record, scope, chain, entry.spread.span));
          continue;
        }
        if(entry.computed){ const key=evaluate(entry.computed,record,scope,chain); if(!choices(key).every(v=>v.kind==='primitive'&&!v.abstract&&['string','number'].includes(typeof v.value)))return failed(record,chain,node.span,'unproved computed table key'); const value=evaluate(entry.value,record,scope,chain); for(const name of choices(key).map(v=>String(v.value))){if(['__proto__','constructor','prototype'].includes(name))return failed(record,chain,node.span,'computed prototype/key effects');properties.set(name,value);} continue; }
        if (entry.key === '__proto__' && !entry.accessor) return failed(record, chain, entry.value.span, 'record prototype initializer effects');
        const evaluated = evaluate(entry.value, record, scope, chain);
        abrupt ||= !entry.accessor && hasAbrupt(evaluated);
        const value = entry.accessor ? evaluated : normalValue(evaluated);
        escapeStorage(value);
        if (value.kind === 'bottom') return originValue('abrupt');
        if (entry.accessor) { const slot = accessors.get(entry.key) ?? {}; slot[entry.accessor] = value; accessors.set(entry.key, slot); }
        else properties.set(entry.key, value);
      }
      const value = originValue('record', { properties, accessors });
      return abrupt ? joinValues([originValue('abrupt'), value]) : value;
    }
    if (node.type === 'member') {
      const receiver = evaluate(node.receiver, record, scope, chain);
      const receivers = choices(receiver);
      // governs: B-08bf4e79
      const shorted = value => node.optional && value.kind === 'primitive' && !value.abstract && value.value == null;
      if (receivers.every(shorted)) return primitive(undefined);
      // governs: B-08bf4e79
      const read = () => {
        const key = node.key.expression ? evaluate(node.key.expression, record, scope, chain)
          : node.key.value === undefined ? literalKey(record.source, ...node.key.span) : primitive(node.key.value);
        members.push({ module: record.module, chain, span: node.span, key: { ...key, value: key.kind === 'primitive' && !key.abstract ? String(key.value) : key.value, span: node.key.span } });
        return joinValues(receivers.map(value => shorted(value) ? primitive(undefined) : retrieve(value, key, record, scope, chain, node.span)));
      };
      return receivers.some(shorted) ? execution.withinUncertainty(read) : read();
    }
    if (node.type === 'call') {
      if (node.callee.type === 'reference' && node.callee.name === 'import' && node.args.length === 1 && node.args[0].type === 'literal') {
        const specifier = node.args[0].value;
        if (specifier === 'node:test') return nativeNamespace(specifier);
        if (node.awaited && typeof specifier === 'string' && /^\.\.?\//.test(specifier)) {
          const module = linking.moduleTarget(record.module, specifier);
          visit(module);
          const dependency = build(module);
          if (!dependency) return failed(record, chain, node.span, 'unproved dynamic module identity');
          const then = retrieve(dependency.namespace, primitive('then'), record, scope, chain, node.span);
          if (!choices(then).every(value => ['primitive', 'record', 'sequence', 'namespace', 'regex', 'collection', 'descriptor', 'prototype', 'json'].includes(value.kind))) {
            return failed(record, chain, node.span, 'unproved dynamic module then assimilation');
          }
          return dependency.namespace;
        }
      }
      const optional=node.callee.type==='optional-callee';
      const callee = evaluate(optional?node.callee.value:node.callee, record, scope, chain);
      if(optional && callee.kind==='primitive'&&!callee.abstract&&callee.value==null)return primitive(undefined);
      const args = [];
      for (const arg of node.args) {
        if (arg.type === 'spread') {
          const value = evaluate(arg.value, record, scope, chain);
          if (value.kind !== 'sequence' || value.element) return failed(record, chain, arg.span, 'unproved argument spread');
          if (value.iterator && (execution.uncertain && !value.freshIterator || value.iteratorSource?.element)) return failed(record, chain, arg.span, 'unproved iterator consumption lifetime');
          args.push(...sequenceValues(value));
        } else args.push(evaluate(arg, record, scope, chain));
      }
      const callbackAt=node.args.length-1;
      const runnerRoot=node.callee.type==='reference'?node.callee.name:node.callee.type==='member'&&node.callee.receiver.type==='reference'?node.callee.receiver.name:null;
      const options=node.args.length===3?args[1]:null;
      const optionsProof=!options || node.args[1].type==='object' && options.kind==='record' && !options.accessors?.size
        && [...options.properties].every(([key,value])=>['skip','todo','timeout','concurrency','only'].includes(key)&&data(value));
      if(callee.kind==='registration' && [2,3].includes(node.args.length) && choices(args[0]).every(v=>v.kind==='primitive'&&(v.abstract?v.category==='text':typeof v.value==='string'))
        && node.args[callbackAt].type==='function' && args[callbackAt].kind==='callable' && optionsProof
        && record.registrationNames.has(runnerRoot) && !/describe|suite/.test(callee.identity)){
        deferred.push({module:record.module,identity:args[callbackAt].identity,span:args[callbackAt].node.span});return unknown('registration return value');
      }
      if(callee.kind==='registration' && /describe|suite/.test(callee.identity) && choices(args[0]).every(v=>v.kind==='primitive'&&(v.abstract?v.category==='text':typeof v.value==='string')) && args.length===2){
        invoke(args[1],[],record,scope,chain,node.span);return unknown('suite return value');
      }
      return invoke(callee, args, record, scope, chain, node.span);
    }
    if (node.type === 'conditional') {
      const condition = evaluate(node.test, record, scope, chain);
      if (condition.kind === 'primitive' && !condition.abstract) return evaluate(condition.value ? node.yes : node.no, record, scope, chain);
      return joinValues([...(choices(condition).some(v=>truth(v)!==false) ? [evaluate(node.yes, record, branchScope(node.test,condition,true,scope), chain)] : []), ...(choices(condition).some(v=>truth(v)!==true) ? [evaluate(node.no, record, branchScope(node.test,condition,false,scope), chain)] : [])]);
    }
    if (node.type === 'binary') {
      const left = evaluate(node.left, record, scope, chain);
      if (['&&', '||', '??'].includes(node.operator)) {
        if (left.kind === 'primitive' && !left.abstract) {
          const useRight = node.operator === '&&' ? !!left.value : node.operator === '||' ? !left.value : left.value == null;
          return useRight ? evaluate(node.right, record, scope, chain) : left;
        }
        return joinValues([left, evaluate(node.right, record, scope, chain)]);
      }
      const right = evaluate(node.right, record, scope, chain);
      if (node.operator === ',') return right;
      if([left,right].some(v=>v.kind==='union'))return joinValues(choices(left).flatMap(a=>choices(right).map(b=>evaluate({type:'binary',operator:node.operator,left:{type:'origin',valueOrigin:a,span:node.span},right:{type:'origin',valueOrigin:b,span:node.span},span:node.span},record,scope,chain))));
      if(left.kind==='abrupt'||right.kind==='abrupt')return originValue('abrupt');
      if (left.kind==='bottom' || right.kind==='bottom') return originValue('bottom');
      return binaryValue(node.operator, left, right, why => failed(record, chain, node.span, why));
    }
    if (node.type === 'unary') {
      if(node.operator==='delete' && node.value.type==='member'){const receiver=evaluate(node.value.receiver,record,scope,chain);const key=node.value.key.expression?evaluate(node.value.key.expression,record,scope,chain):primitive(node.value.key.value);if(receiver.kind!=='record'||key.kind!=='primitive'||key.abstract||['__proto__','constructor','prototype'].includes(key.value)||receiver.accessors?.has(key.value))return failed(record,chain,node.span,'unproved delete/prototype effects');const mutation=uncertainStructuralMutation(execution.uncertain,'deletion');if(mutation)return failed(record,chain,node.span,mutation);receiver.properties.delete(String(key.value));return primitive(true);}
      if(node.operator==='typeof' && node.value.type==='reference' && !scope.has(node.value.name) && ['global','globalThis','window','document'].includes(node.value.name)) {
        const value = context.lookup(node.value.name, true);
        if (value) return value;
        return scalar('text');
      }
      const value = evaluate(node.operator === 'await' ? { ...node.value, awaited: true } : node.value, record, scope, chain);
      return unaryValue(node.operator, value, why => failed(record, chain, node.span, why));
    }
    if (node.type === 'assignment' || node.type === 'update') {
      return evaluateMutation(node, scope,
        expression => evaluate(expression, record, scope, chain),
        name => resolve(record, scope, name, chain, node.span),
        (receiver, key) => retrieve(receiver, key, record, scope, chain, node.span),
        (name, value) => {
          const cell = lexicalCell(scope, name);
          if (!cell) {
            if (node.operator === '=' && context.write(name, value, execution.uncertain, joinValues)) return value;
            return failed(record, chain, node.span, 'unbound assignment effect');
          }
          if (cell.type === 'uninitialized' || cell.constant) return originValue('abrupt');
          if (cell.type !== 'cell') return failed(record, chain, node.span, 'assignment to unproved/imported binding');
          calls.invalidate([cell]);
          cell.value = execution.uncertain > (cell.uncertain ?? 0) ? joinValues([cell.value, value]) : value;
          return value;
        },
        (receiver, key, value) => writeProperty(receiver, key, value, execution.uncertain,
          externalMember, (callee, args) => invoke(callee, args, record, scope, chain, node.span),
          why => failed(record, chain, node.span, why)),
        why => failed(record, chain, node.span, why));
    }
    return failed(record, chain, node.span, node.missing ?? `${node.type} origin transfer`);
  };
  // Completion records prevent a return/throw/continue from being erased by blocks.
  // governs: B-08bf4e79
  // Completion records are owned by registration-completion.
  // governs: B-08bf4e79, B-a3669d30
  const execution = new RegistrationExecution(
    (...args) => evaluate(...args), bindPattern, branchScope, failed, calls, limit);
  // governs: B-08bf4e79, B-a3669d30
  const execute = (...args) => execution.execute(...args);
  const evaluated = new Set();
  // governs: B-08bf4e79, B-a3669d30
  const visit = module => {
    if (evaluated.has(module) || externals.has(module) || module.startsWith('node:')) return;
    evaluated.add(module);
    const record = build(module);
    if (!record) return;
    // Seed lexical identity before imports; a later binding still shadows globals.
    const split = splitDeclarations(record.source, record.module);
    if (!split.ok) { failed(record, [], [0, record.source.length], `unproved lexical bindings: ${split.reason}`); return; }
    for (const declaration of split.declarations) {
      for (const name of declaration.binds ?? []) if (!record.scope.has(name)) record.scope.set(name, { type: 'uninitialized' });
    }
    // Seed hoisted identities before walking cyclic static dependencies.
    for (const node of record.nodes.filter(n => n.type === 'binding' && n.hoisted)) record.scope.set(node.name, evaluate(node.init, record, record.scope, []));
    for (const dependency of record.edges) visit(dependency);
    evaluations.push(module);
    const result=execute(record.nodes, record, record.scope, []);
    if(result.control==='throw')failed(record,[],[0,record.source.length],'proved module-evaluation abrupt completion');
  };
  visit(root);
  const record = linking.modules.get(root);
  if (record) for (const slot of demanded) {
    const binding = record.exports.get(slot);
    if (!binding) { diagnose(root, [], [0, record.source.length], `export slot ${root}:${slot}`); continue; }
    record.scope.set('<demand>', binding);
    const callable = resolve(record, record.scope, '<demand>', [], binding.span);
    record.scope.set('<invoke>', callable);
    evaluate({ type: 'call', callee: { type: 'reference', name: '<invoke>', span: binding.span }, args: [], span: binding.span }, record, record.scope, []);
  }
  return { ok: diagnostics.length === 0, diagnostics, evaluations, invocations, deferred, members, resources: execution.resources(),
    exports: [...linking.modules].flatMap(([module, value]) => [...value.exports.keys()].map(slot => ({ module, slot }))) };
}

/** Balanced parameter/body tokens; lexer strings cannot alter nesting. */
// governs: B-08bf4e79
export function closingToken(tokens, open) {
  let depth = 0;
  for (let index = open; index < tokens.length; index++) {
    if (tokens[index].literal) continue;
    if (['(', '[', '{'].includes(tokens[index].value)) depth++;
    else if ([')', ']', '}'].includes(tokens[index].value)) depth--;
    if (depth === 0) return index;
  }
  return -1;
}

/** Match a direct second-argument callback, never an arrow inside options or defaults. */
// governs: B-08bf4e79
export function deferredFunctionIndex(tokens, helper) {
  if (helper) return tokens.findIndex(token => token.value === 'function');
  const open = tokens.findIndex(token => token.value === '(');
  if (!tokens[open + 1]?.literal || tokens[open + 2]?.value !== ',') return -1;
  let index = open + 3;
  if (tokens[index]?.value === 'async') index++;
  if (tokens[index]?.value === 'function') return index;
  if (tokens[index]?.value === '(') {
    index = closingToken(tokens, index) + 1;
  } else if (tokens[index]?.name) index++;
  else return -1;
  return tokens[index]?.value === '=>' || tokens[index]?.value === '=' && tokens[index + 1]?.value === '>' ? index : -1;
}
