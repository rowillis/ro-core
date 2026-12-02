// Process designer: Rodney Willis
// Unknown is a value, never the absence of a value or an ordinary callable.
// governs: B-08bf4e79
export function originValue(kind, fields = {}) {
  if (!['Unknown', 'primitive', 'callable', 'evaluator', 'loader', 'record', 'sequence', 'descriptor', 'namespace', 'registration', 'union', 'regex', 'builtin', 'prototype', 'bound', 'collection', 'bottom', 'abrupt','json','promise'].includes(kind)) {
    throw new TypeError(`unrecognized origin kind: ${kind}`);
  }
  if (kind === 'record' && !(fields.properties instanceof Map)) throw new TypeError('record needs per-property origins');
  if (kind === 'sequence' && !Array.isArray(fields.elements)) throw new TypeError('sequence needs per-element origins');
  if (kind === 'descriptor' && !['value', 'get', 'set'].some(key => Object.hasOwn(fields, key))) throw new TypeError('descriptor needs value/get/set origins');
  return { ...fields, kind };
}

// Inspect the actual span: lex intentionally omits numeric tokens.
// governs: B-08bf4e79
export function literalKey(source, start, end) {
  const raw = source.slice(start, end).trim();
  if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end <= source.length && start < end) {
    if (/^(?:0|[1-9][0-9]*)$/.test(raw) && Number.isSafeInteger(Number(raw))) return originValue('primitive', { value: raw, span: [start, end] });
    if (/^(['"])[^\\\r\n]*\1$/.test(raw) && !raw.slice(1, -1).includes(raw[0])) return originValue('primitive', { value: raw.slice(1, -1), span: [start, end] });
  }
  return originValue('Unknown', { missing: 'literal key source span', span: [start, end] });
}

// governs: B-08bf4e79
export const primitive = value => originValue('primitive', { value });
// governs: B-08bf4e79
export const scalar = category => originValue('primitive', { abstract: true, category });
// governs: B-08bf4e79
export const unknown = missing => originValue('Unknown', { missing });
// governs: B-08bf4e79
export const choices = value => value.kind === 'union' ? value.values : [value];
export { normalValue, hasAbrupt, functionResult } from './registration-completion.mjs';
// A native/callback recipient or a stored alias can observe and mutate storage.
// governs: B-08bf4e79
export function escapeStorage(value, seen = new Set()) {
  if (!value || seen.has(value)) return;
  seen.add(value);
  if (value.iterator) value.freshIterator = false;
  if (value.typed) value.pureStorage = false;
  if (value.kind === 'union') value.values.forEach(v => escapeStorage(v, seen));
  if (value.kind === 'sequence') { value.elements.forEach(v => escapeStorage(v, seen)); escapeStorage(value.element, seen); }
  if (value.kind === 'record') for (const v of value.properties.values()) escapeStorage(v, seen);
}
// governs: B-08bf4e79
export const joinValues = values => {
  const flat = values.flatMap(choices).filter(v=>v.kind!=="bottom");
  const unique = flat.filter((v, i) => flat.findIndex(w => w === v || v.kind === 'primitive' && w.kind === 'primitive' && w.abstract === v.abstract && w.category === v.category && Object.is(w.value, v.value)) === i);
  return unique.length === 1 ? unique[0] : unique.length ? originValue('union', { values: unique }) : originValue('bottom');
};
// governs: B-08bf4e79
export const valueSignature = (value, seen=new Set()) => {
  if (seen.has(value)) return 'cycle'; seen.add(value);
  if (value.kind==='primitive') return value.abstract ? 'primitive:'+value.category : 'primitive:'+typeof value.value+':'+String(value.value);
  if (value.kind==='union') return 'union:'+value.values.map(v=>valueSignature(v,new Set(seen))).sort().join(',');
  if (value.kind==='sequence') return 'sequence:'+!!value.typed+':'+!!value.iterator+':'+value.elements.map(v=>valueSignature(v,new Set(seen))).join(',')+':'+(value.element?valueSignature(value.element,new Set(seen)):'');
  if (value.kind==='record') return 'record:'+ [...value.properties].map(([k,v])=>k+'='+valueSignature(v,new Set(seen))).sort().join(',')+':accessors:'+ [...(value.accessors?.keys()??[])].join(',');
  return value.kind+':'+(value.identity??'');
};
// governs: B-08bf4e79
export const data = value => choices(value).every(v => v.kind === 'primitive' || v.kind === 'regex' || v.kind==='json'
  || v.kind === 'sequence' && v.elements.every(data)
  || v.kind === 'record' && !v.accessors?.size && [...v.properties.values()].every(data));
// governs: B-08bf4e79
export const coercible = value => choices(value).every(v => v.kind==='primitive' || v.kind==='regex' || v.kind==='json' || v.kind==='sequence' && v.elements.every(coercible) && (!v.element || coercible(v.element)) || v.kind==='record' && !v.invalidated && !v.accessors?.size && !['valueOf','toString','toJSON'].some(key=>v.properties.has(key)) && [...v.properties.values()].every(coercible));
// governs: B-08bf4e79
export const text = value => choices(value).every(v => v.kind === 'primitive' && (v.abstract ? v.category === 'text' : v.value === undefined || typeof v.value === 'string'));
// governs: B-08bf4e79
export const truth = value => value.kind === 'primitive' ? value.abstract ? null : !!value.value : ['record','sequence','callable','builtin','bound','namespace','regex','descriptor','collection'].includes(value.kind) ? true : null;

// governs: B-08bf4e79
export const builtin = (identity, receiver = null) => originValue('builtin', { identity, receiver });

// Sequence iteration shares cursor identity across every consuming operation.
// governs: B-08bf4e79
export function* sequenceValues(value) {
  if (value.iterator && value.cursor === Infinity) return;
  const source = value.iteratorSource ?? value;
  if (value.iterator) value.freshIterator = false;
  const collection = value.collectionSource;
  if (collection) collection.activeIteration = (collection.activeIteration ?? 0) + 1;
  try {
    let index = value.iterator ? value.cursor ?? 0 : 0;
    while (index < source.elements.length) {
      const position = index++;
      if (value.iterator) value.cursor = index;
      const item = source.elements[position] ?? primitive(undefined);
      yield value.iteratorMode === 'keys' ? primitive(position)
        : value.iteratorMode === 'entries' ? originValue('sequence', { elements: [primitive(position), item] }) : item;
      if (value.iterator) index = value.cursor;
    }
    if (source.element && (!value.iterator || value.cursor !== Infinity)) {
      const element = source.element;
      if (value.iterator) { value.cursor = Infinity; value.element = null; }
      yield element;
    }
    if (value.iterator) { value.cursor = Infinity; value.element = null; }
  } finally { if (collection) collection.activeIteration--; }
}

// Primitive collection keys use SameValueZero; object keys retain origin identity.
// governs: B-08bf4e79
export function sameCollectionKey(left, right) {
  if (left.kind === 'primitive' && right.kind === 'primitive') return left.value === right.value || Number.isNaN(left.value) && Number.isNaN(right.value);
  if (left.kind === 'builtin' && right.kind === 'builtin') return left.identity === right.identity && left.receiver === right.receiver;
  return left === right;
}
