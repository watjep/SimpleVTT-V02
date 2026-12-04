// Helpers for the pdfForm import format: a filled-in PDF form (such as a D&D Beyond character sheet) as a list of
// fields {name, value, page, rect}, read in the browser. Nothing here knows a game system: the Rule Set's import
// rules (imports.pdfForm) say which fields go where, using these functions.

/** A field name as it is looked up: any case, runs of spaces as one, no spaces at the ends. */
export const fieldKey = (name) => String(name ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** The first whole number in a text ("+7" is 7, "30 ft. (Walking)" is 30, "1,000" is 1000), or null. */
export function intOf(text) {
  const m = String(text ?? '').replace(/(\d),(\d{3})/g, '$1$2').match(/[+-]?\s*\d+/);
  return m ? Number(m[0].replace(/\s/g, '')) : null;
}

/** Text a form split over several fields (at word breaks), joined back into one. */
export function joinText(pieces) {
  let out = '';
  for (const p of (Array.isArray(pieces) ? pieces : []).map((x) => String(x ?? '')).filter((x) => x.trim())) {
    if (!out) { out = p; continue; }
    out += /^\s*([*|•=]|\n)/.test(p) || /\n\s*$/.test(out) ? `\n${p}` : ` ${p.replace(/^\s+/, '')}`;
  }
  return out;
}

const tidy = (t) => String(t).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const headingOf = (line) => line.match(/^\s*===\s*(.+?)\s*===\s*$/)?.[1] ?? null;

/** "=== HEADING ===" sections of a text: [{heading, text}] (text on one line). Text before the first heading has heading ''. */
export function sections(text) {
  const out = [];
  let cur = { heading: '', text: '' };
  for (const line of String(text ?? '').split('\n')) {
    const h = headingOf(line);
    if (h) { if (cur.heading || cur.text.trim()) out.push(cur); cur = { heading: h, text: '' }; continue; }
    cur.text += `${line.trim()} `;
  }
  if (cur.heading || cur.text.trim()) out.push(cur);
  return out.map((s) => ({ heading: s.heading, text: s.text.replace(/\s+/g, ' ').trim() }));
}

/**
 * Named items of a text: a line "* Name" (or "* Name • Source") starts an item; "=== HEADING ===" starts a group.
 * Loose text before a group's first item becomes an item named after the group. [{group, name, source, text}]
 */
export function outline(text) {
  const out = [];
  let group = '', cur = null, loose = '';
  const titled = (h) => h.replace(/\b(\w)(\w*)/g, (_, a, b) => a + b.toLowerCase());
  const flushLoose = () => { if (loose.trim()) out.push({ group, name: group || 'Notes', source: '', text: loose }); loose = ''; };
  for (const line of String(text ?? '').split('\n')) {
    const h = headingOf(line);
    if (h) { cur = null; flushLoose(); group = titled(h); continue; }
    const f = line.match(/^\s*\*\s+(.+?)\s*$/);
    if (f) {
      flushLoose();
      const [name, ...src] = f[1].split(' • ');
      cur = { group, name: name.trim(), source: src.join(' • ').trim(), text: '' };
      out.push(cur);
      continue;
    }
    if (cur) cur.text += `${line}\n`; else loose += `${line}\n`;
  }
  flushLoose();
  return out.map((f) => ({ ...f, text: tidy(f.text) })).filter((f) => f.name);
}

/**
 * The helper functions of the pdfForm format over one form's fields. `fieldsLike(pattern)`: the filled-in fields
 * whose names match a pattern where `#` stands for a number and `#?` for an optional one ('Wpn Name #?' matches
 * "Wpn Name" and "Wpn Name 2"), as [{name, value, n, page, top, left, right, order}] in number order (n is null
 * where the number was left out). `headingAbove(field, headings)`: the heading nearest above a field on its page
 * and in its column, or else the last one before it in the form.
 */
export function formHelpers(fields) {
  const list = (Array.isArray(fields) ? fields : []).map((f, i) => {
    const r = Array.isArray(f?.rect) && f.rect.length === 4 && f.rect.every(Number.isFinite) ? f.rect : null;
    return {
      name: String(f?.name ?? ''), key: fieldKey(f?.name), value: String(f?.value ?? ''), order: i,
      page: Number.isFinite(f?.page) ? f.page : null,
      top: r ? Math.max(r[1], r[3]) : null, bottom: r ? Math.min(r[1], r[3]) : null,
      left: r ? Math.min(r[0], r[2]) : null, right: r ? Math.max(r[0], r[2]) : null,
    };
  });
  const byKey = new Map();
  for (const f of list) { const had = byKey.get(f.key); if (!had || (!had.value.trim() && f.value.trim())) byKey.set(f.key, f); }
  const field = (name) => (byKey.get(fieldKey(name))?.value ?? '').trim();
  const show = (f, n) => ({ name: f.name, value: f.value.trim(), n, page: f.page, top: f.top, bottom: f.bottom, left: f.left, right: f.right, order: f.order });
  const fieldsLike = (pattern) => {
    // A space before the number may be left out too ("Wpn Name 2", "Wpn2 AtkBonus").
    const NUM = { '#': '(\\d+)', ' #': ' ?(\\d+)', '#?': '(\\d+)?', ' #?': '(?: ?(\\d+))?' };
    const src = fieldKey(pattern).split(/( ?#\??)/).map((part) => NUM[part] ?? part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
    const re = new RegExp(`^${src}$`);
    const seen = new Set();
    return list.flatMap((f) => {
      const m = re.exec(f.key);
      if (!m || seen.has(f.key) || byKey.get(f.key) !== f || !f.value.trim()) return [];
      seen.add(f.key);
      return [show(f, m[1] != null ? Number(m[1]) : null)];
    }).sort((a, b) => (a.n ?? 0) - (b.n ?? 0) || a.order - b.order);
  };
  const headingAbove = (f, headings) => {
    const hs = Array.isArray(headings) ? headings : [];
    const placed = (x) => x && x.page != null && x.top != null;
    if (placed(f) && hs.every(placed)) {
      const h = hs.filter((x) => x.page === f.page && x.bottom >= f.top - 1 && x.left < f.right && x.right > f.left)
        .sort((a, b) => a.bottom - b.bottom)[0];
      if (h) return h;
    }
    return hs.filter((x) => x.order < (f?.order ?? 0)).at(-1) ?? null;
  };
  return { fields: list.map((f) => show(f, null)), field, fieldsLike, headingAbove };
}
