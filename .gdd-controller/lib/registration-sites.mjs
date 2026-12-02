// Process designer: Rodney Willis
import { createHash } from 'node:crypto';
import { decodeLiteralBody } from './javascript-literals.mjs';
import { collectAnchors, lex } from './declarations.mjs';
import { lf } from './core.mjs';
import { registrationLexicalBindings } from './registration-modules.mjs';
// governs: B-f73707b0, B-08bf4e79, B-bb4b7de4
const registrationExpressionPrefixes = new Set(['await', 'return', 'throw', 'yield', 'void', 'typeof', 'delete']);
/** Local comments cannot transfer an enclosing declaration's shared anchor. */
// governs: B-08bf4e79, B-3a4c8236, B-7820a064, B-bb4b7de4, B-f73707b0
function registrationAnchors(scanned, text, position) {
  let start = position;
  // Only transparent prefixes of the already recognized call may separate its
  // local comments from its callee. Other statements and expressions stop it.
  const preceding = [...scanned.comments, ...scanned.blockComments,
    ...scanned.idents.map(token => ({ ...token, end: token.pos + token.name.length })),
    ...scanned.puncts.map(token => ({ ...token, end: token.pos + 1 }))]
    .filter(token => token.pos < position).sort((a, b) => b.pos - a.pos);
  for (let index = 0; index < preceding.length; index += 1) {
    const token = preceding[index];
    if (text.slice(token.end, start).trim()) break;
    // A simple binding initializer owns its preceding annotation just as a
    // bare call does; other assignments and intervening expressions stop it.
    const keyword = registrationBindingPrefix(preceding, index, text);
    if (keyword) {
      start = keyword.pos;
      index += 2;
      continue;
    }
    if (token.name && (!registrationExpressionPrefixes.has(token.name) || preceding[index + 1]?.char === '.')) break;
    if (token.char && token.char !== '(') break;
    start = token.pos;
  }
  const local = collectAnchors(scanned.comments, start, position);
  const leading = collectAnchors(scanned.comments, 0, start);
  return { local, start,
    none_lines: scanned.comments.filter(comment => comment.pos >= start && comment.pos < position && collectAnchors([comment], start, position).verifies_none).map(comment => comment.line),
    valid: !local.malformed.length && Boolean(local.verifies.length || local.verifies_none),
    shared: Boolean(leading.verifies.length || leading.verifies_none || leading.malformed.length) };
}

// governs: B-f73707b0, B-bb4b7de4
function registrationBindingPrefix(preceding, index, text) {
  const token = preceding[index], binding = preceding[index + 1], keyword = preceding[index + 2];
  if (token.char !== '=' || !binding?.name || !['const', 'let', 'var'].includes(keyword?.name)) return null;
  return text.slice(binding.end, token.pos).trim() || text.slice(keyword.end, binding.pos).trim() ? null : keyword;
}

/** Track enclosing registration calls using punctuation, never title matching. */
// governs: B-b2f81460
function registrationNesting(scanned, length) {
  const closes = new Map();
  const opens = [];
  for (const token of scanned.puncts) {
    if (token.char === '(') opens.push(token.pos);
    else if (token.char === ')' && opens.length) closes.set(opens.pop(), token.pos);
  }
  const enclosing = [];
  const track = (position, open, location) => {
    while (enclosing.length && enclosing.at(-1).end < position) enclosing.pop();
    const parent = enclosing.at(-1)?.location ?? null;
    if (location) enclosing.push({ end: closes.get(open) ?? length, location });
    return parent;
  };
  track.closeOf = (open) => closes.get(open) ?? null;
  return track;
}

/** Registration callees and syntactic nesting from the existing lexer.
 * Callers supply eligible lexical runner bindings and, for the anchor audit,
 * explicitly imported namespaces. Unresolved members never supply sites.
 */
