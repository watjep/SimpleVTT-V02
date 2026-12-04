// Download a URL for import (a webpage to read, later its pictures) without letting it reach this machine or the local network.
// Every hop (including redirects) is resolved, checked, and then connected to that exact checked address,
// so a DNS answer that changes between the check and the request (DNS rebinding) cannot slip through.
import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { HttpError } from './http.js';

const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 20_000;

// ---- Address checks ------------------------------------------------------------

function v4ToInt(ip) {
  return ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}
const V4_BLOCKED = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([base, bits]) => [v4ToInt(base), bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0]);

const isLoopback = (ip) => (isIP(ip) === 4 ? ip.startsWith('127.') : expand6(ip)?.every((h, i) => h === (i === 7 ? 1 : 0)));

/** IPv6 text to 8 numbers (handles "::" and a trailing dotted IPv4). Returns null if it can't parse. */
function expand6(ip) {
  let s = ip.toLowerCase().split('%')[0];
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const n = v4ToInt(v4[1]);
    s = s.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [left, right] = s.split('::');
  const parse = (p) => (p ? p.split(':').map((h) => parseInt(h, 16)) : []);
  const l = parse(left);
  const r = parse(right);
  const fill = s.includes('::') ? 8 - l.length - r.length : 0;
  const all = [...l, ...Array(fill).fill(0), ...r];
  return all.length === 8 && all.every((h) => Number.isInteger(h) && h >= 0 && h <= 0xffff) ? all : null;
}

/** True only for addresses on the public internet. */
export function isPublicAddress(ip) {
  const family = isIP(ip);
  if (family === 4) {
    const n = v4ToInt(ip);
    return !V4_BLOCKED.some(([base, mask]) => ((n & mask) >>> 0) === base);
  }
  if (family !== 6) return false;
  const h = expand6(ip);
  if (!h) return false;
  const embeddedV4 = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::a.b.c.d): judge the IPv4 inside.
  if (h.slice(0, 5).every((x) => x === 0) && (h[5] === 0xffff || h[5] === 0)) return h[6] + h[7] > 1 && isPublicAddress(embeddedV4(h[6], h[7]));
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) return isPublicAddress(embeddedV4(h[6], h[7]));
  if (h[0] === 0x2002) return isPublicAddress(embeddedV4(h[1], h[2])); // 6to4
  if (h[0] === 0x2001 && h[1] === 0x0db8) return false;                // documentation
  return h[0] >= 0x2000 && h[0] <= 0x3fff;                             // global unicast only
}

async function checkedAddress(hostname, allowLoopback) {
  const host = hostname.replace(/^\[|\]$/g, '');
  let addrs;
  if (isIP(host)) addrs = [{ address: host, family: isIP(host) }];
  else {
    try { addrs = await lookup(host, { all: true }); } catch { throw new HttpError(400, `Could not find the host "${host}".`); }
  }
  const ok = (a) => isPublicAddress(a.address) || (allowLoopback && isLoopback(a.address));
  if (!addrs.length || !addrs.every(ok)) {
    throw new HttpError(400, 'That address is not allowed: only sites on the public internet can be imported from.');
  }
  return addrs[0];
}

// ---- Download ---------------------------------------------------------------------

/**
 * Starts downloading `url`. Resolves once a 200 response arrives (after at most 3 redirects).
 * @returns {Promise<{body: import('node:http').IncomingMessage, url: string, contentType: string, contentLength: number|null}>}
 */
export async function fetchRemote(rawUrl, { allowLoopback = false, maxBytes = Infinity, signal = AbortSignal.timeout(TIMEOUT_MS), accept = null } = {}) {
  let url;
  try { url = new URL(String(rawUrl ?? '').trim()); } catch { throw new HttpError(400, 'That is not a valid URL.'); }

  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new HttpError(400, 'Only http and https URLs can be imported.');
    if (url.username || url.password) throw new HttpError(400, 'URLs with a user name or password cannot be imported.');
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    if (port !== 80 && port !== 443 && port < 1024) throw new HttpError(400, 'That port is not allowed.');

    const addr = await checkedAddress(url.hostname, allowLoopback);
    const res = await new Promise((resolve, reject) => {
      const req = (url.protocol === 'https:' ? https : http).request(url, {
        method: 'GET',
        signal,
        headers: { 'User-Agent': 'SimpleVTT-import', Accept: accept ?? 'image/*, audio/*, text/plain, text/markdown;q=0.9, */*;q=0.1' },
        // Connect to the address we checked, never to a fresh DNS answer.
        lookup: (_host, opts, cb) => (opts?.all ? cb(null, [{ address: addr.address, family: addr.family }]) : cb(null, addr.address, addr.family)),
      });
      req.on('response', resolve);
      req.on('error', (e) => reject(e.name === 'AbortError' || e.name === 'TimeoutError'
        ? new HttpError(504, 'The download took too long.')
        : new HttpError(502, 'Could not download from that URL.')));
      req.end();
    });

    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      if (hop >= MAX_REDIRECTS) throw new HttpError(400, 'That URL redirects too many times.');
      url = new URL(res.headers.location, url);
      continue;
    }
    if (res.statusCode !== 200) {
      res.resume();
      throw new HttpError(502, `The site answered with HTTP ${res.statusCode}.`);
    }
    const contentLength = res.headers['content-length'] ? Number(res.headers['content-length']) : null;
    if (contentLength !== null && contentLength > maxBytes) {
      res.destroy();
      throw new HttpError(413, `That file is larger than the ${Math.round(maxBytes / 1048576)} MB limit.`);
    }
    // A timeout after this point aborts the body stream; report it like any other failed download.
    res.on('error', () => {});
    return { body: res, url: url.href, contentType: String(res.headers['content-type'] || ''), contentLength };
  }
}

/** A readable default asset name from a URL: its last path segment, or "download". */
export function nameFromUrl(href) {
  try {
    const seg = new URL(href).pathname.split('/').filter(Boolean).pop() ?? '';
    return decodeURIComponent(seg) || 'download';
  } catch { return 'download'; }
}
