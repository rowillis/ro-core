// Process designer: Rodney Willis
import { numericOperation } from './registration-conversions.mjs';
import { primitive, choices, joinValues, originValue, scalar } from './registration-origins.mjs';

// Flattened environments share cell identities; local presence also owns the TDZ.
// governs: B-08bf4e79
export function lexicalCell(scope, name, locals = null) {
  return locals?.has(name) ? locals.get(name) : scope.get(name);
}

// Copy only loop bindings; captured outer cells retain their shared identity.
// governs: B-08bf4e79
export function iterationScope(scope, names) {
  const next = new Map(scope);
  for (const name of names) {
    const cell = lexicalCell(scope, name);
    if (cell?.type !== 'cell') throw new TypeError('uninitialized iteration binding');
    next.set(name, { ...cell });
  }
  return next;
}

// Uint32 storage remains typed after aliases escape the fast numeric interpreter.
// governs: B-08bf4e79
export function uint32Value(value) {
  const values = choices(value);
  if (!values.every(v => v.kind === 'primitive' && !v.abstract && typeof v.value === 'number')) return null;
  return joinValues(values.map(v => primitive(v.value >>> 0)));
}

// Read/operate/write is shared by lexical and member lvalues. Coercion outside
// proven primitives is refused by the caller before a write can lose effects.
// governs: B-08bf4e79
export function mutationValue(operator, prior, right) {
  const operations = ['+=','-=','*=','/=','%=','**=','&=','|=','^=','<<=','>>=','>>>='];
  if (operator === '=') return right;
  if (['++','--'].includes(operator)) return updateValues(operator, prior)?.next ?? null;
  if (!operations.includes(operator)) return null;
  const results = [];
  for (const left of choices(prior)) for (const value of choices(right)) {
    if (left.kind === 'abrupt' || value.kind === 'abrupt') { results.push(originValue('abrupt')); continue; }
    if (left.kind !== 'primitive' || value.kind !== 'primitive') return null;
    if (left.abstract || value.abstract) { results.push(scalar(operator === '+=' && (left.category === 'text' || value.category === 'text') ? 'text' : 'number')); continue; }
    results.push(primitive(numericOperation(operator.slice(0,-1), left.value, value.value)));
  }
  return joinValues(results);
}

// A single ToNumeric contract supplies both the expression result and the write.
// Unsupported primitive domains (including BigInt) refuse before host coercion.
// governs: B-08bf4e79
export function updateValues(operator, prior) {
  if (!['++','--'].includes(operator)) return null;
  const old = [];
  for (const value of choices(prior)) {
    if (value.kind === 'abrupt') { old.push(value); continue; }
    if (value.kind !== 'primitive' || !value.abstract && !['undefined','string','number','boolean','object'].includes(typeof value.value)
      || !value.abstract && typeof value.value === 'object' && value.value !== null) return null;
    old.push(value.abstract ? scalar('number') : primitive(Number(value.value)));
  }
  const convertedOld = joinValues(old);
  return { old: convertedOld, next: joinValues(choices(convertedOld).map(value => value.kind === 'abrupt' ? value : value.abstract ? scalar('number') : primitive(value.value + (operator === '++' ? 1 : -1)))) };
}

// Resolve the lvalue before RHS evaluation; receiver, key and getter run once.
// The bounded operations keep execution/diagnostics with the caller.
// governs: B-08bf4e79
export function evaluateMutation(node, scope, evaluate, resolve, readProperty, writeCell, writeProperty, fail) {
  const target = node.left ?? node.value;
  let receiver, key, cell;
  if (target.type === 'reference') cell = lexicalCell(scope, target.name);
  else if (target.type === 'member') {
    receiver = evaluate(target.receiver);
    if (receiver.kind === 'abrupt') return receiver;
    key = target.key.expression ? evaluate(target.key.expression) : primitive(target.key.value);
    if (key.kind === 'abrupt') return key;
  } else return fail('unsupported assignment target');
  const prior = node.operator === '=' ? primitive(undefined) : target.type === 'reference' ? resolve(target.name) : readProperty(receiver, key);
  if (prior.kind === 'abrupt') return prior;
  const right = node.type === 'update' ? primitive(1) : evaluate(node.right);
  if (right.kind === 'abrupt') return right;
  if (cell?.type === 'uninitialized') return originValue('abrupt');
  const update = node.type === 'update' ? updateValues(node.operator, prior) : null;
  const value = node.type === 'update' ? update?.next : mutationValue(node.operator, prior, right);
  if (!value) return fail('unproved compound assignment/coercion effects');
  const stored = target.type === 'reference' ? writeCell(target.name, value) : writeProperty(receiver, key, value);
  if (stored.kind === 'abrupt' || stored.kind === 'Unknown') return stored;
  return node.type === 'update' && !node.prefix ? update.old : value;
}

export { numericOperation } from './registration-conversions.mjs';
