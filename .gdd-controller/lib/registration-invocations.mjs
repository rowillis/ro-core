// Process designer: Rodney Willis
import { isBuiltin } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as path from 'node:path';
import { sameCollectionKey, sequenceValues, originValue, primitive, scalar, unknown, choices, joinValues, data, coercible, text, truth, builtin } from './registration-origins.mjs';
import { uint32Value } from './registration-cells.mjs';
import { uncertainStructuralMutation } from './registration-context.mjs';
import { hostPlatformAdapter, resolvePlatformAdapter } from './platform.mjs';

// governs: B-08bf4e79, B-a3669d30
export function invokeModule(callee, args, reject, nativeNamespace) {
  const name = callee.identity, receiver = callee.receiver;
    if (name === 'process.getBuiltinModule') {
      if (args.length !== 1 || args[0].kind !== 'primitive' || args[0].abstract || typeof args[0].value !== 'string') return reject('unproved builtin identity');
      return isBuiltin(args[0].value) ? nativeNamespace(args[0].value.startsWith('node:') ? args[0].value : 'node:' + args[0].value) : primitive(undefined);
    }
    if (name === 'vm.Script') {
      if (args.length < 1 || args.length > 2 || !text(args[0]) || args[1] && (args[1].kind !== 'record' || args[1].accessors?.size || ![...args[1].properties].every(([key, value]) => ['filename','lineOffset','columnOffset','displayErrors'].includes(key) && value.kind === 'primitive'))) return reject('unproved compilation code/options');
      return originValue('record', { properties: new Map(['runInThisContext','runInNewContext','runInContext'].map(key => [key, originValue('evaluator', { identity: 'vm.Script.' + key })])) });
    }
    if (name === 'vm.createContext') {
      if (args.length > 1 || args[0] && (args[0].kind !== 'record' || args[0].invalidated || args[0].accessors?.size)) return reject('unproved context object/options');
      const value = args[0] ?? originValue('record', { properties: new Map() });
      value.vmContext = true;
      return value;
    }
    if (name === 'vm.isContext') return args.length === 1 && ['primitive','record','sequence'].includes(args[0].kind) ? primitive(args[0].vmContext === true) : reject('unproved context receiver');
  return null;
}

// governs: B-08bf4e79, B-a3669d30
export function invokeScheduling(callee, args, reject, callback) {
  const name = callee.identity, receiver = callee.receiver;
    if(name==='setTimeout'){if(args.length<1 || !args.slice(1).every(data))return reject('unproved timer arguments'); callback(args[0],args.slice(2), true);return originValue('record',{properties:new Map()});}
    if(name==='clearTimeout')return args.every(v=>v.kind==='primitive') ? primitive(undefined) : reject('unproved timer handle effects');
    if (name === 'http.createServer') {
      if (args.length!==1 || !['callable','builtin','bound','union'].includes(args[0]?.kind)) return reject('unproved server listener');
      const response=originValue('record',{properties:new Map(['writeHead','write','end'].map(key=>[key,builtin('http.response.'+key)]))});
      const request=originValue('record',{properties:new Map([['url',scalar('text')],['method',scalar('text')], ['headers',originValue('record',{properties:new Map(),index:joinValues([scalar('text'),primitive(undefined)])})]])});
      callback(args[0],[request,response], true);
      const server=originValue('record',{properties:new Map()});
      for(const method of ['listen','close','address','closeAllConnections'])server.properties.set(method,builtin('http.server.'+method,server));
      return server;
    }
    if(name.startsWith('http.response.'))return args.every(data)?primitive(undefined):reject('unproved response data/coercion');
    if(name==='http.server.closeAllConnections')return args.length ? reject('unexpected server arguments') : primitive(undefined);
    if(name==='http.server.address')return originValue('record',{properties:new Map([['port',scalar('number')],['address',scalar('text')]])});
    if(name==='http.server.listen'||name==='http.server.close'){
      const last=args.at(-1);
      const hasCallback=last && choices(last).every(v=>['callable','builtin','bound'].includes(v.kind));
      if(!(hasCallback?args.slice(0,-1):args).every(data))return reject('unproved server options/callback');
      if(hasCallback)callback(last,[]);
      return receiver;
    }
    if(name==='Promise'){
      if(args.length!==1)return reject('unproved promise executor');
      const promise=originValue('promise',{value:originValue('bottom')});
      callback(args[0],[builtin('promise.resolve',promise),builtin('promise.reject',promise)]);
      if(promise.value.kind==='bottom')return reject('unproved promise settlement/effects');
      return promise;
    }
    if(name==='promise.resolve'||name==='promise.reject'){
      const value=args[0]??primitive(undefined);
      if(value.kind==='Unknown')return reject('unproved promise adoption');
      if(value.kind==='record'&&(value.properties.has('then')||value.accessors?.has('then')))return reject('unproved thenable adoption');
      receiver.value=joinValues([receiver.value,value]);return primitive(undefined);
    }
    if(name==='promise.then')return callback(args[0],[receiver.value]);
    // Promise.all over a closed sequence settles with each element awaited; an element
    // that could be a thenable would run its then, so it stays unproved.
    if(name==='Promise.all'){
      const [input]=args;
      const settled=value=>choices(value).every(v=>v.kind==='promise'||['primitive','sequence','regex','json','collection'].includes(v.kind)||v.kind==='record'&&!v.properties.has('then')&&!v.accessors?.has('then')&&!v.prototype);
      if(args.length!==1||input?.kind!=='sequence'||input.iterator||!input.elements.every(settled)||input.element&&!settled(input.element))return reject('unproved promise combination/thenable effects');
      const awaited=value=>joinValues(choices(value).map(v=>v.kind==='promise'?v.value:v));
      return originValue('promise',{value:originValue('sequence',{elements:input.elements.map(awaited),...(input.element?{element:awaited(input.element)}:{})})});
    }
    if(name==='child_process.spawnSync'||name==='child_process.execFileSync'){
      if(!args.every(data))return reject('unproved child-process arguments/options');
      return name.endsWith('execFileSync')?scalar('text'):originValue('record',{properties:new Map([['status',scalar('number')],['stdout',scalar('text')],['stderr',scalar('text')],['error',joinValues([primitive(undefined),originValue('record',{properties:new Map([['code',scalar('text')],['message',scalar('text')]])})])]])});
    }
  return null;
}

