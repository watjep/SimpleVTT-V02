// Import text: the pictures a webpage or PDF holds, and the maps made of them. Pure functions (browser and tests);
// the browser finds and fetches the pictures, the server stores them.
//
// A picture is { src?, name?, alt?, heading?, block, width, height, player?: boolean }: block is the number of
// blocks of text before it, `player` marks a link that says it is the players' version of the picture before it.
import { matchLabels } from './label-match.js';
import { PRESENT } from './text-import.js';

/** The most pictures an import offers. */
export const MAX_PICTURES = 40;
/** Pictures smaller than this on either side (icons, dividers) are left out; BIG on the longer side starts as a Battle map. */
export const MIN_SIDE = 300, BIG_SIDE = 1000;
/** The most tokens and hot spots a map takes (as the module format allows). */
const MAX_TOKENS = 300, MAX_SPOTS = 200;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif)$/i;
const PLAYER_MARK = /(?:^|[-_ .])players?$/;

const pathOf = (src) => { try { return new URL(String(src), 'https://x.invalid/').pathname; } catch { return String(src ?? ''); } };
/** A file's name without folders or extension, lower case: "5.9-marsh-den-player". */
export function stemOf(src) {
  let last = pathOf(src).split('/').filter(Boolean).pop() ?? '';
  try { last = decodeURIComponent(last); } catch { /* keep it */ }
  return last.replace(IMAGE_EXT, '').toLowerCase();
}
/** Whether a link is to an image file. */
export const isImageFile = (src) => IMAGE_EXT.test(pathOf(src));

/** A readable name from a file stem: "5.9-marsh-den" is "Marsh Den". */
export function nameFromStem(stem) {
  const words = String(stem).replace(PLAYER_MARK, '').replace(/^[\d.\-_ ]+/, '').split(/[-_. ]+/).filter(Boolean);
  const small = /^(a|an|and|at|by|for|in|of|on|or|the|to|with)$/;
  return words.map((w, i) => (i > 0 && small.test(w) ? w : w[0].toUpperCase() + w.slice(1))).join(' ') || 'Picture';
}

/** A picture's starting name: its alt text when it says something, else its file name, else the heading before it. */
function nameOf(p) {
  if (p.name) return p.name;
  const alt = String(p.alt ?? '').trim();
  if (alt && alt.length <= 80 && !/^(image|map|img|picture|player version|view player version)$/i.test(alt)) return alt;
  const fromFile = p.src && !String(p.src).startsWith('data:') ? nameFromStem(stemOf(p.src)) : 'Picture';
  return fromFile !== 'Picture' ? fromFile : (p.heading || 'Picture');
}

/** Whether a picture is too small to offer. */
export const tooSmall = (p) => p.width < MIN_SIDE || p.height < MIN_SIDE;

/**
 * Pairs GM and Player versions: a file whose name is another's plus "-player" (or "_player", " players"), or a
 * player link right after a picture. Others stand alone; the same file is offered once.
 * @returns {{ key: number, name: string, block: number, gm: object, player: object|null, choice: string }[]}
 */
export function pairPictures(pictures) {
  const seen = new Set();
  const list = pictures.filter((p) => p && !(p.src && seen.has(p.src)) && (p.src ? seen.add(p.src) : true));
  const out = [];
  const byStem = new Map();
  for (const p of list) {
    const stem = p.src ? stemOf(p.src) : '';
    const isPlayer = p.player === true || (stem && PLAYER_MARK.test(stem));
    if (isPlayer) {
      const base = (stem && byStem.get(stem.replace(PLAYER_MARK, ''))) || (p.player === true ? out.at(-1) : null);
      if (base && !base.player) { base.player = p; base.choice = 'map'; continue; }
    }
    if (tooSmall(p)) continue;
    const item = { key: out.length, name: nameOf(p).slice(0, 120), block: p.block ?? 0, gm: p, player: null, choice: Math.max(p.width, p.height) >= BIG_SIDE ? 'map' : 'asset' };
    out.push(item);
    if (stem && !isPlayer) byStem.set(stem, item);
  }
  return out.slice(0, MAX_PICTURES);
}

/** Whether a pair's two versions are the same size, so what is found on the GM version holds on the Player's. */
export const sameSize = (item) => !item.player || (item.player.width === item.gm.width && item.player.height === item.gm.height);

/**
 * What to warn the GM about for a picture chosen as a Battle map, or null.
 */
