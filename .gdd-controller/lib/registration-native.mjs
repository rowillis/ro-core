// Process designer: Rodney Willis
import * as filesystem from 'node:fs';
import * as filesystemPromises from 'node:fs/promises';
import { sep, delimiter } from 'node:path';
import { builtinModules, isBuiltin } from 'node:module';
import { originValue, primitive, scalar, unknown, builtin } from './registration-origins.mjs';

// Closed per-slot contracts own native identity, separate from source execution.
// governs: B-08bf4e79, B-a3669d30
export class NativeOrigins {
  // governs: B-08bf4e79, B-a3669d30
  constructor(context) { this.context = context; this.namespaces = new Map(); this.processEnvs = new Map(); }
  // governs: B-08bf4e79, B-a3669d30
  standardMember(identity, member) {
    const methods = {
      Object: ['getOwnPropertyDescriptor', 'getOwnPropertyDescriptors', 'getOwnPropertyNames', 'getPrototypeOf', 'assign', 'keys', 'values', 'entries', 'fromEntries', 'hasOwn', 'freeze', 'create', 'defineProperty', 'defineProperties', 'setPrototypeOf'],
      Reflect: ['get', 'getOwnPropertyDescriptor', 'getPrototypeOf', 'apply', 'construct', 'ownKeys', 'defineProperty', 'set', 'setPrototypeOf'],
      Number: ['isInteger', 'isSafeInteger', 'isFinite', 'parseInt', 'parseFloat'], String: ['raw'], Array: ['isArray', 'from'],
      JSON: ['parse', 'stringify'], Math: ['max', 'min', 'floor', 'ceil', 'round', 'abs'], Date: ['now','parse'],
      Promise: ['resolve', 'reject', 'all'], Buffer: ['from', 'isBuffer'], console: ['error', 'warn'],
      'process.stdout': ['write'], 'process.stderr': ['write'],
    };
    if (methods[identity]?.includes(member)) return builtin(`${identity}.${member}`);
    if (['POSITIVE_INFINITY', 'NEGATIVE_INFINITY', 'MAX_SAFE_INTEGER'].includes(member) && identity === 'Number') return this.context.globals && !this.context.globals.invalidated ? primitive(Number[member]) : unknown('unproved startup native constant');
    return unknown(`builtin member ${identity}.${member}`);
  }
  // Only established native inventories; no analyzed source is evaluated.
  // governs: B-08bf4e79
  inventory(identity) {
    if (!['node:fs','node:fs/promises'].includes(identity)) throw new TypeError('unsupported native inventory');
    return Object.getOwnPropertyNames(identity === 'node:fs' ? filesystem : filesystemPromises).filter(name => name !== 'default');
  }
  // Imported ordinary members have signatures, not a module-wide data axiom.
  // governs: B-08bf4e79, B-a3669d30
  namespace(identity) {
    const key = isBuiltin(identity) && !identity.startsWith('node:') ? 'node:'+identity : identity;
    if (!this.namespaces.has(key)) this.namespaces.set(key,originValue('namespace',{identity:key,properties:new Map()}));
    return this.namespaces.get(key);
  }
  // governs: B-08bf4e79, B-a3669d30
  member(identity, member) {
    const module = identity.replace(/^node:/, '');
    if(module==='module' && member==='builtinModules')return originValue('sequence',{elements:builtinModules.map(primitive)});
    if (module === 'test' && ['after', 'before', 'beforeEach', 'afterEach'].includes(member)) return builtin('test.' + member);
    if (module === 'process') {
      if(member==='argv')return this.context.argv;
      if (['pid','ppid'].includes(member)) return scalar('number');
      if (['version','platform','arch'].includes(member)) return scalar('text');
      if (member === 'env') { let value = this.processEnvs.get(identity); if (!value) {value=originValue('record',{properties:new Map(),index:scalar('text'),contextEnvironment:true});this.processEnvs.set(identity,value);} return value; }
      if (member === 'versions') return originValue('record',{properties:new Map([['node',scalar('text')]])});
      if (['cwd','kill','on','getuid','getBuiltinModule','exit','stdout','stderr'].includes(member)) return builtin('process.'+member);
    }
    if (module === 'module' && ['createRequire', '_load'].includes(member)) return originValue('loader', { identity: module + '.' + member });
    if (module === 'vm') {
      if (['runInThisContext','runInNewContext','runInContext','compileFunction'].includes(member)) return originValue('evaluator', { identity: 'vm.' + member });
      if (['Script','createContext','isContext'].includes(member)) return builtin('vm.' + member);
    }
    if (module === 'fs' && member === 'promises') return this.namespace('node:fs/promises');
    const methods = {
      fs: ['existsSync', 'mkdirSync', 'mkdtempSync', 'mkdtemp', 'mkdtempDisposableSync', 'writeFileSync', 'appendFileSync', 'readFileSync', 'readdirSync', 'statSync', 'lstatSync', 'realpathSync', 'chmodSync', 'rmSync', 'renameSync', 'accessSync', 'unlinkSync', 'copyFileSync'],
      'fs/promises': ['mkdtemp', 'mkdtempDisposable', 'mkdir', 'readFile', 'writeFile', 'readdir', 'stat', 'lstat', 'realpath', 'chmod', 'rm', 'rename', 'access'],
      path: ['join', 'resolve', 'dirname', 'basename', 'extname', 'relative', 'isAbsolute', 'normalize'],
      os: ['tmpdir', 'homedir'], url: ['fileURLToPath', 'pathToFileURL'],
      module: ['isBuiltin', 'syncBuiltinESMExports'], http:['createServer'], 'child_process':['spawnSync','execFileSync'], crypto: ['createHash', 'randomUUID'],
      'assert/strict': ['equal', 'deepEqual', 'ok', 'throws', 'match'],
    };
    if (methods[module]?.includes(member)) return builtin(`${module}.${member}`);
    if (module === 'path' && ['sep', 'delimiter'].includes(member)) return primitive(member === 'sep' ? sep : delimiter);
    if (module === 'fs' && member === 'constants') return originValue('record', { properties: new Map(['F_OK', 'R_OK', 'W_OK', 'X_OK'].map(k => [k, primitive(filesystem.constants[k])])) });
    return unknown(`external member ${identity}:${member}`);
  }
}
