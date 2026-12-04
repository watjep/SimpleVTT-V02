// Small HTTP helpers shared by the routes.

/** An error with an HTTP status; its message is safe to show to the user. */
export class HttpError extends Error {
  constructor(status, message, headers = {}, extra = {}) { super(message); this.status = status; this.headers = headers; this.extra = extra; }
}

export const MAX_BODY = 64 * 1024;

export async function readJson(req, { max = MAX_BODY } = {}) {
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) throw new HttpError(415, 'Expected a JSON request.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'Invalid JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Invalid JSON.');
  return body;
}

export function send(res, status, data, headers = {}) {
  if (data === undefined) { res.writeHead(status, { 'Cache-Control': 'no-store', ...headers }).end(); return; }
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
}

export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** A browser's state-changing request must come from this site (with SameSite cookies, a second guard). */
export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const host = new URL(origin).host;
    return host === req.headers.host || host === req.headers['x-forwarded-host'];
  } catch { return false; }
}

/** Serves an opened asset file with caching and byte ranges. */
export function serveFile(req, res, f) {
  const headers = {
    'Content-Type': f.asset.mime,
    'Cache-Control': 'private, max-age=3600',
    ETag: f.etag,
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  };
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, headers).end(); return; }
  if (f.range) {
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${f.range.start}-${f.range.end}/${f.size}`, 'Content-Length': f.range.end - f.range.start + 1 });
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': f.size });
  }
  if (req.method === 'HEAD') { res.end(); return; }
  f.stream().pipe(res);
}
