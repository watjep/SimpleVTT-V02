// Imports a Foundry VTT module ZIP into this server: its images into a new asset folder, its Actors and Items
// into the Data Set (through the Rule Set's import rules) and its Scenes, Journal Entries, Roll Tables and Playlists
// (their sound files into the asset folder too) into a new module.
import { Readable } from 'node:stream';
import { basename } from 'node:path';
import { openZip } from './zip.js';
import { readModule, zipPathOf, FoundryError } from './packs.js';
import { htmlToMarkdown } from './html.js';
import { buildModule, imagesOf, soundsOf, systemsOf } from './convert.js';
import { HttpError } from '../http.js';

const MAX_WARNINGS = 60;

/**
 * @returns {{module: {id, name}, folder: {id, name}, counts: {maps, story, tables, playlists, entries, assets, skipped}, warnings: string[]}}
 */
export async function importFoundry({ zipPath, user, ruleSetId, ruleSets, dataSets, modules, library }) {
  if (!user.gm) throw new HttpError(403, 'Only a GM can import modules.');
  const rs = ruleSets.get(ruleSetId);
  const warnings = [];
  const warn = (m) => { if (warnings.length < MAX_WARNINGS) warnings.push(m); else if (warnings.length === MAX_WARNINGS) warnings.push('…and more.'); };
  let zip;
  try { zip = openZip(zipPath); } catch (e) { throw new HttpError(400, e.message); }
  try {
    let read;
    try { read = readModule(zip); } catch (e) { if (e instanceof FoundryError) throw new HttpError(400, e.message); throw e; }
    const { manifest, root, docs } = read;
    read.warnings.forEach(warn);
    const moduleId = String(manifest.id ?? manifest.name ?? '');
    const systems = systemsOf(manifest);
    const known = rs.json.imports?.foundry?.systems ?? [];
    if (systems.length && known.length && !systems.some((s) => known.includes(s))) {
      warn(`This module is for ${systems.join(', ')}; the ${rs.name} Rule Set imports ${known.join(', ')}, so creatures and items may not come across well.`);
    }
    if (!rs.canImport('foundry')) warn(`The ${rs.name} Rule Set has no Foundry import rules, so Actors and Items were skipped.`);

    // Which Actors and Items the Rule Set takes. Embedded items (an Actor's) are part of their Actor.
    const scenes = docs.Scene ?? [];
    const journals = docs.JournalEntry ?? [];
    const actors = rs.canImport('foundry') ? docs.Actor ?? [] : [];
    const items = rs.canImport('foundry') ? docs.Item ?? [] : [];
    const tables = docs.RollTable ?? [];
    const playlists = docs.Playlist ?? [];
    const skipped = (docs.Macro?.length ?? 0) + (docs.Cards?.length ?? 0);
    if (!scenes.length && !journals.length && !actors.length && !items.length && !tables.length && !playlists.length) {
      throw new HttpError(400, 'This module has no scenes, journals, actors, items, roll tables or playlists to import.');
    }

    // Images: store each one the module uses once, in a new folder named after the module.
    const title = String(manifest.title ?? manifest.name ?? 'Foundry module');
    const folder = await newFolder(library, user, `Foundry: ${title.replace(/[\\/\u0000-\u001f\u007f]/g, '-')}`.slice(0, 80));
    const stored = new Map(); // zip path -> asset
    const wanted = new Set();
    for (const [type, list] of [['Scene', scenes], ['Actor', actors], ['Item', items]]) {
      for (const d of list) for (const src of imagesOf(type, d)) { const p = zipPathOf(zip, root, moduleId, src); if (p) wanted.add(p); }
    }
    for (const d of playlists) for (const src of soundsOf(d)) { const p = zipPathOf(zip, root, moduleId, src); if (p) wanted.add(p); }
    for (const p of wanted) {
      try {
        const a = await library.assets.keep(user, folder.id, Readable.from([zip.read(p, 64 * 1024 * 1024)]), basename(p));
        stored.set(p, a);
      } catch (e) { warn(`File ${p.slice(root.length)} was not stored: ${e.message}`); }
    }
    const image = (src) => { const p = zipPathOf(zip, root, moduleId, src); return p ? stored.get(p) ?? null : null; };
    const imageId = (src) => { const a = image(src); return a ? String(a.id) : null; }; // asset fields hold ids as text

    // Actors and Items -> Data Set entries.
    const entryByActor = new Map();
    let entries = 0, problemsSeen = 0;
    for (const [from, list] of [['Actor', actors], ['Item', items]]) {
      for (const d of list) {
        const r = rs.importDoc('foundry', from, d, { markdown: htmlToMarkdown, image: imageId });
        if (!r) continue;
        try {
          const e = dataSets.importEntry(user, rs.id, r.kind, r.value);
          entries++;
          if (from === 'Actor') entryByActor.set(d._id, { kind: e.kind, id: e.id });
          if (r.problems.length && problemsSeen++ < 10) warn(`${d.name}: ${r.problems.slice(0, 3).join('; ')}${r.problems.length > 3 ? '; …' : ''}`);
        } catch (e) { warn(`${d.name} was not imported: ${e.message}`); }
      }
    }
    if (problemsSeen > 10) warn(`${problemsSeen - 10} more entries had fields that did not map and were left at their defaults.`);

    // Scenes and Journal Entries -> a module.
    let created = null;
    if (scenes.length || journals.length || tables.length || playlists.length) {
      const doc = buildModule({ manifest, ruleSet: rs, scenes, journals, tables, playlists, image, sound: image, entryOf: (id) => entryByActor.get(id) ?? null }, warn);
      created = modules.create(user, doc);
    }
    return {
      module: created && { id: created.id, name: created.name },
      folder,
      counts: { maps: created?.data.maps.length ?? 0, story: created?.data.story.length ?? 0, tables: created?.data.tables.length ?? 0,
        playlists: created?.data.playlists.length ?? 0, entries, assets: stored.size, skipped },
      warnings,
    };
  } finally {
    zip.close();
  }
}

async function newFolder(library, user, name) {
  const root = library.rootId();
  for (let n = 1; ; n++) {
    const tryName = n === 1 ? name : `${name.slice(0, 74)} (${n})`;
    try { return { id: library.folders.create(user, root, tryName), name: tryName }; } catch (e) {
      if (!(e instanceof HttpError && e.status === 409) || n > 50) throw e;
    }
  }
}