// governs: B-08bf4e79, B-a3669d30
export function invokeCollections(callee, args, reject, callback, retrieve, uncertain) {
  const name = callee.identity, receiver = callee.receiver;
    if (name === 'Array.isArray') return joinValues(choices(args[0] ?? primitive(undefined)).map(value =>
      value.kind === 'Unknown' || value.kind === 'json' || value.kind === 'bottom' ? scalar('boolean')
        : value.kind === 'abrupt' ? value : primitive(value.kind === 'sequence' && !value.typed && !value.iterator)));
    if (name === 'Array.from') {
      if (args[0]?.kind !== 'sequence' || args.length > 2) return reject('unproved iterable effects');
      const input = args[0];
      if (input.iterator && uncertain && !input.freshIterator || input.iteratorSource?.element) return reject('unproved iterator consumption lifetime');
      const exhausted = input.iterator && input.cursor === Infinity;
      const pendingElement = exhausted ? null : input.element;
      const elements = [];
      for (const value of sequenceValues(input)) {
        if (elements.length >= 10000) return reject('iterable resource limit');
        const result = args.length < 2 ? value : callback(args[1], [value, primitive(elements.length)]);
        if (result.kind === 'abrupt' || result.kind === 'Unknown') return result;
        elements.push(result);
      }
      const tail = exhausted ? null : pendingElement ?? input.iteratorSource?.element ?? input.element;
      const element = tail ? args.length < 2 ? tail : callback(args[1],[tail,scalar('number')]) : null;
      return originValue('sequence', { elements, ...(element ? { element } : {}) });
    }
    if (name === 'Uint32Array') { if (args[0]?.kind !== 'primitive' || args[0].abstract || !Number.isSafeInteger(args[0].value) || args[0].value<0 || args[0].value>10000 || args.length !== 1) return reject('unproved typed array size'); return originValue('sequence',{elements:Array.from({length:args[0].value},()=>primitive(0)),typed:true,pureStorage:true}); }
    if (['Set', 'Map', 'WeakMap'].includes(name)) {
      if (args.length > 1 || args[0] && (args[0].kind !== 'sequence' || args[0].element || args[0].iterator)) return reject('unproved collection iterable');
      const result = originValue('collection', { identity: name, values: [], properties: new Map() });
      for (const item of args[0]?.elements ?? []) {
        const pair = name === 'Set' ? [item] : item.kind === 'sequence' && !item.element && !item.iterator ? item.elements : null;
        if (!pair || name !== 'Set' && pair.length !== 2) return reject('unproved collection entry getters/shape');
        const changed = invokeCollections(builtin(name === 'Set' ? 'collection.add' : 'collection.set', result), pair, reject, callback, retrieve, uncertain);
        if (changed.kind === 'Unknown' || changed.kind === 'abrupt') return changed;
      }
      return result;
    }
    if (name.startsWith('collection.')) {
      const method = name.slice(11);
      if (!['set','add','get','has','delete'].includes(method)) return reject('unproved live collection iterator/callback effects');
      if (args.length !== (method === 'set' ? 2 : 1)) return reject('unproved collection arguments');
      const key = args[0];
      if (['Unknown','union','bottom','abrupt','json'].includes(key.kind) || key.abstract || key.kind === 'builtin' && key.receiver) return reject('unproved collection key identity');
      if (receiver.identity === 'WeakMap' && key.kind === 'primitive') return method === 'set' ? originValue('abrupt') : method === 'get' ? primitive(undefined) : primitive(false);
      const original = [...receiver.properties.keys()].find(value => sameCollectionKey(value, key));
      if (method === 'get') return original ? receiver.properties.get(original) : primitive(undefined);
      if (method === 'has') return primitive(!!original);
      if (uncertain || receiver.activeIteration) return reject('unproved uncertain/live collection mutation');
      if (method === 'delete') {
        if (original) { receiver.properties.delete(original); receiver.values.splice(receiver.values.indexOf(original), 1); }
        return primitive(!!original);
      }
      if (receiver.identity === 'Set' ? method !== 'add' : method !== 'set') return reject('unproved collection method branding');
      if (!original) receiver.values.push(key);
      receiver.properties.set(original ?? key, method === 'add' ? key : args[1]);
      return receiver;
    }
    if (name.startsWith('sequence.')) {
      const method = name.slice(9);
      if (receiver.typed && ['flatMap','concat','push','pop','shift','unshift'].includes(method)) return reject('unsupported typed sequence method');
      if (receiver.iterator) return reject('unproved iterator sequence method');
      const elements = receiver.element ? [...receiver.elements, receiver.element] : receiver.elements;
      if (method === 'push' && !receiver.contextArgv && (uncertain || receiver.element)) {
        // A scheduled append may never run, and may run more than once. Keep
        // the fixed prefix and every possible appended value, including absence.
        receiver.element = joinValues([...(receiver.element ? [receiver.element] : []), ...args, primitive(undefined)]);
        return scalar('number');
      }
      if (['push', 'unshift', 'pop', 'shift', 'sort'].includes(method)) {
        const mutation = uncertainStructuralMutation(uncertain, 'sequence mutation');
        if (mutation) return reject(mutation);
      }
      if (receiver.contextArgv) {
        if (method === 'sort') return reject('unproved argv sorting mutation');
        if (['push','unshift'].includes(method)) { receiver.elements[method](...args); return primitive(receiver.elements.length); }
        if (['pop','shift'].includes(method)) return receiver.elements[method]() ?? primitive(undefined);
        if (method === 'slice') {
          if (receiver.element || !args.every(v=>v.kind==='primitive'&&!v.abstract&&Number.isInteger(v.value))) return reject('unproved argv slice bounds');
          return originValue('sequence', { elements: receiver.elements.slice(...args.map(v=>v.value)), contextArgv: true });
        }
      }
      if (method === 'sort') {
        if (args.length) {
          const comparator = args[0], node = comparator?.node;
          if (args.length !== 1 || comparator.kind !== 'callable' || node.params.length !== 3 || node.params[1].value !== ','
            || node.result?.type !== 'binary' || node.result.operator !== '-'
            || node.result.left.type !== 'reference' || node.result.left.name !== node.params[0].value
            || node.result.right.type !== 'reference' || node.result.right.name !== node.params[2].value
            || receiver.element || !elements.every(v => v.kind === 'primitive' && !v.abstract && typeof v.value === 'number')) return reject('unproved sort ordering/coercion/comparator effects');
          receiver.elements.sort((a, b) => callback(comparator, [a, b]).value);
          return receiver;
        }
        if (!elements.every(v => v.kind === 'primitive')) return reject('unproved default sort coercion effects');
        if (receiver.element || elements.some(v => v.abstract)) {
          const possible = joinValues(elements);
          receiver.elements = receiver.elements.map(() => possible);
          if (receiver.element) receiver.element = possible;
        } else {
          receiver.elements.sort((a, b) => {
            if (receiver.typed) return a.value - b.value;
            if (a.value === undefined || b.value === undefined) return a.value === b.value ? 0 : a.value === undefined ? 1 : -1;
            const left = String(a.value), right = String(b.value);
            return left < right ? -1 : left > right ? 1 : 0;
          });
        }
        return receiver;
      }
      if (['map', 'flatMap', 'filter', 'sort', 'forEach', 'some', 'every', 'find', 'findIndex'].includes(method)) {
        if (method === 'sort' && !args.length) return elements.every(data) ? receiver : reject('unproved default sort coercion');
        let results = elements.map((v, index) => callback(args[0], method === 'sort' ? [v, joinValues(elements)] : [v, primitive(index), receiver]));
        if (method === 'map' && receiver.typed) {
          results = results.map(uint32Value);
          if (results.some(value => !value)) return reject('unproved typed map output coercion');
        }
        if (method === 'map') return originValue('sequence', { typed: receiver.typed, elements: receiver.element ? results.slice(0,-1) : results, ...(receiver.element ? { element: results.at(-1) } : {}) });
        if (method === 'flatMap') return results.every(v => v.kind === 'sequence') ? originValue('sequence', { elements: results.flatMap(v => v.elements) }) : reject('unproved flatMap elements');
        if (method === 'sort' && !results.every(data)) return reject('unproved comparator result coercion');
        if (method === 'filter') {
          const definite = elements.filter((_, i) => truth(results[i]) === true);
          const possible = elements.filter((_, i) => truth(results[i]) === null);
          if (receiver.element && definite.includes(receiver.element)) { definite.splice(definite.indexOf(receiver.element), 1); possible.push(receiver.element); }
          return originValue('sequence', { typed: receiver.typed, elements: possible.length ? [] : definite, ...(possible.length ? { element: joinValues([...possible, ...definite, primitive(undefined)]) } : {}) });
        }
        if (method === 'sort') return receiver;
        if (method === 'find') { const selected = elements.filter((_, i) => !(results[i]?.kind === 'primitive' && !results[i].abstract && !results[i].value)); return joinValues([...selected, ...(results.some(v=>v?.abstract || v?.kind==='Unknown') || !selected.length ? [primitive(undefined)] : [])]); }
        return scalar('data');
      }
      if (['push', 'unshift', 'pop', 'shift'].includes(method) && receiver.element) return reject('unproved abstract sequence mutation');
      if (['push', 'unshift'].includes(method)) { receiver.elements[method](...args); return primitive(receiver.elements.length); }
      if (['pop', 'shift'].includes(method)) return receiver.elements[method]() ?? primitive(undefined);
      if (method === 'slice') {
        if (args.length > 2 || !args.every(v => v.kind === 'primitive' && !v.abstract) || receiver.element) return reject('unproved slice bounds/coercion effects');
        return originValue('sequence', { typed: receiver.typed, elements: receiver.elements.slice(...args.map(v => v.value)) });
      }
      if (method === 'concat') return args.every(v => v.kind === 'sequence') ? originValue('sequence', { elements: [...elements, ...args.flatMap(v => v.elements)] }) : reject('unproved concatenation elements');
      if (method === 'join') return elements.every(coercible) && args.every(coercible) ? elements.every(v=>v.kind==='primitive'&&!v.abstract) && args.every(v=>v.kind==='primitive'&&!v.abstract) && !receiver.element ? primitive(elements.map(v=>v.value).join(args[0]?.value ?? ',')) : scalar('text') : reject('unproved element coercion');
      if (method === 'at') return retrieve(receiver, args[0]);
      if (['entries', 'values', 'keys'].includes(method)) {
        if (receiver.element || uncertain) return reject('unproved iterator source/lifetime');
        return originValue('sequence', { iterator: true, iteratorSource: receiver, iteratorMode: method, cursor: 0, freshIterator: true, elements: [] });
      }
      if (['includes', 'indexOf'].includes(method)) return args.every(data) ? scalar('data') : reject('unproved search comparison');
    }
  return null;
}

