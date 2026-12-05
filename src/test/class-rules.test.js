// Class rules on character sheets: a character's class rows link to Class entries, and the Rule Set works out
// saves, hit dice, spellcasting, the class table and features from them; Rage, Sneak Attack and Second Wind work at the table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadRuleSet } from '../rules/ruleset.js';

const RULESETS = new URL('../rulesets/', import.meta.url);
const rs = loadRuleSet(JSON.parse(readFileSync(new URL('dnd5e-srd-5.2/ruleset.json', RULESETS), 'utf8')));
const catalog = JSON.parse(readFileSync(new URL('dnd5e-srd-5.2/catalogs/srd-classes.json', RULESETS), 'utf8'));
// Catalog refs name entries by title, so titles serve as ids here.
const byTitle = Object.fromEntries(catalog.entries.map((e) => [e.data.name, { id: e.data.name, kind: e.kind, title: e.data.name, data: e.data }]));
const lookup = (kind, id) => byTitle[id] ?? null;
const character = (classes, extra = {}) => rs.withRefs('character', { ...rs.defaults('character'), name: 'Hero', classes,
  abilities: { str: 16, dex: 14, con: 14, int: 12, wis: 10, cha: 8 }, ...extra }, lookup);
const row = (name, level, subclass = '') => ({ class: name, name: '', subclass, level, hitDie: 'd8', progression: 'none' });
const record = (v, state = {}) => rs.actorRecord('character', v, { name: 'Hero', state: { hp: 20, tempHp: 0, effects: [], conditions: [], slotsUsed: {}, ...state }, max: { hp: 60 } });

test('a class entry gives the sheet its saves, hit dice, table, features and Extra Attack', () => {
  const d = rs.derive('character', character([row('Barbarian', 5, 'Path of the Berserker')])).values;
  assert.equal(d.hitDice, '5d12');
  assert.equal(d.saves.str, 3 + 3);
  assert.equal(d.saves.con, 2 + 3);
  assert.equal(d.saves.dex, 2);
  assert.equal(d.classTable, 'Rages 3, Rage Damage +2, Weapon Mastery 3');
  assert.equal(d.attacksPerAction, 2);
  assert.match(d.featureNames, /^Rage, Unarmored Defense, Weapon Mastery, .*Extra Attack.*Frenzy/);
  assert.equal(d.maxHpByClass, 12 + 2 + 4 * (7 + 2));
  assert.match(d.proficiencies, /Martial weapons/);
});

test('multiclassing: saves from the first class, spellcasting from the casting class', () => {
  const d = rs.derive('character', character([row('Fighter', 1), row('Wizard', 2, 'Evoker')])).values;
  assert.equal(d.hitDice, '1d10 + 2d6');
  assert.equal(d.saves.int, 1, 'Wizard saves do not come with a multiclass');
  assert.equal(d.saves.str, 3 + 2);
  assert.equal(d.castingAbility, 'int');
  assert.equal(d.spellSaveDc, 8 + 2 + 1);
  assert.deepEqual(d.spellSlots.slice(0, 2), [3, 0]);
  assert.match(d.proficiencies, /Wizard \(multiclass\)/);
});

