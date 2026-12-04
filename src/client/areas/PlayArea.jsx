import { useMemo, useState } from 'react';
import MapCanvas from '../components/MapCanvas.jsx';
import { CROAKER_CAVE } from '../samples.js';
import { listEntries } from '../datasets.js';

const COLORS = ['#d8a24a', '#6aa8e8', '#6cc48a', '#c58ae0', '#ef6f6c', '#e0d36a'];

export default function PlayArea({ ruleSet: rs }) {
  const [gmView, setGmView] = useState(false);
  const [placed, setPlaced] = useState([]); // [{kind, id}]
  const grid = useMemo(() => ({ ...CROAKER_CAVE.grid }), []);
  const pieces = rs ? Object.keys(rs.kinds).filter((k) => rs.kinds[k].token).flatMap((k) => listEntries(rs.id, k).map((e) => ({ kind: k, ...e }))) : [];

  // Until the table is ported, tokens line up along the cave's entrance row.
  const tokens = placed.map((p, i) => {
    const e = pieces.find((x) => x.id === p.id);
    return { id: p.id, x: 4 + i * 2, y: 4, size: 1, label: e ? rs.titleOf(p.kind, e.data) : '?', color: COLORS[i % COLORS.length] };
  });

  return (
    <div className="map-split">
      <div className="map-host">
        <MapCanvas src={gmView ? CROAKER_CAVE.gm : CROAKER_CAVE.player} grid={grid} tokens={tokens} />
        <div className="map-toolbar">
          <strong>{CROAKER_CAVE.name}</strong>
          <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={gmView} onChange={(e) => setGmView(e.target.checked)} /> GM map</label>
          <span className="muted">Drag to pan, wheel to zoom</span>
        </div>
      </div>
      <aside className="sidebar">
        <h3>Table</h3>
        <p className="muted">The V01 table (tokens, dice, roles, sync) is ported onto Rule Set data next. For now this shows the Map Renderer with your Data Set characters and monsters as tokens.</p>
        <h4>Put on the map</h4>
        {pieces.length === 0 && <p className="muted">Make a character or monster in Data Sets first.</p>}
        {pieces.map((p) => {
          const on = placed.some((x) => x.id === p.id);
          return (
            <label key={p.id}>
              <span>{rs.titleOf(p.kind, p.data)} <span className="muted">{rs.kinds[p.kind].label}</span></span>
              <input type="checkbox" checked={on} onChange={() => setPlaced(on ? placed.filter((x) => x.id !== p.id) : [...placed, { kind: p.kind, id: p.id }])} />
            </label>
          );
        })}
      </aside>
    </div>
  );
}