// governs: B-08bf4e79, B-a3669d30
export function invokeText(callee, args, reject, callback, fromData, matchData, tick, uncertain) {
  const name = callee.identity, receiver = callee.receiver;
    if (name.startsWith('text.') || name.startsWith('regex.')) {
      const method = name.split('.')[1];
      if (['exec', 'match', 'matchAll'].includes(method)) {
        const regex = name.startsWith('regex.') ? receiver : args[0]; const input = name.startsWith('regex.') ? args[0] ?? primitive(undefined) : receiver;
        if (regex?.kind !== 'regex' || !text(input)) return reject('unproved actual regex match');
        let native;
        try { native = new RegExp(regex.source, regex.flags); }
        catch { return reject('unsupported regex source'); }
        if (method === 'matchAll' && !native.global) return reject('matchAll requires a global regex');
        const lastIndex = regex.lastIndex ?? primitive(0);
        if (input.kind === 'primitive' && !input.abstract && lastIndex.kind === 'primitive' && !lastIndex.abstract) {
          native.lastIndex = lastIndex.value;
          const value = String(input.value);
          if (method === 'exec' || method === 'match' && !native.global) {
            const result = native.exec(value);
            if (native.global || native.sticky) regex.lastIndex = uncertain ? scalar('number') : primitive(native.lastIndex);
            return result ? matchData(result) : primitive(null);
          }
          // Only a newly constructed native regex and a primitive string reach
          // this iterator. Native matchAll supplies AdvanceStringIndex, including
          // Unicode zero-width matches; no analyzed source or hooks execute here.
          if (method === 'match') { native.lastIndex = 0; regex.lastIndex = primitive(0); }
          const elements = [];
          for (const result of value.matchAll(native)) {
            if (!tick()) return reject('regex iteration resource limit');
            elements.push(method === 'matchAll' ? matchData(result) : primitive(result[0]));
          }
          return method === 'match' && !elements.length ? primitive(null) : originValue('sequence', { elements, ...(method === 'matchAll' ? { iterator: true, cursor: 0, freshIterator: true } : {}) });
        }
        if (method !== 'matchAll' && (native.global || native.sticky)) regex.lastIndex = scalar('number');
        const match=originValue('sequence',{elements:[],element:joinValues([scalar('text'),primitive(undefined)]),match:true});
        if (method === 'matchAll') return originValue('sequence',{iterator:true,cursor:0,freshIterator:true,elements:[],element:match});
        return joinValues([primitive(null),method === 'match' && native.global ? originValue('sequence',{elements:[],element:scalar('text')}) : match]);
      }
      if (method === 'test') {
        if (receiver.kind === 'regex' && /[gy]/.test(receiver.flags)) receiver.lastIndex = scalar('number');
        return args.every(data) ? scalar('data') : reject('unproved regex coercion');
      }
      // A replacer always receives the matched substring as text; groups, offset and input stay abstract data.
      if (['replace', 'replaceAll'].includes(method) && args[1] && !data(args[1])) callback(args[1], [scalar('text'), scalar('data'), scalar('data')]);
      else if (!args.every(data)) return reject('unproved text coercion/callback');
      if (method === 'split') {
        if (typeof receiver.value === 'string' && args[0]?.kind === 'primitive' && typeof args[0].value === 'string') return fromData(receiver.value.split(args[0].value));
        return originValue('sequence', { elements: [], element: scalar('text') });
      }
      if (['startsWith', 'endsWith', 'includes', 'indexOf', 'lastIndexOf', 'search', 'charCodeAt', 'codePointAt'].includes(method)) {
        if (typeof receiver.value === 'string' && args.every(v => v.kind === 'primitive' && v.value !== undefined)) {
          try { return primitive(String.prototype[method].apply(receiver.value, args.map(v => v.value))); } catch { /* signature still proves primitive result */ }
        }
        // charCodeAt always yields a number, NaN included; the others may yield booleans or undefined.
        return scalar(method === 'charCodeAt' ? 'number' : 'data');
      }
      if (typeof receiver.value === 'string' && args.every(v => v.kind === 'primitive' && v.value !== undefined)) {
        try { return primitive(String.prototype[method].apply(receiver.value, args.map(v => v.value))); } catch { return reject('unsupported text operation'); }
      }
      return scalar('text');
    }
  return null;
}