test('Rage: resistance and the Rage Damage bonus; Sneak Attack dice; Second Wind heals', () => {
  const barb = record(character([row('Barbarian', 5)], { weapons: [{ weapon: null, proficient: true }] }));
  let r = rs.runAction('useFeature', barb, null, { feature: 'Rage' });
  const rage = r.changes[0].set.effects[0];
  assert.deepEqual([rage.name, rage.resistances, rage.mods.at(-1)], ['Rage', ['bludgeoning', 'piercing', 'slashing'], { on: 'damage', mode: 'none', bonus: '2', abilities: ['str'] }]);
  // Raging, it takes half Slashing damage.
  const raging = { ...barb, state: { ...barb.state, effects: [rage] } };
  r = rs.runAction('takeDamage', raging, null, { amount: 10, damageType: 'slashing' });
  assert.deepEqual(r.changes[0].set, { tempHp: 0, hp: 15 });
  // A Strength attack adds the Rage Damage; a Dex one does not.
  const axe = { name: 'Greataxe', toHit: 20, damage: '1d12 + 3', damageType: 'slashing', ability: 'str' };
  const target = rs.actorRecord('monster', { ...rs.defaults('monster'), name: 'Ogre', hp: 59 }, { name: 'Ogre', state: { hp: 59, tempHp: 0, effects: [] }, max: { hp: 59 } });
  r = rs.runAction('attack', { ...raging, attacks: [axe] }, target, { attack: 'Greataxe', mode: 'normal', rider: 'None' }, { rng: () => 0.5 });
  assert.match(r.text, /a hit, 12 Slashing damage/, r.text);
  // Sneak Attack at Rogue 5 adds 3d6 (dice doubled on a critical hit).
  const rogue = record(character([row('Rogue', 5)]));
  assert.deepEqual(rogue.attackRiders, [{ name: 'Sneak Attack (3d6)', dice: '3d6' }]);
  const dagger = { name: 'Dagger', toHit: 20, damage: '1d4 + 3', damageType: 'piercing', ability: 'dex' };
  r = rs.runAction('attack', { ...rogue, attacks: [dagger] }, target, { attack: 'Dagger', mode: 'normal', rider: 'Sneak Attack (3d6)' }, { rng: () => 0.5 });
  assert.equal(r.rolls[1].dice, '1d4 + 3d6 + 3');
  // Second Wind: 1d10 + Fighter level.
  const fighter = record(character([row('Fighter', 3)]));
  r = rs.runAction('useFeature', fighter, null, { feature: 'Second Wind' }, { rng: () => 0.5 });
  assert.deepEqual([r.rolls[0].dice, r.changes[0].set.hp], ['1d10 + 3', 20 + 6 + 3]);
});

test('picking a class on a class row fills in the sheet: name, hit die, spellcasting, saves and hit points', () => {
  const before = { ...rs.defaults('character'), name: 'Hero', abilities: { str: 10, dex: 10, con: 14, int: 10, wis: 10, cha: 10 },
    classes: [{ class: null, name: '', subclass: '', level: 3, hitDie: 'd8', progression: 'none' }] };
  const after = { ...before, classes: [{ ...before.classes[0], class: 'Wizard' }] };
  const picks = rs.picksBetween('character', before, after);
  assert.deepEqual(picks, [{ rule: 2, at: ['classes', 0, 'class'], id: 'Wizard' }]);
  const v = rs.applyPick('character', after, picks[0], { ...byTitle.Wizard.data, id: 'Wizard', title: 'Wizard' }, lookup);
  assert.deepEqual(v.classes[0], { class: 'Wizard', name: 'Wizard', subclass: '', level: 3, hitDie: 'd6', progression: 'full' });
  assert.equal(v.saveProficiencies.int, true);
  assert.equal(v.saveProficiencies.wis, true);
  assert.equal(v.saveProficiencies.str, false);
  assert.deepEqual(v.hp, { max: 6 + 2 + 2 * (4 + 2), current: 6 + 2 + 2 * (4 + 2), temp: 0 });
  // A second class row leaves the saves alone.
  const two = { ...v, classes: [...v.classes, { class: 'Fighter', name: '', subclass: '', level: 1, hitDie: 'd8', progression: 'none' }] };
  const p2 = rs.picksBetween('character', v, two);
  assert.equal(p2.length, 1);
  const v2 = rs.applyPick('character', two, p2[0], { ...byTitle.Fighter.data, id: 'Fighter', title: 'Fighter' }, lookup);
  assert.equal(v2.saveProficiencies.str, false);
  assert.equal(v2.classes[1].hitDie, 'd10');
});

test('a class row that names a class without linking it is found by name', () => {
  const v = rs.defaults('character');
  assert.deepEqual(rs.unlinkedByName('character', v), [{ rule: 2, at: ['classes', 0, 'class'], kind: 'class', name: 'Fighter' }]);
  assert.deepEqual(rs.unlinkedByName('character', { ...v, classes: [{ ...v.classes[0], class: 'x' }] }), []);
});
