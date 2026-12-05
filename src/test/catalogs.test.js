// Catalogs bundled with a Rule Set (the SRD spells), spells that deal more than one damage type, and penalty dice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRuleSet } from '../rules/ruleset.js';
import { parseDice } from '../rules/script.js';
import { openDb } from '../server/db.js';
import { bundledRuleSets, bundledCatalogs, createRuleSets, createDataSets } from '../server/data.js';

const RULESETS = new URL('../rulesets/', import.meta.url);
const rs = loadRuleSet(JSON.parse(readFileSync(new URL('dnd5e-srd-5.2/ruleset.json', RULESETS), 'utf8')));
const catalog = JSON.parse(readFileSync(new URL('dnd5e-srd-5.2/catalogs/srd-spells.json', RULESETS), 'utf8'));
const spell = (name) => catalog.entries.find((e) => e.kind === 'spell' && e.data.name === name).data;

test('every SRD spell and effect in the catalog passes the Rule Set', () => {
  const spells = catalog.entries.filter((e) => e.kind === 'spell');
  assert.equal(spells.length, 339);
  const effects = new Set(catalog.entries.filter((e) => e.kind === 'effect').map((e) => e.data.name));
  for (const e of catalog.entries) {
    const data = e.kind === 'spell' && e.data.effect ? { ...e.data, effect: 'some-id' } : e.data;
    const v = rs.validate(e.kind, data);
    assert.ok(v.ok, `${e.data.name}: ${v.errors.map((x) => x.message).join('; ')}`);
    if (e.kind === 'spell' && e.data.effect) assert.ok(effects.has(e.data.effect), `${e.data.name}: no effect named ${e.data.effect}`);
  }
  assert.deepEqual(spell('Flame Strike').damage, [{ dice: '5d6', type: 'fire' }, { dice: '5d6', type: 'radiant' }]);
  assert.equal(spell('Fireball').areaShape, 'circle');
  assert.equal(spell('Fireball').areaSize, 20);
  assert.equal(spell('Lightning Bolt').areaShape, 'line');
  assert.equal(spell('Magic Missile').damage[0].dice, '3d4+3');
});

