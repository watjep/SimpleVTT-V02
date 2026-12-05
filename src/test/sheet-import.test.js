// Sheet import: filled-in PDF forms (imports.pdfForm) mapped by the Rule Set. The fixtures are the form fields of
// two real D&D Beyond character-sheet exports, as the browser reads them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadRuleSet } from '../rules/ruleset.js';
import { evaluate } from '../rules/script.js';
import { formHelpers, intOf, joinText, sections, outline } from '../rules/pdf-form.js';

const json = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const srd = json('../rulesets/dnd5e-srd-5.2/ruleset.json');
const rs = loadRuleSet(srd);
const druid = json('./fixtures/ddb-druid.json');
const fighter = json('./fixtures/ddb-fighter.json');
const dataSet = { weapon: { maul: 'w-maul', dagger: 'w-dagger' }, spell: { 'cure wounds': 's-cure', guidance: 's-guidance', 'detect magic': 's-detect' } };
const entryNamed = (kind, name) => dataSet[kind]?.[name.toLowerCase()] ?? null;

test('text builtins: lower, upper, trim, split, replace, slice', () => {
  assert.equal(evaluate("lower('Fire') + upper('x') + trim('  a ')"), 'fireXa');
  assert.deepEqual(evaluate("split('Fighter 5 / Wizard 2', '/')"), ['Fighter 5', 'Wizard 2']);
  assert.deepEqual(evaluate("split(' a  b ')"), ['a', 'b']);
  assert.equal(evaluate("replace('a-b-c', '-', '+')"), 'a+b+c');
  assert.deepEqual(evaluate('slice([1, 2, 3], 1)'), [2, 3]);
  assert.equal(evaluate("slice('hello', -3)"), 'llo');
});

test('form helpers: fields by name and pattern, joined text, sections, outline', () => {
  const f = formHelpers([
    { name: 'Wpn Name', value: 'Sword' }, { name: 'Wpn Name 2', value: 'Bow' }, { name: 'Wpn Name 3', value: '' },
    { name: 'Wpn1  AtkBonus ', value: '+5' }, { name: 'Notes', value: '' }, { name: 'NOTES', value: 'second copy' },
  ]);
  assert.deepEqual(f.fieldsLike('Wpn Name #?').map((x) => [x.value, x.n]), [['Sword', null], ['Bow', 2]]);
  assert.equal(f.field('wpn1 atkbonus'), '+5');
  assert.equal(f.field('Notes'), 'second copy', 'the first filled-in copy of a field');
  assert.equal(f.field('Nope'), '');
  assert.equal(intOf('30 ft. (Walking)'), 30);
  assert.equal(intOf('1,000'), 1000);
  assert.equal(intOf('-1'), -1);
  assert.equal(intOf('none'), null);
  assert.equal(joinText(['The quick', 'brown fox', '* Next']), 'The quick brown fox\n* Next');
  assert.deepEqual(sections('=== ARMOR === \nLight \n\n=== LANGUAGES ===\nCommon'), [{ heading: 'ARMOR', text: 'Light' }, { heading: 'LANGUAGES', text: 'Common' }]);
  const o = outline('=== DRUID FEATURES ===\n* Druidic • PHB 80\nYou know Druidic.\n=== ACTIONS ===\nStandard actions');
  assert.deepEqual(o.map((x) => [x.group, x.name, x.source, x.text]), [
    ['Druid Features', 'Druidic', 'PHB 80', 'You know Druidic.'], ['Actions', 'Actions', '', 'Standard actions']]);
});

test('headingAbove uses positions on the page, else form order', () => {
  const f = formHelpers([
    { name: 'h0', value: 'CANTRIPS', page: 3, rect: [0, 700, 200, 712] },
    { name: 'h1', value: '1st', page: 3, rect: [300, 700, 500, 712] },
    { name: 's0', value: 'Light', page: 3, rect: [310, 600, 500, 610] },
  ]);
  const hs = f.fieldsLike('h#');
  assert.equal(f.headingAbove(f.fieldsLike('s#')[0], hs).value, '1st', 'the heading over its own column');
  const g = formHelpers([{ name: 'h0', value: 'A' }, { name: 's0', value: 'x' }, { name: 'h1', value: 'B' }]);
  assert.equal(g.headingAbove(g.fieldsLike('s#')[0], g.fieldsLike('h#')).value, 'A');
});

