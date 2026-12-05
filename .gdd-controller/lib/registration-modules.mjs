// Process designer: Rodney Willis
import { posix } from 'node:path';
import { isBuiltin } from 'node:module';
import { splitDeclarations, lex } from './declarations.mjs';
import { sourceTokens, IdentityParser } from './registration-parser.mjs';
import { lexicalCell } from './registration-cells.mjs';
import { originValue, primitive, scalar, builtin } from './registration-origins.mjs';
// Scope identity includes the declaration's source offset, never just its name.
// governs: B-08bf4e79
export function bindingIdentity(module, scope, name, span) { return `${module}#${scope}:${name}@${span[0]}`; }

// Export lists are independent of splitter binds (reexport entries are null).
// governs: B-08bf4e79
function exportList(tokens) {
  const parser = new IdentityParser(tokens);
  parser.take('export');
  const group = parser.group('{', '}');
  const entries = [];
  const list = new IdentityParser(group.tokens);
  while (list.at < group.tokens.length) {
    const imported = list.tokens[list.at++];
    if (imported?.type !== 'id') throw new Error('export slot identity');
    const exported = list.take('as') ? list.tokens[list.at++] : imported;
    if (exported?.type !== 'id') throw new Error('renamed export slot identity');
    entries.push({ imported: imported.value, exported: exported.value });
    if (!list.take(',')) break;
  }
  if (list.at !== group.tokens.length) throw new Error('export list transfer');
  return entries;
}

/**
 * The splitter keeps one line as one piece, so a line holding several static
 * import or reexport statements reads as one incomplete clause. It reads here
 * as those statements, each with its offset into the piece, only when every
 * statement is itself complete and nothing but comments follows the last one.
 * Any other incomplete piece is returned unchanged and keeps refusing.
 */
// governs: B-08bf4e79
export function importStatements(decl) {
  if (!['import', 'reexport'].includes(decl.kind) || decl.binds_complete) return [decl];
  const text = decl.analysisText ?? decl.text;
  const scanned = lex(text);
  if (!scanned.ok) return [decl];
  const cuts = scanned.puncts.filter(token => token.char === ';').map(token => token.pos + 1);
  const last = cuts.at(-1) ?? 0;
  if (cuts.length < 2 || [...scanned.idents, ...scanned.puncts, ...scanned.strings].some(token => token.pos >= last)) return [decl];
  const statements = [];
  let start = 0;
  for (const cut of cuts) {
    const piece = text.slice(start, cut);
    const body = piece.trimStart();
    const offset = start + piece.length - body.length;
    start = cut;
    // Analysis text has its types stripped already, so each statement splits as JavaScript.
    const split = splitDeclarations(body, 'statement.mjs');
    const [statement] = split.ok ? split.declarations : [];
    if (!statement || split.declarations.length !== 1 || statement.analysisText !== body
      || !['import', 'reexport'].includes(statement.kind) || !statement.binds_complete || statement.name.endsWith(' ?')) return [decl];
    statements.push({ ...statement, start_line: decl.start_line, end_line: decl.end_line, start_offset: (decl.start_offset ?? 0) + offset });
  }
  return statements;
}

/** Closed set of recognized JS/TS test-runner module specifiers. */
// governs: B-08bf4e79, B-3a4c8236, B-f73707b0
export const TEST_RUNNER_SPECIFIERS = Object.freeze(['node:test', 'test', 'vitest', '@jest/globals', 'bun:test']);

/** Static import declaration names matching recognized JS/TS test runners. */
// governs: B-08bf4e79, B-3a4c8236, B-f73707b0
export const TEST_RUNNER_IMPORTS = Object.freeze(TEST_RUNNER_SPECIFIERS.map(specifier => `import ${specifier}`));

/** Use explicit runner imports when present; known local bindings are never runner globals. */
// governs: B-08bf4e79, B-3a4c8236, B-f73707b0
export function registrationNames(declarations) {
  declarations = declarations.flatMap(importStatements);
  const family = ['test', 'it', 'describe', 'suite'];
  const imports = declarations.filter(decl => decl.kind === 'import' && TEST_RUNNER_IMPORTS.includes(decl.name));
  const importedNames = imports.flatMap(decl => (decl.entries ?? [])
    .filter(entry => family.includes(entry.imported) && entry.local === entry.imported || entry.imported === 'default' && entry.local === 'test')
    .map(entry => entry.local));
  if (importedNames.length || imports.some(decl => ['import node:test', 'import test'].includes(decl.name))) {
    return new Set(importedNames);
  }
  const local = new Set(declarations.flatMap(decl => decl.binds ?? []));
  return new Set(family.filter(name => !local.has(name)));
}


