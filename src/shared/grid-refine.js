// AI import: refining a map's grid from its pixels, starting from Claude's estimate. Pure functions (the browser gives
// them the picture's brightness, in a worker). Ported unchanged from V01, where it was tuned on real adventure maps.
//
// A grid is { size, offsetX, offsetY } in picture pixels, as in battle-grid.js. A pixel's middle is at its index + 0.5,
// so a one-pixel line in column 12 is at 12.5.

/** How far from Claude's estimate the cell size may be: well short of half or double, which would also seem to fit. */
const SEARCH = 0.15;
/**
 * How clearly lines must stand out from the rest (in standard errors), in both directions, to be sure of them.
 * Searching the four trial maps for cell sizes they don't have gave chance matches of up to 5.1, and clear grids 9 or more.
 */
const CLEAR = 7;
/** With the cell size known, only the lines' places are searched for: there, chance matches reached only 3.0. */
const CLEAR_KNOWN = 3.75;
/**
 * A floor's area may take in the walls and rock around it, which hide a small floor's lines. With the cell size known,
 * its edges are trimmed by up to this many squares each. Trying so many areas gives chance more tries: its strongest
 * match was 3.21, and the cutoff is at least 25% above that (a rule chosen before seeing any floor's score).
 */
const TRIMS = [0, 0.5, 1, 1.5], CLEAR_TRIMMED = 4.05;
/** Below CLEAR but above this, the grid found is a better start for the GM than the estimate, but it must be checked. */
const LIKELY = 4;
/** Hand-drawn lines wander: how far lines may be from straight and even, as a part of a square, in the second try. */
const WOBBLE = 0.06;
/** Both halves of the map must agree on where the lines are, to within this part of a square. */
const HALVES = 0.15;
/** At least this many squares across and down, or there's too little to go on. */
const MIN_CELLS = 5;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round2 = (v) => Math.round(v * 100) / 100;
const mod = (v, m) => ((v % m) + m) % m;

/**
 * How much each column (or row) of an area looks like a thin line: dark between lighter sides, and light between
 * darker ones. Each pixel counts for only so much, so a few strong edges (walls, art) don't hide a faint grid.
 * @returns {{ dark: Float64Array, light: Float64Array }} one value per column (or row) of the area
 */
function lineProfiles({ width, data }, area, across) {
  const { left, top, right, bottom } = area;
  const n = across ? right - left : bottom - top;
  const m = across ? bottom - top : right - left;
  const at = across ? (i, j) => data[(top + j) * width + left + i] : (i, j) => data[(top + i) * width + left + j];
  // What counts as a strong pixel depends on how busy the picture is.
  const sample = [];
  const stepI = Math.max(1, Math.floor(n / 150)), stepJ = Math.max(1, Math.floor(m / 150));
  for (let i = 1; i < n - 1; i += stepI) for (let j = 0; j < m; j += stepJ) sample.push(Math.abs((at(i - 1, j) + at(i + 1, j)) / 2 - at(i, j)));
  sample.sort((a, b) => a - b);
  const cap = Math.max(4, 3 * (sample[Math.floor(sample.length / 2)] ?? 0));
  const dark = new Float64Array(n), light = new Float64Array(n);
  for (let i = 3; i < n - 3; i++) {
    let d = 0, l = 0;
    for (let j = 0; j < m; j++) {
      const here = at(i, j);
      for (let w = 1; w <= 3; w++) {
        const a = at(i - w, j) - here, b = at(i + w, j) - here;
        // Both sides must be lighter (or both darker): the edge of a wall or a shadow is not a line.
        if (a > 0 && b > 0) d += Math.min(a, b, cap);
        else if (a < 0 && b < 0) l += Math.min(-a, -b, cap);
      }
    }
    dark[i] = d / m; light[i] = l / m;
  }
  return { dark, light };
}

/** Blurs a profile with a spread of about `spread` pixels. */
function blur(profile, spread) {
  const n = profile.length;
  const reach = Math.ceil(3 * spread);
  const weights = Array.from({ length: 2 * reach + 1 }, (_, k) => Math.exp(-((k - reach) ** 2) / (2 * spread * spread)));
  const total = weights.reduce((a, b) => a + b, 0);
  return Float64Array.from(profile, (_, i) => {
    let sum = 0;
    for (let k = -reach; k <= reach; k++) sum += weights[k + reach] * profile[clamp(i + k, 0, n - 1)];
    return sum / total;
  });
}

