import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockers, sight, inside, scene, sees, crosses } from '../shared/vision.js';

const room = { width: 400, height: 200, grid: { size: 50, feet: 5 } };
// A wall down the middle with a door in it.
const walls = [{ id: 'w', x1: 200, y1: 0, x2: 200, y2: 120 }, { id: 'd', x1: 200, y1: 120, x2: 200, y2: 200, door: true }];

test('walls block sight; open doors do not', () => {
  const closed = sight(100, 100, blockers({ ...room, walls }));
  assert.ok(inside(150, 50, closed));
  assert.ok(!inside(300, 100, closed));
  const open = sight(100, 100, blockers({ ...room, walls, doors: { d: true } }));
  assert.ok(inside(300, 180, open), 'seen through the open door');
  assert.ok(!inside(300, 10, open), 'but not past the wall above it');
});

test('a dark map shows only lit points and darkvision', () => {
  const m = { ...room, walls: [], dark: true, lights: [{ x: 350, y: 100, bright: 5, dim: 5 }] };
  const sc = scene(m, [{ x: 50, y: 100, darkvision: 0 }]);
  assert.ok(sees(sc, 350, 100), 'in the light');
  assert.ok(!sees(sc, 200, 100), 'in the dark');
  assert.ok(sees(scene(m, [{ x: 50, y: 100, darkvision: 30 }]), 200, 100), 'darkvision reaches 30 ft.');
  assert.ok(sees(scene({ ...m, dark: false }, [{ x: 50, y: 100 }]), 200, 100), 'a lit map shows everything in sight');
});

test('moves cross walls', () => {
  const segs = blockers({ ...room, walls, width: 0, height: 0 }).slice(0, -4);
  assert.ok(crosses(segs, 100, 100, 300, 100));
  assert.ok(!crosses(segs, 100, 100, 150, 180));
});

test('light bounces off walls twice, and only where it reaches', async () => {
  const { bounceLights } = await import('../shared/bounce.js');
  // A 400×200 room split by a wall at x = 200 with a gap; a light in the left half.
  const walls = [{ id: 'a', x1: 200, y1: 0, x2: 200, y2: 120 }];
  const segs = blockers({ walls, doors: {}, width: 400, height: 200 });
  const sc = scene({ walls, doors: {}, lights: [{ id: 'l', x: 100, y: 60, bright: 10, dim: 10 }], dark: true, grid: { size: 50, feet: 5 }, width: 400, height: 200 }, []);
  const b = bounceLights(sc.lights, segs, { strength: 0.5 });
  assert.ok(b.length > 0 && b.length <= 48);
  assert.ok(b.every((x) => x.strength > 0 && x.strength <= 0.5 * 0.35 + 1e-9 && x.poly.length >= 6));
  // First bounces sit on the light's side of the wall; some second bounce light reaches past the gap.
  assert.ok(b.filter((x) => Math.abs(x.x - 198) < 1).length > 0);
  assert.ok(b.every((x) => !(x.x > 200 && x.y < 120)), 'nothing lands behind the wall');
  assert.deepEqual(bounceLights(sc.lights, segs, { strength: 0 }), []);
});

test('a token only lit at its very edge, or peeking past a wall, is not seen', async () => {
  const { seesRect } = await import('../shared/vision.js');
  const grid = { size: 50, feet: 5 };
  // A light whose dim edge just touches the token's corner at (100, 100)-(150, 150).
  const sc = scene({ walls: [], doors: {}, lights: [{ id: 'l', x: 10, y: 10, bright: 0, dim: 15 }], dark: true, grid, width: 500, height: 500 }, [{ x: 300, y: 125, darkvision: 0 }]);
  assert.ok(!seesRect(sc, 110, 110, 50, 50), 'only a corner is lit');
  assert.ok(seesRect(sc, 60, 60, 50, 50), 'its middle is lit');
  // A wall covering all but the token's last few pixels.
  const lit = scene({ walls: [{ id: 'w', x1: 200, y1: 0, x2: 200, y2: 146 }], doors: {}, lights: [], dark: false, grid, width: 500, height: 500 }, [{ x: 300, y: 50, darkvision: 0 }]);
  assert.ok(!seesRect(lit, 100, 100, 50, 50));
});
