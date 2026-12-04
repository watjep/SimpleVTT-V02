// A game's table: the map on show, its tokens, the dice log, and everyone connected. The server holds the one
// true state; each change is checked here and then sent to every connection, filtered for its role (Players
// never receive hidden tokens, GM-only hot spots or the GM image).
import { randomUUID, randomInt } from 'node:crypto';
import { Dice, parseDice, run, parse, ScriptError, display } from '../rules/script.js';
import { ROLL_LOG_SIZE } from './db.js';

const COLORS = ['#d8a24a', '#6aa8e8', '#6cc48a', '#c58ae0', '#ef6f6c', '#e0d36a', '#5fc9c0', '#e88fb8'];
const MAX_TOKENS = 300;
const rng = () => randomInt(0, 2 ** 31) / 2 ** 31;
const cell = (v) => (Number.isInteger(v) && Math.abs(v) <= 10000 ? v : null);

export function createTables({ db, ruleSets, dataSets, modules, log = console.error }) {
  const rooms = new Map(); // gameId -> Set<conn>

  const load = (gameId) => {
    const r = db.q('SELECT state FROM tables WHERE game_id = ?').get(gameId);
    return r ? JSON.parse(r.state) : { map: null, tokens: [] };
  };
  const store = (gameId, state) => {
    db.q('INSERT INTO tables (game_id, state, updated_at) VALUES (?, ?, ?) ON CONFLICT(game_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at')
      .run(gameId, JSON.stringify(state), Date.now());
  };
  const game = (gameId) => db.q('SELECT id, room, ruleset_id AS ruleSetId FROM games WHERE id = ?').get(gameId);

  /** What one member sees of the table. */
  function view(state, member) {
    const gm = member.role === 'gm';
    const map = state.map && {
      ...state.map,
      gm: gm && state.map.gm ? state.map.gm : null,
      hotspots: state.map.hotspots.filter((h) => gm || h.players),
    };
    return {
      map,
      tokens: state.tokens.filter((t) => gm || !t.hidden).map((t) => ({ ...t, mine: t.owner === member.accountId })),
    };
  }

  const rollRow = (r) => ({ id: r.id, by: r.username, label: r.label, total: r.total, secret: r.secret === 1, at: r.created_at, ...JSON.parse(r.result) });
  function recentRolls(member) {
    const gm = member.role === 'gm';
    return db.q('SELECT * FROM rolls WHERE game_id = ? ORDER BY id DESC LIMIT ?').all(member.gameId, ROLL_LOG_SIZE).reverse()
      .filter((r) => gm || !r.secret || r.account_id === member.accountId).map(rollRow);
  }

  function broadcast(gameId, fn) {
    for (const c of rooms.get(gameId) ?? []) {
      const msg = fn(c.member);
      if (msg) c.send(JSON.stringify(msg));
    }
  }
  const sendState = (gameId, state) => broadcast(gameId, (m) => ({ t: 'state', ...view(state, m) }));

  /** Tokens for a module map's placements, titled from their Data Set entries. */
  function tokensFor(map, ruleSetId) {
    return map.tokens.map((t, i) => {
      const e = t.entry ? dataSets.get(ruleSetId, t.entry.id) : null;
      return { id: randomUUID(), name: t.name || e?.title || 'Token', entry: e ? { kind: e.kind, id: e.id } : null, owner: null,
        x: t.x, y: t.y, size: t.size, hidden: t.hidden, color: COLORS[i % COLORS.length] };
    });
  }

  const ops = {
    showMap(member, state, { moduleId, mapId }) {
      gmOnly(member);
      const mod = modules.get(String(moduleId));
      const map = mod?.data.maps.find((m) => m.id === mapId);
      if (!map) throw new Error('That map is gone.');
      const g = game(member.gameId);
      if (mod.ruleSetId !== g.ruleSetId) throw new Error('That module is for another Rule Set than this game.');
      state.map = { moduleId: mod.id, mapId: map.id, name: map.name, player: map.player, gm: map.gm, grid: map.grid, hotspots: map.hotspots };
      // Players' own tokens stay; everything from the last map goes.
      state.tokens = [...state.tokens.filter((t) => t.owner != null), ...tokensFor(map, g.ruleSetId)];
    },
    clearMap(member, state) { gmOnly(member); state.map = null; },
    addToken(member, state, { entryId, x, y }) {
      if (state.tokens.length >= MAX_TOKENS) throw new Error(`A table holds at most ${MAX_TOKENS} tokens.`);
      const g = game(member.gameId);
      const e = dataSets.get(g.ruleSetId, String(entryId));
      const rs = ruleSets.get(g.ruleSetId);
      if (!e || !rs.kinds[e.kind]?.token) throw new Error('That entry cannot go on the map.');
      const gm = member.role === 'gm';
      if (!gm && e.ownerId !== member.accountId) throw new Error('You can only place your own characters.');
      const at = { x: cell(x) ?? 1, y: cell(y) ?? 1 };
      state.tokens.push({ id: randomUUID(), name: e.title, entry: { kind: e.kind, id: e.id }, owner: gm ? null : member.accountId,
        ...at, size: 1, hidden: false, color: COLORS[state.tokens.length % COLORS.length] });
    },
    move(member, state, { id, x, y }) {
      const t = token(state, id, member);
      if (member.role !== 'gm' && t.owner !== member.accountId) throw new Error('That token is not yours to move.');
      if (cell(x) == null || cell(y) == null) throw new Error('Bad position.');
      t.x = x; t.y = y;
    },
    edit(member, state, { id, patch = {} }) {
      gmOnly(member);
      const t = token(state, id, member);
      if ('hidden' in patch) t.hidden = !!patch.hidden;
      if ('size' in patch && Number.isInteger(patch.size) && patch.size >= 1 && patch.size <= 10) t.size = patch.size;
      if ('name' in patch && typeof patch.name === 'string') t.name = patch.name.trim().slice(0, 80) || t.name;
      if ('owner' in patch) t.owner = patch.owner == null ? null : Number(patch.owner);
    },
    remove(member, state, { id }) {
      const t = token(state, id, member);
      if (member.role !== 'gm' && t.owner !== member.accountId) throw new Error('That token is not yours.');
      state.tokens = state.tokens.filter((x) => x !== t);
    },
  };

  function token(state, id, member) {
    const t = state.tokens.find((x) => x.id === id);
    if (!t || (t.hidden && member.role !== 'gm')) throw new Error('That token is gone.');
    return t;
  }
  function gmOnly(member) { if (member.role !== 'gm') throw new Error('Only the GM can do that.'); }

  /**
   * A roll: either a Rule Set roll made by a token's entry ({roll, token, params}) or a formula in VTT Script
   * ({formula}, such as 2d6 + 3). GMs may roll secretly.
   */
  function roll(member, msg) {
    const g = game(member.gameId);
    const rs = ruleSets.get(g.ruleSetId);
    let dice, label;
    if (msg.roll) {
      const r = rs.rolls[msg.roll];
      if (!r) throw new Error('Unknown roll.');
      const t = token(load(member.gameId), msg.token, member);
      const e = t.entry && dataSets.get(g.ruleSetId, t.entry.id);
      if (!e) throw new Error('That token has no Data Set entry to roll for.');
      if (member.role !== 'gm' && e.ownerId !== member.accountId && t.owner !== member.accountId) throw new Error('You can only roll for your own tokens.');
      const params = typeof msg.params === 'object' && msg.params ? msg.params : {};
      dice = rs.rollDice(msg.roll, e.kind, e.data, params);
      const extra = Object.entries(r.params ?? {}).map(([n, spec]) => {
        const v = params[n] ?? rs.defaultOf(spec);
        const s = rs.resolve(spec);
        if (s.type === 'enum') { const hit = rs.enumValues(s).find((x) => x.id === v); return hit && hit.id !== 'normal' ? hit.name : null; }
        return s.type === 'bool' && v ? s.label : null;
      }).filter(Boolean);
      label = `${t.name}: ${r.label}${extra.length ? ` (${extra.join(', ')})` : ''}`;
    } else {
      const src = String(msg.formula ?? '').slice(0, 200);
      const plain = parseDice(src);
      if (plain) dice = plain;
      else {
        let out;
        try { out = run(parse(src), rs.globalScope()); } catch (e) { throw new Error(e instanceof ScriptError ? e.message : 'That is not a roll.'); }
        if (out instanceof Dice) dice = out;
        else if (typeof out === 'number') dice = new Dice([], out);
        else throw new Error(`That gives ${display(out)}, not dice.`);
      }
      label = String(msg.label ?? '').slice(0, 80) || dice.toString();
    }
    const result = dice.roll(rng);
    const secret = member.role === 'gm' && !!msg.secret;
    const id = Number(db.q('INSERT INTO rolls (game_id, account_id, username, label, result, total, secret, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(member.gameId, member.accountId, member.username, label, JSON.stringify({ dice: result.dice, parts: result.parts, mod: result.mod }),
        Math.round(result.total), secret ? 1 : 0, Date.now()).lastInsertRowid);
    db.q('DELETE FROM rolls WHERE game_id = ? AND id <= ?').run(member.gameId, id - ROLL_LOG_SIZE);
    const row = rollRow(db.q('SELECT * FROM rolls WHERE id = ?').get(id));
    broadcast(member.gameId, (m) => (!secret || m.role === 'gm' || m.accountId === member.accountId ? { t: 'roll', roll: row } : null));
  }

  /** A new connection from a member of a game. */
  function connect(conn, member) {
    const c = { send: (s) => conn.send(s), member };
    const room = rooms.get(member.gameId) ?? new Set();
    rooms.set(member.gameId, room);
    room.add(c);
    const g = game(member.gameId);
    conn.send(JSON.stringify({ t: 'hello', role: member.role, accountId: member.accountId, room: g.room, ruleSetId: g.ruleSetId,
      ...view(load(member.gameId), member), rolls: recentRolls(member) }));
    broadcast(member.gameId, () => ({ t: 'presence', who: [...room].map((x) => ({ name: x.member.username, role: x.member.role })) }));
    conn.on('message', (text) => {
      let msg;
      try { msg = JSON.parse(text); } catch { return; }
      try {
        if (msg.t === 'roll') return roll(member, msg);
        if (msg.t === 'ping') {
          if (cell(msg.x) == null || cell(msg.y) == null) return;
          return broadcast(member.gameId, () => ({ t: 'ping', x: msg.x, y: msg.y, by: member.username }));
        }
        const op = ops[msg.t];
        if (!op) return;
        const state = load(member.gameId);
        op(member, state, msg);
        store(member.gameId, state);
        sendState(member.gameId, state);
      } catch (e) {
        if (!(e instanceof Error) || e.constructor !== Error && !(e instanceof ScriptError)) log(e);
        conn.send(JSON.stringify({ t: 'error', message: e.message }));
      }
    });
    conn.on('close', () => {
      room.delete(c);
      broadcast(member.gameId, () => ({ t: 'presence', who: [...room].map((x) => ({ name: x.member.username, role: x.member.role })) }));
    });
  }

  /** The asset id of the active map's image `which` ('player' or 'gm') if this member may see it. */
  function mapImage(member, which) {
    const map = load(member.gameId).map;
    if (!map) return null;
    if (which === 'gm') return member.role === 'gm' ? map.gm : null;
    return map.player;
  }

  return { connect, mapImage };
}
