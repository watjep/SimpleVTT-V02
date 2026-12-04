// Reads import sources into blocks (see shared/text-import.js), in the browser: pasted or fetched HTML through
// the DOM, and PDFs through pdf.js. The PDF never leaves this browser; pdf.js is loaded from cdnjs only when a
// PDF is opened (the same approach as V01). Both also list their pictures (see shared/import-pictures.js).
import { isImageFile } from '../shared/import-pictures.js';
import { pdfPagePictures } from './pictures.js';

/**
 * HTML to blocks: headings stay headings; paragraphs, list items, table rows and the like become text. Pictures
 * (<img>, and links to picture files such as "View Player Version") are listed with the block they follow;
 * relative addresses are read against baseUrl (a paste has none, so only full addresses are kept).
 */
export function blocksFromHtml(html, baseUrl = null) {
  const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html');
  const root = doc.querySelector('main, article, [role=main]') ?? doc.body;
  const blocks = [];
  const pictures = [];
  let heading = '';
  const address = (raw) => {
    const v = String(raw ?? '').trim();
    if (!v) return null;
    if (/^data:image\/(png|jpeg|webp|gif);/i.test(v)) return v;
    try { const u = new URL(v, baseUrl ?? undefined); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; }
  };
  const largest = (srcset) => String(srcset ?? '').split(',').map((c) => c.trim().split(/\s+/)).filter((c) => c[0])
    .sort((a, b) => (parseFloat(b[1]) || 0) - (parseFloat(a[1]) || 0))[0]?.[0];
  const seenEl = new Set();
  const collect = (root) => {
    for (const el of [root, ...root.querySelectorAll('img, a[href]')]) {
      if (seenEl.has(el)) continue;
      if (el.tagName === 'IMG') {
        seenEl.add(el);
        const src = address(el.getAttribute('data-src') || largest(el.getAttribute('srcset')) || el.getAttribute('src'));
        if (src) pictures.push({ src, alt: el.getAttribute('alt') ?? '', heading, block: blocks.length });
      } else if (el.tagName === 'A') {
        seenEl.add(el);
        const src = address(el.getAttribute('href'));
        const label = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (src && (isImageFile(src) || src.startsWith('data:image/'))) pictures.push({ src, alt: label, heading, block: blocks.length, player: /player/i.test(label) || undefined });
      }
    }
  };
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'NAV', 'HEADER', 'FOOTER', 'ASIDE', 'FORM', 'BUTTON', 'SVG', 'IFRAME']);
  const TEXT = new Set(['P', 'LI', 'BLOCKQUOTE', 'PRE', 'DT', 'DD', 'FIGCAPTION', 'CAPTION']);
  const text = (el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const walk = (el) => {
    if (SKIP.has(el.tagName) || el.hidden) return;
    const h = el.tagName.match(/^H([1-6])$/);
    if (h) { const t = text(el); if (t) { blocks.push({ type: 'heading', level: Number(h[1]), text: t }); heading = t; } return; }
    if (el.tagName === 'IMG') { collect(el); return; }
    if (el.tagName === 'TR') { const t = [...el.children].map(text).filter(Boolean).join(' | '); if (t) blocks.push({ type: 'text', text: t }); collect(el); return; }
    if (TEXT.has(el.tagName) && !el.querySelector('h1,h2,h3,h4,h5,h6,p,li,table')) { const t = el.tagName === 'PRE' ? el.textContent.trim() : text(el); if (t) blocks.push({ type: 'text', text: t }); collect(el); return; }
    const kids = [...el.childNodes];
    // Loose text directly in a container (a <div> of text) is a block of its own.
    let loose = '';
    const flush = () => { const t = loose.replace(/\s+/g, ' ').trim(); if (t) blocks.push({ type: 'text', text: t }); loose = ''; };
    for (const k of kids) {
      if (k.nodeType === 3) loose += k.textContent;
      else if (k.nodeType === 1 && ['B', 'STRONG', 'I', 'EM', 'A', 'SPAN', 'SMALL', 'SUP', 'SUB', 'CODE', 'BR'].includes(k.tagName)) { loose += k.tagName === 'BR' ? '\n' : k.textContent; collect(k); }
      else if (k.nodeType === 1) { flush(); walk(k); }
    }
    flush();
  };
  if (root) walk(root);
  return { blocks, pictures, title: doc.title?.trim() || blocks.find((b) => b.type === 'heading')?.text || '' };
}

