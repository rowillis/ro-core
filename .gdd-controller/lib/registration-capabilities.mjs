// Process designer: Rodney Willis
import { isBuiltin } from 'node:module';
import { closingToken } from './registration-demand.mjs';
/** Constructor values can be evaluators regardless of receiver spelling. Only
 * terminal metadata reads/comparisons are ordinary; unknown callable keys refuse.
 * Refuse at capture, so aliases never need guessed downstream identities.
 */
// governs: B-08bf4e79
export function exposesConstructorEvaluator(tokens, declarations) {
  const callables = new Set(declarations.filter(decl => decl.kind === 'function').flatMap(decl => decl.binds));
  tokens.forEach((token, at) => {
    if (!['const', 'let', 'var'].includes(tokens[at - 1]?.name) || tokens[at + 1]?.value !== '=') return;
    if (callableInitializer(tokens, at + 2)) callables.add(token.name);
  });
  // Unknown aliases to a proven callable retain the same closed key boundary.
  let added;
  do {
    added = false;
    tokens.forEach((token, at) => {
      if (['const', 'let', 'var'].includes(tokens[at - 1]?.name) && tokens[at + 1]?.value === '='
        && callables.has(tokens[at + 2]?.name) && tokens[at + 3]?.value === ';' && !callables.has(token.name)) {
        callables.add(token.name); added = true;
      }
    });
  } while (added);
  return tokens.some((token, at) => {
    if (token.name === 'Reflect' && tokens[at - 1]?.value !== '.'
      && !(tokens[at + 1]?.value === ':' && ['{', ','].includes(tokens[at - 1]?.value))) {
      return !ordinaryReflection(tokens, at);
    }
    if (token.name === 'constructor' && ['{', ','].includes(tokens[at - 1]?.value)) {
      const open = tokens.findLastIndex((part, index) => index < at && part.value === '{' && closingToken(tokens, index) > at);
      if (open >= 0 && tokens[closingToken(tokens, open) + 1]?.value === '=') return true;
    }
    if (token.name === 'constructor' && tokens[at - 1]?.value === '.') return !ordinaryConstructorMetadata(tokens, at + 1);
    if (token.value !== '[' || token.literal) return false;
    const close = closingToken(tokens, at);
    if (close < 0) return true;
    const key = tokens.slice(at + 1, close);
    const receiver = tokens[at - 1];
    if (!receiver?.name && !receiver?.literal && ![')', '}', ']'].includes(receiver?.value)) return false;
    if (['return', 'throw', 'yield', 'await', 'in'].includes(receiver?.name)
      || receiver?.name === 'of' && tokens[at - 2]?.name
        && ['const', 'let', 'var', '('].includes(tokens[at - 3]?.value)) return false;
    const constructor = key.some(part => part.literal && part.value === 'constructor');
    const group = receiver?.value === ')' ? tokens.findLastIndex((part, index) => index < at - 1
      && part.value === '(' && closingToken(tokens, index) === at - 1) : -1;
    const body = receiver?.value === '}' ? tokens.findLastIndex((part, index) => index < at - 1
      && part.value === '{' && closingToken(tokens, index) === at - 1) : -1;
    const params = body >= 0 && tokens[body - 1]?.value === ')' ? tokens.findLastIndex((part, index) => index < body - 1
      && part.value === '(' && closingToken(tokens, index) === body - 1) : -1;
    const prototype = group >= 0 && tokens[group - 1]?.name === 'getPrototypeOf'
      && tokens[group - 2]?.value === '.' && ['Object', 'Reflect'].includes(tokens[group - 3]?.name);
    const grouping = group >= 0 && !tokens[group - 1]?.name && ![')', ']'].includes(tokens[group - 1]?.value);
    const callable = callables.has(receiver?.name) || body >= 0 && tokens[body - 1]?.value === '>'
      || params >= 0 && tokens.slice(Math.max(0, params - 3), params).some(part => part.name === 'function')
      || prototype || grouping && callableInitializer(tokens, group + 1);
    if (!constructor && !callable) return false;
    if (key.length === 1 && key[0].literal && ['name', 'length'].includes(key[0].value)) return false;
    return !ordinaryConstructorMetadata(tokens, close + 1);
  });
}

/** Prove function/arrow syntax or a prototype acquisition, never infer a
 * callable from a closing object brace or from an ordinary call result.
 */
