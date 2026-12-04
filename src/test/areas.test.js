import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contains, touches } from '../shared/areas.js';

const grid = { size: 50, offsetX: 0, offsetY: 0, feet: 5 };

test('circles, squares, cones and lines hold the right points', () => {
  const circle = { shape: 'circle', x: 500, y: 500, size: 20 }; // 200 px radius
  assert.ok(contains(circle, grid, 690, 500));
  assert.ok(!contains(circle, grid, 710, 500));
  const square = { shape: 'square', x: 500, y: 500, size: 10 }; // 100 px side
  assert.ok(contains(square, grid, 545, 545));
  assert.ok(!contains(square, grid, 560, 500));
  const cone = { shape: 'cone', x: 0, y: 500, angle: 0, size: 15 }; // 150 px long, 150 px wide at its end
  assert.ok(contains(cone, grid, 140, 500));
  assert.ok(contains(cone, grid, 140, 560));
  assert.ok(!contains(cone, grid, 40, 560), 'narrow near its point');
  const line = { shape: 'line', x: 0, y: 500, angle: Math.PI / 2, size: 30, width: 5 }; // pointing down
  assert.ok(contains(line, grid, 10, 790));
  assert.ok(!contains(line, grid, 40, 600));
});

test('a token is in an area when the middle of any of its cells is', () => {
  const a = { shape: 'circle', x: 500, y: 500, size: 5 };
  assert.ok(touches(a, grid, { x: 9, y: 9, size: 1 }));
  assert.ok(!touches(a, grid, { x: 12, y: 9, size: 1 }));
  assert.ok(touches(a, grid, { x: 10, y: 10, size: 2 }));
});