// Linking owns module/export slots and lexical lookup, independently of execution.
// governs: B-08bf4e79, B-a3669d30
export class RegistrationModules {
  // governs: B-08bf4e79, B-a3669d30
  constructor(sources, externals, moduleURL, context, nativeNamespace, externalMember, diagnose) {
    this.sources = sources; this.externals = externals; this.moduleURL = moduleURL;
    this.context = context; this.nativeNamespace = nativeNamespace; this.externalMember = externalMember;
    this.diagnose = diagnose; this.modules = new Map();
  }
  // governs: B-08bf4e79, B-a3669d30
  moduleTarget(module, specifier) { return specifier.startsWith('.') ? posix.normalize(posix.join(posix.dirname(module), specifier)) : isBuiltin(specifier) ? (specifier.startsWith('node:') ? specifier : 'node:' + specifier) : specifier; }
  // governs: B-08bf4e79
  build(module) {
    const {sources, modules, diagnose} = this;
    if (modules.has(module)) return modules.get(module);
    const source = sources.get(module);
    if (typeof source !== 'string') { diagnose(module, [], [0, 0], 'module source identity'); return null; }
    const record = { module, source, scope: new Map(), exports: new Map(), edges: [], nodes: [] };
    record.namespace = originValue('namespace', { record, identity: module });
    modules.set(module, record);
    const split = splitDeclarations(source, module);
    if (!split.ok) { diagnose(module, [], [0, source.length], `split: ${split.reason}`); return record; }
    record.registrationNames = registrationNames(split.declarations);
    const lines = source.split('\n');
    for (const decl of split.declarations.flatMap(importStatements)) {
      const offset = lines.slice(0, decl.start_line - 1).reduce((n, line) => n + line.length + 1, 0) + (decl.start_offset ?? 0);
      const span = [offset, offset + decl.analysisText.length];
      try {
        const tokens = sourceTokens(decl.analysisText).map(t => ({ ...t, pos: t.pos + offset, end: t.end + offset }));
        if (['import', 'reexport'].includes(decl.kind)) {
          if (!decl.binds_complete || decl.name.endsWith(' ?')) throw new Error('complete static module identity');
          const dependency = this.moduleTarget(module, decl.name.replace(/^(?:import|reexport) /, ''));
          record.edges.push(dependency);
          if (decl.kind === 'import') for (const entry of decl.entries) {
            record.scope.set(entry.local, { type: 'import', module: dependency, slot: entry.imported, id: bindingIdentity(module, 'module', entry.local, span), span });
          } else {
            if (tokens[1]?.value === '*' && tokens[2]?.value === 'as' && tokens[3]?.type === 'id'
              && tokens[4]?.value === 'from' && tokens[5]?.type === 'string'
              && tokens.slice(6).every(t => t.value === ';')) {
              record.exports.set(tokens[3].value, { type: 'import', module: dependency, slot: '*', span });
            } else for (const entry of exportList(tokens)) record.exports.set(entry.exported, { type: 'import', module: dependency, slot: entry.imported, span });
          }
          continue;
        }
        if (decl.kind === 'exports') {
          if (!decl.binds_complete) throw new Error('complete local export identity');
          for (const entry of exportList(tokens)) record.exports.set(entry.exported, { type: 'local', name: entry.imported, span });
          continue;
        }
        const parser = new IdentityParser(tokens);
        const exported = parser.take('export');
        const defaulted = exported && parser.take('default');
        let nodes;
        if (defaulted && ['async', 'function'].includes(parser.tokens[parser.at]?.value)) {
          const fn = parser.callable();
          parser.take(';');
          if (parser.at !== tokens.length) throw new Error('default function boundary');
          const name = fn.name ?? '<default>';
          nodes = [{ type: 'binding', name, init: fn, hoisted: true, span: fn.span }];
          record.exports.set('default', { type: 'local', name, span });
        } else {
          if (defaulted) { const init = parser.expression(); parser.take(';'); if (parser.at !== tokens.length) throw new Error('default expression boundary'); nodes = [{type:'binding', name:'<default>', init, span:init.span}]; }
          else nodes = parser.statements();
          if (exported) for (const node of nodes) {
            if (node.type !== 'binding') throw new Error('direct export identity');
            record.exports.set(defaulted ? 'default' : node.name, { type: 'local', name: node.name, span: node.span });
          }
        }
        record.nodes.push(...nodes);
      } catch (error) { diagnose(module, [], span, error.message); }
    }
    return record;
  }
  // governs: B-08bf4e79, B-a3669d30
  resolve(record, scope, name, chain, span, seen = new Set()) {
    const {context, moduleURL, externals, nativeNamespace, externalMember, diagnose} = this;
    const binding = lexicalCell(scope, name);
    if (!binding) {
      if (record.registrationNames.has(name) && ['test', 'it'].includes(name)) return originValue('registration', { identity: `bare:${name}` });
      if (name === 'Function' || name === 'eval') return originValue('evaluator', { identity: name });
      if (name === 'process') return nativeNamespace('node:process');
      const global = context.lookup(name);
      if (global) return global;
      if (name === 'import') return originValue('record', {properties:new Map([['meta',originValue('record',{properties:new Map([['url',moduleURL(record.module) ? primitive(moduleURL(record.module)) : scalar('text')]])})]])});
      if (['undefined', 'null', 'true', 'false'].includes(name)) return primitive({ undefined: undefined, null: null, true: true, false: false }[name]);
      if (['Object', 'Reflect', 'String', 'Number', 'Boolean', 'Set', 'Map', 'WeakMap', 'Array', 'Date', 'JSON', 'Math', 'Promise', 'Buffer', 'Error', 'TypeError', 'parseInt', 'parseFloat', 'RegExp', 'Uint32Array', 'URL','encodeURIComponent','decodeURIComponent','setTimeout','clearTimeout','console'].includes(name)) return builtin(name);
      diagnose(record.module, chain, span, `lexical binding ${name}`);
      return originValue('Unknown');
    }
    if (binding.type === 'cell') return binding.value;
    if (binding.type === 'uninitialized') return originValue('abrupt');
    if (binding.kind) return binding;
    if (seen.has(binding)) { diagnose(record.module, chain, span, 'cyclic export/alias identity'); return originValue('Unknown'); }
    seen.add(binding);
    if (binding.type === 'local') return this.resolve(record, scope, binding.name, chain, span, seen);
    if (binding.type === 'import') {
      if (binding.module === 'node:test' && ['default', 'test', 'it','describe','suite'].includes(binding.slot)) return originValue('registration', { identity: `${binding.module}:${binding.slot}` });
      if(binding.module==='node:test' && ['after','before','beforeEach','afterEach'].includes(binding.slot)) return builtin('test.'+binding.slot);
      if (externals.has(binding.module)) return externals.get(binding.module).get(binding.slot) ?? originValue('Unknown');
      if (binding.module.startsWith('node:') && binding.module !== 'node:test') {
        return ['default', '*'].includes(binding.slot) ? nativeNamespace(binding.module) : externalMember(binding.module, binding.slot);
      }
      const dependency = this.build(binding.module);
      if (!dependency) return originValue('Unknown');
      if (binding.slot === '*') return dependency.namespace;
      const slot = dependency.exports.get(binding.slot);
      if (!slot) { diagnose(record.module, chain, span, `export slot ${binding.module}:${binding.slot}`); return originValue('Unknown'); }
      const next = new Map(dependency.scope);
      next.set('<slot>', slot);
      return this.resolve(dependency, next, '<slot>', chain, span, seen);
    }
    diagnose(record.module, chain, span, 'uninitialized lexical binding');
    return originValue('Unknown');
  }










}

