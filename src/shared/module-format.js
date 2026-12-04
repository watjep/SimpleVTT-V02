// The V02 module format, version 1. It follows Foundry VTT's Adventure: a module bundles maps (Foundry Scenes),
// story pages (Journal Entries) and the Data Set entries it adds (Actors and Items), with the Rule Set it needs.
// The server stores a module as one JSON document of this shape; exported as files it becomes manifest.json,
// maps/<id>.json, story/<id>.md, data/<id>.json and tree.json (see docs/module-format.md).
//
// Used by the server (to check every save) and the browser (to make new parts).

export const MODULE_FORMAT = 1;
export const LIMITS = { maps: 100, story: 500, hotspots: 200, tokens: 300, walls: 2000, lights: 200, text: 50000, name: 120 };

const BAD = (m) => { throw new ModuleError(m); };
export class ModuleError extends Error {}

const str = (v, max, what) => {
  if (v == null) v = '';
  if (typeof v !== 'string') BAD(`${what} must be text.`);
  if (v.length > max) BAD(`${what} is longer than ${max} characters.`);
  return v;
};
const num = (v, lo, hi, what) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) BAD(`${what} must be a number from ${lo} to ${hi}.`);
  return n;
};
const id = (v, what) => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(v)) BAD(`${what} needs an id of letters, digits, - or _.`);
  return v;
};
const assetRef = (v, what) => (v == null ? null : Number.isInteger(v) && v > 0 ? v : BAD(`${what} must be an asset.`));
const list = (v, max, what) => {
  if (v == null) return [];
  if (!Array.isArray(v)) BAD(`${what} must be a list.`);
  if (v.length > max) BAD(`A module has at most ${max} ${what.toLowerCase()}.`);
  return v;
};
const unique = (items, what) => {
  const seen = new Set();
  for (const x of items) { if (seen.has(x.id)) BAD(`Two ${what} share the id "${x.id}".`); seen.add(x.id); }
  return items;
};

export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export function newModule({ name, ruleSet, author = '' }) {
  return {
    manifest: { format: MODULE_FORMAT, name, version: '0.1.0', author, ruleSet: { id: ruleSet.id, version: ruleSet.version } },
    maps: [],
    story: [],
  };
}

export const newMap = (name = 'New map') => ({
  id: newId(), name, player: null, gm: null,
  grid: { size: 50, offsetX: 0, offsetY: 0, feet: 5 },
  hotspots: [], tokens: [], dark: false, walls: [], lights: [],
});

export const newPage = (title = 'New page') => ({ id: newId(), title, text: '' });

/** Checks and cleans a module document. Throws ModuleError with a message for the user. */
export function cleanModule(doc) {
  if (!doc || typeof doc !== 'object') BAD('A module must be an object.');
  const m = doc.manifest ?? {};
  const manifest = {
    format: MODULE_FORMAT,
    name: str(m.name, LIMITS.name, 'The module name').trim() || BAD('A module needs a name.'),
    version: str(m.version ?? '0.1.0', 20, 'The version'),
    author: str(m.author, 80, 'The author'),
    ruleSet: { id: str(m.ruleSet?.id, 80, 'The Rule Set id') || BAD('A module names its Rule Set.'), version: str(m.ruleSet?.version, 20, 'The Rule Set version') },
  };
  const maps = unique(list(doc.maps, LIMITS.maps, 'Maps').map((x, i) => cleanMap(x, `Map ${i + 1}`)), 'maps');
  const story = unique(list(doc.story, LIMITS.story, 'Story pages').map((p, i) => ({
    id: id(p?.id, `Story page ${i + 1}`),
    title: str(p.title, LIMITS.name, 'A page title').trim() || 'Untitled page',
    text: str(p.text, LIMITS.text, 'A story page'),
  })), 'story pages');
  return { manifest, maps, story };
}