// governs: B-3a4c8236, B-08bf4e79, B-7820a064, B-b2f81460, B-bb4b7de4, B-f73707b0, B-8d8eff85
export function registrationSites(decl, names, namespaces = new Set(), context = null) {
  const text = decl.analysisText ?? decl.text;
  const scanned = lex(text);
  if (!scanned.ok) return [];
  const tokens = [...scanned.idents.map((t) => ({...t, value:t.name})),
    ...scanned.puncts.map((t) => ({...t, value:t.char})),
    ...scanned.strings.map(t => ({ ...t, value: decodeLiteralBody(t.value), literal: true }))].sort((a,b) => a.pos-b.pos);
  const sites = [];
  const calls = [];
  const ownedComments = new Set();
  const bindings = context?.bindings.fork() ?? registrationLexicalBindings(text, names, namespaces);
  const deferred = decl.kind === 'binding' ? bindings : null;
  const parentAt = registrationNesting(scanned, text.length);
  let localOwnership = true;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token.name) continue;
    const reference = { ...token, pos: token.pos + (context?.offset ?? 0) };
    const origin = bindings.origin(reference);
    const namespace = namespaces.has(token.name) || origin === 'namespace';
    const next = registrationCallOpen(tokens, index, namespace ? 'namespace' : origin, origin === 'registration' || names.has(token.name));
    if (next === null) continue;
    if (!bindings.eligible(reference, tokens[index-1])) continue;
    const position = registrationPosition(tokens, next);
    const before = text.slice(0, position);
    const line = decl.start_line + before.split('\n').length - 1;
    const column = position - before.lastIndexOf('\n');
    const parent = parentAt(token.pos, tokens[next].pos, null);
    if (registrationIsDeferred(reference.pos, parent, deferred)) continue;
    parentAt(token.pos, tokens[next].pos, { line, column });
    // Nested registrations use their own immediately preceding comments.
    // This prevents a suite's annotation from migrating to its children.
    const { local, start, valid, shared, none_lines } = registrationAnchors(scanned, text, token.pos);
    localOwnership &&= valid && (sites.length > 0 || !shared);
    const own = sites.length ? local : collectAnchors(scanned.comments, 0, token.pos);
    for (const comment of scanned.comments) {
      if (comment.pos >= (sites.length ? start : 0) && comment.pos < token.pos) ownedComments.add(comment.pos);
    }
    const literalTitle = registrationTitle(scanned, text, tokens[next].pos);
    const callEnd = parentAt.closeOf(tokens[next].pos) ?? text.length - 1;
    calls.push(lf(text.slice(token.pos, callEnd + 1)));
    sites.push({ line, column, parent, title: literalTitle, declaration_title: decl.name, start_line: decl.start_line, end_line: decl.end_line, verifies: own.verifies, none_reason: own.verifies_none,
      none_lines: none_lines.map(line => decl.start_line + line),
      metadata_valid: bindings.ok && !own.malformed.length,
      registration_digest: null });
  }
  registrationOwnership(sites, scanned, text, decl, localOwnership, bindings.ok, ownedComments);
  for (let index = 0; index < sites.length; index++) {
    sites[index].registration_digest = createHash('sha256')
      .update(JSON.stringify({ verifies: [...sites[index].verifies].sort(), call: calls[index] }))
      .digest('hex');
  }
  return sites;
}

/** Node reports a final non-keyword identifier at its name, and default,
 * computed, grouped or optional callees at the invocation's opening parenthesis. Identity and
 * the closed callee grammar are proved before this position is consulted.
 */
// governs: B-3a4c8236
function registrationPosition(tokens, next) {
  const callee = tokens[next - 1];
  return callee?.name && callee.name !== 'default' ? callee.pos : tokens[next].pos;
}

// governs: B-f73707b0
function registrationIsDeferred(position, parent, deferred) {
  return !parent && Boolean(deferred?.deferredAt(position));
}

/** A member has a statically known dot name or quoted key; other forms stay unknown. */
// governs: B-f73707b0, B-08bf4e79
function registrationMember(tokens, next) {
  if (tokens[next]?.value === '?' && tokens[next + 1]?.value === '.') next += tokens[next + 2]?.value === '[' ? 2 : 1;
  if (tokens[next]?.value === '.' && tokens[next + 1]?.name) return { key: tokens[next + 1].name, end: next + 2 };
  if (tokens[next]?.value === '[' && tokens[next + 1]?.literal && tokens[next + 2]?.value === ']') return { key: tokens[next + 1].value, end: next + 3 };
  return null;
}