test('a D&D Beyond druid sheet becomes a valid 5e character', () => {
  assert.ok(rs.canImport('pdfForm'));
  const r = rs.importDoc('pdfForm', 'Sheet', druid, { entryNamed });
  assert.equal(r.kind, 'character');
  assert.deepEqual(r.problems, []);
  const v = r.value;
  assert.equal(v.name, 'Smog');
  assert.deepEqual(v.classes, [{ class: null, name: 'Druid', subclass: '', level: 3, hitDie: 'd8', progression: 'full' }]);
  assert.deepEqual(v.abilities, { str: 8, dex: 14, con: 16, int: 10, wis: 17, cha: 8 });
  assert.equal(v.saveProficiencies.wis, true);
  assert.equal(v.saveProficiencies.str, false);
  assert.equal(v.skills.arcana, 'proficient');
  assert.equal(v.skills.stealth, 'none');
  assert.deepEqual(v.hp, { max: 27, current: 27, temp: 0 });
  assert.equal(v.speed, 30);
  assert.equal(v.spellcastingAbility, 'wis');
  // Spells found in the Data Set become refs (once each); a cantrip is always prepared.
  assert.deepEqual(v.spells, [{ spell: 's-guidance', prepared: true }, { spell: 's-cure', prepared: true }, { spell: 's-detect', prepared: false }]);
  const derived = rs.derive('character', v).values;
  assert.equal(derived.ac, 15, 'the sheet\'s Armor Class is kept');
  // The armor is read from the equipment: Leather and a Shield give the sheet's 15.
  assert.deepEqual(v.armor, { worn: 'light', base: 11, shield: true, magicBonus: 0, unarmored: 'none' });
  assert.doesNotMatch(v.notes, /set as heavy armor/);
  // Attacks not in the Data Set become features with their numbers.
  const flame = v.features.find((f) => f.name === 'Produce Flame');
  assert.deepEqual([flame.toHit, flame.damage, flame.damageType], [5, '1d8', 'fire']);
  assert.ok(v.features.some((f) => f.name === 'Wild Shape' && f.text.includes('Bonus Action')));
  assert.ok(!v.features.some((f) => f.text.includes('===')), 'no section markers left in feature text');
  assert.match(v.notes, /LANGUAGES: Common, Draconic, Druidic/);
  assert.match(v.notes, /Coins: 4 GP/);
  assert.match(v.notes, /Spells not in the Data Set: Produce Flame \(cantrips\)/);
  assert.doesNotMatch(v.notes, /Cure Wounds/);
  assert.ok(rs.validate('character', v).ok);
});

test('a D&D Beyond fighter sheet: weapons found in the Data Set, initiative, flat damage', () => {
  const r = rs.importDoc('pdfForm', 'Sheet', fighter, { entryNamed });
  const v = r.value;
  assert.equal(v.name, 'HakuFighter');
  // Plate is worn, but the Shield in the pack isn't (Plate alone gives the sheet's 18).
  assert.deepEqual(v.armor, { worn: 'heavy', base: 18, shield: false, magicBonus: 0, unarmored: 'none' });
  assert.deepEqual(v.classes.map((c) => [c.name, c.level, c.hitDie]), [['Fighter', 7, 'd10']]);
  assert.deepEqual(v.weapons, [{ weapon: 'w-maul', proficient: true }]);
  assert.equal(v.spells.length, 0);
  assert.equal(v.spellcastingAbility, null);
  assert.equal(rs.derive('character', v).values.initiative, Number(fighter.find((f) => f.name === 'Init').value));
  const unarmed = v.features.find((f) => f.name === 'Unarmed Strike');
  assert.deepEqual([unarmed.toHit, unarmed.damage, unarmed.damageType], [7, '5', 'bludgeoning']);
  assert.ok(!v.features.some((f) => f.name === 'Maul'), 'a weapon found in the Data Set is not repeated as a feature');
  assert.match(v.notes, /Defenses: Resistances - Fire/);
  assert.ok(rs.validate('character', v).ok);
});

test('other PDFs match no rule; Rule Sets without pdfForm rules import nothing', () => {
  assert.equal(rs.importDoc('pdfForm', 'Sheet', [{ name: 'Name', value: 'x' }], { entryNamed }), null);
  assert.equal(rs.importDoc('pdfForm', 'Sheet', [], {}), null);
  const twin = loadRuleSet(json('../rulesets/twin-sixes/ruleset.json'));
  assert.equal(twin.canImport('pdfForm'), false);
});

test('a Rule Set is refused when a pdfForm rule uses names the format does not give', () => {
  const bad = structuredClone(srd);
  bad.imports.pdfForm.documents[0].fields.name = 'doc.name + system.x';
  assert.throws(() => loadRuleSet(bad), /unknown name|system/);
  const bad2 = structuredClone(srd);
  bad2.imports.foundry.documents[0].fields.name = "field('x')";
  assert.throws(() => loadRuleSet(bad2), /field/);
  const bad3 = structuredClone(srd);
  bad3.imports.pdfForm.documents[0].from = 'Actor';
  assert.throws(() => loadRuleSet(bad3), /from must be one of Sheet/);
});

test('sheet armor: a magic bonus when the equipment falls short, the sheet\'s AC when nothing fits', () => {
  const mods = { str: 0, dex: 3, con: 2, int: 0, wis: 1, cha: 0 };
  const armor = (eq, ac) => rs.evaluate('ddbArmor(eq, ac, mods)', { vars: { eq, ac, mods } });
  assert.deepEqual(armor(['Chain Mail +1', 'Rope'], 17), { worn: 'heavy', base: 16, shield: false, magicBonus: 1, unarmored: 'none' });
  assert.deepEqual(armor(['Studded Leather Armor'], 15), { worn: 'light', base: 12, shield: false, magicBonus: 0, unarmored: 'none' });
  assert.deepEqual(armor(['Half Plate'], 17), { worn: 'medium', base: 15, shield: false, magicBonus: 0, unarmored: 'none' });
  assert.deepEqual(armor([], 15), { worn: 'none', base: 10, shield: false, magicBonus: 0, unarmored: 'barbarian' });
  assert.equal(armor(['Rope'], 22), null);
});
