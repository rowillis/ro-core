// Process designer: Rodney Willis
// Dependency-free ZIP write and read. Store compression only — the archive is
// a distribution format, not a size contest, and store round-trips without a
// native zipper. Local headers use a zero DOS timestamp so two runs of the
// same tree produce the same bytes.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// governs: none
const CRC_TABLE = new Uint32Array(256);
// governs: none
for (let index = 0; index < 256; index += 1) {
  let crc = index;
  for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
  CRC_TABLE[index] = crc >>> 0;
}

// governs: none
export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// governs: none
function u16(value) {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16LE(value, 0);
  return buffer;
}

// governs: none
function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value >>> 0, 0);
  return buffer;
}

// governs: none
function asBuffer(value) {
  return Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8");
}

// governs: none
function writeAtomic(path, buffer) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${Date.now().toString(36)}`;
  writeFileSync(temporary, buffer);
  try {
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** `files` is a map of zip-path -> Buffer|string. Paths are stored with `/`. */
// governs: B-38dc0d7d, B-75295548, B-948bce68
export function writeZip(path, files) {
  const normalized = new Map();
  for (const [name, value] of Object.entries(files)) {
    const key = name.replaceAll("\\", "/");
    if (normalized.has(key)) throw new Error(`duplicate zip path after normalization: ${key}`);
    normalized.set(key, value);
  }
  const names = [...normalized.keys()].sort();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const name of names) {
    const data = asBuffer(normalized.get(name));
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.concat([
      u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0),
      u32(crc), u32(data.length), u32(data.length), u16(nameBuf.length), u16(0),
      nameBuf, data,
    ]);
    const central = Buffer.concat([
      u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0),
      u32(crc), u32(data.length), u32(data.length),
      u16(nameBuf.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset),
      nameBuf,
    ]);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const directory = Buffer.concat(centrals);
  const eocd = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(names.length), u16(names.length),
    u32(directory.length), u32(offset), u16(0),
  ]);
  const zip = Buffer.concat([...locals, directory, eocd]);
  writeAtomic(path, zip);
  return zip.length;
}

// governs: B-6c2e91c1, B-948bce68
export function readZip(path) {
  const buffer = readFileSync(path);
  if (buffer.length < 22) throw new Error(`not a zip: ${path}`);
  let eocd = buffer.length - 22;
  while (eocd >= 0 && buffer.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
  if (eocd < 0) throw new Error(`not a zip: ${path}`);
  const entries = buffer.readUInt16LE(eocd + 10);
  let cursor = buffer.readUInt32LE(eocd + 16);
  const files = Object.create(null);
  const seen = new Set();
  for (let index = 0; index < entries; index += 1) {
    if (cursor < 0 || cursor + 46 > eocd) throw new Error(`bad central directory in ${path}`);
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error(`bad central directory in ${path}`);
    const method = buffer.readUInt16LE(cursor + 10);
    const stored = buffer.readUInt32LE(cursor + 16);
    const compressed = buffer.readUInt32LE(cursor + 20);
    const uncompressed = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    if (cursor + 46 + nameLength + extraLength + commentLength > eocd) {
      throw new Error(`bad central directory entry bounds in ${path}`);
    }
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    const norm = name.replaceAll("\\", "/");
    if (seen.has(norm) || Object.hasOwn(files, name)) {
      throw new Error(`duplicate zip member: ${name}`);
    }
    seen.add(norm);
    if (method !== 0) throw new Error(`unsupported zip method ${method} for ${name}`);
    if (uncompressed !== compressed) throw new Error(`zip size mismatch for ${name}`);
    if (localOffset + 30 > eocd || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`bad local file header for ${name}`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    if (start > eocd || start + compressed > eocd) throw new Error(`zip member ${name} overruns the archive`);
    const bytes = Buffer.from(buffer.subarray(start, start + compressed));
    if (crc32(bytes) !== stored) throw new Error(`zip CRC mismatch for ${name}`);
    files[name] = bytes;
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}
