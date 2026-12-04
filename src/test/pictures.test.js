// Import text: pictures and maps. Which pictures are offered and paired, what Claude is asked about maps and how
// its answer is checked, where hot spots and tokens go, and the server routes (with a stand-in for Claude).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { createApp } from '../server/app.js';
import { pairPictures, mapWarning, placeOnMaps, nameFromStem, stemOf, nearestFree } from '../shared/import-pictures.js';
import { checkMapAnswer, mapContent, mapSchema, checkMapSizes, MAX_MAPS } from '../shared/map-read.js';
import { blocksFromText, plainPages } from '../shared/text-import.js';

const RS = 'dnd5e-srd-5.2';

/** A real PNG of one colour. */
function png(width, height) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 200)]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

test('pictures: names, pairs of GM and Player versions, small ones left out', () => {
  assert.equal(stemOf('https://x.test/maps/5.9-Marsh-Den-player.png?v=2'), '5.9-marsh-den-player');
  assert.equal(nameFromStem('5.9-marsh-den-player'), 'Marsh Den');
  const items = pairPictures([
    { src: 'https://x.test/a/cave.jpg', width: 2000, height: 1500, block: 3 },
    { src: 'https://x.test/a/cave-player.jpg', width: 2000, height: 1500, block: 3 },
    { src: 'https://x.test/a/icon.png', width: 64, height: 64, block: 4 },
    { src: 'https://x.test/a/portrait.png', width: 600, height: 800, alt: 'Captain Vex', block: 5 },
    { src: 'https://x.test/a/tower.png', width: 1400, height: 1400, block: 6 },
    { src: 'https://x.test/a/tower-big.png', alt: 'View Player Version', player: true, width: 1200, height: 1200, block: 6 },
    { src: 'https://x.test/a/cave.jpg', width: 2000, height: 1500, block: 9 },
  ]);
  assert.deepEqual(items.map((x) => [x.name, x.choice, !!x.player]), [['Cave', 'map', true], ['Captain Vex', 'asset', false], ['Tower', 'map', true]]);
  assert.equal(mapWarning(items[0]), null);
  assert.match(mapWarning(items[2]), /differ in size/);
  assert.match(mapWarning({ ...items[1], choice: 'map' }), /No Player version/);
  assert.equal(mapWarning(items[1]), null, 'a picture that is not a map needs no warning');
});

test('hot spots on matched labels; tokens for the creatures there, near the first label', () => {
  const grid = { size: 100, offsetX: 0, offsetY: 0 };
  const pages = [
    { title: '1. Gate', creatures: [{ name: 'goblin', state: 'there', count: 2, entry: 'sb0' }, { name: 'ghost', state: 'mentioned', count: 1, entry: null }] },
    { title: '2. Hall', creatures: [{ name: 'ogre', state: 'later', count: 1, entry: null }] },
    { title: '3. Pit', creatures: [{ name: 'rat', state: 'hiding', count: 3, entry: null }] },
  ];
  const maps = [
    { grid, width: 1000, height: 800, labels: [{ text: '1', x: 150, y: 150 }, { text: '2', x: 450, y: 150 }, { text: 'N', x: 900, y: 50 }, { text: '1', x: 950, y: 750 }] },
    { grid: null, width: 500, height: 500, labels: [{ text: '3', x: 10, y: 10 }] },
  ];
  const r = placeOnMaps(maps, pages);
  assert.deepEqual(r.maps[0].spots.map((s) => [s.page, s.x, s.y]), [[0, 1, 1], [1, 4, 1], [0, 9, 7]], 'every place a label is, top to bottom');
  assert.equal(r.maps[0].tokens.length, 2);
  for (const t of r.maps[0].tokens) {
    assert.equal(t.entry, 'sb0');
    assert.ok(Math.max(Math.abs(t.x - 1), Math.abs(t.y - 1)) === 1, 'next to the label, not on it');
  }
  assert.deepEqual(r.maps[1], { spots: [], tokens: [] }, 'a map without a grid gets nothing');
  assert.deepEqual(r.rooms, ['3. Pit']);
  assert.equal(r.matched, 2);
  assert.deepEqual(nearestFree({ col: 0, row: 0 }, 1, 1, new Set(['0,0'])), null);
});

