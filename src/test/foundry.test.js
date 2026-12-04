import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, crc32 } from 'node:zlib';
import { createApp } from '../server/app.js';
import { openZip } from '../server/foundry/zip.js';
import { readModule } from '../server/foundry/packs.js';
import { snappyDecompress } from '../server/foundry/leveldb.js';
import { htmlToMarkdown } from '../server/foundry/html.js';
import { loadRuleSet } from '../rules/ruleset.js';
import { buildModule } from '../server/foundry/convert.js';
import { cleanModule } from '../shared/module-format.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/goblin-hollow/', import.meta.url));
const RS = 'dnd5e-srd-5.2';
const dir = mkdtempSync(join(tmpdir(), 'vtt-foundry-'));
const ruleSet = loadRuleSet(JSON.parse(readFileSync(new URL(`../rulesets/${RS}/ruleset.json`, import.meta.url), 'utf8')));

/** A ZIP of a folder, as Foundry modules are shared: everything under a top folder named after the module. */
function zipFolder(folder, top) {
  const files = [];
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else files.push(p); } };
  walk(folder);
  const locals = [], centrals = [];
  let offset = 0;
  for (const p of files) {
    const name = Buffer.from(`${top}/${relative(folder, p).replace(/\\/g, '/')}`);
    const data = readFileSync(p);
    const comp = deflateRawSync(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6); head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(data), 14); head.writeUInt32LE(comp.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(name.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x800, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc32(data), 16); cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    locals.push(head, name, comp);
    centrals.push(cen, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const zipPath = join(dir, 'goblin-hollow.zip');
let server, base;
before(async () => {
  writeFileSync(zipPath, zipFolder(FIXTURE, 'goblin-hollow'));
  server = createApp({ dbPath: join(dir, 'vtt.db'), assetDir: join(dir, 'assets'), log: () => {} });
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('Snappy: literals and copies, including overlapping ones', () => {
  // "abcabcabcabcX": literal "abc", copy 9 bytes from 3 back (overlapping), literal "X".
  const buf = Buffer.from([13, 2 << 2, 0x61, 0x62, 0x63, (9 - 1) << 2 | 2, 3, 0, 0 << 2, 0x58]);
  assert.equal(snappyDecompress(buf).toString(), 'abcabcabcabcX');
  assert.throws(() => snappyDecompress(Buffer.from([5, 0 << 2 | 1, 0])));
});

test('HTML becomes story Markdown, with Foundry enrichers resolved', () => {
  const md = htmlToMarkdown('<h2>Arrival</h2>\n<p>The <strong>goblins</strong> wait. See @UUID[Actor.x]{Goblin Boss} &amp; friends.</p><ul><li>Rope</li><li>Torch</li></ul><p>Roll [[/r 1d20+2]].</p>');
  assert.equal(md, '## Arrival\n\nThe **goblins** wait. See Goblin Boss & friends.\n\n- Rope\n- Torch\n\nRoll 1d20+2.');
  assert.equal(htmlToMarkdown('<p>a<br>b &#8212; &lt;c&gt;</p><script>x()</script>'), 'a\nb — <c>');
});

test('reads a module ZIP: LevelDB packs (tables and logs), NeDB packs and Adventures', () => {
  const zip = openZip(zipPath);
  try {
    const { manifest, root, docs, warnings } = readModule(zip);
    assert.equal(manifest.id, 'goblin-hollow');
    assert.equal(root, 'goblin-hollow/');
    assert.deepEqual(warnings, []);
    assert.deepEqual(docs.Scene.map((d) => d.name), ['The Hollow']);
    assert.deepEqual(docs.JournalEntry.map((d) => d.name).sort(), ['Old Lore', 'The Hollow']);
    assert.equal(docs.JournalEntry.find((d) => d.name === 'Old Lore').content, '<p>Ancient &amp; <b>old</b>.</p>');
    assert.deepEqual(docs.Actor.map((d) => d.name).sort(), ['Goblin Boss', 'Rat', 'Wolf']);
    const wolf = docs.Actor.find((d) => d.name === 'Wolf');
    assert.equal(wolf.system.attributes.hp.max, 13, 'the later write in the log wins');
    assert.equal(wolf.items[0].name, 'Bite', 'embedded items are put back into their Actor');
    assert.deepEqual(docs.Item.map((d) => d.name).sort(), ['Fighter', 'Longbow', 'Potion of Healing']);
  } finally { zip.close(); }
});

test('the 5e Rule Set maps Foundry dnd5e Actors and Items onto its kinds', () => {
  const zip = openZip(zipPath);
  let docs;
  try { ({ docs } = readModule(zip)); } finally { zip.close(); }
  const md = { markdown: htmlToMarkdown };
  const boss = ruleSet.importDoc('foundry', 'Actor', docs.Actor.find((d) => d.name === 'Goblin Boss'), md);
  assert.equal(boss.kind, 'monster');
  const v = boss.value;
  assert.equal(v.size, 'small');
  assert.equal(v.creatureType, 'humanoid');
  assert.equal(v.tags, 'goblinoid');
  assert.equal(v.ac, 17);
  assert.equal(v.hp, 21);
  assert.equal(v.hitDice, '6d6');
  assert.equal(v.abilities.dex, 15);
  assert.equal(v.saveProficiencies.dex, true);
  assert.equal(v.skills.stealth, 'expertise');
  assert.equal(v.skills.perception, 'proficient');
  assert.deepEqual(v.immunities, ['poison']);
  assert.deepEqual(v.conditionImmunities, ['charmed']);
  assert.equal(v.senses, 'darkvision 60 ft');
  assert.equal(v.languages, 'common, goblin');
  assert.equal(v.cr, '1');
  assert.deepEqual(v.actions.map((a) => a.name), ['Scimitar']);
  assert.match(v.actions[0].text, /\*Melee Weapon Attack:\* \+4 to hit, 1d6\+2 slashing\./);
  assert.deepEqual([v.actions[0].toHit, v.actions[0].damage, v.actions[0].damageType], [4, '1d6 + 2', 'slashing'], 'the Scimitar can be rolled');
  assert.deepEqual(v.bonusActions.map((a) => a.name), ['Nimble Escape']);
  assert.deepEqual(v.traits.map((a) => a.name), ['Keen Ears']);
  assert.equal(v.notes, 'The *boss* of the hollow.');

  const wolf = ruleSet.importDoc('foundry', 'Actor', docs.Actor.find((d) => d.name === 'Wolf'), md).value;
  assert.equal(wolf.cr, '1/4');
  assert.equal(wolf.speed.walk, 40);
  assert.deepEqual(wolf.actions.map((a) => a.name), ['Bite'], 'dnd5e 4 activities give the activation');

  const bow = ruleSet.importDoc('foundry', 'Item', docs.Item.find((d) => d.name === 'Longbow'), md);
  assert.equal(bow.kind, 'weapon');
  assert.deepEqual([bow.value.category, bow.value.type, bow.value.damage, bow.value.damageType], ['martial', 'ranged', '1d8', 'piercing']);
  assert.deepEqual(bow.value.properties, ['ammunition', 'heavy', 'twoHanded']);
  assert.deepEqual(bow.value.range, { normal: 150, long: 600 });
  assert.equal(bow.value.mastery, 'slow');
  assert.deepEqual(bow.value.cost, { amount: 50, coin: 'gp' });

  const potion = ruleSet.importDoc('foundry', 'Item', docs.Item.find((d) => d.name === 'Potion of Healing'), md);
  assert.equal(potion.kind, 'item');
  assert.equal(potion.value.category, 'potion');
  assert.equal(potion.value.description, 'Regain 2d4+2 HP.');
  assert.equal(ruleSet.importDoc('foundry', 'Item', docs.Item.find((d) => d.name === 'Fighter'), md), null, 'class items have no rule');
});

test('Foundry monster attacks, saves and spells become features the table can roll', () => {
  const abil = (o) => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, { value: x }]));
  const act = (type, more) => ({ a1: { type, activation: { type: 'action' }, ...more } });
  const item = (name, type, system) => ({ name, type, system: { description: { value: '' }, ...system } });
  // A dnd5e 4 NPC as the SRD compendium stores it: numbers come from its scores, CR and activities.
  const doc = { name: 'Bandit Captain', type: 'npc', items: [
    item('Scimitar', 'weapon', { properties: ['fin'], damage: { base: { number: 1, denomination: 6, types: ['slashing'] } },
      activities: act('attack', { attack: { ability: '', bonus: '', type: { value: 'melee', classification: 'weapon' } }, damage: { includeBase: true, parts: [] } }) }),
    item('Poison Spray', 'spell', { level: 0, activities: act('save', { save: { ability: ['con'], dc: { calculation: 'spellcasting' } }, damage: { parts: [{ number: 1, denomination: 12, types: ['poison'] }] } }) }),
    item('Fire Bolt', 'spell', { level: 0, activities: act('attack', { attack: { type: { value: 'ranged', classification: 'spell' } }, damage: { parts: [{ number: 1, denomination: 10, types: ['fire'] }] } }) }),
    item('Mage Armor', 'spell', { level: 1, activities: act('utility') }),
    item('Legacy Bow', 'weapon', { actionType: 'rwak', attackBonus: '1', activation: { type: 'action' }, damage: { parts: [['1d8 + @mod', 'piercing']] } }),
    // A 2024 stat block in text only.
    item('Spores', 'feat', { activation: { type: 'action' }, description: { value: '<p><em>Constitution Saving Throw:</em> DC 12, each creature in a 10-foot Emanation. <em>Failure:</em> 9 (2d8) Poison damage.</p>' } }),
    item('Venom Bite', 'feat', { activation: { type: 'bonus' }, description: { value: '<p><em>Melee Attack Roll:</em> +5. <em>Hit:</em> 7 (1d8 + 3) Piercing damage plus 7 (2d6) Poison damage.</p>' } }),
  ], system: { abilities: abil({ str: 15, dex: 16, con: 14, int: 14, wis: 11, cha: 14 }), details: { cr: 2 }, attributes: { hp: { max: 52 }, spellcasting: 'int' } } };
  const v = ruleSet.importDoc('foundry', 'Actor', doc, { markdown: htmlToMarkdown }).value;
  assert.deepEqual(v.actions.map((a) => a.name), ['Scimitar', 'Poison Spray', 'Fire Bolt', 'Legacy Bow', 'Spores'], 'spells that roll nothing stay out');
  const strip = (l) => l.map(({ conditions, effect, ...x }) => x);
  const { attacks: allAttacks, saveEffects: allSaves } = ruleSet.derive('monster', v).values;
  const attacks = strip(allAttacks), saveEffects = strip(allSaves);
  assert.deepEqual(attacks, [
    { name: 'Scimitar', toHit: 5, damage: '1d6 + 3', damageType: 'slashing', extra: [] },
    { name: 'Fire Bolt', toHit: 4, damage: '1d10', damageType: 'fire', extra: [] },
    { name: 'Legacy Bow', toHit: 6, damage: '1d8 + 3', damageType: 'piercing', extra: [] },
    { name: 'Venom Bite', toHit: 5, damage: '1d8 + 3', damageType: 'piercing', extra: [{ dice: '2d6', type: 'poison' }] },
  ]);
  assert.deepEqual(v.bonusActions.map((a) => [a.toHit, a.damage, a.damageType, a.extraDamage]), [[5, '1d8 + 3', 'piercing', [{ dice: '2d6', type: 'poison' }]]]);
  assert.deepEqual(saveEffects, [
    { name: 'Poison Spray', dc: 12, ability: 'con', damage: '1d12', damageType: 'poison', extra: [] },
    { name: 'Spores', dc: 12, ability: 'con', damage: '2d8', damageType: 'poison', extra: [] },
  ]);
});

test('a Rule Set\'s import rules are checked when it loads', () => {
  const json = JSON.parse(readFileSync(new URL(`../rulesets/${RS}/ruleset.json`, import.meta.url), 'utf8'));
  json.imports.foundry.documents.push({ from: 'Actor', kind: 'monster', fields: { nam: 'doc.name', hp: 'sytem.hp' } });
  assert.throws(() => loadRuleSet(json), (e) => e.problems.some((p) => /no field "nam"/.test(p)) && e.problems.some((p) => /unknown name "sytem"/.test(p)));
});

test('imports a module ZIP over HTTP: maps, story, Data Set entries and images', async () => {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const raw = body instanceof Uint8Array;
    const res = await fetch(base + path, { method, headers: { Origin: base, Cookie: cookie, ...(body && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? (raw ? body : JSON.stringify(body)) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  await call('POST', '/api/register', { username: 'Gemma', password: 'password1' });
  assert.equal((await call('POST', `/api/import/foundry?ruleSet=${RS}`, readFileSync(zipPath), { 'Content-Type': 'application/zip' })).status, 403, 'not a GM yet');
  await call('POST', '/api/games', { room: 'Hollow', password: 'xxxx', ruleSetId: RS });

  assert.equal((await call('POST', `/api/import/foundry?ruleSet=${RS}`, new Uint8Array(Buffer.from('not a zip')), { 'Content-Type': 'application/zip' })).status, 400);

  const r = await call('POST', `/api/import/foundry?ruleSet=${RS}`, new Uint8Array(readFileSync(zipPath)), { 'Content-Type': 'application/zip' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.counts, { maps: 1, story: 2, tables: 0, playlists: 0, entries: 5, assets: 2, skipped: 0 });
  const mod = (await call('GET', `/api/modules/${r.body.module.id}`)).body;
  assert.equal(mod.name, 'Goblin Hollow');
  assert.equal(mod.data.manifest.author, 'Test Author');
  const map = mod.data.maps[0];
  assert.deepEqual(map.grid, { size: 50, offsetX: 0, offsetY: 0, feet: 5 });
  assert.ok(map.player);
  assert.deepEqual(map.tokens.map((t) => [t.name, t.x, t.y, t.hidden, t.entry?.kind]), [['Goblin Boss', 3, 2, true, 'monster']]);
  assert.deepEqual(map.hotspots.map((h) => [h.x, h.y, h.title, h.story]), [[5, 1, 'The Hollow', 'jrn0000000000001']]);
  const page = mod.data.story.find((p) => p.id === 'jrn0000000000001');
  assert.ok(page.text.startsWith('## Arrival\n\nThe **goblins** wait. See Goblin Boss & friends.'), page.text);
  assert.match(page.text, /## Treasure\n\nA chest with 50 gp\./);
  assert.ok(page.text.indexOf('Arrival') < page.text.indexOf('Treasure'), 'pages in their sort order');

  const boss = (await call('GET', `/api/datasets/${RS}/entry/${map.tokens[0].entry.id}`)).body;
  assert.equal(boss.title, 'Goblin Boss');
  assert.ok(boss.data.portrait, 'the portrait image was stored and linked');
  const tree = (await call('GET', '/api/library/tree')).body;
  assert.ok(tree.folders.some((f) => f.name === 'Foundry: Goblin Hollow'));
  const counts = (await call('GET', `/api/datasets/${RS}`)).body;
  assert.equal(counts.counts?.monster ?? counts.monster, 3);
});

test('Foundry roll tables and playlists become module tables and playlists', () => {
  const warnings = [];
  const tables = [
    // Foundry 12: text on each result; a linked document's result holds its name.
    { _id: 'tbl0000000000001', name: 'Swamp Encounters', formula: '1d8', results: [
      { range: [3, 8], text: 'Nothing but <b>mosquitoes</b>.' },
      { range: [1, 2], text: 'Goblin Boss', type: 'document' },
    ] },
    // Foundry 13: name and description; no formula, so it rolls the highest range.
    { _id: 'tbl0000000000002', name: 'Loot', results: [{ range: [1, 1], name: 'Gold', description: '<p>2d6 gold pieces</p>' }, { range: [2, 4], name: 'Rope' }] },
  ];
  const playlists = [{ _id: 'pls0000000000001', name: 'Cave', sounds: [
    { _id: 'snd0000000000001', name: 'Drips', path: 'modules/x/drips.ogg', volume: 0.3, repeat: true },
    { _id: 'snd0000000000002', name: 'Missing', path: 'modules/x/gone.ogg' },
  ] }];
  const sound = (p) => (p.endsWith('drips.ogg') ? { id: 42 } : null);
  const doc = buildModule({ manifest: { name: 'x' }, ruleSet: { id: 'r', version: '1' }, scenes: [], journals: [], tables, playlists, image: () => null, sound, entryOf: () => null }, (w) => warnings.push(w));
  const m = cleanModule(doc);
  assert.deepEqual(m.tables[0], { id: 'tbl0000000000001', name: 'Swamp Encounters', formula: '1d8', results: [{ lo: 1, hi: 2, text: 'Goblin Boss' }, { lo: 3, hi: 8, text: 'Nothing but **mosquitoes**.' }] });
  assert.equal(m.tables[1].formula, '1d4');
  assert.deepEqual(m.tables[1].results[0], { lo: 1, hi: 1, text: 'Gold: 2d6 gold pieces' });
  assert.deepEqual(m.playlists, [{ id: 'pls0000000000001', name: 'Cave', sounds: [{ id: 'snd0000000000001', name: 'Drips', asset: 42, volume: 0.3, repeat: true }] }]);
  assert.match(warnings.join(' '), /Missing/);
});
