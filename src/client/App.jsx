import { useCallback, useEffect, useState } from 'react';
import { bundledRuleSets, fetchRuleSets } from './rulesets.js';
import { get, post } from './api.js';
import SignIn from './components/SignIn.jsx';
import AssetsArea from './areas/AssetsArea.jsx';
import RuleSetsArea from './areas/RuleSetsArea.jsx';
import DataSetsArea from './areas/DataSetsArea.jsx';
import ModuleEditorArea from './areas/ModuleEditorArea.jsx';
import PlayArea from './areas/PlayArea.jsx';
import MapRendererArea from './areas/MapRendererArea.jsx';

/** The six top-level areas, in the order data flows: each later area reads the earlier ones. */
export const AREAS = [
  { id: 'assets', label: 'Assets', hint: 'Images, sounds, text, PDFs and fonts', Area: AssetsArea, server: true },
  { id: 'rulesets', label: 'Rule Sets', hint: 'Game systems as data: kinds, formulas, rolls', Area: RuleSetsArea },
  { id: 'datasets', label: 'Data Sets', hint: 'Characters, monsters, spells, items', Area: DataSetsArea, server: true },
  { id: 'modules', label: 'Module Editor', hint: 'Maps, hot spots, story, encounters', Area: ModuleEditorArea, server: true, gm: true },
  { id: 'play', label: 'Play', hint: 'The live table', Area: PlayArea, server: true },
  { id: 'renderer', label: 'Map Renderer', hint: 'Map drawing: layers, grid, tokens', Area: MapRendererArea },
];

const fromHash = () => {
  const [id, ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  return { area: AREAS.some((a) => a.id === id) ? id : 'play', rest };
};

export default function App() {
  const [route, setRoute] = useState(fromHash);
  const [ruleSets, setRuleSets] = useState(bundledRuleSets);
  const [ruleSetId, setRuleSetId] = useState(() => localStorage.getItem('simplevtt.ruleset') ?? 'dnd5e-srd-5.2');
  const [session, setSession] = useState({ loading: true, user: null, games: [], offline: false });

  const refreshRuleSets = useCallback(async () => setRuleSets(await fetchRuleSets()), []);
  const refreshSession = useCallback(async () => {
    try { setSession({ loading: false, offline: false, ...(await get('/me')) }); } catch {
      setSession({ loading: false, offline: true, user: null, games: [] });
    }
  }, []);
  useEffect(() => { refreshRuleSets(); refreshSession(); }, []);
  useEffect(() => {
    const on = () => setRoute(fromHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => { localStorage.setItem('simplevtt.ruleset', ruleSetId); }, [ruleSetId]);

  const active = ruleSets.find((r) => r.ruleSet?.id === ruleSetId)?.ruleSet ?? ruleSets.find((r) => r.ruleSet)?.ruleSet;
  const area = AREAS.find((a) => a.id === route.area);
  const { Area } = area;
  const go = (id) => { location.hash = `/${id}`; };
  const signOut = async () => { await post('/logout'); refreshSession(); };

  let body;
  if (area.server && session.loading) body = <div className="content muted">Connecting…</div>;
  else if (area.server && session.offline) body = <div className="content"><div className="card bad">The SimpleVTT server isn't answering. Start it with <code>npm run dev</code> in <code>src</code>.</div></div>;
  else if (area.server && !session.user) body = <SignIn onSignedIn={refreshSession} />;
  else if (area.gm && !session.user.gm) body = <div className="content"><div className="card">The {area.label} is for GMs. Make a game in Play to become its GM.</div></div>;
  else {
    body = <Area ruleSet={active} ruleSets={ruleSets} session={session} route={route.rest}
      onSessionChanged={refreshSession} onRuleSetsChanged={refreshRuleSets} onPickRuleSet={setRuleSetId} />;
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">SimpleVTT <span className="muted">V02</span></div>
        <nav className="areas" aria-label="Areas">
          {AREAS.map((a) => (
            <button key={a.id} className={a.id === area.id ? 'area active' : 'area'} title={a.hint} onClick={() => go(a.id)}>{a.label}</button>
          ))}
        </nav>
        <label className="ruleset-pick" title="The Rule Set the Data Sets and Module Editor use">
          <span className="muted">Rule Set</span>
          <select value={active?.id ?? ''} onChange={(e) => setRuleSetId(e.target.value)}>
            {ruleSets.filter((r) => r.ruleSet).map((r) => <option key={r.ruleSet.id} value={r.ruleSet.id}>{r.ruleSet.name}</option>)}
          </select>
        </label>
        {session.user && (
          <div className="row" style={{ gap: 8 }}>
            <span>{session.user.name}{session.user.gm && <span className="pill" style={{ marginLeft: 6 }}>GM</span>}</span>
            <button className="btn small" onClick={signOut}>Sign out</button>
          </div>
        )}
      </header>
      <main className="area-body">{body}</main>
      <footer className="credits">
        {active?.license?.attribution ? <span>{active.name}: {active.license.attribution}</span> : <span>SimpleVTT V02</span>}
      </footer>
    </div>
  );
}
