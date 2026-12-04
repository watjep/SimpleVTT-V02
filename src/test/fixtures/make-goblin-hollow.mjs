// Makes the test fixture src/test/fixtures/goblin-hollow: a small Foundry VTT module (dnd5e) with an Adventure pack
// and an Actor pack in LevelDB, as Foundry v11+ writes them, and an older NeDB journal pack. The packs are written
// with classic-level, the LevelDB library Foundry uses, which is not a dependency of this app. To remake them:
//   npm install classic-level   (anywhere, e.g. a scratch folder)
//   node src/test/fixtures/make-goblin-hollow.mjs <path to that folder's node_modules/classic-level/index.js>
import { mkdirSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync, crc32 } from 'node:zlib';

const { ClassicLevel } = await import(pathToFileURL(process.argv[2]).href);
const out = join(dirname(fileURLToPath(import.meta.url)), 'goblin-hollow');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'packs'), { recursive: true });
mkdirSync(join(out, 'maps'), { recursive: true });

// A real 1000x500 PNG (the scene is 2000x1000, so the importer must scale the grid by half).
function png(w, h) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x40);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
writeFileSync(join(out, 'maps', 'hollow.png'), png(1000, 500));
writeFileSync(join(out, 'maps', 'boss.png'), png(64, 64));

writeFileSync(join(out, 'module.json'), JSON.stringify({
  id: 'goblin-hollow', title: 'Goblin Hollow', version: '1.2.0', authors: [{ name: 'Test Author' }],
  compatibility: { minimum: '11', verified: '12' },
  relationships: { systems: [{ id: 'dnd5e', type: 'system' }] },
  packs: [
    { name: 'adventure', label: 'Goblin Hollow', path: 'packs/adventure', type: 'Adventure', system: 'dnd5e' },
    { name: 'monsters', label: 'Monsters', path: 'packs/monsters', type: 'Actor', system: 'dnd5e' },
    { name: 'lore', label: 'Lore', path: 'packs/lore.db', type: 'JournalEntry' },
  ],
}, null, 2));

const abilities = (s, d, c, i, w, ch, saves = []) => Object.fromEntries(Object.entries({ str: s, dex: d, con: c, int: i, wis: w, cha: ch })
  .map(([k, v]) => [k, { value: v, proficient: saves.includes(k) ? 1 : 0 }]));

const boss = {
  _id: 'act0000000000001', name: 'Goblin Boss', type: 'npc', img: 'modules/goblin-hollow/maps/boss.png',
  prototypeToken: { texture: { src: 'modules/goblin-hollow/maps/boss.png' }, width: 1, height: 1 },
  system: {
    abilities: abilities(10, 15, 10, 10, 8, 10, ['dex']),
    attributes: { ac: { flat: 17, calc: 'natural' }, hp: { value: 21, max: 21, formula: '6d6' }, movement: { walk: 30, units: 'ft' }, senses: { darkvision: 60, units: 'ft' } },
    details: { cr: 1, type: { value: 'humanoid', subtype: 'goblinoid' }, alignment: 'Chaotic Neutral', biography: { value: '<p>The <em>boss</em> of the hollow.</p>' } },
    traits: { size: 'sm', dr: { value: [] }, di: { value: ['poison'] }, ci: { value: ['charmed'] }, languages: { value: ['common', 'goblin'], custom: '' } },
    skills: { ste: { value: 2 }, prc: { value: 1 } },
    resources: { legact: { max: 0 } },
  },
  items: [
    { _id: 'itm0000000000001', name: 'Scimitar', type: 'weapon', system: { activation: { type: 'action' }, description: { value: '<p><em>Melee Weapon Attack:</em> +4 to hit, [[/r 1d6+2]] slashing.</p>' }, damage: { parts: [['1d6 + @mod', 'slashing']] }, type: { value: 'martialM' }, properties: ['fin', 'lgt'] } },
    { _id: 'itm0000000000002', name: 'Nimble Escape', type: 'feat', system: { activation: { type: 'bonus' }, description: { value: '<p>Disengage or Hide.</p>' } } },
    { _id: 'itm0000000000003', name: 'Keen Ears', type: 'feat', system: { activation: { type: '' }, description: { value: '<p>Hears everything.</p>' } } },
  ],
};
const scene = {
  _id: 'scn0000000000001', name: 'The Hollow', width: 2000, height: 1000, padding: 0.25,
  background: { src: 'modules/goblin-hollow/maps/hollow.png', offsetX: 0, offsetY: 0 },
  grid: { type: 1, size: 100, distance: 5, units: 'ft' },
  // Padding is 500 x 300 px here, so the token's top left (800, 500) is cell (3, 2) and the note (1050, 450) is in cell (5, 1).
  tokens: [{ _id: 'tok0000000000001', name: 'Goblin Boss', x: 800, y: 500, width: 1, height: 1, hidden: true, actorId: 'act0000000000001' }],
  notes: [{ _id: 'not0000000000001', x: 1050, y: 450, entryId: 'jrn0000000000001', text: '' }],
};
const journal = {
  _id: 'jrn0000000000001', name: 'The Hollow',
  pages: [
    { _id: 'pag0000000000002', name: 'Treasure', type: 'text', sort: 200, text: { format: 1, content: '<p>A chest with 50 gp.</p>' } },
    { _id: 'pag0000000000001', name: 'Arrival', type: 'text', sort: 100, text: { format: 1, content: '<h2>Arrival</h2>\n<p>The <strong>goblins</strong> wait. See @UUID[Actor.act0000000000001]{Goblin Boss} &amp; friends.</p>\n<ul><li>Rope</li><li>Torch</li></ul>' } },
  ],
};
const longbow = {
  _id: 'itm0000000000010', name: 'Longbow', type: 'weapon', img: 'icons/weapons/bows/longbow.webp',
  system: { damage: { base: { number: 1, denomination: 8, types: ['piercing'] } }, type: { value: 'martialR' }, properties: ['amm', 'hvy', 'two'],
    range: { value: 150, long: 600 }, price: { value: 50, denomination: 'gp' }, weight: { value: 2, units: 'lb' }, mastery: 'slow' },
};
const potion = { _id: 'itm0000000000011', name: 'Potion of Healing', type: 'consumable', system: { type: { value: 'potion' }, rarity: 'common', price: { value: 50, denomination: 'gp' }, description: { value: '<p>Regain [[/r 2d4+2]] HP.</p>' } } };
const classItem = { _id: 'itm0000000000012', name: 'Fighter', type: 'class', system: { levels: 1 } };

