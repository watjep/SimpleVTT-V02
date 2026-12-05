// A game's table: the map on show, its tokens, the dice log, and everyone connected. The server holds the one
// true state; each change is checked here and then sent to every connection, filtered for its role (Players
// never receive hidden tokens, GM-only hot spots or the GM image, or the live state of tokens that are not theirs).
// Actions (an attack, healing) are Rule Set formulas run here; their changes go into tokens' live state.
// Fights keep an initiative order, turns and rounds, and how far each token moved this turn; the game clock counts
// seconds from day 1, and rounds of effects run down as it moves on. The GM can ask tokens for a roll against a
// DC (a request; each token's owner rolls) and share handouts (story pages and files) with the game's Players.
// Fog of war covers the map for Players until the GM reveals cells, by hand or a hot spot at a time; Players are
// not sent the tokens and hot spots under it (their own tokens always show). With vision on, cells the Players'
// tokens see are revealed as they go (explored), and what they explored but don't see now is drawn darkened. With vision on, Players see only
// what their tokens see: walls block sight and movement, and on a dark map only lights and darkvision show.
// Anyone can put areas on the map (a spell's sphere, cone, line or cube) for all to see; the GM sets the weather.
import { randomUUID, randomInt } from 'node:crypto';
import { Dice, parseDice, run, parse, ScriptError, display } from '../rules/script.js';
import { ROLL_LOG_SIZE } from './db.js';
import { blockers, scene, seesRect, crosses } from '../shared/vision.js';
import { SHAPES } from '../shared/areas.js';
import { resultFor } from '../shared/module-format.js';

const COLORS = ['#d8a24a', '#6aa8e8', '#6cc48a', '#c58ae0', '#ef6f6c', '#e0d36a', '#5fc9c0', '#e88fb8'];
const MAX_TOKENS = 300;
const MAX_SOUNDS = 10;
const rng = () => randomInt(0, 2 ** 31) / 2 ** 31;
const cell = (v) => (Number.isInteger(v) && Math.abs(v) <= 10000 ? v : null);

