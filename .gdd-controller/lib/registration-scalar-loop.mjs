// Process designer: Rodney Willis
// Transactional interpretation of a closed numeric grammar. No source evaluation.
import { lexicalCell, uint32Value, mutationValue, numericOperation } from './registration-cells.mjs';
export { numericOperation } from './registration-cells.mjs';
import { primitive } from './registration-origins.mjs';

// governs: B-08bf4e79
const operators = new Set(['+', '-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>', '>>>', '<', '<=', '>', '>=', '===', '!==']);
/** Validate every branch, including one reached only on the last iteration. */
// governs: B-08bf4e79
function scalarSyntax(node) {
  if (!node) return false;
  switch (node.type) {
    case 'literal': return node.literalType === 'number';
    case 'reference': return true;
    case 'binary': return operators.has(node.operator) && scalarSyntax(node.left) && scalarSyntax(node.right);
    case 'conditional': return scalarSyntax(node.test) && scalarSyntax(node.yes) && scalarSyntax(node.no);
    case 'unary': return ['~', '+', '-'].includes(node.operator) && scalarSyntax(node.value);
    case 'member': return !node.optional && node.receiver.type === 'reference' && !!node.key.expression && scalarSyntax(node.key.expression);
    default: return false;
  }
}

// governs: B-08bf4e79
function statementSyntax(node) {
  switch (node.type) {
    case 'block': return node.nodes.every(statementSyntax);
    case 'binding': return !node.hoisted && (!node.pattern || node.pattern.type === 'name' && node.pattern.name === node.name) && scalarSyntax(node.init);
    case 'assignment': return ['=', '+=', '-='].includes(node.operator) && (node.left.type === 'reference' || node.operator === '=' && scalarSyntax(node.left) && node.left.type === 'member') && scalarSyntax(node.right);
    case 'update': return ['++', '--'].includes(node.operator) && node.value.type === 'reference';
    case 'if': return scalarSyntax(node.test) && statementSyntax(node.yes) && (!node.no || statementSyntax(node.no));
    case 'loop': return node.init?.type === 'default' && node.init.target.type === 'name' && scalarSyntax(node.init.value) && scalarSyntax(node.test) && statementSyntax(node.update) && statementSyntax(node.body);
    default: return false;
  }
}

// An attempted summary owns copies until all numeric and storage checks succeed.
// governs: B-08bf4e79
class ScalarLoop {
  // governs: B-08bf4e79
  constructor(scope) {
    this.scope = scope;
    this.cells = new Map();
    this.storage = new Map();
    this.operations = 0;
  }
  // governs: B-08bf4e79
  read(name, locals) {
    if (locals.has(name)) {
      const value = lexicalCell(this.scope, name, locals).value?.value;
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError('uninitialized scalar local');
      return value;
    }
    const cell = lexicalCell(this.scope, name, locals);
    if (cell?.type !== 'cell' || cell.value.kind !== 'primitive' || cell.value.abstract || typeof cell.value.value !== 'number' || !Number.isFinite(cell.value.value)) throw new TypeError('unproved scalar cell');
    if (!this.cells.has(cell)) this.cells.set(cell, cell.value.value);
    return this.cells.get(cell);
  }
  // governs: B-08bf4e79
  array(name, locals) {
    const value = lexicalCell(this.scope, name, locals)?.value;
    if (value?.kind !== 'sequence' || !value.typed || !value.pureStorage || value.element || value.contextArgv || !value.elements.every(v => v.kind === 'primitive' && !v.abstract && typeof v.value === 'number')) throw new TypeError('unowned typed storage');
    if (!this.storage.has(value)) this.storage.set(value, value.elements.map(v => v.value));
    return this.storage.get(value);
  }
  // governs: B-08bf4e79
  expression(node, locals) {
    if (++this.operations > 50000) throw new RangeError('scalar summary bound');
    switch (node.type) {
      case 'literal': return Number(node.value.replaceAll('_', ''));
      case 'reference': return this.read(node.name, locals);
      case 'binary': return numericOperation(node.operator, this.expression(node.left, locals), this.expression(node.right, locals));
      case 'conditional': return this.expression(node.test, locals) ? this.expression(node.yes, locals) : this.expression(node.no, locals);
      case 'unary': {
        const value = this.expression(node.value, locals);
        return node.operator === '~' ? ~value : node.operator === '-' ? -value : +value;
      }
      case 'member': {
        const array = this.array(node.receiver.name, locals), index = this.expression(node.key.expression, locals);
        if (!Number.isInteger(index) || index < 0 || index >= array.length) throw new RangeError('unproved typed index');
        return array[index];
      }
      default: throw new TypeError('unrecognized scalar expression');
    }
  }
  // governs: B-08bf4e79
  assign(node, value, locals) {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError('unproved numeric result');
    if (node.type === 'reference') {
      if (locals.has(node.name)) {
        if (locals.get(node.name).constant) throw new TypeError('constant scalar assignment');
        locals.get(node.name).value = primitive(value);
      } else {
        if (this.scope.get(node.name)?.constant) throw new TypeError('constant scalar assignment');
        this.read(node.name, locals); this.cells.set(this.scope.get(node.name), value);
      }
    } else {
      const array = this.array(node.receiver.name, locals), index = this.expression(node.key.expression, locals);
      if (!Number.isInteger(index) || index < 0 || index >= array.length) throw new RangeError('unproved typed index');
      array[index] = uint32Value(primitive(value)).value;
    }
  }
  // governs: B-08bf4e79
  statement(node, locals) {
    switch (node.type) {
      case 'block': {
        const inner = new Map(locals);
        for (const entry of node.nodes) if (entry.type === 'binding') inner.set(entry.name, { type: 'uninitialized' });
        for (const entry of node.nodes) this.statement(entry, inner);
        break;
      }
      case 'binding': locals.set(node.name, { type: 'cell', value: primitive(this.expression(node.init, locals)), constant: node.declaration === 'const' }); break;
      case 'assignment': {
        const value = this.expression(node.right, locals);
        this.assign(node.left, node.operator === '=' ? value : mutationValue(node.operator, primitive(this.expression(node.left, locals)), primitive(value)).value, locals);
        break;
      }
      case 'update': this.assign(node.value, this.read(node.value.name, locals) + (node.operator === '++' ? 1 : -1), locals); break;
      case 'if': { const branch = this.expression(node.test, locals) ? node.yes : node.no; if (branch) this.statement(branch, locals); break; }
      case 'loop': {
        const inner = new Map(locals); inner.set(node.init.target.name, { value: undefined });
        inner.set(node.init.target.name, { type: 'cell', value: primitive(this.expression(node.init.value, inner)), constant: node.declaration === 'const' });
        let count = 0;
        while (this.expression(node.test, inner)) {
          if (++count > 1000) throw new RangeError('scalar loop bound');
          this.statement(node.body, inner); this.statement(node.update, inner);
        }
        break;
      }
      default: throw new TypeError('unrecognized scalar statement');
    }
  }
  // governs: B-08bf4e79
  commit() {
    for (const [cell, value] of this.cells) cell.value = primitive(value);
    for (const [array, values] of this.storage) array.elements = values.map(primitive);
    return { cells: [...this.cells.keys()], operations: this.operations };
  }
}

/** Unsupported syntax or origin loses only the optimization, never an effect. */
// governs: B-08bf4e79
export function summarizeScalarLoop(node, scope) {
  if (!statementSyntax(node)) return null;
  const summary = new ScalarLoop(scope);
  try { summary.statement(node, new Map()); }
  catch (error) { if (error instanceof TypeError || error instanceof RangeError) return null; throw error; }
  return summary.commit();
}
