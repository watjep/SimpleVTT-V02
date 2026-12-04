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
