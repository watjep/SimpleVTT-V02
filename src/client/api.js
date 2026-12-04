// Calls to the SimpleVTT server. Errors carry the server's message (safe to show) and any extra fields.
export class ApiError extends Error {
  constructor(status, body) { super(body?.error ?? `Request failed (${status})`); this.status = status; this.body = body ?? {}; }
}

export async function api(method, path, body, { raw = false, headers = {}, signal } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    signal,
    headers: body !== undefined && !raw ? { 'Content-Type': 'application/json', ...headers } : headers,
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text.slice(0, 200) }; }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export const get = (p) => api('GET', p);
export const post = (p, b) => api('POST', p, b ?? {});
export const put = (p, b) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);
