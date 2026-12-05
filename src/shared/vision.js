// Line of sight and light, shared by the server (which decides what each Player is sent) and the Map Renderer
// (which draws darkness). Everything is in map pixels. Walls block sight; open doors don't. A point is seen by a
// viewer when it is inside the viewer's sight polygon and lit: the map is bright, a light reaches it (the light's
// own sight polygon, within its radius), or it is within the viewer's darkvision.

const EPS = 1e-4;

/**
 * The segments that block sight: closed walls and doors, plus the map's edges.
 * @param {{walls?: Array<{id:string,x1:number,y1:number,x2:number,y2:number,door?:boolean}>, doors?: Record<string,boolean>, width:number, height:number}} m
 */
export function blockers({ walls = [], doors = {}, width, height }) {
  const segs = walls.filter((w) => !(w.door && doors[w.id])).map((w) => [w.x1, w.y1, w.x2, w.y2]);
  segs.push([0, 0, width, 0], [width, 0, width, height], [width, height, 0, height], [0, height, 0, 0]);
  return segs;
}

/** Where a ray from (ox, oy) in direction (dx, dy) first meets a segment: the distance along the ray, or Infinity. */
function hit(ox, oy, dx, dy, [x1, y1, x2, y2]) {
  const sx = x2 - x1, sy = y2 - y1;
  const den = dx * sy - dy * sx;
  if (Math.abs(den) < 1e-12) return Infinity;
  const t = ((x1 - ox) * sy - (y1 - oy) * sx) / den;
  const u = ((x1 - ox) * dy - (y1 - oy) * dx) / den;
  return t > 0 && u >= -EPS && u <= 1 + EPS ? t : Infinity;
}

/**
 * The polygon seen from (x, y): rays to every segment end (and just either side of it), each stopped by the
 * nearest segment, in angle order. Returns a flat list [x0, y0, x1, y1, ...].
 */
export function sight(x, y, segs) {
  const angles = [];
  for (const [x1, y1, x2, y2] of segs) {
    for (const [px, py] of [[x1, y1], [x2, y2]]) {
      const a = Math.atan2(py - y, px - x);
      angles.push(a - 1e-4, a, a + 1e-4);
    }
  }
  angles.sort((a, b) => a - b);
  const out = [];
  let last = null;
  for (const a of angles) {
    if (last !== null && a - last < 1e-7) continue;
    last = a;
    const dx = Math.cos(a), dy = Math.sin(a);
    let best = Infinity;
    for (const s of segs) { const t = hit(x, y, dx, dy, s); if (t < best) best = t; }
    if (best === Infinity) continue;
    out.push(x + dx * best, y + dy * best);
  }
  return out;
}

/** Whether a point is inside a flat polygon [x0, y0, x1, y1, ...]. */
export function inside(px, py, poly) {
  let yes = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) yes = !yes;
  }
  return yes;
}

/** Feet to map pixels on a grid. */
export const feetToPx = (grid, ft) => (ft / (grid.feet || 5)) * grid.size;

/**
 * Everything needed to test or draw what viewers see on a map.
 * @param {object} m {walls, doors, lights, dark, width, height, grid}
 * @param {Array<{x:number,y:number,darkvision?:number}>} viewers centers in pixels, darkvision in feet
 * @returns {{dark:boolean, lights:Array<{x,y,bright,dim,color,poly}>, viewers:Array<{x,y,darkvision,poly}>}}
 *   bright/dim/darkvision are radii in pixels; poly is each one's sight polygon
 */
export function scene(m, viewers) {
  const segs = blockers(m);
  const px = (ft) => feetToPx(m.grid, Number(ft) || 0);
  return {
    dark: !!m.dark,
    lights: m.dark ? (m.lights ?? []).map((l) => ({ x: l.x, y: l.y, bright: px(l.bright), dim: px(l.dim), color: l.color ?? null, poly: sight(l.x, l.y, segs) })) : [],
    viewers: viewers.map((v) => ({ x: v.x, y: v.y, darkvision: px(v.darkvision), poly: sight(v.x, v.y, segs) })),
  };
}

/** Whether any viewer in a scene sees the point (px, py). */
export function sees(sc, px, py) {
  for (const v of sc.viewers) {
    if (!inside(px, py, v.poly)) continue;
    if (!sc.dark) return true;
    if (Math.hypot(px - v.x, py - v.y) <= v.darkvision) return true;
    for (const l of sc.lights) if (Math.hypot(px - l.x, py - l.y) <= l.bright + l.dim && inside(px, py, l.poly)) return true;
  }
  return false;
}

/**
 * Whether a scene's viewers see a rectangle (a token or hot spot), in pixels: its center, or a point well inside
 * each corner (30% in). A sliver of light on its edge, or a corner peeking past a wall, is not enough.
 */
export function seesRect(sc, x, y, w, h) {
  const i = Math.min(w, h) * 0.3;
  return [[x + w / 2, y + h / 2], [x + i, y + i], [x + w - i, y + i], [x + i, y + h - i], [x + w - i, y + h - i]]
    .some(([px, py]) => sees(sc, px, py));
}

/** Whether the straight path from (ax, ay) to (bx, by) crosses one of the segments (touching an end counts). */
export function crosses(segs, ax, ay, bx, by) {
  const side = (x1, y1, x2, y2, px, py) => Math.sign((x2 - x1) * (py - y1) - (y2 - y1) * (px - x1));
  for (const [x1, y1, x2, y2] of segs) {
    const d1 = side(x1, y1, x2, y2, ax, ay), d2 = side(x1, y1, x2, y2, bx, by);
    const d3 = side(ax, ay, bx, by, x1, y1), d4 = side(ax, ay, bx, by, x2, y2);
    if (d1 * d2 < 0 && d3 * d4 <= 0 && !(d3 === 0 && d4 === 0)) return true;
  }
  return false;
}
