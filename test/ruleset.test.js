import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadRuleSet, RuleSetError, FORMAT } from '../src/rules/ruleset.js';

const json = JSON.parse(readFileSync(new URL('../src/rulesets/dnd5e-srd-5.2/ruleset.json', import.meta.url), 'utf8'));
const rs = loadRuleSet(json);

const minimal = (over = {}) => ({
  format: FORMAT, id: 'tiny', name: 'Tiny', version: '1',
  enums: { stat: { values: [{ id: 'might' }, { id: 'wits' }] } },
  kinds: {
    hero: {
      title: 'name',
      fields: { name: { type: 'text', required: true }, stats: { type: 'record', keys: 'stat', of: { type: 'int', min: 0, max: 5, default: 1 } } },
      derived: { total: { formula: 'stats.might + stats.wits' } },
      checks: [{ require: 'total <= 8', message: 'Too strong ({total})' }],
    },
  },
  ...over,
});

test('a minimal, non-5e Rule Set loads and works', () => {
  const t = loadRuleSet(minimal());
  assert.deepEqual(t.defaults('hero'), { name: '', stats: { might: 1, wits: 1 } });
  assert.equal(t.derive('hero', { name: 'A', stats: { might: 3, wits: 4 } }).values.total, 7);
  assert.deepEqual(t.validate('hero', { name: 'A', stats: { might: 5, wits: 5 } }).errors, [{ path: null, message: 'Too strong (10)' }]);
});

test('load errors list every problem', () => {
  const bad = minimal();
  bad.kinds.hero.derived.total.formula = 'stats.might + nope';
  bad.kinds.hero.fields.x = { type: 'enum', enum: 'missing' };
  bad.functions = { floor: { params: [], body: '1' } };
  try {
    loadRuleSet(bad);
    assert.fail('should throw');
  } catch (e) {
    assert.ok(e instanceof RuleSetError);
    assert.ok(e.problems.some((m) => m.includes('unknown name "nope"')), e.message);
    assert.ok(e.problems.some((m) => m.includes('unknown enum "missing"')), e.message);
    assert.ok(e.problems.some((m) => m.includes('function "floor"')), e.message);
  }
});

test('a derived value that depends on itself is reported, not looped', () => {
  const t = minimal();
  t.kinds.hero.derived = { a: { formula: 'b + 1' }, b: { formula: 'a + 1' } };
  t.kinds.hero.checks = [];
  const r = loadRuleSet(t).derive('hero', { name: 'x', stats: {} });
  assert.match(r.errors.a, /depends on itself/);
});

test('clean coerces and reports field errors', () => {
  const { value, errors } = rs.clean('character', { name: 'Haku', abilities: { str: 31, dex: '14' }, extra: 1 });
  assert.equal(value.abilities.dex, 14);
  assert.equal(value.abilities.str, 10);
  assert.equal(value.extra, undefined);
  assert.deepEqual(errors, [{ path: 'abilities.str', message: 'Ability scores: Strength must be at most 30' }]);
});

// A level 5 fighter: Str 17, Dex 13, Con 15, chain mail and a shield.
const fighter = () => {
  const c = rs.defaults('character');
  c.name = 'Fighter';
  c.classes = [{ name: 'Fighter', subclass: 'Champion', level: 5, hitDie: 'd10', progression: 'none' }];
  Object.assign(c.abilities, { str: 17, dex: 13, con: 15, int: 8, wis: 12, cha: 10 });
  c.saveProficiencies.str = true;
  c.saveProficiencies.con = true;
  c.skills.athletics = 'proficient';
  c.skills.perception = 'expertise';
  c.armor = { worn: 'heavy', base: 16, shield: true, magicBonus: 0, unarmored: 'none' };
  c.hp = { max: 44, current: 44, temp: 0 };
  return c;
};

