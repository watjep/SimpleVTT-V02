import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, parse, freeNames, parseDice, Dice, ScriptError, template, Scope, builtins } from '../src/rules/script.js';

const ev = (src, vars) => evaluate(src, vars);

test('arithmetic and precedence', () => {
  assert.equal(ev('1 + 2 * 3'), 7);
  assert.equal(ev('(1 + 2) * 3'), 9);
  assert.equal(ev('10 - 4 - 3'), 3);
  assert.equal(ev('-2 * 3'), -6);
  assert.equal(ev('floor((15 - 10) / 2)'), 2);
  assert.equal(ev('floor((8 - 10) / 2)'), -1);
  assert.equal(ev('7 % 3'), 1);
});

test('logic, comparison, conditionals and null default', () => {
  assert.equal(ev('1 < 2 and 2 < 3'), true);
  assert.equal(ev('not (1 == 1)'), false);
  assert.equal(ev("if 3 > 2 then 'yes' else 'no'"), 'yes');
  assert.equal(ev('false ? 1 : 2'), 2);
  assert.equal(ev('null ?? 5'), 5);
  assert.equal(ev('0 ?? 5'), 0);
  assert.equal(ev('x.missing ?? 4', { x: {} }), 4);
  assert.equal(ev('if a then 1 else if b then 2 else 3', { a: false, b: true }), 2);
});

test('let, lists, records, members and lambdas', () => {
  assert.equal(ev('let a = 2; let b = a * 3; a + b'), 8);
  assert.deepEqual(ev('map([1, 2, 3], x => x * 2)'), [2, 4, 6]);
  assert.equal(ev('sum([{l: 2}, {l: 3}], c => c.l)'), 5);
  assert.deepEqual(ev("mapValues({a: 1, b: 2}, (v, k) => k + text(v))"), { a: 'a1', b: 'b2' });
  assert.equal(ev('xs[-1]', { xs: [1, 2, 9] }), 9);
  assert.equal(ev("r['b']", { r: { b: 4 } }), 4);
  assert.equal(ev('let f = (a, b) => a * b; f(3, 4)'), 12);
  assert.equal(ev('count([1, 5, 7], x => x > 2)'), 2);
  assert.equal(ev("join(filter(['a', '', 'b'], s => s != ''), '/')"), 'a/b');
});

test('dice literals and arithmetic', () => {
  assert.ok(ev('1d20') instanceof Dice);
  assert.equal(String(ev('1d20 + 5')), '1d20 + 5');
  assert.equal(String(ev('2d6 + 1d4 - 1')), '2d6 + 1d4 - 1');
  assert.equal(String(ev('2d20kh1 + 3')), '2d20kh1 + 3');
  assert.equal(String(ev('(1d8 + 2) * 2')), '2d8 + 2'); // a critical doubles the dice, not the modifier
  assert.equal(ev('average(2d6 + 1)'), 8);
  assert.equal(ev('lowest(3d6)'), 3);
  assert.equal(ev('highest(3d6)'), 18);
  assert.equal(ev("average('1d8+2')"), 6.5);
  assert.ok(Math.abs(ev('average(2d20kh1)') - 13.825) < 1e-9);
});

test('dice rolls with a seeded rng', () => {
  let i = 0;
  const seq = [0.0, 0.99, 0.5];
  const rng = () => seq[i++ % seq.length];
  const r = new Dice([{ count: 2, sides: 20, keep: { high: true, n: 1 } }], 3).roll(rng);
  assert.deepEqual(r.parts[0].rolls, [1, 20]);
  assert.equal(r.total, 23);
});

test('parseDice', () => {
  assert.equal(String(parseDice('2d6+3')), '2d6 + 3');
  assert.equal(String(parseDice(' 1d8 + 1d6 - 1 ')), '1d8 + 1d6 - 1');
  assert.equal(String(parseDice('5')), '5');
  assert.equal(parseDice('2d'), null);
  assert.equal(parseDice('d20'), null);
  assert.equal(parseDice('hello'), null);
  assert.equal(parseDice('0d6'), null);
});

test('errors are ScriptErrors with positions', () => {
  assert.throws(() => ev('1 +'), ScriptError);
  assert.throws(() => ev('nope + 1'), /Unknown name "nope"/);
  assert.throws(() => ev("1 + 'a' * 2"), /needs numbers/);
  assert.throws(() => ev('1 / 0'), /Division by zero/);
  assert.throws(() => ev("'unclosed"), /Unclosed string/);
});

test('sandbox: no prototype access, step budget', () => {
  assert.equal(ev('x.constructor', { x: {} }), null);
  assert.equal(ev('x.__proto__', { x: {} }), null);
  assert.equal(ev('x.toString', { x: {} }), null);
  const scope = new Scope(builtins()).child({});
  const loop = parse('let f = n => n; f(1)');
  assert.ok(loop);
  // A function that calls itself through a record never ends: the depth limit stops it.
  const vars = {};
  const s = new Scope(builtins()).child(vars);
  vars.f = evaluate('n => g(n)', s);
  vars.g = evaluate('n => f(n)', s);
  assert.throws(() => evaluate('f(1)', s), /Too many nested calls|too many steps/);
  void scope;
});

test('freeNames ignores lets and parameters', () => {
  assert.deepEqual([...freeNames(parse('let a = b; map(xs, x => x + a + c)'))].sort(), ['b', 'c', 'map', 'xs']);
});

test('template fills placeholders', () => {
  const s = new Scope(builtins()).child({ hp: 7, max: 5 });
  assert.equal(template('HP {hp} is above {max}; {{ok}', s), 'HP 7 is above 5; {ok}');
});