// governs: B-08bf4e79, B-a3669d30, B-5128306f, B-e66944f0
function invokePaths(name, args, reject, adapter = hostPlatformAdapter()) {
    // Pure path operations preserve literals used by entry-point guards. Resolve
    // needs an absolute component and relative needs two absolute paths, so
    // the analyzer's cwd cannot supply a fact. Windows drive-relative resolve
    // also depends on per-drive working directories and remains abstract.
    const pathMethod = name.startsWith('path.') ? name.slice(5) : null;
    const concreteArgs = args.every(value => value.kind === 'primitive' && !value.abstract);
    const rawArgs = concreteArgs ? args.map(value => value.value) : [];
    const pureCall = concreteArgs && adapter.isPurePathCall(pathMethod, rawArgs);
    if (['join','resolve','dirname','basename','extname','relative','isAbsolute','normalize'].includes(pathMethod)
      && concreteArgs && pureCall) {
      try { return primitive(adapter.path[pathMethod](...rawArgs)); }
      catch { return originValue('abrupt'); }
    }
    return args.every(data) ? scalar(name === 'path.isAbsolute' ? 'boolean' : 'text') : reject('unproved path argument coercion');
}

// governs: B-08bf4e79, B-a3669d30, B-5128306f, B-e66944f0
export function invokeFiles(callee, args, reject, ...rest) {
  const adapter = rest.length === 0 ? hostPlatformAdapter() : resolvePlatformAdapter(rest[0]);
  const name = callee.identity, receiver = callee.receiver;
    if(name==='url.pathToFileURL'){ if(!args.every(data))return reject('unproved URL input');return originValue('record',{properties:new Map([['href',args[0]?.kind==='primitive'&&!args[0].abstract?primitive(pathToFileURL(args[0].value).href):scalar('text')]])}); }
    if(name==='url.fileURLToPath' && args[0]?.kind==='primitive'&&!args[0].abstract){try{return primitive(fileURLToPath(args[0].value));}catch{return originValue('abrupt');}}
    if (/^(?:path\.|os\.|url\.)/.test(name)) return invokePaths(name, args, reject, adapter);
    if (['module.syncBuiltinESMExports', 'module.isBuiltin'].includes(name)) return args.every(data) ? scalar('data') : reject('unproved builtin arguments');
    if (name === 'fs.existsSync') return args.every(data) ? scalar('data') : reject('unproved filesystem arguments');
    if (/^(?:fs|fs\/promises)\./.test(name)) {
      if (!args.every(data)) return reject('unproved filesystem callback/options effects');
      const method = name.split('.')[1];
      if (['readFileSync', 'readFile', 'realpathSync', 'mkdtempSync', 'mkdtemp', 'realpath'].includes(method)) return scalar('text');
      if (['readdirSync', 'readdir'].includes(method)) {
        const dirent = args[1]?.kind === 'record' && args[1].properties.get('withFileTypes')?.value === true;
        return originValue('sequence', { elements: [], element: dirent ? originValue('record', {properties: new Map([['name',scalar('text')],...['isDirectory','isFile','isSymbolicLink'].map(k=>[k,builtin('stat.predicate')])])}) : scalar('text') });
      }
      if (['statSync', 'lstatSync', 'stat', 'lstat'].includes(method)) return originValue('record', { properties: new Map(['isDirectory', 'isFile', 'isSymbolicLink'].map(k => [k, builtin('stat.predicate')])) });
      return scalar('data');
    }
  return null;
}

