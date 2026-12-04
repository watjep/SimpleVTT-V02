// AI import: the size Claude sees a picture at, so positions it gives can be turned back into the picture's own pixels.
// The method and limits are the documented ones for high-resolution models (Claude 4.7 and later), checked 2026-11-29:
// https://platform.claude.com/docs/en/build-with-claude/vision-coordinates
// Claude also pads pictures on the right and bottom, which moves nothing, so the padding is never counted here.

const PATCH = 28;
/** The most Claude takes without resizing: the padded side in pixels, and visual tokens (28 × 28 patches). */
export const FULL_FIT = { maxEdge: 2576, maxTokens: 4784 };
/** A small copy, to tell which pictures are maps. Below every limit, even with more than 20 pictures in a request. */
export const SMALL_FIT = { maxEdge: 784, maxTokens: 784 };

/** How many visual tokens a picture uses. */
export const imageTokens = (width, height) => Math.ceil(width / PATCH) * Math.ceil(height / PATCH);

/** Whether Claude takes a picture of this size as it is. */
export const fitsWithin = (width, height, { maxEdge, maxTokens } = FULL_FIT) =>
  Math.ceil(width / PATCH) * PATCH <= maxEdge && Math.ceil(height / PATCH) * PATCH <= maxEdge && imageTokens(width, height) <= maxTokens;

/** Rounds halves to the even number, as Claude's own resizing does (Math.round would round them up). */
function roundTiesToEven(value) {
  const floor = Math.floor(value);
  if (value - floor !== 0.5) return Math.round(value);
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * The size to make a picture before sending it: the largest of the same shape that fits, or its own size.
 * @returns {{ width: number, height: number }}
 */
export function resizedSize(width, height, fit = FULL_FIT) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error('A picture needs a width and a height.');
  if (fitsWithin(width, height, fit)) return { width, height };
  if (height > width) {
    const turned = resizedSize(height, width, fit);
    return { width: turned.height, height: turned.width };
  }
  const aspect = width / height;
  const short = (long) => Math.max(roundTiesToEven(long / aspect), 1);
  let lo = 1, hi = width; // lo always fits; hi never does
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fitsWithin(mid, short(mid), fit)) lo = mid; else hi = mid;
  }
  return { width: lo, height: short(lo) };
}

/** An enlarged copy must be at least this much bigger to be worth a second call. */
const WORTH_ENLARGING = 1.25;
/**
 * The size of the enlarged copy of a small map, whose labels are easier to place on it. It is double the map's size at
 * most, and never past what Claude takes without resizing it. The grid must still be read from the map at its own size:
 * in the second trial, Claude gave square sizes about a third too small for enlarged maps.
 * @returns {{ width: number, height: number }|null} null when the map is too big to be worth enlarging
 */
export function largeSize(width, height) {
  if (!fitsWithin(width, height)) return null;
  const size = resizedSize(width * 2, height * 2);
  return size.width >= width * WORTH_ENLARGING && size.height >= height * WORTH_ENLARGING ? size : null;
}

/**
 * A position in a resized picture as a position in the original. The two sides are scaled separately, because
 * rounding makes their scales differ slightly.
 * @param {{ x: number, y: number }} p
 * @param {{ width: number, height: number }} resized
 * @param {{ width: number, height: number }} original
 */
export const toOriginal = (p, resized, original) => ({ x: (p.x * original.width) / resized.width, y: (p.y * original.height) / resized.height });
