// Species, backgrounds and feats on character sheets: what the SRD 5.2 catalog's entries give a character, and how
// picking them fills in the sheet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadRuleSet } from '../rules/ruleset.js';

const RULESETS = new URL('../rulesets/', import.meta.url);
const rs = loadRuleSet(JSON.parse(readFileSync(new URL('dnd5e-srd-5.2/ruleset.json', RULESETS), 'utf8')));
const catalog = JSON.parse(readFileSync(new URL('dnd5e-srd-5.2/catalogs/srd-origins.json', RULESETS), 'utf8'));
const classes = JSON.parse(readFileSync(new URL('dnd5e-srd-5.2/catalogs/srd-classes.json', RULESETS), 'utf8'));
// Catalog refs name entries by title, so titles serve as ids here.
const byTitle = Object.fromEntries([...catalog.entries, ...classes.entries].map((e) => [e.data.name, { id: e.data.name, kind: e.kind, title: e.data.name, data: e.data }]));
const lookup = (kind, id) => byTitle[id] ?? null;
const sheet = (extra = {}) => ({ ...rs.defaults('character'), name: 'Hero',
  classes: [{ class: 'Fighter', name: 'Fighter', subclass: '', level: 5, hitDie: 'd10', progression: 'none' }], ...extra });
const derive = (v) => rs.derive('character', rs.withRefs('character', v, lookup));

test('every entry of the origins catalog is valid', () => {
  for (const e of catalog.entries) {
    const v = rs.validate(e.kind, e.data);
    assert.deepEqual(v.errors, [], `${e.kind} ${e.data.name}`);
  }
  assert.equal(catalog.entries.filter((e) => e.kind === 'species').length, 9);
  assert.equal(catalog.entries.filter((e) => e.kind === 'background').length, 4);
});

test('a species gives darkvision, speed, resistances, hit points and its option', () => {
  const dwarf = derive(sheet({ speciesEntry: 'Dwarf', abilities: { str: 15, dex: 10, con: 14, int: 8, wis: 12, cha: 8 } }));
  assert.deepEqual(dwarf.errors, {});
  assert.equal(dwarf.values.darkvisionFt, 120);
  assert.deepEqual(dwarf.values.resistances, ['poison']);
  assert.equal(dwarf.values.maxHpByClass, 10 + 2 + 4 * (6 + 2) + 5);
  assert.match(dwarf.values.traitNames, /Stonecunning/);
  assert.ok(dwarf.values.featureActions.some((f) => f.name === 'Stonecunning' && f.use === 'selfEffect'));

  const drow = derive(sheet({ speciesEntry: 'Elf', speciesOption: 'Drow' })).values;
  assert.equal(drow.darkvisionFt, 120);
  const wood = derive(sheet({ speciesEntry: 'Elf', speciesOption: 'Wood Elf' })).values;
  assert.equal(wood.speedNow, 35);
  const red = derive(sheet({ speciesEntry: 'Dragonborn', speciesOption: 'Red Dragon (Fire)' })).values;
  assert.deepEqual(red.resistances, ['fire']);
  assert.ok(red.featureActions.some((f) => f.name === 'Draconic Flight'), 'level 5 reaches Draconic Flight');
  assert.deepEqual(rs.fieldOptions('character', 'speciesOption', rs.withRefs('character', sheet({ speciesEntry: 'Tiefling' }), lookup)), ['Abyssal', 'Chthonic', 'Infernal']);
});

test('a Gnome starts at the table with Gnomish Cunning on', () => {
  const v = rs.withRefs('character', sheet({ speciesEntry: 'Gnome' }), lookup);
  const { state } = rs.initialState('character', v);
  assert.equal(state.effects.length, 1);
  assert.equal(state.effects[0].name, 'Gnomish Cunning');
  assert.deepEqual(state.effects[0].mods[0].abilities, ['int', 'wis', 'cha']);
});

test('a background gives ability increases, skills and its feat (Alert adds the Proficiency Bonus to Initiative)', () => {
  const before = sheet({ abilities: { str: 8, dex: 15, con: 14, int: 13, wis: 12, cha: 10 } });
  const after = { ...before, backgroundEntry: 'Criminal' };
  const picks = rs.picksBetween('character', before, after);
  assert.equal(picks.length, 1);
  const v = rs.applyPick('character', after, picks[0], { ...byTitle.Criminal.data, id: 'Criminal', title: 'Criminal' }, lookup);
  assert.equal(v.background, 'Criminal');
  assert.deepEqual(v.abilityBoosts, { str: 0, dex: 1, con: 1, int: 1, wis: 0, cha: 0 });
  assert.equal(v.skills.stealth, 'proficient');
  assert.equal(v.skills.sleightOfHand, 'proficient');
  const d = derive(v).values;
  assert.equal(d.scores.dex, 16);
  assert.equal(d.mods.dex, 3);
  assert.equal(d.initiative, 3 + 3, 'Dex +3 and Alert adds the Proficiency Bonus');
  assert.match(d.traitNames, /Alert/);
  assert.deepEqual(rs.validate('character', { ...v, abilityBoosts: { ...v.abilityBoosts, str: 2 } }).errors.map((e) => e.path), ['abilityBoosts']);
});

test('picking a species sets its name, size and speed, and keeps a valid option', () => {
  const before = sheet();
  const after = { ...before, speciesEntry: 'Goliath' };
  const [pick] = rs.picksBetween('character', before, after);
  const v = rs.applyPick('character', after, pick, { ...byTitle.Goliath.data, id: 'Goliath', title: 'Goliath' }, lookup);
  assert.equal(v.species, 'Goliath');
  assert.equal(v.speed, 35);
  assert.equal(v.size, 'medium');
  const g = rs.applyPick('character', { ...after, speciesEntry: 'Gnome' }, pick, { ...byTitle.Gnome.data, id: 'Gnome', title: 'Gnome' }, lookup);
  assert.equal(g.size, 'small');
});

test('Max HP follows the class levels and Constitution until it is typed in', () => {
  const a = { ...sheet(), hp: { max: 0, current: 0, temp: 0 } };
  const start = { ...a, hp: { max: derive(a).values.maxHpByClass, current: derive(a).values.maxHpByClass, temp: 0 } };
  const tougher = { ...start, abilities: { ...start.abilities, con: 14 } };
  const v = rs.followChanges('character', start, tougher, lookup);
  assert.equal(v.hp.max, derive(tougher).values.maxHpByClass);
  assert.equal(v.hp.current, v.hp.max, 'current HP keeps up while it is full');
  const typed = { ...start, hp: { ...start.hp, max: 50 } };
  const after = { ...typed, abilities: { ...typed.abilities, con: 14 } };
  assert.equal(rs.followChanges('character', typed, after, lookup).hp.max, 50, 'a typed-in Max HP stays');
});
