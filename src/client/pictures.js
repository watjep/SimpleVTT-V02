// Import text: the pictures of a webpage or PDF in the browser. Webpage pictures are fetched through the server
// (a page can't read other sites' pictures); PDF pictures are drawn out of the PDF by pdf.js. Every picture ends up
// as a Blob with its size, shown in the preview and stored in the Asset Library on Create.
import { MIN_SIDE } from '../shared/import-pictures.js';
import { resizedSize } from '../shared/image-fit.js';

/** The size of a picture, or null when the browser can't read it. */
export async function sizeOf(blob) {
  try {
    const b = await createImageBitmap(blob);
    const size = { width: b.width, height: b.height };
    b.close();
    return size;
  } catch { return null; }
}

/** A webpage picture's bytes: data: URLs here, others through the server. */
async function fetchPicture(src) {
  if (src.startsWith('data:image/')) return (await fetch(src)).blob();
  const res = await fetch('/api/import/picture', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: src }) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'The picture could not be fetched.');
  return res.blob();
}

/**
 * Fetches a webpage's pictures, four at a time. Pictures that fail or are too small are left out.
 * @returns {Promise<{pictures: object[], failed: number}>} each picture with blob, width and height added
 */
export async function loadWebPictures(list, onProgress = () => {}) {
  const out = new Array(list.length).fill(null);
  let next = 0, done = 0, failed = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      try {
        const blob = await fetchPicture(list[i].src);
        const size = await sizeOf(blob);
        if (!size) throw new Error('unreadable');
        out[i] = { ...list[i], blob, ...size };
      } catch { failed++; }
      onProgress(++done, list.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { pictures: out.filter(Boolean), failed };
}

/** A canvas as a Blob of the given type. */
const toBlob = (canvas, type, quality) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made.'))), type, quality));

/** RGBA pixels from a pdf.js image object (its bitmap, or its raw data in one of three layouts). */
function drawPdfImage(img) {
  const canvas = document.createElement('canvas');
  canvas.width = img.width; canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  if (img.bitmap) { ctx.drawImage(img.bitmap, 0, 0); return canvas; }
  if (!img.data) return null;
  const px = ctx.createImageData(img.width, img.height);
  const d = px.data, s = img.data, n = img.width * img.height;
  if (img.kind === 3) d.set(s.subarray(0, n * 4));
  else if (img.kind === 2) for (let i = 0, j = 0; i < n; i++, j += 3) { d[i * 4] = s[j]; d[i * 4 + 1] = s[j + 1]; d[i * 4 + 2] = s[j + 2]; d[i * 4 + 3] = 255; }
  else if (img.kind === 1) {
    const rowBytes = Math.ceil(img.width / 8);
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
      const v = (s[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0;
      const i = (y * img.width + x) * 4; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
    }
  } else return null;
  ctx.putImageData(px, 0, 0);
  return canvas;
}

/** Gets a pdf.js page object once it has arrived. */
const objOf = (page, name) => new Promise((resolve) => {
  const store = name.startsWith('g_') ? page.commonObjs : page.objs;
  const t = setTimeout(() => resolve(null), 5000);
  try { store.get(name, (o) => { clearTimeout(t); resolve(o); }); } catch { clearTimeout(t); resolve(null); }
});

/**
 * The pictures painted on one PDF page that are big enough to offer, as Blobs. `seen` holds the pictures already
 * taken from earlier pages (a border or logo on every page is offered once).
 */
export async function pdfPagePictures(lib, page, seen) {
  const out = [];
  let ops;
  try { ops = await page.getOperatorList(); } catch { return out; }
  for (let i = 0; i < ops.fnArray.length; i++) {
    if (ops.fnArray[i] !== lib.OPS.paintImageXObject) continue;
    const name = ops.argsArray[i]?.[0];
    if (typeof name !== 'string' || seen.has(name)) continue;
    seen.add(name);
    const img = await objOf(page, name);
    if (!img || img.width < MIN_SIDE || img.height < MIN_SIDE) continue;
    const canvas = drawPdfImage(img);
    if (!canvas) continue;
    try { out.push({ blob: await toBlob(canvas, 'image/webp', 0.92), width: img.width, height: img.height }); } catch { /* skip it */ }
  }
  return out;
}

/** Base64 of a Blob, without the data: prefix. */
const base64Of = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = () => reject(new Error('The picture could not be read.'));
  r.readAsDataURL(blob);
});

/**
 * A copy of a picture at the size Claude takes without resizing it, as a JPEG under 5 MB.
 * @returns {Promise<{width: number, height: number, media: string, data: string}>}
 */
export async function forClaude(blob) {
  const bitmap = await createImageBitmap(blob);
  const { width, height } = resizedSize(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  for (const q of [0.9, 0.8, 0.65, 0.5]) {
    const jpeg = await toBlob(canvas, 'image/jpeg', q);
    if (jpeg.size <= 4.9 * 1024 * 1024) return { width, height, media: 'image/jpeg', data: await base64Of(jpeg) };
  }
  throw new Error('A map picture is too large to send.');
}

/**
 * Refines a grid from a picture's own pixels, in a worker (it can take a few seconds on a large map).
 * @param {{cellSize: number, lineX: number, lineY: number}} estimate in the picture's own pixels
 * @returns {Promise<{grid: {size, offsetX, offsetY}|null, sure: boolean, why: string|null}>}
 */
export function refineGridOf(blob, width, height, estimate) {
  return new Promise((resolve) => {
    const w = new Worker(new URL('./grid-worker.js', import.meta.url), { type: 'module' });
    const done = (r) => { w.terminate(); resolve(r); };
    const t = setTimeout(() => done({ grid: null, sure: false, why: 'time' }), 60000);
    w.onmessage = (e) => { clearTimeout(t); done(e.data); };
    w.onerror = () => { clearTimeout(t); done({ grid: null, sure: false, why: 'lines' }); };
    w.postMessage({ blob, width, height, estimate });
  });
}