// governs: B-08bf4e79
function callableInitializer(tokens, start) {
  while (tokens[start]?.value === '(') {
    const close = closingToken(tokens, start);
    if (close < 0) return false;
    if (tokens[close + 1]?.value === '=' && tokens[close + 2]?.value === '>') return true;
    start++;
  }
  if (tokens[start]?.name === 'async') start++;
  if (tokens[start]?.name === 'function') return true;
  if (['Object', 'Reflect'].includes(tokens[start]?.name) && tokens[start + 1]?.value === '.'
    && tokens[start + 2]?.name === 'getPrototypeOf' && tokens[start + 3]?.value === '(') return true;
  const end = tokens[start]?.value === '(' ? closingToken(tokens, start) + 1 : start + 1;
  return tokens[end]?.value === '=' && tokens[end + 1]?.value === '>';
}

/** Reflection has a closed retrieval grammar. Unknown keys, method aliases
 * and namespace escapes refuse before a constructor can lose its identity.
 */
// governs: B-08bf4e79
function ordinaryReflection(tokens, at) {
  let member = at + 2;
  let open = member + 1;
  if (tokens[at + 1]?.value === '[') {
    if (!tokens[member]?.literal || tokens[member + 1]?.value !== ']') return false;
    open++;
  } else if (tokens[at + 1]?.value !== '.') return false;
  if (tokens[open]?.value !== '(') return false;
  const method = tokens[member]?.value;
  if (['apply', 'construct', 'defineProperty', 'deleteProperty', 'has', 'isExtensible',
    'ownKeys', 'preventExtensions', 'set', 'setPrototypeOf'].includes(method)) return true;
  if (method !== 'get') return false;
  const close = closingToken(tokens, open);
  let comma = open + 1;
  for (; comma < close; comma++) {
    if (tokens[comma].value === ',' && !tokens[comma].literal) break;
    if (['(', '[', '{'].includes(tokens[comma].value) && !tokens[comma].literal) comma = closingToken(tokens, comma);
  }
  if (comma >= close || comma < 0 || comma + 2 !== close || !tokens[comma + 1]?.literal) return false;
  const key = tokens[comma + 1].value;
  if (['name', 'length'].includes(key)) return true;
  return key === 'constructor' && ordinaryConstructorMetadata(tokens, close + 1);
}

// governs: B-08bf4e79
function ordinaryConstructorMetadata(tokens, after) {
  if (tokens[after]?.value === '=' && tokens[after + 1]?.value === '='
    || tokens[after]?.value === '!' && tokens[after + 1]?.value === '=') return true;
  if (tokens[after]?.value !== '.' || !['name', 'length'].includes(tokens[after + 1]?.name)) return false;
  return [';', ',', ')', '=', '!', '}'].includes(tokens[after + 2]?.value);
}

/** Refuse capability exposure at its origin, before aliases or wrappers can hide it.
 * Namespace access has a closed ordinary-member grammar; computed access and
 * namespace escape remain unsupported. Deferred bodies are already masked.
 */
