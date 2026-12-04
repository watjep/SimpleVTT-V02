// Ported from SimpleVTT V01, with PDFs and fonts added.
// Identify asset files from their content (never from the name or the client's claimed type),
// and read image dimensions from the file header. No dependencies.

export const LIMITS = { binary: 25 * 1024 * 1024, text: 1024 * 1024 };
export const ACCEPTED = 'PNG, JPEG, WebP or GIF images, MP3, OGG or WAV sounds, TXT or MD text, PDFs, and TTF, OTF, WOFF or WOFF2 fonts';

const startsWith = (b, bytes, at = 0) => bytes.every((x, i) => b[at + i] === x);
const ascii = (b, at, s) => b.length >= at + s.length && b.toString('latin1', at, at + s.length) === s;

/**
 * Detects a binary asset type from the first bytes of a file.
 * @param {Buffer} head at least the first few KB (64 KB is plenty for JPEG dimensions)
 * @returns {{kind:'image'|'audio', mime:string, ext:string, width?:number, height?:number} | null}
 */
export function sniffBinary(head) {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { kind: 'image', mime: 'image/png', ext: 'png', ...pngSize(head) };
  }
  if (startsWith(head, [0xff, 0xd8, 0xff])) return { kind: 'image', mime: 'image/jpeg', ext: 'jpg', ...jpegSize(head) };
  if (ascii(head, 0, 'GIF87a') || ascii(head, 0, 'GIF89a')) {
    return { kind: 'image', mime: 'image/gif', ext: 'gif', ...(head.length >= 10 ? { width: head.readUInt16LE(6), height: head.readUInt16LE(8) } : {}) };
  }
  if (ascii(head, 0, 'RIFF') && ascii(head, 8, 'WEBP')) return { kind: 'image', mime: 'image/webp', ext: 'webp', ...webpSize(head) };
  if (ascii(head, 0, 'RIFF') && ascii(head, 8, 'WAVE')) return { kind: 'audio', mime: 'audio/wav', ext: 'wav' };
  if (ascii(head, 0, 'OggS')) return { kind: 'audio', mime: 'audio/ogg', ext: 'ogg' };
  if (ascii(head, 0, 'ID3') || isMpegFrame(head)) return { kind: 'audio', mime: 'audio/mpeg', ext: 'mp3' };
  if (ascii(head, 0, '%PDF-')) return { kind: 'pdf', mime: 'application/pdf', ext: 'pdf' };
  if (ascii(head, 0, 'wOFF')) return { kind: 'font', mime: 'font/woff', ext: 'woff' };
  if (ascii(head, 0, 'wOF2')) return { kind: 'font', mime: 'font/woff2', ext: 'woff2' };
  if (ascii(head, 0, 'OTTO')) return { kind: 'font', mime: 'font/otf', ext: 'otf' };
  if (startsWith(head, [0x00, 0x01, 0x00, 0x00]) && head.length >= 12 && isFontTables(head)) return { kind: 'font', mime: 'font/ttf', ext: 'ttf' };
  return null;
}

// A TrueType file: version 1.0, then a table count and a first table tag of four printable characters.
function isFontTables(b) {
  const n = b.readUInt16BE(4);
  return n > 0 && n < 100 && b.length >= 16 && /^[ -~]{4}$/.test(b.toString('latin1', 12, 16));
}

// MPEG audio frame header: 11 sync bits, a valid version and a layer (not "reserved").
function isMpegFrame(b) {
  if (b.length < 4 || b[0] !== 0xff || (b[1] & 0xe0) !== 0xe0) return false;
  const version = (b[1] >> 3) & 3;
  const layer = (b[1] >> 1) & 3;
  const bitrate = b[2] >> 4;
  return version !== 1 && layer !== 0 && bitrate !== 0xf;
}

/**
 * Text is accepted only when the name (or, for imports, the response type) says .txt/.md
 * and the whole file is valid UTF-8 with no NUL bytes.
 * @param {Buffer} whole the complete file (at most LIMITS.text)
 * @returns {{kind:'text', mime:string, ext:string} | null}
 */
export function sniffText(whole, { name = '', contentType = '' } = {}) {
  const lower = name.toLowerCase();
  const type = contentType.toLowerCase().split(';')[0].trim();
  let mime = null;
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || type === 'text/markdown') mime = 'text/markdown';
  else if (lower.endsWith('.txt') || type === 'text/plain') mime = 'text/plain';
  if (!mime || whole.includes(0)) return null;
  try { new TextDecoder('utf-8', { fatal: true }).decode(whole); } catch { return null; }
  return { kind: 'text', mime, ext: mime === 'text/markdown' ? 'md' : 'txt' };
}

/** True when the name or type claims text, so the caller should load the whole file and call sniffText. */
export const claimsText = ({ name = '', contentType = '' } = {}) =>
  /\.(txt|md|markdown)$/i.test(name) || /^text\/(plain|markdown)\b/i.test(contentType);

function pngSize(b) {
  if (b.length < 24 || !ascii(b, 12, 'IHDR')) return {};
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

function webpSize(b) {
  if (b.length < 30) return {};
  if (ascii(b, 12, 'VP8 ')) return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (ascii(b, 12, 'VP8L') && b[20] === 0x2f) {
    const bits = b.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (ascii(b, 12, 'VP8X')) return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  return {};
}

// Walk JPEG segments to the first start-of-frame marker (SOF0..SOF15 except DHT C4, JPG C8, DAC CC).
function jpegSize(b) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return {};
    const marker = b[i + 1];
    if (marker === 0xff) { i++; continue; }                          // fill byte
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { i += 2; continue; } // no length
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return {};
}