// Value syntax is not lexical binding syntax. Preserve an unknown initializer
// without losing its binding, sibling declarations or captured mutations.
// governs: B-08bf4e79, B-f73707b0
function registrationLexicalInitializer(tokens, start, groups) {
  const parser=new IdentityParser(tokens, start);
  try {
    const value=parser.expression(2);
    if(tokens[start]?.value!=='class' && registrationUnknownClassTransfer(value)) throw new Error('nested class identity transfer');
    if(tokens[parser.at]?.type==='template') throw new Error('tagged template initializer');
    return {value, end:parser.at};
  }
  catch(error) {
    let end=start;
    while(end<tokens.length) {
      const token=tokens[end];
      if(token.type==='punct' && [',',';',')','}'].includes(token.value)
        || token.type==='id' && ['in','of'].includes(token.value)) break;
      end=(groups.get(end) ?? end)+1;
    }
    // Unsupported class expressions still lack a closed value/scope transfer.
    // Their nested identity must retain the existing metadata refusal.
    for(let i=start;i<end;i+=1) if(tokens[i].type==='id' && tokens[i].value==='class') throw error;
    return {value:{type:'unknown'},end};
  }
}

// Deferred callable bodies have their own lexical pass. Do not expand an
// unsupported class value into proof for a surrounding container or operator.
// governs: B-08bf4e79, B-f73707b0
function registrationUnknownClassTransfer(value) {
  if(!value || typeof value!=='object' || value.type==='function') return false;
  if(value.type==='unknown' && ['named class expression transfer','class static initialization effects'].includes(value.missing)) return true;
  return Object.values(value).some(registrationUnknownClassTransfer);
}

// Literal fields and proven namespace exports are the only known extractions.
// governs: B-08bf4e79, B-f73707b0
function registrationLexicalField(scopes, value, entry) {
  if(entry.rest) return {type:'unknown'};
  value=scopes.initializer(value);
  if(value.type==='object' && value.entries.every(item=>!item.spread && !item.computed && !item.accessor))
    return [...value.entries].reverse().find(item=>item.key===entry.key)?.value ?? {type:'literal',value:undefined};
  return scopes.origin(value)==='namespace'
    ? {type:'member',receiver:value,key:{value:entry.key}} : {type:'unknown'};
}

// Fork cycle tracking so a shared alias in one branch cannot poison its sibling.
// governs: B-08bf4e79, B-3a4c8236, B-f73707b0
function registrationCompositeOrigin(scopes, node, seen) {
  if(node.type==='conditional') {
    const yes=scopes.origin(node.yes,new Set(seen));
    return yes===scopes.origin(node.no,new Set(seen)) ? yes : 'unknown';
  }
  const receiver=scopes.origin(node.receiver,seen);
  const members = { namespace: ['default','test','it','describe','suite'], context: ['test'], registration: ['only','skip','todo'] };
  const key = node.key.expression?.type === 'literal' ? node.key.expression.value : node.key.value;
  return members[receiver]?.includes(key) ? 'registration' : 'unknown';
}

// Resolve only literal expression transfers, without evaluating inspected code
// or treating an unknown member, accessor or spread as a callable identity.
// governs: B-f73707b0, B-3a4c8236, B-08bf4e79
function registrationCallableValue(node) {
  if (!node) return null;
  if (node.type === 'optional-callee') return registrationCallableValue(node.value);
  if (node.type === 'binary' && node.operator === ',') return registrationCallableValue(node.right);
  if (node.type !== 'member') return ['function', 'object', 'array'].includes(node.type) ? node : null;
  const receiver = registrationCallableValue(node.receiver);
  const key = node.key.expression ? node.key.expression.type === 'literal' ? node.key.expression.value : null : node.key.value;
  if (key === null || key === undefined) return null;
  if (receiver?.type === 'object' && receiver.entries.every(entry => !entry.spread && !entry.computed && !entry.accessor))
    return registrationCallableValue([...receiver.entries].reverse().find(entry => String(entry.key) === String(key))?.value);
  if (receiver?.type === 'array' && receiver.elements.every(entry => entry.type !== 'spread') && /^(0|[1-9]\d*)$/.test(String(key)))
    return registrationCallableValue(receiver.elements[Number(key)]);
  return null;
}

