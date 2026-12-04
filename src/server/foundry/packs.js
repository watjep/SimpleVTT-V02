// Reads a Foundry VTT module out of its ZIP: module.json and every compendium pack it lists, LevelDB packs
// (Foundry v11 and later) and the older NeDB .db files. Embedded documents (a Scene's tokens, an Actor's items,
// a Journal Entry's pages) are put back into their parents, and Adventures are opened up into their contents.
import { readLevelDb } from './leveldb.js';

export class FoundryError extends Error {}

// LevelDB collection names -> document types.
const COLLECTIONS = {
  actors: 'Actor', items: 'Item', scenes: 'Scene', journal: 'JournalEntry', adventures: 'Adventure',
  tables: 'RollTable', playlists: 'Playlist', macros: 'Macro', cards: 'Cards', folders: 'Folder',
};
const ADVENTURE_FIELDS = { scenes: 'Scene', actors: 'Actor', items: 'Item', journal: 'JournalEntry', tables: 'RollTable', playlists: 'Playlist', macros: 'Macro', cards: 'Cards', folders: 'Folder' };
const MAX_PACK_FILE = 256 * 1024 * 1024;

const parseJson = (text, where) => {
  try { return JSON.parse(text); } catch { throw new FoundryError(`${where} is not valid JSON.`); }
};

/** Finds module.json: the shallowest one in the ZIP. Returns {root, manifest}. */
export function findManifest(zip) {
  const found = zip.names.filter((n) => /(^|\/)module\.json$/i.test(n)).sort((a, b) => a.split('/').length - b.split('/').length);
  if (!found.length) throw new FoundryError('This ZIP has no module.json, so it is not a Foundry VTT module.');
  const name = found[0];
  return { root: name.slice(0, name.length - 'module.json'.length), manifest: parseJson(zip.read(name).toString('utf8'), 'module.json') };
}

const cleanPath = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');

/**
 * Reads the module. Returns {manifest, root, docs: {Scene: [...], Actor: [...], ...}, warnings}.
 * Each document gets `_pack` (the pack's label) so the importer can name where things came from.
 */
export function readModule(zip) {
  const { root, manifest } = findManifest(zip);
  const docs = {};
  const warnings = [];
  const seen = new Set();
  const push = (type, doc, pack) => {
    if (!doc || typeof doc !== 'object') return;
    const key = `${type}:${doc._id}`;
    if (doc._id && seen.has(key)) return;
    seen.add(key);
    (docs[type] ??= []).push({ ...doc, _pack: pack });
    if (type === 'Adventure') {
      for (const [field, t] of Object.entries(ADVENTURE_FIELDS)) for (const d of doc[field] ?? []) push(t, d, doc.name ?? pack);
    }
  };

  for (const pack of manifest.packs ?? []) {
    const label = pack.label ?? pack.name ?? 'pack';
    const type = pack.type ?? pack.entity ?? null;
    let path = cleanPath(pack.path ?? `packs/${pack.name}`);
    const dir = `${root}${path.replace(/\.db$/i, '')}/`;
    try {
      const files = zip.names.filter((n) => n.startsWith(dir) && !n.slice(dir.length).includes('/'));
      if (files.some((n) => /\.(ldb|sst|log)$/i.test(n))) {
        const map = readLevelDb(files.map((n) => ({ name: n, data: zip.read(n, MAX_PACK_FILE) })));
        for (const [t, list] of Object.entries(fromLevelDb(map))) for (const d of list) push(t, d, label);
      } else if (zip.has(`${root}${path}`) || zip.has(`${root}${path}.db`)) {
        const name = zip.has(`${root}${path}`) ? `${root}${path}` : `${root}${path}.db`;
        if (!type) { warnings.push(`Pack "${label}" does not say what it holds, so it was skipped.`); continue; }
        for (const d of fromNeDb(zip.read(name, MAX_PACK_FILE).toString('utf8'))) push(type, d, label);
      } else warnings.push(`Pack "${label}" is listed in module.json but is not in the ZIP.`);
    } catch (e) {
      warnings.push(`Pack "${label}" could not be read: ${e.message}`);
    }
  }
  return { manifest, root, docs, warnings };
}

/** NeDB: one JSON document per line; a later line with the same _id replaces an earlier one. */
export function fromNeDb(text) {
  const byId = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d.$$deleted) byId.delete(d._id);
    else if (d._id) byId.set(d._id, d);
  }
  return [...byId.values()];
}

/**
 * LevelDB packs keep each document under "!<collection>!<id>" and embedded ones under
 * "!<collection>.<field>!<parentId>.<id>" (deeper levels add more of both). Returns {Type: [docs]}.
 */
export function fromLevelDb(map) {
  const byKey = new Map();
  const embedded = [];
  for (const [key, value] of map) {
    const m = /^!([^!]+)!(.+)$/.exec(key);
    if (!m) continue;
    let doc;
    try { doc = JSON.parse(value); } catch { continue; }
    const path = m[1].split('.');
    const ids = m[2].split('.');
    if (path.length !== ids.length) continue;
    byKey.set(`${m[1]}!${m[2]}`, doc);
    if (path.length > 1) embedded.push({ path, ids, doc });
  }
  for (const { path, ids, doc } of embedded) {
    const parent = byKey.get(`${path.slice(0, -1).join('.')}!${ids.slice(0, -1).join('.')}`);
    if (!parent) continue;
    const field = path[path.length - 1];
    const id = ids[ids.length - 1];
    if (!Array.isArray(parent[field])) parent[field] = [];
    const i = parent[field].indexOf(id);
    if (i >= 0) parent[field][i] = doc;
    else if (!parent[field].some((x) => x && x._id === id)) parent[field].push(doc);
  }
  const out = {};
  for (const [key, doc] of byKey) {
    const coll = key.slice(0, key.indexOf('!'));
    if (coll.includes('.')) continue;
    const type = COLLECTIONS[coll];
    if (type) (out[type] ??= []).push(doc);
  }
  // Ids of embedded documents that never turned up are dropped.
  for (const list of Object.values(out)) for (const d of list) dropDanglingIds(d);
  return out;
}

function dropDanglingIds(doc, depth = 0) {
  if (!doc || typeof doc !== 'object' || depth > 4) return;
  for (const f of ['items', 'effects', 'tokens', 'notes', 'pages', 'walls', 'lights', 'drawings', 'tiles', 'sounds', 'results', 'regions', 'templates']) {
    if (Array.isArray(doc[f])) {
      doc[f] = doc[f].filter((x) => x && typeof x === 'object');
      for (const x of doc[f]) dropDanglingIds(x, depth + 1);
    }
  }
}

/** Turns a path Foundry stores ("modules/<id>/maps/a.webp") into the ZIP entry name, or null if not in it. */
export function zipPathOf(zip, root, moduleId, src) {
  if (typeof src !== 'string' || !src || /^[a-z]+:/i.test(src)) return null;
  let p = cleanPath(decodeURIComponentSafe(src.split('?')[0]));
  const prefix = `modules/${moduleId}/`;
  if (p.startsWith(prefix)) p = p.slice(prefix.length);
  const name = `${root}${p}`;
  return zip.has(name) ? name : null;
}

function decodeURIComponentSafe(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}