test('5e character derived values', () => {
  const { values, errors } = rs.derive('character', fighter());
  assert.deepEqual(errors, {});
  assert.equal(values.level, 5);
  assert.equal(values.pb, 3);
  assert.equal(values.mods.str, 3);
  assert.equal(values.saves.str, 6);
  assert.equal(values.saves.dex, 1);
  assert.equal(values.skillBonus.athletics, 6);
  assert.equal(values.skillBonus.perception, 7);
  assert.equal(values.passivePerception, 17);
  assert.equal(values.ac, 18);
  assert.equal(values.hitDice, '5d10');
  assert.deepEqual(values.spellSlots, [0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.ok(rs.validate('character', fighter()).ok);
});

test('5e armor class from armor and Unarmored Defense', () => {
  const c = fighter();
  const ac = (armor) => rs.derive('character', { ...c, armor: { ...c.armor, ...armor } }).values.ac;
  assert.equal(ac({ worn: 'medium', base: 14, shield: false }), 15); // Dex +1 under the cap
  c.abilities.dex = 18;
  assert.equal(ac({ worn: 'medium', base: 14, shield: false }), 16); // capped at +2
  assert.equal(ac({ worn: 'light', base: 12, shield: false }), 16);
  assert.equal(ac({ worn: 'none', base: 10, shield: false, unarmored: 'barbarian' }), 16); // 10 + 4 + 2
  assert.equal(ac({ worn: 'none', base: 10, shield: true, unarmored: 'monk' }), 16); // a Shield drops Monk's defense
});

test('5e multiclass spell slots and Pact Magic', () => {
  const c = rs.defaults('character');
  c.name = 'Mix';
  c.classes = [
    { name: 'Wizard', subclass: '', level: 3, hitDie: 'd6', progression: 'full' },
    { name: 'Paladin', subclass: '', level: 3, hitDie: 'd10', progression: 'half' },
    { name: 'Warlock', subclass: '', level: 2, hitDie: 'd8', progression: 'pact' },
  ];
  c.spellcastingAbility = 'int';
  c.abilities.int = 16;
  const { values } = rs.derive('character', c);
  assert.equal(values.casterLevel, 5);
  assert.deepEqual(values.spellSlots, [4, 3, 2, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(values.pactMagic, { slots: 2, level: 1 });
  assert.equal(values.hitDice, '3d10 + 2d8 + 3d6');
  assert.equal(values.spellSaveDc, 8 + 3 + 3);
  c.slotsUsed['1'] = 6; // 4 slots + 2 Pact slots of level 1
  assert.ok(rs.validate('character', c).ok);
  c.slotsUsed['1'] = 7;
  assert.match(rs.validate('character', c).errors[0].message, /More spell slots/);
});

test('5e checks give readable messages', () => {
  const c = fighter();
  c.hp.current = 50;
  assert.deepEqual(rs.validate('character', c).errors.map((e) => e.message), ['Current HP (50) can\'t be above max HP (44).']);
  const w = { ...rs.defaults('weapon'), name: 'Longsword', damage: '1d8', damageType: 'slashing', properties: ['versatile'] };
  assert.match(rs.validate('weapon', w).errors[0].message, /Versatile/);
  w.versatile = '1d10';
  assert.ok(rs.validate('weapon', w).ok);
  const m = { ...rs.defaults('monster'), name: 'Goblin', hp: 30, hitDice: '2d6' };
  assert.equal(rs.validate('monster', m).errors[0].message, "HP 30 can't be rolled on 2d6 (2 to 12).");
});

test('5e monster derived values', () => {
  const m = { ...rs.defaults('monster'), name: 'Goblin Warrior', cr: '1/4', hp: 10, hitDice: '3d6', actions: [{ name: 'Scimitar', text: '' }] };
  Object.assign(m.abilities, { str: 8, dex: 15, con: 10, int: 10, wis: 8, cha: 8 });
  m.skills.stealth = 'expertise';
  const { values } = rs.derive('monster', m);
  assert.equal(values.xp, 50);
  assert.equal(values.pb, 2);
  assert.equal(values.initiative, 2);
  assert.equal(values.skillBonus.stealth, 6);
  assert.equal(values.averageHp, 10);
});

test('5e rolls build the right dice', () => {
  const c = fighter();
  assert.equal(String(rs.rollDice('abilityCheck', 'character', c, { ability: 'str' })), '1d20 + 3');
  assert.equal(String(rs.rollDice('savingThrow', 'character', c, { ability: 'con', mode: 'advantage' })), '2d20kh1 + 5');
  c.exhaustion = 2;
  assert.equal(String(rs.rollDice('skillCheck', 'character', c, { skill: 'athletics', mode: 'disadvantage' })), '2d20kl1 + 2');
  const w = { ...rs.defaults('weapon'), name: 'Longsword', damage: '1d8', versatile: '1d10', properties: ['versatile'], magicBonus: 1 };
  assert.equal(String(rs.rollDice('weaponDamage', 'weapon', w, { twoHanded: true, critical: true })), '2d10 + 1');
  assert.throws(() => rs.rollDice('weaponDamage', 'character', c), /not made by a character/);
  const r = rs.roll('initiative', 'character', c, {}, { rng: () => 0.5 });
  assert.equal(r.total, 11 + 1);
});

test('the 5e Rule Set carries the SRD 5.2 attribution', () => {
  assert.equal(rs.license.name, 'CC-BY-4.0');
  assert.match(rs.license.attribution, /System Reference Document 5\.2/);
  assert.match(rs.license.attribution, /creativecommons\.org\/licenses\/by\/4\.0/);
});