test('a GM adds a catalog once; refs by title become entry ids; entries already there are kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vtt-cat-'));
  const db = openDb(join(dir, 'vtt.db'));
  try {
    const ruleSets = createRuleSets({ db, bundled: bundledRuleSets(fileURLToPath(RULESETS)) });
    const dataSets = createDataSets({ db, ruleSets, catalogs: bundledCatalogs(fileURLToPath(RULESETS)) });
    db.q('INSERT INTO accounts (id, username, password_hash, created_at) VALUES (1, ?, ?, ?)').run('gm', 'x', Date.now());
    const gm = { id: 1, gm: true }, player = { id: 2, gm: false };
    const id = 'dnd5e-srd-5.2';
    assert.deepEqual(dataSets.catalogs(player, id), []);
    assert.throws(() => dataSets.loadCatalog(player, id, 'srd-spells'), /Only a GM/);
    // A spell the GM already made is kept as it is.
    dataSets.create(gm, id, 'spell', { name: 'fireball', level: 3, school: 'evocation' });
    const c = dataSets.catalogs(gm, id).find((x) => x.id === 'srd-spells');
    assert.equal(c.counts.spell, 339);
    assert.equal(c.present.spell, 1);
    const r = dataSets.loadCatalog(gm, id, 'srd-spells');
    assert.equal(r.added.spell, 338);
    assert.equal(r.kept.spell, 1);
    assert.equal(r.unlinked, 0);
    assert.equal(dataSets.counts(gm, id).spell, 339);
    // Hold Person points at its own effect entry.
    const hold = dataSets.list(gm, id, 'spell').find((e) => e.title === 'Hold Person');
    const full = dataSets.readWithRefs(gm, id, hold.id);
    assert.match(full.refs[full.data.effect].title, /Hold Person \(Paralyzed\)/);
    // Adding it again adds nothing.
    const again = dataSets.loadCatalog(gm, id, 'srd-spells');
    assert.deepEqual(again.added, {});
    assert.equal(dataSets.catalogs(gm, id).find((x) => x.id === 'srd-spells').present.spell, 339);
    // The weapons and armor catalog is there too.
    const gear = dataSets.loadCatalog(gm, id, 'srd-gear');
    assert.deepEqual(gear.added, { weapon: 38, armor: 13 });
    // A reimport puts the catalog's version back over a changed entry, keeping its id.
    const club = dataSets.list(gm, id, 'weapon').find((e) => e.title === 'Club');
    const changed = dataSets.read(gm, id, club.id);
    dataSets.update(gm, id, club.id, { ...changed.data, damage: '1d12' }, changed.version);
    assert.deepEqual(dataSets.loadCatalog(gm, id, 'srd-gear').kept, { weapon: 38, armor: 13 });
    assert.equal(dataSets.read(gm, id, club.id).data.damage, '1d12');
    const re = dataSets.loadCatalog(gm, id, 'srd-gear', { replace: true });
    assert.deepEqual([re.added, re.replaced], [{}, { weapon: 38, armor: 13 }]);
    assert.equal(dataSets.read(gm, id, club.id).data.damage, '1d4');
    // Monsters list with the fields their list sorts and filters by.
    dataSets.loadCatalog(gm, id, 'srd-monsters');
    const red = dataSets.list(gm, id, 'monster').find((e) => e.title === 'Adult Red Dragon');
    assert.deepEqual(red.fields, { cr: '17', creatureType: 'dragon' });
    assert.equal(dataSets.list(gm, id, 'weapon')[0].fields, undefined);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a spell with two damage types deals each through the target\'s resistances', () => {
  const caster = { ...rs.defaults('character'), name: 'Mira', classes: [{ name: 'Cleric', level: 9, hitDie: 'd8', progression: 'full' }], spellcastingAbility: 'wis', abilities: { str: 10, dex: 10, con: 10, int: 10, wis: 16, cha: 10 } };
  const strike = { ...spell('Flame Strike'), effect: null };
  caster.spells = [{ spell: strike, prepared: true }];
  const a = rs.actorRecord('character', caster, { name: 'Mira', state: { slotsUsed: {}, effects: [] } });
  const ogre = { ...rs.defaults('monster'), name: 'Ogre', hp: 59, hitDice: '7d10+21', resistances: ['fire'] };
  const t = rs.actorRecord('monster', ogre, { name: 'Ogre', state: { hp: 59, tempHp: 0, effects: [] }, max: { hp: 59 } });
  // Every die rolls its highest face except the save, which rolls a 1: 30 fire (halved to 15) and 30 radiant.
  let n = 0;
  const rng = () => (n++ === 0 ? 0 : 0.999);
  const r = rs.runAction('cast', a, t, { spell: 'Flame Strike', level: 5 }, { rng });
  assert.match(r.text, /15 Fire and 30 Radiant damage/, r.text);
  assert.deepEqual(r.rolls.map((x) => x.label).slice(1), ['Fire damage', 'Radiant damage']);
  assert.deepEqual(r.changes.find((c) => c.to === 'target').set, { tempHp: 0, hp: 14 });
});

test('dice can carry a penalty die', () => {
  const d = parseDice('1d20 - 1d4 + 2');
  assert.equal(String(d), '1d20 - 1d4 + 2');
  assert.deepEqual(d.stats(), { min: -1, max: 21, avg: 10 });
  assert.equal(parseDice('-1d4').roll(() => 0.999).total, -4);
  assert.ok(rs.validate('effect', { name: 'Baned', mods: [{ on: 'attack', bonus: '-1d4' }] }).ok);
});