export function mapWarning(item) {
  if (item.choice !== 'map') return null;
  if (!item.player) return 'No Player version: Players see this picture as it is, with any labels and secrets on it.';
  if (!sameSize(item)) return 'Its two versions differ in size, so the Player version is used for both and nothing is placed on it.';
  return null;
}

/** The cell under a point of the map (grid in pixels), kept on the map. */
export function cellOf(grid, { x, y }, cols, rows) {
  const clamp = (v, hi) => Math.max(0, Math.min(hi - 1, v));
  return { col: clamp(Math.floor((x - grid.offsetX) / grid.size), cols), row: clamp(Math.floor((y - grid.offsetY) / grid.size), rows) };
}
/** How many whole cells fit across and down a picture. */
export const cellsOf = (grid, width, height) => ({
  cols: Math.max(1, Math.ceil((width - grid.offsetX) / grid.size)), rows: Math.max(1, Math.ceil((height - grid.offsetY) / grid.size)),
});

/** The free cell nearest a cell, or null when the map is full. */
export function nearestFree(start, cols, rows, taken) {
  for (let ring = 0; ring <= Math.max(cols, rows); ring++) {
    let best = null;
    for (let row = start.row - ring; row <= start.row + ring; row++) {
      for (let col = start.col - ring; col <= start.col + ring; col++) {
        if (Math.max(Math.abs(col - start.col), Math.abs(row - start.row)) !== ring) continue;
        if (col < 0 || row < 0 || col >= cols || row >= rows || taken.has(`${col},${row}`)) continue;
        const d = Math.hypot(col - start.col, row - start.row);
        if (!best || d < best.d) best = { col, row, d };
      }
    }
    if (best) return { col: best.col, row: best.row };
  }
  return null;
}

/**
 * Hot spots and creature tokens on the Battle maps, from the labels read on them. A label matches a page when
 * exactly one page's title starts with its code ("C1. Pool" for "C1"). Each place a label is gets a hot spot that
 * opens its page; the creatures there (as many as the page counts) get hidden tokens near its first place.
 * @param {{ grid: object|null, width: number, height: number, labels: {text: string, x: number, y: number}[] }[]} maps
 *   positions in picture pixels; a map without a grid or labels gets nothing
 * @param {{ title: string, creatures: {name: string, state: string, count: number|null, entry: string|null}[] }[]} pages
 * @returns {{ maps: { spots: object[], tokens: object[] }[], matched: number, labels: number, rooms: string[], left: number }}
 *   spot {page, title, x, y, w, h}, token {page, name, entry, x, y} in cells. rooms: pages with creatures that no
 *   label places; left: tokens that found no room on their map
 */
export function placeOnMaps(maps, pages) {
  const usable = maps.map((m) => !!(m.grid && m.labels?.length));
  const match = matchLabels(maps.map((m, i) => ({ chapter: null, labels: usable[i] ? m.labels : [] })), [{ rooms: pages.map((p) => ({ name: p.title })) }]);
  const out = maps.map(() => ({ spots: [], tokens: [] }));
  const taken = maps.map(() => new Set());
  const first = new Map();
  for (const x of match.matches) {
    const m = maps[x.map], l = m.labels[x.label];
    const { cols, rows } = cellsOf(m.grid, m.width, m.height);
    const c = cellOf(m.grid, l, cols, rows);
    if (out[x.map].spots.length < MAX_SPOTS) {
      out[x.map].spots.push({ page: x.room, title: pages[x.room].title.slice(0, 120), x: c.col, y: c.row, w: 1, h: 1 });
      taken[x.map].add(`${c.col},${c.row}`);
    }
    if (!first.has(x.room)) first.set(x.room, { map: x.map, cell: c, cols, rows });
  }
  let left = 0;
  const rooms = [];
  pages.forEach((p, i) => {
    const who = (p.creatures ?? []).filter((c) => PRESENT.has(c.state) && Number.isInteger(c.count) && c.count > 0);
    if (!who.length) return;
    const at = first.get(i);
    if (!at) { rooms.push(p.title); return; }
    for (const c of who) {
      for (let n = 0; n < c.count; n++) {
        const cell = out[at.map].tokens.length < MAX_TOKENS ? nearestFree(at.cell, at.cols, at.rows, taken[at.map]) : null;
        if (!cell) { left++; continue; }
        taken[at.map].add(`${cell.col},${cell.row}`);
        out[at.map].tokens.push({ page: i, name: c.name.slice(0, 80), entry: c.entry ?? null, x: cell.col, y: cell.row });
      }
    }
  });
  return { maps: out, matched: new Set(match.matches.map((x) => x.room)).size, labels: match.matches.length + match.labels.length, rooms, left };
}