const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168';
export const MAX_PDF_BYTES = 50 * 1024 * 1024, MAX_PDF_PAGES = 500;
let loading = null;
function pdfjs() {
  loading ??= import(/* @vite-ignore */ `${PDFJS}/pdf.min.mjs`).then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = `${PDFJS}/pdf.worker.min.mjs`;
    return lib;
  }).catch((e) => { loading = null; throw e; });
  return loading;
}

/**
 * A PDF to blocks. Text pieces are joined into lines by position; lines into paragraphs where the gap grows;
 * lines in a clearly larger font than the body text become headings (the largest size is level 1).
 */
export async function blocksFromPdf(bytes, onProgress = () => {}) {
  if (bytes.byteLength > MAX_PDF_BYTES) throw new Error('That PDF is larger than 50 MB.');
  let lib;
  try { lib = await pdfjs(); } catch { throw new Error('The PDF reader could not be loaded. Check the internet connection and try again.'); }
  let doc;
  try { doc = await lib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise; } catch { throw new Error('That file could not be read as a PDF.'); }
  if (doc.numPages > MAX_PDF_PAGES) throw new Error(`That PDF has ${doc.numPages} pages; an import takes at most ${MAX_PDF_PAGES}.`);
  const lines = []; // {page, y, size, text, x}
  const found = []; // pictures: {blob, width, height, pdfPage}
  const seenPictures = new Set();
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    if (found.length < 80) for (const pic of await pdfPagePictures(lib, page, seenPictures)) found.push({ ...pic, pdfPage: p });
    const content = await page.getTextContent();
    const items = content.items.filter((it) => it.str?.trim());
    // Two columns when almost no text crosses the page's middle: read the left column, then the right.
    const mid = page.getViewport({ scale: 1 }).width / 2;
    const chars = items.reduce((n, it) => n + it.str.length, 0);
    const crossing = items.filter((it) => it.transform[4] < mid - 4 && it.transform[4] + it.width > mid + 4).reduce((n, it) => n + it.str.length, 0);
    const twoColumns = chars > 200 && crossing < chars * 0.05 && items.some((it) => it.transform[4] >= mid);
    const rows = new Map(); // "column:y" -> pieces
    for (const it of items) {
      const size = Math.round(Math.hypot(it.transform[2], it.transform[3]) * 10) / 10;
      const y = Math.round(it.transform[5]);
      const col = twoColumns && it.transform[4] >= mid - 4 ? 1 : 0;
      const near = [...rows.keys()].find((k) => k.startsWith(`${col}:`) && Math.abs(Number(k.slice(2)) - y) <= Math.max(2, size * 0.3));
      const key = near ?? `${col}:${y}`;
      const row = rows.get(key) ?? []; row.push({ x: it.transform[4], w: it.width, str: it.str, size }); rows.set(key, row);
    }
    const order = ([k]) => [Number(k[0]), -Number(k.slice(2))];
    for (const [key, row] of [...rows].sort((a, b) => { const [ca, ya] = order(a), [cb, yb] = order(b); return ca - cb || ya - yb; })) {
      row.sort((a, b) => a.x - b.x);
      // Pieces touch inside a word; a gap between them is a space.
      const text = row.map((r, i) => (i && r.x - (row[i - 1].x + row[i - 1].w) > r.size * 0.2 ? ' ' : '') + r.str).join('').replace(/\s+/g, ' ').trim();
      // A new column starts a new paragraph (its y jumps back up), so the y kept is per column.
      if (text) lines.push({ page: p * 2 + Number(key[0]), y: Number(key.slice(2)), size: Math.max(...row.map((r) => r.size)), text, x: row[0].x });
    }
    onProgress(p, doc.numPages);
  }
  // The body size is the size most text is in; larger sizes are heading levels.
  const weight = new Map();
  for (const l of lines) weight.set(l.size, (weight.get(l.size) ?? 0) + l.text.length);
  const body = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
  const sizes = [...weight.keys()].filter((s) => s >= body * 1.2).sort((a, b) => b - a).slice(0, 6);
  const blocks = [];
  const pageStart = new Map(); // PDF page -> the number of blocks before its text
  let para = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], prev = lines[i - 1];
    if (!pageStart.has(l.page >> 1)) pageStart.set(l.page >> 1, blocks.length);
    const level = sizes.indexOf(sizes.find((s) => Math.abs(s - l.size) < 0.25)) + 1;
    if (level > 0 && l.text.length < 150) {
      const last = blocks[blocks.length - 1];
      if (last?.type === 'heading' && last.level === level && prev && prev.page === l.page && prev.y - l.y < l.size * 1.6) last.text += ` ${l.text}`;
      else blocks.push({ type: 'heading', level, text: l.text });
      para = null;
      continue;
    }
    const gap = prev && prev.page === l.page ? prev.y - l.y : Infinity;
    if (para && gap < l.size * 1.7 && gap > 0) para.text = para.text.endsWith('-') ? para.text.slice(0, -1) + l.text : `${para.text} ${l.text}`;
    else { para = { type: 'text', text: l.text }; blocks.push(para); }
  }
  // A picture follows the text of its page; it is named after the last heading up to there.
  const blockOf = (p) => { for (let q = p; q <= doc.numPages + 1; q++) if (pageStart.has(q)) return pageStart.get(q); return blocks.length; };
  const pictures = found.map(({ pdfPage, ...pic }) => {
    const block = blockOf(pdfPage + 1);
    const heading = blocks.slice(0, block).findLast((b) => b.type === 'heading')?.text ?? '';
    return { ...pic, heading, name: heading ? `${heading.slice(0, 100)} (page ${pdfPage})` : `Page ${pdfPage} picture`, block };
  });
  return { blocks, pictures, title: (await doc.getMetadata().catch(() => null))?.info?.Title?.trim() || blocks.find((b) => b.type === 'heading')?.text || '' };
}