test('map reading: the request, sizes that may be sent, and checks on the answer', () => {
  const sent = [{ name: 'Cave', width: 1200, height: 900, media: 'image/jpeg', data: 'AAAA' }, { name: 'Tower', width: 800, height: 800, media: 'image/png', data: 'BBBB' }];
  const content = mapContent(sent, ['1. Gate', '2. Hall']);
  assert.deepEqual(content.map((c) => c.type), ['text', 'image', 'text', 'image', 'text']);
  assert.match(content[4].text, /1\. Gate/);
  assert.ok(mapSchema().properties.maps);
  assert.equal(checkMapSizes(sent), null);
  assert.match(checkMapSizes([{ width: 5000, height: 4000 }]), /size/);
  assert.match(checkMapSizes(Array.from({ length: MAX_MAPS + 1 }, () => ({ width: 100, height: 100 }))), /At most/);
  const r = checkMapAnswer({ maps: [
    { map: 1, grid: { cellSize: 60, lineX: 10, lineY: 12 }, labels: [{ text: 'C1', x: 100, y: 100 }, { text: 'C2', x: 5000, y: 10 }, { text: 'A very long label indeed', x: 5, y: 5 }] },
    { map: 9, grid: null, labels: [] },
  ] }, sent);
  assert.deepEqual(r.maps[0].grid, { cellSize: 60, lineX: 10, lineY: 12 });
  assert.deepEqual(r.maps[0].labels, [{ text: 'C1', x: 100, y: 100 }]);
  assert.deepEqual(r.maps[1], { grid: null, labels: [] });
  assert.equal(r.flags.length, 2);
  const tiny = checkMapAnswer({ maps: [{ map: 1, grid: { cellSize: 400, lineX: 0, lineY: 0 }, labels: [] }] }, sent.slice(0, 1));
  assert.equal(tiny.maps[0].grid, null);
  assert.match(tiny.flags[0], /doesn't fit/);
});

// ---- Server ------------------------------------------------------------------------------------------

const dir = mkdtempSync(join(tmpdir(), 'vtt-pictures-'));
const servers = [];
after(async () => {
  for (const s of servers) { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
let calls = [];
const MAP_ANSWER = { maps: [{ map: 1, grid: { cellSize: 40, lineX: 0, lineY: 0 }, labels: [{ text: 'S1', x: 60, y: 60 }] }] };
const stand = (req) => { calls.push(req); return Promise.resolve({ content: [{ type: 'text', text: JSON.stringify(MAP_ANSWER) }], stop_reason: 'end_turn', usage: { input_tokens: 1500, output_tokens: 400 } }); };

async function start(name, ai) {
  const s = createApp({ dbPath: join(dir, `${name}.db`), assetDir: join(dir, name), log: () => {}, ai });
  await new Promise((r) => s.listen(0, r));
  servers.push(s);
  const base = `http://localhost:${s.address().port}`;
  let cookie = '';
  const call = async (method, path, body, raw = null) => {
    const res = await fetch(base + path, { method, headers: { Origin: base, Cookie: cookie, ...(body || raw ? { 'Content-Type': raw ? 'image/png' : 'application/json' } : {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const t = await res.text();
    return { status: res.status, body: t && res.headers.get('content-type')?.includes('json') ? JSON.parse(t) : t };
  };
  await call('POST', '/api/register', { username: 'Gina', password: 'password1' });
  await call('POST', '/api/games', { room: 'Shrine', password: 'frog', ruleSetId: RS });
  return call;
}

test('reading maps: confirm first, pictures must be what they say, answer checked', async () => {
  calls = [];
  const call = await start('maps', { send: stand, monthlyUsd: '10' });
  const picture = png(400, 300).toString('base64');
  const maps = [{ name: 'Shrine', width: 400, height: 300, media: 'image/png', data: picture }];
  const titles = ['S1. Reed Pool'];
  const est = (await call('POST', '/api/import/ai/maps/estimate', { maps: [{ name: 'Shrine', width: 400, height: 300 }], titles })).body;
  assert.ok(est.max >= est.estimate && est.estimate > 0, JSON.stringify(est));
  assert.equal(calls.length, 0);
  assert.equal((await call('POST', '/api/import/ai/maps', { maps, titles, confirmed: est.max - 1 })).body.code, 'over');
  assert.equal((await call('POST', '/api/import/ai/maps', { maps: [{ ...maps[0], width: 401 }], titles, confirmed: est.max * 2 })).status, 400, 'the size given must be the picture\'s');
  assert.equal((await call('POST', '/api/import/ai/maps', { maps: [{ ...maps[0], media: 'image/jpeg' }], titles, confirmed: est.max * 2 })).status, 400);
  assert.equal(calls.length, 0);
  const r = await call('POST', '/api/import/ai/maps', { maps, titles, confirmed: est.max });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].messages[0].content.map((c) => c.type), ['text', 'image', 'text']);
  assert.equal(calls[0].output_config.format.type, 'json_schema');
  assert.ok(!calls[0].tools, 'Claude gets no tools');
  assert.deepEqual(r.body.maps, MAP_ANSWER.maps.map(({ grid, labels }) => ({ grid, labels })));
  assert.ok(r.body.cost > 0);
});

test('Create stores maps with hot spots that open pages and hidden tokens; pictures elsewhere are refused', async () => {
  const call = await start('create', { apiKey: '' });
  const { rootId } = (await call('GET', '/api/library/tree')).body;
  const folder = (await call('POST', '/api/library/folders', { parent: rootId, name: 'Import: Shrine' })).body.id;
  const asset = (await call('POST', `/api/assets?folder=${folder}&name=shrine.png`, null, png(400, 300))).body;
  assert.ok(asset.id, JSON.stringify(asset));
  const blocks = blocksFromText('# The Shrine\n\nA quiet place.\n\n## S1. Reed Pool\n\nTwo wolves drink here.');
  const pages = plainPages(blocks);
  const made = await call('POST', '/api/import/text', {
    ruleSetId: RS, name: 'Shrine', blocks, pages,
    entries: [{ key: 'sb0', kind: 'monster', data: { name: 'Pool Wolf' } }],
    maps: [{ name: 'Shrine', player: asset.id, gm: null, grid: { size: 40, offsetX: 0, offsetY: 0, feet: 5 },
      spots: [{ page: 1, title: 'S1. Reed Pool', x: 1, y: 1 }],
      tokens: [{ page: 1, name: 'wolf', entry: 'sb0', x: 2, y: 1 }, { page: 1, name: 'wolf', entry: null, x: 2, y: 2 }] }],
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual(made.body.counts, { story: 2, entries: 1, maps: 1, hotspots: 1, tokens: 2 });
  const m = (await call('GET', `/api/modules/${made.body.module.id}`)).body.data;
  const [map] = m.maps;
  assert.equal(map.player, asset.id);
  assert.equal(map.grid.size, 40);
  assert.equal(map.hotspots[0].story, m.story[1].id, 'the hot spot opens the room\'s page');
  assert.equal(map.hotspots[0].players, false);
  assert.ok(map.tokens.every((t) => t.hidden), 'creature tokens start hidden');
  assert.equal(map.tokens[0].entry.kind, 'monster');
  assert.equal(map.tokens[1].entry, null);
  // A map may only use pictures its maker can see.
  const bad = await call('POST', '/api/import/text', { ruleSetId: RS, name: 'X', blocks, pages, maps: [{ name: 'X', player: 99999 }] });
  assert.equal(bad.status, 404);
  // Pictures on this machine's own addresses are never fetched.
  assert.equal((await call('POST', '/api/import/picture', { url: 'http://127.0.0.1:1/map.png' })).status, 400);
});