test('a monster attack or effect with extra damage of another type deals both', () => {
  const ghoul = { ...rs.defaults('monster'), name: 'Wyrmling', hp: 30, hitDice: '4d8+12',
    actions: [
      { name: 'Bite', text: '', toHit: 20, damage: '1d10 + 2', damageType: 'piercing', extraDamage: [{ dice: '1d6', type: 'poison' }] },
      { name: 'Breath', text: '', saveDc: 30, saveAbility: 'con', damage: '2d6', damageType: 'poison', extraDamage: [{ dice: '2d6', type: 'cold' }] },
    ] };
  const a = rs.actorRecord('monster', ghoul, { name: 'Wyrmling', state: { hp: 30, tempHp: 0, effects: [] }, max: { hp: 30 } });
  const hero = { ...rs.defaults('character'), name: 'Ada', classes: [{ name: 'Fighter', level: 1, hitDie: 'd10', progression: 'none' }] };
  const t = rs.actorRecord('character', { ...hero, speciesEntry: { name: 'Poison-proof', resistances: ['poison'] } }, { name: 'Ada', state: { hp: 40, tempHp: 0, effects: [], conditions: [] }, max: { hp: 40 } });
  // Every die rolls low (a natural 2 still hits at +20); Ada resists poison, so it is halved, rounded down.
  const rng = () => 0.05;
  let r = rs.runAction('attack', a, t, { attack: 'Bite', mode: 'normal' }, { rng });
  assert.deepEqual(r.rolls.map((x) => x.label).slice(1), ['Piercing damage', 'Poison damage']);
  assert.match(r.text, /3 Piercing and 0 Poison damage/, r.text);
  r = rs.runAction('forceSave', a, t, { effect: 'Breath', half: true }, { rng });
  assert.match(r.text, /1 Poison and 2 Cold damage/, r.text);
});

test('the SRD monsters catalog: every stat block passes, and attacks and breath weapons roll', () => {
  const monsters = JSON.parse(readFileSync(new URL('dnd5e-srd-5.2/catalogs/srd-monsters.json', RULESETS), 'utf8'));
  assert.equal(monsters.entries.length, 329);
  for (const e of monsters.entries) {
    const v = rs.validate('monster', e.data);
    assert.ok(v.ok, `${e.data.name}: ${v.errors.map((x) => x.message).join('; ')}`);
  }
  const red = monsters.entries.find((e) => e.data.name === 'Adult Red Dragon').data;
  const rend = red.actions.find((a) => a.name === 'Rend');
  assert.deepEqual([rend.toHit, rend.damage, rend.damageType, rend.extraDamage], [14, '1d10 + 8', 'slashing', [{ dice: '2d4', type: 'fire' }]]);
  const a = rs.actorRecord('monster', red, { name: 'Red', state: { hp: red.hp, tempHp: 0, effects: [] }, max: { hp: red.hp } });
  const hero = { ...rs.defaults('character'), name: 'Ada', classes: [{ name: 'Fighter', level: 1, hitDie: 'd10', progression: 'none' }] };
  const t = rs.actorRecord('character', hero, { name: 'Ada', state: { hp: 300, tempHp: 0, effects: [], conditions: [] }, max: { hp: 300 } });
  const rng = () => 0.999;
  let r = rs.runAction('attack', a, t, { attack: 'Rend', mode: 'normal' }, { rng });
  assert.match(r.text, /a critical hit, 28 Slashing and 16 Fire damage/, r.text);
  r = rs.runAction('forceSave', a, t, { effect: 'Fire Breath (Recharge 5–6)', half: true }, { rng: () => 0 });
  assert.match(r.text, /17 Fire damage/, r.text);
});