// Reflection owns inventory/descriptor/callable contracts; identity comes from NativeOrigins.
// governs: B-08bf4e79, B-a3669d30
export function invokeReflection(callee, args, reject, callback, retrieve, nativeOrigins, uncertain) {
  const name=callee.identity, receiver=callee.receiver;
    if (['callable.bind', 'callable.call', 'callable.apply'].includes(name) && receiver?.kind === 'builtin'
      && /^(?:text|regex)\./.test(receiver.identity)) return reject('unproved text/regex receiver rebinding');
    if (name === 'callable.bind') return originValue('bound', { target: receiver, args: args.slice(1) });
    if (name === 'callable.call') return callback(receiver, args.slice(1));
    if (name === 'callable.apply') return args[1]?.kind === 'sequence' && !args[1].element ? callback(receiver, args[1].elements) : reject('unproved applied arguments');
    if (['Reflect.get', 'Object.getOwnPropertyDescriptor', 'Reflect.getOwnPropertyDescriptor'].includes(name)) return retrieve(args[0] ?? unknown('target'), args[1] ?? unknown('key'), name !== 'Reflect.get');
    if (['Object.getPrototypeOf', 'Reflect.getPrototypeOf'].includes(name)) {
      if (choices(args[0]).every(v => ['callable', 'builtin', 'bound'].includes(v.kind))) return originValue('prototype', { target: args[0] });
      return reject('unproved prototype effects');
    }
    if (name === 'Object.getOwnPropertyDescriptors') {
      const target = args[0];
      if (target.kind === 'prototype') return originValue('record', { properties: new Map([['constructor', originValue('descriptor', { value: originValue('evaluator', { identity: 'Function' }) })]]) });
      if (target.kind !== 'record') return reject('unproved descriptor dictionary');
      const properties = new Map();
      for (const key of [...target.properties.keys(), ...(target.accessors?.keys() ?? [])]) properties.set(key, retrieve(target, primitive(key), true));
      return originValue('record', { properties });
    }
    if (['Object.keys', 'Object.values', 'Object.entries', 'Object.getOwnPropertyNames'].includes(name)) {
      const target = args[0];
      if (target?.kind === 'record' && !target.invalidated) {
        const names = [...target.properties.keys(), ...(target.accessors?.keys() ?? [])];
        return originValue('sequence', { elements: names.map(key => name.endsWith('values') ? retrieve(target, primitive(key))
          : name.endsWith('entries') ? originValue('sequence', { elements: [primitive(key), retrieve(target, primitive(key))] }) : primitive(key)) });
      }
      if (name === 'Object.getOwnPropertyNames' && target?.kind === 'namespace' && ['node:fs', 'node:fs/promises'].includes(target.identity)) {
        // A finite native namespace inventory. Retrieval still proves each member.
        const names = nativeOrigins.inventory(target.identity);
        return originValue('sequence', { elements: names.map(primitive) });
      }
      return reject('unproved own-property inventory');
    }
    if (name === 'Object.assign') {
      const target = args[0];
      const mutation = uncertainStructuralMutation(uncertain, 'assignment');
      if (mutation) return reject(mutation);
      if (target?.contextGlobal) return reject('unproved ambient assignment/coercion effects');
      if (target?.accessors?.size || target?.prototype || target?.invalidated) return reject('unproved assignment target setter/prototype effects');
      if (!target || !['record', 'callable', 'bound'].includes(target.kind)) return reject('unproved assignment target');
      for (const source of args.slice(1)) {
        if (source.kind !== 'record' || source.invalidated) return reject('unproved assignment/getter effects');
        if (target.contextEnvironment && (source.accessors?.size || ![...source.properties.values()].every(v=>choices(v).every(item=>item.kind==='primitive')))) return reject('unproved environment assignment coercion effects');
        for (const key of [...source.properties.keys(), ...(source.accessors?.keys() ?? [])]) {
          const value = retrieve(source, primitive(key));
          if (target.kind === 'record') target.properties.set(key, target.contextEnvironment ? joinValues(choices(value).map(v=>v.abstract?scalar('text'):primitive(String(v.value)))) : value);
          else if (key === 'constructor' || key === 'prototype' || key === 'call' || key === 'apply' || key === 'bind') return reject('callable property mutation');
        }
      }
      return target;
    }
    if (name === 'Object.freeze') return args[0];
    if (name === 'Object.hasOwn') return data(args[1]) ? scalar('data') : reject('unproved key coercion');
    if (name === 'Object.create') {
      if (args[0]?.kind !== 'primitive' || args[0].value !== null || args.length > 1) return reject('unproved prototype/descriptor effects');
      return originValue('record', { properties: new Map(), prototype: null });
    }
    if (/^(?:Object|Reflect)\.(?:define|set)/.test(name)) return reject('prototype/descriptor mutation effects');
  return null;
}

