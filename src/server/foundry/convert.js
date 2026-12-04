// Turns the documents of a Foundry VTT module into a V02 module: Scenes become maps (background image, grid,
// notes as hot spots, tokens, walls, lights), Journal Entries story pages, Roll Tables roll tables and Playlists
// playlists of sound files. Actors and Items are mapped onto Data Set
// entries by the Rule Set's own import rules (imports.foundry in the Rule Set), so no game system is coded here.
// Pure functions: the caller reads the ZIP, stores images and entries, and passes in what it stored.
import { htmlToMarkdown, stripEnrichers } from './html.js';
import { LIMITS, MODULE_FORMAT } from '../../shared/module-format.js';

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const safeId = (id, fallback) => (typeof id === 'string' && ID_RE.test(id) ? id : fallback);

/** The image paths a document uses, for the caller to store before converting. */
export function imagesOf(type, doc) {
  if (type === 'Scene') return [doc.background?.src ?? doc.img];
  if (type === 'Actor') return [doc.img, doc.prototypeToken?.texture?.src ?? doc.token?.img];
  if (type === 'Item') return [doc.img];
  return [];
}

/** The sound files a Playlist plays, for the caller to store before converting. */
export const soundsOf = (p) => (Array.isArray(p.sounds) ? p.sounds.map((x) => x?.path ?? x?.src) : []);

/** A Roll Table as a module roll table: its formula and each result's range and text (a linked document by name). */
export function tableToModule(t, fallbackId) {
  const results = (Array.isArray(t.results) ? t.results : [])
    .filter((r) => Array.isArray(r?.range) && Number.isFinite(Number(r.range[0])))
    .sort((a, b) => Number(a.range[0]) - Number(b.range[0]))
    .slice(0, LIMITS.results)
    .map((r) => {
      const lo = Math.round(Number(r.range[0])), hi = Math.max(lo, Math.round(Number(r.range[1] ?? lo)));
      // Foundry 12 keeps a result's text in text; 13 in name and description. Linked documents give their name.
      const raw = [r.text, r.name, r.description].map((x) => (typeof x === 'string' ? x : '')).filter((x) => x.trim());
      const text = raw.map((x) => htmlToMarkdown(x).replace(/\s+/g, ' ').trim()).filter((x, i, xs) => x && xs.indexOf(x) === i).join(': ');
      return { lo, hi, text: cut(text || '(empty)', 2000) };
    });
  const top = results.reduce((n, r) => Math.max(n, r.hi), 0);
  const formula = String(t.formula ?? '').trim() || (top > 0 ? `1d${top}` : '1d6');
  return { id: safeId(t._id, fallbackId), name: cut(String(t.name ?? 'Untitled table').trim() || 'Untitled table', LIMITS.name), formula: cut(formula, 60), results };
}

/** A Playlist as a module playlist: each sound whose file was stored, with its volume and whether it repeats. */
export function playlistToModule(p, fallbackId, sound, warn) {
  const sounds = [];
  for (const [i, x] of (Array.isArray(p.sounds) ? p.sounds : []).entries()) {
    if (sounds.length >= LIMITS.sounds) { warn(`Playlist "${p.name}": only the first ${LIMITS.sounds} sounds were kept.`); break; }
    const a = sound(x?.path ?? x?.src);
    if (!a) { warn(`Playlist "${p.name}": the sound "${x?.name ?? i + 1}" has no file that could be stored.`); continue; }
    const v = Number(x.volume);
    sounds.push({ id: safeId(x._id, `s${i}`), name: cut(String(x.name ?? 'Sound').trim() || 'Sound', LIMITS.name), asset: a.id,
      volume: Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5, repeat: !!x.repeat });
  }
  return { id: safeId(p._id, fallbackId), name: cut(String(p.name ?? 'Untitled playlist').trim() || 'Untitled playlist', LIMITS.name), sounds };
}

/** A Journal Entry as one story page: its pages in order, each under its own heading when there are several. */
export function journalToPage(j, fallbackId) {
  const pages = Array.isArray(j.pages) ? [...j.pages].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0)) : null;
  let text;
  if (pages) {
    const parts = pages.filter((p) => (p.type ?? 'text') === 'text').map((p) => {
      const body = p.text?.format === 2 && p.text?.markdown ? stripEnrichers(p.text.markdown) : htmlToMarkdown(p.text?.content ?? '');
      // A page's name becomes its heading, unless its text already starts with that heading.
      const named = body.startsWith('#') && body.split('\n', 1)[0].replace(/^#+\s*/, '').trim() === String(p.name ?? '').trim();
      return pages.length > 1 && p.name && p.title?.show !== false && !named ? `## ${p.name}\n\n${body}` : body;
    });
    text = parts.filter(Boolean).join('\n\n');
  } else text = htmlToMarkdown(j.content ?? '');
  return { id: safeId(j._id, fallbackId), title: cut(String(j.name ?? 'Untitled page').trim() || 'Untitled page', LIMITS.name), text: cut(text, LIMITS.text) };
}

