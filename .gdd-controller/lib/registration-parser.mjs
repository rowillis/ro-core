// Process designer: Rodney Willis
import { decodeLiteralBody } from './javascript-literals.mjs';
import { lex } from './declarations.mjs';

// Cache syntax only. Context, cells, return origins and effects are never cached.
// governs: B-08bf4e79
const bodies = new WeakMap();
// governs: B-08bf4e79
export function parsedBody(node) {
  const cached = bodies.get(node);
  if (cached?.source === node.body) return cached.statements;
  if (!Array.isArray(node.body)) throw new TypeError('callable body needs source tokens');
  const statements = new IdentityParser(node.body).statements();
  bodies.set(node, { source: node.body, statements });
  return statements;
}

// Reuse lexer boundaries; retain omitted text as Unknown rather than erasing it.
// governs: B-08bf4e79
export function sourceTokens(source, offset = 0) {
  const scan = lex(source);
  if (!scan.ok) throw new Error(`lex failed: ${scan.reason}`);
  const tokens = [
    ...scan.idents.map(t => ({ name: t.name, value: t.name, type: 'id', pos: t.pos, end: t.pos + t.name.length })),
    ...scan.puncts.map(t => ({ value: t.char, type: 'punct', pos: t.pos, end: t.pos + 1 })),
    ...scan.strings.map(t => {
      const value = decodeLiteralBody(t.value);
      if (value === null) throw new Error('unsupported string literal escape');
      return { ...t, value, type: 'string', literal: true };
    }),
    ...scan.regexes.map(t => ({ ...t, type: 'regex', value: source.slice(t.pos, t.end) })),
    ...scan.comments.map(t => ({ ...t, type: 'comment' })),
    ...scan.blockComments.map(t => ({ ...t, type: 'comment' })),
  ].sort((a, b) => a.pos - b.pos);
  const result = [];
  let end = 0;
  for (const token of [...tokens, { pos: source.length, end: source.length, type: 'comment' }]) {
    const gap = source.slice(end, token.pos);
    if (gap.trim()) {
      const start = end + gap.search(/\S/);
      const division=/^\/\s*([0-9][0-9_]*(?:\.[0-9_]+)?(?:[eE][+-]?[0-9_]+)?)$/.exec(gap.trim());
      if(division){const numberStart=token.pos-(gap.length-gap.trimEnd().length)-division[1].length;result.push({value:'/',type:'punct',pos:start,end:start+1},{value:division[1],type:'number',pos:numberStart,end:numberStart+division[1].length});}
      else result.push({ value: gap.trim(), pos: start, end: token.pos - (gap.length - gap.trimEnd().length), type: gap.trim() === '/' ? 'punct' : /^(?:0[xX][0-9a-fA-F_]+|0[oO][0-7_]+|(?:[0-9][0-9_]*)(?:\.[0-9_]+)?)$/.test(gap.trim()) ? 'number' : 'unknown' });
    }
    if (token.type !== 'comment') result.push(token);
    end = token.end;
  }
  for(let index=0;index<result.length;index++){ const token=result[index]; if(!['number','unknown'].includes(token.type)||!/[0-9]/.test(source[token.pos]??''))continue;const match=/^(?:0[xX][0-9a-fA-F_]+|0[oO][0-7_]+|[0-9][0-9_]*(?:\.[0-9_]+)?(?:[eE][+-]?[0-9_]+)?)/.exec(source.slice(token.pos));if(!match)continue;const end=token.pos+match[0].length;let last=index;while(result[last+1]?.pos<end)last++;if(result[last].end!==end)continue;result.splice(index,last-index+1,{type:'number',value:match[0],pos:token.pos,end}); }
  // governs: B-08bf4e79
  const readTemplate = start => {
    const parts = []; let at = start + 1, textStart = at;
    while (at < source.length) {
      if (source[at] === '\\') { at += 2; continue; }
      if (source[at] === '\x60') { parts.push({ text: source.slice(textStart, at) }); return { type: 'template', parts, pos: start, end: at + 1 }; }
      if (source.startsWith('${', at)) {
        parts.push({ text: source.slice(textStart, at) }); const begin = at + 2;
        let depth = 1; at = begin;
        while (at < source.length && depth) {
          const covered = tokens.find(t => ['string', 'regex', 'comment'].includes(t.type) && t.pos === at);
          if (covered) { at = covered.end; continue; }
          if (source[at] === '\x60') { at = readTemplate(at).end; continue; }
          if (source[at] === '{') depth++;
          if (source[at] === '}') depth--;
          at++;
        }
        if (depth) throw new Error('template interpolation boundary');
        parts.push({ tokens: sourceTokens(source.slice(begin, at - 1), offset + begin) });
        textStart = at; continue;
      }
      at++;
    }
    throw new Error('template source boundary');
  };
  const templates = [];
  for (let index = 0; index < result.length; index++) {
    const token = result[index];
    if (token.type !== 'unknown' || source[token.pos] !== '\x60') { templates.push(token); continue; }
    const template = readTemplate(token.pos);
    templates.push(template);
    while (index + 1 < result.length && result[index + 1].pos < template.end) index++;
  }
  const merged = [];
  const operators = ['>>>=', '**=', '<<=', '>>=', '&&=', '||=', '??=', '===', '!==', '>>>', '...', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>'];
  for (let at = 0; at < templates.length;) {
    const op = operators.find(value => source.startsWith(value, templates[at].pos)
      && templates.slice(at, at + value.length).every((t, i) => t.type === 'punct' && t.pos === templates[at].pos + i));
    if (op) { merged.push({ ...templates[at], value: op, end: templates[at].pos + op.length }); at += op.length; }
    else merged.push(templates[at++]);
  }
  return merged.map(token => ({ ...token, pos: token.pos + offset, end: token.end + offset }));
}

// A deliberately closed identity grammar. Function bodies remain source slices
// until demanded; unsupported syntax is diagnosed when its phase is reached.
// governs: B-08bf4e79
export class IdentityParser {
  // governs: B-08bf4e79
  constructor(tokens, startAt = 0) { this.tokens = tokens; this.at = startAt; }
  // governs: B-08bf4e79
  take(value) { if (['id', 'punct'].includes(this.tokens[this.at]?.type) && this.tokens[this.at]?.value === value) return this.tokens[this.at++]; return null; }
  // governs: B-08bf4e79
  group(open, close) {
    const first = this.take(open);
    if (!first) throw new Error(`expected ${open}`);
    const start = this.at;
    let depth = 1;
    while (this.at < this.tokens.length) {
      const token = this.tokens[this.at++];
      if (token.type === 'punct' && token.value === open) depth++;
      if (token.type === 'punct' && token.value === close && --depth === 0) return { tokens: this.tokens.slice(start, this.at - 1), span: [first.pos, token.end] };
    }
    throw new Error(`unclosed ${open}`);
  }
  // governs: B-08bf4e79
  pattern() {
    const start = this.at;
    let node;
    if (this.take('...')) node = { type: 'rest', target: this.pattern() };
    else if (this.tokens[this.at]?.value === '{') {
      node = this.objectPattern();
    } else if (this.tokens[this.at]?.value === '[') {
      this.take('['); const entries = [];
      while (!this.take(']')) {
        if (this.take(',')) { entries.push(null); continue; }
        entries.push(this.pattern());
        if (!this.take(',') && this.tokens[this.at]?.value !== ']') throw new Error('destructuring boundary');
      }
      node = { type: 'array-pattern', entries };
    } else {
      const name = this.tokens[this.at++];
      if (name?.type !== 'id') throw new Error('formal binding transfer');
      node = { type: 'name', name: name.value };
    }
    node.span = [this.tokens[start].pos, this.tokens[this.at - 1].end];
    if (this.take('=')) node = { type: 'default', target: node, value: this.expression(2), span: node.span };
    return node;
  }
  // governs: B-08bf4e79
  objectPattern() {
    this.take('{'); const entries = [];
    while (!this.take('}')) {
      if (this.tokens[this.at]?.value === '...') {
        entries.push({ rest: true, target: this.pattern() });
        if (!this.take('}')) throw new Error('object rest pattern boundary');
        break;
      }
      const key = this.tokens[this.at++];
      if (!key || !['id', 'string', 'number'].includes(key.type)) throw new Error('destructuring key transfer');
      let target = this.take(':') ? this.pattern() : { type: 'name', name: key.value, span: [key.pos, key.end] };
      if (this.take('=')) target = {type:'default',target,value:this.expression(2),span:target.span};
      entries.push({ key: key.value, target });
      if (!this.take(',') && this.tokens[this.at]?.value !== '}') throw new Error('destructuring boundary');
    }
    return { type: 'object-pattern', entries };
  }
  // governs: B-08bf4e79
  callable() {
    if(!['id','punct'].includes(this.tokens[this.at]?.type))return null;
    const start = this.at;
    this.take('async');
    if (this.take('function')) {
      const generator = !!this.take('*');
      const name = this.tokens[this.at]?.type === 'id' ? this.tokens[this.at++].value : null;
      const params = this.group('(', ')');
      const body = this.group('{', '}');
      return { type: 'function', name, generator, params: params.tokens, body: body.tokens, span: [this.tokens[start].pos, body.span[1]] };
    }
    let params;
    if (this.tokens[this.at]?.value === '(') params = this.group('(', ')').tokens;
    else if (this.tokens[this.at]?.type === 'id') params = [this.tokens[this.at++]];
    if (params && this.take('=>')) {
      let body;
      if (this.tokens[this.at]?.value === '{') body = this.group('{', '}');
      else {
        const value = this.expression(2);
        body = { expression: value, span: value.span };
      }
      return { type: 'function', name: null, params, body: body.tokens, result: body.expression, span: [this.tokens[start].pos, body.span[1]] };
    }
    this.at = start;
    return null;
  }
  // governs: B-08bf4e79
  expression(min = 1) {
    const start = this.at;
    let node = this.callable() ?? this.classExpression();
    if (!node) {
      const token = this.tokens[this.at++];
      if (!token) throw new Error('missing expression');
      if (token.type === 'punct' && ['++','--'].includes(token.value)) {
        const value = this.expression(16);
        node = { type: 'update', operator: token.value, value, prefix: true, span: [token.pos, value.span[1]] };
      } else if (['id', 'punct'].includes(token.type) && ['!', '~', '+', '-', 'typeof', 'void', 'await', 'throw', 'new','delete'].includes(token.value)) {
        const value = this.expression(token.value === 'new' ? 15 : 14);
        node = { type: 'unary', operator: token.value, value, span: [token.pos, value.span[1]] };
      } else if (token.type === 'id') node = { type: 'reference', name: token.value, span: [token.pos, token.end] };
      else if (['string', 'number', 'regex', 'template'].includes(token.type)) {
        // Cook only demanded expressions: tagged raw templates inside deferred
        // callbacks may legally contain malformed cooked escapes.
        const parts = token.parts?.map(part => {
          if (part.text === undefined) return part;
          const text = decodeLiteralBody(part.text, { template: true });
          if (text === null) throw new Error('unsupported template literal escape');
          return { text };
        });
        node = { type: 'literal', literalType: token.type, value: token.value, parts, span: [token.pos, token.end] };
      }
      else if (token.value === '(') {
        this.at--; const group = this.group('(', ')'); const parser = new IdentityParser(group.tokens);
        node = parser.expression();
        if (parser.at !== group.tokens.length) throw new Error('group expression transfer');
      } else if (token.value === '[') {
        this.at--; const group = this.group('[', ']'); const parser = new IdentityParser(group.tokens); const elements = [];
        while (parser.at < group.tokens.length) {
          if (parser.take(',')) { elements.push({ type: 'literal', value: undefined, span: [token.pos, token.end] }); continue; }
          const spread = !!parser.take('...'); const value = parser.expression(2); elements.push(spread ? { type: 'spread', value, span: value.span } : value);
          if (!parser.take(',')) break;
        }
        if (parser.at !== group.tokens.length) throw new Error('sequence literal transfer');
        node = { type: 'array', elements, span: group.span };
      } else if (token.value === '{') {
        this.at--; const group = this.group('{', '}'); const parser = new IdentityParser(group.tokens); const entries = [];
        while (parser.at < group.tokens.length) {
          if (parser.take('...')) { const value = parser.expression(2); entries.push({ spread: value }); }
          else {
            let key=parser.tokens[parser.at++]; let computed=null, accessor=null;
            if(key?.type==='punct'&&key.value==='['){parser.at--;const group=parser.group('[',']');const keys=new IdentityParser(group.tokens);computed=keys.expression();if(keys.at!==group.tokens.length)throw new Error('computed record key boundary');key={type:'computed',value:null};}
            if (['get', 'set'].includes(key?.value) && ['id','string'].includes(parser.tokens[parser.at]?.type) && parser.tokens[parser.at + 1]?.value === '(') { accessor = key.value; key = parser.tokens[parser.at++]; }
            if (!key || !['id', 'string', 'number','computed'].includes(key.type)) throw new Error('record key transfer');
            let value;
            if (parser.take(':')) value = parser.expression(2);
            else if (parser.tokens[parser.at]?.value === '(') {
              const params = parser.group('(', ')'); const body = parser.group('{', '}');
              value = { type: 'function', name: null, params: params.tokens, body: body.tokens, span: [key.pos, body.span[1]] };
            } else value = { type: 'reference', name: key.value, span: [key.pos, key.end] };
            entries.push({ key: key.value, value, accessor, computed });
          }
          if (!parser.take(',')) break;
        }
        if (parser.at !== group.tokens.length) throw new Error('record literal transfer');
        node = { type: 'object', entries, span: group.span };
      } else throw new Error('expression transfer');
    }
    while (this.at < this.tokens.length) {
      if(this.tokens[this.at]?.value==='?.'&&this.tokens[this.at+1]?.value==='('){this.at++;node={type:'optional-callee',value:node,span:node.span};}
      const optionalMember = this.take('?.');
      if (this.take('.') || optionalMember && this.tokens[this.at]?.value !== '[') {
        const key = this.tokens[this.at++]; if (key?.type !== 'id') throw new Error('member identity');
        node = { type: 'member', optional: !!optionalMember, receiver: node, key: { value: key.value, span: [key.pos, key.end] }, span: [node.span[0], key.end] };
      } else if (this.tokens[this.at]?.value === '[') {
        const key = this.group('[', ']'); const parser = new IdentityParser(key.tokens); const expression = parser.expression();
        if (parser.at !== key.tokens.length) throw new Error('computed key boundary');
        node = { type: 'member', optional: !!optionalMember, receiver: node, key: { expression, span: [key.span[0] + 1, key.span[1] - 1] }, span: [node.span[0], key.span[1]] };
      } else if (min <= 15 && this.tokens[this.at]?.value === '(') {
        const group = this.group('(', ')'); const parser = new IdentityParser(group.tokens); const args = [];
        while (parser.at < group.tokens.length) {
          const spread = !!parser.take('...'); const value = parser.expression(2); args.push(spread ? { type: 'spread', value, span: value.span } : value);
          if (!parser.take(',')) break;
        }
        if (parser.at !== group.tokens.length) throw new Error('call argument transfer');
        node = { type: 'call', callee: node, args, span: [node.span[0], group.span[1]] };
      } else if (['++', '--'].includes(this.tokens[this.at]?.value)) {
        const token = this.tokens[this.at++]; node = { type: 'update', value: node, operator: token.value, span: [node.span[0], token.end] };
      } else {
        const op = this.tokens[this.at]?.value;
        const precedence = { ',': 1, '=': 2, '+=': 2, '-=': 2, '*=': 2, '/=': 2, '%=': 2, '**=': 2, '<<=': 2, '>>=': 2, '>>>=': 2, '&=': 2, '|=': 2, '^=': 2, '&&=': 2, '??=': 2, '||=': 2, '?': 3, '??': 4, '||': 4, '&&': 5, '|': 6, '^': 7, '&': 8, '===': 9, '!==': 9, '==': 9, '!=': 9, '<': 10, '>': 10, '<=': 10, '>=': 10, 'in': 10, 'instanceof': 10, '<<': 11, '>>': 11, '>>>': 11, '+': 12, '-': 12, '*': 13, '/': 13, '%': 13, '**': 14 }[op];
        if (!precedence || precedence < min) break;
        this.at++;
        if (op === '?') {
          const yes = this.expression(2); if (!this.take(':')) throw new Error('conditional transfer'); const no = this.expression(3);
          node = { type: 'conditional', test: node, yes, no, span: [node.span[0], no.span[1]] };
        } else {
          const right = this.expression(precedence + (precedence === 2 ? 0 : 1));
          node = { type: precedence === 2 ? 'assignment' : 'binary', operator: op, left: node, right, span: [node.span[0], right.span[1]] };
        }
      }
    }
    if (this.at === start) throw new Error('expression made no progress');
    return node;
  }
  // governs: B-08bf4e79
  classExpression() {
    const first = this.take('class');
    if (!first) return null;
    // Named expression self-bindings need their own value environment.
    const name = this.tokens[this.at]?.type === 'id' && this.tokens[this.at].value !== 'extends' ? this.tokens[this.at++] : null;
    const value = this.classValue(first);
    return name ? { type: 'unknown', missing: 'named class expression transfer', span: value.span } : value;
  }
  // Class expressions and declarations share the same closed member grammar.
  // governs: B-08bf4e79
  classValue(first) {
    const base = this.take('extends') ? this.expression(15) : null;
    const group = this.group('{', '}'); const parser = new IdentityParser(group.tokens); const methods = [];
    let missing = null;
    while (parser.at < group.tokens.length) {
      const member = parser.classMember();
      if (member.missing) missing ??= member.missing;
      else methods.push(member);
    }
    const span = [first.pos, group.span[1]];
    // Lexical enumeration can cross closed field syntax; value execution must
    // not claim its construction effects without an instance-field transfer.
    return missing ? { type: 'unknown', missing, span } : { type: 'class', base, methods, span };
  }
  // governs: B-08bf4e79
  classMember() {
    const key = this.tokens[this.at++];
    if (key?.type !== 'id') throw new Error('class static/member effects');
    if (key.value === 'static' && this.tokens[this.at]?.value === '{') {
      this.group('{', '}');
      return { missing: 'class static initialization effects' };
    }
    if (key.value === 'static') throw new Error('class static/member effects');
    // A get or set member before a plain name defines an accessor; any other form keeps its own reading.
    if (['get', 'set'].includes(key.value) && this.tokens[this.at]?.type === 'id' && this.tokens[this.at + 1]?.value === '(') {
      const name = this.tokens[this.at++]; const params = this.group('(', ')'); const body = this.group('{', '}');
      return { key: name.value, accessor: key.value, value: { type: 'function', name: null, params: params.tokens, body: body.tokens, span: [key.pos, body.span[1]] } };
    }
    if (this.take('=')) {
      this.expression(2);
      if (!this.take(';') && this.at !== this.tokens.length) throw new Error('class field boundary');
      return { missing: 'class instance field effects' };
    }
    const params = this.group('(', ')'); const body = this.group('{', '}');
    return { key: key.value, value: { type: 'function', name: null, params: params.tokens, body: body.tokens, span: [key.pos, body.span[1]] } };
  }
  // governs: B-08bf4e79
  statement() {
    const first = this.tokens[this.at];
    if (this.take(';')) return { type: 'block', nodes: [], span: [first.pos, first.end] };
    if (first?.value === '{') { const group = this.group('{', '}'); return { type: 'block', nodes: new IdentityParser(group.tokens).statements(), span: group.span }; }
    if (this.take('if')) {
      const group = this.group('(', ')'); const parser = new IdentityParser(group.tokens); const test = parser.expression();
      if (parser.at !== group.tokens.length) throw new Error('condition boundary');
      const yes = this.statement(); const no = this.take('else') ? this.statement() : null;
      return { type: 'if', test, yes, no, span: [first.pos, (no ?? yes).span[1]] };
    }
    if (this.take('class')) {
      const name = this.tokens[this.at++]; if (name?.type !== 'id') throw new Error('class binding identity');
      const init = this.classValue(first);
      return { type: 'binding', name: name.value, init, span: init.span };
    }
    if (this.take('try')) {
      const body = this.statement(); let handler = null, finalizer = null, pattern = null;
      if (this.take('catch')) { if (this.tokens[this.at]?.value === '(') { const group = this.group('(', ')'); pattern = new IdentityParser(group.tokens).pattern(); } handler = this.statement(); }
      if (this.take('finally')) finalizer = this.statement();
      if (!handler && !finalizer) throw new Error('try effects boundary');
      return { type: 'try', body, handler, finalizer, pattern, span: [first.pos, (finalizer ?? handler).span[1]] };
    }
    if (this.take('while')) {
      const group = this.group('(', ')'); const test = new IdentityParser(group.tokens).expression(); const body = this.statement();
      return { type: 'loop', test, body, span: [first.pos, body.span[1]] };
    }
    if (this.take('for')) {
      const group = this.group('(', ')'); const parser = new IdentityParser(group.tokens);
      if (group.tokens.length===2 && group.tokens.every(t=>t.value===';')) { const body=this.statement(); return {type:'loop',test:{type:'reference',name:'true',span:group.span},body,span:[first.pos,body.span[1]]}; }
      const declaration = ['const', 'let', 'var'].includes(parser.tokens[parser.at]?.value) ? parser.tokens[parser.at++].value : null;
      const pattern = declaration ? parser.pattern() : null;
      if (parser.take('of')) {
        const iterable = parser.expression(); if (parser.at !== group.tokens.length) throw new Error('for-of boundary');
        const body = this.statement(); return { type: 'for-of', pattern, iterable, body, span: [first.pos, body.span[1]] };
      }
      if (!parser.take(';')) throw new Error('loop initialization transfer');
      const test = parser.expression(); if (!parser.take(';')) throw new Error('loop condition transfer');
      const update = parser.expression(); if (parser.at !== group.tokens.length) throw new Error('loop boundary');
      const body = this.statement();
      return { type: 'loop', init: pattern, declaration, test, update, body, span: [first.pos, body.span[1]] };
    }
    if (this.tokens[this.at]?.value === 'function' || (first?.value === 'async' && this.tokens[this.at + 1]?.value === 'function')) {
      const node = this.callable(); if (!node?.name) throw new Error('local function name');
      return { type: 'binding', name: node.name, init: node, hoisted: true, span: node.span };
    }
    if (['const', 'let', 'var'].includes(first?.value)) {
      this.at++; const pattern = this.pattern();
      let init;
      if (pattern.type === 'default') { init = pattern.value; }
      else init = { type: 'reference', name: 'undefined', span: pattern.span };
      const target = pattern.type === 'default' ? pattern.target : pattern;
      if (this.tokens[this.at]?.value === ',') throw new Error('multiple declaration transfer');
      this.take(';');
      return { type: 'binding', name: target.name, declaration: first.value, pattern: target, init, span: [first.pos, init.span[1]] };
    }
    if (this.take('return') || this.take('throw')) {
      const value = this.tokens[this.at]?.value === ';' || this.at === this.tokens.length
        ? { type: 'reference', name: 'undefined', span: [first.pos, first.end] } : this.expression();
      this.take(';'); return { type: first.value, value, span: [first.pos, value.span[1]] };
    }
    if (this.take('continue') || this.take('break')) { this.take(';'); return { type: first.value, span: [first.pos, first.end] }; }
    const node = this.expression(); this.take(';');
    return node;
  }
  // governs: B-08bf4e79
  statements() {
    const nodes = [];
    while (this.at < this.tokens.length) {
      const start = this.at;
      try { nodes.push(this.statement()); if (this.at === start) throw new Error('statement made no progress'); }
      catch (error) { this.at = this.tokens.length; nodes.push({ type: 'unknown', missing: error.message, span: [this.tokens[start].pos, this.tokens.at(-1).end] }); }
    }
    return nodes;
  }
}