async function pack(name, fill) {
  const db = new ClassicLevel(join(out, 'packs', name), { valueEncoding: 'json' });
  await fill(db);
  await db.close();
  for (const f of ['LOCK', 'LOG', 'LOG.old']) rmSync(join(out, 'packs', name, f), { force: true });
}

await pack('adventure', async (db) => {
  await db.put('!adventures!adv0000000000001', {
    _id: 'adv0000000000001', name: 'Goblin Hollow', img: '', caption: '', description: '<p>A short adventure.</p>',
    scenes: [scene], actors: [boss], items: [longbow, potion, classItem], journal: [journal], tables: [], macros: [], cards: [], playlists: [], combats: [], folders: [],
  });
  await db.compactRange('!', '~');
});

// Actor pack: Actors with their items in sublevels. The wolf is compacted into a table file; the rat, and a later
// change to the wolf's HP, stay in the log, as happens when Foundry writes after the last compaction.
await pack('monsters', async (db) => {
  const wolf = {
    _id: 'wlf0000000000001', name: 'Wolf', type: 'npc', items: ['bit0000000000001'],
    system: { abilities: abilities(12, 15, 12, 3, 12, 6), attributes: { ac: { flat: 13 }, hp: { value: 11, max: 11, formula: '2d8 + 2' }, movement: { walk: 40 } },
      details: { cr: 0.25, type: { value: 'beast' }, alignment: 'Unaligned' }, traits: { size: 'med' }, skills: { prc: { value: 1 }, ste: { value: 1 } } },
  };
  await db.put('!actors!wlf0000000000001', wolf);
  await db.put('!actors.items!wlf0000000000001.bit0000000000001', { _id: 'bit0000000000001', name: 'Bite', type: 'weapon',
    system: { activities: { dnd5eactivity000: { type: 'attack', activation: { type: 'action' } } }, description: { value: '<p>Bite: 2d4 + 2 piercing.</p>' } } });
  await db.put('!actors!gone000000000001', { _id: 'gone000000000001', name: 'Deleted', type: 'npc', system: {} });
  await db.compactRange('!', '~');
  await db.put('!actors!wlf0000000000001', { ...wolf, system: { ...wolf.system, attributes: { ...wolf.system.attributes, hp: { value: 13, max: 13, formula: '2d8 + 4' } } } });
  await db.put('!actors!rat0000000000001', { _id: 'rat0000000000001', name: 'Rat', type: 'npc', items: [],
    system: { abilities: abilities(2, 11, 9, 2, 10, 4), attributes: { ac: { flat: 10 }, hp: { max: 1 } }, details: { cr: 0 }, traits: { size: 'tiny' } } });
  await db.del('!actors!gone000000000001');
});

writeFileSync(join(out, 'packs', 'lore.db'), [
  { _id: 'old0000000000001', name: 'Old Lore', content: '<p>First draft.</p>' },
  { _id: 'old0000000000002', name: 'Removed', content: '<p>Gone.</p>' },
  { _id: 'old0000000000001', name: 'Old Lore', content: '<p>Ancient &amp; <b>old</b>.</p>' },
  { _id: 'old0000000000002', $$deleted: true },
].map((d) => JSON.stringify(d)).join('\n') + '\n');

console.log(readdirSync(join(out, 'packs', 'monsters')), readdirSync(join(out, 'packs', 'adventure')));