/**
 * A Scene as a map. `image(src)` gives the stored asset {id, width, height} or null; `entryOf(actorId)` the
 * entry an Actor became ({kind, id}) or null; `pageIds` the story page ids that exist.
 */
export function sceneToMap(s, { image, entryOf, pageIds, journalNames }, warn) {
  const src = s.background?.src ?? s.img ?? null;
  const asset = src ? image(src) : null;
  if (src && !asset) warn(`Map "${s.name}": its image (${src}) is not in the ZIP or could not be stored.`);
  const g = typeof s.grid === 'object' && s.grid ? s.grid : {};
  const gridSize = Number(g.size ?? (typeof s.grid === 'number' ? s.grid : 100)) || 100;
  const distance = Number(g.distance ?? s.gridDistance ?? 5) || 5;
  const units = String(g.units ?? s.gridUnits ?? 'ft').toLowerCase();
  const feet = /^m/.test(units) ? distance * 3.28084 : distance;
  const sceneW = Number(s.width) || asset?.width || gridSize * 30;
  const sceneH = Number(s.height) || asset?.height || gridSize * 20;
  const padding = Number(s.padding ?? 0.25);
  const padX = Math.ceil((sceneW * padding) / gridSize) * gridSize;
  const padY = Math.ceil((sceneH * padding) / gridSize) * gridSize;
  const offX = Number(s.background?.offsetX ?? s.shiftX ?? 0) || 0;
  const offY = Number(s.background?.offsetY ?? s.shiftY ?? 0) || 0;
  const scale = asset?.width ? asset.width / sceneW : 1;
  const size = gridSize * scale;
  const mod = (a, n) => ((a % n) + n) % n;
  const grid = {
    size: Math.min(1000, Math.max(4, Math.round(size * 100) / 100)),
    offsetX: Math.round(mod(-offX * scale, size) * 100) / 100,
    offsetY: Math.round(mod(-offY * scale, size) * 100) / 100,
    feet: Math.round(feet * 100) / 100,
  };
  if (gridSize * scale < 4 || gridSize * scale > 1000) warn(`Map "${s.name}": its grid size was out of range and was changed.`);
  // Canvas pixels (Foundry) -> image pixels -> cells.
  const toCell = (x, y, round) => ({
    x: round(((Number(x) - padX - offX) * scale - grid.offsetX) / grid.size),
    y: round(((Number(y) - padY - offY) * scale - grid.offsetY) / grid.size),
  });

  const hotspots = [];
  for (const n of s.notes ?? []) {
    if (hotspots.length >= LIMITS.hotspots) { warn(`Map "${s.name}": only the first ${LIMITS.hotspots} notes became hot spots.`); break; }
    const c = toCell(n.x, n.y, Math.floor);
    const story = n.entryId && pageIds.has(n.entryId) ? n.entryId : null;
    const title = stripEnrichers(String(n.text || (n.entryId && journalNames.get(n.entryId)) || 'Note')).trim();
    hotspots.push({ id: safeId(n._id, `n${hotspots.length}`), x: c.x, y: c.y, w: 1, h: 1, title: cut(title, LIMITS.name), text: '', story, players: false });
  }
  const tokens = [];
  for (const t of s.tokens ?? []) {
    if (tokens.length >= LIMITS.tokens) { warn(`Map "${s.name}": only the first ${LIMITS.tokens} tokens were kept.`); break; }
    const c = toCell(t.x, t.y, Math.round);
    tokens.push({
      id: safeId(t._id, `t${tokens.length}`),
      name: cut(String(t.name ?? 'Token'), 80),
      entry: (t.actorId && entryOf(t.actorId)) || null,
      x: c.x, y: c.y,
      size: Math.min(10, Math.max(1, Math.round(Number(t.width) || 1))),
      hidden: !!t.hidden,
    });
  }
  // Walls that block sight (Foundry's sight 0 or old sense 0 don't) and doors; secret doors are doors too.
  const toPx = (x, y) => [Math.round((Number(x) - padX - offX) * scale * 10) / 10, Math.round((Number(y) - padY - offY) * scale * 10) / 10];
  const walls = [];
  for (const w of s.walls ?? []) {
    if (walls.length >= LIMITS.walls) { warn(`Map "${s.name}": only the first ${LIMITS.walls} walls were kept.`); break; }
    if (!Array.isArray(w.c) || w.c.length < 4 || w.sight === 0 || w.sense === 0) continue;
    const [x1, y1] = toPx(w.c[0], w.c[1]), [x2, y2] = toPx(w.c[2], w.c[3]);
    walls.push({ id: safeId(w._id, `w${walls.length}`), x1, y1, x2, y2, door: Number(w.door) > 0 });
  }
  // Lights: Foundry's radii are in grid distance units, and its dim radius is the outer one.
  const toFeet = (d) => Math.round(Math.max(0, Number(d) || 0) * (feet / distance) * 10) / 10;
  const lights = [];
  for (const l of s.lights ?? []) {
    if (lights.length >= LIMITS.lights) { warn(`Map "${s.name}": only the first ${LIMITS.lights} lights were kept.`); break; }
    const c = l.config ?? l;
    const bright = toFeet(c.bright), outer = toFeet(c.dim);
    if (bright <= 0 && outer <= 0) continue;
    const [x, y] = toPx(l.x, l.y);
    const color = typeof (c.color ?? l.tintColor) === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.color ?? l.tintColor) ? (c.color ?? l.tintColor) : null;
    lights.push({ id: safeId(l._id, `l${lights.length}`), x, y, bright: Math.min(1000, bright), dim: Math.min(1000, Math.max(0, outer - bright)), color });
  }
  const darkness = Number(s.environment?.darknessLevel ?? s.darkness ?? 0) || 0;
  return {
    id: safeId(s._id, `m${Math.random().toString(36).slice(2, 10)}`),
    name: cut(String(s.name ?? 'Untitled map').trim() || 'Untitled map', LIMITS.name),
    player: asset?.id ?? null, gm: null, grid, hotspots, tokens,
    dark: darkness >= 0.5, walls, lights,
  };
}

