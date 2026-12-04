import { useState } from 'react';
import MapCanvas from '../components/MapCanvas.jsx';
import { CROAKER_CAVE } from '../samples.js';

/** A bench for the Map Renderer: one map, its grid settings, and the renderer's view. */
export default function MapRendererArea() {
  const [grid, setGrid] = useState({ ...CROAKER_CAVE.grid, show: true, color: '#000000', opacity: 0.35 });
  const [gm, setGm] = useState(false);
  const [renderer, setRenderer] = useState(null);
  const set = (k) => (e) => setGrid({ ...grid, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'number' || e.target.type === 'range' ? Number(e.target.value) : e.target.value });
  return (
    <div className="map-split">
      <div className="map-host">
        <MapCanvas src={gm ? CROAKER_CAVE.gm : CROAKER_CAVE.player} grid={grid} onReady={setRenderer} />
      </div>
      <aside className="sidebar">
        <h3>Map Renderer</h3>
        <p className="muted">Plain canvas code outside React (src/renderer). Fog of war, lighting and effects build on it.</p>
        <h4>Map</h4>
        <label>GM image <input type="checkbox" checked={gm} onChange={(e) => setGm(e.target.checked)} /></label>
        <button className="btn small" onClick={() => renderer?.fit()}>Fit to view</button>
        <h4 style={{ marginTop: 14 }}>Grid</h4>
        <label>Show <input type="checkbox" checked={grid.show} onChange={set('show')} /></label>
        <label>Cell size (px) <input type="number" min={2} max={400} step={0.5} value={grid.size} onChange={set('size')} /></label>
        <label>Offset X (px) <input type="number" step={0.5} value={grid.offsetX} onChange={set('offsetX')} /></label>
        <label>Offset Y (px) <input type="number" step={0.5} value={grid.offsetY} onChange={set('offsetY')} /></label>
        <label>Feet per cell <input type="number" min={1} value={grid.feet} onChange={set('feet')} /></label>
        <label>Color <input type="color" value={grid.color} onChange={set('color')} /></label>
        <label>Opacity <input type="range" min={0} max={1} step={0.05} value={grid.opacity} onChange={set('opacity')} /></label>
        <h4 style={{ marginTop: 14 }}>Coming</h4>
        <ul className="muted" style={{ paddingLeft: 18, lineHeight: 1.6 }}>
          <li>Fog of war: GM reveal by hand, by hot spot or room</li>
          <li>Dynamic lighting and vision from walls and lights</li>
          <li>Shadows, spell areas, auras, weather</li>
        </ul>
      </aside>
    </div>
  );
}