/**
 * A PDF's form fields, for sheet imports (imports.pdfForm in a Rule Set): [{name, value, page, rect}] in document
 * order. A field shown on several pages counts once, with its first filled-in copy. The PDF never leaves this browser.
 */
export async function readPdfFields(bytes) {
  if (bytes.byteLength > MAX_PDF_BYTES) throw new Error('That PDF is larger than 50 MB.');
  let lib;
  try { lib = await pdfjs(); } catch { throw new Error('The PDF reader could not be loaded. Check the internet connection and try again.'); }
  let doc;
  try {
    doc = await lib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, enableXfa: false }).promise;
  } catch (e) {
    throw new Error(e?.name === 'PasswordException' ? 'This PDF is password protected.' : 'That file could not be read as a PDF.');
  }
  try {
    // Each page's form widgets (D&D Beyond's export has no top-level field list, so getFieldObjects finds nothing).
    const out = [];
    const seen = new Map();
    for (let p = 1; p <= Math.min(doc.numPages, 50); p++) {
      const page = await doc.getPage(p);
      for (const a of await page.getAnnotations({ intent: 'display' })) {
        if (a.subtype !== 'Widget' || !a.fieldName) continue;
        const raw = a.fieldValue;
        let value = Array.isArray(raw) ? raw.join(', ') : raw == null ? '' : String(raw);
        if (a.checkBox || a.radioButton) value = value && value !== 'Off' ? value : '';
        const had = seen.get(a.fieldName);
        if (had) { if (!had.value.trim() && value.trim()) Object.assign(had, { value, page: p, rect: a.rect ? [...a.rect] : undefined }); continue; }
        const f = { name: a.fieldName, value, page: p, rect: Array.isArray(a.rect) ? [...a.rect] : undefined };
        seen.set(a.fieldName, f);
        out.push(f);
      }
      page.cleanup();
    }
    return out;
  } finally {
    doc.destroy();
  }
}
