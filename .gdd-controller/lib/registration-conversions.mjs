// Process designer: Rodney Willis
import { primitive, scalar, coercible, text, choices, joinValues, originValue } from './registration-origins.mjs';
// governs: B-08bf4e79
export function numericOperation(operator, left, right) {
  switch (operator) {
    case '+': return left + right;
    case '-': return left - right;
    case '*': return left * right;
    case '/': return left / right;
    case '%': return left % right;
    case '**': return left ** right;
    case '&': return left & right;
    case '|': return left | right;
    case '^': return left ^ right;
    case '<<': return left << right;
    case '>>': return left >> right;
    case '>>>': return left >>> right;
    case '<': return left < right;
    case '<=': return left <= right;
    case '>': return left > right;
    case '>=': return left >= right;
    case '===': return left === right;
    case '!==': return left !== right;
    default: throw new TypeError('unrecognized numeric operator');
  }
}


// Closed primitive equality/arithmetic. Objects with observable coercion refuse.
// governs: B-08bf4e79
export function binaryValue(operator, left, right, fail) {
  if (!['===','!==','==','!=','instanceof','+','-','*','/','%','**','&','|','^','<<','>>','>>>','<','<=','>','>='].includes(operator)) return fail('unrecognized binary conversion');
      if (['===', '!==', '==', '!='].includes(operator)) {
        if (['==','!='].includes(operator) && ![left,right].every(v=>v.kind==='primitive')) return fail('unproved loose equality coercion effects');
        if (left.kind === 'primitive' && right.kind === 'primitive' && !left.abstract && !right.abstract) { switch(operator){ case '===': return primitive(left.value === right.value); case '!==': return primitive(left.value !== right.value); case '==': return primitive(left.value == right.value); case '!=': return primitive(left.value != right.value); } }
        return scalar('boolean');
      }
      if (operator === 'instanceof') return scalar('boolean');
      if (!coercible(left) || !coercible(right)) return fail( 'unproved operator coercion effects');
      if (left.kind === 'primitive' && right.kind === 'primitive' && !left.abstract && !right.abstract) {
        if (typeof left.value === 'number' && typeof right.value === 'number') {
          try { return primitive(numericOperation(operator, left.value, right.value)); }
          catch (error) { if (!(error instanceof TypeError)) throw error; }
        }
        switch (operator) {
          case '+': return primitive(left.value + right.value);
          case '-': return primitive(left.value - right.value);
          case '*': return primitive(left.value * right.value);
          case '/': return primitive(left.value / right.value);
          case '<': return primitive(left.value < right.value);
          case '>': return primitive(left.value > right.value);
          case '<=': return primitive(left.value <= right.value);
          case '>=': return primitive(left.value >= right.value);
        }
      }
      return scalar(operator === '+' && (text(left) || text(right)) ? 'text' : 'number');
}
// governs: B-08bf4e79
export function unaryValue(operator, value, fail) {
  if (['bottom','abrupt'].includes(value.kind)) return value;
  if (operator === 'await') return joinValues(choices(value).map(v => v.kind === 'promise' ? v.value : v));
  if (operator === 'typeof' && (value.kind === 'Unknown' || value.kind === 'union' || value.abstract)) return scalar('text');
  if (operator === 'typeof') return primitive(['callable','builtin','bound','registration','evaluator','loader'].includes(value.kind) ? 'function' : value.kind === 'primitive' && !value.abstract ? typeof value.value : 'object');
  if (operator === 'void') return primitive(undefined);
  if (operator === '!') return value.kind === 'primitive' && !value.abstract ? primitive(!value.value) : scalar('boolean');
  if (operator === 'new') return value;
  if (!['+','-','~'].includes(operator)) return fail('unrecognized unary conversion');
  if (!coercible(value)) return fail('unproved unary coercion effects');
  return joinValues(choices(value).map(v => {
    if (v.kind !== 'primitive' || v.abstract) return scalar('number');
    if (typeof v.value === 'bigint' || typeof v.value === 'symbol') return fail('unsupported primitive numeric domain');
    return primitive(operator === '+' ? +v.value : operator === '-' ? -v.value : ~v.value);
  }));
}
// governs: B-08bf4e79
export function templateValue(value, fail) {
  if (!coercible(value)) return fail('unproved template coercion');
  return value.kind === 'primitive' && !value.abstract ? primitive(String(value.value)) : scalar('text');
}