// governs: B-08bf4e79
export function exposesModuleLoader(declarations, tokens, text) {
  const ordinary = new Set(['isBuiltin', 'builtinModules', 'stripTypeScriptTypes', 'syncBuiltinESMExports']);
  const vmOrdinary = new Set(['createContext', 'isContext', 'measureMemory', 'constants']);
  const moduleClauses = declarations.filter(decl => /^(import|reexport) (node:)?(?:module|process|vm)$/.test(decl.name));
  if (moduleClauses.some(decl => decl.kind === 'reexport')) return true;
  const bindings = new Map(moduleClauses.flatMap(decl => (decl.entries ?? []).map(entry =>
    [entry.local, { imported: entry.imported, module: decl.name.replace(/^import (?:node:)?/, '') }])));
  const offsets = [0];
  for (const line of text.split('\n')) offsets.push(offsets.at(-1) + line.length + 1);
  const importRanges = declarations.filter(decl => decl.kind === 'import')
    .map(decl => [offsets[decl.start_line - 1], offsets[decl.end_line]]);
  return tokens.some((token, index) => {
    if (importRanges.some(([start, end]) => token.pos >= start && token.pos < end)) return false;
    // Member names and explicit object keys are not ambient references.
    if (tokens[index - 1]?.value === '.' || (tokens[index + 1]?.value === ':'
      && ['{', ','].includes(tokens[index - 1]?.value))) return false;
    const binding = bindings.get(token.name);
    if (binding?.module === 'process' || ['process', 'global', 'globalThis'].includes(token.name)) {
      if (!binding && (localAmbientBinding(tokens, index) || ordinaryViewFallback(tokens, index))) return false;
      const decl = tokens[index - 1]?.value === '(' && tokens[index - 2]?.name === 'call'
        ? declarations.find(item => token.pos >= offsets[item.start_line - 1] && token.pos < offsets[item.end_line]) : null;
      if ((binding ? ['default', '*'].includes(binding.imported) : token.name === 'process')
        && decl && ordinaryProcessReceiver(tokens.filter(item => item.pos >= offsets[decl.start_line - 1]
          && item.pos < offsets[decl.end_line]), token)) return false;
      return exposesBuiltinLoader(tokens, index, binding?.imported);
    }
    // Ambient CommonJS require may only be used in the literal call grammar
    // below. Refuse its escape before an alias can bypass that grammar.
    if (token.name === 'require' && tokens[index - 1]?.value !== '.') return tokens[index + 1]?.value !== '(';
    const imported = binding?.imported;
    if (!imported) return false;
    const members = binding.module === 'vm' ? vmOrdinary : ordinary;
    if (members.has(imported)) return false;
    if (binding.module === 'vm') {
      const member = ['*', 'default'].includes(imported) && tokens[index + 1]?.value === '.' ? index + 2 : index;
      if ((member === index ? imported : tokens[member]?.name) === 'Script') return !discardedVmCompilation(tokens, member);
    }
    if (!['*', 'default'].includes(imported)) return true;
    return tokens[index + 1]?.value !== '.' || !members.has(tokens[index + 2]?.name);
  });
}

/** Prove a simple binding within its lexical scope, never from a same-name
 * declaration elsewhere. Initializer/default expressions are still scanned.
 */
// governs: B-08bf4e79
function localAmbientBinding(tokens, index) {
  const name = tokens[index].name;
  for (let at = 0; at < tokens.length; at++) {
    if (tokens[at].name === 'function') {
      const open = tokens[at + 1]?.value === '(' ? at + 1 : at + 2;
      if (tokens[open]?.value !== '(') continue;
      const close = closingToken(tokens, open);
      const body = close + 1;
      if (close < 0 || tokens[body]?.value !== '{' || index < open || index > closingToken(tokens, body)) continue;
      for (let param = open + 1; param < close; param++) {
        if (tokens[param].name === name && ['(', ','].includes(tokens[param - 1]?.value)
          && [',', ')', '='].includes(tokens[param + 1]?.value)) return true;
        if (['(', '[', '{'].includes(tokens[param].value)) param = closingToken(tokens, param);
      }
    }
    if (tokens[at].name !== name || !['const', 'let', 'var'].includes(tokens[at - 1]?.name)
      || !['=', ';'].includes(tokens[at + 1]?.value)) continue;
    // var is function-scoped, but accepting only the enclosing block is a
    // conservative subset. References outside that block retain refusal.
    const block = tokens.findLastIndex((token, pos) => pos < at && token.value === '{' && closingToken(tokens, pos) > at);
    if ((block < 0 || index > block && index < closingToken(tokens, block)) && index >= at) return true;
  }
  return false;
}

/** Browser library fallback: the namespace stays local and is only read in
 * conditions or promise resolution through the library's global-name field.
 * No namespace escape, arbitrary key, member chain or callable lookup qualifies.
 */
// governs: B-08bf4e79
function ordinaryViewFallback(tokens, index) {
  if (tokens[index].name !== 'globalThis' || tokens[index + 1]?.value !== ';') return false;
  const before = tokens.slice(index - 8, index);
  if (before.length !== 8 || before[0].name !== 'const' || !before[1].name
    || before.slice(2).map(token => token.value).join(' ') !== '= doc . defaultView | |') return false;
  const capture = index - 7;
  const block = tokens.findLastIndex((token, at) => at < capture && token.value === '{' && closingToken(tokens, at) > capture);
  if (block < 0) return false;
  const end = closingToken(tokens, block);
  return tokens.every((token, at) => {
    if (token.name !== before[1].name || at === capture) return true;
    if (at < index || at >= end || tokens[at - 1]?.value !== '(' || !['if', 'resolve'].includes(tokens[at - 2]?.name)) return false;
    if (tokens.slice(at + 1, at + 7).map(item => item.value).join(' ') !== '[ library . global ] )') return false;
    if (tokens[at - 2].name === 'if') return true;
    if (tokens[at - 3]?.value === '.') return tokens[at - 4]?.name === 'Promise';
    // A helper merely named resolve is not a proven ordinary recipient.
    const executor = tokens.findLastIndex((item, pos) => pos < at && item.value === '{' && closingToken(tokens, pos) > at
      && pos >= 10 && tokens.slice(pos - 10, pos).map(part => part.value).join(' ') === 'new Promise ( ( resolve , reject ) = >');
    if (executor < 0) return false;
    return tokens.slice(executor, closingToken(tokens, executor)).every((item, pos, body) => item.name !== 'resolve'
      || body[pos - 1]?.value === '.' || (body[pos + 1]?.value === '(' && body[pos - 1]?.name !== 'function'));
  });
}

