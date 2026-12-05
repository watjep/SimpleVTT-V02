import { useEffect, useMemo, useRef, useState } from 'react';
import { get, post } from '../api.js';
import MapCanvas from '../components/MapCanvas.jsx';
import DataSetsArea from './DataSetsArea.jsx';
import Markdown from '../components/Markdown.jsx';
import { touches } from '../../shared/areas.js';

export default function PlayArea({ ruleSets, session, route, onSessionChanged }) {
  const gameId = Number(route[0]) || null;
  const game = session.games.find((g) => g.id === gameId);
  if (!game) return <Lobby ruleSets={ruleSets} session={session} onSessionChanged={onSessionChanged} />;
  const rs = ruleSets.find((r) => r.ruleSet?.id === game.ruleSetId)?.ruleSet;
  if (!rs) return <div className="content bad">This game's Rule Set ({game.ruleSetId}) is not on this server.</div>;
  return <Table key={game.id} game={game} rs={rs} session={session} />;
}

function Lobby({ ruleSets, session, onSessionChanged }) {
  const [form, setForm] = useState({ room: '', password: '', ruleSetId: ruleSets.find((r) => r.ruleSet)?.ruleSet.id ?? '' });
  const [error, setError] = useState(null);
  const go = (id) => { location.hash = `/play/${id}`; };
  const submit = (path) => async (e) => {
    e.preventDefault();
    setError(null);
    try { const r = await post(path, form); await onSessionChanged(); go(r.id); } catch (err) { setError(err.message); }
  };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  return (
    <div className="content">
      <div style={{ maxWidth: 720 }}>
        <h2>Your games</h2>
        {session.games.length === 0 && <p className="muted">No games yet. Make one to be its GM, or join one with its name and password.</p>}
        {session.games.map((g) => (
          <button key={g.id} className="side-item card" style={{ marginBottom: 8 }} onClick={() => go(g.id)}>
            <span><strong>{g.room}</strong> <span className="muted">{ruleSets.find((r) => r.ruleSet?.id === g.ruleSetId)?.ruleSet.name ?? g.ruleSetId}</span></span>
            <span className="pill">{g.role === 'gm' ? 'GM' : 'Player'}</span>
          </button>
        ))}
        {error && <div className="card bad">{error}</div>}
        <div className="row" style={{ alignItems: 'flex-start', marginTop: 16 }}>
          <form className="card grow form" onSubmit={submit('/games')}>
            <h3>Make a game</h3>
            <input placeholder="Game name" value={form.room} onChange={set('room')} />
            <input placeholder="Join password for Players" type="password" value={form.password} onChange={set('password')} autoComplete="new-password" />
            <select value={form.ruleSetId} onChange={set('ruleSetId')}>
              {ruleSets.filter((r) => r.ruleSet).map((r) => <option key={r.ruleSet.id} value={r.ruleSet.id}>{r.ruleSet.name}</option>)}
            </select>
            <div><button className="btn primary">Make game (you are its GM)</button></div>
          </form>
          <form className="card grow form" onSubmit={submit('/games/join')}>
            <h3>Join a game</h3>
            <input placeholder="Game name" value={form.room} onChange={set('room')} />
            <input placeholder="Password" type="password" value={form.password} onChange={set('password')} autoComplete="current-password" />
            <div><button className="btn primary">Join as a Player</button></div>
          </form>
        </div>
      </div>
    </div>
  );
}