// A call's callee/receiver chain can expose the literal function it invokes.
// Arguments and function bodies do not transfer their callable to that chain.
// governs: B-f73707b0, B-3a4c8236, B-08bf4e79
function registrationInvokesCallable(node, fn) {
  while (node) {
    if (node.type === 'call') {
      const callee = registrationCallableValue(node.callee);
      if (callee?.type === 'function' && !callee.generator && callee.span[0] === fn.span[0] && callee.span[1] === fn.span[1]) return true;
      node = node.callee;
    } else if (node.type === 'member') node = node.receiver;
    else if (node.type === 'optional-callee') node = node.value;
    else return false;
  }
  return false;
}

// A call argument or computed access is not a transparent expression group.
// governs: B-f73707b0, B-3a4c8236, B-08bf4e79
function registrationExpressionGroup(tokens, open) {
  const before = tokens[open - 1];
  return !(before?.type === 'id' && (!['await', 'return', 'throw', 'void', 'typeof', 'delete', 'yield'].includes(before.value) ||
    ['.', '?.'].includes(tokens[open - 2]?.value)) ||
    ['string', 'number', 'template'].includes(before?.type) || [')', ']', '.', '?.'].includes(before?.value));
}

// Opaque enclosing expressions supply no execution identity. Independently
// proven direct invocations remain recognized by the caller's syntactic check.
// governs: B-f73707b0, B-3a4c8236, B-08bf4e79
function registrationEnclosingInvocation(tokens, groups, fn) {
  for (const [open, close] of groups) {
    if (tokens[open].pos > fn.span[0] || tokens[close].end < fn.span[1] || !registrationExpressionGroup(tokens, open)) continue;
    try {
      if (registrationInvokesCallable(new IdentityParser(tokens, open).expression(2), fn)) return true;
    } catch {
      // Unknown syntax retains the callable's deferred classification.
    }
  }
  return false;
}

// Async callables have one source heading for parsing, matching and bindings.
// governs: B-f73707b0, B-3a4c8236, B-08bf4e79
function registrationCallableStart(tokens, index) {
  return tokens[index - 1]?.value === 'async' ? index - 1 : index;
}

// Recover a closed receiver chain, including grouping, without treating a
// member's final spelling as an independent imported binding.
// governs: B-08bf4e79, B-3a4c8236, B-f73707b0
function registrationCallbackCallee(tokens, open, closes) {
  for (let start = open - 1; start >= 0; start -= 1) {
    start = closes.get(start) ?? start;
    if ([';', '{', '}'].includes(tokens[start].value)) break;
    if (['.', '?.'].includes(tokens[start - 1]?.value)) continue;
    if (tokens[start].value === '(' && !registrationExpressionGroup(tokens, start)) continue;
    const parser = new IdentityParser(tokens.slice(start, open));
    try {
      const node = parser.expression();
      if (parser.at === parser.tokens.length && ['reference', 'member'].includes(node.type)) return node;
    } catch {
      // An incomplete suffix supplies no identity; try its enclosing receiver.
    }
  }
  return null;
}