/** An argument's closing parenthesis cannot unwrap a registration receiver. */
// governs: B-f73707b0, B-08bf4e79
function registrationReceiverGroup(tokens, preceding, next) {
  if (tokens[next]?.value !== ')' || tokens[preceding]?.value !== '(') return false;
  const before = tokens[preceding - 1];
  return !(before?.name && (!registrationExpressionPrefixes.has(before.name) || tokens[preceding - 2]?.value === '.'))
    && !before?.literal && ![')', ']', '.'].includes(before?.value);
}

/** Imported namespaces expose only the test family; callable runners also expose modifiers. */
// governs: B-f73707b0, B-08bf4e79
function registrationCalleeEnd(tokens, index, receiver, callable) {
  let next = index + 1;
  let preceding = index - 1;
  while (true) {
    if (registrationReceiverGroup(tokens, preceding, next)) {
      preceding -= 1; next += 1;
      continue;
    }
    if (!['.', '[', '?'].includes(tokens[next]?.value) || (tokens[next]?.value === '?' && tokens[next + 1]?.value === '.' && tokens[next + 2]?.value === '(')) break;
    const member = registrationMember(tokens, next);
    if (!member) return null;
    if (({namespace: ['default', 'test', 'it', 'describe', 'suite'], context: ['test']})[receiver]?.includes(member.key)) callable = true;
    else if (!callable || !['only', 'skip', 'todo'].includes(member.key)) return null;
    receiver = null;
    next = member.end;
  }
  return callable ? next : null;
}

/** Closed callee grammar also admits transparent grouping before the call. */
// governs: B-f73707b0, B-08bf4e79
function registrationCallOpen(tokens, index, receiver, callable) {
  let next = registrationCalleeEnd(tokens, index, receiver, callable);
  if (next === null) return null;
  if (tokens[next]?.value === '?' && tokens[next + 1]?.value === '.') next += 2;
  return tokens[next]?.value === '(' ? next : null;
}

/** Only a quoted literal followed by an argument comma supplies a source title. */
// governs: B-08bf4e79
function registrationTitle(scanned, text, open) {
  const argument = scanned.strings.find(item => item.pos > open && !text.slice(open + 1, item.pos).trim());
  return argument && /^\s*,/.test(text.slice(argument.end)) ? decodeLiteralBody(argument.value) : null;
}


// governs: B-3a4c8236, B-08bf4e79, B-7820a064, B-bb4b7de4
function registrationOwnership(sites, scanned, text, decl, localOwnership, bindingsComplete, ownedComments) {
  // One registration owns its declaration's body annotations, as in the
  // anchor audit. Multiple registrations cannot share that ownership.
  if (sites.length === 1) {
    const own = collectAnchors(scanned.comments, 0, text.length);
    Object.assign(sites[0], { verifies: own.verifies, none_reason: own.verifies_none,
      none_lines: scanned.comments.filter(comment => collectAnchors([comment], 0, text.length).verifies_none).map(comment => decl.start_line + comment.line),
      metadata_valid: bindingsComplete && !own.malformed.length });
  }
  // Several loop registrations are safe only when each has its own local
  // annotation and no shared leading anchor claims the enclosing declaration.
  if (sites.length > 1 && decl.kind !== 'call' && !localOwnership) {
    for (const site of sites) site.metadata_valid = false;
  }
  // Accepted expressions outside the transparent prefix grammar must not erase
  // an annotation and turn a traced child into empty passing evidence.
  if (sites.length > 1 && scanned.comments.some(comment => {
    if (ownedComments.has(comment.pos)) return false;
    const anchors = collectAnchors([comment], 0, text.length);
    return anchors.verifies.length || anchors.verifies_none || anchors.malformed.length;
  })) for (const site of sites) site.metadata_valid = false;
  if (!bindingsComplete) for (const site of sites) site.metadata_valid = false;
}