export function createTables({ db, ruleSets, dataSets, modules, log = console.error }) {
  const rooms = new Map(); // gameId -> Set<conn>

  const load = (gameId) => {
    const r = db.q('SELECT state FROM tables WHERE game_id = ?').get(gameId);
    return r ? JSON.parse(r.state) : { map: null, tokens: [] };
  };
  const store = (gameId, state) => {
    explore(state, gameId);
    db.q('INSERT INTO tables (game_id, state, updated_at) VALUES (?, ?, ?) ON CONFLICT(game_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at')
      .run(gameId, JSON.stringify(state), Date.now());
  };
  const game = (gameId) => db.q('SELECT id, room, ruleset_id AS ruleSetId FROM games WHERE id = ?').get(gameId);
  const isPlayerHere = (gameId, accountId) => !!db.q("SELECT 1 FROM memberships WHERE game_id = ? AND account_id = ? AND role = 'player'").get(gameId, accountId);

  /** What one member sees of the table. */
  function view(state, member) {
    const gm = member.role === 'gm';
    let rs = null;
    try { rs = ruleSets.get(game(member.gameId).ruleSetId); } catch { /* no Rule Set: no markers */ }
    const map = state.map && {
      ...state.map,
      gm: gm && state.map.gm ? state.map.gm : null,
      hotspots: state.map.hotspots.filter((h) => gm || (h.players && !fogged(state, h))),
    };
    const f = state.fight;
    const carried = state.map ? tokenLights(state, member.gameId, rs, gm) : [];
    const sight = gm ? null : sightOf(state, member, rs, carried);
    // The GM looking through a token they picked (member.viewing): what it sees, shown to the GM alone. The GM is
    // still sent every token; the map darkens and hides the rest.
    const gmToken = gm && state.map && member.viewing ? state.tokens.find((t) => t.id === member.viewing) : null;
    const gmSight = gmToken ? sightFrom(state, member, rs, carried, [gmToken]) : null;
    const cellPx = (r) => { const g = state.map.grid; return [g.offsetX + r.x * g.size, g.offsetY + r.y * g.size, r.w * g.size, r.h * g.size]; };
    const visible = (r) => !sight || seesRect(sight, ...cellPx(r));
    if (map && !gm) map.hotspots = map.hotspots.filter(visible);
    const shows = (t) => gm || (!t.hidden && (t.owner === member.accountId || (!fogged(state, { x: t.x, y: t.y, w: t.size ?? 1, h: t.size ?? 1 })
      && visible({ x: t.x, y: t.y, w: t.size ?? 1, h: t.size ?? 1 }))));
    const seen = (id) => { const t = state.tokens.find((x) => x.id === id); return t && shows(t) ? t : null; };
    return {
      map,
      // The GM gets the game's Players, to give tokens to.
      ...(gm ? { players: db.q("SELECT a.id, a.username AS name FROM memberships m JOIN accounts a ON a.id = m.account_id WHERE m.game_id = ? AND m.role = 'player' ORDER BY a.username").all(member.gameId) } : {}),
      fog: state.map && state.fog?.on ? { on: true, cells: state.fog.cells, dim: state.fog.dim ?? 50 } : { on: false, cells: [], dim: state.fog?.dim ?? 50 },
      areas: state.areas ?? [],
      weather: state.weather ?? { kind: 'none', strength: 2 },
      // `lights` are the lights tokens carry (a torch, a spell), on top of the map's own.
      vision: { on: !!(state.map && state.vision?.on), doors: state.doors ?? {}, viewers: (gmSight ?? sight)?.from ?? [], lights: carried,
        as: gmToken ? gmToken.id : null },
      tokens: state.tokens.filter(shows).map((t) => {
        const mine = t.owner === member.accountId;
        // Everyone sees a token's markers (conditions and effects) and auras; only the GM and its owner its state.
        const shown = { ...(rs ? looks(rs, t) : {}), active: f?.active === t.id };
        if (gm || mine) return { ...t, ...shown, mine };
        const { state: _s, max: _m, ...rest } = t;
        return { ...rest, ...shown, mine };
      }),
      clock: clockOf(state, rs),
      request: requestView(state, member, seen),
      handouts: (state.handouts ?? []).map((h) => handoutView(member, h)).filter(Boolean),
      sounds: (state.sounds ?? []).map((x) => ({ id: x.id, name: x.name, volume: x.volume, repeat: x.repeat, at: x.at, url: `/api/games/${member.gameId}/sound/${x.id}` })),
      roundSeconds: rs?.clock.roundSeconds ?? 6,
      fight: f && {
        round: f.round,
        active: seen(f.active) ? f.active : null,
        order: f.order.filter(seen).map((id) => {
          const t = seen(id);
          return { id, name: t.name, init: f.init[id] ?? null, mine: t.owner === member.accountId, speed: f.speed[id] ?? null, moved: f.moved[id] ?? 0 };
        }),
      },
    };
  }

  const rollRow = (r) => ({ id: r.id, by: r.username, label: r.label, total: r.total, secret: r.secret > 0, at: r.created_at, ...JSON.parse(r.result) });
  function recentRolls(member) {
    const gm = member.role === 'gm';
    return db.q('SELECT * FROM rolls WHERE game_id = ? ORDER BY id DESC LIMIT ?').all(member.gameId, ROLL_LOG_SIZE).reverse()
      .filter((r) => gm || !r.secret || (r.secret === 1 && r.account_id === member.accountId)).map(rollRow);
  }

  function broadcast(gameId, fn) {
    for (const c of rooms.get(gameId) ?? []) {
      const msg = fn(c.member);
      if (msg) c.send(JSON.stringify(msg));
    }
  }
  const sendState = (gameId, state) => broadcast(gameId, (m) => ({ t: 'state', ...view(state, m) }));

  // ---- Vision ----------------------------------------------------------------------------------------------
  /**
   * What a Player sees on the map on show, or null when vision is off (they see everything): through the token
   * they picked (member.viewing) when it is one of theirs, otherwise through all their tokens.
   */
  function sightOf(state, member, rs, carried = []) {
    if (!state.map || !state.vision?.on) return null;
    const own = state.tokens.filter((t) => t.owner === member.accountId);
    const picked = own.filter((t) => t.id === member.viewing);
    return sightFrom(state, member, rs, carried, picked.length ? picked : own);
  }
  /** What some tokens see together: a scene with their sight and the map's and the carried lights. */
  function sightFrom(state, member, rs, carried, tokens) {
    const g = state.map.grid;
    const from = tokens.map((t) => {
      const e = rs && t.entry && dataSets.get(game(member.gameId).ruleSetId, t.entry.id);
      const half = ((t.size ?? 1) * g.size) / 2;
      return { x: g.offsetX + t.x * g.size + half, y: g.offsetY + t.y * g.size + half, darkvision: e ? rs.visionOf(e.kind, e.data).darkvision : 0 };
    });
    return { ...scene({ ...mapScene(state), lights: [...(state.map.lights ?? []), ...carried] }, from), from };
  }
  /**
   * The lights tokens carry, from their Data Set entries (the Rule Set's vision light), at each token's middle in
   * map pixels. Hidden tokens' lights are left out for Players, so a light never gives away a hidden token.
   */
  function tokenLights(state, gameId, rs, gm) {
    if (!rs) return [];
    const g = state.map.grid, rsId = game(gameId).ruleSetId;
    const out = [];
    for (const t of state.tokens) {
      if (!t.entry || (t.hidden && !gm)) continue;
      const e = dataSets.get(rsId, t.entry.id);
      const l = e && rs.visionOf(e.kind, e.data).light;
      if (!l) continue;
      const half = ((t.size ?? 1) * g.size) / 2;
      out.push({ id: `token:${t.id}`, token: t.id, x: g.offsetX + t.x * g.size + half, y: g.offsetY + t.y * g.size + half, ...l });
    }
    return out;
  }
  /** The map on show as vision needs it: walls, doors, lights and its size in pixels. */
  const mapScene = (state) => ({ ...state.map, doors: state.doors ?? {}, width: state.map.width, height: state.map.height });

  // ---- Fog of war ----------------------------------------------------------------------------------------
  const openCells = new WeakMap(); // fog.cells array -> Set, so a view builds it once
  /** Whether fog covers every cell of a rectangle {x, y, w, h} (in cells). */
  function fogged(state, r) {
    if (!state.fog?.on) return false;
    let open = openCells.get(state.fog.cells);
    if (!open) openCells.set(state.fog.cells, (open = new Set(state.fog.cells)));
    for (let x = r.x; x < r.x + r.w; x++) for (let y = r.y; y < r.y + r.h; y++) if (open.has(`${x},${y}`)) return false;
    return true;
  }
  const MAX_FOG_CELLS = 40000;
  /** Reveals (or covers again) the cells of a rectangle. */
  function fogRect(state, r, hide) {
    const n = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
    if (!r || !n(r.x, -50, 2000) || !n(r.y, -50, 2000) || !n(r.w, 1, 400) || !n(r.h, 1, 400)) throw new Error('That is not an area of the map.');
    const cells = new Set(state.fog?.cells ?? []);
    for (let x = r.x; x < r.x + r.w; x++) for (let y = r.y; y < r.y + r.h; y++) {
      if (hide) cells.delete(`${x},${y}`); else cells.add(`${x},${y}`);
    }
    if (cells.size > MAX_FOG_CELLS) throw new Error('That reveals too much: turn fog off instead.');
    state.fog = { ...state.fog, on: state.fog?.on ?? false, cells: [...cells] };
  }
  /**
   * Explored fog: with fog and vision on, every cell the Players' tokens see now (its middle, or a point well inside
   * a corner, by walls and light) is revealed and stays so. Runs whenever the table is stored.
   */
  function explore(state, gameId) {
    if (!state.map || !state.fog?.on || !state.vision?.on) return;
    const own = state.tokens.filter((t) => t.owner != null && !t.hidden);
    if (!own.length) return;
    let rs = null;
    try { rs = ruleSets.get(game(gameId).ruleSetId); } catch { /* no Rule Set: no darkvision or carried lights */ }
    const sc = sightFrom(state, { gameId }, rs, tokenLights(state, gameId, rs, false), own);
    const g = state.map.grid;
    if (!(g.size > 0)) return;
    const cells = new Set(state.fog.cells ?? []);
    const before = cells.size;
    for (const v of sc.viewers) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < v.poly.length; i += 2) {
        x0 = Math.min(x0, v.poly[i]); x1 = Math.max(x1, v.poly[i]); y0 = Math.min(y0, v.poly[i + 1]); y1 = Math.max(y1, v.poly[i + 1]);
      }
      const cx0 = Math.floor((x0 - g.offsetX) / g.size), cx1 = Math.floor((x1 - g.offsetX) / g.size);
      const cy0 = Math.floor((y0 - g.offsetY) / g.size), cy1 = Math.floor((y1 - g.offsetY) / g.size);
      const one = { ...sc, viewers: [v] };
      for (let x = cx0; x <= cx1; x++) for (let y = cy0; y <= cy1; y++) {
        const k = `${x},${y}`;
        if (cells.has(k)) continue;
        if (seesRect(one, g.offsetX + x * g.size, g.offsetY + y * g.size, g.size, g.size)) {
          cells.add(k);
          if (cells.size >= MAX_FOG_CELLS) break;
        }
      }
    }
    if (cells.size !== before) state.fog = { ...state.fog, cells: [...cells] };
  }

  // ---- Requests and handouts ---------------------------------------------------------------------------
  /**
   * The open request as a member sees it: Players don't see a secret DC, other tokens' secret results, or
   * hidden tokens; each target says whether this member rolls for it.
   */
  function requestView(state, member, seen) {
    const r = state.request;
    if (!r) return null;
    const gm = member.role === 'gm';
    return {
      id: r.id, roll: r.roll, label: r.label, text: r.text, params: r.params, secretDc: r.secretDc, secretResults: r.secretResults,
      dc: gm || !r.secretDc ? r.dc : null,
      targets: r.targets.filter((x) => seen(x.id)).map((x) => {
        const t = seen(x.id);
        const mine = t.owner === member.accountId;
        const open = gm || !r.secretResults || mine;
        return { id: x.id, name: t.name, done: x.total != null, total: open ? x.total : null, ok: open && (gm || !r.secretDc) ? x.ok : null,
          canRoll: x.total == null && (gm ? t.owner == null || !isHere(member.gameId, t.owner) : mine) };
      }),
    };
  }
  /** Whether an account has the game's table open. */
  const isHere = (gameId, accountId) => [...(rooms.get(gameId) ?? [])].some((c) => c.member.accountId === accountId);
  /** The label of a Rule Set roll with its choices, such as "Saving throw (Dexterity, Advantage)". */
  function rollLabel(rs, rollId, params) {
    const r = rs.rolls[rollId];
    const extra = Object.entries(r.params ?? {}).map(([n, spec]) => {
      const v = params[n] ?? rs.defaultOf(spec);
      const s = rs.resolve(spec);
      if (s.type === 'enum') { const hit = rs.enumValues(s).find((x) => x.id === v); return hit && !(spec.roller && hit.id === rs.defaultOf(spec)) ? hit.name : null; }
      return s.type === 'bool' && v ? s.label : null;
    }).filter(Boolean);
    return `${r.label}${extra.length ? ` (${extra.join(', ')})` : ''}`;
  }
  /** Rolls one target of the open request and logs it. Params the GM set are fixed; the roller picks the rest. */
  function answer(member, state, x, params = {}) {
    const r = state.request;
    const g = game(member.gameId);
    const rs = ruleSets.get(g.ruleSetId);
    const t = state.tokens.find((y) => y.id === x.id);
    const e = t?.entry && dataSets.get(g.ruleSetId, t.entry.id);
    if (!e || !(rs.rolls[r.roll].kinds ?? []).includes(e.kind)) throw new Error(`${t?.name ?? 'That token'} can't make this roll.`);
    const p = { ...Object.fromEntries(Object.entries(params).filter(([n]) => n in (rs.rolls[r.roll].params ?? {}) && !(n in r.params))), ...r.params };
    const res = rs.rollDice(r.roll, e.kind, e.data, p).roll(rng);
    x.total = res.total;
    x.ok = r.dc == null ? null : res.total >= r.dc;
    const outcome = x.ok == null ? '' : x.ok ? ': success' : ': failure';
    logRow(member, { label: `${t.name}: ${rollLabel(rs, r.roll, p)}${r.dc != null && !r.secretDc ? ` against DC ${r.dc}` : ''}${r.secretDc ? '' : outcome}`,
      result: { dice: res.dice, parts: res.parts, mod: res.mod }, total: res.total, secret: r.secretResults || t.hidden });
    if (r.secretDc && r.dc != null) logRow(member, { label: `${t.name} ${x.ok ? 'meets' : 'misses'} the secret DC ${r.dc}.`, result: { rolls: [] }, total: res.total, secret: 'gm' });
    if (r.targets.every((y) => y.total != null) && r.dc != null) {
      const n = r.targets.filter((y) => y.ok).length;
      logRow(member, { label: `${r.label}: ${n} of ${r.targets.length} succeeded.`, result: { rolls: [] }, total: n, secret: r.secretResults || r.secretDc ? 'gm' : false });
    }
  }
  /** A handout as a member sees it: a story page's title and text, or a file's name, kind and address. */
  function handoutView(member, h) {
    if (h.kind === 'page') {
      const page = modules.get(h.moduleId)?.data.story.find((x) => x.id === h.pageId);
      return page ? { id: h.id, kind: 'page', title: page.title, text: page.text } : null;
    }
    const a = db.q('SELECT name, kind, mime FROM assets WHERE id = ?').get(h.assetId);
    return a ? { id: h.id, kind: 'asset', title: h.title || a.name, assetKind: a.kind, mime: a.mime, url: `/api/games/${member.gameId}/handout/${h.id}` } : null;
  }

  const clockOf = (state, rs) => (Number.isFinite(state.clock) ? state.clock : rs?.clock.start ?? 8 * 3600);

  /** Rounds pass: effects with rounds left lose that many, and those that reach 0 end. @returns what ended */
  function tickEffects(rs, state, rounds) {
    const ended = [];
    if (rounds <= 0) return ended;
    for (const t of state.tokens) {
      const f = t.entry && rs.effectsField(t.entry.kind);
      if (!f || !Array.isArray(t.state?.[f])) continue;
      const kept = [];
      for (const e of t.state[f]) {
        if (e.rounds == null) kept.push(e);
        else if (e.rounds - rounds > 0) kept.push({ ...e, rounds: e.rounds - rounds });
        else ended.push(`${e.name} on ${t.name}`);
      }
      t.state = { ...t.state, [f]: kept };
    }
    return ended;
  }
  /** Moves the clock on (or back): going forward, every whole round that passes runs effects down. */
  function advance(rs, state, seconds) {
    const before = clockOf(state, rs);
    state.clock = Math.max(0, Math.min(9999 * 86400, before + seconds));
    const step = rs.clock.roundSeconds;
    return tickEffects(rs, state, Math.floor(state.clock / step) - Math.floor(before / step));
  }
  const ended = (list) => (list.length ? ` Ended: ${list.join(', ')}.` : '');
  const timeText = (s) => { const a = Math.abs(s); const h = Math.floor(a / 3600), m = Math.floor((a % 3600) / 60), x = a % 60;
    return [h && `${h} h`, m && `${m} min`, x && `${x} s`].filter(Boolean).join(' ') || '0 s'; };

  // ---- Fights -------------------------------------------------------------------------------------------
  /** How a token fights, from its Rule Set kind and entry: {initiative (roll id), tiebreak, speed}, or null. */
  function fighter(rs, gameRs, t) {
    const e = t.entry && dataSets.get(gameRs, t.entry.id);
    return e ? rs.combatOf(e.kind, rs.withRefs(e.kind, e.data, refLookup(rs.id))) : null;
  }
  /** Puts a token in the order after every token with a higher initiative, or the same and a tiebreak as high. */
  function place(f, id) {
    const rest = f.order.filter((x) => x !== id);
    const me = f.init[id];
    if (me == null) { f.order = [...rest, id]; return; }
    let at = 0;
    for (let i = 0; i < rest.length; i++) {
      const o = f.init[rest[i]];
      if (o == null) break;
      if (o > me || (o === me && (f.bonus[rest[i]] ?? 0) >= (f.bonus[id] ?? 0))) at = i + 1;
    }
    f.order = [...rest.slice(0, at), id, ...rest.slice(at)];
  }
  /** Rolls a token's initiative with its kind's roll. @returns the roll for the log, or null */
  function rollInit(rs, g, f, t, params = {}) {
    const e = t.entry && dataSets.get(g.ruleSetId, t.entry.id);
    const c = e && rs.combatOf(e.kind, e.data);
    if (!c?.initiative) return null;
    const r = rs.rollDice(c.initiative, e.kind, e.data, params).roll(rng);
    f.init[t.id] = r.total;
    place(f, t.id);
    return { label: t.name, dice: r.dice, total: r.total, parts: r.parts, mod: r.mod, hidden: t.hidden };
  }
  /** Logs initiative rolls: hidden tokens' in a row only the GM sees. */
  function logInits(member, label, rolls) {
    const open = rolls.filter((r) => !r.hidden), secret = rolls.filter((r) => r.hidden);
    const strip = (rs) => rs.map(({ hidden: _h, ...r }) => r);
    if (open.length) logRow(member, { label, result: { rolls: strip(open) }, total: open[open.length - 1].total, secret: false });
    if (secret.length) logRow(member, { label: `${label} (hidden tokens)`, result: { rolls: strip(secret) }, total: secret[secret.length - 1].total, secret: true });
  }
  /** The next token with an initiative after the active one; wrapping round to the first starts a new round. */
  function nextOf(f) {
    const ready = f.order.filter((id) => f.init[id] != null);
    if (!ready.length) return { id: null, wrapped: false };
    const i = ready.indexOf(f.active);
    return i < 0 ? { id: ready[0], wrapped: false } : { id: ready[(i + 1) % ready.length], wrapped: i + 1 >= ready.length };
  }
  /** Distance in feet of a move from one square to another, diagonals counting as one square. */
  const moveFt = (a, b, feet) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) * feet;

  /** The effects a token holds: the items of its kind's state field marked `effects: true`. */
  function effectsOf(rs, t) {
    const f = t.entry && rs.effectsField(t.entry.kind);
    return f && Array.isArray(t.state?.[f]) ? t.state[f] : [];
  }
  /**
   * Markers and auras to draw: one marker per value of a state list of enum values (conditions; the enum value's
   * `color`) and per effect, and the radius in feet of each aura.
   */
  function looks(rs, t) {
    if (!t.entry || !t.state) return {};
    const marks = [];
    for (const [f, { spec }] of Object.entries(rs.stateSpec(t.entry.kind))) {
      const r = rs.resolve(spec);
      if (r.type !== 'list' || !Array.isArray(t.state[f])) continue;
      if (rs.resolve(r.of).type === 'enum') {
        const vals = rs.enumValues(r.of);
        for (const id of t.state[f]) { const v = vals.find((x) => x.id === id); if (v) marks.push({ name: v.name ?? id, color: v.color ?? '#78909c' }); }
      }
    }
    const fx = effectsOf(rs, t);
    for (const e of fx) marks.push({ name: e.name, color: e.color || '#7e57c2', rounds: e.rounds ?? null });
    return { marks, auras: fx.filter((e) => e.aura > 0).map((e) => ({ radius: e.aura, color: e.color || '#7e57c2', name: e.name })) };
  }
  /**
   * Distance in feet between two tokens: grid squares between their nearest edges, counting the square you step
   * into (so neighbours are one square apart), diagonals counting as one.
   */
  function distanceFt(a, b, feet) {
    const sa = a.size ?? 1, sb = b.size ?? 1;
    const gx = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + sa, b.x + sb));
    const gy = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + sa, b.y + sb));
    return (Math.max(gx, gy) + 1) * feet;
  }
  /** The aura effects of other tokens that reach this one. Allies are tokens of the same kind. */
  function aurasFor(rs, state, tok) {
    const feet = state.map?.grid?.feet ?? 5;
    const out = [];
    for (const o of state.tokens) {
      if (o === tok || !o.entry || !tok.entry) continue;
      for (const e of effectsOf(rs, o)) {
        if (!(e.aura > 0)) continue;
        const same = o.entry.kind === tok.entry.kind;
        if ((e.affects === 'allies' && !same) || (e.affects === 'enemies' && same)) continue;
        if (distanceFt(o, tok, feet) <= e.aura) out.push(e);
      }
    }
    return out;
  }
  /** The concentration effects a token keeps up, on every token: [[token, effect as JSON]]. */
  const concentrationOf = (rs, state, byId) => state.tokens.flatMap((x) => effectsOf(rs, x).filter((e) => e.concentration && e.by === byId).map((e) => [x, JSON.stringify(e)]));

  /** Resolves ref fields (a character's weapons) from the Data Set. */
  const refLookup = (ruleSetId) => (kind, id) => {
    const e = dataSets.get(ruleSetId, String(id));
    return e && (!kind || e.kind === kind) ? e : null;
  };
  /** A token's live state ({state, max}) started from its entry, or nothing for kinds without state. */
  function freshState(rs, e) {
    if (!e || !Object.keys(rs.stateSpec(e.kind)).length) return {};
    try { return rs.initialState(e.kind, rs.withRefs(e.kind, e.data, refLookup(rs.id))); } catch { return {}; }
  }

  /** Tokens for a module map's placements, titled from their Data Set entries. */
  function tokensFor(map, ruleSetId) {
    const rs = ruleSets.get(ruleSetId);
    return map.tokens.map((t, i) => {
      const e = t.entry ? dataSets.get(ruleSetId, t.entry.id) : null;
      return { id: randomUUID(), name: t.name || e?.title || 'Token', entry: e ? { kind: e.kind, id: e.id } : null, owner: null,
        x: t.x, y: t.y, size: t.size, hidden: t.hidden, color: COLORS[i % COLORS.length], ...freshState(rs, e) };
    });
  }

  const ops = {
    /**
     * Puts an area on the map: {shape, x, y (origin, map pixels), angle (radians), size and width (feet), color,
     * label}. Anyone may; the GM or the one who placed it takes it away.
     */
    placeArea(member, state, { shape, x, y, angle, size, width, color, label }) {
      if (!state.map) throw new Error('Show a map first.');
      if (!SHAPES.includes(shape)) throw new Error('That is not a shape for an area.');
      const n = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
      if (!n(x, -10000, 100000) || !n(y, -10000, 100000) || !n(size, 1, 1000) || !n(angle ?? 0, -10, 10) || !n(width ?? 5, 1, 100)) throw new Error('That area is off the map or the wrong size.');
      const list = state.areas ?? [];
      if (list.length >= 50) throw new Error('Take some areas away first (50 at most).');
      state.areas = [...list, {
        id: randomUUID(), shape, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, angle: Math.round((angle ?? 0) * 1000) / 1000, size, width: width ?? 5,
        color: /^#[0-9a-fA-F]{6}$/.test(color ?? '') ? color : '#e85d3a', label: String(label ?? '').slice(0, 60), owner: member.accountId,
      }];
    },
    removeArea(member, state, { id }) {
      const a = (state.areas ?? []).find((x) => x.id === id);
      if (!a) throw new Error('That area is gone.');
      if (member.role !== 'gm' && a.owner !== member.accountId) throw new Error('Only the GM or whoever placed it can take an area away.');
      state.areas = state.areas.filter((x) => x.id !== id);
    },
    clearAreas(member, state) { gmOnly(member); state.areas = []; },
    /** The GM sets the weather over the map: {kind: none|rain|snow|fog|ash, strength: 1-3}. */
    weather(member, state, { kind, strength }) {
      gmOnly(member);
      if (!['none', 'rain', 'snow', 'fog', 'ash'].includes(kind)) throw new Error('Unknown weather.');
      state.weather = { kind, strength: [1, 2, 3].includes(strength) ? strength : 2 };
    },
    /**
     * The GM changes the map on show for this table only (its module stays as it is): {dark} makes it a dark map
     * or a lit one, {bounce} 0-100 sets how much light bounces off walls.
     */
    mapFx(member, state, { dark, bounce }) {
      gmOnly(member);
      if (!state.map) throw new Error('Show a map first.');
      if (dark !== undefined) state.map.dark = !!dark;
      if (bounce !== undefined) {
        if (!Number.isFinite(bounce) || bounce < 0 || bounce > 100) throw new Error('Light bounce is 0 to 100.');
        state.map.bounce = Math.round(bounce);
      }
    },
    /** The GM turns vision (walls, light and darkness) on or off for Players: {on}. */
    vision(member, state, { on }) {
      gmOnly(member);
      if (!state.map) throw new Error('Show a map first.');
      state.vision = { on: !!on };
    },
    /** Opens or closes a door: {id (the wall), open}. Anyone at the table may. */
    door(member, state, { id, open }) {
      const w = state.map?.walls?.find((x) => x.id === id && x.door);
      if (!w) throw new Error('That door is gone.');
      state.doors = { ...(state.doors ?? {}), [id]: !!open };
    },
    /**
     * The GM turns fog of war on or off ({on}; revealed cells stay as they are) and sets how dark explored cells
     * the Players don't see now are drawn ({dim}: 0 to 100).
     */
    fog(member, state, { on, dim }) {
      gmOnly(member);
      if (!state.map) throw new Error('Show a map first.');
      if (dim !== undefined && (!Number.isFinite(dim) || dim < 0 || dim > 100)) throw new Error('Fog darkness is 0 to 100.');
      state.fog = { ...state.fog, on: on === undefined ? !!state.fog?.on : !!on, cells: state.fog?.cells ?? [],
        ...(dim !== undefined ? { dim: Math.round(dim) } : {}) };
    },
    /** The GM reveals an area, or covers it again: {rect: {x, y, w, h} in cells, hide} or {hotspot: id, hide}. */
    fogArea(member, state, { rect, hotspot, hide }) {
      gmOnly(member);
      if (!state.map) throw new Error('Show a map first.');
      if (hotspot != null) {
        const h = state.map.hotspots.find((x) => x.id === hotspot);
        if (!h) throw new Error('That hot spot is gone.');
        rect = { x: h.x, y: h.y, w: h.w, h: h.h };
      }
      fogRect(state, rect, !!hide);
    },
    /** The GM covers the whole map again. */
    fogReset(member, state) {
      gmOnly(member);
      state.fog = { ...state.fog, on: state.fog?.on ?? false, cells: [] };
    },
    /**
     * The GM asks tokens for a roll: {roll, params (the ones the GM fixes), dc, secretDc, secretResults, text,
     * targets (token ids)}. A new request replaces the open one.
     */
    request(member, state, { roll, params, dc, secretDc, secretResults, text, targets }) {
      gmOnly(member);
      const rs = ruleSets.get(game(member.gameId).ruleSetId);
      const r = rs.rolls[roll];
      if (!r || !(r.kinds ?? []).length) throw new Error('Pick a roll that tokens make.');
      if (dc != null && (!Number.isInteger(dc) || dc < 0 || dc > 100)) throw new Error('The DC is a whole number from 0 to 100.');
      const ids = [...new Set(Array.isArray(targets) ? targets : [])].filter((id) => state.tokens.some((t) => t.id === id && t.entry));
      if (!ids.length) throw new Error('Pick at least one token to ask.');
      const fixed = {};
      for (const [n, v] of Object.entries(typeof params === 'object' && params ? params : {})) {
        if (!r.params?.[n]) continue;
        const errors = [];
        fixed[n] = rs.cleanValue(r.params[n], v, n, errors);
        if (errors.length) throw new Error(errors[0].message);
      }
      state.request = { id: randomUUID(), roll, params: fixed, label: rollLabel(rs, roll, fixed), dc: dc ?? null, secretDc: !!secretDc && dc != null,
        secretResults: !!secretResults, text: String(text ?? '').slice(0, 120), targets: ids.map((id) => ({ id, total: null, ok: null })) };
      // Players read the names of the tokens they can see; the GM's row names the hidden ones too.
      const asked = ids.map((id) => state.tokens.find((t) => t.id === id));
      const row = (list, secret) => logRow(member, { label: `The GM asks for ${state.request.label}${dc != null && !secretDc ? ` (DC ${dc})` : ''} from ${list.map((t) => t.name).join(', ')}${state.request.text ? `: ${state.request.text}` : ''}.`,
        result: { rolls: [] }, total: 0, secret });
      const open = asked.filter((t) => !t.hidden);
      if (open.length) row(open, false);
      if (open.length < asked.length) row(asked.filter((t) => t.hidden), true);
    },
    /** A target's roller answers the request: {token, params} (the params the GM left open, such as the roll mode). */
    answerRequest(member, state, { token: id, params }) {
      const r = state.request;
      const x = r?.targets.find((y) => y.id === id);
      if (!x) throw new Error('There is no request for that token.');
      if (x.total != null) throw new Error('That token has rolled already.');
      const t = token(state, id, member);
      if (member.role !== 'gm' && t.owner !== member.accountId) throw new Error('You can only roll for your own tokens.');
      answer(member, state, x, typeof params === 'object' && params ? params : {});
    },
    /** The GM rolls for every target that has not rolled yet. */
    rollRest(member, state) {
      gmOnly(member);
      const r = state.request;
      if (!r) throw new Error('There is no request.');
      for (const x of r.targets) if (x.total == null) answer(member, state, x, {});
    },
    closeRequest(member, state) { gmOnly(member); state.request = null; },
    /** The GM shares a handout: {page: {moduleId, pageId}} or {asset: id, title}. */
    share(member, state, { page, asset, title }) {
      gmOnly(member);
      const list = state.handouts ?? [];
      if (list.length >= 100) throw new Error('A game can have 100 handouts at most.');
      let h;
      if (page) {
        const p = modules.get(String(page.moduleId))?.data.story.find((x) => x.id === page.pageId);
        if (!p) throw new Error('That story page is gone.');
        if (list.some((x) => x.kind === 'page' && x.moduleId === page.moduleId && x.pageId === page.pageId)) throw new Error('That page is shared already.');
        h = { id: randomUUID(), kind: 'page', moduleId: String(page.moduleId), pageId: page.pageId };
      } else {
        const a = Number.isInteger(Number(asset)) ? db.q('SELECT id, name FROM assets WHERE id = ?').get(Number(asset)) : null;
        if (!a) throw new Error('That file is gone.');
        h = { id: randomUUID(), kind: 'asset', assetId: a.id, title: String(title ?? '').slice(0, 80) || a.name };
      }
      state.handouts = [...list, h];
      const v = handoutView(member, h);
      logRow(member, { label: `The GM shares a handout: ${v.title}.`, result: { rolls: [] }, total: 0, secret: false });
    },
    unshare(member, state, { id }) {
      gmOnly(member);
      state.handouts = (state.handouts ?? []).filter((h) => h.id !== id);
    },
    /** The GM plays a sound from a module's playlist for everyone: {moduleId, playlistId, soundId}. */
    playSound(member, state, { moduleId, playlistId, soundId }) {
      gmOnly(member);
      const mod = modules.get(String(moduleId));
      const x = mod?.data.playlists?.find((p) => p.id === playlistId)?.sounds.find((y) => y.id === soundId);
      if (!x?.asset) throw new Error('That sound is gone.');
      const list = (state.sounds ?? []).filter((y) => !(y.moduleId === mod.id && y.soundId === x.id));
      if (list.length >= MAX_SOUNDS) throw new Error(`At most ${MAX_SOUNDS} sounds play at once: stop one first.`);
      state.sounds = [...list, { id: randomUUID(), moduleId: mod.id, playlistId, soundId: x.id, assetId: x.asset, name: x.name, volume: x.volume, repeat: x.repeat, at: Date.now() }];
    },
    /** The GM stops one sound ({id}) or all of them ({}). */
    stopSound(member, state, { id }) {
      gmOnly(member);
      state.sounds = id ? (state.sounds ?? []).filter((x) => x.id !== id) : [];
    },
    /** Ends a round outside a fight: the clock moves on one round, and effects run down. */
    endRound(member, state) {
      gmOnly(member);
      const rs = ruleSets.get(game(member.gameId).ruleSetId);
      logRow(member, { label: `The round ends.${ended(advance(rs, state, rs.clock.roundSeconds))}`, result: { rolls: [] }, total: 0, secret: false });
    },
    /** The GM moves the game clock on (or back, to fix a mistake): {seconds}. */
    advanceClock(member, state, { seconds }) {
      gmOnly(member);
      if (!Number.isInteger(seconds) || Math.abs(seconds) > 365 * 86400 || seconds === 0) throw new Error('Move the clock by a whole number of seconds, up to a year.');
      const rs = ruleSets.get(game(member.gameId).ruleSetId);
      const gone = advance(rs, state, seconds);
      logRow(member, { label: `${seconds > 0 ? 'Time passes' : 'The clock goes back'}: ${timeText(seconds)}.${ended(gone)}`, result: { rolls: [] }, total: 0, secret: false });
    },
    /**
     * Starts a fight with the given tokens (or every token on the map whose kind fights). The GM's tokens roll
     * initiative at once; Players' tokens wait for their owners to roll.
     */
    startFight(member, state, { ids }) {
      gmOnly(member);
      if (state.fight) throw new Error('A fight is already on.');
      const g = game(member.gameId);
      const rs = ruleSets.get(g.ruleSetId);
      const f = { round: 1, active: null, order: [], init: {}, bonus: {}, speed: {}, moved: {} };
      const picked = state.tokens.filter((t) => (Array.isArray(ids) ? ids.includes(t.id) : true) && fighter(rs, g.ruleSetId, t));
      if (!picked.length) throw new Error('No token here can fight.');
      const rolls = [];
      for (const t of picked) {
        const c = fighter(rs, g.ruleSetId, t);
        f.bonus[t.id] = c.tiebreak; f.speed[t.id] = c.speed; f.init[t.id] = null;
        place(f, t.id);
        if (t.owner == null) { const r = rollInit(rs, g, f, t); if (r) rolls.push(r); }
      }
      f.active = nextOf(f).id;
      state.fight = f;
      logInits(member, 'A fight begins. Initiative', rolls);
    },
    /** A token's owner (or the GM) rolls its initiative: {id, params} (params such as {mode: 'advantage'}). */
    rollInitiative(member, state, { id, params }) {
      const f = state.fight;
      if (!f || !f.order.includes(id)) throw new Error('That token is not in the fight.');
      const t = token(state, id, member);
      if (member.role !== 'gm' && t.owner !== member.accountId) throw new Error('You can only roll for your own tokens.');
      if (member.role !== 'gm' && f.init[id] != null) throw new Error(`${t.name} has rolled initiative already.`);
      const g = game(member.gameId);
      const r = rollInit(ruleSets.get(g.ruleSetId), g, f, t, typeof params === 'object' && params ? params : {});
      if (!r) throw new Error(`${t.name} has no initiative roll.`);
      if (!f.active) f.active = nextOf(f).id;
      logInits(member, 'Initiative', [r]);
    },
    /** The GM sets a token's initiative by hand: {id, value} (null puts it back to waiting). */
    setInitiative(member, state, { id, value }) {
      gmOnly(member);
      const f = state.fight;
      if (!f || !f.order.includes(id)) throw new Error('That token is not in the fight.');
      if (value != null && (!Number.isInteger(value) || Math.abs(value) > 100)) throw new Error('Initiative is a whole number.');
      if (value == null && f.active === id) throw new Error('End this turn first.');
      f.init[id] = value ?? null;
      place(f, id);
      if (!f.active) f.active = nextOf(f).id;
    },
    /** The GM adds a token to the fight, or takes one out: {id, join}. */
    joinFight(member, state, { id, join = true }) {
      gmOnly(member);
      const f = state.fight;
      if (!f) throw new Error('There is no fight.');
      const g = game(member.gameId);
      const rs = ruleSets.get(g.ruleSetId);
      const t = token(state, id, member);
      if (join) {
        if (f.order.includes(id)) return;
        const c = fighter(rs, g.ruleSetId, t);
        if (!c) throw new Error(`${t.name} can't fight.`);
        f.bonus[id] = c.tiebreak; f.speed[id] = c.speed; f.init[id] = null;
        place(f, id);
        if (t.owner == null) { const r = rollInit(rs, g, f, t); if (r) logInits(member, 'Initiative', [r]); }
        if (!f.active) f.active = nextOf(f).id;
      } else {
        if (f.active === id) { const n = nextOf(f); f.active = n.id === id ? null : n.id; f.moved = {}; }
        f.order = f.order.filter((x) => x !== id);
        for (const k of ['init', 'bonus', 'speed', 'moved']) delete f[k][id];
      }
    },
    /**
     * Ends the active token's turn (its owner or the GM). After the last token in the order a new round starts:
     * the clock moves on a round and effects run down.
     */
    nextTurn(member, state) {
      const f = state.fight;
      if (!f) throw new Error('There is no fight.');
      const t = state.tokens.find((x) => x.id === f.active);
      if (member.role !== 'gm' && (!t || t.owner !== member.accountId)) throw new Error("It isn't your turn.");
      const n = nextOf(f);
      if (!n.id) throw new Error('Nobody has rolled initiative yet.');
      f.active = n.id;
      f.moved = {};
      if (n.wrapped) {
        f.round += 1;
        const rs = ruleSets.get(game(member.gameId).ruleSetId);
        logRow(member, { label: `Round ${f.round} begins.${ended(advance(rs, state, rs.clock.roundSeconds))}`, result: { rolls: [] }, total: 0, secret: false });
      }
    },
    /** The GM ends the fight. */
    endFight(member, state) {
      gmOnly(member);
      if (!state.fight) throw new Error('There is no fight.');
      const rounds = state.fight.round;
      state.fight = null;
      logRow(member, { label: `The fight ends after ${rounds} round${rounds === 1 ? '' : 's'}.`, result: { rolls: [] }, total: 0, secret: false });
    },
    showMap(member, state, { moduleId, mapId }) {
      gmOnly(member);
      const mod = modules.get(String(moduleId));
      const map = mod?.data.maps.find((m) => m.id === mapId);
      if (!map) throw new Error('That map is gone.');
      const g = game(member.gameId);
      if (mod.ruleSetId !== g.ruleSetId) throw new Error('That module is for another Rule Set than this game.');
      // The map's size in pixels (its image's, or what its walls and lights reach) bounds what tokens see.
      const img = map.player ?? map.gm;
      const a = img ? db.q('SELECT width, height FROM assets WHERE id = ?').get(img) : null;
      const far = (k) => Math.max(0, ...(map.walls ?? []).flatMap((w) => [w[k + '1'], w[k + '2']]), ...(map.lights ?? []).map((l) => l[k]));
      state.map = { moduleId: mod.id, mapId: map.id, name: map.name, player: map.player, gm: map.gm, grid: map.grid, hotspots: map.hotspots,
        dark: !!map.dark, bounce: map.bounce ?? 50, walls: map.walls ?? [], lights: map.lights ?? [],
        width: a?.width || Math.max(far('x'), map.grid.size * 40), height: a?.height || Math.max(far('y'), map.grid.size * 30) };
      state.doors = {};
      state.areas = [];
      state.vision = { on: !!map.dark || (map.walls ?? []).length > 0 };
      // Players' own tokens stay; everything from the last map goes.
      state.tokens = [...state.tokens.filter((t) => t.owner != null), ...tokensFor(map, g.ruleSetId)];
      state.fight = null; // a new map ends any fight
      state.fog = { ...state.fog, on: state.fog?.on ?? false, cells: [] }; // and starts it fully fogged, if fog is on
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
      // A character given to a Player of this game stays theirs when the GM places it.
      const owner = !gm ? member.accountId : (e.ownerId != null && e.ownerId !== member.accountId && isPlayerHere(member.gameId, e.ownerId) ? e.ownerId : null);
      state.tokens.push({ id: randomUUID(), name: e.title, entry: { kind: e.kind, id: e.id }, owner,
        ...at, size: 1, hidden: false, color: COLORS[state.tokens.length % COLORS.length], ...freshState(rs, e) });
    },
    move(member, state, { id, x, y }) {
      const t = token(state, id, member);
      if (member.role !== 'gm' && t.owner !== member.accountId) throw new Error('That token is not yours to move.');
      if (cell(x) == null || cell(y) == null) throw new Error('Bad position.');
      // Players can't walk through walls (or closed doors) while vision is on.
      if (member.role !== 'gm' && state.vision?.on && state.map?.walls?.length) {
        const g = state.map.grid, half = ((t.size ?? 1) * g.size) / 2;
        const c = (cx, cy) => [g.offsetX + cx * g.size + half, g.offsetY + cy * g.size + half];
        const walls = blockers({ ...mapScene(state), width: 0, height: 0 }).slice(0, -4);
        if (crosses(walls, ...c(t.x, t.y), ...c(x, y))) throw new Error('A wall is in the way.');
      }
      // In a fight, a Player moves their token only on its turn, and no further than its speed; the GM is free
      // to move anything (and the distance still counts).
      const f = state.fight;
      if (f?.order.includes(t.id)) {
        const d = moveFt(t, { x, y }, state.map?.grid?.feet ?? 5);
        const used = f.moved[t.id] ?? 0, speed = f.speed[t.id];
        if (member.role !== 'gm') {
          if (f.active !== t.id) throw new Error(`Wait for ${t.name}'s turn to move it.`);
          if (speed != null && used + d > speed) throw new Error(`${t.name} can move ${Math.max(0, speed - used)} more ft. this turn.`);
        }
        f.moved[t.id] = used + d;
      }
      t.x = x; t.y = y;
    },
    edit(member, state, { id, patch = {} }) {
      gmOnly(member);
      const t = token(state, id, member);
      if ('hidden' in patch) t.hidden = !!patch.hidden;
      if ('size' in patch && Number.isInteger(patch.size) && patch.size >= 1 && patch.size <= 10) t.size = patch.size;
      if ('name' in patch && typeof patch.name === 'string') t.name = patch.name.trim().slice(0, 80) || t.name;
      if ('owner' in patch) {
        const to = patch.owner == null || patch.owner === '' ? null : Number(patch.owner);
        if (to != null && !isPlayerHere(member.gameId, to)) throw new Error('That account is not a Player in this game.');
        t.owner = to;
      }
    },
    /** Sets fields of a token's live state by hand (the GM, or a player for their own token). */
    setState(member, state, { id, set }) {
      const t = token(state, id, member);
      if (member.role !== 'gm' && t.owner !== member.accountId) throw new Error('That token is not yours.');
      if (!t.entry || !t.state) throw new Error('That token keeps no state.');
      const rs = ruleSets.get(game(member.gameId).ruleSetId);
      t.state = rs.applyState(t.entry.kind, t.state, typeof set === 'object' && set ? set : {}, t.max ?? {});
    },
    /** Starts a token's live state again from its Data Set entry (after a rest, or when the entry changed). */
    resetState(member, state, { id }) {
      gmOnly(member);
      const t = token(state, id, member);
      const g = game(member.gameId);
      const e = t.entry && dataSets.get(g.ruleSetId, t.entry.id);
      if (!e) throw new Error('That token has no Data Set entry.');
      Object.assign(t, freshState(ruleSets.get(g.ruleSetId), e));
    },
    remove(member, state, { id }) {
      const t = token(state, id, member);
      if (member.role !== 'gm' && t.owner !== member.accountId) throw new Error('That token is not yours.');
      state.tokens = state.tokens.filter((x) => x !== t);
      const f = state.fight;
      if (f?.order.includes(t.id)) {
        if (f.active === t.id) { const n = nextOf(f); f.active = n.id === t.id ? null : n.id; f.moved = {}; }
        f.order = f.order.filter((x) => x !== t.id);
      }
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
      label = `${t.name}: ${rollLabel(rs, msg.roll, params)}`;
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
    logRow(member, { label, result: { dice: result.dice, parts: result.parts, mod: result.mod }, total: result.total, secret });
  }

  /** The GM rolls on a module's roll table: {moduleId, tableId, secret}. The log says which result came up. */
  function rollTable(member, msg) {
    if (member.role !== 'gm') throw new Error('Only the GM can roll on roll tables.');
    const mod = modules.get(String(msg.moduleId));
    const t = mod?.data.tables?.find((x) => x.id === msg.tableId);
    if (!t) throw new Error('That roll table is gone.');
    const rs = ruleSets.get(game(member.gameId).ruleSetId);
    let dice = parseDice(t.formula);
    if (!dice) {
      let out;
      try { out = run(parse(t.formula), rs.globalScope()); } catch { out = null; }
      if (!(out instanceof Dice)) throw new Error(`The table's formula "${t.formula}" is not a roll.`);
      dice = out;
    }
    const result = dice.roll(rng);
    const hit = resultFor(t, result.total);
    logRow(member, { label: `${t.name}: ${hit ? hit.text : 'no result for that roll'}`, result: { dice: result.dice, parts: result.parts, mod: result.mod }, total: result.total, secret: !!msg.secret });
  }

  /** Logs a row; a secret row goes to the GM and the member who made it, a secret: 'gm' row to the GM only. */
  function logRow(member, { label, result, total, secret }) {
    const id = Number(db.q('INSERT INTO rolls (game_id, account_id, username, label, result, total, secret, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(member.gameId, member.accountId, member.username, label, JSON.stringify(result), Math.round(total), secret === 'gm' ? 2 : secret ? 1 : 0, Date.now()).lastInsertRowid);
    db.q('DELETE FROM rolls WHERE game_id = ? AND id <= ?').run(member.gameId, id - ROLL_LOG_SIZE);
    const row = rollRow(db.q('SELECT * FROM rolls WHERE id = ?').get(id));
    broadcast(member.gameId, (m) => (!secret || m.role === 'gm' || (secret !== 'gm' && m.accountId === member.accountId) ? { t: 'roll', roll: row } : null));
  }

  /**
   * An action: {action, token, target, params}. The Rule Set's formula rolls the dice and says how tokens' state
   * changes; the server applies that, stores it and logs it. Actions with a hidden token are logged for the GM only.
   */
  function act(member, msg) {
    const g = game(member.gameId);
    const rs = ruleSets.get(g.ruleSetId);
    const state = load(member.gameId);
    const a = rs.actions[msg.action];
    if (!a) throw new Error('Unknown action.');
    const t = token(state, msg.token, member);
    if (member.role !== 'gm' && t.owner !== member.accountId) throw new Error('You can only act for your own tokens.');
    const record = (tok) => {
      const e = tok.entry && dataSets.get(g.ruleSetId, tok.entry.id);
      if (!e) throw new Error(`${tok.name} has no Data Set entry.`);
      if (!tok.state) Object.assign(tok, freshState(rs, e));
      return rs.actorRecord(e.kind, rs.withRefs(e.kind, e.data, refLookup(rs.id)),
        { name: tok.name, state: tok.state ?? {}, max: tok.max ?? {}, token: tok.id, auras: aurasFor(rs, state, tok) });
    };
    const target = a.target ? token(state, msg.target, member) : null;
    let out;
    try {
      out = rs.runAction(msg.action, record(t), target && record(target), typeof msg.params === 'object' && msg.params ? msg.params : {}, { rng });
    } catch (e) { throw new Error(e.message); }
    const before = concentrationOf(rs, state, t.id);
    for (const c of out.changes) {
      const tok = c.to === 'actor' ? t : target;
      tok.state = rs.applyState(tok.entry.kind, tok.state ?? {}, c.set, tok.max ?? {});
    }
    // Concentration: when this token starts a different concentration effect, the ones it kept up before end.
    // The same effect again adds a target (Bless on a second creature) and ends nothing.
    const left = before.map(([x, j]) => `${x.id} ${j}`);
    const started = concentrationOf(rs, state, t.id).filter(([x, j]) => { const i = left.indexOf(`${x.id} ${j}`); if (i < 0) return true; left.splice(i, 1); return false; });
    const newIds = new Set(started.map(([, j]) => JSON.parse(j).id));
    const ending = before.filter(([, j]) => !newIds.has(JSON.parse(j).id));
    if (started.length && ending.length) {
      for (const [x, j] of ending) {
        const f = rs.effectsField(x.entry.kind);
        const i = x.state[f].findIndex((e) => JSON.stringify(e) === j);
        if (i >= 0) x.state = { ...x.state, [f]: x.state[f].filter((_, k) => k !== i) };
      }
      out.text += ` ${t.name} stops concentrating on ${[...new Set(ending.map(([, j]) => JSON.parse(j).name))].join(', ')}.`;
    }
    store(member.gameId, state);
    sendState(member.gameId, state);
    const last = out.rolls[out.rolls.length - 1];
    logRow(member, { label: out.text, result: { action: msg.action, rolls: out.rolls }, total: last?.total ?? 0, secret: t.hidden || !!target?.hidden });
  }

  /** A new connection from a member of a game. */
  function connect(conn, member) {
    // Each connection keeps its own `viewing`: the token a Player looks through (see sightOf).
    member = { ...member, viewing: null };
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
        if (msg.t === 'act') return act(member, msg);
        if (msg.t === 'rollTable') return rollTable(member, msg);
        // A sheet changed (its light, darkvision): everyone gets the table again, worked out from the new sheet.
        if (msg.t === 'refresh') return sendState(member.gameId, load(member.gameId));
        // A Player picks the token they look through ({id}, or null for all of theirs); only they get a new view.
        if (msg.t === 'view') {
          member.viewing = typeof msg.id === 'string' ? msg.id : null;
          return c.send(JSON.stringify({ t: 'state', ...view(load(member.gameId), member) }));
        }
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

  /** The asset id of a shared file handout, for any member of the game. */
  function handoutFile(member, id) {
    const h = (load(member.gameId).handouts ?? []).find((x) => x.id === id && x.kind === 'asset');
    return h ? h.assetId : null;
  }

  /** The asset id of a sound playing at the table, for any member of the game. */
  function soundFile(member, id) {
    return (load(member.gameId).sounds ?? []).find((x) => x.id === id)?.assetId ?? null;
  }

  return { connect, mapImage, handoutFile, soundFile };
}