// governs: B-08bf4e79
export function invokePrimitives(callee, args, reject, fromData) {
  const name=callee.identity, receiver=callee.receiver;
    if (name === 'JSON.parse') {
      if (!text(args[0]) || args.length > 1) return reject('unproved JSON input/reviver effects');
      if(args[0].abstract)return originValue('json');
      try { return fromData(JSON.parse(args[0].value)); } catch { return originValue('abrupt'); }
    }
    // Bytes from a closed literal sequence of numbers or from text run no conversion hooks;
    // the buffer itself stays opaque, so any later use of it remains unproved.
    if (name === 'Buffer.from') {
      const [input, encoding] = args;
      const bytes = input?.kind === 'sequence' && !input.element && !input.iterator && input.elements.every(v => v.kind === 'primitive' && (v.abstract ? v.category === 'number' : typeof v.value === 'number'));
      if (args.length > 2 || !(bytes && args.length === 1 || input?.kind === 'primitive' && (input.abstract ? input.category === 'text' : typeof input.value === 'string') && (!encoding || encoding.kind === 'primitive' && !encoding.abstract && typeof encoding.value === 'string'))) return reject('unproved buffer source/conversion effects');
      return unknown('opaque buffer contents');
    }
    // A null replacer and a primitive indent add no callback to serialization.
    const indent = name === 'JSON.stringify' && (args.length <= 1 || args.length <= 3 && choices(args[1]).every(v => v.kind === 'primitive' && !v.abstract && v.value == null)
      && (args.length < 3 || choices(args[2]).every(v => v.kind === 'primitive' && (v.abstract ? ['number', 'text'].includes(v.category) : ['number', 'string', 'undefined'].includes(typeof v.value)))));
    if (name === 'JSON.stringify') return indent && choices(args[0]).every(v=>data(v)||v.kind==='builtin'&&['Object','Array','String','Number','Boolean','record.toString','record.valueOf','record.hasOwnProperty','record.__defineGetter__','record.__defineSetter__','record.__lookupGetter__','record.__lookupSetter__'].includes(v.identity)||v.kind==='prototype'&&v.identity==='Object') ? scalar('text') : reject('unproved serialization callbacks/getters');
    if(['encodeURIComponent','decodeURIComponent'].includes(name))return args.every(data)?scalar('text'):reject('unproved codec coercion');
    if (name === 'URL') { if(!args.every(data))return reject('unproved URL coercion'); if(args.every(v=>v.kind==='primitive'&&!v.abstract)){ try {const url=new URL(args[0].value,args[1]?.value);return originValue('record',{properties:new Map([['pathname',primitive(url.pathname)],['href',primitive(url.href)]])});}catch{return originValue('abrupt');} }return originValue('record',{properties:new Map([['pathname',scalar('text')],['href',scalar('text')]])}); }
    if (name === 'RegExp') { if (args[0]?.kind !== 'primitive' || args[0].abstract || typeof args[0].value !== 'string' || args[1] && (args[1].kind !== 'primitive' || args[1].abstract)) return reject('unproved regex source'); return originValue('regex',{source:args[0].value,flags:args[1]?.value ?? ''}); }
    if (['String', 'Number', 'Boolean', 'Number.parseInt', 'Number.parseFloat', 'parseInt', 'parseFloat'].includes(name)) {
      if (!args.every(coercible)) return reject('unproved primitive coercion');
      if (name === 'String') return args[0]?.abstract || args[0] && args[0].kind !== 'primitive' ? scalar('text') : primitive(args.length ? String(args[0].value) : '');
      if (name === 'Number') return args[0]?.abstract || args[0] && args[0].kind !== 'primitive' ? scalar('number') : primitive(args.length ? Number(args[0].value) : 0);
      if (name === 'Boolean') return args[0]?.abstract || args[0]?.kind !== 'primitive' ? scalar('boolean') : primitive(Boolean(args[0]?.value));
      return scalar('number');
    }
    if (/^(?:Math\.|Number\.is|Date\.(?:now|parse))/.test(name)) return args.every(data) ? scalar(name.startsWith('Number.is')?'boolean':'number') : reject('unproved primitive arguments');
    // A Date over at most one primitive runs no conversion hook; only its ISO text is
    // modeled, so every other member stays unproved.
    if (name === 'Date') return args.length <= 1 && args.every(value => choices(value).every(v => v.kind === 'primitive' && (v.abstract ? ['number', 'text'].includes(v.category) : ['number', 'string'].includes(typeof v.value)))) ? originValue('record', { properties: new Map([['toISOString', builtin('date.toISOString')]]) }) : reject('unproved date coercion');
    if (name === 'date.toISOString') return args.length ? reject('unproved date arguments') : scalar('text');
    if (['Error', 'TypeError'].includes(name)) return args.every(data) ? originValue('record', { properties: new Map([['message', scalar('text')], ['code', scalar('text')]]) }) : reject('unproved error coercion');
    if(name==='number.toString'){if(!args.every(data))return reject('unproved numeric coercion');return receiver?.kind==='primitive'&&!receiver.abstract?primitive(Number(receiver.value).toString(args[0]?.value)):scalar('text');}
  return null;
}

