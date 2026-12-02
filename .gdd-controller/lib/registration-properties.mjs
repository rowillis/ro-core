// Process designer: Rodney Willis
import { choices, joinValues, primitive, originValue, scalar, escapeStorage, text, builtin, unknown } from './registration-origins.mjs';
import { uint32Value } from './registration-cells.mjs';
import { uncertainStructuralMutation } from './registration-context.mjs';

// Property writes own receiver identity, conversion and uncertainty. Unsupported
// descriptors/prototypes refuse rather than approximating away setter effects.
// governs: B-08bf4e79, B-a3669d30
export function writeProperty(receiver, key, value, uncertain, externalMember, invoke, fail) {
  escapeStorage(value);
  if (receiver.kind === 'union' || key.kind === 'union') return fail('unproved alternative member mutation effects');
  if (receiver.contextEnvironment && !choices(value).every(v => v.kind === 'primitive')) return fail('unproved environment value coercion effects');
  if (receiver.contextGlobal && (key.kind !== 'primitive' || key.abstract || !['window','document'].includes(key.value))) return fail('unproved ambient property mutation');
  if (receiver.kind === 'namespace' && receiver.identity === 'node:process' && key.kind === 'primitive' && key.value === 'argv' && !key.abstract) {
    const mutation = uncertainStructuralMutation(uncertain, 'argv replacement');
    if (mutation) return fail(mutation);
    if (value.kind === 'sequence') value.contextArgv = true;
    receiver.properties.set('argv', value); return value;
  }
  if (receiver.kind === 'namespace' && !receiver.record && ['node:fs','node:fs/promises'].includes(receiver.identity) && key.kind === 'primitive' && !key.abstract && typeof key.value === 'string') {
    const original = externalMember(receiver.identity, key.value);
    if (original.kind !== 'builtin' || !['callable','bound','builtin'].includes(value.kind)) return fail('unproved native namespace member/value mutation');
    receiver.properties.set(key.value, value); return value;
  }
  if (receiver.kind === 'sequence' && key.kind === 'primitive' && !key.abstract && /^(0|[1-9][0-9]*)$/.test(String(key.value))) {
    const index = Number(key.value);
    if (!Number.isSafeInteger(index)) return fail('unproved storage index');
    const stored = receiver.typed ? uint32Value(value) : value;
    if (!stored) return fail('unproved typed-array coercion');
    if (receiver.typed && index >= receiver.elements.length) return value;
    receiver.elements[index] = uncertain ? joinValues([receiver.elements[index] ?? receiver.element ?? primitive(undefined), stored]) : stored;
    return value;
  }
  if (receiver.kind === 'record' && key.kind === 'primitive' && !key.abstract && ['string','number'].includes(typeof key.value) && !['__proto__','constructor','prototype'].includes(String(key.value))) {
    const name = String(key.value);
    if (receiver.invalidated || receiver.prototype) return fail('unproved member mutation/prototype effects');
    if (receiver.accessors?.has(name)) {
      const setter = receiver.accessors.get(name).set;
      if (!setter) return originValue('abrupt');
      const result = invoke(setter, [value]);
      return result.kind === 'abrupt' || result.kind === 'Unknown' ? result : value;
    }
    const stored = receiver.contextEnvironment ? joinValues(choices(value).map(v => v.abstract ? scalar('text') : primitive(String(v.value)))) : value;
    receiver.properties.set(name, uncertain ? joinValues([receiver.properties.get(name) ?? primitive(undefined), stored]) : stored);
    return value;
  }
  return fail('unproved member mutation/prototype/setter effects');
}

