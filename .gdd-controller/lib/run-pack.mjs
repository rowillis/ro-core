// Process designer: Rodney Willis
// Packed storage form of a goal test-run record: `{ storage: 'packed-1', body }`.
// `packRecord` rewrites a logical schema 2.0 record into a smaller body and
// `unpackRecord` reverses every step exactly, so a packed record reads back to
// the record the writer built and every receipt that fingerprints it still
// matches. Four lossless steps; every other field is stored as it is:
//   1. a native invocation's `instances` are left out (`instances_derived: true`)
//      and rebuilt from its native observation by the writer's own derivation;
//   2. `tests` of `native_observation` and `native_fresh` become `test_rows`, one
//      row `[plan index of the leaf, file, project, isolated, [[name, outcome], ...]]`
//      per run of consecutive tests, each test `id` recomputed on unpack;
//   3. `rejected_reports[].raw` text becomes `raw_deflated: [UTF-8 bytes, base64]`;
//   4. `inputs.files` becomes `file_rows`, path-sorted `[shared prefix length,
//      path suffix, base64url SHA-256]`.
// A value a step cannot reproduce exactly stays where it was, in its logical form.
// A file that is not exactly this form is refused `test_run_unreadable`; nothing
// is guessed or repaired. Pure: no file, network or clock access.
import { deflateSync, inflateSync } from 'node:zlib';
import { isDeepStrictEqual } from 'node:util';
import { ControllerError, fingerprint } from './core.mjs';
// testruns.mjs imports this module too. The cycle is safe because each side uses
// the other only inside function bodies, through hoisted function declarations.
import { nativeRuntimeReport, runtimeInstances } from './testruns.mjs';

// governs: none
const STORAGE = 'packed-1';
// governs: none
const OUTCOMES = new Set(['pass', 'fail', 'skip', 'todo']);
// governs: none
const TEST_KEYS = ['id', 'leaf', 'file', 'project', 'name', 'outcome', 'isolated'];
// governs: none
const MAX_INFLATED_BYTES = 256 * 1024 * 1024;
/**
 * What one unpacked record may expand to, so a small crafted file is refused instead of exhausting memory.
 * A plain record cannot grow past its file size; these bound what a packed one can.
 */
// governs: B-69856dc1
const MAX_RECORD_INFLATED_BYTES = 256 * 1024 * 1024;
// governs: B-69856dc1
const MAX_RECORD_TESTS = 500000;
// governs: B-69856dc1
const MAX_PATH_CHARS = 4096;
// governs: B-69856dc1
const MAX_RECORD_PATH_CHARS = 64 * 1024 * 1024;
// governs: none
const HEX_HASH = /^[0-9a-f]{64}$/;
// governs: none
const BASE64URL_HASH = /^[A-Za-z0-9_-]{43}$/;

/** A stored run file that is not exactly the packed form. */
// governs: B-69856dc1
export class RunPackError extends ControllerError {
  constructor(message, details = {}) {
    super('test_run_unreadable', message, details);
    this.name = 'RunPackError';
  }
}

// governs: none
function refuse(message) {
  throw new RunPackError('packed test run ' + message);
}

// governs: none
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** True for any object that claims a storage form, so a malformed packed file is refused rather than read as plain. */
// governs: B-69856dc1
export function isPackedFile(value) {
  return isObject(value) && Object.hasOwn(value, 'storage');
}

/** The instances the writer builds for a native invocation. Native results carry no source registration, so binding never reads the workspace, files or registrations. */
// governs: B-8434a42f
function deriveNativeInstances(observation, invocationId) {
  return runtimeInstances(null, [], [], nativeRuntimeReport(observation), invocationId);
}

// governs: none
function derivable(observation) {
  return isObject(observation) && Array.isArray(observation.tests) && observation.tests.every(isObject);
}

// governs: none
function rebuildableTest(test, leafIndex) {
  if (!isObject(test) || Object.keys(test).length !== TEST_KEYS.length || !TEST_KEYS.every(key => Object.hasOwn(test, key))) return false;
  const { id, leaf, file, project, name, outcome, isolated } = test;
  return [leaf, file, project, name].every(value => typeof value === 'string') && typeof isolated === 'boolean'
    && OUTCOMES.has(outcome) && leafIndex.has(leaf) && id === fingerprint({ leaf, file, project, name });
}