/** The V02 module document for a Foundry module's Scenes, Journal Entries, Roll Tables and Playlists. */
export function buildModule({ manifest, ruleSet, scenes, journals, tables = [], playlists = [], image, entryOf, sound = () => null }, warn) {
  const story = [];
  for (const [i, j] of journals.entries()) {
    if (story.length >= LIMITS.story) { warn(`Only the first ${LIMITS.story} journal entries became story pages.`); break; }
    story.push(journalToPage(j, `p${i}`));
  }
  const pageIds = new Set(story.map((p) => p.id));
  const journalNames = new Map(journals.map((j) => [j._id, j.name]));
  const maps = [];
  for (const s of scenes) {
    if (maps.length >= LIMITS.maps) { warn(`Only the first ${LIMITS.maps} scenes became maps.`); break; }
    maps.push(sceneToMap(s, { image, entryOf, pageIds, journalNames }, warn));
  }
  if (tables.length > LIMITS.tables) warn(`Only the first ${LIMITS.tables} roll tables were kept.`);
  if (playlists.length > LIMITS.playlists) warn(`Only the first ${LIMITS.playlists} playlists were kept.`);
  const rollTables = tables.slice(0, LIMITS.tables).map((t, i) => tableToModule(t, `t${i}`));
  const lists = playlists.slice(0, LIMITS.playlists).map((p, i) => playlistToModule(p, `pl${i}`, sound, warn)).filter((p) => p.sounds.length);
  const author = Array.isArray(manifest.authors) ? manifest.authors.map((a) => a?.name ?? a).filter(Boolean).join(', ') : manifest.author ?? '';
  return {
    manifest: {
      format: MODULE_FORMAT,
      name: cut(String(manifest.title ?? manifest.name ?? 'Foundry module'), LIMITS.name),
      version: cut(String(manifest.version ?? '1.0.0'), 20),
      author: cut(String(author), 80),
      ruleSet: { id: ruleSet.id, version: ruleSet.version },
    },
    maps: dedupe(maps),
    story: dedupe(story),
    tables: dedupe(rollTables),
    playlists: dedupe(lists),
  };
}

function dedupe(list) {
  const seen = new Set();
  return list.map((x) => {
    let id = x.id;
    for (let n = 2; seen.has(id); n++) id = `${x.id.slice(0, 36)}-${n}`;
    seen.add(id);
    return id === x.id ? x : { ...x, id };
  });
}

/** The game systems a module says it is for. */
export function systemsOf(manifest) {
  const rel = manifest.relationships?.systems;
  if (Array.isArray(rel)) return rel.map((s) => s?.id).filter(Boolean);
  if (Array.isArray(manifest.systems)) return manifest.systems;
  if (Array.isArray(manifest.system)) return manifest.system;
  return typeof manifest.system === 'string' ? [manifest.system] : [];
}
