// The second bundled Rule Set, Twin Sixes, works through the same engine as 5e with nothing 5e-shaped: 2d6 + a
// stat with hit/cost/miss bands, harm instead of hit points, threats with tiers, and shared gear and powers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadRuleSet } from '../rules/ruleset.js';

const rs = loadRuleSet(JSON.parse(readFileSync(new URL('../rulesets/twin-sixes/ruleset.json', import.meta.url))));
// An rng that rolls given faces: the dice code calls rng() and maps it onto 1..n.
const faces = (...fs) => { let i = 0; return () => (fs[i++ % fs.length] - 1) / 6 + 0.01; };

const blade = { id: 'g1', title: 'Blade', name: 'Blade', stat: 'might', damage: 2, ranged: false };
const spark = { id: 'p1', title: 'Spark', name: 'Spark', stat: 'wits', damage: 2, mend: 0, area: 'cone', size: 15, description: '' };
const hero = () => ({ ...rs.defaults('hero'), name: 'Ash', stats: { might: 2, grace: 1, wits: 1, heart: 0 }, gear: [blade], powers: [spark] });
const brute = () => ({ ...rs.defaults('threat'), name: 'Brute', tier: '2', harm: 5, damage: 3, armor: 1 });
const rec = (kind, v, harm) => rs.actorRecord(kind, v, { name: v.name, state: { harm, conditions: [] }, max: { harm: rs.derive(kind, v).values.harmMax ?? v.harm } });

test('heroes: stats, harm, checks and live state', () => {
  const h = hero();
  assert.equal(rs.derive('hero', h).values.harmMax, 6);
  assert.deepEqual(rs.initialState('hero', h), { state: { harm: 6, conditions: [] }, max: { harm: 6 } });
  assert.deepEqual(rs.validate('hero', { ...h, gear: [], powers: [], stats: { might: 3, grace: 3, wits: 0, heart: 0 } }).errors.map((e) => e.path), ['stats']);
  assert.equal(rs.visionOf('hero', { ...h, seesInDark: true }).darkvision, 30);
  assert.deepEqual(rs.combatOf('threat', brute()), { initiative: 'act', tiebreak: 2, speed: 30 });
  assert.deepEqual(rs.areaOf('power', spark), { shape: 'cone', size: 15, width: 5 });
});

test('rolls: two dice plus a stat, with an edge or a snag', () => {
  assert.equal(rs.rollDice('move', 'hero', hero(), { stat: 'might' }).toString(), '2d6 + 2');
  assert.equal(rs.rollDice('move', 'hero', hero(), { stat: 'wits', edge: 'edge' }).toString(), '3d6kh2 + 1');
  assert.equal(rs.rollDice('act', 'threat', brute(), {}).toString(), '2d6 + 2');
});

test('strike: a clean hit, a hit at a cost, and a miss', () => {
  const a = rec('hero', hero(), 6), t = rec('threat', brute(), 5);
  // 6 + 6 + 2 = 14: the brute takes 2 - 1 armor = 1.
  let r = rs.runAction('strike', a, t, {}, { rng: faces(6, 6) });
  assert.match(r.text, /a clean hit, Brute has 4 harm left/);
  assert.deepEqual(r.changes, [{ to: 'target', set: { harm: 4 } }]);
  // 3 + 3 + 2 = 8: both take harm (the hero's 3 is not cut by armor 0).
  r = rs.runAction('strike', a, t, {}, { rng: faces(3, 3) });
  assert.deepEqual(r.changes, [{ to: 'target', set: { harm: 4 } }, { to: 'actor', set: { harm: 3 } }]);
  // 1 + 1 + 2 = 4: only the hero.
  r = rs.runAction('strike', a, t, {}, { rng: faces(1, 1) });
  assert.deepEqual(r.changes, [{ to: 'actor', set: { harm: 3 } }]);
});

test('powers strain the user; threats lash out', () => {
  const a = rec('hero', hero(), 6), t = rec('threat', brute(), 5);
  const r = rs.runAction('power', a, t, { power: 'Spark' }, { rng: faces(4, 3) }); // 7 + 1 = 8
  assert.deepEqual(r.changes, [{ to: 'target', set: { harm: 4 } }, { to: 'actor', set: { harm: 5 } }]);
  const l = rs.runAction('lash', t, a, {}, { rng: faces(4, 2) }); // 6 + 2 = 8: half of 3, rounded up
  assert.deepEqual(l.changes, [{ to: 'target', set: { harm: 4 } }]);
  assert.throws(() => rs.runAction('strike', t, a, {}), /cannot Strike/);
});

test('a Rule Set names its own quick dice; bad ones are refused', () => {
  assert.deepEqual(rs.dice.map((d) => d.label), ['2d6', 'Edge', 'Snag', '1d6', '3d6']);
  const json = JSON.parse(readFileSync(new URL('../rulesets/twin-sixes/ruleset.json', import.meta.url)));
  assert.throws(() => loadRuleSet({ ...json, dice: [{ label: 'Bad', formula: 'nope(' }] }), /dice\[0\]/);
  const { dice, ...plain } = json;
  assert.ok(loadRuleSet(plain).dice.some((d) => d.formula === '1d20'));
});