/** One row per run of consecutive tests of the same process, file, project and isolation; null when any test cannot be rebuilt exactly. */
// governs: B-8434a42f
function packTestRows(observation) {
  const { plan, tests } = observation;
  if (!Array.isArray(plan) || !Array.isArray(tests)) return null;
  const leafIndex = new Map();
  plan.forEach((leaf, index) => {
    if (isObject(leaf) && typeof leaf.id === 'string' && !leafIndex.has(leaf.id)) leafIndex.set(leaf.id, index);
  });
  const rows = [];
  let row = null;
  for (const test of tests) {
    if (!rebuildableTest(test, leafIndex)) return null;
    const index = leafIndex.get(test.leaf);
    if (!row || row[0] !== index || row[1] !== test.file || row[2] !== test.project || row[3] !== test.isolated) {
      row = [index, test.file, test.project, test.isolated, []];
      rows.push(row);
    }
    row[4].push([test.name, test.outcome]);
  }
  return rows;
}

// governs: B-69856dc1
function unpackTestRows(rows, plan, at, spent) {
  if (!Array.isArray(rows)) refuse(at + '.test_rows is not an array');
  if (!Array.isArray(plan)) refuse(at + '.test_rows has no plan to resolve leaf indexes against');
  const tests = [];
  rows.forEach((row, number) => {
    const where = at + '.test_rows[' + number + ']';
    if (!Array.isArray(row) || row.length !== 5) refuse(where + ' is not [leaf index, file, project, isolated, tests]');
    const [index, file, project, isolated, pairs] = row;
    const leaf = Number.isSafeInteger(index) && index >= 0 ? plan[index]?.id : undefined;
    if (typeof leaf !== 'string') refuse(where + ' names leaf index ' + JSON.stringify(index) + ', outside the ' + plan.length + ' process plan');
    if (typeof file !== 'string' || typeof project !== 'string' || typeof isolated !== 'boolean' || !Array.isArray(pairs)) refuse(where + ' has a file, project, isolation flag or test list of the wrong type');
    spent.tests += pairs.length;
    if (spent.tests > MAX_RECORD_TESTS) refuse(at + ' holds more than ' + MAX_RECORD_TESTS + ' tests in all');
    for (const pair of pairs) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string') refuse(where + ' holds a test that is not [name, outcome]');
      const [name, outcome] = pair;
      if (!OUTCOMES.has(outcome)) refuse(where + ' test ' + JSON.stringify(name) + ' has outcome ' + JSON.stringify(outcome) + ', outside pass, fail, skip, todo');
      tests.push({ id: fingerprint({ leaf, file, project, name }), leaf, file, project, name, outcome, isolated });
    }
  });
  return tests;
}

// governs: B-8434a42f
function deflateText(text) {
  const bytes = Buffer.from(text, 'utf8');
  return [bytes.length, deflateSync(bytes, { level: 9 }).toString('base64')];
}

/** Text exactly as packed. The stated byte length bounds the output, so a crafted file cannot expand without limit. */
// governs: B-69856dc1
function inflateText(entry, at, spent) {
  if (!Array.isArray(entry) || entry.length !== 2) refuse(at + ' is not [byte length, base64]');
  const [length, data] = entry;
  if (!Number.isSafeInteger(length) || length < 0 || typeof data !== 'string') refuse(at + ' has a byte length or data of the wrong type');
  if (length > MAX_INFLATED_BYTES) refuse(at + ' states ' + length + ' bytes, over the ' + MAX_INFLATED_BYTES + ' byte limit');
  const compressed = Buffer.from(data, 'base64');
  if (compressed.toString('base64') !== data) refuse(at + ' is not canonical base64');
  let result;
  try {
    // maxOutputLength must be at least 1; an empty text still has to inflate to nothing.
    result = inflateSync(compressed, { maxOutputLength: Math.max(length, 1), info: true });
  } catch (error) {
    refuse(at + (error.code === 'ERR_BUFFER_TOO_LARGE' ? ' inflates to more than its stated ' + length + ' bytes' : ' does not inflate: ' + error.message));
  }
  // zlib stops at the end of the stream and ignores what follows; bytesWritten is how much it consumed.
  if (result.engine.bytesWritten !== compressed.length) refuse(at + ' has bytes after the end of its deflate stream');
  const inflated = result.buffer;
  if (inflated.length !== length) refuse(at + ' inflates to ' + inflated.length + ' bytes, not its stated ' + length);
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(inflated);
  } catch (error) {
    refuse(at + ' inflates to bytes that are not UTF-8: ' + error.message);
  }
}

// governs: B-8434a42f
function packReport(report) {
  if (!isObject(report) || typeof report.raw !== 'string' || !report.raw.isWellFormed()) return report;
  const packed = { ...report };
  delete packed.raw;
  packed.raw_deflated = deflateText(report.raw);
  return packed;
}

// governs: B-69856dc1
function unpackReport(packed, at, spent) {
  if (!isObject(packed) || !Object.hasOwn(packed, 'raw_deflated')) return packed;
  if (Object.hasOwn(packed, 'raw')) refuse(at + ' carries both raw and raw_deflated');
  const report = { ...packed };
  delete report.raw_deflated;
  report.raw = inflateText(packed.raw_deflated, at + '.raw_deflated', spent);
  return report;
}

