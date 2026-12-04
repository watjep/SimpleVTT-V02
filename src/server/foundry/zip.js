// Reads ZIP archives (how Foundry VTT modules are shared) without loading the whole file. Stored and deflated
// entries, ZIP64 included. No dependencies.
import { openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

export class ZipError extends Error {}

const EOCD = 0x06054b50, EOCD64 = 0x06064b50, LOC64 = 0x07064b50, CEN = 0x02014b50, LOC = 0x04034b50;
const MAX_ENTRY = 512 * 1024 * 1024;

/** Opens a ZIP file. Returns {names, has(name), size(name), read(name), close()}. Names use "/". */
export function openZip(path) {
  const fd = openSync(path, 'r');
  try {
    return readDirectory(fd);
  } catch (e) {
    closeSync(fd);
    throw e instanceof ZipError ? e : new ZipError(`This is not a ZIP file we can read (${e.message}).`);
  }
}

function readAt(fd, pos, len) {
  const b = Buffer.alloc(len);
  let got = 0;
  while (got < len) {
    const n = readSync(fd, b, got, len - got, pos + got);
    if (n === 0) throw new ZipError('The ZIP file ends early.');
    got += n;
  }
  return b;
}

function readDirectory(fd) {
  const size = fstatSync(fd).size;
  const tailLen = Math.min(size, 65557);
  const tail = readAt(fd, size - tailLen, tailLen);
  let at = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === EOCD) { at = i; break; }
  if (at < 0) throw new ZipError('This is not a ZIP file.');
  let count = tail.readUInt16LE(at + 10);
  let cdSize = tail.readUInt32LE(at + 12);
  let cdOffset = tail.readUInt32LE(at + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locAt = at - 20;
    if (locAt < 0 || tail.readUInt32LE(locAt) !== LOC64) throw new ZipError('The ZIP64 directory is missing.');
    const z64 = readAt(fd, Number(tail.readBigUInt64LE(locAt + 8)), 56);
    if (z64.readUInt32LE(0) !== EOCD64) throw new ZipError('The ZIP64 directory is damaged.');
    count = Number(z64.readBigUInt64LE(32));
    cdSize = Number(z64.readBigUInt64LE(40));
    cdOffset = Number(z64.readBigUInt64LE(48));
  }
  if (cdOffset + cdSize > size || cdSize > 64 * 1024 * 1024) throw new ZipError('The ZIP directory is damaged.');
  const cd = readAt(fd, cdOffset, cdSize);
  const entries = new Map();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== CEN) throw new ZipError('The ZIP directory is damaged.');
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    let comp = cd.readUInt32LE(p + 20);
    let plain = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30), commentLen = cd.readUInt16LE(p + 32);
    let local = cd.readUInt32LE(p + 42);
    const name = cd.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nameLen).replace(/\\/g, '/');
    // ZIP64 sizes and offset live in extra field 0x0001, in this order, for those that overflowed.
    let e = p + 46 + nameLen;
    const eEnd = e + extraLen;
    while (e + 4 <= eEnd) {
      const id = cd.readUInt16LE(e), len = cd.readUInt16LE(e + 2);
      if (id === 1) {
        let q = e + 4;
        if (plain === 0xffffffff) { plain = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (comp === 0xffffffff) { comp = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (local === 0xffffffff) { local = Number(cd.readBigUInt64LE(q)); q += 8; }
      }
      e += 4 + len;
    }
    if (!name.endsWith('/')) entries.set(name, { name, flags, method, comp, plain, local });
    p += 46 + nameLen + extraLen + commentLen;
  }

  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name),
    size: (name) => entries.get(name)?.plain ?? 0,
    read(name, limit = MAX_ENTRY) {
      const en = entries.get(name);
      if (!en) throw new ZipError(`The ZIP has no "${name}".`);
      if (en.flags & 1) throw new ZipError(`"${name}" is encrypted.`);
      if (en.plain > limit) throw new ZipError(`"${name}" is too large.`);
      const head = readAt(fd, en.local, 30);
      if (head.readUInt32LE(0) !== LOC) throw new ZipError(`"${name}" is damaged.`);
      const start = en.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      const raw = readAt(fd, start, en.comp);
      if (en.method === 0) return raw;
      if (en.method === 8) {
        try { return inflateRawSync(raw, { maxOutputLength: Math.max(1, en.plain) }); } catch (err) { throw new ZipError(`"${name}" did not unpack (${err.message}).`); }
      }
      throw new ZipError(`"${name}" uses a compression we can't read.`);
    },
    close: () => closeSync(fd),
  };
}
