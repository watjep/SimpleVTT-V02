import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

const dir = mkdtempSync(join(tmpdir(), 'vtt-'));
let server, base;
const RS = 'dnd5e-srd-5.2';
const PNG = readFileSync(new URL('../../artifacts/5.9-croaker-cave-player.png', import.meta.url));

before(async () => {
  server = createApp({ dbPath: join(dir, 'vtt.db'), assetDir: join(dir, 'assets'), log: () => {} });
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A signed-in client with its own cookie. */
function client() {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const raw = body instanceof Uint8Array;
    const res = await fetch(base + path, {
      method,
      headers: { Origin: base, Cookie: cookie, ...(body && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? (raw ? body : JSON.stringify(body)) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    return { status: res.status, body: text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
  return { call, get cookie() { return cookie; } };
}

const gm = client();
const player = client();
let gameId, folderId, assetId, charId, playerCharId, moduleId;

test('accounts and games', async () => {
  assert.equal((await gm.call('POST', '/api/register', { username: 'Gemma', password: 'password1' })).status, 201);
  assert.equal((await player.call('POST', '/api/register', { username: 'Pat', password: 'password2' })).status, 201);
  assert.equal((await gm.call('POST', '/api/register', { username: 'gemma', password: 'password1' })).status, 409);
  const g = await gm.call('POST', '/api/games', { room: 'Croaker Cave', password: 'frog', ruleSetId: RS });
  assert.equal(g.status, 201);
  gameId = g.body.id;
  assert.equal((await player.call('POST', '/api/games/join', { room: 'Croaker Cave', password: 'nope' })).status, 401);
  const j = await player.call('POST', '/api/games/join', { room: 'croaker cave', password: 'frog' });
  assert.equal(j.body.games[0].role, 'player');
  const me = await gm.call('GET', '/api/me');
  assert.equal(me.body.user.gm, true);
});

test('cross-site writes are refused', async () => {
  const res = await fetch(`${base}/api/games`, { method: 'POST', headers: { Origin: 'http://evil.example', Cookie: gm.cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 403);
});

test('asset library: folders, upload, Open to Players', async () => {
  const tree = await gm.call('GET', '/api/library/tree');
  // A new library starts with Maps, Tokens, Handouts and Others.
  assert.deepEqual(tree.body.folders.filter((x) => x.parentId === tree.body.rootId).map((x) => x.name), ['Handouts', 'Maps', 'Others', 'Tokens']);
  assert.equal((await gm.call('POST', '/api/library/folders', { parent: tree.body.rootId, name: 'maps' })).status, 409);
  const f = await gm.call('POST', '/api/library/folders', { parent: tree.body.rootId, name: 'Cave maps' });
  folderId = f.body.id;
  const up = await gm.call('POST', `/api/assets?folder=${folderId}&name=croaker.png`, new Uint8Array(PNG), { 'Content-Type': 'image/png' });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal(up.body.width, 2550);
  assetId = up.body.id;
  const bad = await gm.call('POST', `/api/assets?folder=${folderId}&name=x.exe`, new Uint8Array([77, 90, 1, 2]), { 'Content-Type': 'application/octet-stream' });
  assert.equal(bad.status, 415);
  // Players see nothing until the folder is open.
  assert.equal((await player.call('GET', `/api/assets/${assetId}/file`)).status, 404);
  assert.equal((await player.call('GET', '/api/library/tree')).body.folders.length, 0);
  await gm.call('POST', '/api/library/folders/players', { id: folderId, players: true });
  assert.equal((await player.call('GET', `/api/assets/${assetId}/file`)).status, 200);
  assert.equal((await player.call('POST', '/api/library/folders/players', { id: folderId, players: false })).status, 403);
  await gm.call('POST', '/api/library/folders/players', { id: folderId, players: false });
});

test('Data Sets are checked by the Rule Set and scoped by owner', async () => {
  const goblin = { name: 'Goblin', hp: 7, hitDice: '2d6', cr: '1/4' };
  assert.equal((await player.call('POST', `/api/datasets/${RS}/monster`, { data: goblin })).status, 403);
  const bad = await gm.call('POST', `/api/datasets/${RS}/monster`, { data: { ...goblin, hp: 40 } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /can't be rolled/);
  const m = await gm.call('POST', `/api/datasets/${RS}/monster`, { data: goblin });
  assert.equal(m.status, 201);
  assert.equal(m.body.title, 'Goblin');
  charId = m.body.id;
  const pc = await player.call('POST', `/api/datasets/${RS}/character`, { data: { name: 'HakuFighter' } });
  assert.equal(pc.status, 201);
  playerCharId = pc.body.id;
  assert.equal((await player.call('GET', `/api/datasets/${RS}/monster`)).body.entries.length, 0);
  assert.equal((await gm.call('GET', `/api/datasets/${RS}/character`)).body.entries.length, 1);
  const upd = await player.call('PUT', `/api/datasets/${RS}/entry/${playerCharId}`, { data: { name: 'Haku' }, version: 1 });
  assert.equal(upd.body.version, 2);
  assert.equal((await player.call('PUT', `/api/datasets/${RS}/entry/${playerCharId}`, { data: { name: 'Old' }, version: 1 })).status, 409);
});

test('Give to player: the GM hands a character to a Player of their game', async () => {
  const made = await gm.call('POST', `/api/datasets/${RS}/character`, { data: { name: 'Gift' } });
  const players = (await gm.call('GET', `/api/datasets/${RS}/players`)).body.players;
  const pat = players.find((x) => x.name === 'Pat');
  assert.deepEqual(pat.games, ['Croaker Cave']);
  assert.equal((await player.call('GET', `/api/datasets/${RS}/players`)).status, 403);
  assert.equal((await player.call('GET', `/api/datasets/${RS}/entry/${made.body.id}`)).status, 404);
  const given = await gm.call('PUT', `/api/datasets/${RS}/entry/${made.body.id}/owner`, { accountId: pat.id });
  assert.equal(given.status, 200);
  assert.equal(given.body.owner, 'Pat');
  assert.equal((await player.call('GET', `/api/datasets/${RS}/entry/${made.body.id}`)).body.title, 'Gift');
  assert.equal((await player.call('PUT', `/api/datasets/${RS}/entry/${made.body.id}/owner`, { accountId: pat.id })).status, 403);
  assert.equal((await gm.call('PUT', `/api/datasets/${RS}/entry/${made.body.id}/owner`, { accountId: 9999 })).status, 400);
  assert.equal((await gm.call('DELETE', `/api/datasets/${RS}/entry/${made.body.id}`)).status, 204);
});

test('modules are checked by the module format', async () => {
  const doc = {
    manifest: { name: 'Croaker Cave', ruleSet: { id: RS, version: '0.1.0' } },
    maps: [{ id: 'cave', name: 'Cave', player: assetId, gm: assetId, grid: { size: 50 },
      hotspots: [{ id: 'h1', x: 3, y: 3, w: 2, h: 2, title: 'Pool', text: 'Secret', players: false }],
      tokens: [{ id: 't1', name: '', entry: { kind: 'monster', id: charId }, x: 10, y: 5, hidden: true }] }],
    story: [{ id: 'intro', title: 'Intro', text: 'You smell frogs.' }],
  };
  assert.equal((await player.call('POST', '/api/modules', { data: doc })).status, 403);
  const bad = await gm.call('POST', '/api/modules', { data: { ...doc, maps: [{ ...doc.maps[0], grid: { size: 1 } }] } });
  assert.equal(bad.status, 400);
  const m = await gm.call('POST', '/api/modules', { data: doc });
  assert.equal(m.status, 201, JSON.stringify(m.body));
  moduleId = m.body.id;
  const s = await gm.call('PUT', `/api/modules/${moduleId}`, { data: { ...doc, manifest: { ...doc.manifest, name: 'Croaker Cave 2' } }, version: 1 });
  assert.equal(s.body.name, 'Croaker Cave 2');
});

/** Opens the table socket for a client and collects its messages. */
async function connect(c, game = gameId) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?game=${game}`, { headers: { Cookie: c.cookie, Origin: base } });
  const msgs = [];
  const waiters = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); msgs.push(m); waiters.splice(0).forEach((w) => w()); };
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const next = async (t) => {
    for (;;) {
      const i = msgs.findIndex((m) => m.t === t);
      if (i >= 0) return msgs.splice(i, 1)[0];
      await new Promise((r) => waiters.push(r));
    }
  };
  return { ws, next, send: (m) => ws.send(JSON.stringify(m)), msgs };
}

test('the table: maps, hidden tokens, moves, rolls', async () => {
  const g = await connect(gm);
  const p = await connect(player);
  assert.equal((await g.next('hello')).role, 'gm');
  assert.equal((await p.next('hello')).role, 'player');
  g.send({ t: 'showMap', moduleId, mapId: 'cave' });
  const gs = await g.next('state');
  const ps = await p.next('state');
  assert.equal(gs.tokens.length, 1);
  assert.equal(gs.tokens[0].name, 'Goblin');
  assert.equal(ps.tokens.length, 0, 'the hidden goblin is not sent to Players');
  assert.equal(ps.map.gm, null);
  assert.equal(ps.map.hotspots.length, 0);
  // Map images: the Player image for members, the GM image for the GM only.
  assert.equal((await player.call('GET', `/api/games/${gameId}/map/player`)).status, 200);
  assert.equal((await player.call('GET', `/api/games/${gameId}/map/gm`)).status, 404);
  // The player places and moves their own character; they can't move the goblin.
  p.send({ t: 'addToken', entryId: playerCharId, x: 2, y: 2 });
  const mine = (await p.next('state')).tokens.find((t) => t.mine);
  assert.equal(mine.name, 'Haku');
  p.send({ t: 'move', id: mine.id, x: 4, y: 3 });
  assert.equal((await p.next('state')).tokens.find((t) => t.id === mine.id).x, 4);
  p.send({ t: 'move', id: gs.tokens[0].id, x: 0, y: 0 });
  assert.match((await p.next('error')).message, /gone/);
  // Rolls: a Rule Set roll for a token's entry, and a free formula; secret GM rolls stay with the GM.
  p.send({ t: 'roll', roll: 'abilityCheck', token: mine.id, params: { ability: 'str', mode: 'advantage' } });
  const r = (await g.next('roll')).roll;
  assert.equal(r.label, 'Haku: Ability check (Strength, Advantage)');
  assert.equal(r.dice, '2d20kh1 - 1', 'a new character starts at 8 in every score, before point buy');
  await p.next('roll');
  g.send({ t: 'roll', formula: '2d6 + 3', secret: true });
  const sr = (await g.next('roll')).roll;
  assert.ok(sr.total >= 5 && sr.total <= 15);
  g.send({ t: 'roll', formula: 'mod(18)' });
  assert.equal((await g.next('roll')).roll.total, 4);
  assert.ok(!p.msgs.some((m) => m.t === 'roll' && m.roll.secret), 'Players never get the secret roll');
  g.ws.close(); p.ws.close();
});

test('the table: token state and Rule Set actions', async () => {
  // A weapon is a shared catalog entry: the GM makes it, the player can read it and pick it for their character.
  const sword = await gm.call('POST', `/api/datasets/${RS}/weapon`, { data: { name: 'Longsword', category: 'martial', type: 'melee', damage: '1d8', damageType: 'slashing' } });
  assert.equal(sword.status, 201, JSON.stringify(sword.body));
  assert.equal((await player.call('GET', `/api/datasets/${RS}/weapon`)).body.entries.length, 1);
  assert.equal((await player.call('PUT', `/api/datasets/${RS}/entry/${sword.body.id}`, { data: { name: 'Mine' } })).status, 404);
  const pc = await player.call('PUT', `/api/datasets/${RS}/entry/${playerCharId}`, { data: { name: 'Haku', weapons: [{ weapon: sword.body.id }] }, version: 2 });
  assert.equal(pc.status, 200, JSON.stringify(pc.body));
  const withRefs = await player.call('GET', `/api/datasets/${RS}/entry/${playerCharId}?refs=1`);
  assert.equal(withRefs.body.refs[sword.body.id].title, 'Longsword');

  const g = await connect(gm);
  const p = await connect(player);
  try {
    const gs = await g.next('hello');
    const goblin = gs.tokens.find((t) => !t.mine && t.entry?.kind === 'monster');
    assert.equal(goblin.state.hp, 7);
    assert.equal(goblin.max.hp, 7);
    const mine = (await p.next('hello')).tokens.find((t) => t.mine);
    assert.equal(typeof mine.state.hp, 'number');
    // The GM shows the goblin; the player sees it but not its hit points.
    g.send({ t: 'edit', id: goblin.id, patch: { hidden: false } });
    const seen = (await p.next('state')).tokens.find((t) => t.id === goblin.id);
    assert.equal(seen.state, undefined);
    await g.next('state');
    // The player attacks it with the longsword they picked: the Rule Set rolls and says what happens to its HP.
    p.send({ t: 'act', action: 'attack', token: mine.id, target: goblin.id, params: { attack: 'Longsword', mode: 'normal' } });
    const roll = (await g.next('roll')).roll;
    assert.equal(roll.action, 'attack');
    assert.ok(roll.rolls.length >= 1);
    assert.match(roll.label + roll.rolls[0].label, /Longsword/, JSON.stringify(roll));
    const after = (await g.next('state')).tokens.find((t) => t.id === goblin.id);
    const dealt = roll.rolls.length > 1 ? roll.rolls[1].total : 0;
    assert.equal(after.state.hp, Math.max(0, 7 - dealt));
    // Players can't act for tokens that aren't theirs; a missing choice is refused.
    p.send({ t: 'act', action: 'heal', token: goblin.id, params: { amount: 3 } });
    assert.match((await p.next('error')).message, /your own/);
    p.send({ t: 'act', action: 'attack', token: mine.id, target: goblin.id, params: { attack: 'Spoon' } });
    assert.match((await p.next('error')).message, /Choose the attack/);
    // Healing never goes past the cap; damage types go through the Rule Set's resistances.
    g.send({ t: 'act', action: 'heal', token: goblin.id, params: { amount: 100 } });
    assert.equal((await g.next('state')).tokens.find((t) => t.id === goblin.id).state.hp, 7);
    g.send({ t: 'act', action: 'takeDamage', token: goblin.id, params: { amount: 5, damageType: 'fire' } });
    assert.equal((await g.next('state')).tokens.find((t) => t.id === goblin.id).state.hp, 2);
    // The GM or the owner sets state directly; the GM can start again from the sheet.
    p.send({ t: 'setState', id: mine.id, set: { conditions: ['poisoned'] } });
    // The player may still have states from the GM's actions queued: wait for the one with the change.
    for (let st; !(st = (await p.next('state')).tokens.find((t) => t.id === mine.id).state).conditions.length;);
    p.send({ t: 'setState', id: goblin.id, set: { hp: 99 } });
    assert.ok(await p.next('error'));
    g.msgs.length = 0;
    g.send({ t: 'resetState', id: goblin.id });
    for (let st; (st = (await g.next('state')).tokens.find((t) => t.id === goblin.id).state).hp !== 7;);
    // Spells: a cantrip needs no slot; a level 1 spell needs a slot this fighter doesn't have.
    const bolt = await gm.call('POST', `/api/datasets/${RS}/spell`, { data: { name: 'Fire Bolt', level: 0, school: 'evocation', attack: 'ranged', damage: [{ dice: '1d10', type: 'fire' }] } });
    const cure = await gm.call('POST', `/api/datasets/${RS}/spell`, { data: { name: 'Cure Wounds', level: 1, school: 'abjuration', healing: '2d8', upcast: '2d8' } });
    assert.equal(cure.status, 201, JSON.stringify(cure.body));
    const sheet = await player.call('PUT', `/api/datasets/${RS}/entry/${playerCharId}`, { data: { name: 'Haku', weapons: [{ weapon: sword.body.id }], spellcastingAbility: 'wis', spells: [{ spell: bolt.body.id }, { spell: cure.body.id }] }, version: 3 });
    assert.equal(sheet.status, 200, JSON.stringify(sheet.body));
    p.send({ t: 'act', action: 'cast', token: mine.id, target: goblin.id, params: { spell: 'Fire Bolt' } });
    const cast = (await g.next('roll')).roll;
    assert.equal(cast.action, 'cast');
    assert.match(cast.label, /Haku casts Fire Bolt on Goblin/);
    p.send({ t: 'act', action: 'cast', token: mine.id, target: mine.id, params: { spell: 'Cure Wounds' } });
    assert.match((await p.next('error')).message, /no level 1 spell slots/);
    // Conditions and effects: Haku is poisoned (above), so attacks with Disadvantage. The goblin gets a 10 ft.
    // aura that blesses everyone near it; everyone sees its marker and aura, and the aura reaches Haku once close.
    const bless = await gm.call('POST', `/api/datasets/${RS}/effect`, { data: { name: 'Battle Hymn', color: '#ffd54f', rounds: 2, aura: 10, affects: 'all', mods: [{ on: 'attack', bonus: '1d4' }] } });
    assert.equal(bless.status, 201, JSON.stringify(bless.body));
    g.send({ t: 'setState', id: goblin.id, set: { effects: [{ id: bless.body.id, name: 'Battle Hymn', color: '#ffd54f', rounds: 2, aura: 10, affects: 'all', mods: [{ on: 'attack', bonus: '1d4' }] }] } });
    let seenByPlayer;
    while (!(seenByPlayer = (await p.next('state')).tokens.find((t) => t.id === goblin.id)).auras?.length);
    assert.equal(seenByPlayer.state, undefined);
    assert.deepEqual(seenByPlayer.auras.map((x) => x.radius), [10]);
    assert.ok(seenByPlayer.marks.some((m) => m.name === 'Battle Hymn'));
    p.send({ t: 'act', action: 'attack', token: mine.id, target: goblin.id, params: { attack: 'Longsword' } });
    const far = (await g.next('roll')).roll;
    assert.match(far.rolls[0].dice, /^2d20kl1/, 'poisoned: Disadvantage');
    assert.doesNotMatch(far.rolls[0].dice, /1d4/, 'out of the aura');
    p.send({ t: 'move', id: mine.id, x: goblin.x - 1, y: goblin.y });
    await p.next('state');
    p.send({ t: 'act', action: 'attack', token: mine.id, target: goblin.id, params: { attack: 'Longsword' } });
    assert.match((await g.next('roll')).roll.rolls[0].dice, /1d4/, 'in the aura');
    // Ending rounds counts the effect down and ends it.
    g.send({ t: 'endRound' });
    await g.next('roll');
    g.send({ t: 'endRound' });
    assert.match((await g.next('roll')).roll.label, /Ended: Battle Hymn on Goblin/);
    for (let st; (st = (await g.next('state')).tokens.find((t) => t.id === goblin.id).state).effects.length;);
    g.send({ t: 'endRound' });
    p.send({ t: 'endRound' });
    assert.match((await p.next('error')).message, /Only the GM/);
  } finally { g.ws.close(); p.ws.close(); }
});

test('the table: fights, turns, movement and the clock', async () => {
  const g = await connect(gm);
  const p = await connect(player);
  try {
    const hello = await g.next('hello');
    const ph = await p.next('hello');
    const t0 = hello.clock; // 08:00 on day 1, plus the rounds the GM ended in the test above
    assert.equal(t0 % 6, 0);
    const mine = ph.tokens.find((t) => t.mine);
    const goblin = hello.tokens.find((t) => t.entry?.kind === 'monster');
    const fightOf = async (c, pred = () => true) => { for (;;) { const m = await c.next('state'); if (m.fight !== undefined && pred(m)) return m; } };
    // The GM starts a fight: the goblin rolls at once, Haku waits for the player.
    g.send({ t: 'startFight' });
    assert.match((await g.next('roll')).roll.label, /A fight begins/);
    let st = await fightOf(p, (m) => m.fight);
    assert.equal(st.fight.round, 1);
    assert.deepEqual(st.fight.order.map((o) => o.id).sort(), [goblin.id, mine.id].sort());
    assert.equal(st.fight.order.find((o) => o.id === mine.id).init, null);
    assert.equal(st.fight.active, goblin.id);
    assert.ok(st.tokens.find((t) => t.id === goblin.id).active);
    p.send({ t: 'move', id: mine.id, x: mine.x, y: mine.y + 1 });
    assert.match((await p.next('error')).message, /Wait for Haku's turn/);
    p.send({ t: 'nextTurn' });
    assert.match((await p.next('error')).message, /isn't your turn/);
    p.send({ t: 'rollInitiative', id: mine.id });
    assert.match((await p.next('roll')).roll.label, /Initiative/);
    st = await fightOf(p, (m) => m.fight?.order.every((o) => o.init != null));
    // Turns go round until it is Haku's.
    const turn = async () => { const was = st.fight.active; g.send({ t: 'nextTurn' }); st = await fightOf(p, (m) => m.fight.active !== was); };
    while (st.fight.active !== mine.id) await turn();
    p.send({ t: 'move', id: mine.id, x: mine.x, y: mine.y + 4 });
    st = await fightOf(p, (m) => m.fight.order.find((o) => o.id === mine.id).moved === 20);
    p.send({ t: 'move', id: mine.id, x: mine.x, y: mine.y + 7 });
    assert.match((await p.next('error')).message, /can move 10 more ft\. this turn/);
    // The round ends after the last token: the clock moves on 6 seconds.
    const round = st.fight.round;
    while (st.fight.round === round) await turn();
    assert.ok(st.fight.round > round);
    const rounds = st.fight.round - 1; // each new round moves the clock on 6 seconds
    assert.equal(st.clock, t0 + 6 * rounds);
    g.send({ t: 'endFight' });
    st = await fightOf(p, (m) => m.fight === null);
    assert.ok(!st.tokens.some((t) => t.active));
    // The GM moves the clock on; Players can't.
    g.send({ t: 'advanceClock', seconds: 3600 });
    for (let r; !/Time passes: 1 h\./.test((r = (await g.next('roll')).roll).label););
    st = await fightOf(p, (m) => m.clock === t0 + 6 * rounds + 3600);
    p.send({ t: 'advanceClock', seconds: 60 });
    assert.match((await p.next('error')).message, /Only the GM/);
  } finally { g.ws.close(); p.ws.close(); }
});

test('the table: GM requests and handouts', async () => {
  const g = await connect(gm);
  const p = await connect(player);
  try {
    const hello = await g.next('hello');
    const ph = await p.next('hello');
    const mine = ph.tokens.find((t) => t.mine);
    const goblin = hello.tokens.find((t) => t.entry?.kind === 'monster');
    const stateOf = async (c, pred) => { for (;;) { const m = await c.next('state'); if (pred(m)) return m; } };
    // Players can't ask; the GM hides the goblin and asks both tokens for a Dexterity save against a secret DC.
    g.send({ t: 'edit', id: goblin.id, patch: { hidden: true } });
    await stateOf(p, (m) => !m.tokens.some((t) => t.id === goblin.id));
    p.send({ t: 'request', roll: 'savingThrow', targets: [mine.id] });
    assert.match((await p.next('error')).message, /Only the GM/);
    g.send({ t: 'request', roll: 'savingThrow', params: { ability: 'dex' }, dc: 12, secretDc: true, text: 'The floor gives way', targets: [mine.id, goblin.id] });
    assert.match((await p.next('roll')).roll.label, /The GM asks for Saving throw \(Dexterity\) from Haku: The floor gives way\./);
    let ps = await stateOf(p, (m) => m.request);
    assert.equal(ps.request.dc, null, 'Players never see a secret DC');
    assert.deepEqual(ps.request.targets.map((x) => x.id), [mine.id], 'nor the hidden goblin');
    assert.ok(ps.request.targets[0].canRoll);
    const gs = await stateOf(g, (m) => m.request);
    assert.equal(gs.request.dc, 12);
    assert.ok(gs.request.targets.find((x) => x.id === goblin.id).canRoll);
    assert.ok(!gs.request.targets.find((x) => x.id === mine.id).canRoll, 'the player is here to roll for Haku');
    // The player rolls Haku's save with advantage; the GM's ability stays fixed.
    p.send({ t: 'answerRequest', token: goblin.id });
    assert.match((await p.next('error')).message, /gone|own tokens/);
    p.send({ t: 'answerRequest', token: mine.id, params: { ability: 'str', mode: 'advantage' } });
    const r = (await p.next('roll')).roll;
    assert.equal(r.label, 'Haku: Saving throw (Dexterity, Advantage)');
    ps = await stateOf(p, (m) => m.request?.targets[0].done);
    assert.equal(ps.request.targets[0].ok, null, 'the outcome of a secret DC stays with the GM');
    p.send({ t: 'answerRequest', token: mine.id });
    assert.match((await p.next('error')).message, /rolled already/);
    g.send({ t: 'rollRest' });
    for (let m; !/succeeded/.test((m = (await g.next('roll')).roll).label););
    const done = await stateOf(g, (m) => m.request?.targets.every((x) => x.done));
    assert.ok(done.request.targets.every((x) => typeof x.ok === 'boolean'));
    assert.ok(!p.msgs.some((m) => m.t === 'roll' && /secret DC|succeeded/.test(m.roll.label)), 'secret rows stay with the GM');
    g.send({ t: 'closeRequest' });
    await stateOf(p, (m) => m.request === null);
    // Handouts: a story page and a file from a folder Players can't open.
    g.send({ t: 'share', page: { moduleId, pageId: 'intro' } });
    ps = await stateOf(p, (m) => m.handouts?.length === 1);
    assert.deepEqual(ps.handouts[0], { id: ps.handouts[0].id, kind: 'page', title: 'Intro', text: 'You smell frogs.' });
    p.send({ t: 'share', asset: assetId });
    assert.match((await p.next('error')).message, /Only the GM/);
    assert.equal((await player.call('GET', `/api/assets/${assetId}/file`)).status, 404);
    g.send({ t: 'share', asset: assetId, title: 'The cave' });
    ps = await stateOf(p, (m) => m.handouts?.length === 2);
    const file = ps.handouts[1];
    assert.equal(file.title, 'The cave');
    assert.equal(file.assetKind, 'image');
    assert.equal((await player.call('GET', file.url)).status, 200);
    assert.equal((await player.call('GET', `/api/games/${gameId}/handout/nope`)).status, 404);
    g.send({ t: 'unshare', id: file.id });
    await stateOf(p, (m) => m.handouts?.length === 1);
    assert.equal((await player.call('GET', file.url)).status, 404);
  } finally { g.ws.close(); p.ws.close(); }
});

test('the table: fog of war', async () => {
  const g = await connect(gm);
  const p = await connect(player);
  try {
    const hello = await g.next('hello');
    const ph = await p.next('hello');
    const mine = ph.tokens.find((t) => t.mine);
    const goblin = hello.tokens.find((t) => t.entry?.kind === 'monster');
    const stateOf = async (c, pred) => { for (;;) { const m = await c.next('state'); if (pred(m)) return m; } };
    // The goblin and the hot spot show to Players until fog goes on.
    g.send({ t: 'edit', id: goblin.id, patch: { hidden: false } });
    g.send({ t: 'fog', on: true });
    let ps = await stateOf(p, (m) => m.fog.on);
    assert.deepEqual(ps.fog.cells, []);
    assert.ok(!ps.tokens.some((t) => t.id === goblin.id), 'the goblin is under the fog');
    assert.ok(ps.tokens.some((t) => t.id === mine.id), 'a Player always sees their own token');
    p.send({ t: 'fogArea', rect: { x: 0, y: 0, w: 5, h: 5 } });
    assert.match((await p.next('error')).message, /Only the GM/);
    // Revealing one cell of the goblin's shows it; covering it again hides it.
    g.send({ t: 'fogArea', rect: { x: goblin.x, y: goblin.y, w: 2, h: 1 } });
    ps = await stateOf(p, (m) => m.tokens.some((t) => t.id === goblin.id));
    assert.deepEqual(ps.fog.cells.sort(), [`${goblin.x},${goblin.y}`, `${goblin.x + 1},${goblin.y}`].sort());
    g.send({ t: 'fogArea', rect: { x: goblin.x, y: goblin.y, w: 1, h: 1 }, hide: true });
    ps = await stateOf(p, (m) => m.fog.cells.length === 1);
    assert.ok(!ps.tokens.some((t) => t.id === goblin.id));
    // A hot spot reveals its area at once.
    const gs = await stateOf(g, (m) => m.fog.cells.length === 1);
    const spot = gs.map.hotspots[0];
    g.send({ t: 'fogArea', hotspot: spot.id });
    ps = await stateOf(p, (m) => m.fog.cells.length === 1 + spot.w * spot.h);
    g.send({ t: 'fogArea', rect: { x: 0, y: 0, w: 401, h: 1 } });
    assert.match((await g.next('error')).message, /not an area/);
    g.send({ t: 'fogReset' });
    ps = await stateOf(p, (m) => m.fog.on && m.fog.cells.length === 0);
    g.send({ t: 'fog', on: false });
    ps = await stateOf(p, (m) => !m.fog.on);
    assert.ok(ps.tokens.some((t) => t.id === goblin.id));
  } finally { g.ws.close(); p.ws.close(); }
});

test('the table: walls, doors, light and vision', async () => {
  const g = await connect(gm);
  const p = await connect(player);
  try {
    await g.next('hello');
    const ph = await p.next('hello');
    const mine = ph.tokens.find((t) => t.mine);
    const stateOf = async (c, pred) => { for (;;) { const m = await c.next('state'); if (pred(m)) return m; } };
    // A dark map with a door between Haku and a goblin standing in a lantern's light.
    const mod = (await gm.call('GET', `/api/modules/${moduleId}`)).body;
    const wx = (mine.x + 2) * 50, gx = mine.x + 4;
    const walled = { id: 'walled', name: 'Walled', player: assetId, grid: { size: 50 }, dark: true,
      walls: [{ id: 'w1', x1: wx, y1: 0, x2: wx, y2: mine.y * 50 }, { id: 'door', x1: wx, y1: mine.y * 50, x2: wx, y2: (mine.y + 1) * 50, door: true },
        { id: 'w2', x1: wx, y1: (mine.y + 1) * 50, x2: wx, y2: 1650 }],
      lights: [{ id: 'lamp', x: gx * 50 + 25, y: mine.y * 50 + 25, bright: 10, dim: 0 }],
      tokens: [{ id: 'g2', name: 'Lurker', entry: { kind: 'monster', id: charId }, x: gx, y: mine.y }] };
    const saved = await gm.call('PUT', `/api/modules/${moduleId}`, { data: { ...mod.data, maps: [...mod.data.maps, walled] }, version: mod.version });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    g.send({ t: 'showMap', moduleId, mapId: 'walled' });
    let ps = await stateOf(p, (m) => m.map?.name === 'Walled');
    assert.ok(ps.vision.on);
    assert.equal(ps.vision.viewers.length, 1);
    assert.ok(!ps.tokens.some((t) => t.name === 'Lurker'), 'the door hides the goblin');
    // Haku can't walk through the closed door; the player opens it and sees the goblin in the light.
    p.send({ t: 'move', id: mine.id, x: mine.x + 3, y: mine.y });
    assert.match((await p.next('error')).message, /wall is in the way/);
    // The GM can move any token through a wall.
    const gs = await stateOf(g, (m) => m.map?.name === 'Walled');
    const lurker = gs.tokens.find((t) => t.name === 'Lurker');
    g.send({ t: 'move', id: lurker.id, x: mine.x + 1, y: mine.y });
    await stateOf(g, (m) => m.tokens.find((t) => t.id === lurker.id)?.x === mine.x + 1);
    g.send({ t: 'move', id: lurker.id, x: gx, y: mine.y });
    await stateOf(g, (m) => m.tokens.find((t) => t.id === lurker.id)?.x === gx);
    p.send({ t: 'door', id: 'door', open: true });
    ps = await stateOf(p, (m) => m.vision.doors.door);
    assert.ok(ps.tokens.some((t) => t.name === 'Lurker'));
    p.send({ t: 'move', id: mine.id, x: mine.x + 3, y: mine.y });
    ps = await stateOf(p, (m) => m.tokens.find((t) => t.id === mine.id).x === mine.x + 3);
    // A Player looks through one token they pick; someone else's token id falls back to all of theirs.
    p.send({ t: 'view', id: mine.id });
    ps = await p.next('state');
    assert.deepEqual(ps.vision.viewers.length, 1);
    p.send({ t: 'view', id: 'g2' });
    ps = await p.next('state');
    assert.equal(ps.vision.viewers.length, 1);
    p.send({ t: 'view', id: null });
    await p.next('state');
    // The GM looks through any token they pick, and back to the GM view with none.
    g.send({ t: 'view', id: mine.id });
    let gs2 = await stateOf(g, (m) => m.vision.as === mine.id);
    assert.equal(gs2.vision.viewers.length, 1);
    assert.ok(gs2.tokens.some((t) => t.name === 'Lurker'), 'the GM is still sent every token');
    g.send({ t: 'view', id: null });
    gs2 = await stateOf(g, (m) => m.vision.as === null);
    assert.equal(gs2.vision.viewers.length, 0);
    // Map effects for this table: darkness and bounced light.
    g.send({ t: 'mapFx', bounce: 80 });
    gs2 = await stateOf(g, (m) => m.map.bounce === 80);
    g.send({ t: 'mapFx', bounce: 300 });
    assert.match((await g.next('error')).message, /0 to 100/);
    p.send({ t: 'mapFx', dark: false });
    assert.match((await p.next('error')).message, /Only the GM/);
    // A torch on Haku's sheet: the token carries the light, and the GM sees it too.
    const sheetNow = (await player.call('GET', `/api/datasets/${RS}/entry/${playerCharId}`)).body;
    const lit = await player.call('PUT', `/api/datasets/${RS}/entry/${playerCharId}`, { data: { ...sheetNow.data, lightSource: 'torch', lightColor: 'warm' }, version: sheetNow.version });
    assert.equal(lit.status, 200, JSON.stringify(lit.body));
    p.send({ t: 'door', id: 'door', open: false });
    ps = await stateOf(p, (m) => !m.vision.doors.door);
    assert.deepEqual(ps.vision.lights.map((l) => [l.token, l.bright, l.dim, l.color]), [[mine.id, 20, 20, '#ff9a3c']]);
    // Explored fog: with fog on, the cells Haku sees by torchlight are revealed, not those behind the closed door.
    g.send({ t: 'fog', on: true });
    ps = await stateOf(p, (m) => m.fog.on);
    assert.ok(ps.fog.cells.includes(`${mine.x + 3},${mine.y}`), 'Haku has explored where he stands');
    assert.ok(ps.fog.cells.includes(`${mine.x + 5},${mine.y}`), 'and what his torch lights');
    assert.ok(!ps.fog.cells.includes(`${mine.x + 1},${mine.y}`), 'but not behind the wall');
    assert.equal(ps.fog.dim, 50);
    g.send({ t: 'fog', dim: 70 });
    ps = await stateOf(p, (m) => m.fog.dim === 70);
    assert.ok(ps.fog.on, 'setting the darkness leaves fog on');
    g.send({ t: 'fog', dim: 300 });
    assert.match((await g.next('error')).message, /0 to 100/);
    g.send({ t: 'fogReset' });
    await stateOf(p, (m) => m.fog.cells.length === 0 || m.fog.cells.includes(`${mine.x + 3},${mine.y}`));
    g.send({ t: 'fog', on: false });
    await stateOf(p, (m) => !m.fog.on);
    // With vision off, Players see everything again.
    p.send({ t: 'vision', on: false });
    assert.match((await p.next('error')).message, /Only the GM/);
    g.send({ t: 'vision', on: false });
    ps = await stateOf(p, (m) => !m.vision.on);
  } finally { g.ws.close(); p.ws.close(); }
});

test('the table: the GM gives a token to a Player', async () => {
  const g = await connect(gm);
  const p = await connect(player);
  try {
    const gh = await g.next('hello');
    const ph = await p.next('hello');
    assert.ok(gh.players.some((x) => x.id === ph.accountId), 'the GM is sent the game\'s Players');
    assert.equal(ph.players, undefined, 'Players are not');
    const stateOf = async (c, pred) => { for (;;) { const m = await c.next('state'); if (pred(m)) return m; } };
    const t = gh.tokens.find((x) => x.owner == null && !x.hidden) ?? gh.tokens.find((x) => x.owner == null);
    assert.ok(t, 'a token nobody plays');
    g.send({ t: 'edit', id: t.id, patch: { owner: ph.accountId } });
    let ps = await stateOf(p, (m) => m.tokens.some((x) => x.id === t.id && x.mine));
    g.send({ t: 'edit', id: t.id, patch: { owner: 99999 } });
    assert.match((await g.next('error')).message, /not a Player in this game/);
    g.send({ t: 'edit', id: t.id, patch: { owner: null } });
    ps = await stateOf(p, (m) => !m.tokens.some((x) => x.id === t.id && x.mine));
  } finally { g.ws.close(); p.ws.close(); }
});

test('the table: areas and weather', async () => {
  const g = await connect(gm);
  const p = await connect(player);
  try {
    await g.next('hello');
    await p.next('hello');
    const stateOf = async (c, pred) => { for (;;) { const m = await c.next('state'); if (pred(m)) return m; } };
    p.send({ t: 'placeArea', shape: 'cone', x: 100, y: 100, angle: 0.5, size: 15, color: '#3366ff', label: 'Burning Hands' });
    let gs = await stateOf(g, (m) => m.areas.length === 1);
    assert.equal(gs.areas[0].label, 'Burning Hands');
    assert.equal(gs.areas[0].color, '#3366ff');
    p.send({ t: 'placeArea', shape: 'blob', x: 1, y: 1, size: 5 });
    assert.match((await p.next('error')).message, /not a shape/);
    g.send({ t: 'placeArea', shape: 'circle', x: 300, y: 300, size: 20 });
    const ps = await stateOf(p, (m) => m.areas.length === 2);
    p.send({ t: 'removeArea', id: ps.areas[1].id });
    assert.match((await p.next('error')).message, /Only the GM or whoever placed it/);
    p.send({ t: 'removeArea', id: ps.areas[0].id });
    await stateOf(p, (m) => m.areas.length === 1);
    g.send({ t: 'clearAreas' });
    await stateOf(p, (m) => m.areas.length === 0);
    // Weather is the GM's.
    p.send({ t: 'weather', kind: 'rain' });
    assert.match((await p.next('error')).message, /Only the GM/);
    g.send({ t: 'weather', kind: 'snow', strength: 3 });
    const w = await stateOf(p, (m) => m.weather.kind === 'snow');
    assert.equal(w.weather.strength, 3);
    g.send({ t: 'weather', kind: 'none' });
    await stateOf(p, (m) => m.weather.kind === 'none');
  } finally { g.ws.close(); p.ws.close(); }
});

test('a second Rule Set (Twin Sixes) plays through the same table', async () => {
  const TS = 'twin-sixes';
  assert.ok((await gm.call('GET', '/api/rulesets')).body.ruleSets.some((r) => r.json.id === TS), 'bundled');
  const made = await gm.call('POST', '/api/games', { room: 'Twin Table', password: 'twin-pass', ruleSetId: TS });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const tid = made.body.id;
  await player.call('POST', '/api/games/join', { room: 'Twin Table', password: 'twin-pass' });
  const blade = await gm.call('POST', `/api/datasets/${TS}/gear`, { data: { name: 'Blade', stat: 'might', damage: 2 } });
  assert.equal(blade.status, 201, JSON.stringify(blade.body));
  const ash = await player.call('POST', `/api/datasets/${TS}/hero`, { data: { name: 'Ash', stats: { might: 2, grace: 1, wits: 1, heart: 0 }, gear: [blade.body.id] } });
  assert.equal(ash.status, 201, JSON.stringify(ash.body));
  const brute = await gm.call('POST', `/api/datasets/${TS}/threat`, { data: { name: 'Brute', tier: '2', harm: 5, damage: 3 } });
  const g = await connect(gm, tid);
  const p = await connect(player, tid);
  try {
    await g.next('hello');
    await p.next('hello');
    const stateOf = async (c, pred) => { for (;;) { const m = await c.next('state'); if (pred(m)) return m; } };
    p.send({ t: 'addToken', entryId: ash.body.id, x: 2, y: 2 });
    g.send({ t: 'addToken', entryId: brute.body.id, x: 3, y: 2 });
    const gs = await stateOf(g, (m) => m.tokens.length === 2);
    const hero = gs.tokens.find((t) => t.name === 'Ash'), threat = gs.tokens.find((t) => t.name === 'Brute');
    assert.deepEqual(hero.state, { harm: 6, conditions: [] });
    p.send({ t: 'act', action: 'strike', token: hero.id, target: threat.id, params: { gear: 'Blade', edge: 'even' } });
    const row = (await p.next('roll')).roll;
    assert.match(row.label, /Ash strikes Brute with Blade: a (clean hit|hit at a cost|miss)/);
    // A request in Twin Sixes: the GM fixes the stat, the player picks an edge.
    g.send({ t: 'request', roll: 'move', params: { stat: 'wits' }, dc: 10, targets: [hero.id] });
    await stateOf(p, (m) => m.request);
    p.send({ t: 'answerRequest', token: hero.id, params: { stat: 'might', edge: 'edge' } });
    for (let r; !/^Ash: Roll \+ stat \(Wits, With an edge/.test((r = (await p.next('roll')).roll).label););
    // Fights use the kind's combat: everyone acts by 2d6 + quickness.
    g.send({ t: 'startFight' });
    for (let r; !/A fight begins/.test((r = (await g.next('roll')).roll).label););
  } finally { g.ws.close(); p.ws.close(); }
});

test('the table: roll tables and sounds from a module', async () => {
  // A tiny WAV file for the playlist.
  const wav = new Uint8Array(46);
  const dv = new DataView(wav.buffer);
  wav.set([82, 73, 70, 70], 0); dv.setUint32(4, 38, true); wav.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, 8000, true);
  dv.setUint32(28, 8000, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true); wav.set([100, 97, 116, 97], 36); dv.setUint32(40, 2, true);
  const up = await gm.call('POST', `/api/assets?folder=${folderId}&name=drips.wav`, wav, { 'Content-Type': 'audio/wav' });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const cur = (await gm.call('GET', `/api/modules/${moduleId}`)).body;
  const data = { ...cur.data,
    tables: [{ id: 'weather', name: 'Weather', formula: '1d4', results: [{ lo: 1, hi: 4, text: 'Fog rolls in.' }] }],
    playlists: [{ id: 'cave', name: 'Cave', sounds: [{ id: 'drips', name: 'Drips', asset: up.body.id, volume: 0.4, repeat: true }] }] };
  const saved = await gm.call('PUT', `/api/modules/${moduleId}`, { data, version: cur.version });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const g = await connect(gm);
  const p = await connect(player);
  try {
    await g.next('hello'); await p.next('hello');
    p.send({ t: 'rollTable', moduleId, tableId: 'weather' });
    assert.match((await p.next('error')).message, /Only the GM/);
    g.send({ t: 'rollTable', moduleId, tableId: 'weather' });
    const r = (await p.next('roll')).roll;
    assert.equal(r.label, 'Weather: Fog rolls in.');
    assert.ok(r.total >= 1 && r.total <= 4);
    // A sound plays for everyone; Players may load its file only while it plays.
    assert.equal((await player.call('GET', `/api/assets/${up.body.id}/file`)).status, 404);
    g.send({ t: 'playSound', moduleId, playlistId: 'cave', soundId: 'drips' });
    let ps;
    while (!(ps = await p.next('state')).sounds?.length);
    assert.deepEqual([ps.sounds[0].name, ps.sounds[0].volume, ps.sounds[0].repeat], ['Drips', 0.4, true]);
    assert.equal((await player.call('GET', ps.sounds[0].url)).status, 200);
    p.send({ t: 'stopSound', id: ps.sounds[0].id });
    assert.match((await p.next('error')).message, /Only the GM/);
    g.send({ t: 'stopSound' });
    while ((await p.next('state')).sounds.length);
    assert.equal((await player.call('GET', ps.sounds[0].url)).status, 404);
  } finally { g.ws.close(); p.ws.close(); }
});

test('strangers cannot open the table', async () => {
  const s = client();
  await s.call('POST', '/api/register', { username: 'Stranger', password: 'password3' });
  await assert.rejects(connect(s));
});