// governs: B-8434a42f
function packObservation(observation) {
  if (!isObject(observation)) return observation;
  const packed = { ...observation };
  const rows = packTestRows(observation);
  if (rows) {
    delete packed.tests;
    packed.test_rows = rows;
  }
  if (Array.isArray(observation.rejected_reports)) packed.rejected_reports = observation.rejected_reports.map(packReport);
  return packed;
}

// governs: B-69856dc1
function unpackObservation(packed, at, spent) {
  if (!isObject(packed)) return packed;
  const observation = { ...packed };
  if (Object.hasOwn(packed, 'test_rows')) {
    if (Object.hasOwn(packed, 'tests')) refuse(at + ' carries both tests and test_rows');
    delete observation.test_rows;
    observation.tests = unpackTestRows(packed.test_rows, packed.plan, at, spent);
  }
  if (Array.isArray(packed.rejected_reports)) observation.rejected_reports = packed.rejected_reports.map((report, number) => unpackReport(report, at + '.rejected_reports[' + number + ']', spent));
  return observation;
}

// governs: B-8434a42f, B-b16a6272
function packInvocation(invocation) {
  if (!isObject(invocation)) return invocation;
  const packed = { ...invocation };
  const observation = invocation.native_observation;
  // Node retry invocations carry no native_observation and pack their instances,
  // node_selected, node_fresh and narrowing_basis fields losslessly as-is.
  if (isObject(observation) && !Object.hasOwn(invocation, 'node_fresh') && !Object.hasOwn(invocation, 'node_selected')) {
    packed.native_observation = packObservation(observation);
    if (Array.isArray(invocation.instances) && typeof invocation.invocation_id === 'string' && derivable(observation)
      && isDeepStrictEqual(deriveNativeInstances(observation, invocation.invocation_id), invocation.instances)) {
      delete packed.instances;
      packed.instances_derived = true;
    }
  }
  if (isObject(invocation.native_fresh)) packed.native_fresh = packObservation(invocation.native_fresh);
  return packed;
}

// governs: B-69856dc1, B-b16a6272
function unpackInvocation(packed, at, spent) {
  if (!isObject(packed)) return packed;
  const invocation = { ...packed };
  if (isObject(packed.native_observation)) invocation.native_observation = unpackObservation(packed.native_observation, at + '.native_observation', spent);
  if (isObject(packed.native_fresh)) invocation.native_fresh = unpackObservation(packed.native_fresh, at + '.native_fresh', spent);
  if (Object.hasOwn(packed, 'instances_derived')) {
    if (packed.instances_derived !== true) refuse(at + '.instances_derived is not true');
    if (Object.hasOwn(packed, 'instances')) refuse(at + ' carries both instances and instances_derived');
    if (Object.hasOwn(packed, 'node_fresh') || Object.hasOwn(packed, 'node_selected')) refuse(at + ' derives native instances alongside node retry fields');
    if (typeof packed.invocation_id !== 'string' || !derivable(invocation.native_observation)) refuse(at + ' derives instances without an invocation id and a native observation');
    delete invocation.instances_derived;
    invocation.instances = deriveNativeInstances(invocation.native_observation, packed.invocation_id);
  }
  return invocation;
}

// governs: none
function sharedPrefixLength(left, right) {
  let length = 0;
  while (length < left.length && length < right.length && left[length] === right[length]) length += 1;
  return length;
}

/** `files` becomes path-sorted rows, or stays as it is when any hash is not a lowercase SHA-256. */
// governs: B-8434a42f
function packInputs(inputs) {
  if (!isObject(inputs) || !isObject(inputs.files)) return inputs;
  const rows = [];
  let previous = '';
  for (const path of Object.keys(inputs.files).sort()) {
    const hash = inputs.files[path];
    if (typeof hash !== 'string' || !HEX_HASH.test(hash)) return inputs;
    const shared = sharedPrefixLength(previous, path);
    rows.push([shared, path.slice(shared), Buffer.from(hash, 'hex').toString('base64url')]);
    previous = path;
  }
  const packed = { ...inputs };
  delete packed.files;
  packed.file_rows = rows;
  return packed;
}

// governs: B-69856dc1
function expandHash(text, at) {
  const bytes = typeof text === 'string' && BASE64URL_HASH.test(text) ? Buffer.from(text, 'base64url') : null;
  if (bytes?.length !== 32 || bytes.toString('base64url') !== text) refuse(at + ' hash is not a canonical 43 character base64url SHA-256');
  return bytes.toString('hex');
}

