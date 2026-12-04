// Areas on a map (a spell's sphere, cone, line or cube), shared by the server and the Map Renderer. An area is
// {shape, x, y, angle, size, width}: (x, y) is its origin in map pixels (a circle's or square's center, a cone's
// or line's point), angle (radians) the way a cone or line points, size its radius, length or side in feet, and
// width a line's width in feet. A cone is as wide at its end as it is long.

export const SHAPES = ['circle', 'cone', 'line', 'square'];

const px = (grid, ft) => (ft / (grid.feet || 5)) * grid.size;

/** The area's outline as a flat polygon [x0, y0, ...], or null for a circle (see circleOf). */
export function outline(a, grid) {
  const L = px(grid, a.size), ca = Math.cos(a.angle ?? 0), sa = Math.sin(a.angle ?? 0);
  // Points given along (u) and across (v) the area's direction, from its origin.
  const at = (u, v) => [a.x + u * ca - v * sa, a.y + u * sa + v * ca];
  switch (a.shape) {
    case 'cone': return [...at(0, 0), ...at(L, -L / 2), ...at(L, L / 2)];
    case 'line': { const w = px(grid, a.width || 5) / 2; return [...at(0, -w), ...at(L, -w), ...at(L, w), ...at(0, w)]; }
    case 'square': { const h = L / 2; return [a.x - h, a.y - h, a.x + h, a.y - h, a.x + h, a.y + h, a.x - h, a.y + h]; }
    default: return null;
  }
}

/** A circle area's center and radius in pixels. */
export const circleOf = (a, grid) => ({ x: a.x, y: a.y, r: px(grid, a.size) });

function inPoly(x, y, p) {
  let yes = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    if ((p[i + 1] > y) !== (p[j + 1] > y) && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) yes = !yes;
  }
  return yes;
}

/** Whether a map point is in the area. */
export function contains(a, grid, x, y) {
  if (a.shape === 'circle') { const c = circleOf(a, grid); return Math.hypot(x - c.x, y - c.y) <= c.r + 0.5; }
  return inPoly(x, y, outline(a, grid));
}

/** Whether a token ({x, y, size} in cells) is in the area: the middle of any of its cells is. */
export function touches(a, grid, t) {
  const n = t.size ?? 1;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (contains(a, grid, grid.offsetX + (t.x + i + 0.5) * grid.size, grid.offsetY + (t.y + j + 0.5) * grid.size)) return true;
  }
  return false;
}