/** Levels a profile out (slow changes removed, its highest peaks limited) and blurs it. */
function level(profile, cell, spread) {
  const n = profile.length;
  const half = Math.max(3, Math.round(cell / 2));
  const sums = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sums[i + 1] = sums[i] + profile[i];
  const flat = Float64Array.from(profile, (v, i) => {
    const a = Math.max(0, i - half), b = Math.min(n, i + half + 1);
    return v - (sums[b] - sums[a]) / (b - a);
  });
  const size = [...flat].map(Math.abs).sort((a, b) => a - b);
  const high = 6 * 1.4826 * (size[Math.floor(n / 2)] || 0);
  if (high > 0) for (let i = 0; i < n; i++) flat[i] = clamp(flat[i], -high, high);
  const smooth = blur(flat, spread);
  const mean = smooth.reduce((a, b) => a + b, 0) / n;
  const wide = Math.sqrt(smooth.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
  return wide > 1e-9 ? smooth.map((v) => (v - mean) / wide) : null;
}

/** How well lines every `cell` pixels from `phase` (in profile places) fit part of a profile, in standard errors. */
function fit(profile, cell, phase, from = 0, to = profile.length - 1) {
  let sum = 0, count = 0;
  for (let x = phase + Math.ceil((from - phase) / cell) * cell; x < to; x += cell) {
    const i = Math.floor(x), f = x - i;
    sum += profile[i] * (1 - f) + profile[i + 1] * f;
    count++;
  }
  return count ? sum / Math.sqrt(count) : 0;
}
/** The best place for lines every `cell` pixels. */
function bestPhase(profile, cell, step, from, to, around = null, reach = 1) {
  let best = { phase: 0, score: -Infinity };
  const lo = around === null ? 0 : around - reach, hi = around === null ? cell : around + reach;
  for (let phase = lo; phase < hi; phase += step) {
    const score = fit(profile, cell, phase, from, to);
    if (score > best.score) best = { phase, score };
  }
  return best;
}

/** The best cell size from `low` to `high` for both directions together, and how well each does on its own. */
function search(px, py, low, high) {
  // Steps small enough that the last line moves by less than half a pixel.
  const step = (0.4 * low) / Math.max(px.length, py.length);
  const best = { both: -Infinity, x: -Infinity, y: -Infinity, size: low };
  for (let size = low; size <= high; size += step) {
    const x = bestPhase(px, size, 0.5).score, y = bestPhase(py, size, 0.5).score;
    best.x = Math.max(best.x, x);
    best.y = Math.max(best.y, y);
    if (x + y > best.both) { best.both = x + y; best.size = size; }
  }
  return { best, step };
}

/** The best grid for one pair of profiles, and whether it's clear enough. */
function judge(px, py, cellSize, known, spread) {
  const clear = known ? CLEAR_KNOWN : CLEAR;
  const { best, step } = known ? { best: { size: cellSize }, step: 0 } : search(px, py, cellSize * (1 - SEARCH), cellSize * (1 + SEARCH));
  // Then in finer steps around the best, with the lines' places found to a small part of a pixel.
  let fine = { score: -Infinity };
  let px0 = bestPhase(px, best.size, 0.25).phase, py0 = bestPhase(py, best.size, 0.25).phase;
  const reach = Math.max(1, spread);
  for (const k of known ? [1] : [10, 60]) {
    const centre = fine.size ?? best.size;
    const span = known ? 0 : fine.size ? step / 5 : step * 1.5;
    for (let size = centre - span; size <= centre + span; size += known ? 1 : step / k) {
      const x = bestPhase(px, size, 0.1, 0, px.length - 1, px0, reach), y = bestPhase(py, size, 0.1, 0, py.length - 1, py0, reach);
      if (x.score + y.score > fine.score) fine = { score: x.score + y.score, size, x, y };
    }
    px0 = fine.x.phase; py0 = fine.y.phase;
  }
  const own = known ? { x: fine.x.score, y: fine.y.score } : best;
  let why = null;
  // Each direction must be clear on its own, and nearly as clear at the shared size as at its own best one.
  if (Math.min(own.x, own.y) < clear) why = 'lines';
  else if (fine.x.score < Math.max(clear, 0.75 * own.x) || fine.y.score < Math.max(clear, 0.75 * own.y)) why = 'directions';
  else if (!known) {
    for (const [profile, at] of [[px, fine.x], [py, fine.y]]) {
      const middle = Math.floor(profile.length / 2);
      for (const [from, to] of [[0, middle], [middle, profile.length - 1]]) {
        const half = bestPhase(profile, fine.size, 0.25, from, to);
        const off = mod(half.phase - at.phase + fine.size / 2, fine.size) - fine.size / 2;
        if (half.score < CLEAR / 3 || Math.abs(off) > HALVES * fine.size) why = 'halves';
      }
    }
  }
  return { ...fine, why, scores: [fine.x.score, fine.y.score] };
}

/**
 * Refines a grid from a picture.
 * @param {{ width: number, height: number, data: ArrayLike<number> }} picture its brightness (0 to 255), row by row
 * @param {{ cellSize: number, lineX?: number, lineY?: number }} estimate in picture pixels; only the cell size guides
 *   the search, because the lines' places are found from the picture
 * @param {{ left: number, top: number, right: number, bottom: number }} [area] the part to use (the whole picture)
 * @param {{ known?: boolean }} [o] known: the cell size is already right, and only the lines' places are needed
 * @returns {{ grid: { size: number, offsetX: number, offsetY: number }, sure: boolean, why: string|null, scores: number[] }}
 *   When it isn't sure, the GM must check it, and why says what was unclear: 'small', 'lines', 'directions' or
 *   'halves'. The grid is then the likely one that was found, or else the estimate. scores: how clear the lines were
 *   across and down
 */
export function refineGrid(picture, estimate, area = null, { known = false } = {}) {
  const whole = { left: 0, top: 0, right: picture.width, bottom: picture.height };
  const a = area ? {
    left: clamp(Math.round(area.left), 0, picture.width), right: clamp(Math.round(area.right), 0, picture.width),
    top: clamp(Math.round(area.top), 0, picture.height), bottom: clamp(Math.round(area.bottom), 0, picture.height),
  } : whole;
  const { cellSize } = estimate;
  const placed = (f) => tidyGrid(f.size, a.left + f.x.phase + 0.5, a.top + f.y.phase + 0.5);
  const unsure = (why, scores = [0, 0]) => ({ grid: tidyGrid(cellSize, estimate.lineX ?? 0, estimate.lineY ?? 0), sure: false, why, scores });
  if (Math.min(a.right - a.left, a.bottom - a.top) < MIN_CELLS * cellSize) return unsure('small');

  const cols = lineProfiles(picture, a, true), rows = lineProfiles(picture, a, false);
  let closest = null;
  // First for straight, even lines, which gives the most exact grid; then for hand-drawn ones.
  for (const spread of [0.7, Math.max(1.5, WOBBLE * cellSize)]) {
    let found = null;
    for (const kind of ['dark', 'light']) {
      const px = level(cols[kind], cellSize, spread), py = level(rows[kind], cellSize, spread);
      if (!px || !py) continue;
      const out = judge(px, py, cellSize, known, spread);
      if (!found || (found.why && !out.why) || (Boolean(found.why) === Boolean(out.why) && out.score > found.score)) found = out;
    }
    if (found && !found.why) return { grid: placed(found), sure: true, why: null, scores: found.scores };
    if (found && (!closest || found.score > closest.score)) closest = found;
  }
  if (closest?.why === 'lines' && Math.min(...closest.scores) >= LIKELY) return { ...unsure('lines', closest.scores), grid: placed(closest) };
  return unsure(closest?.why ?? 'lines', closest?.scores);
}

/** A grid with a line at (x, y), rounded to two decimal places, with offsets from 0 to less than the cell size. */
export function tidyGrid(cell, x, y) {
  const size = round2(cell);
  // The line nearest the middle of where it was found would drift if only the size were rounded, so the offset is
  // taken from the exact size.
  const offset = (v) => { const o = round2(mod(v, cell)); return o >= size ? 0 : o; };
  return { size, offsetX: offset(x), offsetY: offset(y) };
}

/**
 * How far off a grid's lines are at worst in an area, in squares (0 to 0.5): the distance from each right line to the
 * nearest of the grid's lines, across and down.
 */
export function gridError(grid, right, area) {
  let worst = 0;
  for (const [offset, from, to] of [['offsetX', area.left, area.right], ['offsetY', area.top, area.bottom]]) {
    const check = (at) => {
      const off = Math.abs(mod(at - grid[offset] + grid.size / 2, grid.size) - grid.size / 2);
      worst = Math.max(worst, off / right.size);
    };
    for (let at = right[offset] + Math.ceil((from - right[offset]) / right.size) * right.size; at <= to; at += right.size) check(at);
  }
  return Math.min(worst, 0.5);
}

/** Refines a floor whose cell size is known, as it was given or else with its edges trimmed: the clearest, or null. */
function refineKnown(picture, estimate, area) {
  const whole = refineGrid(picture, estimate, area, { known: true });
  if (whole.sure) return whole;
  const cell = estimate.cellSize;
  let best = null;
  for (const l of TRIMS) for (const t of TRIMS) for (const r of TRIMS) for (const b of TRIMS) {
    const inner = { left: area.left + l * cell, top: area.top + t * cell, right: area.right - r * cell, bottom: area.bottom - b * cell };
    const found = refineGrid(picture, estimate, inner, { known: true });
    if (found.sure && Math.min(...found.scores) >= Math.max(CLEAR_TRIMMED, best ? Math.min(...best.scores) : 0)) best = found;
  }
  return best;
}

/**
 * The single grid whose lines are closest to those of several grids, each in its own area: the one with the smallest
 * worst error.
 * @param {{ grid: { size: number, offsetX: number, offsetY: number }, area: object }[]} floors
 * @returns {{ grid: object, error: number }} error: in squares, as gridError gives it
 */
export function sharedGrid(floors) {
  const sizes = floors.map((f) => f.grid.size);
  const low = Math.min(...sizes) * 0.96, high = Math.max(...sizes) * 1.04;
  /** Where each floor's first and last lines are, one way: the worst error is always at one of them. */
  const ends = (key, from, to) => floors.flatMap(({ grid, area }) => {
    const first = grid[key] + Math.ceil((area[from] - grid[key]) / grid.size) * grid.size;
    const last = grid[key] + Math.floor((area[to] - grid[key]) / grid.size) * grid.size;
    return [{ at: first, size: grid.size }, { at: last, size: grid.size }];
  });
  const ways = [ends('offsetX', 'left', 'right'), ends('offsetY', 'top', 'bottom')];
  /** The offset that keeps the furthest of these lines as close as it can be. */
  const bestOffset = (lines, size) => {
    const at = lines.map((l) => mod(l.at, size)).sort((x, y) => x - y);
    // They sit on a ring one square around: the best place is opposite the middle of its widest gap.
    let widest = -1, middle = 0;
    at.forEach((v, k) => {
      const next = k + 1 < at.length ? at[k + 1] : at[0] + size;
      if (next - v > widest) { widest = next - v; middle = (v + next) / 2; }
    });
    return { offset: mod(middle + size / 2, size), off: (size - widest) / 2 };
  };
  let best = { off: Infinity };
  for (let size = low; size <= high; size += 0.01) {
    const [x, y] = ways.map((w) => bestOffset(w, size));
    if (Math.max(x.off, y.off) < best.off) best = { off: Math.max(x.off, y.off), size, x: x.offset, y: y.offset };
  }
  const grid = tidyGrid(best.size, best.x, best.y);
  return { grid, error: Math.max(...floors.map((f) => gridError(grid, f.grid, f.area))) };
}

/**
 * Refines the grid of a picture that may show several floors. Its floors share one grid only if each floor's own grid
 * is found and one grid fits them all to within a quarter of a square.
 * @param {{ width: number, height: number, data: ArrayLike<number> }} picture
 * @param {{ area: object, grid: { cellSize: number, lineX: number, lineY: number }|null }[]} floors in picture pixels
 * @returns {{ grid: object|null, sure: boolean, why: string|null }} grid null: there was no estimate to start from;
 *   why can also be 'none' or 'floors'
 */
export function refineFloors(picture, floors) {
  const known = floors.filter((f) => f.grid);
  if (!known.length) return { grid: null, sure: false, why: 'none' };
  // One floor: the whole picture, so it doesn't depend on how well its area was given.
  if (floors.length === 1) return refineGrid(picture, known[0].grid);
  const first = tidyGrid(known[0].grid.cellSize, known[0].grid.lineX, known[0].grid.lineY);
  if (known.length < floors.length) return { grid: first, sure: false, why: 'floors' };
  const each = floors.map((f) => ({ area: f.area, estimate: f.grid, ...refineGrid(picture, f.grid, f.area) }));
  // A small floor may not have enough lines to find its cell size, but floors drawn together nearly always share one:
  // with the clearest floor's size, only the lines' places are left to find.
  const clearest = each.filter((f) => f.sure).sort((a, b) => Math.min(...b.scores) - Math.min(...a.scores))[0];
  if (clearest) {
    each.forEach((f, k) => {
      const { size } = clearest.grid;
      if (f.sure || Math.abs(f.estimate.cellSize - size) > SEARCH * size) return;
      const again = refineKnown(picture, { ...f.estimate, cellSize: size }, f.area);
      if (again) each[k] = { ...f, ...again };
    });
  }
  const unclear = each.find((f) => !f.sure);
  if (unclear) return { grid: (clearest ?? each[0]).grid, sure: false, why: unclear.why };
  const shared = sharedGrid(each);
  if (shared.error <= 0.25) return { grid: shared.grid, sure: true, why: null };
  return { grid: clearest.grid, sure: false, why: 'floors' };
}

/** A picture's brightness from its RGBA pixels (a canvas's getImageData), see-through parts shown on white. */
export function brightness({ width, height, data }) {
  const out = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const alpha = data[p + 3] / 255;
    out[i] = (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) * alpha + 255 * (1 - alpha);
  }
  return { width, height, data: out };
}