/** A captured ordinary process member can receive its original namespace in call.
 * Keep the proof within one declaration and lexical block. Every callee occurrence
 * must be the capture, a matching call, or restoration of the captured member;
 * unknown bindings, shadowing, mutation and arbitrary namespace recipients refuse.
 */
// governs: B-08bf4e79
function ordinaryProcessReceiver(tokens, token) {
  const index = tokens.indexOf(token);
  const receiver = tokens[index].name;
  if (tokens[index - 1]?.value !== '(' || tokens[index - 2]?.name !== 'call'
    || tokens[index - 3]?.value !== '.' || tokens[index + 1]?.value !== ',') return false;
  const callee = tokens[index - 4];
  if (!callee?.name || tokens[index - 5]?.value === '.') return false;
  const local = tokens;
  const uses = local.map((token, at) => token.name === callee.name ? at : -1).filter(at => at >= 0);
  const capture = uses[0];
  const member = local[capture + 4]?.name;
  if (local[capture - 1]?.name !== 'const' || local[capture + 1]?.value !== '='
    || local[capture + 2]?.name !== receiver || local[capture + 3]?.value !== '.'
    || !member || ['getBuiltinModule', 'default'].includes(member) || local[capture + 5]?.value !== ';'
    || local[capture].pos >= callee.pos) return false;
  const block = local.findLastIndex((token, at) => at < capture && token.value === '{'
    && closingToken(local, at) > capture);
  if (block >= 0 && closingToken(local, block) < local.indexOf(tokens[index])) return false;
  return uses.every(at => at === capture
    || (local[at + 1]?.value === '.' && local[at + 2]?.name === 'call' && local[at + 3]?.value === '('
      && local[at + 4]?.name === receiver && local[at + 5]?.value === ',')
    || (local[at - 1]?.value === '=' && local[at - 2]?.name === member && local[at - 3]?.value === '.'
      && local[at - 4]?.name === receiver && local[at + 1]?.value === ';'));
}

/** A standalone discarded Script compiles source but exposes no executable result. */
// governs: B-08bf4e79
function discardedVmCompilation(tokens, member) {
  const start = tokens[member - 1]?.value === '.' ? member - 3 : member - 1;
  return tokens[start]?.name === 'new' && (start === 0 || [';', '{', '}'].includes(tokens[start - 1]?.value))
    && tokens[member + 1]?.value === '(' && tokens[closingToken(tokens, member + 1) + 1]?.value === ';';
}

/** Process identities cannot escape registration preflight. Only direct literal
 * ordinary builtins are closed; module, test, process and vm expose loaders or evaluators.
 */
// governs: B-08bf4e79
function exposesBuiltinLoader(tokens, index, imported) {
  if (['global', 'globalThis'].includes(tokens[index].name)) {
    if (tokens[index + 1]?.value !== '.') return true;
    if (['global', 'globalThis', 'require', 'module', 'eval', 'Function', 'getBuiltinModule'].includes(tokens[index + 2]?.name)) return true;
    if (tokens[index + 2]?.name !== 'process') return false;
    index += 2;
  }
  if (imported !== 'getBuiltinModule') {
    if (imported && !['default', '*'].includes(imported)) return false;
    if (tokens[index + 1]?.value !== '.') return true;
    const member = tokens[index + 2]?.name;
    if (member === 'default') return true;
    if (member !== 'getBuiltinModule') return false;
    index += 2;
  }
  const argument = tokens[index + 2];
  return tokens[index + 1]?.value !== '(' || !argument?.literal
    || tokens[index + 3]?.value !== ')' || !isBuiltin(argument.value)
    || ['module', 'test', 'process', 'vm'].includes(argument.value.replace(/^node:/, ''));
}

