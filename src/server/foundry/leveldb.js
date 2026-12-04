// Reads a LevelDB folder (Foundry VTT's compendium packs since v11) into a key -> value map. It reads every
// table file (.ldb/.sst, Snappy or uncompressed blocks) and log file (.log) and keeps, for each key, the write
// with the highest sequence number, so deletions and later writes win. Read only; no dependencies.

export class LevelDbError extends Error {}

const MAGIC = Buffer.from([0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb]);
const LOG_BLOCK = 32768;

function varint(buf, pos) {
  let n = 0, mul = 1, b;
  do {
    if (pos >= buf.length) throw new LevelDbError('A number runs past the end of the data.');
    b = buf[pos++];
    n += (b & 0x7f) * mul;
    mul *= 128;
  } while (b & 0x80);
  return [n, pos];
}

/** Snappy (raw format, as LevelDB uses it). */
export function snappyDecompress(buf) {
  let [len, pos] = varint(buf, 0);
  if (len > 256 * 1024 * 1024) throw new LevelDbError('A Snappy block is too large.');
  const out = Buffer.alloc(len);
  let op = 0;
  while (pos < buf.length) {
    const tag = buf[pos++];
    const type = tag & 3;
    if (type === 0) {
      let l = tag >> 2;
      if (l >= 60) {
        const n = l - 59;
        l = 0;
        for (let i = 0; i < n; i++) l += buf[pos++] * 2 ** (8 * i);
      }
      l += 1;
      if (pos + l > buf.length || op + l > len) throw new LevelDbError('A Snappy literal runs past the end.');
      buf.copy(out, op, pos, pos + l);
      pos += l; op += l;
    } else {
      let l, off;
      if (type === 1) { l = ((tag >> 2) & 7) + 4; off = ((tag >> 5) << 8) | buf[pos++]; }
      else if (type === 2) { l = (tag >> 2) + 1; off = buf.readUInt16LE(pos); pos += 2; }
      else { l = (tag >> 2) + 1; off = buf.readUInt32LE(pos); pos += 4; }
      if (off === 0 || off > op || op + l > len) throw new LevelDbError('A Snappy copy points outside the data.');
      for (let i = 0; i < l; i++, op++) out[op] = out[op - off];
    }
  }
  if (op !== len) throw new LevelDbError('A Snappy block has the wrong length.');
  return out;
}

// ---- Tables --------------------------------------------------------------------------------------------------
function blockAt(file, offset, size) {
  if (offset + size + 5 > file.length) throw new LevelDbError('A table block runs past the end of its file.');
  const raw = file.subarray(offset, offset + size);
  const type = file[offset + size];
  if (type === 0) return raw;
  if (type === 1) return snappyDecompress(raw);
  throw new LevelDbError(`A table block uses compression ${type}, which we can't read.`);
}

function* blockEntries(block) {
  if (block.length < 4) return;
  const restarts = block.readUInt32LE(block.length - 4);
  const end = block.length - 4 - restarts * 4;
  let pos = 0, key = Buffer.alloc(0);
  while (pos < end) {
    let shared, nonShared, valueLen;
    [shared, pos] = varint(block, pos);
    [nonShared, pos] = varint(block, pos);
    [valueLen, pos] = varint(block, pos);
    if (shared > key.length || pos + nonShared + valueLen > end) throw new LevelDbError('A table block is damaged.');
    key = Buffer.concat([key.subarray(0, shared), block.subarray(pos, pos + nonShared)]);
    pos += nonShared;
    yield [key, block.subarray(pos, pos + valueLen)];
    pos += valueLen;
  }
}

function* tableEntries(file) {
  if (file.length < 48 || !file.subarray(file.length - 8).equals(MAGIC)) throw new LevelDbError('A table file is damaged.');
  const footer = file.subarray(file.length - 48);
  let p = 0, idxOff, idxSize;
  [, p] = varint(footer, p); [, p] = varint(footer, p); // metaindex handle
  [idxOff, p] = varint(footer, p); [idxSize, p] = varint(footer, p);
  for (const [, handle] of blockEntries(blockAt(file, idxOff, idxSize))) {
    let off, size, q = 0;
    [off, q] = varint(handle, q); [size, q] = varint(handle, q);
    for (const [ikey, value] of blockEntries(blockAt(file, off, size))) {
      if (ikey.length < 8) throw new LevelDbError('A table key is damaged.');
      const tag = ikey.readBigUInt64LE(ikey.length - 8);
      yield { key: ikey.subarray(0, ikey.length - 8), seq: Number(tag >> 8n), put: (tag & 0xffn) === 1n, value };
    }
  }
}

// ---- Logs ----------------------------------------------------------------------------------------------------
function* logRecords(file) {
  let pos = 0, parts = null;
  while (pos + 7 <= file.length) {
    const left = LOG_BLOCK - (pos % LOG_BLOCK);
    if (left < 7) { pos += left; continue; }
    const len = file.readUInt16LE(pos + 4), type = file[pos + 6];
    const data = file.subarray(pos + 7, pos + 7 + len);
    pos += 7 + len;
    if (type === 0) { pos += LOG_BLOCK - (pos % LOG_BLOCK || LOG_BLOCK); continue; } // preallocated zeros
    if (type === 1) { parts = null; yield data; }
    else if (type === 2) parts = [data];
    else if (type === 3) parts?.push(data);
    else if (type === 4 && parts) { parts.push(data); yield Buffer.concat(parts); parts = null; }
  }
}

function* logEntries(file) {
  for (const batch of logRecords(file)) {
    if (batch.length < 12) continue;
    let seq = Number(batch.readBigUInt64LE(0));
    const count = batch.readUInt32LE(8);
    let pos = 12;
    for (let i = 0; i < count && pos < batch.length; i++, seq++) {
      const kind = batch[pos++];
      let kl, vl;
      [kl, pos] = varint(batch, pos);
      const key = batch.subarray(pos, pos + kl);
      pos += kl;
      if (kind === 1) {
        [vl, pos] = varint(batch, pos);
        yield { key, seq, put: true, value: batch.subarray(pos, pos + vl) };
        pos += vl;
      } else yield { key, seq, put: false, value: null };
    }
  }
}

/**
 * Reads a LevelDB folder's files: [{name, data: Buffer}]. Returns Map(key string -> value string).
 */
export function readLevelDb(files) {
  const best = new Map();
  const add = (e) => {
    const k = e.key.toString('utf8');
    const old = best.get(k);
    if (!old || e.seq >= old.seq) best.set(k, { seq: e.seq, value: e.put ? e.value.toString('utf8') : null });
  };
  for (const f of files) {
    if (/\.(ldb|sst)$/i.test(f.name)) for (const e of tableEntries(f.data)) add(e);
    else if (/\.log$/i.test(f.name)) for (const e of logEntries(f.data)) add(e);
  }
  const out = new Map();
  for (const [k, v] of best) if (v.value !== null) out.set(k, v.value);
  return out;
}