export function cleanMap(x, what = 'A map') {
  if (!x || typeof x !== 'object') BAD(`${what} must be an object.`);
  const g = x.grid ?? {};
  return {
    id: id(x.id, what),
    name: str(x.name, LIMITS.name, `${what}'s name`).trim() || 'Untitled map',
    player: assetRef(x.player, `${what}'s Player image`),
    gm: assetRef(x.gm, `${what}'s GM image`),
    grid: {
      size: num(g.size ?? 50, 4, 1000, 'The grid cell size'),
      offsetX: num(g.offsetX ?? 0, -1000, 1000, 'The grid offset'),
      offsetY: num(g.offsetY ?? 0, -1000, 1000, 'The grid offset'),
      feet: num(g.feet ?? 5, 0.1, 1000, 'Feet per cell'),
    },
    hotspots: unique(list(x.hotspots, LIMITS.hotspots, 'Hot spots').map((h, i) => ({
      id: id(h?.id, `Hot spot ${i + 1}`),
      x: Math.round(num(h.x, -10000, 10000, 'A hot spot position')),
      y: Math.round(num(h.y, -10000, 10000, 'A hot spot position')),
      w: Math.round(num(h.w ?? 1, 1, 1000, 'A hot spot width')),
      h: Math.round(num(h.h ?? 1, 1, 1000, 'A hot spot height')),
      title: str(h.title, LIMITS.name, 'A hot spot title'),
      text: str(h.text, 10000, 'A hot spot text'),
      story: h.story == null || h.story === '' ? null : id(h.story, 'A hot spot\'s story page'),
      players: !!h.players,
    })), 'hot spots'),
    // Lighting: a dark map shows only what lights and darkvision reach. Walls (map pixels) block sight; doors
    // are walls that can open. Lights have bright and dim radii in feet.
    dark: !!x.dark,
    walls: unique(list(x.walls, LIMITS.walls, 'Walls').map((w, i) => ({
      id: id(w?.id, `Wall ${i + 1}`),
      x1: num(w.x1, -10000, 100000, 'A wall end'), y1: num(w.y1, -10000, 100000, 'A wall end'),
      x2: num(w.x2, -10000, 100000, 'A wall end'), y2: num(w.y2, -10000, 100000, 'A wall end'),
      door: !!w.door,
    })), 'walls'),
    lights: unique(list(x.lights, LIMITS.lights, 'Lights').map((l, i) => ({
      id: id(l?.id, `Light ${i + 1}`),
      x: num(l.x, -10000, 100000, 'A light position'), y: num(l.y, -10000, 100000, 'A light position'),
      bright: num(l.bright ?? 20, 0, 1000, 'A light\'s bright radius'),
      dim: num(l.dim ?? 20, 0, 1000, 'A light\'s dim radius'),
      color: typeof l.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(l.color) ? l.color : null,
    })), 'lights'),
    tokens: unique(list(x.tokens, LIMITS.tokens, 'Tokens').map((t, i) => ({
      id: id(t?.id, `Token ${i + 1}`),
      name: str(t.name, 80, 'A token name'),
      entry: t.entry == null ? null : { kind: str(t.entry.kind, 40, 'A token\'s kind'), id: str(t.entry.id, 80, 'A token\'s entry') },
      x: Math.round(num(t.x, -10000, 10000, 'A token position')),
      y: Math.round(num(t.y, -10000, 10000, 'A token position')),
      size: Math.round(num(t.size ?? 1, 1, 10, 'A token size')),
      hidden: !!t.hidden,
    })), 'tokens'),
  };
}

/** The module as the files of the format: {path: text}. */
export function toFiles(doc, entries = []) {
  const files = {
    'manifest.json': JSON.stringify(doc.manifest, null, 2),
    'tree.json': JSON.stringify({ maps: doc.maps.map((m) => m.id), story: doc.story.map((p) => p.id) }, null, 2),
  };
  for (const m of doc.maps) files[`maps/${m.id}.json`] = JSON.stringify(m, null, 2);
  for (const p of doc.story) files[`story/${p.id}.md`] = `# ${p.title}\n\n${p.text}`;
  for (const e of entries) files[`data/${e.id}.json`] = JSON.stringify({ kind: e.kind, data: e.data }, null, 2);
  return files;
}