test('monster features give conditions and effects; a charge is its own attack', () => {
  const monsters = JSON.parse(readFileSync(new URL('dnd5e-srd-5.2/catalogs/srd-monsters.json', RULESETS), 'utf8'));
  const boar = monsters.entries.find((e) => e.data.name === 'Boar').data;
  assert.deepEqual(boar.actions.map((a) => [a.name, a.damage, a.conditions ?? []]), [['Gore', '1d6 + 1', []], ['Gore (after moving 20+ ft)', '1d6 + 1 + 1d6', ['prone']]]);
  const a = rs.actorRecord('monster', boar, { name: 'Boar', state: { hp: 13, tempHp: 0, effects: [] }, max: { hp: 13 } });
  const hero = { ...rs.defaults('character'), name: 'Ada', classes: [{ name: 'Fighter', level: 1, hitDie: 'd10', progression: 'none' }] };
  const ada = (conditions = []) => rs.actorRecord('character', hero, { name: 'Ada', state: { hp: 40, tempHp: 0, effects: [], conditions }, max: { hp: 40 } });
  let r = rs.runAction('attack', a, ada(), { attack: 'Gore (after moving 20+ ft)', mode: 'normal', apply: true }, { rng: () => 0.6 });
  assert.match(r.text, /Ada has the Prone condition/, r.text);
  assert.deepEqual(r.changes.find((c) => c.set.conditions).set.conditions, ['prone']);
  // Unticked, or already Prone: no condition is given.
  r = rs.runAction('attack', a, ada(), { attack: 'Gore (after moving 20+ ft)', mode: 'normal', apply: false }, { rng: () => 0.6 });
  assert.ok(!r.changes.some((c) => c.set.conditions), r.text);
  r = rs.runAction('attack', a, ada(['prone']), { attack: 'Gore (after moving 20+ ft)', mode: 'normal', apply: true }, { rng: () => 0.6 });
  assert.ok(!r.changes.some((c) => c.set.conditions), r.text);
  // A save that gives a condition, and an effect entry on a feature (a ref, as the table resolves it).
  const crit = monsters.entries.find((e) => e.data.name === 'Cockatrice').data;
  const bite = crit.actions.find((x) => x.name === 'Petrifying Bite: Constitution save');
  assert.deepEqual([bite.saveDc, bite.saveAbility, bite.conditions], [11, 'con', ['restrained']]);
  const slowed = { name: 'Slowed', rounds: 2, mods: [] };
  const withFx = rs.withRefs('monster', { ...crit, actions: crit.actions.map((x) => (x === bite ? { ...x, effect: 'fx1' } : x)) }, (kind, id) => (kind === 'effect' && id === 'fx1' ? { id, kind, data: slowed } : null));
  const c = rs.actorRecord('monster', withFx, { name: 'Cockatrice', state: { hp: 22, tempHp: 0, effects: [] }, max: { hp: 22 } });
  r = rs.runAction('forceSave', c, ada(), { effect: bite.name, half: true, apply: true }, { rng: () => 0 });
  assert.match(r.text, /failure\. Ada has the Restrained condition, Ada is under Slowed/, r.text);
  assert.equal(r.changes.find((x) => x.set.effects).set.effects[0].name, 'Slowed');
});

test('the SRD classes catalog: every class passes, with its table, features and subclass', () => {
  const classes = JSON.parse(readFileSync(new URL('dnd5e-srd-5.2/catalogs/srd-classes.json', RULESETS), 'utf8'));
  assert.deepEqual(classes.entries.filter((e) => e.kind === 'class').map((e) => e.data.name), ['Barbarian', 'Bard', 'Cleric', 'Druid', 'Fighter', 'Monk', 'Paladin', 'Ranger', 'Rogue', 'Sorcerer', 'Warlock', 'Wizard']);
  for (const e of classes.entries.filter((x) => x.kind === 'class')) {
    const v = rs.validate('class', { ...e.data, features: e.data.features.map((f) => (f.effect ? { ...f, effect: 'some-id' } : f)) });
    assert.ok(v.ok, `${e.data.name}: ${v.errors.map((x) => x.message).join('; ')}`);
    assert.equal(e.data.subclasses.length, 1, e.data.name);
    for (const col of e.data.columns) assert.equal(col.byLevel.length, 20, `${e.data.name} ${col.label}`);
  }
  const barb = classes.entries.find((e) => e.data.name === 'Barbarian').data;
  assert.deepEqual([barb.hitDie, barb.saves, barb.subclasses[0].name, barb.columns[0].label, barb.columns[0].byLevel[0]], ['d12', ['str', 'con'], 'Path of the Berserker', 'Rages', '2']);
  assert.equal(classes.entries.find((e) => e.data.name === 'Warlock').data.progression, 'pact');
});