// governs: B-08bf4e79, B-a3669d30
export function invokeAmbient(callee, args, reject, callback) {
  const name=callee.identity, receiver=callee.receiver;
    if(name==='process.getuid')return scalar('number');
    if (name === 'process.cwd') return scalar('text');
    // Writing plain data to standard error formats it without running any of its code;
    // console.log and console.info stay unmodeled, so their effects remain unproved.
    if (/^console\.(?:error|warn)$/.test(name)) return args.every(data) ? primitive(undefined) : reject('unproved console formatting effects');
    if (/^process\.std(?:out|err)\.write$/.test(name)) return args.length === 1 && choices(args[0]).every(v => v.kind === 'primitive' && (v.abstract ? v.category === 'text' : typeof v.value === 'string')) ? scalar('boolean') : reject('unproved stream write coercion/callback effects');
    // Analysis continues past an exit, which can only over-approximate what the process does.
    if (name === 'process.exit') return args.length <= 1 && args.every(data) ? primitive(undefined) : reject('unproved exit code coercion');
    if (name === 'process.kill') return args.every(data) ? scalar('boolean') : reject('unproved kill arguments');
    if (name === 'process.on' || /^test\.(?:after|before|beforeEach|afterEach)$/.test(name)) {
      const hook=name.startsWith('test.'); const cb=hook?args[0]:args[1];
      // A termination signal handler, like an exit handler, runs only as the process ends.
      if (hook ? args.length!==1 : args.length!==2 || args[0]?.kind!=='primitive' || args[0].abstract || !['exit','SIGINT','SIGTERM'].includes(args[0].value)) return reject('unproved ambient event callback effects');
      callback(cb,[],true); return primitive(undefined);
    }
    if(name.startsWith('assert/strict.'))return args.every(data)?primitive(undefined):reject('unproved assertion callback/message effects');
    if (name === 'stat.predicate') return scalar('data');
    if (name === 'record.hasOwnProperty') return args.every(data) ? scalar('data') : reject('unproved key coercion');
  return null;
}