// governs: B-69856dc1
function unpackInputs(packed, spent) {
  if (!isObject(packed) || !Object.hasOwn(packed, 'file_rows')) return packed;
  if (Object.hasOwn(packed, 'files')) refuse('inputs carries both files and file_rows');
  if (!Array.isArray(packed.file_rows)) refuse('inputs.file_rows is not an array');
  const entries = [];
  let previous = '';
  packed.file_rows.forEach((row, number) => {
    const at = 'inputs.file_rows[' + number + ']';
    if (!Array.isArray(row) || row.length !== 3) refuse(at + ' is not [shared prefix length, path suffix, hash]');
    const [shared, suffix, hash] = row;
    if (!Number.isSafeInteger(shared) || shared < 0 || shared > previous.length) refuse(at + ' shares ' + JSON.stringify(shared) + ' characters with a previous path of ' + previous.length);
    if (typeof suffix !== 'string') refuse(at + ' path suffix is not a string');
    const path = previous.slice(0, shared) + suffix;
    if (path.length > MAX_PATH_CHARS) refuse(at + ' path is ' + path.length + ' characters, over the ' + MAX_PATH_CHARS + ' character limit');
    spent.paths += path.length;
    if (spent.paths > MAX_RECORD_PATH_CHARS) refuse(at + ' brings the input paths of the record to ' + spent.paths + ' characters, over the ' + MAX_RECORD_PATH_CHARS + ' character limit');
    if (number > 0 && !(previous < path)) refuse(at + ' path ' + JSON.stringify(path) + ' does not follow the previous path in order');
    entries.push([path, expandHash(hash, at)]);
    previous = path;
  });
  const inputs = { ...packed };
  delete inputs.file_rows;
  inputs.files = Object.fromEntries(entries);
  return inputs;
}

// governs: B-8434a42f
function packGroup(group) {
  return isObject(group) && Array.isArray(group.invocations) ? { ...group, invocations: group.invocations.map(packInvocation) } : group;
}

// governs: B-69856dc1
function unpackGroup(group, at, spent) {
  return isObject(group) && Array.isArray(group.invocations)
    ? { ...group, invocations: group.invocations.map((invocation, number) => unpackInvocation(invocation, at + '.invocations[' + number + ']', spent)) }
    : group;
}

/**
 * The packed storage form of a logical test-run record. Subtrees no step touches
 * are shared with `record`, not copied; `record` is never modified. A record that
 * violates the test-run schema may not read back equal: the writer compares.
 */
// governs: B-8434a42f
export function packRecord(record) {
  if (!isObject(record)) throw new RunPackError('cannot pack a value that is not a test run record object');
  const body = { ...record };
  if (Array.isArray(record.groups)) body.groups = record.groups.map(packGroup);
  if (Object.hasOwn(record, 'inputs')) body.inputs = packInputs(record.inputs);
  return { storage: STORAGE, body };
}

/** The text the reports of one record state, summed before any of it is inflated. */
// governs: B-69856dc1
function refuseOversizedText(groups) {
  let stated = 0;
  for (const group of groups) {
    for (const invocation of isObject(group) && Array.isArray(group.invocations) ? group.invocations : []) {
      for (const key of ['native_observation', 'native_fresh']) {
        const reports = isObject(invocation) && isObject(invocation[key]) && Array.isArray(invocation[key].rejected_reports) ? invocation[key].rejected_reports : [];
        for (const report of reports) {
          const length = isObject(report) && Array.isArray(report.raw_deflated) ? report.raw_deflated[0] : 0;
          if (Number.isSafeInteger(length) && length > 0) stated += length;
        }
      }
    }
  }
  if (stated > MAX_RECORD_INFLATED_BYTES) refuse('reports state ' + stated + ' bytes of text, over the ' + MAX_RECORD_INFLATED_BYTES + ' byte limit for a record');
}

/** The logical record a packed file stands for. Refuses anything that is not exactly the packed form with `test_run_unreadable`. */
// governs: B-69856dc1
export function unpackRecord(file) {
  if (!isObject(file)) refuse('file is not a JSON object');
  if (file.storage !== STORAGE) refuse('file storage is ' + JSON.stringify(file.storage) + ', not "' + STORAGE + '"');
  const keys = Object.keys(file).sort();
  if (keys.length !== 2 || keys[0] !== 'body' || keys[1] !== 'storage') refuse('file has keys ' + JSON.stringify(keys) + ', not exactly storage and body');
  if (!isObject(file.body)) refuse('body is not an object');
  const record = { ...file.body };
  const spent = { tests: 0, paths: 0 };
  if (Array.isArray(file.body.groups)) refuseOversizedText(file.body.groups);
  if (Array.isArray(file.body.groups)) record.groups = file.body.groups.map((group, number) => unpackGroup(group, 'groups[' + number + ']', spent));
  if (Object.hasOwn(file.body, 'inputs')) record.inputs = unpackInputs(file.body.inputs, spent);
  return record;
}
