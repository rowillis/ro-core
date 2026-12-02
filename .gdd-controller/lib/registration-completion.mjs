// Process designer: Rodney Willis
import { choices, joinValues, originValue, primitive } from './registration-origins.mjs';
// Abrupt paths remain completions; consumers operate only on normal paths.
// governs: B-08bf4e79
export function normalValue(value) { return joinValues(choices(value).filter(v => v.kind !== 'abrupt')); }
// governs: B-08bf4e79
export function hasAbrupt(value) { return choices(value).some(v => v.kind === 'abrupt'); }
// governs: B-08bf4e79
export function functionResult(result) { return result.control === 'throw' ? originValue('abrupt') : result.value; }

// governs: B-08bf4e79
export function completion(control = 'normal', value = primitive(undefined)) {
  if (!['normal','return','throw','break','continue','pending'].includes(control)) throw new TypeError('unrecognized completion control');
  return { control, value };
}