// Getter/descriptor retrieval is independent of expression dispatch.
// governs: B-08bf4e79, B-a3669d30
export class PropertyOrigins {
  // governs: B-08bf4e79, B-a3669d30
  constructor(resolve, externalMember, standardMember, nativeNamespace, invoke, failed, obligation) {
    this.resolve = resolve; this.externalMember = externalMember; this.standardMember = standardMember;
    this.nativeNamespace = nativeNamespace; this.invoke = invoke; this.failed = failed; this.obligation = obligation;
  }
  // governs: B-08bf4e79, B-a3669d30
  readRecord(target, name, descriptor, record, scope, chain, span) {
    const { failed, invoke, standardMember } = this;
    const key = primitive(name);
    const retrieve = (...args) => this.retrieve(...args);
    let value;

        if (target.invalidated) value = failed(record, chain, span, 'mutated record property effects');
        else if (target.accessors?.has(name)) {
          const entry = target.accessors.get(name);
          if (descriptor) value = originValue('descriptor', { get: entry.get ?? primitive(undefined), set: entry.set ?? primitive(undefined), enumerable: primitive(true), configurable: primitive(true) });
          else value = entry.get ? invoke(entry.get, [], record, scope, chain, span) : primitive(undefined);
        } else if (target.properties.has(name)) value = target.properties.get(name);
        else if (name === 'constructor') value = builtin('Object');
        else if (target.prototype && target.prototype !== 'Object') value = retrieve(target.prototype, key, record, scope, chain, span);
        else if (name === '__proto__') value = failed(record, chain, span, 'prototype acquisition effects');
        else if (['toString', 'valueOf', 'hasOwnProperty'].includes(name)) value = builtin(`record.${name}`, target);
        else value = target.index ?? primitive(undefined);

    return value;
  }
  // governs: B-08bf4e79, B-a3669d30
  readSequence(target, name, descriptor, record, scope, chain, span) {
    const { failed, invoke, standardMember } = this;
    const key = primitive(name);
    const retrieve = (...args) => this.retrieve(...args);
    let value;

        if (target.iterator) return failed(record, chain, span, 'unproved iterator property/branding');
        if (/^(0|[1-9][0-9]*)$/.test(name)) value = target.elements[Number(name)] ?? (target.element ?? primitive(undefined));
        else if (name === 'length') value = target.element?scalar('number'):primitive(target.elements.length);
        else if(target.match && target.matchProperties?.has(name))value=target.matchProperties.get(name);
        else if(target.match && name==='index')value=scalar('number');
        else if(target.match && name==='input')value=scalar('text');
        else if(target.match && name==='groups')value=joinValues([primitive(undefined),originValue('record',{properties:new Map(),index:joinValues([scalar('text'),primitive(undefined)])})]);
        else if (['map', 'flatMap', 'filter', 'sort', 'forEach', 'some', 'every', 'find', 'findIndex', 'includes', 'indexOf', 'join', 'slice', 'concat', 'push', 'pop', 'shift', 'unshift', 'entries', 'keys', 'values', 'at'].includes(name)) value = builtin(`sequence.${name}`, target);
        else if (name === 'constructor') value = builtin(target.typed ? 'Uint32Array' : 'Array');
        else value = failed(record, chain, span, `sequence property ${name}`);

    return value;
  }
  // governs: B-08bf4e79
  readPrimitive(target, name, descriptor, record, scope, chain, span) {
    const { failed, invoke, standardMember } = this;
    const key = primitive(name);
    const retrieve = (...args) => this.retrieve(...args);
    let value;

        if (typeof target.value === 'string' || target.abstract && target.category === 'text') {
          if (/^(0|[1-9][0-9]*)$/.test(name)) value = target.abstract ? scalar('text') : primitive(target.value[Number(name)]);
          else if (name === 'length') value = target.abstract ? scalar('number') : primitive(target.value.length);
          else if (['split', 'match', 'matchAll', 'replace', 'replaceAll', 'search', 'test', 'trim', 'trimStart', 'trimEnd', 'slice', 'substring', 'substr', 'startsWith', 'endsWith', 'includes', 'indexOf', 'lastIndexOf', 'charAt', 'charCodeAt', 'codePointAt', 'toLowerCase', 'toUpperCase', 'normalize', 'repeat', 'padStart', 'padEnd', 'toString'].includes(name)) value = builtin(`text.${name}`, target);
        } else if ((typeof target.value === 'number' || target.abstract && target.category==='number') && name === 'toString') value = builtin('number.toString', target);
        if (!value) value = failed(record, chain, span, 'primitive receiver property transfer');

    return value;
  }
  // governs: B-08bf4e79
  readCallable(target, name, descriptor, record, scope, chain, span) {
    const { failed, invoke, standardMember } = this;
    const key = primitive(name);
    const retrieve = (...args) => this.retrieve(...args);
    let value;

        if (name === 'constructor') value = originValue('evaluator', { identity: 'Function' });
        else if (['call', 'apply', 'bind'].includes(name)) value = builtin(`callable.${name}`, target);
        else if(target.kind==='registration'&&['skip','only','todo'].includes(name))value=target;
        // node:test's default and named test export carry the same hooks it exports by name.
        else if(target.kind==='registration'&&['node:test:default','node:test:test'].includes(target.identity)&&['after','before','beforeEach','afterEach'].includes(name))value=builtin('test.'+name);
        else if (['name', 'length'].includes(name)) value = scalar(name === 'name' ? 'text' : 'number');
        else if (name === 'prototype') value = originValue('prototype', { target });
        else if (target.kind === 'builtin') value = standardMember(target.identity, name);
        else value = failed(record, chain, span, `callable property ${name}`);

    return value;
  }
  // governs: B-08bf4e79, B-a3669d30
  retrieve(receiver, key, record, scope, chain, span, descriptor = false) {
    const { resolve, externalMember, standardMember, nativeNamespace, invoke, failed, obligation } = this;
    const retrieve = (...args) => this.retrieve(...args);
    const results = [];
    for (const target of choices(receiver)) for (const slot of choices(key)) {
      if(target.kind==='abrupt' || slot.kind==='abrupt' || target.kind==='primitive' && !target.abstract && target.value==null){results.push(originValue('abrupt'));continue;}
      if (target.kind==='bottom' || slot.kind==='bottom') { obligation('retrieved bottom origin'); results.push(originValue('bottom')); continue; }
      if (slot.kind === 'primitive' && slot.abstract && slot.category === 'number' && ['sequence', 'primitive'].includes(target.kind)) {
        results.push(target.kind === 'sequence' ? joinValues([...target.elements, target.element ?? primitive(undefined)]) : text(target) ? scalar('text') : failed(record, chain, span, 'unproved numeric receiver')); continue;
      }
      if(slot.kind==='primitive' && slot.abstract && slot.category==='text' && target.kind==='record' && !target.invalidated && !target.prototype){
        const values=[...target.properties.values(),primitive(undefined),builtin('Object'),originValue('prototype',{identity:'Object'}),...['toString','valueOf','hasOwnProperty','__defineGetter__','__defineSetter__','__lookupGetter__','__lookupSetter__'].map(key=>builtin('record.'+key,target))];
        for(const entry of target.accessors?.values()??[])if(entry.get)values.push(invoke(entry.get,[],record,scope,chain,span));
        results.push(joinValues(values));continue;
      }
      if (slot.kind !== 'primitive' || slot.abstract) {
        results.push(failed(record, chain, span, 'unproved property key origin')); continue;
      }
      const name = String(slot.value);
      let value;
      if (target.kind === 'namespace') {
        if (target.record) {
          const binding = target.record.exports.get(name);
          if (binding) { const next = new Map(target.record.scope); next.set('<slot>', binding); value = resolve(target.record, next, '<slot>', chain, span); }
          else value = primitive(undefined);
        } else value = target.properties?.get(name) ?? externalMember(target.identity, name);
      } else if (target.contextGlobal && name === 'process') value = nativeNamespace('node:process');
      else if (target.kind === 'record') value = this.readRecord(target, name, descriptor, record, scope, chain, span);
      else if(target.kind==='json'){
        if(name==='constructor')value=joinValues([originValue('json'),builtin('Object'),builtin('Array'),builtin('String'),builtin('Number'),builtin('Boolean')]);
        else if(name==='__proto__')value=originValue('prototype',{identity:'Object'});
        else if(['trim','slice','startsWith','endsWith','includes','split','match','matchAll','replace','toLowerCase','toUpperCase'].includes(name))value=joinValues([originValue('json'),builtin('text.'+name,scalar('text'))]);
        else value=originValue('json');
      } else if(target.kind==='promise')value=name==='then'?builtin('promise.then',target):failed(record,chain,span,'unproved promise property');
      else if (target.kind === 'descriptor') value = Object.hasOwn(target,name)?target[name]:name==='constructor'?builtin('Object'):primitive(undefined);
      else if (target.kind === 'sequence') value = this.readSequence(target, name, descriptor, record, scope, chain, span);
      else if (target.kind === 'primitive') value = this.readPrimitive(target, name, descriptor, record, scope, chain, span);
      else if (target.kind === 'regex') {
        if (['exec', 'test'].includes(name)) value = builtin(`regex.${name}`, target);
        else if (['source', 'flags'].includes(name)) value = primitive(target[name]);
        else if (name === 'lastIndex') value = target.lastIndex ?? primitive(0);
        else value = failed(record, chain, span, `regex property ${name}`);
      } else if (['callable', 'bound', 'builtin', 'evaluator', 'loader', 'registration'].includes(target.kind)) value = this.readCallable(target, name, descriptor, record, scope, chain, span);
      else if (target.kind === 'prototype') {
        value = name === 'constructor' ? target.identity==='Object'?builtin('Object'):originValue('evaluator', { identity: 'Function' }) : failed(record, chain, span, `prototype property ${name}`);
      } else if (target.kind === 'collection') {
        value = ['has', 'get', 'set', 'add', 'delete', 'entries', 'keys', 'values'].includes(name) ? builtin(`collection.${name}`, target) : failed(record, chain, span, `collection property ${name}`);
      } else value = failed(record, chain, span, `${target.kind} receiver/property origin transfer`);
      if (!value) value = failed(record, chain, span, `unsupported property ${name}`);
      if (descriptor && value.kind !== 'descriptor') value = originValue('descriptor', { value, writable: primitive(true), enumerable: primitive(true), configurable: primitive(true) });
      results.push(value);
    }
    return joinValues(results);
  }
}
