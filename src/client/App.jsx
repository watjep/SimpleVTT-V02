import { useEffect, useMemo, useState } from 'react';
import { allRuleSets } from './rulesets.js';
import AssetsArea from './areas/AssetsArea.jsx';
import RuleSetsArea from './areas/RuleSetsArea.jsx';
import DataSetsArea from './areas/DataSetsArea.jsx';
import ModuleEditorArea from './areas/ModuleEditorArea.jsx';
import PlayArea from './areas/PlayArea.jsx';
import MapRendererArea from './areas/MapRendererArea.jsx';

/** The six top-level areas, in the order data flows: each later area reads the earlier ones. */
export const AREAS = [
  { id: 'assets', label: 'Assets', hint: 'Images, sounds, text, PDFs and fonts', Area: AssetsArea },
  { id: 'rulesets', label: 'Rule Sets', hint: 'Game systems as data: kinds, formulas, rolls', Area: RuleSetsArea },
  { id: 'datasets', label: 'Data Sets', hint: 'Characters, monsters, spells, items', Area: DataSetsArea },
  { id: 'modules', label: 'Module Editor', hint: 'Maps, hot spots, story, encounters', Area: ModuleEditorArea },
  { id: 'play', label: 'Play', hint: 'The live table', Area: PlayArea },
  { id: 'renderer', label: 'Map Renderer', hint: 'Map drawing: layers, grid, tokens', Area: MapRendererArea },
];

const fromHash = () => {
  const id = location.hash.replace(/^#\/?/, '').split('/')[0];
  return AREAS.some((a) => a.id === id) ? id : 'rulesets';
};

export default function App() {
  const [area, setArea] = useState(fromHash);
  const [version, setVersion] = useState(0); // bumped when Rule Sets are added or removed
  const ruleSets = useMemo(() => allRuleSets(), [version]);
  const [ruleSetId, setRuleSetId] = useState(() => localStorage.getItem('simplevtt.ruleset') ?? 'dnd5e-srd-5.2');

  useEffect(() => {
    const on = () => setArea(fromHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => { localStorage.setItem('simplevtt.ruleset', ruleSetId); }, [ruleSetId]);

  const active = ruleSets.find((r) => r.ruleSet?.id === ruleSetId)?.ruleSet ?? ruleSets.find((r) => r.ruleSet)?.ruleSet;
  const { Area } = AREAS.find((a) => a.id === area);
  const go = (id) => { location.hash = `/${id}`; };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">SimpleVTT <span className="muted">V02</span></div>
        <nav className="areas" aria-label="Areas">
          {AREAS.map((a) => (
            <button key={a.id} className={a.id === area ? 'area active' : 'area'} title={a.hint} onClick={() => go(a.id)}>
              {a.label}
            </button>
          ))}
        </nav>
        <label className="ruleset-pick" title="The Rule Set the Data Sets, Module Editor and Play areas use">
          <span className="muted">Rule Set</span>
          <select value={active?.id ?? ''} onChange={(e) => setRuleSetId(e.target.value)}>
            {ruleSets.filter((r) => r.ruleSet).map((r) => <option key={r.ruleSet.id} value={r.ruleSet.id}>{r.ruleSet.name}</option>)}
          </select>
        </label>
      </header>
      <main className="area-body">
        <Area ruleSet={active} ruleSets={ruleSets} onRuleSetsChanged={() => setVersion((v) => v + 1)} onPickRuleSet={setRuleSetId} />
      </main>
      <footer className="credits">
        {active?.license?.attribution
          ? <span>{active.name}: {active.license.attribution}</span>
          : <span>SimpleVTT V02</span>}
      </footer>
    </div>
  );
}