/** The live table: one WebSocket to the server, which holds the state. */
function useTable(gameId) {
  const [state, setState] = useState({ status: 'connecting', map: null, tokens: [], rolls: [], who: [], error: null });
  const ws = useRef(null);
  const listeners = useRef(new Set());
  useEffect(() => {
    let closed = false, retry = 0, timer = null;
    const open = () => {
      const s = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?game=${gameId}`);
      ws.current = s;
      s.onopen = () => { retry = 0; };
      s.onmessage = (e) => {
        const m = JSON.parse(e.data);
        listeners.current.forEach((f) => f(m));
        setState((st) => {
          switch (m.t) {
            case 'hello': return { ...st, status: 'open', role: m.role, accountId: m.accountId, map: m.map, tokens: m.tokens, fight: m.fight, clock: m.clock, roundSeconds: m.roundSeconds, request: m.request, handouts: m.handouts ?? [], sounds: m.sounds ?? [], fog: m.fog, vision: m.vision, areas: m.areas ?? [], weather: m.weather, players: m.players ?? [], rolls: m.rolls, error: null };
            case 'state': return { ...st, map: m.map, tokens: m.tokens, fight: m.fight, clock: m.clock, roundSeconds: m.roundSeconds, request: m.request, handouts: m.handouts ?? [], sounds: m.sounds ?? [], fog: m.fog, vision: m.vision, areas: m.areas ?? [], weather: m.weather, players: m.players ?? [], error: null };
            case 'roll': return { ...st, rolls: [...st.rolls, m.roll].slice(-100) };
            case 'presence': return { ...st, who: m.who };
            case 'error': return { ...st, error: m.message };
            default: return st;
          }
        });
      };
      s.onclose = () => {
        if (closed) return;
        setState((st) => ({ ...st, status: 'reconnecting' }));
        timer = setTimeout(open, Math.min(10000, 500 * 2 ** retry++));
      };
    };
    open();
    return () => { closed = true; clearTimeout(timer); ws.current?.close(); };
  }, [gameId]);
  const send = (m) => { if (ws.current?.readyState === 1) ws.current.send(JSON.stringify(m)); };
  const listen = (f) => { listeners.current.add(f); return () => listeners.current.delete(f); };
  return [state, send, listen];
}

function Table({ game, rs, session }) {
  const [st, send, listen] = useTable(game.id);
  const [selected, setSelected] = useState(null);
  const [spot, setSpot] = useState(null);
  const [gmImage, setGmImage] = useState(false);
  const [fogTool, setFogTool] = useState(null); // 'reveal' or 'hide' while the GM paints fog
  const [areaDraft, setAreaDraft] = useState(null); // {shape, size, width, color, label, origin} while placing an area
  const [manager, setManager] = useState(false); // the GM's token manager is open
  const [viewing, setViewing] = useState(null); // a Player's token they see through (null: all of theirs)
  const lookThrough = (id) => { setViewing(id); send({ t: 'view', id }); };
  // A new connection starts seeing through all of a Player's tokens, so tell it again after a reconnect.
  useEffect(() => { if (st.status === 'open' && viewing) send({ t: 'view', id: viewing }); }, [st.status]);
  const [fx, setFx] = useState(false); // the GM's map effects dialog is open
  const [sheet, setSheet] = useState(null); // {kind, id}: the Data Set entry of a double-clicked token, open over the map
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') setAreaDraft(null); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const canvas = useRef(null);
  const gm = st.role === 'gm';
  // The GM sees through the token they select (its sight and light), and the usual GM view with none selected.
  useEffect(() => { if (gm && st.status === 'open') send({ t: 'view', id: selected ?? null }); }, [gm, selected, st.status]);

  useEffect(() => listen((m) => { if (m.t === 'ping') canvas.current?.renderer?.ping(m.x, m.y); }), []);

  // A token's bar (hit points in 5e): the Rule Set's state field marked `bar`, shown when its state is sent to us.
  const tokens = useMemo(() => st.tokens.map((t) => {
    const bar = t.entry && t.state && Object.entries(rs.stateSpec(t.entry.kind)).find(([, s]) => s.bar)?.[0];
    return { ...t, movable: gm || t.mine, bar: bar && typeof t.max?.[bar] === 'number' ? { value: t.state[bar], max: t.max[bar] } : null };
  }), [st.tokens, gm, rs]);
  const fog = useMemo(() => st.fog && { ...st.fog, gm }, [st.fog, gm]);
  // While the GM looks through a selected token (vision.as), the map is drawn as that token sees it.
  const lighting = useMemo(() => st.map && st.vision && {
    on: st.vision.on || !!st.vision.as, gm: gm && !st.vision.as, as: st.vision.as ?? null, dark: !!st.map.dark, bounce: st.map.bounce, walls: st.map.walls ?? [], lights: [...(st.map.lights ?? []), ...(st.vision.lights ?? [])], doors: st.vision.doors, viewers: st.vision.viewers,
  }, [st.map, st.vision, gm]);
  const sel = st.tokens.find((t) => t.id === selected);
  const map = st.map;
  const which = gmImage && map?.gm ? 'gm' : 'player';
  const src = map && (map.player || map.gm) ? `/api/games/${game.id}/map/${which}?a=${which === 'gm' ? map.gm : map.player}` : null;

  return (
    <div className="map-split play">
      <div className="map-host">
        <MapCanvas ref={canvas} src={src} grid={map?.grid} tokens={tokens} hotspots={map?.hotspots ?? []} fog={fog} lighting={lighting} areas={st.areas} areaDraft={areaDraft} weather={st.weather} selected={selected}
          onDoorClick={(w) => send({ t: 'door', id: w.id, open: !st.vision?.doors?.[w.id] })}
          onTokenDrop={(id, x, y) => {
            send({ t: 'move', id, x, y });
            // A token you move is the one selected (and, for a Player, the one they see through).
            setSelected(id);
            if (!gm && st.tokens.some((t) => t.id === id && t.mine) && id !== viewing) lookThrough(id);
          }}
          onTokenDoubleClick={(t) => {
            // A double-click opens the token's sheet: the GM any token's, a Player their own.
            if (t.entry && (gm || t.mine)) setSheet({ kind: t.entry.kind, id: t.entry.id });
          }}
          onTokenClick={(t, e) => {
            // While placing an area, a click on a token counts as a click on its middle.
            if (areaDraft && map) {
              const g = map.grid, n = t.size ?? 1;
              return canvas.current?.renderer?.handlers.onCellClick?.({ x: t.x, y: t.y }, e, { x: g.offsetX + (t.x + n / 2) * g.size, y: g.offsetY + (t.y + n / 2) * g.size });
            }
            setSelected(t.id);
            // A Player sees through the token they pick (vision comes from it alone).
            if (!gm && t.mine && t.id !== viewing) lookThrough(t.id);
          }}
          onCellDoubleClick={(cell) => { if (!areaDraft && !(gm && fogTool)) send({ t: 'ping', x: cell.x, y: cell.y }); }}
          onCellDrag={gm && fogTool ? (rect) => send({ t: 'fogArea', rect, hide: fogTool === 'hide' }) : undefined}
          onCellClick={(cell, e, p) => {
            if (areaDraft && p) {
              // Circles and squares sit where you click; cones and lines take a second click to aim them.
              const g = map.grid, h = g.size / 2;
              const at = { x: Math.round((p.x - g.offsetX) / h) * h + g.offsetX, y: Math.round((p.y - g.offsetY) / h) * h + g.offsetY };
              const { origin, label, ...a } = areaDraft;
              if (a.shape === 'circle' || a.shape === 'square') { send({ t: 'placeArea', ...a, label, x: at.x, y: at.y, angle: 0 }); setAreaDraft(null); }
              else if (!origin) setAreaDraft({ ...areaDraft, origin: at });
              else { send({ t: 'placeArea', ...a, label, x: origin.x, y: origin.y, angle: Math.atan2(p.y - origin.y, p.x - origin.x) }); setAreaDraft(null); }
              return;
            }
            if (gm && fogTool) return send({ t: 'fogArea', rect: { x: cell.x, y: cell.y, w: 1, h: 1 }, hide: fogTool === 'hide' });
            const h = map?.hotspots.find((z) => cell.x >= z.x && cell.x < z.x + z.w && cell.y >= z.y && cell.y < z.y + z.h);
            setSpot(h ?? null);
            setSelected(null);
          }} />
        <Clock gm={gm} send={send} clock={st.clock} roundSeconds={st.roundSeconds} fight={!!st.fight}
          fx={gm && map ? { open: fx, toggle: () => setFx(!fx) } : null} />
        {gm && map && fx && (
          <MapFx send={send} map={map} weather={st.weather} vision={st.vision} fog={st.fog} fogTool={fogTool} setFogTool={setFogTool} onClose={() => setFx(false)} />
        )}
        <div className="map-toolbar">
          <strong>{game.room}</strong>
          <span className="muted">{map ? map.name : 'No map on show'}</span>
          {gm && map?.gm && <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={gmImage} onChange={(e) => setGmImage(e.target.checked)} /> GM image</label>}
          {gm && map && <button className={`btn small${manager ? ' primary' : ''}`} onClick={() => setManager(!manager)}>Tokens ({st.tokens.length})</button>}
          {!gm && st.vision?.on && st.tokens.filter((t) => t.mine).length > 1 && (
            <label className="row" style={{ gap: 4 }} title="Whose eyes you see the map through; clicking one of your tokens picks it too">
              <span className="muted">Seeing as</span>
              <select value={viewing ?? ''} onChange={(e) => lookThrough(e.target.value || null)}>
                <option value="">All my tokens</option>
                {st.tokens.filter((t) => t.mine).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
          )}
          <span className="muted">Double-click to ping</span>
          {st.status !== 'open' && <span className="bad">{st.status === 'connecting' ? 'Connecting…' : 'Reconnecting…'}</span>}
        </div>
        {gm && manager && map && (
          <TokenManager rs={rs} send={send} tokens={tokens} players={st.players ?? []} fight={st.fight} selected={selected}
            onPick={(t) => { setSelected(t.id); canvas.current?.renderer?.centerOn(t.x, t.y, t.size ?? 1); }}
            onClose={() => setManager(false)} />
        )}
        {sheet && (
          <div className="sheet-overlay" onClick={(e) => { if (e.target === e.currentTarget) { setSheet(null); send({ t: 'refresh' }); } }}>
            <DataSetsArea key={sheet.id} ruleSet={rs} session={session} only={sheet} onClose={() => { setSheet(null); send({ t: 'refresh' }); }} />
          </div>
        )}
        {spot && (
          <div className="card hotspot-card">
            <div className="row"><strong className="grow">{spot.title || 'Hot spot'}</strong><button className="btn small" onClick={() => setSpot(null)}>✕</button></div>
            {spot.text && <p style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>{spot.text}</p>}
            {gm && !spot.players && <div className="muted">Only you see this hot spot.</div>}
            {gm && st.fog?.on && (
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn small" onClick={() => send({ t: 'fogArea', hotspot: spot.id })}>Reveal this area</button>
                <button className="btn small" onClick={() => send({ t: 'fogArea', hotspot: spot.id, hide: true })}>Cover it</button>
              </div>
            )}
          </div>
        )}
      </div>
      <aside className="sidebar play-side">
        {st.error && <div className="card bad">{st.error}</div>}
        <div className="muted" style={{ marginBottom: 8 }}>
          {gm ? 'You are the GM.' : 'You are a Player.'} At the table: {st.who.map((w) => w.name).join(', ') || '…'}
        </div>
        {st.request && <RequestPrompt key={st.request.id} rs={rs} gm={gm} send={send} request={st.request} />}
        <Fight gm={gm} send={send} fight={st.fight} map={map} onPick={setSelected} />
        {gm && <AskRoll rs={rs} send={send} tokens={st.tokens} />}
        <Handouts rs={rs} gm={gm} send={send} handouts={st.handouts ?? []} />
        <Sounds rs={rs} gm={gm} send={send} sounds={st.sounds ?? []} />
        {gm && <RollTables rs={rs} send={send} />}
        {gm && <ShowMap rs={rs} send={send} map={map} fight={!!st.fight} />}
        {map && <Areas rs={rs} gm={gm} send={send} areas={st.areas ?? []} tokens={st.tokens} grid={map.grid} accountId={st.accountId} draft={areaDraft} setDraft={setAreaDraft} />}
        <AddToken rs={rs} gm={gm} session={session} send={send} />
        {sel && <TokenPanel key={sel.id} t={sel} rs={rs} gm={gm} send={send} tokens={st.tokens} fight={st.fight} onClose={() => setSelected(null)} />}
        <Dice gm={gm} send={send} rolls={st.rolls} presets={rs.dice} />
      </aside>
    </div>
  );
}

const two = (n) => String(n).padStart(2, '0');
/** Day 1 · 08:00:00 from seconds since the start of day 1. */
export const clockText = (s = 0) => `Day ${Math.floor(s / 86400) + 1} · ${two(Math.floor((s % 86400) / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;

/** The game clock; the GM moves it on, and effects run down as rounds pass. */
function Clock({ gm, send, clock, roundSeconds = 6, fight, fx = null }) {
  const [setting, setSetting] = useState(null); // {day, time: 'HH:MM:SS'} while the GM types a time
  if (clock == null) return null;
  const startSet = () => setSetting({ day: Math.floor(clock / 86400) + 1, time: clockText(clock).split(' · ')[1] });
  // Setting the time moves the clock by the difference, so effects run down as they would going forward.
  const applySet = () => {
    const [h = 0, m = 0, sec = 0] = setting.time.split(':').map(Number);
    const to = (Math.max(1, Math.floor(Number(setting.day) || 1)) - 1) * 86400 + h * 3600 + m * 60 + (sec || 0);
    if (Number.isFinite(to) && to !== clock) send({ t: 'advanceClock', seconds: to - clock });
    setSetting(null);
  };
  const steps = [['1 round', roundSeconds], ['1 min', 60], ['10 min', 600], ['1 hour', 3600], ['8 hours', 8 * 3600], ['1 day', 86400]];
  // Sits at the top middle of the map; in a fight time moves on by rounds, so the buttons step aside.
  return (
    <div className="map-clock">
      <span className="row" style={{ gap: 6 }}><SkyIcon seconds={clock} /><span className="mono">{clockText(clock)}</span></span>
      {fx && (
        <button className={`btn fx-button${fx.open ? ' primary' : ''}`} title="Map effects: weather, vision, fog of war, darkness and bounced light" onClick={fx.toggle}>
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z" fill="currentColor" /></svg>
        </button>
      )}
      {gm && !fight && (
        <div className="clock-buttons">
          {steps.map(([label, sec]) => <button key={label} className="btn small" onClick={() => send({ t: 'advanceClock', seconds: sec })}>+{label}</button>)}
          <button className="btn small" title="Go back a minute" onClick={() => send({ t: 'advanceClock', seconds: -60 })}>−1 min</button>
          <button className={`btn small${setting ? ' primary' : ''}`} title="Set the day and time" onClick={setting ? () => setSetting(null) : startSet}>Set…</button>
        </div>
      )}
      {gm && !fight && setting && (
        <div className="row clock-set" style={{ gap: 6 }}>
          <label className="row" style={{ gap: 4 }}>Day <input type="number" min={1} style={{ width: 64 }} value={setting.day} onChange={(e) => setSetting({ ...setting, day: e.target.value })} /></label>
          <input type="time" step={1} value={setting.time} onChange={(e) => setSetting({ ...setting, time: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter') applySet(); }} />
          <button className="btn small primary" onClick={applySet}>Set</button>
          <button className="btn small" onClick={() => setSetting(null)}>Cancel</button>
        </div>
      )}
    </div>
  );
}

/**
 * The sky beside the game clock: the sun crosses an arc from 6:00 (rising on the left) to 18:00 (setting on the
 * right), then the moon does the same through the night. Below the horizon it is cut off, so it rises and sets.
 */
function SkyIcon({ seconds }) {
  const t = ((((seconds % 86400) + 86400) % 86400) / 3600); // hours, 0 to 24
  const day = t >= 6 && t < 18;
  const f = day ? (t - 6) / 12 : ((t + 6) % 24) / 12; // 0 at rising, 1 at setting
  const W = 40, H = 22, R = 15, cx = W / 2, base = 19;
  // A little under the horizon at the ends, so it comes up over it and goes down behind it.
  const a = Math.PI * (1 - f);
  const x = cx + Math.cos(a) * R, y = base + 3 - Math.sin(a) * (R + 3);
  const low = Math.sin(a) < 0.35; // near the horizon: a warmer sun
  const label = `${day ? 'Day' : 'Night'}: the ${day ? 'sun' : 'moon'} ${f < 0.15 ? 'is rising' : f > 0.85 ? 'is setting' : 'is up'}`;
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-label={label}><title>{label}</title>
      <defs><clipPath id="sky-above"><rect x="0" y="0" width={W} height={base} /></clipPath></defs>
      <path d={`M ${cx - R} ${base} A ${R} ${R} 0 0 1 ${cx + R} ${base}`} fill="none" stroke="rgba(255,255,255,0.18)" strokeDasharray="2 2" />
      <g clipPath="url(#sky-above)">
        {day ? (
          <circle cx={x} cy={y} r="4.5" fill={low ? '#ff9a3c' : '#ffc83d'} />
        ) : (
          <g transform={`translate(${x - 5} ${y - 5}) scale(0.42)`}>
            <path d="M15.5 3.5a8.5 8.5 0 1 0 5 15.4A7 7 0 0 1 15.5 3.5z" fill="#c9d6ff" />
          </g>
        )}
      </g>
      <line x1="2" y1={base} x2={W - 2} y2={base} stroke="rgba(255,255,255,0.45)" strokeWidth="1" />
    </svg>
  );
}

/** The fight: initiative order, whose turn it is, how far the active token has moved, and the round. */
function Fight({ gm, send, fight, map, onPick }) {
  if (!fight) {
    return gm && map ? (
      <div className="card">
        <div className="row"><h4 className="grow" style={{ margin: 0 }}>Fight</h4>
          <button className="btn primary small" onClick={() => send({ t: 'startFight' })} title="Every token on the map joins; the GM's roll initiative now, Players roll their own">Start fight</button></div>
      </div>
    ) : null;
  }
  const active = fight.order.find((o) => o.id === fight.active);
  const myTurn = active?.mine;
  return (
    <div className="card fight">
      <div className="row"><h4 className="grow" style={{ margin: 0 }}>Fight · Round {fight.round}</h4>
        {gm && <button className="btn small" onClick={() => send({ t: 'endFight' })}>End fight</button>}</div>
      <ol className="fight-order">
        {fight.order.map((o) => (
          <li key={o.id} className={o.id === fight.active ? 'active' : ''}>
            <button className="linklike grow" onClick={() => onPick(o.id)}>{o.name}</button>
            {o.id === fight.active && o.speed != null && <span className="muted" title="Moved this turn">{o.moved}/{o.speed} ft.</span>}
            {gm ? (
              <input type="number" className="init" value={o.init ?? ''} placeholder="–" title="Initiative"
                onChange={(e) => send({ t: 'setInitiative', id: o.id, value: e.target.value === '' ? null : Math.trunc(Number(e.target.value)) })} />
            ) : o.init != null ? <span className="init">{o.init}</span> : null}
            {o.init == null && (gm || o.mine) && <button className="btn small" onClick={() => send({ t: 'rollInitiative', id: o.id })}>Roll</button>}
            {gm && <button className="btn small" title="Take out of the fight" onClick={() => send({ t: 'joinFight', id: o.id, join: false })}>✕</button>}
          </li>
        ))}
      </ol>
      {active && (gm || myTurn) && <button className="btn primary" onClick={() => send({ t: 'nextTurn' })}>{myTurn ? 'End my turn' : `End ${active.name}'s turn`}</button>}
      {!active && <div className="muted">Waiting for initiative rolls.</div>}
    </div>
  );
}

/** The GM asks tokens for a roll, such as a saving throw against a DC. */
function AskRoll({ rs, send, tokens }) {
  const kinds = Object.keys(rs.kinds).filter((k) => rs.kinds[k].token);
  const rolls = Object.entries(rs.rolls).filter(([, r]) => (r.kinds ?? []).some((k) => kinds.includes(k)));
  const [open, setOpen] = useState(false);
  const [rollId, setRollId] = useState(rolls.find(([id]) => id === 'savingThrow')?.[0] ?? rolls[0]?.[0] ?? '');
  const [params, setParams] = useState({});
  const [dc, setDc] = useState('');
  const [secretDc, setSecretDc] = useState(false);
  const [secretResults, setSecretResults] = useState(false);
  const [text, setText] = useState('');
  const [targets, setTargets] = useState([]);
  const roll = rs.rolls[rollId];
  const able = tokens.filter((t) => t.entry && (roll?.kinds ?? []).includes(t.entry.kind));
  // Params marked `roller` (5e's roll mode, an edge) are the roller's to pick; the GM fixes the rest, such as the ability.
  const fixedRoll = roll && { ...roll, params: Object.fromEntries(Object.entries(roll.params ?? {}).filter(([, spec]) => !spec.roller)) };
  const toggle = (id) => setTargets(targets.includes(id) ? targets.filter((x) => x !== id) : [...targets, id]);
  if (!open) return <div className="card"><div className="row"><h4 className="grow" style={{ margin: 0 }}>Ask for a roll</h4><button className="btn small" onClick={() => setOpen(true)}>Open</button></div></div>;
  return (
    <div className="card ask-roll">
      <div className="row"><h4 className="grow" style={{ margin: 0 }}>Ask for a roll</h4><button className="btn small" onClick={() => setOpen(false)}>✕</button></div>
      <div className="row" style={{ marginTop: 8 }}>
        <select value={rollId} onChange={(e) => { setRollId(e.target.value); setParams({}); }}>
          {rolls.map(([id, r]) => <option key={id} value={id}>{r.label}</option>)}
        </select>
        {fixedRoll && <ParamInputs rs={rs} roll={fixedRoll} params={params} setParams={setParams} />}
      </div>
      <div className="row" style={{ marginTop: 6 }}>
        <label className="row" style={{ gap: 4 }}>DC <input type="number" min={0} max={100} style={{ width: 64 }} value={dc} placeholder="none" onChange={(e) => setDc(e.target.value)} /></label>
        <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={secretDc} disabled={dc === ''} onChange={(e) => setSecretDc(e.target.checked)} />Secret DC</label>
        <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={secretResults} onChange={(e) => setSecretResults(e.target.checked)} />Secret results</label>
      </div>
      <input style={{ marginTop: 6, width: '100%' }} maxLength={120} placeholder="What for? (optional)" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row" style={{ marginTop: 6 }}>
        <span className="grow muted">Who rolls</span>
        <button className="linklike" onClick={() => setTargets(able.filter((t) => t.owner != null).map((t) => t.id))}>The party</button>
        <button className="linklike" onClick={() => setTargets(able.map((t) => t.id))}>Everyone</button>
        <button className="linklike" onClick={() => setTargets([])}>No one</button>
      </div>
      <div className="ask-targets">
        {able.length === 0 && <span className="muted">No tokens on the map can make this roll.</span>}
        {able.map((t) => (
          <label key={t.id} className="row" style={{ gap: 4 }}><input type="checkbox" checked={targets.includes(t.id)} onChange={() => toggle(t.id)} />{t.name}{t.hidden ? ' (hidden)' : ''}</label>
        ))}
      </div>
      <button className="btn primary" style={{ marginTop: 8 }} disabled={!targets.some((id) => able.some((t) => t.id === id))}
        onClick={() => send({ t: 'request', roll: rollId, params: Object.fromEntries(Object.entries(fixedRoll.params).map(([n, spec]) => [n, params[n] ?? rs.defaultOf(spec)])), dc: dc === '' ? null : Math.trunc(Number(dc)), secretDc, secretResults, text, targets: targets.filter((id) => able.some((t) => t.id === id)) })}>Ask</button>
    </div>
  );
}

/** The open request: who has rolled, and a Roll button for each token this member rolls for. */
function RequestPrompt({ rs, gm, send, request: r }) {
  const roll = rs.rolls[r.roll];
  const open = roll && { ...roll, params: Object.fromEntries(Object.entries(roll.params ?? {}).filter(([n]) => !(n in r.params))) };
  const [params, setParams] = useState({});
  const waiting = r.targets.filter((x) => !x.done);
  const mineToRoll = r.targets.filter((x) => x.canRoll);
  return (
    <div className={`card request${mineToRoll.length && !gm ? ' my-turn' : ''}`}>
      <div className="row"><h4 className="grow" style={{ margin: 0 }}>The GM asks for {r.label}{r.dc != null ? ` · DC ${r.dc}` : r.secretDc ? ' · secret DC' : ''}</h4>
        {gm && <button className="btn small" onClick={() => send({ t: 'closeRequest' })}>Close</button>}</div>
      {r.text && <p style={{ margin: '6px 0' }}>{r.text}</p>}
      <ul className="request-targets">
        {r.targets.map((x) => (
          <li key={x.id} className="row">
            <span className="grow">{x.name}</span>
            {x.done ? (x.total != null ? <span className={x.ok === true ? 'good' : x.ok === false ? 'bad' : ''}>{x.total}{x.ok === true ? ' ✓' : x.ok === false ? ' ✗' : ''}</span> : <span className="muted">rolled</span>)
              : x.canRoll ? <button className="btn small primary" onClick={() => send({ t: 'answerRequest', token: x.id, params })}>Roll</button>
              : <span className="muted">waiting</span>}
          </li>
        ))}
      </ul>
      {mineToRoll.length > 0 && open && Object.keys(open.params).length > 0 && <div className="row"><ParamInputs rs={rs} roll={open} params={params} setParams={setParams} /></div>}
      {gm && waiting.length > 0 && <button className="btn small" style={{ marginTop: 6 }} title="Roll for every token that hasn't rolled yet" onClick={() => send({ t: 'rollRest' })}>Roll the rest</button>}
      {r.secretResults && !gm && <div className="muted">Only the GM sees the results.</div>}
    </div>
  );
}

/** Handouts: the GM shares story pages and files; everyone at the table can read them. */
function Handouts({ rs, gm, send, handouts }) {
  const [reading, setReading] = useState(null);
  const [pages, setPages] = useState([]);
  const [files, setFiles] = useState([]);
  const [pick, setPick] = useState('');
  useEffect(() => {
    if (!gm) return;
    get('/modules').then(async (r) => {
      const mods = await Promise.all(r.modules.filter((m) => m.ruleSetId === rs.id).map((m) => get(`/modules/${m.id}`)));
      setPages(mods.flatMap((m) => m.data.story.map((p) => ({ key: `page|${m.id}|${p.id}`, label: `${m.name}: ${p.title}` }))));
    }).catch(() => {});
    get('/library/all').then((r) => setFiles(r.assets.filter((a) => a.kind !== 'font').map((a) => ({ key: `asset|${a.id}`, label: a.name })))).catch(() => {});
  }, [gm, rs.id]);
  const shown = handouts.find((h) => h.id === reading);
  const share = () => {
    const [kind, a, b] = pick.split('|');
    send(kind === 'page' ? { t: 'share', page: { moduleId: a, pageId: b } } : { t: 'share', asset: Number(a) });
    setPick('');
  };
  if (!gm && handouts.length === 0) return null;
  return (
    <div className="card">
      <h4>Handouts</h4>
      {handouts.length === 0 && <div className="muted">Nothing shared yet.</div>}
      <ul className="handouts">
        {handouts.map((h) => (
          <li key={h.id} className="row">
            <button className="linklike grow" onClick={() => setReading(reading === h.id ? null : h.id)}>{h.title}</button>
            <span className="muted">{h.kind === 'page' ? 'page' : h.assetKind}</span>
            {gm && <button className="btn small" title="Stop sharing" onClick={() => send({ t: 'unshare', id: h.id })}>✕</button>}
          </li>
        ))}
      </ul>
      {gm && (
        <div className="row" style={{ marginTop: 6 }}>
          <select className="grow" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Share a story page or file…</option>
            {pages.length > 0 && <optgroup label="Story pages">{pages.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</optgroup>}
            {files.length > 0 && <optgroup label="Files">{files.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</optgroup>}
          </select>
          <button className="btn" disabled={!pick} onClick={share}>Share</button>
        </div>
      )}
      {shown && (
        <div className="handout-reader">
          <div className="row"><strong className="grow">{shown.title}</strong><button className="btn small" onClick={() => setReading(null)}>✕</button></div>
          {shown.kind === 'page' ? <Markdown text={shown.text} />
            : shown.assetKind === 'image' ? <a href={shown.url} target="_blank" rel="noreferrer"><img src={shown.url} alt={shown.title} /></a>
            : shown.assetKind === 'audio' ? <audio controls src={shown.url} />
            : <a href={shown.url} target="_blank" rel="noreferrer">Open {shown.title}</a>}
        </div>
      )}
    </div>
  );
}

const SHAPE_NAMES = { circle: 'Circle', cone: 'Cone', line: 'Line', square: 'Square' };

/**
 * Areas on the map (a spell's sphere, cone, line or cube): pick a shape and size, or take them from an entry
 * whose kind has an area (a spell), then click the map. Each area lists the tokens in it.
 */
function Areas({ rs, gm, send, areas, tokens, grid, accountId, draft, setDraft }) {
  const kinds = Object.keys(rs.kinds).filter((k) => rs.hasArea(k));
  const [entries, setEntries] = useState([]);
  const [form, setForm] = useState({ shape: 'circle', size: 20, width: 5, color: '#e85d3a', label: '' });
  useEffect(() => {
    Promise.all(kinds.map((k) => get(`/datasets/${encodeURIComponent(rs.id)}/${k}`).then((r) => r.entries)))
      .then((all) => setEntries(all.flat())).catch(() => {});
  }, [rs.id]);
  const fromEntry = async (id) => {
    if (!id) return;
    const e = await get(`/datasets/${encodeURIComponent(rs.id)}/entry/${id}`);
    const a = rs.areaOf(e.kind, e.data);
    if (a) setForm({ ...form, ...a, label: e.title });
    else setForm({ ...form, label: e.title });
  };
  const set = (k) => (e) => setForm({ ...form, [k]: k === 'size' || k === 'width' ? Math.max(1, Number(e.target.value) || 1) : e.target.value });
  return (
    <div className="card">
      <h4>Areas</h4>
      {entries.length > 0 && (
        <select style={{ width: '100%', marginBottom: 6 }} value="" onChange={(e) => fromEntry(e.target.value)}>
          <option value="">From a {kinds.map((k) => rs.kinds[k].label.toLowerCase()).join(' or ')}…</option>
          {entries.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
        </select>
      )}
      <div className="row">
        <select value={form.shape} onChange={set('shape')}>{Object.entries(SHAPE_NAMES).map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>
        <label className="row" style={{ gap: 4 }} title={form.shape === 'circle' ? 'Radius' : form.shape === 'square' ? 'Side' : 'Length'}>
          <input type="number" min={1} max={1000} style={{ width: 56 }} value={form.size} onChange={set('size')} /> ft.</label>
        {form.shape === 'line' && <label className="row" style={{ gap: 4 }} title="Width"><input type="number" min={1} max={100} style={{ width: 48 }} value={form.width} onChange={set('width')} /> wide</label>}
        <input type="color" value={form.color} onChange={set('color')} title="Color" />
      </div>
      <div className="row" style={{ marginTop: 6 }}>
        <input className="grow" maxLength={60} placeholder="Label (optional)" value={form.label} onChange={set('label')} />
        {draft ? <button className="btn small" onClick={() => setDraft(null)}>Cancel</button>
          : <button className="btn primary small" onClick={() => setDraft({ ...form, origin: null })}>Place</button>}
      </div>
      {draft && <p className="muted" style={{ margin: '6px 0 0' }}>{draft.shape === 'cone' || draft.shape === 'line' ? (draft.origin ? 'Click where it points.' : 'Click where it starts.') : 'Click its center on the map.'} Esc cancels.</p>}
      {areas.length > 0 && (
        <ul className="handouts">
          {areas.map((a) => {
            const inside = tokens.filter((t) => touches(a, grid, t)).map((t) => t.name);
            return (
              <li key={a.id} className="row" style={{ alignItems: 'flex-start' }}>
                <span className="swatch" style={{ background: a.color }} />
                <span className="grow">{a.label || SHAPE_NAMES[a.shape]} <span className="muted">· {a.size} ft.{inside.length ? ` · ${inside.join(', ')}` : ' · nobody in it'}</span></span>
                {(gm || a.owner === accountId) && <button className="btn small" title="Take it away" onClick={() => send({ t: 'removeArea', id: a.id })}>✕</button>}
              </li>
            );
          })}
        </ul>
      )}
      {gm && areas.length > 1 && <button className="btn small" onClick={() => send({ t: 'clearAreas' })}>Clear all areas</button>}
    </div>
  );
}

/** The GM sets the weather over the map. */
function Weather({ send, weather }) {
  const w = weather ?? { kind: 'none', strength: 2 };
  return (
    <div className="card">
      <div className="row">
        <h4 className="grow" style={{ margin: 0 }}>Weather</h4>
        <select value={w.kind} onChange={(e) => send({ t: 'weather', kind: e.target.value, strength: w.strength })}>
          {[['none', 'Clear'], ['rain', 'Rain'], ['snow', 'Snow'], ['fog', 'Fog'], ['ash', 'Ash and embers']].map(([id, n]) => <option key={id} value={id}>{n}</option>)}
        </select>
        {w.kind !== 'none' && (
          <select value={w.strength} onChange={(e) => send({ t: 'weather', kind: w.kind, strength: Number(e.target.value) })}>
            <option value={1}>Light</option><option value={2}>Steady</option><option value={3}>Heavy</option>
          </select>
        )}
      </div>
    </div>
  );
}

/**
 * The GM's map effects, in a dialog under the clock: weather, vision, fog of war, and the map on show's darkness
 * and bounced light (for this table only; the module keeps its own).
 */
function MapFx({ send, map, weather, vision, fog, fogTool, setFogTool, onClose }) {
  const [bounce, setBounce] = useState(map.bounce ?? 50);
  useEffect(() => setBounce(map.bounce ?? 50), [map.bounce]);
  const sendBounce = () => { if (bounce !== (map.bounce ?? 50)) send({ t: 'mapFx', bounce }); };
  return (
    <div className="card map-fx">
      <div className="row"><strong className="grow">Map effects</strong><button className="btn small" onClick={onClose}>✕</button></div>
      <Weather send={send} weather={weather} />
      <div className="card">
        <div className="row">
          <h4 className="grow" style={{ margin: 0 }}>Darkness</h4>
          <label className="row" style={{ gap: 4 }} title="Only lights and darkvision show on a dark map">
            <input type="checkbox" checked={!!map.dark} onChange={(e) => send({ t: 'mapFx', dark: e.target.checked })} />Dark map
          </label>
        </div>
        <label className="row" style={{ gap: 6, marginTop: 8, opacity: map.dark ? 1 : 0.5 }} title="Light bounced off walls: a soft glow near lit walls and around corners. Looks only.">
          <span>Light bounce</span>
          <input className="grow" type="range" min={0} max={100} step={5} value={bounce} disabled={!map.dark}
            onChange={(e) => setBounce(Number(e.target.value))} onPointerUp={sendBounce} onKeyUp={sendBounce} onBlur={sendBounce} />
          <span className="mono" style={{ width: 40, textAlign: 'right' }}>{bounce}%</span>
        </label>
      </div>
      <Vision send={send} map={map} vision={vision} />
      <Fog send={send} fog={fog} vision={vision} tool={fogTool} setTool={setFogTool} />
    </div>
  );
}

/** The GM turns vision on or off: Players then see only what their tokens see, by walls and light. */
function Vision({ send, map, vision }) {
  const walls = map.walls?.length ?? 0, doors = (map.walls ?? []).filter((w) => w.door).length, lights = map.lights?.length ?? 0;
  return (
    <div className="card">
      <div className="row">
        <h4 className="grow" style={{ margin: 0 }}>Vision</h4>
        <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={!!vision?.on} onChange={(e) => send({ t: 'vision', on: e.target.checked })} />On</label>
      </div>
      <p className="muted" style={{ margin: '6px 0 0' }}>
        {map.dark ? 'A dark map' : 'A lit map'}: {walls - doors} walls, {doors} doors, {lights} lights.
        {vision?.on ? ' Players see only what their tokens see, and walls stop their moves. Click a door to open or close it.' : ' Players see the whole map.'}
      </p>
    </div>
  );
}

/**
 * The GM's fog of war tools: fog on or off, how dark explored places the Players don't see now are, and painting
 * cells revealed or covered on the map.
 */
function Fog({ send, fog, vision, tool, setTool }) {
  const on = !!fog?.on;
  const pick = (t) => setTool(tool === t ? null : t);
  const [dim, setDim] = useState(fog?.dim ?? 50);
  useEffect(() => setDim(fog?.dim ?? 50), [fog?.dim]);
  const sendDim = (v) => { const n = Math.max(0, Math.min(100, Math.round(Number(v)))); if (Number.isFinite(n) && n !== (fog?.dim ?? 50)) send({ t: 'fog', dim: n }); };
  return (
    <div className="card">
      <div className="row">
        <h4 className="grow" style={{ margin: 0 }}>Fog of war</h4>
        <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={on} onChange={(e) => { send({ t: 'fog', on: e.target.checked }); if (!e.target.checked) setTool(null); }} />On</label>
      </div>
      {on && (
        <>
          <label className="row" style={{ gap: 6, marginTop: 8, opacity: vision?.on ? 1 : 0.5 }}
            title="How dark places the Players explored, but don't see now, are drawn (100% is black)">
            <span className="grow">Explored, out of sight</span>
            <input type="number" min={0} max={100} step={5} value={dim} style={{ width: 64 }} disabled={!vision?.on}
              onChange={(e) => { setDim(e.target.value); if (e.target.value !== '') sendDim(e.target.value); }}
              onBlur={(e) => sendDim(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') sendDim(e.target.value); }} />
            <span>% dark</span>
          </label>
          <div className="row" style={{ marginTop: 8 }}>
            <button className={`btn small${tool === 'reveal' ? ' btn-on' : ''}`} onClick={() => pick('reveal')}>Reveal</button>
            <button className={`btn small${tool === 'hide' ? ' btn-on' : ''}`} onClick={() => pick('hide')}>Cover</button>
            <span className="grow" />
            <button className="btn small" onClick={() => confirm('Cover the whole map again?') && send({ t: 'fogReset' })}>Cover all</button>
          </div>
          <p className="muted" style={{ margin: '6px 0 0' }}>
            {tool ? `Click a cell or drag a rectangle to ${tool === 'reveal' ? 'reveal' : 'cover'} it; Alt-drag pans.` : 'Pick Reveal or Cover, or click a hot spot to reveal its area.'}
            {' '}Players see {fog.cells.length ? `${fog.cells.length} revealed cells` : 'nothing yet'}.
            {vision?.on ? ' With vision on, what their characters see is revealed as they explore.' : ' Turn vision on to reveal what their characters see as they explore.'}
          </p>
        </>
      )}
    </div>
  );
}

/** The modules of a Rule Set, loaded once for the GM's panels. */
function useModules(rs) {
  const [mods, setMods] = useState([]);
  useEffect(() => {
    get('/modules').then(async (r) => {
      setMods(await Promise.all(r.modules.filter((m) => m.ruleSetId === rs.id).map((m) => get(`/modules/${m.id}`))));
    }).catch(() => {});
  }, [rs.id]);
  return mods;
}

/** The GM rolls on a module's roll tables; the log shows the result. */
function RollTables({ rs, send }) {
  const mods = useModules(rs);
  const [pick, setPick] = useState('');
  const [secret, setSecret] = useState(false);
  const options = mods.flatMap((m) => (m.data.tables ?? []).map((t) => ({ key: `${m.id}|${t.id}`, label: `${m.name}: ${t.name} (${t.formula})` })));
  if (!options.length) return null;
  return (
    <div className="card">
      <h4>Roll tables</h4>
      <div className="row">
        <select className="grow" value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">Pick a table…</option>
          {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>
        <button className="btn primary" disabled={!pick} onClick={() => { const [moduleId, tableId] = pick.split('|'); send({ t: 'rollTable', moduleId, tableId, secret }); }}>Roll</button>
      </div>
      <label className="row" style={{ marginTop: 6, gap: 6 }}><input type="checkbox" checked={secret} onChange={(e) => setSecret(e.target.checked)} /> Secret (only you see it)</label>
    </div>
  );
}

/**
 * Sounds the GM plays from a module's playlists, heard by everyone at the table. Each player can mute them or set
 * their own volume. A browser may hold sound back until the page has been clicked once.
 */
function Sounds({ rs, gm, send, sounds }) {
  const [mine, setMine] = useState(() => Number(localStorage.getItem('vtt.soundVolume') ?? 1));
  const [blocked, setBlocked] = useState(false);
  const players = useRef(new Map()); // sound id -> Audio
  useEffect(() => {
    const live = new Set(sounds.map((x) => x.id));
    for (const [id, a] of players.current) if (!live.has(id)) { a.pause(); a.src = ''; players.current.delete(id); }
    for (const x of sounds) {
      let a = players.current.get(x.id);
      if (!a) {
        a = new Audio(x.url);
        a.loop = x.repeat;
        // A sound that started a while ago (a late joiner) picks up where it is, when it repeats.
        a.addEventListener('loadedmetadata', () => { if (x.repeat && a.duration) a.currentTime = ((Date.now() - x.at) / 1000) % a.duration; }, { once: true });
        players.current.set(x.id, a);
        a.play().catch(() => setBlocked(true));
      }
      a.volume = Math.max(0, Math.min(1, x.volume * mine));
    }
  }, [sounds, mine]);
  useEffect(() => () => { for (const a of players.current.values()) { a.pause(); a.src = ''; } players.current.clear(); }, []);
  const setVolume = (v) => { setMine(v); localStorage.setItem('vtt.soundVolume', String(v)); };
  const resume = () => { setBlocked(false); for (const a of players.current.values()) a.play().catch(() => setBlocked(true)); };
  if (!gm && sounds.length === 0) return null;
  return (
    <div className="card">
      <div className="row"><h4 className="grow" style={{ margin: 0 }}>Sound</h4>
        <input type="range" min="0" max="1" step="0.05" value={mine} onChange={(e) => setVolume(Number(e.target.value))} title="Your volume" style={{ width: 90 }} />
      </div>
      {blocked && <button className="btn small" style={{ marginTop: 6 }} onClick={resume}>The browser held the sound back: play it</button>}
      {sounds.length === 0 && <div className="muted">Nothing playing.</div>}
      <ul className="handouts">
        {sounds.map((x) => (
          <li key={x.id} className="row">
            <span className="grow">♪ {x.name}{x.repeat ? ' (repeats)' : ''}</span>
            {gm && <button className="btn small" onClick={() => send({ t: 'stopSound', id: x.id })}>Stop</button>}
          </li>
        ))}
      </ul>
      {gm && <PlaySound rs={rs} send={send} anyPlaying={sounds.length > 0} />}
    </div>
  );
}

function PlaySound({ rs, send, anyPlaying }) {
  const mods = useModules(rs);
  const [pick, setPick] = useState('');
  const options = mods.flatMap((m) => (m.data.playlists ?? []).flatMap((pl) => pl.sounds.map((x) => ({ key: `${m.id}|${pl.id}|${x.id}`, label: `${pl.name}: ${x.name}` }))));
  return (
    <>
      <div className="row" style={{ marginTop: 6 }}>
        <select className="grow" value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">{options.length ? 'Pick a sound…' : 'Add playlists in the Module Editor'}</option>
          {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>
        <button className="btn primary" disabled={!pick} onClick={() => { const [moduleId, playlistId, soundId] = pick.split('|'); send({ t: 'playSound', moduleId, playlistId, soundId }); }}>Play</button>
      </div>
      {anyPlaying && <button className="btn small" style={{ marginTop: 6 }} onClick={() => send({ t: 'stopSound' })}>Stop all</button>}
    </>
  );
}

function ShowMap({ rs, send, map, fight }) {
  const [mods, setMods] = useState([]);
  const [pick, setPick] = useState('');
  useEffect(() => {
    get('/modules').then(async (r) => {
      setMods(await Promise.all(r.modules.filter((m) => m.ruleSetId === rs.id).map((m) => get(`/modules/${m.id}`))));
    }).catch(() => {});
  }, [rs.id]);
  const options = mods.flatMap((m) => m.data.maps.map((mp) => ({ key: `${m.id}|${mp.id}`, label: `${m.name}: ${mp.name}` })));
  return (
    <div className="card">
      <h4>Map on show</h4>
      <div className="row">
        <select className="grow" value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">{options.length ? 'Pick a module map…' : 'Make maps in the Module Editor'}</option>
          {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>
        <button className="btn primary" disabled={!pick} onClick={() => { const [moduleId, mapId] = pick.split('|'); send({ t: 'showMap', moduleId, mapId }); }}>Show</button>
      </div>
      {map && <p className="muted" style={{ marginTop: 6, marginBottom: 0 }}>Showing a map resets its tokens to the module's placements; Players' own tokens stay.</p>}
      {map && !fight && <button className="btn small" style={{ marginTop: 8 }} title="Effects with rounds left lose one; those at 0 end" onClick={() => send({ t: 'endRound' })}>End round</button>}
    </div>
  );
}

function AddToken({ rs, gm, session, send }) {
  const [entries, setEntries] = useState([]);
  const [pick, setPick] = useState('');
  const kinds = Object.keys(rs.kinds).filter((k) => rs.kinds[k].token);
  useEffect(() => {
    Promise.all(kinds.map((k) => get(`/datasets/${encodeURIComponent(rs.id)}/${k}`).then((r) => r.entries)))
      .then((all) => setEntries(all.flat())).catch(() => {});
  }, [rs.id]);
  const mine = gm ? entries : entries.filter((e) => e.owner === session.user.name);
  return (
    <div className="card">
      <h4>{gm ? 'Add a token' : 'Put your character on the map'}</h4>
      <div className="row">
        <select className="grow" value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">{mine.length ? 'Pick…' : gm ? 'Make entries in Data Sets' : 'Make a character in Data Sets'}</option>
          {mine.map((e) => <option key={e.id} value={e.id}>{e.title} ({rs.kinds[e.kind].label})</option>)}
        </select>
        <button className="btn" disabled={!pick} onClick={() => send({ t: 'addToken', entryId: pick, x: 2, y: 2 })}>Add</button>
      </div>
    </div>
  );
}

function ParamInputs({ rs, roll, params, setParams, choices = {} }) {
  return Object.entries(roll.params ?? {}).map(([n, spec]) => {
    if (spec.type === 'choice') {
      const opts = choices[n] ?? [];
      return (
        <select key={n} value={params[n] ?? opts[0]?.id ?? ''} title={spec.label} onChange={(e) => setParams({ ...params, [n]: e.target.value })}>
          {opts.length === 0 && <option value="">No {(spec.label ?? n).toLowerCase()}</option>}
          {opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      );
    }
    const s = rs.resolve(spec);
    const v = params[n] ?? rs.defaultOf(spec);
    if (s.type === 'int' || s.type === 'number') return (
      <label key={n} className="row" style={{ gap: 4 }}>{s.label}
        <input type="number" style={{ width: 64 }} min={s.min} max={s.max} value={v ?? ''} onChange={(e) => setParams({ ...params, [n]: e.target.value === '' ? null : Number(e.target.value) })} />
      </label>
    );
    if (s.type === 'enum') return (
      <select key={n} value={v ?? ''} title={s.label} onChange={(e) => setParams({ ...params, [n]: e.target.value || null })}>
        {s.optional && <option value="">{s.label}: none</option>}
        {rs.enumValues(s).map((x) => <option key={x.id} value={x.id}>{x.name ?? x.id}</option>)}
      </select>
    );
    if (s.type === 'bool') return <label key={n} className="row" style={{ gap: 4 }}><input type="checkbox" checked={!!v} onChange={(e) => setParams({ ...params, [n]: e.target.checked })} />{s.label}</label>;
    return null;
  });
}

/**
 * The GM's token manager: every token on the map in one list, to find one (the map moves to it), show or hide
 * it, and take it away. Hidden tokens, tokens in the fight and Players' tokens are marked.
 */
function TokenManager({ rs, send, tokens, players, fight, selected, onPick, onClose }) {
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState('name');
  const q = filter.trim().toLowerCase();
  const kindOf = (t) => rs.kinds[t.entry?.kind]?.label ?? '';
  const list = tokens
    .filter((t) => !q || t.name.toLowerCase().includes(q) || kindOf(t).toLowerCase().includes(q))
    .sort((a, b) => sort === 'kind' ? kindOf(a).localeCompare(kindOf(b)) || a.name.localeCompare(b.name)
      : sort === 'place' ? a.y - b.y || a.x - b.x : a.name.localeCompare(b.name));
  const hidden = tokens.filter((t) => t.hidden).length;
  return (
    <div className="card token-manager">
      <div className="row">
        <strong className="grow">Tokens on this map ({tokens.length}{hidden ? `, ${hidden} hidden` : ''})</strong>
        <button className="btn small" onClick={onClose}>✕</button>
      </div>
      <div className="row" style={{ margin: '8px 0' }}>
        <input className="grow" placeholder="Find by name or kind" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <select value={sort} onChange={(e) => setSort(e.target.value)} title="Order">
          <option value="name">By name</option>
          <option value="kind">By kind</option>
          <option value="place">By place</option>
        </select>
      </div>
      {list.length === 0 && <div className="muted">{tokens.length ? 'No token matches.' : 'No tokens on the map yet.'}</div>}
      <table className="token-list">
        <tbody>
          {list.map((t) => (
            <tr key={t.id} className={t.id === selected ? 'on' : ''}>
              <td><span className="dot" style={{ background: t.color }} /></td>
              <td className="grow">
                <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                  <button className="link" onClick={() => onPick(t)} title="Select it and move the map to it">{t.name}</button>
                  <select className="owner" style={{ marginLeft: 'auto' }} value={t.owner ?? ''} title="Who plays this token"
                    onChange={(e) => send({ t: 'edit', id: t.id, patch: { owner: e.target.value === '' ? null : Number(e.target.value) } })}>
                    <option value="">GM</option>
                    {players.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    {t.owner != null && !players.some((p) => p.id === t.owner) && <option value={t.owner}>Someone gone</option>}
                  </select>
                </div>
                {(t.hidden || fight?.order.some((o) => o.id === t.id)) && (
                  <div className="muted small">
                    {[t.hidden && 'hidden', fight?.order.some((o) => o.id === t.id) && 'in the fight'].filter(Boolean).join(' · ')}
                  </div>
                )}
              </td>
              <td className="muted small">{t.bar ? `${t.bar.value}/${t.bar.max}` : ''}</td>
              <td className="muted small">{t.x},{t.y}</td>
              <td>
                <button className="btn small" title={t.hidden ? 'Show to Players' : 'Hide from Players'}
                  onClick={() => send({ t: 'edit', id: t.id, patch: { hidden: !t.hidden } })}>{t.hidden ? 'Show' : 'Hide'}</button>
              </td>
              <td><button className="btn small" title="Take it off the map" onClick={() => { if (confirm(`Take ${t.name} off the map?`)) send({ t: 'remove', id: t.id }); }}>✕</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TokenPanel({ t, rs, gm, send, tokens, fight, onClose }) {
  const mayAct = gm || t.mine;
  const kind = t.entry?.kind;
  const rolls = kind ? rs.rollsFor(kind) : [];
  const [rollId, setRollId] = useState(rolls[0]?.[0] ?? '');
  const [params, setParams] = useState({});
  const roll = rs.rolls[rollId];
  return (
    <div className="card">
      <div className="row"><h4 className="grow" style={{ margin: 0 }}>{t.name}</h4><button className="btn small" onClick={onClose}>✕</button></div>
      {kind && <div className="muted" style={{ margin: '4px 0 8px' }}>{rs.kinds[kind]?.label}{t.hidden ? ' · hidden from Players' : ''}</div>}
      {t.state && <TokenState t={t} rs={rs} gm={gm} send={send} />}
      {mayAct && kind && <Actions t={t} rs={rs} send={send} tokens={tokens} />}
      {roll && mayAct && (
        <div className="row" style={{ marginBottom: 8 }}>
          <select value={rollId} onChange={(e) => { setRollId(e.target.value); setParams({}); }}>
            {rolls.map(([id, r]) => <option key={id} value={id}>{r.label}</option>)}
          </select>
          <ParamInputs rs={rs} roll={roll} params={params} setParams={setParams} />
          <button className="btn" onClick={() => send({ t: 'roll', roll: rollId, token: t.id, params })}>Roll</button>
        </div>
      )}
      {mayAct && (
        <div className="row">
          {gm && fight && !fight.order.some((o) => o.id === t.id) && <button className="btn small" onClick={() => send({ t: 'joinFight', id: t.id })}>Join the fight</button>}
          {gm && <button className="btn small" onClick={() => send({ t: 'edit', id: t.id, patch: { hidden: !t.hidden } })}>{t.hidden ? 'Show to Players' : 'Hide from Players'}</button>}
          {gm && <label className="row" style={{ gap: 4 }}>Size <input type="number" min={1} max={10} value={t.size} onChange={(e) => send({ t: 'edit', id: t.id, patch: { size: Number(e.target.value) } })} /></label>}
          <button className="btn small" onClick={() => { send({ t: 'remove', id: t.id }); onClose(); }}>Remove</button>
        </div>
      )}
    </div>
  );
}

/** A token's live state, as its Rule Set kind describes it: numbers to type in, lists of choices to toggle. */
function TokenState({ t, rs, gm, send }) {
  const spec = rs.stateSpec(t.entry.kind);
  const set = (f, v) => send({ t: 'setState', id: t.id, set: { [f]: v } });
  return (
    <div className="token-state">
      {Object.entries(spec).map(([f, { spec: s, bar, effects, label }]) => {
        const r = rs.resolve(s);
        const v = t.state[f];
        if (effects && r.type === 'list') return <EffectList key={f} rs={rs} label={label} kind={effects} itemSpec={r.of} items={Array.isArray(v) ? v : []} onChange={(x) => set(f, x)} />;
        if (r.type === 'int' || r.type === 'number') return (
          <label key={f} className="row" style={{ gap: 6 }}>
            <span className="grow">{label}</span>
            <input type="number" style={{ width: 70 }} value={v ?? 0} onChange={(e) => set(f, Number(e.target.value))} />
            {typeof t.max?.[f] === 'number' && <span className="muted">/ {t.max[f]}</span>}
            {bar && typeof t.max?.[f] === 'number' && <span className="state-bar"><span style={{ width: `${Math.max(0, Math.min(100, (100 * v) / t.max[f]))}%` }} /></span>}
          </label>
        );
        // A record of numbers (spell slots used by level): one small box per key that has a cap above 0.
        if (r.type === 'record' && ['int', 'number'].includes(rs.resolve(r.of).type)) {
          const caps = t.max?.[f] ?? {};
          const ks = Object.keys(v ?? {}).filter((k) => !(k in caps) || caps[k] > 0);
          if (!ks.length) return null;
          const names = r.keys ? Object.fromEntries(rs.enumValues({ type: 'enum', enum: r.keys }).map((x) => [x.id, x.name ?? x.id])) : {};
          return (
            <div key={f} style={{ margin: '4px 0' }}>
              <div className="muted">{label}</div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {ks.map((k) => (
                  <label key={k} className="row" style={{ gap: 3 }}>{names[k] ?? k}
                    <input type="number" style={{ width: 44 }} min={0} max={caps[k]} value={v[k] ?? 0} onChange={(e) => set(f, { ...v, [k]: Number(e.target.value) })} />
                    {k in caps && <span className="muted">/ {caps[k]}</span>}
                  </label>
                ))}
              </div>
            </div>
          );
        }
        if (r.type === 'list' && rs.resolve(r.of).type === 'enum') {
          const all = rs.enumValues(r.of);
          const on = Array.isArray(v) ? v : [];
          return (
            <div key={f} style={{ margin: '4px 0' }}>
              <div className="muted">{label}</div>
              <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                {on.map((id) => <button key={id} className="pill pill-on" title="Remove" onClick={() => set(f, on.filter((x) => x !== id))}>{all.find((x) => x.id === id)?.name ?? id} ✕</button>)}
                <select value="" onChange={(e) => e.target.value && set(f, [...on, e.target.value])}>
                  <option value="">+ Add</option>
                  {all.filter((x) => !on.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{x.name ?? x.id}</option>)}
                </select>
              </div>
            </div>
          );
        }
        return null;
      })}
      {gm && <button className="btn small" style={{ marginTop: 4 }} title="Start again from the Data Set entry" onClick={() => send({ t: 'resetState', id: t.id })}>Reset from sheet</button>}
    </div>
  );
}

/** Effects on a token: each with its rounds left and who keeps it up; add one from the Data Set's effect entries. */
function EffectList({ rs, label, kind, itemSpec, items, onChange }) {
  const [entries, setEntries] = useState(null);
  const [pick, setPick] = useState('');
  useEffect(() => {
    let live = true;
    get(`/datasets/${encodeURIComponent(rs.id)}/${kind}`).then((r) => live && setEntries(r.entries)).catch(() => live && setEntries([]));
    return () => { live = false; };
  }, [rs.id, kind]);
  const add = async () => {
    const e = await get(`/datasets/${encodeURIComponent(rs.id)}/entry/${pick}`);
    onChange([...items, rs.cleanValue(itemSpec, { ...e.data, id: e.id, name: e.title }, 'effect', [])]);
    setPick('');
  };
  return (
    <div style={{ margin: '4px 0' }}>
      <div className="muted">{label}</div>
      <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
        {items.map((e, i) => (
          <button key={i} className="pill pill-on" style={{ borderLeft: `4px solid ${e.color || '#7e57c2'}` }}
            title={`${e.byName ? `From ${e.byName}. ` : ''}${e.concentration ? 'Concentration. ' : ''}${e.aura ? `Aura ${e.aura} ft. ` : ''}Remove`}
            onClick={() => onChange(items.filter((_, k) => k !== i))}>
            {e.name}{e.rounds != null ? ` (${e.rounds})` : ''} ✕
          </button>
        ))}
        <select value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">{entries?.length === 0 ? `No ${(rs.kinds[kind]?.plural ?? kind).toLowerCase()} in the Data Set` : '+ Add'}</option>
          {(entries ?? []).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
        </select>
        {pick && <button className="btn small" onClick={() => add().catch(() => {})}>Add</button>}
      </div>
    </div>
  );
}

/** The Rule Set's actions for this token: pick one, its options and a target, and the server does the rest. */
function Actions({ t, rs, send, tokens }) {
  const list = rs.actionsFor(t.entry.kind);
  const [id, setId] = useState(list[0]?.[0] ?? '');
  const [params, setParams] = useState({});
  const [target, setTarget] = useState('');
  const [actor, setActor] = useState(null);
  const a = rs.actions[id];
  // Choices (which weapon, which effect) come from the token's entry, with the entries it refers to.
  useEffect(() => {
    let live = true;
    get(`/datasets/${encodeURIComponent(rs.id)}/entry/${t.entry.id}?refs=1`).then((e) => {
      const value = rs.withRefs(e.kind, e.data, (k, rid) => e.refs?.[rid] ?? null);
      if (live) setActor(rs.actorRecord(e.kind, value, { name: t.name, state: t.state ?? {}, max: t.max ?? {} }));
    }).catch(() => live && setActor(null));
    return () => { live = false; };
  }, [t.entry.id, rs]);
  if (!list.length) return null;
  const choices = actor && a ? Object.fromEntries(Object.entries(a.params ?? {}).filter(([, s]) => s.type === 'choice').map(([n]) => [n, rs.actionOptions(id, n, actor)])) : {};
  // Other tokens first; a token can also target itself (a healing spell on the caster).
  const others = [...tokens.filter((x) => x.id !== t.id && x.entry), t];
  const tgt = target || others[0]?.id || '';
  return (
    <div className="action-box">
      <div className="row" style={{ gap: 6 }}>
        <select value={id} onChange={(e) => { setId(e.target.value); setParams({}); }}>
          {list.map(([aid, x]) => <option key={aid} value={aid}>{x.label}</option>)}
        </select>
        {a?.target && (
          <select value={tgt} onChange={(e) => setTarget(e.target.value)} title="Target">
            {others.map((x) => <option key={x.id} value={x.id}>→ {x.id === t.id ? `${x.name} (self)` : x.name}</option>)}
          </select>
        )}
      </div>
      {a && (
        <div className="row" style={{ gap: 6, marginTop: 6 }}>
          <ParamInputs rs={rs} roll={a} params={params} setParams={setParams} choices={choices} />
          <button className="btn primary" disabled={a.target && !tgt}
            onClick={() => send({ t: 'act', action: id, token: t.id, target: a.target ? tgt : null, params: { ...Object.fromEntries(Object.entries(choices).map(([n, o]) => [n, o[0]?.id])), ...params } })}>
            {a.label}
          </button>
        </div>
      )}
      {a?.description && <div className="muted" style={{ marginTop: 4, fontSize: 12 }}>{a.description}</div>}
    </div>
  );
}

function Dice({ gm, send, rolls, presets }) {
  const [formula, setFormula] = useState(presets[0]?.formula ?? '1d20');
  const [secret, setSecret] = useState(false);
  const log = useRef(null);
  useEffect(() => { log.current?.scrollTo(0, log.current.scrollHeight); }, [rolls.length]);
  return (
    <div className="card">
      <h4>Dice</h4>
      <form className="row" onSubmit={(e) => { e.preventDefault(); send({ t: 'roll', formula, secret }); }}>
        <input className="grow mono" value={formula} onChange={(e) => setFormula(e.target.value)} title="Dice such as 2d6+3, or any VTT Script formula" />
        {gm && <label className="row" style={{ gap: 4 }} title="Only you see it"><input type="checkbox" checked={secret} onChange={(e) => setSecret(e.target.checked)} /> Secret</label>}
        <button className="btn primary">Roll</button>
      </form>
      <div className="row" style={{ margin: '6px 0', gap: 4 }}>
        {presets.map((d) => (
          <button key={d.label} className="btn small" title={d.formula} onClick={() => send({ t: 'roll', formula: d.formula, secret })}>{d.label}</button>
        ))}
      </div>
      <div className="roll-log" ref={log}>
        {rolls.map((r) => (
          <div className="roll-entry" key={r.id}>
            <div className="row"><span className="grow"><strong>{r.by}</strong> {r.label}{r.secret && <span className="pill" style={{ marginLeft: 6 }}>secret</span>}</span>{!(r.rolls && r.rolls.length === 0) && <span className="roll-total">{r.total}</span>}</div>
            {r.rolls ? r.rolls.map((x, k) => (
              <div className="muted mono" key={k}>{x.label}: {x.dice} <DiceParts parts={x.parts} mod={x.mod} /> = {x.total}</div>
            )) : (
            <div className="muted mono">
              {r.parts.map((pt, i) => (
                <span key={i}>{pt.neg ? (i > 0 ? ' − ' : '−') : i > 0 && ' + '}{pt.count}d{pt.sides} [{pt.rolls.map((x, j) => (
                  <span key={j} className={pt.kept.includes(j) ? '' : 'die-dropped'}>{j > 0 && ', '}{x}</span>))}]</span>
              ))}
              {r.mod ? ` ${r.mod > 0 ? '+' : '−'} ${Math.abs(r.mod)}` : ''}
            </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function DiceParts({ parts, mod }) {
  return (
    <>
      {parts.map((pt, i) => (
        <span key={i}>{pt.neg ? (i > 0 ? ' − ' : '−') : i > 0 && ' + '}[{pt.rolls.map((x, j) => (
          <span key={j} className={pt.kept.includes(j) ? '' : 'die-dropped'}>{j > 0 && ', '}{x}</span>))}]</span>
      ))}
      {mod ? ` ${mod > 0 ? '+' : '−'} ${Math.abs(mod)}` : ''}
    </>
  );
}
