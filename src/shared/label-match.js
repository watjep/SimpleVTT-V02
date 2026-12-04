// AI import: matching the labels on maps to rooms, by the code at the start of each room's heading
// ("C1. Pool" and "Area 13: Crypt" are C1 and 13). Pure functions, ported unchanged from V01.

const WORD = '(?:area|room|location|chamber|encounter|site)';
// A code is a number with up to two letters before it and one after ("13", "C1", "12a"), or a letter on its own.
const CODE = '(?:[A-Z]{1,2}[ -]?)?\\d{1,3}[a-z]?';
// After a code comes the end, a space or punctuation, but never more of a word or number ("3rd", "1.5", "20-foot").
const END = '(?![A-Za-z0-9]|[.,]\\d|[-\\u2013\\u2014][A-Za-z0-9])';
const HEADING = new RegExp(`^\\W*(?:${WORD}\\s+)?(${CODE})${END}`, 'i');
// A letter on its own could be the word "A" or "I", so it needs "Area" (or such) before it, or punctuation after it.
const LETTER = new RegExp(`^\\W*(?:${WORD}\\s+([A-Z])(?![A-Za-z0-9'\\u2019])|([A-Z])(?=[.:)]))`, 'i');
const LABEL = new RegExp(`^(?:${WORD}\\s+)?(${CODE}|[A-Z])$`, 'i');

const tidy = (s) => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
const norm = (code) => code.replace(/[ -]/g, '').toUpperCase();

/** The label a room's heading gives it ("Area 13: Crypt" → "13"), or null when it has none. */
export function roomLabel(heading) {
  const h = tidy(heading);
  const m = HEADING.exec(h);
  if (m) return norm(m[1]);
  const l = LETTER.exec(h);
  return l ? norm(l[1] ?? l[2]) : null;
}
/** A label as printed on a map, ready to compare (" c1. " → "C1"), or null when it isn't a room label. */
export function mapLabel(text) {
  const m = LABEL.exec(tidy(text).replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''));
  return m ? norm(m[1]) : null;
}

/**
 * Matches the labels on every map to rooms. A map with a chapter can only match that chapter's rooms; one without can
 * match any room, because a map of a whole dungeon often covers several chapters. Either way, a label only matches when
 * exactly one of those rooms has it. It may be on the maps several times, and every place matches the same room.
 * @param {{ chapter: number|null, labels: { text: string, x: number, y: number }[] }[]} maps in order; their labels'
 *   positions are only compared with others on the same map
 * @param {{ rooms: { name: string|null }[] }[]} chapters
 * @returns {{ matches: { map: number, label: number, chapter: number, room: number, repeated: boolean }[],
 *   labels: { map: number, label: number }[], rooms: { chapter: number, room: number }[] }}
 *   indexes into those lists. matches: by map, then from top to bottom and left to right, so a room's first match is
 *   where its tokens go; labels and rooms: those without a match
 */
export function matchLabels(maps, chapters) {
  const rooms = chapters.flatMap((c, chapter) => c.rooms.map((r, room) => ({ chapter, room, code: r.name === null ? null : roomLabel(r.name) })));
  const matches = [], labels = [];
  maps.forEach((m, map) => m.labels.forEach((l, label) => {
    const code = mapLabel(l.text);
    const found = code === null ? [] : rooms.filter((r) => r.code === code && (m.chapter === null || r.chapter === m.chapter));
    if (found.length === 1) matches.push({ map, label, chapter: found[0].chapter, room: found[0].room });
    else labels.push({ map, label });
  }));
  const at = (m) => maps[m.map].labels[m.label];
  matches.sort((a, b) => a.map - b.map || at(a).y - at(b).y || at(a).x - at(b).x || a.label - b.label);
  const key = (r) => `${r.chapter}/${r.room}`;
  const times = new Map();
  for (const m of matches) times.set(key(m), (times.get(key(m)) ?? 0) + 1);
  return {
    matches: matches.map((m) => ({ ...m, repeated: times.get(key(m)) > 1 })),
    labels,
    rooms: rooms.filter((r) => !times.has(key(r))).map(({ chapter, room }) => ({ chapter, room })),
  };
}
