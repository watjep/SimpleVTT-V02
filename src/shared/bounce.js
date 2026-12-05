// Indirect light: two bounces off walls, for looks only (what Players see is still decided by direct light and
// darkvision in vision.js). Each light sends rays at the walls around it; where a ray lands within the light's
// reach, a faint secondary light is put just in front of the wall, facing back the way the light came. Those
// secondary lights send a few rays of their own for the second bounce. Everything is in map pixels.
//
//   const bounces = bounceLights(sc.lights, walls, doors, { strength: 0.5 });
//   // -> [{x, y, radius, strength, color, poly}], each drawn as a soft glow clipped to its poly
//
// The work grows with lights × rays × nearby walls, so it is meant to run once when lights, walls or doors
// change, never per frame. Each secondary light only looks at the walls near it.

import { sight } from './vision.js';

const ALBEDO = 0.35; // the share of light a wall sends back
const RAYS = 40; // rays from each light for the first bounce
const MAX_FIRST = 24; // the most first-bounce points a light keeps
const RAYS_SECOND = 6; // rays from each first-bounce point
const MAX_SECOND = 24; // the most second-bounce points a light keeps
const MIN = 0.03; // weaker bounces are dropped

/** Where a ray first meets a segment: {t, seg} or null. */
function cast(ox, oy, dx, dy, segs, reach) {
  let best = reach, hit = null;
  for (const s of segs) {
    const [x1, y1, x2, y2] = s;
    const sx = x2 - x1, sy = y2 - y1;
    const den = dx * sy - dy * sx;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((x1 - ox) * sy - (y1 - oy) * sx) / den;
    const u = ((x1 - ox) * dy - (y1 - oy) * dx) / den;
    if (t > 0.5 && t < best && u >= 0 && u <= 1) { best = t; hit = s; }
  }
  return hit ? { t: best, seg: hit } : null;
}

/** The segments that could matter within `r` of (x, y), plus a box around that circle (so sight stays bounded). */
function near(segs, x, y, r) {
  const out = segs.filter(([x1, y1, x2, y2]) => Math.max(x1, x2) >= x - r && Math.min(x1, x2) <= x + r && Math.max(y1, y2) >= y - r && Math.min(y1, y2) <= y + r);
  const a = x - r - 1, b = y - r - 1, c = x + r + 1, d = y + r + 1;
  out.push([a, b, c, b], [c, b, c, d], [c, d, a, d], [a, d, a, b]);
  return out;
}

/** Bounce points from rays sent out of (ox, oy) over a range of angles. */
function bounceFrom(ox, oy, reach, power, segs, rays, from, to, falloff) {
  const out = [];
  for (let i = 0; i < rays; i++) {
    const a = from + ((i + 0.5) / rays) * (to - from);
    const dx = Math.cos(a), dy = Math.sin(a);
    const h = cast(ox, oy, dx, dy, segs, reach);
    if (!h) continue;
    const [x1, y1, x2, y2] = h.seg;
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    let nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
    if (nx * dx + ny * dy > 0) { nx = -nx; ny = -ny; } // face back toward the light
    const cos = -(nx * dx + ny * dy);
    const s = power * falloff(h.t / reach) * cos * ALBEDO;
    if (s < MIN) continue;
    out.push({ x: ox + dx * h.t + nx * 2, y: oy + dy * h.t + ny * 2, nx, ny, strength: s });
  }
  return out;
}

/** The strongest `n` of a list, by strength. */
const strongest = (list, n) => list.sort((a, b) => b.strength - a.strength).slice(0, n);

/**
 * Secondary lights for a scene's lights.
 * @param {Array<{x,y,bright,dim,color,poly}>} lights scene lights (radii in pixels)
 * @param {Array<[number,number,number,number]>} segs the blocking segments (vision.js blockers)
 * @param {{strength?: number}} opts 0..1 scales every bounce
 * @returns {Array<{x,y,radius,strength,color,poly}>}
 */
export function bounceLights(lights, segs, { strength = 0.5 } = {}) {
  if (!(strength > 0)) return [];
  const out = [];
  // Inside the bright radius the light is full; beyond it, it falls off to half at the edge of dim light.
  for (const li of lights) {
    const reach = li.bright + li.dim;
    if (reach <= 0) continue;
    const edge = li.bright / reach;
    const falloff = (f) => (f <= edge ? 1 : 1 - 0.5 * (f - edge) / Math.max(1e-6, 1 - edge));
    const local = near(segs, li.x, li.y, reach);
    const first = strongest(bounceFrom(li.x, li.y, reach, strength, local, RAYS, -Math.PI, Math.PI, falloff), MAX_FIRST);
    const r1 = reach * 0.55, r2 = reach * 0.35;
    const second = [];
    for (const b of first) {
      const n = Math.atan2(b.ny, b.nx);
      const pts = bounceFrom(b.x, b.y, r1, b.strength, near(segs, b.x, b.y, r1), RAYS_SECOND, n - Math.PI / 2, n + Math.PI / 2, (f) => 1 - f);
      second.push(...pts);
    }
    for (const b of first) out.push({ x: b.x, y: b.y, radius: r1, strength: b.strength, color: li.color ?? null, poly: sight(b.x, b.y, near(segs, b.x, b.y, r1)) });
    for (const b of strongest(second, MAX_SECOND)) out.push({ x: b.x, y: b.y, radius: r2, strength: b.strength, color: li.color ?? null, poly: sight(b.x, b.y, near(segs, b.x, b.y, r2)) });
  }
  return out;
}