// Lexical scopes retain declaration identity independently of value execution.
// governs: B-08bf4e79, B-3a4c8236
class RegistrationLexicalScopes {
  // governs: B-08bf4e79, B-3a4c8236
  constructor(text, names, namespaces = new Set()) {
    this.names = new Map([...namespaces].map(name => [name, 'namespace']).concat([...names].map(name => [name, 'registration'])));
    this.tokens = sourceTokens(text);
    this.scopes = [{start:0, end:text.length, function:true, bindings:new Map()}];
    this.nonReferences = new Set();
    this.initializers = [];
    this.construct(text, this.tokens);
    this.mutations();
    for(const [pattern,value,scope] of this.initializers) this.initialize(pattern,value,scope);
    this.tokens = null; this.groups = null; this.functions = null; this.classes = null; this.initializers = null;
  }
  // Each interpolation is an expression token context, sharing its enclosing
  // lexical environments. Keep template tokens intact for expression parsing.
  // governs: B-08bf4e79, B-3a4c8236
  construct(text, tokens) {
    const enclosing = {tokens:this.tokens, groups:this.groups, functions:this.functions, classes:this.classes};
    this.tokens = tokens;
    this.groups = this.delimiters();
    this.functions = new Map();
    this.classes = new Map();
    this.callables();
    this.callableBodies();
    this.classScopes(text);
    this.iterations();
    this.parameters();
    for (const token of tokens) {
      if (token.type !== 'template') continue;
      for (const part of token.parts) {
        if (!part.tokens?.length) continue;
        // Parentheses mark expression context without adding a lexical scope.
        this.construct(text, [
          {type:'punct', value:'(', pos:part.tokens[0].pos-1, end:part.tokens[0].pos},
          ...part.tokens,
          {type:'punct', value:')', pos:part.tokens.at(-1).end, end:part.tokens.at(-1).end+1},
        ]);
      }
    }
    this.declarations(text);
    if (enclosing.groups) Object.assign(this, enclosing);
  }
  // governs: B-08bf4e79
  delimiters(tokens = this.tokens) {
    const groups = new Map(), stack = [];
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      if (token.type !== 'punct') continue;
      if (['(', '[', '{'].includes(token.value)) stack.push(index);
      if (![')', ']', '}'].includes(token.value)) continue;
      const open = stack.pop();
      if (tokens[open]?.value !== {')':'(', ']':'[', '}':'{'}[token.value]) throw new Error('lexical scope boundary');
      groups.set(open, index);
    }
    if (stack.length) throw new Error('lexical scope boundary');
    return groups;
  }
  // governs: B-08bf4e79
  scopeAt(position, varOnly = false) {
    return this.visible(position).find(scope => !varOnly || scope.function || scope.staticBlock);
  }
  // governs: B-08bf4e79
  visible(position) {
    return this.scopes.filter(scope => scope.start <= position && position < scope.end)
      .sort((a,b) => (a.end-a.start)-(b.end-b.start));
  }
  // governs: B-08bf4e79, B-3a4c8236
  bind(pattern, scope, mutation = false) {
    if (!pattern) return;
    switch (pattern.type) {
      case 'name': {
        if (mutation) {
          const cell = this.bindingAt(pattern.name, pattern.span[0]);
          if (cell && cell.declarationAt !== pattern.span[0]) cell.mutated = true;
        } else scope.bindings.set(pattern.name, {type:'local', span:pattern.span, declarationAt:pattern.span?.[0]});
        break;
      }
      case 'rest': case 'default': this.bind(pattern.target, scope, mutation); break;
      case 'object-pattern': for (const entry of pattern.entries) this.bind(entry.target, scope, mutation); break;
      case 'array-pattern': for (const entry of pattern.entries) this.bind(entry, scope, mutation); break;
      default: throw new Error('lexical binding pattern');
    }
  }
  // governs: B-08bf4e79
  formals(params, scope) {
    const parser = new IdentityParser(params);
    while (parser.at < params.length) {
      this.bind(parser.pattern(), scope);
      if (!parser.take(',') && parser.at !== params.length) throw new Error('lexical formal boundary');
    }
  }
  // governs: B-08bf4e79, B-f73707b0, B-3a4c8236
  callables() {
    const {tokens, groups, scopes, functions} = this;
    const closes = new Map([...groups].map(([open, close]) => [close, open]));
    for (let index=0; index<tokens.length; index++) {
      const token=tokens[index];
      if (!['id','punct'].includes(token.type)) continue;
      const arrow=token.type==='id' && tokens[index+1]?.value==='=>' || token.value==='(' && tokens[groups.get(index)+1]?.value==='=>';
      if (token.value==='function' || arrow) {
        const fn=new IdentityParser(tokens, registrationCallableStart(tokens,index)).callable();
        if (!fn) throw new Error('lexical callable boundary');
        const scope={start:fn.span[0], end:fn.span[1], function:true, immediate:this.immediatelyInvoked(fn, index), bindings:new Map()};
        this.formals(fn.params, scope);
        let parentOpen = -1;
        let bestPos = -1;
        for (const [open, close] of groups) {
          const openPos = tokens[open].pos;
          if (openPos < fn.span[0] && fn.span[1] < tokens[close].end && openPos > bestPos) {
            bestPos = openPos;
            parentOpen = open;
          }
        }
        const root = parentOpen !== -1 && tokens[parentOpen]?.value==='(' ? registrationCallbackCallee(tokens, parentOpen, closes) : null;
        if (root && fn.params[0]?.type==='id') {
          const formal = scope.bindings.get(fn.params[0].value);
          if (formal) formal.contextRoot = root;
        }
        if (fn.name) scope.bindings.set(fn.name,{type:'local',span:fn.span,init:{type:'function'}});
        scopes.push(scope); functions.set(index,fn);
      }
      if(token.value==='{') scopes.push({start:token.pos,end:tokens[groups.get(index)].end,function:false,bindings:new Map()});
    }
  }
  // Transparent grouping and closed literal expressions expose invocation.
  // Calling a generator creates an iterator without executing its body.
  // governs: B-f73707b0, B-3a4c8236, B-08bf4e79
  immediatelyInvoked(fn, index) {
    if (fn.generator) return false;
    const {tokens, groups} = this;
    let first = registrationCallableStart(tokens, index);
    let last = index;
    while (last < tokens.length && tokens[last].end !== fn.span[1]) last += 1;
    if (last >= tokens.length) last = -1;
    while (tokens[first - 1]?.value === '(' && groups.get(first - 1) === last + 1) {
      if (!registrationExpressionGroup(tokens, first - 1)) break;
      first -= 1; last += 1;
    }
    return tokens[last + 1]?.value === '(' ||
      (tokens[last + 1]?.value === '?.' && tokens[last + 2]?.value === '(') ||
      registrationEnclosingInvocation(tokens, groups, fn);
  }
  // Body var declarations cannot reach the parameter environment. Reuse the
  // body's brace scope so nested blocks still hoist to the correct callable.
  // governs: B-08bf4e79, B-3a4c8236, B-f73707b0
  callableBodies() {
    const scopeByStartEnd = new Map();
    const blockScopeByEnd = new Map();
    for (const scope of this.scopes) {
      if (scope.function) scopeByStartEnd.set(`${scope.start}:${scope.end}`, scope);
      else if (!blockScopeByEnd.has(scope.end)) blockScopeByEnd.set(scope.end, scope);
    }
    for (const fn of this.functions.values()) {
      if (!fn.body) continue;
      const body = blockScopeByEnd.get(fn.span[1]);
      if (!body) throw new Error('lexical callable body');
      body.function = true;
      body.immediate = scopeByStartEnd.get(`${fn.span[0]}:${fn.span[1]}`)?.immediate;
    }
  }
  // governs: B-08bf4e79
  iterations() {
    const {tokens,groups,scopes}=this;
    for(let index=0; index<tokens.length; index++) {
      if(tokens[index].type!=='id' || tokens[index].value!=='for') continue;
      const open=index+(tokens[index+1]?.value==='await' ? 2 : 1);
      if(tokens[open]?.value!=='(') continue;
      const body=new IdentityParser(tokens, groups.get(open)+1).statement();
      if(!body || body.type==='unknown') throw new Error('lexical iteration body');
      scopes.push({start:tokens[index].pos,end:body.span[1],function:false,bindings:new Map()});
    }
  }
  // Expression self-names stay local. Only a declaration also reserves its
  // name in the surrounding lexical scope, for both functions and classes.
  // Unknown heading contexts cannot supply a registration identity.
  // governs: B-08bf4e79, B-3a4c8236
  lexicalDeclaration(index, text) {
    const expressions = new Set(['=', '(', '[', ',', ':', 'return', 'throw', 'yield', 'await', '=>', '?', '+', '-', '*', '/', '%', '**', '&&', '||', '??', '!', '~', 'new', 'typeof', 'void', 'delete', 'extends', 'in', 'of', 'instanceof', '<', '>', '<=', '>=', '==', '!=', '===', '!==', '&', '|', '^', '<<', '>>', '>>>', '...', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '??=', '||=', '&&=']);
    const token = this.tokens[index], previous = this.tokens[index - 1];
    if (expressions.has(previous?.value)) return false;
    if (!previous || ['{', '}', ';', 'export', 'default'].includes(previous.value)) return true;
    if (/\n/.test(text.slice(previous.end, token.pos))
      && (['id', 'string', 'number', 'regex', 'template'].includes(previous.type) || [')', ']'].includes(previous.value))) return true;
    throw new Error('unsupported lexical declaration context');
  }
  // governs: B-08bf4e79, B-3a4c8236
  classScope(index) {
    const token = this.tokens[index];
    const parser = new IdentityParser(this.tokens, index + 1);
    const name = parser.tokens[parser.at]?.type === 'id' && parser.tokens[parser.at].value !== 'extends' ? parser.tokens[parser.at++] : null;
    if (parser.take('extends')) parser.expression(15);
    const body = parser.group('{', '}');
    const bodyScope = this.scopes.find(scope => scope.start === body.span[0] && !scope.function);
    if (bodyScope) bodyScope.classBody = true;
    this.staticBlocks(body);
    const binding = {type:'local', span:[token.pos, body.span[1]], init:{type:'class'}};
    const scope = {start:token.pos, end:body.span[1], function:false, bindings:new Map()};
    if (name) scope.bindings.set(name.value, binding);
    return {scope, name:name?.value, binding};
  }
  // Static initialization owns var declarations, including in nested braces.
  // Skip member groups so an object key or method spelling cannot own a block.
  // governs: B-08bf4e79, B-3a4c8236
  staticBlocks(body) {
    const {tokens, groups} = this;
    const start = tokens.findIndex(token => token.pos === body.span[0]);
    for (let index = start + 1; index < groups.get(start); index++) {
      const token = tokens[index];
      if (token.type !== 'punct' || !groups.has(index)) continue;
      if (token.value === '{' && tokens[index - 1]?.type === 'id' && tokens[index - 1].value === 'static') {
        const scope = this.scopes.find(scope => scope.start === token.pos && !scope.function);
        if (!scope) throw new Error('lexical static block boundary');
        scope.staticBlock = true;
      }
      index = groups.get(index);
    }
  }
  // governs: B-08bf4e79, B-3a4c8236
  classScopes(text) {
    for (let index = 0; index < this.tokens.length; index++) {
      const token = this.tokens[index], previous = this.tokens[index - 1];
      if (token.type !== 'id' || token.value !== 'class' || ['.', '?.'].includes(previous?.value)) continue;
      if (['(', ':'].includes(this.tokens[index + 1]?.value)) continue; // member/key spelling
      const {scope, name, binding} = this.classScope(index);
      if (name && this.lexicalDeclaration(index, text)) this.classes.set(index, {name, binding});
      this.scopes.push(scope);
    }
  }
  // Methods have separate parameter and body environments; catch bindings
  // remain block bindings and cannot capture function-scoped var declarations.
  // governs: B-08bf4e79
  parameters() {
    const {tokens,groups,scopes,functions}=this;
    const blockByStart = new Map();
    for (const scope of scopes) {
      if (!scope.function && !blockByStart.has(scope.start)) blockByStart.set(scope.start, scope);
    }
    for(const [open,close] of groups) {
      if(tokens[open].value!=='(' || tokens[close+1]?.value!=='{') continue;
      const previous=tokens[open-1]?.value;
      if(['if','while','for','switch','with'].includes(previous)) continue;
      if(previous==='await' && tokens[open-2]?.value==='for') continue;
      const bodyEnd = tokens[groups.get(close+1)]?.end;
      let hasFn = false;
      for (const fn of functions.values()) {
        if (fn.span[0]<=tokens[open].pos && fn.span[1]===bodyEnd) { hasFn = true; break; }
      }
      if (hasFn) continue;
      const body=blockByStart.get(tokens[close+1].pos);
      if(!body || body.function) throw new Error('lexical parameter body');
      if(body.classBody) continue;
      body.function=previous!=='catch';
      if (body.function) body.immediate=this.immediatelyInvoked({span:[tokens[open-1].pos,body.end]},open-1);
      const scope = {start:tokens[open].pos,end:body.end,function:false,bindings:new Map()};
      scopes.push(scope);
      this.formals(tokens.slice(open+1,close),scope);
      this.nonReferences.add(tokens[open-1]?.pos);
    }
  }
  // governs: B-08bf4e79, B-f73707b0
  declaration(index) {
    const {tokens,groups}=this, token=tokens[index];
    let start=index+1;
    while(start<tokens.length) {
      const endPattern=['{','['].includes(tokens[start]?.value) ? groups.get(start)+1 : start+1;
      const parser=new IdentityParser(tokens.slice(start,endPattern));
      const pattern=parser.pattern(), scope=this.scopeAt(token.pos,token.value==='var');
      this.bind(pattern,scope);
      if(parser.at!==parser.tokens.length) throw new Error('lexical declaration boundary');
      let end=endPattern;
      if(tokens[endPattern]?.value==='=') {
        const initializer=registrationLexicalInitializer(tokens,endPattern+1,groups);
        this.initializers.push([pattern,initializer.value,scope]);
        end=initializer.end;
      }
      if(tokens[end]?.value!==',') break;
      start=end+1;
    }
  }
  // Hoisting reserves bindings before any source call is classified, including
  // TDZ declarations and var declarations inside descendant blocks.
  // governs: B-08bf4e79, B-3a4c8236
  declarations(text) {
    const {tokens,functions}=this;
    for(let index=0;index<tokens.length;index++) {
      const token=tokens[index];
      if(token.type!=='id') continue;
      if(token.value==='with' && tokens[index+1]?.value==='(') throw new Error('unsupported dynamic lexical scope');
      const fn=functions.get(index);
      const heading=registrationCallableStart(tokens,index);
      if(fn?.name && this.lexicalDeclaration(heading, text))
        this.scopeAt(Math.max(0,tokens[heading].pos-1)).bindings.set(fn.name,{type:'local',span:fn.span,init:{type:'function'}});
      if(['const','let','var'].includes(token.value) && !['.', '?.'].includes(tokens[index-1]?.value) && tokens[index+1]?.value!==':') this.declaration(index);
      const cls=this.classes.get(index);
      if(cls) this.scopeAt(Math.max(0,token.pos-1)).bindings.set(cls.name,cls.binding);
    }
  }
  // governs: B-08bf4e79, B-3a4c8236
  mutations(tokens = this.tokens) {
    const groups = tokens === this.tokens ? this.groups : this.delimiters(tokens);
    const writes = ['=','+=','-=','*=','/=','%=','**=','<<=','>>=','>>>=','&=','|=','^=','??=','||=','&&=','++','--'];
    // Value execution owns mutation order. A lexical-only lookup cannot assume
    // that an initializer survives a subsequent or captured write.
    for(let index=0;index<tokens.length;index++) {
      const token=tokens[index];
      if (token.type === 'template') for (const part of token.parts) if (part.tokens) this.mutations(part.tokens);
      if (token.value === '(' && (writes.includes(tokens[groups.get(index)+1]?.value) || ['++', '--'].includes(tokens[index-1]?.value))) {
        this.groupedMutation(index, tokens, groups);
      }
      const loopHeader = tokens[index-1]?.value === '(' && (tokens[index-2]?.value === 'for' || tokens[index-2]?.value === 'await' && tokens[index-3]?.value === 'for');
      if (['{', '['].includes(token.value) && (tokens[groups.get(index)+1]?.value === '=' || loopHeader && ['in', 'of'].includes(tokens[groups.get(index)+1]?.value))) {
        // A computed member writes the receiver, not its key binding.
        const previous = tokens[index-1];
        if (token.value === '[' && (previous?.type === 'id' && !['return', 'throw', 'yield', 'await', 'const', 'let', 'var'].includes(previous.value) || [')', ']', '.', '?.'].includes(previous?.value))) continue;
        const parser = new IdentityParser(tokens.slice(index, groups.get(index)+1));
        this.bind(parser.pattern(), null, true);
      }
      if(token.type!=='id' || ['.','?.'].includes(tokens[index-1]?.value)) continue;
      if(!writes.includes(tokens[index+1]?.value)
        && !(loopHeader && ['in', 'of'].includes(tokens[index+1]?.value))
        && !(['++','--'].includes(tokens[index-1]?.value) && !['.', '?.', '['].includes(tokens[index+1]?.value))) continue;
      this.bind({type:'name', name:token.value, span:[token.pos,token.end]}, null, true);
    }
  }
  // governs: B-08bf4e79, B-3a4c8236
  groupedMutation(index, tokens, groups) {
    const parser = new IdentityParser(tokens.slice(index+1, groups.get(index)));
    const target = parser.expression();
    if (parser.at !== parser.tokens.length) throw new Error('lexical assignment target boundary');
    if (target.type === 'reference') this.bind({type:'name', name:target.name, span:target.span}, null, true);
    else if (target.type !== 'member') throw new Error('unsupported lexical assignment target');
  }
  // governs: B-08bf4e79, B-3a4c8236
  bindingAt(name,position) {
    let bestSpan = Infinity;
    let bestCell = null;
    for(const scope of this.scopes) {
      if(scope.start > position || position >= scope.end) continue;
      const span = scope.end - scope.start;
      if(span >= bestSpan) continue;
      const cell = lexicalCell(scope.bindings, name);
      if(cell) { bestSpan = span; bestCell = cell; }
    }
    return bestCell;
  }
  // Follow only proven local containers, preserving lexical scope and the
  // existing unknown result for mutations, cycles and uninitialized bindings.
  // governs: B-08bf4e79, B-f73707b0
  initializer(value, seen = new Set()) {
    if(value?.type!=='reference') return value ?? {type:'unknown'};
    const cell=this.bindingAt(value.name,value.span[0]);
    if(!cell) return value;
    if(cell.mutated || seen.has(cell)) return {type:'unknown'};
    seen.add(cell);
    return this.initializer(cell.init,seen);
  }
  // A closed extraction distinguishes absence from uncertainty. Only proven
  // undefined executes the fallback; unknown extraction supplies no identity.
  // governs: B-08bf4e79, B-f73707b0
  initialize(pattern,value,scope) {
    if(!pattern) return;
    if(pattern.type==='name') scope.bindings.get(pattern.name).init=value;
    else if(pattern.type==='object-pattern') for(const entry of pattern.entries) {
      this.initialize(entry.target,registrationLexicalField(this,value,entry),scope);
    }
    else if(pattern.type==='array-pattern') {
      value=this.initializer(value);
      pattern.entries.forEach((entry,index)=>this.initialize(entry,value.type==='array' && value.elements.every(item=>item.type!=='spread') ? value.elements[index] ?? {type:'literal',value:undefined} : {type:'unknown'},scope));
    }
    else if(pattern.type==='rest') this.initialize(pattern.target,value,scope);
    else if(pattern.type==='default') {
      const origin=this.origin(value);
      this.initialize(pattern.target,origin==='undefined' ? pattern.value : origin==='unknown' ? {type:'unknown'} : value,scope);
    }
    else throw new Error('lexical initializer pattern');
  }
  // Preserve a proven local alias of the runner, including bound context methods.
  // Other local declarations remain lexical helpers, never imported by spelling.
  // governs: B-08bf4e79, B-3a4c8236, B-f73707b0
  origin(node, seen=new Set()) {
    if(!node) return 'unknown';
    if(node.type==='reference') {
      const cell=this.bindingAt(node.name,node.span[0]);
      if(!cell) return this.names.get(node.name) ?? (node.name==='undefined' ? 'undefined' : 'unknown');
      if(cell.mutated) return 'unknown';
      if(seen.has(cell)) return 'unknown';
      seen.add(cell);
      if(cell.contextRoot && this.origin(cell.contextRoot,seen)==='registration') return 'context';
      return this.origin(cell.init,seen);
    }
    if(['member','conditional'].includes(node.type)) return registrationCompositeOrigin(this,node,seen);
    if(node.type==='call' && node.callee.type==='member' && node.callee.key.value==='bind') return this.origin(node.callee.receiver,seen);
    if(node.type==='literal' && node.value===undefined || node.type==='unary' && node.operator==='void' && this.origin(node.value,seen)!=='unknown') return 'undefined';
    return ['function','literal','object','array','class','regex','template'].includes(node.type) ? 'local' : 'unknown';
  }
}

// governs: B-08bf4e79, B-3a4c8236, B-f73707b0
function registrationReferenceOrigin(scopes, name, position, seen = new Set()) {
  return scopes.origin({type:'reference',name,span:[position]},seen);
}

/** Unknown syntax supplies no binding authority and invalidates source ownership. */
// governs: B-08bf4e79, B-3a4c8236
export function registrationLexicalBindings(text, names, namespaces = new Set()) {
  let scopes, reason=null;
  try { scopes=new RegistrationLexicalScopes(text,names,namespaces); }
  catch(error) { reason=error.message; }
  return registrationBindingAnalysis(scopes, reason, names, namespaces);
}

// governs: B-08bf4e79, B-3a4c8236, B-f73707b0
function registrationBindingAnalysis(scopes, reason, names, namespaces) {
  const analysis = {ok:reason===null, reason,
    deferred: scopes ? scopes.scopes.slice(1).filter(scope => (scope.function && !scope.immediate) || scope.classBody)
      .map(scope => [scope.start, scope.end]) : [],
    deferredAt(position) { return analysis.deferred.some(([start, end]) => start <= position && position < end); },
    fork() { return registrationBindingAnalysis(scopes, reason, names, namespaces); },
    eligible(token, previous) {
      return registrationEligible(analysis, scopes, names, namespaces, token, previous);
    },
    origin(token) { return scopes ? registrationReferenceOrigin(scopes,token.name,token.pos) : 'unknown'; }};
  return analysis;
}

// governs: B-08bf4e79, B-3a4c8236, B-f73707b0
function registrationEligible(analysis, scopes, names, namespaces, token, previous) {
  if(!token.name || ['.','function'].includes(previous?.value) || scopes?.nonReferences.has(token.pos)) return false;
  if(!scopes) return names.has(token.name);
  const origin=registrationReferenceOrigin(scopes,token.name,token.pos);
  if(origin==='unknown' && names.has(token.name)) { analysis.ok=false; analysis.reason='unproved lexical registration identity'; }
  return ['registration', 'namespace', 'context'].includes(origin);
}
